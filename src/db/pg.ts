import { Deadline, settleWithin } from "./deadline";
import { ConnectTimeoutError, QueryTimeoutError } from "./errors";
import { flattenPostgresPlan, PlanRow } from "./explainPlan";
import { createPgClient, EXACT_TYPES, PgClientFactory, PgClientLike } from "./pgClient";
import { assertExplainable, assertPreviewable } from "./sqlGuard";
import { LexicalMode, postgresLexicalMode } from "./sqlLexer";
import { buildTlsOptions } from "./tls";
import {
  CLIENT_GRACE_MS,
  CONNECT_TIMEOUT_MS,
  ConnectionSettings,
  DatabaseConnection,
  DISCONNECT_TIMEOUT_MS,
  PreviewResult,
} from "./types";

const CURSOR = "sqlens_preview";

export class PostgreSQLConnection implements DatabaseConnection {
  private client?: PgClientLike;
  private deadline?: Deadline;

  constructor(
    private readonly settings: ConnectionSettings,
    private readonly createClient: PgClientFactory = createPgClient
  ) {}

  async connect(): Promise<void> {
    const { host, port, user, password, database, timeoutMs } = this.settings;
    const client = this.createClient({
      host,
      port,
      user,
      // Without these three, pg reads PGPASSWORD, ~/.pgpass, PGSSLMODE and
      // PGDATABASE, which may be meant for another server.
      password: () => password,
      ssl: buildTlsOptions(this.settings) ?? false,
      database: database || user,
      application_name: "SQLens",
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    });
    this.client = client;
    this.deadline = new Deadline(
      timeoutMs + CLIENT_GRACE_MS,
      () => this.drop(),
      () => client.receivedBytes()
    );
    try {
      await this.deadline.run(client.connect());
    } catch (error) {
      this.drop();
      // "timeout expired" is how pg reports connectionTimeoutMillis.
      const isTimeout = error instanceof QueryTimeoutError || (error as Error)?.message === "timeout expired";
      throw isTimeout ? new ConnectTimeoutError(host, port) : error;
    }
  }

  async disconnect(): Promise<void> {
    if (this.client) {
      await settleWithin(this.client.end(), DISCONNECT_TIMEOUT_MS);
    }
    this.drop();
  }

  async executeQuery(sql: string, params: readonly unknown[] = []): Promise<PreviewResult> {
    const { rowLimit } = this.settings;
    const validate = (lexicalMode?: LexicalMode) =>
      assertPreviewable(sql, "postgresql", { boundParameters: params.length, lexicalMode });
    validate();

    return this.inReadOnlyTransaction(validate, async (client, { normalized }) => {
      // The cursor makes the server stop after the rows that are fetched,
      // whatever LIMIT, UNION or ORDER BY the statement has.
      await client.query({
        text: `DECLARE ${CURSOR} NO SCROLL CURSOR FOR ${normalized}`,
        values: [...params],
        queryMode: "extended",
      });
      // One row more than wanted tells whether there are more.
      const { rows, fields = [] } = await client.query({
        text: `FETCH FORWARD ${rowLimit + 1} FROM ${CURSOR}`,
        rowMode: "array",
        types: EXACT_TYPES,
      });
      return {
        columns: fields.map((field) => field.name),
        rows: rows.slice(0, rowLimit),
        truncated: rows.length > rowLimit,
      };
    });
  }

  async explainQuery(sql: string, params: readonly unknown[] = []): Promise<PlanRow[]> {
    const validate = (lexicalMode?: LexicalMode) =>
      assertExplainable(sql, "postgresql", this.settings.allowNonSelect, {
        boundParameters: params.length,
        lexicalMode,
      });
    validate();

    return this.inReadOnlyTransaction(validate, async (client, { normalized }) => {
      // Plain EXPLAIN plans the statement without executing it (ANALYZE would run it).
      const { rows } = await client.query({
        text: `EXPLAIN (FORMAT JSON) ${normalized}`,
        values: [...params],
        queryMode: "extended",
      });
      return flattenPostgresPlan(rows);
    });
  }

  /**
   * Runs `work` inside BEGIN READ ONLY with a server-side statement_timeout and
   * always rolls back, after validating once more with the way this server reads
   * string literals. The user's statement goes through the extended query
   * protocol, which rejects more than one statement at the server.
   */
  private async inReadOnlyTransaction<A, T>(
    validate: (lexicalMode: LexicalMode) => A,
    work: (client: PgClientLike, analysis: A) => Promise<T>
  ): Promise<T> {
    const { client, deadline } = this.requireClient();
    await deadline.run(client.query("BEGIN READ ONLY"));
    try {
      await deadline.run(
        client.query(`SET LOCAL statement_timeout = ${Math.floor(this.settings.timeoutMs)}`)
      );
      const { rows } = await deadline.run(client.query("SHOW standard_conforming_strings"));
      const analysis = validate(postgresLexicalMode(String(rows[0]?.standard_conforming_strings ?? "")));
      return await deadline.run(work(client, analysis));
    } finally {
      await this.rollBack(client, deadline);
    }
  }

  /** Without an answer the connection is dropped, and the server rolls back by itself. */
  private async rollBack(client: PgClientLike, deadline: Deadline): Promise<void> {
    if (this.client !== client) {
      return;
    }
    try {
      await deadline.run(client.query("ROLLBACK"));
    } catch {
      this.drop();
    }
  }

  private drop(): void {
    this.deadline?.clear();
    this.client?.destroy();
    this.client = undefined;
  }

  private requireClient(): { client: PgClientLike; deadline: Deadline } {
    if (!this.client || !this.deadline) {
      throw new Error("Database connection not established");
    }
    return { client: this.client, deadline: this.deadline };
  }
}
