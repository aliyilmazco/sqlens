import type { ConnectionOptions } from "mysql2";
import { Deadline, settleWithin } from "./deadline";
import { ConnectTimeoutError, QueryTimeoutError } from "./errors";
import { PlanRow } from "./explainPlan";
import {
  createMySqlConnection,
  killQuery,
  MySqlConnectionFactory,
  MySqlConnectionLike,
  MySqlSession,
  readSession,
} from "./mysqlClient";
import { applyRowLimit, assertExplainable, assertPreviewable } from "./sqlGuard";
import { LexicalMode, mysqlLexicalMode } from "./sqlLexer";
import { buildMysqlTlsOptions } from "./tls";
import {
  CLIENT_GRACE_MS,
  CONNECT_TIMEOUT_MS,
  ConnectionSettings,
  DatabaseConnection,
  DISCONNECT_TIMEOUT_MS,
  PreviewResult,
} from "./types";

export { QueryTimeoutError } from "./errors";

export class MySQLConnection implements DatabaseConnection {
  private connection?: MySqlConnectionLike;
  private deadline?: Deadline;
  /** Set while a user statement may be running on the server. */
  private running?: MySqlSession;

  constructor(
    private readonly settings: ConnectionSettings,
    private readonly createConnection: MySqlConnectionFactory = createMySqlConnection
  ) {}

  async connect(): Promise<void> {
    const connection = this.createConnection(this.connectionOptions());
    this.connection = connection;
    this.deadline = new Deadline(
      this.settings.timeoutMs + CLIENT_GRACE_MS,
      () => this.giveUp(),
      () => connection.receivedBytes()
    );
    try {
      await this.deadline.run(connection.connect());
    } catch (error) {
      this.drop();
      throw error instanceof QueryTimeoutError
        ? new ConnectTimeoutError(this.settings.host, this.settings.port)
        : error;
    }
  }

  async disconnect(): Promise<void> {
    const { connection } = this;
    if (connection) {
      await settleWithin(connection.end(), DISCONNECT_TIMEOUT_MS);
    }
    this.drop();
  }

  async executeQuery(sql: string, params: readonly unknown[] = []): Promise<PreviewResult> {
    const { rowLimit } = this.settings;
    const validate = (lexicalMode?: LexicalMode) =>
      assertPreviewable(sql, "mysql", { boundParameters: params.length, lexicalMode });
    validate();

    return this.inRolledBackTransaction("READ ONLY", validate, async (connection, analysis) => {
      // One row more than wanted tells whether there are more.
      const text = applyRowLimit(analysis, rowLimit + 1);
      const { columns, rows, dropped } = await connection.readRows(text, params, rowLimit + 1);
      if (dropped) {
        this.drop();
      }
      return { columns, rows: rows.slice(0, rowLimit), truncated: rows.length > rowLimit };
    });
  }

  async explainQuery(sql: string, params: readonly unknown[] = []): Promise<PlanRow[]> {
    const validate = (lexicalMode?: LexicalMode) =>
      assertExplainable(sql, "mysql", this.settings.allowNonSelect, {
        boundParameters: params.length,
        lexicalMode,
      });

    // Plain EXPLAIN does not execute the statement. MySQL refuses to open tables
    // for writing in a READ ONLY transaction, so EXPLAIN of a write statement
    // (only with allowNonSelect) uses a normal transaction that is rolled back.
    const mode = validate().kind === "select" ? "READ ONLY" : "READ WRITE";
    return this.inRolledBackTransaction(mode, validate, async (connection, { normalized }) => {
      // MySQL 8.3+ may default to explain_format=TREE (one text column); ask for
      // the tabular format explicitly. MariaDB does not know FORMAT=TRADITIONAL.
      try {
        return await connection.execute(`EXPLAIN FORMAT=TRADITIONAL ${normalized}`, params);
      } catch (error) {
        if (!isParseError(error)) {
          throw error;
        }
        return connection.execute(`EXPLAIN ${normalized}`, params);
      }
    });
  }

  /**
   * Validates once more with the way this server reads string literals, sets a
   * server-side execution limit and runs `work` inside a transaction that is
   * always rolled back.
   */
  private async inRolledBackTransaction<A, T>(
    mode: "READ ONLY" | "READ WRITE",
    validate: (lexicalMode: LexicalMode) => A,
    work: (connection: MySqlConnectionLike, analysis: A) => Promise<T>
  ): Promise<T> {
    const { connection, deadline } = this.requireConnection();
    const session = await deadline.run(readSession(connection));
    const analysis = validate(mysqlLexicalMode(session.sqlMode));

    await deadline.run(this.setServerTimeout(connection));
    await deadline.run(connection.query(`START TRANSACTION ${mode}`));
    try {
      this.running = session;
      return await deadline.run(work(connection, analysis));
    } finally {
      this.running = undefined;
      await this.rollBack(connection, deadline);
    }
  }

  /** Without an answer the connection is dropped, and the server rolls back by itself. */
  private async rollBack(connection: MySqlConnectionLike, deadline: Deadline): Promise<void> {
    if (this.connection !== connection) {
      return;
    }
    try {
      await deadline.run(connection.query("ROLLBACK"));
    } catch {
      this.drop();
    }
  }

  /** MySQL 5.7.8+: MAX_EXECUTION_TIME (ms). MariaDB 10.1+: max_statement_time (s). */
  private async setServerTimeout(connection: MySqlConnectionLike): Promise<void> {
    const ms = Math.floor(this.settings.timeoutMs);
    try {
      await connection.query(`SET SESSION MAX_EXECUTION_TIME = ${ms}`);
      return;
    } catch {
      // Not MySQL (or too old); try the MariaDB variable.
    }
    try {
      await connection.query(`SET SESSION max_statement_time = ${(ms / 1000).toFixed(3)}`);
    } catch {
      // Neither variable exists; the client-side timeout still applies.
    }
  }

  /** A limit was reached: drop the socket and stop what the server is still doing. */
  private giveUp(): void {
    const { running } = this;
    this.drop();
    if (running) {
      void killQuery(() => this.createConnection(this.connectionOptions()), running);
    }
  }

  private drop(): void {
    this.deadline?.clear();
    this.connection?.destroy();
    this.connection = undefined;
  }

  private connectionOptions(): ConnectionOptions {
    const { host, port, user, password, database } = this.settings;
    const ssl = buildMysqlTlsOptions(this.settings);
    return {
      host,
      port,
      user,
      password,
      database,
      connectTimeout: CONNECT_TIMEOUT_MS,
      multipleStatements: false,
      ...(ssl ? { ssl } : {}),
    };
  }

  private requireConnection(): { connection: MySqlConnectionLike; deadline: Deadline } {
    if (!this.connection || !this.deadline) {
      throw new Error("Database connection not established");
    }
    return { connection: this.connection, deadline: this.deadline };
  }
}

function isParseError(error: unknown): boolean {
  const e = error as { errno?: number; code?: string } | undefined;
  return e?.errno === 1064 || e?.code === "ER_PARSE_ERROR";
}
