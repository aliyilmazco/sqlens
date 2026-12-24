import * as assert from "assert";
import { maskSqlComments, maskSqlLiterals } from "../analysis/sqlText";

suite("sqlText masking", () => {
  test("keeps length and newlines", () => {
    const sql = "SELECT 'a;b' -- x\nFROM t /* c\n d */ WHERE n = \"q\"";
    const masked = maskSqlLiterals(sql);
    assert.strictEqual(masked.length, sql.length);
    assert.strictEqual(masked.split("\n").length, sql.split("\n").length);
  });

  test("blanks comments but keeps strings with maskSqlComments", () => {
    assert.strictEqual(maskSqlComments("DELETE FROM logs -- WHERE id = 1"), "DELETE FROM logs                ");
    assert.strictEqual(maskSqlComments("/* bulk */ UPDATE t SET a = 1"), "           UPDATE t SET a = 1");
    assert.strictEqual(maskSqlComments("SELECT 'x -- y'"), "SELECT 'x -- y'");
    assert.strictEqual(maskSqlComments("SELECT 1 # note"), "SELECT 1       ");
  });

  test("blanks string contents with maskSqlLiterals", () => {
    assert.strictEqual(maskSqlLiterals("SELECT 'truncate table x'"), "SELECT '                '");
    assert.strictEqual(maskSqlLiterals("SELECT 'it''s; DELETE'"), `SELECT '${" ".repeat(13)}'`);
    assert.strictEqual(maskSqlLiterals("SELECT 'a\\'; DELETE'"), "SELECT '           '");
    assert.strictEqual(maskSqlLiterals("SELECT `my;col` FROM t"), "SELECT `my;col` FROM t");
  });

  test("'--' without whitespace is not a comment", () => {
    assert.strictEqual(maskSqlComments("SELECT 5--1"), "SELECT 5--1");
  });

  test("PostgreSQL # operators are not comments", () => {
    for (const sql of [
      "UPDATE docs SET data = data #- '{a,b}' WHERE id = 5",
      "SELECT data #>> '{b}' AS b FROM users WHERE id = 1",
      "SELECT data #> $1 FROM users",
      "SELECT data #>>? FROM users",
      "SELECT data #> array['a', 'b'] FROM users",
    ]) {
      assert.strictEqual(maskSqlComments(sql), sql);
    }
  });

  test("SQL Server temporary tables are not comments", () => {
    for (const sql of [
      "DELETE FROM #tmp_orders WHERE id = 1",
      "UPDATE #tmp SET a = 1 WHERE #tmp.id = 2",
      "SELECT o.id FROM orders o JOIN #ids i ON i.id = o.id WHERE o.total > 5",
      "INSERT INTO ##shared (id) VALUES (1)",
      "DROP TABLE IF EXISTS #tmp",
    ]) {
      assert.strictEqual(maskSqlComments(sql), sql);
    }
  });

  test("# still starts a MySQL comment", () => {
    for (const [before, comment, after] of [
      ["DELETE FROM logs ", "#WHERE id = 1", ""],
      ["DELETE FROM logs ", "# WHERE id = 1", ""],
      ["SELECT 1 ", "#---- x", "\nFROM t"],
      ["SELECT 1 ", "#> note", "\nFROM t"],
      ["SELECT id ", "#from here", "\nFROM t"],
    ]) {
      assert.strictEqual(maskSqlComments(before + comment + after), before + " ".repeat(comment.length) + after);
    }
  });

  test("handles unterminated strings and comments", () => {
    assert.strictEqual(maskSqlLiterals("SELECT 'abc"), "SELECT '   ");
    assert.strictEqual(maskSqlComments("SELECT 1 /* open"), "SELECT 1        ");
    assert.strictEqual(maskSqlLiterals(""), "");
  });
});
