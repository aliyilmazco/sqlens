import * as assert from "assert";
import { EventEmitter } from "events";
import { AddressInfo, createServer } from "net";
import { ResultTooLargeError } from "../db/errors";
import { MySQLConnection, QueryTimeoutError } from "../db/mysql";
import { collectRows, killQuery, MySqlConnectionLike, MySqlRows, shortestFloat } from "../db/mysqlClient";
import { PostgreSQLConnection } from "../db/pg";
import { EXACT_TYPES, PgClientLike, PgQuery, PgResult } from "../db/pgClient";
import { ConnectionSettings } from "../db/types";
import { UnsafeQueryError } from "../db/sqlGuard";

const baseSettings: ConnectionSettings = {
  driver: "mysql",
  host: "127.0.0.1",
  port: 5432,
  user: "readonly",
  password: "secret",
  database: "app_db",
  timeoutMs: 2000,
  rowLimit: 5,
  allowNonSelect: false,
};

/** The client gives up one second after the server-side timeout: here after 100 ms. */
const SHORT_DEADLINE = { timeoutMs: -900 };

const MEGABYTE = 1024 * 1024;

const never = <T>() => new Promise<T>(() => undefined);

type Sent = string | PgQuery;

class FakePgClient implements PgClientLike {
  sent: Sent[] = [];
  failOn?: RegExp;
  hangOn?: RegExp;
  destroyed = 0;
  received = 0;
  conformingStrings = "on";
  rows: unknown[][] = [[1], [2], [3], [4], [5], [6]];

  connect(): Promise<void> {
    return this.hangOn?.test("connect") ? never() : Promise.resolve();
  }

  end(): Promise<void> {
    return this.hangOn?.test("end") ? never() : Promise.resolve();
  }

  receivedBytes(): number {
    return this.received;
  }

  destroy(): void {
    this.destroyed++;
  }

  async query(query: Sent): Promise<PgResult> {
    this.sent.push(query);
    const text = typeof query === "string" ? query : query.text;
    if (this.hangOn?.test(text)) {
      return never();
    }
    if (this.failOn?.test(text)) {
      throw new Error("canceling statement due to statement timeout");
    }
    if (text.startsWith("SHOW")) {
      return { rows: [{ standard_conforming_strings: this.conformingStrings }] };
    }
    if (text.startsWith("FETCH")) {
      return { rows: this.rows, fields: [{ name: "id" }] };
    }
    if (text.startsWith("EXPLAIN")) {
      const plan = { "Node Type": "Seq Scan", "Relation Name": "users", "Plan Rows": 42, Filter: "(id = 1)" };
      return { rows: [{ "QUERY PLAN": [{ Plan: plan }] }] };
    }
    return { rows: [] };
  }
}

function sentText(sent: Sent[]): string[] {
  return sent.map((q) => (typeof q === "string" ? q : `${q.text}${q.queryMode ? ` [${q.queryMode}]` : ""}`));
}

async function pgWith(settings: Partial<ConnectionSettings> = {}, setup?: (c: FakePgClient) => void) {
  const client = new FakePgClient();
  setup?.(client);
  let clientConfig: any;
  const db = new PostgreSQLConnection({ ...baseSettings, ...settings }, (config) => {
    clientConfig = config;
    return client;
  });
  await db.connect();
  return { db, client, clientConfig };
}

suite("PostgreSQL driver safety", () => {
  test("preview reads through a cursor in a READ ONLY transaction and rolls back", async () => {
    const { db, client } = await pgWith();
    const result = await db.executeQuery("SELECT * FROM users ORDER BY id LIMIT 100000 -- comment");
    await db.disconnect();

    assert.deepStrictEqual(sentText(client.sent), [
      "BEGIN READ ONLY",
      "SET LOCAL statement_timeout = 2000",
      "SHOW standard_conforming_strings",
      "DECLARE sqlens_preview NO SCROLL CURSOR FOR SELECT * FROM users ORDER BY id LIMIT 100000 [extended]",
      "FETCH FORWARD 6 FROM sqlens_preview",
      "ROLLBACK",
    ]);
    assert.deepStrictEqual(result, { columns: ["id"], rows: [[1], [2], [3], [4], [5]], truncated: true });
    assert.ok(client.destroyed > 0, "no socket stays open");
  });

  test("a result that fits the limit is not truncated", async () => {
    const { db } = await pgWith({}, (c) => {
      c.rows = [[1], [2], [3], [4], [5]];
    });
    const result = await db.executeQuery("SELECT id FROM users");
    await db.disconnect();
    assert.strictEqual(result.rows.length, 5);
    assert.strictEqual(result.truncated, false);
  });

  test("EXPLAIN never uses ANALYZE and returns flattened plan rows", async () => {
    const { db, client } = await pgWith();
    const plan = await db.explainQuery("SELECT * FROM users WHERE id = 1");
    await db.disconnect();

    const texts = sentText(client.sent);
    assert.ok(texts.includes("EXPLAIN (FORMAT JSON) SELECT * FROM users WHERE id = 1 [extended]"), texts.join(" | "));
    assert.ok(!texts.some((t) => /ANALYZE/i.test(t)), "EXPLAIN must not use ANALYZE");
    assert.strictEqual(texts[texts.length - 1], "ROLLBACK");
    assert.deepStrictEqual(plan, [
      { select_type: "", table: "users", type: "Seq Scan", key: null, rows: 42, Extra: "Filter: (id = 1)" },
    ]);
  });

  test("EXPLAIN of a DELETE is refused before anything is sent unless allowNonSelect", async () => {
    const { db, client } = await pgWith();
    await assert.rejects(db.explainQuery("DELETE FROM sessions WHERE expires_at < now()"), UnsafeQueryError);
    assert.deepStrictEqual(client.sent, []);
    await db.disconnect();

    const allowed = await pgWith({ allowNonSelect: true });
    await allowed.db.explainQuery("DELETE FROM sessions");
    await allowed.db.disconnect();
    assert.ok(sentText(allowed.client.sent).includes("EXPLAIN (FORMAT JSON) DELETE FROM sessions [extended]"));
  });

  test("multi-statement SQL is refused before anything is sent", async () => {
    const { db, client } = await pgWith();
    await assert.rejects(db.executeQuery("SELECT 1; DELETE FROM users"), UnsafeQueryError);
    await db.disconnect();
    assert.deepStrictEqual(client.sent, []);
  });

  test("rolls back when the statement fails", async () => {
    const { db, client } = await pgWith({}, (c) => {
      c.failOn = /^DECLARE/;
    });
    await assert.rejects(db.executeQuery("SELECT count(*) FROM a, b, c"), /statement timeout/);
    await db.disconnect();
    assert.strictEqual(sentText(client.sent).pop(), "ROLLBACK");
  });

  test("a call hidden by standard_conforming_strings=off is refused before it is sent", async () => {
    const { db, client } = await pgWith({}, (c) => {
      c.conformingStrings = "off";
    });
    await assert.rejects(
      db.executeQuery("SELECT 'a\\'' AS a, pg_read_file('PG_VERSION') AS f, '\\'' AS b"),
      /pg_read_file/
    );
    await db.disconnect();
    assert.ok(!sentText(client.sent).some((text) => text.includes("pg_read_file")));
  });

  for (const step of ["connect", "BEGIN", "statement_timeout", "SHOW", "DECLARE", "FETCH"]) {
    test(`a server that stops answering at ${step} is given up in time`, async () => {
      let client: FakePgClient | undefined;
      const started = Date.now();
      const attempt = async () => {
        const { db } = await pgWith(SHORT_DEADLINE, (c) => {
          client = c;
          c.hangOn = new RegExp(step);
        });
        try {
          await db.executeQuery("SELECT 1");
        } finally {
          await db.disconnect();
        }
      };
      await assert.rejects(attempt(), step === "connect" ? /ETIMEDOUT/ : QueryTimeoutError);
      assert.ok(Date.now() - started < 1000);
      assert.ok((client?.destroyed ?? 0) > 0, "the socket is dropped");
      assert.ok(!sentText(client?.sent ?? []).includes("ROLLBACK"));
    });
  }

  test("rows that arrived are kept when only the ROLLBACK or the goodbye hangs", async () => {
    for (const step of [/ROLLBACK/, /end/]) {
      const { db, client } = await pgWith(SHORT_DEADLINE, (c) => {
        c.hangOn = step;
      });
      assert.strictEqual((await db.executeQuery("SELECT 1")).rows.length, 5);
      await db.disconnect();
      assert.ok(client.destroyed > 0);
    }
  });

  test("a result that is too large is given up while it is still arriving", async () => {
    const { db, client } = await pgWith({}, (c) => {
      c.hangOn = /^FETCH/;
      c.received = 33 * MEGABYTE;
    });
    await assert.rejects(db.executeQuery("SELECT * FROM documents"), ResultTooLargeError);
    await db.disconnect();
    assert.ok(client.destroyed > 0);
    assert.ok(!sentText(client.sent).includes("ROLLBACK"));
  });

  test("values keep what the server printed", () => {
    const parse = (oid: number, text: string) => EXACT_TYPES.getTypeParser(oid)(text);
    assert.strictEqual(parse(20, "9007199254740993"), "9007199254740993");
    assert.strictEqual(parse(1700, "10.50"), "10.50");
    assert.strictEqual(parse(1184, "2026-01-02 03:04:05.123456+03"), "2026-01-02 03:04:05.123456+03");
    assert.strictEqual(parse(3802, '{"a": 9007199254740993}'), '{"a": 9007199254740993}');
    assert.strictEqual(parse(23, "7"), 7);
    assert.strictEqual(parse(16, "f"), false);
    assert.deepStrictEqual(parse(17, "\\xdeadbeef"), Buffer.from("deadbeef", "hex"));
  });
});

class FakeMySqlConnection implements MySqlConnectionLike {
  queries: string[] = [];
  executed: string[] = [];
  values: (readonly unknown[])[] = [];
  maxRows?: number;
  destroyed = 0;
  received = 0;
  ended = false;
  rejectMaxExecutionTime = false;
  rejectTraditionalFormat = false;
  hangOn?: RegExp;
  sqlMode = "STRICT_TRANS_TABLES";
  host = "db1";
  result: MySqlRows = { columns: ["id"], rows: [["1"], ["2"], ["3"], ["4"], ["5"], ["6"]], dropped: false };

  connect(): Promise<void> {
    return this.hangOn?.test("connect") ? never() : Promise.resolve();
  }

  async query(sql: string): Promise<Record<string, unknown>[]> {
    this.queries.push(sql);
    if (this.hangOn?.test(sql)) {
      return never();
    }
    if (this.rejectMaxExecutionTime && sql.includes("MAX_EXECUTION_TIME")) {
      throw new Error("Unknown system variable 'MAX_EXECUTION_TIME'");
    }
    return sql.includes("CONNECTION_ID()") ? [{ id: 42, host: this.host, port: 3306, sql_mode: this.sqlMode }] : [];
  }

  async execute(sql: string, values: readonly unknown[]): Promise<Record<string, unknown>[]> {
    this.executed.push(sql);
    this.values.push(values);
    if (this.rejectTraditionalFormat && sql.includes("FORMAT=TRADITIONAL")) {
      throw Object.assign(new Error("You have an error in your SQL syntax"), { errno: 1064 });
    }
    return this.hangOn?.test(sql) ? never() : [{ id: 1, table: "users", type: "ALL" }];
  }

  async readRows(sql: string, values: readonly unknown[], maxRows: number): Promise<MySqlRows> {
    this.executed.push(sql);
    this.values.push(values);
    this.maxRows = maxRows;
    return this.hangOn?.test(sql) ? never() : this.result;
  }

  async end(): Promise<void> {
    this.ended = true;
  }

  receivedBytes(): number {
    return this.received;
  }

  destroy(): void {
    this.destroyed++;
  }
}

/** `connections[0]` runs the statement, later ones are opened to kill it. */
async function mysqlWith(settings: Partial<ConnectionSettings> = {}, setup?: (c: FakeMySqlConnection) => void) {
  const connections: FakeMySqlConnection[] = [];
  let options: any;
  const db = new MySQLConnection({ ...baseSettings, port: 3306, ...settings }, (opts) => {
    options = opts;
    const connection = new FakeMySqlConnection();
    if (connections.length === 0) {
      setup?.(connection);
    }
    connections.push(connection);
    return connection;
  });
  await db.connect();
  return { db, connection: connections[0], connections, options };
}

const SESSION_QUERY =
  "SELECT CONNECTION_ID() AS id, @@hostname AS host, @@port AS port, @@SESSION.sql_mode AS sql_mode";

suite("MySQL driver safety", () => {
  test("preview sets MAX_EXECUTION_TIME, runs READ ONLY and rolls back", async () => {
    const { db, connection, options } = await mysqlWith();
    const result = await db.executeQuery("select id from users;");
    await db.disconnect();

    assert.deepStrictEqual(connection.queries, [
      SESSION_QUERY,
      "SET SESSION MAX_EXECUTION_TIME = 2000",
      "START TRANSACTION READ ONLY",
      "ROLLBACK",
    ]);
    assert.deepStrictEqual(connection.executed, ["select id from users LIMIT 6"]);
    assert.strictEqual(connection.maxRows, 6);
    assert.deepStrictEqual(result, { columns: ["id"], rows: [["1"], ["2"], ["3"], ["4"], ["5"]], truncated: true });
    assert.strictEqual(options.multipleStatements, false);
    assert.strictEqual(options.timeout, undefined, "no invalid connection-level timeout option");
    assert.ok(connection.ended);
  });

  test("falls back to MariaDB max_statement_time", async () => {
    const { db, connection } = await mysqlWith({}, (c) => {
      c.rejectMaxExecutionTime = true;
    });
    await db.executeQuery("SELECT 1");
    await db.disconnect();
    assert.ok(connection.queries.includes("SET SESSION max_statement_time = 2.000"), connection.queries.join(" | "));
  });

  test("a result cut off by dropping the connection needs no ROLLBACK", async () => {
    const { db, connection } = await mysqlWith({}, (c) => {
      c.result = { ...c.result, dropped: true };
    });
    const result = await db.executeQuery("SELECT id FROM users LIMIT ?", ["100000"]);
    await db.disconnect();
    assert.strictEqual(result.truncated, true);
    assert.ok(!connection.queries.includes("ROLLBACK"));
    assert.strictEqual(connection.ended, false);
  });

  test("client-side timeout drops the connection and kills the statement from a second one", async () => {
    const { db, connections } = await mysqlWith(SHORT_DEADLINE, (c) => {
      c.hangOn = /^SELECT SUM/;
    });
    await assert.rejects(db.executeQuery("SELECT SUM(a) FROM t"), QueryTimeoutError);
    await db.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.ok(connections[0].destroyed > 0);
    assert.ok(!connections[0].queries.includes("ROLLBACK"), "no ROLLBACK on a destroyed connection");
    assert.strictEqual(connections[0].ended, false);
    assert.strictEqual(connections.length, 2);
    assert.deepStrictEqual(connections[1].queries, [SESSION_QUERY, "KILL QUERY 42"]);
    assert.ok(connections[1].destroyed > 0, "the second connection is closed too");
  });

  test("a result that is too large drops the connection and kills the statement", async () => {
    const { db, connections } = await mysqlWith({}, (c) => {
      c.hangOn = /^SELECT body/;
      c.received = 33 * MEGABYTE;
    });
    await assert.rejects(db.executeQuery("SELECT body FROM documents"), /larger than 32 MB/);
    await db.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(connections[0].destroyed > 0);
    assert.ok(connections[1].queries.includes("KILL QUERY 42"));
  });

  test("a large result within the limit is shown", async () => {
    const { db } = await mysqlWith({}, (c) => {
      c.received = 31 * MEGABYTE;
    });
    assert.strictEqual((await db.executeQuery("SELECT id FROM users")).rows.length, 5);
    await db.disconnect();
  });

  test("nothing is killed on another server behind the same address", async () => {
    const other = new FakeMySqlConnection();
    other.host = "db2";
    await killQuery(() => other, { id: "42", server: "db1:3306" });
    assert.deepStrictEqual(other.queries, [SESSION_QUERY]);
  });

  test("a failing second connection is not an error", async () => {
    await killQuery(() => {
      throw new Error("CA file is gone");
    }, { id: "42", server: "db1:3306" });
  });

  for (const step of ["connect", "CONNECTION_ID", "SET SESSION", "START TRANSACTION"]) {
    test(`a server that stops answering at ${step} is given up in time`, async () => {
      let connection: FakeMySqlConnection | undefined;
      const attempt = async () => {
        const { db } = await mysqlWith(SHORT_DEADLINE, (c) => {
          connection = c;
          c.hangOn = new RegExp(step);
        });
        try {
          await db.executeQuery("SELECT 1");
        } finally {
          await db.disconnect();
        }
      };
      await assert.rejects(attempt(), step === "connect" ? /ETIMEDOUT/ : QueryTimeoutError);
      assert.ok((connection?.destroyed ?? 0) > 0);
      assert.deepStrictEqual(connection?.executed, []);
    });
  }

  test("calls hidden by the server's sql_mode are refused before they are sent", async () => {
    for (const [sqlMode, sql] of [
      ["NO_BACKSLASH_ESCAPES", "SELECT '\\' AS a, get_lock('x', 0) AS got -- '"],
      ["ANSI_QUOTES", 'SELECT 1 AS "a\\", get_lock(\'x\', 0) AS got -- "'],
      ["REAL_AS_FLOAT,ANSI_QUOTES", 'SELECT "get_lock"(\'x\', 0)'],
    ]) {
      const { db, connection } = await mysqlWith({}, (c) => {
        c.sqlMode = sqlMode;
      });
      await assert.rejects(db.executeQuery(sql), /get_lock/, sqlMode);
      await db.disconnect();
      assert.deepStrictEqual(connection.executed, []);
    }
  });

  test("EXPLAIN of a write statement uses a rolled-back READ WRITE transaction", async () => {
    const { db, connection } = await mysqlWith({ allowNonSelect: true });
    await db.explainQuery("UPDATE users SET active = 0 WHERE id = 1");
    await db.disconnect();
    assert.deepStrictEqual(connection.executed, ["EXPLAIN FORMAT=TRADITIONAL UPDATE users SET active = 0 WHERE id = 1"]);
    assert.ok(connection.queries.includes("START TRANSACTION READ WRITE"));
    assert.strictEqual(connection.queries[connection.queries.length - 1], "ROLLBACK");
  });

  test("EXPLAIN SELECT asks for the tabular format and falls back for MariaDB", async () => {
    const { db, connection } = await mysqlWith({}, (c) => {
      c.rejectTraditionalFormat = true;
    });
    await db.explainQuery("SELECT * FROM users");
    await db.disconnect();
    assert.deepStrictEqual(connection.executed, [
      "EXPLAIN FORMAT=TRADITIONAL SELECT * FROM users",
      "EXPLAIN SELECT * FROM users",
    ]);
    assert.ok(connection.queries.includes("START TRANSACTION READ ONLY"));
  });

  test("SELECT ... INTO OUTFILE is refused before anything is sent", async () => {
    const { db, connection } = await mysqlWith();
    await assert.rejects(db.executeQuery("SELECT * FROM users INTO OUTFILE '/tmp/x'"), UnsafeQueryError);
    await db.disconnect();
    assert.deepStrictEqual(connection.queries, []);
    assert.deepStrictEqual(connection.executed, []);
  });

  test("bound parameters are passed to the driver, never spliced into the SQL", async () => {
    const { db, connection } = await mysqlWith();
    await db.executeQuery("SELECT * FROM users WHERE id = ? AND name = ?", ["1 OR 1=1", "x"]);
    await db.disconnect();
    assert.deepStrictEqual(connection.executed, ["SELECT * FROM users WHERE id = ? AND name = ? LIMIT 6"]);
    assert.deepStrictEqual(connection.values, [["1 OR 1=1", "x"]]);
  });

  test("TLS options are passed when ssl is enabled", async () => {
    const required = await mysqlWith({ ssl: "require" });
    assert.deepStrictEqual(required.options.ssl, { rejectUnauthorized: false });
    const verified = await mysqlWith({ ssl: "verify", host: "db.local" });
    assert.deepStrictEqual(verified.options.ssl, { rejectUnauthorized: true, verifyIdentity: true });
    const plain = await mysqlWith();
    assert.strictEqual(plain.options.ssl, undefined);
    await Promise.all([required, verified, plain].map(({ db }) => db.disconnect()));
  });
});

suite("MySQL result reading", () => {
  const collect = (maxRows: number) => {
    const command = new EventEmitter();
    let drops = 0;
    const result = collectRows(command, maxRows, () => drops++);
    command.emit("fields", [{ name: "id" }, { name: "id", columnType: 4 }]);
    return { command, result, drops: () => drops };
  };

  test("a result that ends in time keeps the connection", async () => {
    const { command, result, drops } = collect(2);
    command.emit("result", ["1", Math.fround(1.1)]);
    command.emit("result", ["2", null]);
    command.emit("end");
    assert.deepStrictEqual(await result, { columns: ["id", "id"], rows: [["1", 1.1], ["2", null]], dropped: false });
    assert.strictEqual(drops(), 0);
  });

  test("the first row too many drops the connection and is not kept", async () => {
    const { command, result, drops } = collect(2);
    for (let i = 0; i < 1000; i++) {
      command.emit("result", [String(i), 0]);
    }
    const { rows, dropped } = await result;
    assert.deepStrictEqual([rows.length, dropped, drops()], [2, true, 1]);
  });

  test("a server that pauses after the last wanted row is not waited for", async () => {
    const { command, result, drops } = collect(1);
    command.emit("result", ["1", 0]);
    assert.strictEqual((await result).dropped, true);
    assert.strictEqual(drops(), 1);
  });

  test("an error rejects, also when it comes late", async () => {
    const { command, result } = collect(2);
    command.emit("error", new Error("boom"));
    command.emit("end");
    await assert.rejects(result, /boom/);
    command.emit("error", new Error("again"));
  });

  test("a FLOAT shows the digits it has", () => {
    assert.strictEqual(shortestFloat(Math.fround(1.1)), 1.1);
    assert.strictEqual(shortestFloat(Math.fround(16777217)), 16777216);
    assert.strictEqual(shortestFloat(null), null);
  });
});

suite("PostgreSQL driver parameters and TLS", () => {
  test("values go to the extended protocol, not the SQL text", async () => {
    const { db, client } = await pgWith();
    await db.executeQuery("SELECT * FROM users WHERE email = $1", ["a@b.c' OR '1'='1"]);
    await db.disconnect();
    const sent = client.sent.find((q) => typeof q !== "string" && q.text.startsWith("DECLARE")) as PgQuery;
    assert.ok(sent.text.endsWith("CURSOR FOR SELECT * FROM users WHERE email = $1"));
    assert.deepStrictEqual(sent.values, ["a@b.c' OR '1'='1"]);
  });

  test("placeholders without values are still refused", async () => {
    const { db, client } = await pgWith();
    await assert.rejects(db.executeQuery("SELECT * FROM users WHERE email = $1"), UnsafeQueryError);
    await db.disconnect();
    assert.deepStrictEqual(client.sent, []);
  });

  test("TLS verify mode", async () => {
    const { db, clientConfig } = await pgWith({ ssl: "verify" });
    await db.disconnect();
    assert.deepStrictEqual(clientConfig.ssl, { rejectUnauthorized: true });
  });

  /** What the real pg client sends to a server that asks for a password. */
  async function firstMessages(settings: Partial<ConnectionSettings>): Promise<string[]> {
    const messages: string[] = [];
    const server = createServer((socket) => {
      socket.on("error", () => undefined);
      socket.once("data", (startup) => {
        // Length and protocol version, then names and values.
        messages.push(...startup.subarray(8).toString().split("\0").filter(Boolean));
        socket.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 3]));
        socket.once("data", (password) => {
          messages.push(`password=${password.subarray(5, -1)}`);
          socket.destroy();
        });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const db = new PostgreSQLConnection({ ...baseSettings, driver: "postgresql", port, ...settings });
      await assert.rejects(db.connect());
      await db.disconnect();
    } finally {
      server.close();
    }
    return messages;
  }

  test("nothing is filled in from the environment", async () => {
    const saved = { ...process.env };
    Object.assign(process.env, {
      PGPASSWORD: "for-another-server",
      PGUSER: "another-user",
      PGDATABASE: "another-database",
      PGOPTIONS: "-c search_path=other",
      PGREPLICATION: "database",
      PGCLIENT_ENCODING: "LATIN1",
      PGSSLMODE: "require",
      PGSSLNEGOTIATION: "direct",
    });
    try {
      const common = ["application_name", "SQLens", "client_encoding", "UTF8"];
      assert.deepStrictEqual(await firstMessages({}), ["user", "readonly", "database", "app_db", ...common, "password=secret"]);
      assert.deepStrictEqual(
        await firstMessages({ password: "", database: "" }),
        ["user", "readonly", "database", "readonly", ...common, "password="]
      );
    } finally {
      process.env = saved;
    }
  });
});
