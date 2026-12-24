import * as assert from "assert";
import { dedentSql, listNames, summarizeSql } from "../analysis/sqlSummary";

/** SQL, type, tables, columns. */
const STATEMENTS: Array<[string, string, string[], string[]?]> = [
  ["SELECT id, name FROM users", "SELECT", ["users"], ["id", "name"]],
  ["SELECT id,\n  name,\n  email\nFROM users\nWHERE id = 1", "SELECT", ["users"], ["id", "name", "email"]],
  ["SELECT COALESCE(a, b) AS x, COUNT(*) FROM t", "SELECT", ["t"], ["COALESCE(a, b) AS x", "COUNT(*)"]],
  ["SELECT DISTINCT a, u.* FROM t u", "SELECT", ["t"], ["a", "u.*"]],
  ["SELECT 1", "SELECT", [], ["1"]],
  ["SELECT * FROM a, b WHERE a.id = b.id", "SELECT", ["a", "b"], ["*"]],
  ["SELECT u.id FROM users u LEFT JOIN orders AS o ON o.user_id = u.id", "SELECT", ["users", "orders"], ["u.id"]],
  ["SELECT id FROM `shop`.`Users`", "SELECT", ["shop.Users"], ["id"]],
  ["SELECT id FROM \"public\".\"users\"", "SELECT", ["public.users"], ["id"]],
  ["SELECT id FROM [dbo].[users]", "SELECT", ["dbo.users"], ["id"]],
  ["SELECT 'x FROM y' AS t, id FROM z -- FROM w", "SELECT", ["z"], ["'x FROM y' AS t", "id"]],
  ["SELECT EXTRACT(YEAR FROM created_at) FROM orders", "SELECT", ["orders"], ["EXTRACT(YEAR FROM created_at)"]],
  ["SELECT (SELECT COUNT(*) FROM b WHERE b.a_id = a.id) AS n, a.id FROM a", "SELECT", ["a", "b"],
    ["(SELECT COUNT(*) FROM b WHERE b.a_id = a.id) AS n", "a.id"]],
  ["SELECT id FROM (SELECT id FROM a UNION SELECT id FROM b) x", "SELECT", ["a", "b"], ["id"]],
  ["SELECT id FROM generate_series(1, 3) g", "SELECT", [], ["id"]],
  // comments and parentheses before the statement
  ["/* list */ SELECT id FROM users", "SELECT", ["users"], ["id"]],
  ["-- list\nSELECT id FROM users", "SELECT", ["users"], ["id"]],
  ["(SELECT id FROM a) UNION (SELECT id FROM b)", "SELECT", ["a", "b"], ["id"]],
  // names that WITH defines are no tables
  ["WITH x AS (SELECT id FROM a) SELECT id FROM x JOIN c ON c.id = x.id", "SELECT", ["c", "a"], ["id"]],
  ["WITH RECURSIVE t (n) AS (SELECT 1), u AS MATERIALIZED (SELECT n FROM t) SELECT n FROM u", "SELECT", [], ["n"]],
  ["WITH x AS (SELECT id FROM a) DELETE FROM b WHERE id IN (SELECT id FROM x)", "DELETE", ["b", "a"]],
  ["CREATE TABLE copy AS (SELECT id FROM users)", "CREATE", ["copy", "users"]],
  // names from PHP
  ["SELECT ID FROM {$wpdb->posts}", "SELECT", ["{$wpdb->posts}"], ["ID"]],
  ["SELECT o.id FROM {$wpdb->prefix}orders o JOIN {$wpdb->prefix}items i ON i.order_id = o.id", "SELECT",
    ["{$wpdb->prefix}orders", "{$wpdb->prefix}items"], ["o.id"]],
  ["SELECT id FROM app_{$name}_log l", "SELECT", ["app_{$name}_log"], ["id"]],
  ["SELECT id FROM $table WHERE id = $id", "SELECT", ["$table"], ["id"]],
  // statements that write
  ["UPDATE LOW_PRIORITY users SET x = 1", "UPDATE", ["users"]],
  ["UPDATE a JOIN b ON b.id = a.id SET a.x = 1", "UPDATE", ["a", "b"]],
  ["INSERT INTO logs (a, b) VALUES (1, 2)", "INSERT", ["logs"]],
  ["INSERT IGNORE INTO shop.logs SELECT id FROM users", "INSERT", ["users", "shop.logs"]],
  ["REPLACE INTO cache (key_col, value) VALUES ('k', 'v')", "REPLACE", ["cache"]],
  ["DELETE FROM sessions WHERE expired = 1", "DELETE", ["sessions"]],
  ["DELETE a FROM a JOIN b ON a.id = b.id", "DELETE", ["a", "b"]],
  // statements about tables
  ["TRUNCATE logs", "TRUNCATE", ["logs"]],
  ["TRUNCATE TABLE logs", "TRUNCATE", ["logs"]],
  ["DROP TABLE IF EXISTS tmp, `tmp 2`", "DROP", ["tmp", "tmp 2"]],
  ["ALTER TABLE users ADD x INT", "ALTER", ["users"]],
  ["CREATE TEMPORARY TABLE IF NOT EXISTS foo (id INT, FROM_x INT)", "CREATE", ["foo"]],
  ["LOCK TABLES users WRITE", "LOCK", ["users"]],
  ["DESCRIBE users", "DESCRIBE", ["users"]],
  ["EXPLAIN SELECT id FROM users", "EXPLAIN", ["users"]],
  // statements without a table
  ["DROP DATABASE shop", "DROP", []],
  ["SHOW TABLES", "SHOW", []],
  ["START TRANSACTION", "START TRANSACTION", []],
  ["BEGIN", "BEGIN", []],
  ["COMMIT", "COMMIT", []],
  ["SAVEPOINT a", "SAVEPOINT", []],
  ["CALL cleanup()", "CALL", []],
  ["GRANT ALL ON db.* TO x", "GRANT", []],
  ["SET NAMES utf8", "SET", []],
  // no statement
  ["price DESC", "", []],
  ["price > ? AND id IN (SELECT id FROM t)", "", ["t"]],
  ["{$select} FROM users", "", ["users"]],
  ["some random text", "", []],
  ["", "", []],
];

suite("SQL summary", () => {
  for (const [sql, type, tables, columns = []] of STATEMENTS) {
    test(sql.replace(/\s+/g, " ") || "empty text", () => {
      assert.deepStrictEqual(summarizeSql(sql), { type, tables, columns });
    });
  }

  test("shortens long columns and long lists", () => {
    const long = `CONCAT(${Array.from({ length: 30 }, (_, i) => `column_${i}`).join(", ")})`;
    const [column] = summarizeSql(`SELECT ${long} FROM t`).columns;
    assert.strictEqual(column.length, 60);
    assert.ok(column.endsWith("…"));
    const names = Array.from({ length: 15 }, (_, i) => `t${i}`);
    assert.strictEqual(listNames(names.slice(0, 2)), "t0, t1");
    assert.strictEqual(listNames(names), `${names.slice(0, 12).join(", ")} and 3 more`);
  });

  test("text that is being typed does not throw", () => {
    const sql = "WITH x AS (SELECT a, `b FROM (t WHERE [c = 'd) UNION INSERT INTO y (z) VALUES (1";
    for (let end = 0; end <= sql.length; end++) {
      assert.doesNotThrow(() => summarizeSql(sql.slice(0, end)), sql.slice(0, end));
    }
  });

  suite("without the indentation of the PHP code", () => {
    const cases: Array<[string, string, string]> = [
      ["one line", "SELECT 1", "SELECT 1"],
      ["spaces around one line", "  SELECT 1  \n", "SELECT 1"],
      ["lines below the opening quote", "SELECT a\n        FROM t\n        WHERE b = 1", "SELECT a\nFROM t\nWHERE b = 1"],
      ["text that begins on its own line", "\n      SELECT a\n        FROM t\n       WHERE b = 1\n    ", "SELECT a\n  FROM t\n WHERE b = 1"],
      ["indentation inside the statement stays", "SELECT a FROM (\n      SELECT a\n    ) t", "SELECT a FROM (\n  SELECT a\n) t"],
      ["blank lines", "SELECT a\n\n    FROM t\n  \n    WHERE b = 1", "SELECT a\n\nFROM t\n\nWHERE b = 1"],
      ["tabs", "SELECT a\n\t\tFROM t\n\t\t\tWHERE b = 1", "SELECT a\nFROM t\n\tWHERE b = 1"],
      ["tabs and spaces share nothing", "SELECT a\n\tFROM t\n  WHERE b = 1", "SELECT a\n\tFROM t\n  WHERE b = 1"],
      ["Windows line ends", "SELECT a\r\n    FROM t\r\n    WHERE b = 1", "SELECT a\nFROM t\nWHERE b = 1"],
      ["nothing", " \n ", ""],
    ];
    for (const [name, sql, expected] of cases) {
      test(name, () => assert.strictEqual(dedentSql(sql), expected));
    }

    test("a long run of blank lines is no problem", () => {
      const started = Date.now();
      assert.strictEqual(dedentSql(" \r\n".repeat(50_000) + "SELECT 1"), "SELECT 1");
      assert.ok(Date.now() - started < 1000);
    });
  });
});
