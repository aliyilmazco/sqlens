import type { EventEmitter } from "events";
import type { Socket } from "net";
import * as mysql from "mysql2";
import { Deadline, settleWithin } from "./deadline";

/** What SQLens needs from a MySQL connection (lets tests inject a fake). */
export interface MySqlConnectionLike {
  connect(): Promise<void>;
  /** Text protocol, for the session statements SQLens writes itself. */
  query(sql: string): Promise<Record<string, unknown>[]>;
  /** Prepared statement (single statement only), rows as objects. */
  execute(sql: string, values: readonly unknown[]): Promise<Record<string, unknown>[]>;
  /**
   * Prepared statement that stops reading after `maxRows` rows. When the server
   * has more to send, the connection is dropped and cannot be used again.
   */
  readRows(sql: string, values: readonly unknown[], maxRows: number): Promise<MySqlRows>;
  end(): Promise<void>;
  /** Everything the server has sent so far. */
  receivedBytes(): number;
  /** Drops the socket at once; pending calls may never settle. */
  destroy(): void;
}

export interface MySqlRows {
  columns: string[];
  rows: unknown[][];
  /** The connection was dropped to stop the server from sending more rows. */
  dropped: boolean;
}

export type MySqlConnectionFactory = (options: mysql.ConnectionOptions) => MySqlConnectionLike;

/** How long to wait for the end of a result after its last wanted row. */
const RESULT_END_GRACE_MS = 100;

/** Values as the server has them: no rounded integers, no dates moved to another time zone. */
const EXACT_VALUES = {
  rowsAsArray: true,
  supportBigNumbers: true,
  bigNumberStrings: true,
  dateStrings: true,
  jsonStrings: true,
};

const FLOAT_TYPE = 4;

/** A 4-byte FLOAT read as a double shows digits it does not have (1.1 as 1.100000023841858). */
export function shortestFloat(value: unknown): unknown {
  if (typeof value !== "number") {
    return value;
  }
  for (let digits = 6; digits < 9; digits++) {
    const rounded = Number(value.toPrecision(digits));
    if (Math.fround(rounded) === value) {
      return rounded;
    }
  }
  return value;
}

/** Collects at most `maxRows` rows from a mysql2 command; `drop` is called when more follow. */
export function collectRows(command: EventEmitter, maxRows: number, drop: () => void): Promise<MySqlRows> {
  return new Promise((resolve, reject) => {
    let fields: { name: string; columnType?: number }[] = [];
    const rows: unknown[][] = [];
    let settled = false;
    let grace: ReturnType<typeof setTimeout> | undefined;

    const finish = (dropped: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(grace);
      if (dropped) {
        drop();
      }
      resolve({ columns: fields.map((field) => field.name), rows, dropped });
    };

    command.on("fields", (received) => {
      fields = received ?? [];
    });
    command.on("result", (row: unknown[]) => {
      if (settled) {
        return;
      }
      if (rows.length === maxRows) {
        finish(true);
        return;
      }
      rows.push(row.map((value, i) => (fields[i]?.columnType === FLOAT_TYPE ? shortestFloat(value) : value)));
      if (rows.length === maxRows) {
        grace = setTimeout(() => finish(true), RESULT_END_GRACE_MS);
      }
    });
    command.on("error", (error) => {
      settled = true;
      clearTimeout(grace);
      reject(error);
    });
    command.on("end", () => finish(false));
  });
}

/** The callback API of mysql2, because only that one can stop in the middle of a result. */
export const createMySqlConnection: MySqlConnectionFactory = (options) => {
  const connection = mysql.createConnection(options);
  const socket = () => (connection as unknown as { stream: Socket }).stream;
  const destroy = () => {
    connection.destroy();
    // mysql2 only half-closes the socket, which a silent server can keep open.
    socket().destroy();
  };
  // A lost connection is reported here and not to a command that streams rows.
  // The listener also keeps a late error from becoming an uncaught exception.
  const lost = new Promise<never>((_, reject) => {
    connection.on("error", reject);
  });
  lost.catch(() => undefined);

  const run = <T>(start: (done: (error: unknown, result?: unknown) => void) => void): Promise<T> =>
    Promise.race([
      lost,
      new Promise<T>((resolve, reject) => {
        start((error, result) => (error ? reject(error) : resolve(result as T)));
      }),
    ]);

  return {
    connect: () => run((done) => connection.connect(done)),
    query: (sql) => run((done) => connection.query(sql, done)),
    execute: (sql, values) => run((done) => connection.execute(sql, [...values] as mysql.ExecuteValues, done)),
    readRows: (sql, values, maxRows) => {
      const command = connection.execute({ sql, values: [...values], ...EXACT_VALUES } as mysql.QueryOptions);
      return Promise.race([lost, collectRows(command as unknown as EventEmitter, maxRows, destroy)]);
    },
    end: () => run((done) => connection.end(done)),
    receivedBytes: () => socket().bytesRead,
    destroy,
  };
};

/** The server and the session a connection ended up on. */
export interface MySqlSession {
  id: string;
  server: string;
}

const KILL_TIMEOUT_MS = 2000;

export async function readSession(connection: MySqlConnectionLike): Promise<MySqlSession & { sqlMode: string }> {
  const [row] = await connection.query(
    "SELECT CONNECTION_ID() AS id, @@hostname AS host, @@port AS port, @@SESSION.sql_mode AS sql_mode"
  );
  return { id: String(row?.id), server: `${row?.host}:${row?.port}`, sqlMode: String(row?.sql_mode ?? "") };
}

/**
 * Stops the running statement of a connection that was given up: MySQL goes on
 * working for a client that is gone. Connection ids are only unique per server,
 * so nothing is killed when a load balancer answers with a different one.
 */
export async function killQuery(openConnection: () => MySqlConnectionLike, target: MySqlSession): Promise<void> {
  let connection: MySqlConnectionLike | undefined;
  const deadline = new Deadline(KILL_TIMEOUT_MS, () => connection?.destroy());
  try {
    connection = openConnection();
    await deadline.run(connection.connect());
    const session = await deadline.run(readSession(connection));
    if (session.server === target.server && /^\d+$/.test(target.id)) {
      await deadline.run(connection.query(`KILL QUERY ${target.id}`));
    }
    await settleWithin(connection.end(), KILL_TIMEOUT_MS);
  } catch {
    // Best effort: the statement may be over, or the server unreachable.
  } finally {
    deadline.clear();
    connection?.destroy();
  }
}
