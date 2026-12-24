import * as assert from "assert";
import { hidesCondition, looksLikeSqlStatement, quoteContexts } from "../analysis/coreSql";

suite("Core SQL text helpers", () => {
  test("recognizes statements after comments and parentheses", () => {
    assert.ok(looksLikeSqlStatement("  SELECT 1"));
    assert.ok(looksLikeSqlStatement("(SELECT 1) UNION (SELECT 2)"));
    assert.ok(looksLikeSqlStatement("/* hint */ SELECT 1"));
    assert.ok(looksLikeSqlStatement("-- comment\nDELETE FROM t"));
    assert.ok(looksLikeSqlStatement("SHOW TABLES"));
    assert.ok(looksLikeSqlStatement("SET NAMES utf8mb4"));
    assert.ok(looksLikeSqlStatement("CALL sp_get_users()"));
    assert.ok(looksLikeSqlStatement("USE mydb"));
  });

  test("requires a whole keyword", () => {
    assert.ok(!looksLikeSqlStatement("selection of items"));
    assert.ok(!looksLikeSqlStatement("users"));
    assert.ok(!looksLikeSqlStatement("settings"));
    assert.ok(!looksLikeSqlStatement("callback"));
    assert.ok(!looksLikeSqlStatement("Show me the logs"));
    assert.ok(!looksLikeSqlStatement("Set the value"));
    assert.ok(!looksLikeSqlStatement("//user[name='x']"));
    assert.ok(!looksLikeSqlStatement("ls -la /tmp"));
    assert.ok(!looksLikeSqlStatement("page"));
    assert.ok(!looksLikeSqlStatement(""));
  });

  test("quote context of dynamic spans", () => {
    const text = "SELECT * FROM t WHERE a = '$a' AND b = $b AND c = \"$c\" AND `$d` -- $e";
    const span = (s: string) => ({ start: text.indexOf(s), end: text.indexOf(s) + s.length });
    assert.deepStrictEqual(
      quoteContexts(text, [span("$a"), span("$b"), span("$c"), span("$d"), span("$e")]),
      ["'", null, "\"", null, null]
    );
  });

  test("quotes inside spans and escaped quotes do not change state", () => {
    const text = "WHERE a = {$x['k']} AND b = 'it''s $y' AND c = 'a\\'$z'";
    const span = (s: string) => ({ start: text.indexOf(s), end: text.indexOf(s) + s.length });
    assert.deepStrictEqual(quoteContexts(text, [span("{$x['k']}"), span("$y"), span("$z")]), [null, "'", "'"]);
  });

  test("literals of PostgreSQL and of ESCAPE", () => {
    const quotes = (text: string): Array<string | null> => {
      const start = text.indexOf("$x");
      return quoteContexts(text, [{ start, end: start + 2 }]);
    };
    assert.deepStrictEqual(quotes("WHERE a = E'$x'"), ["E'"]);
    assert.deepStrictEqual(quotes("WHERE a IN (e'a\\'b$x')"), ["E'"]);
    assert.deepStrictEqual(quotes("WHERE name='$x'"), ["'"]);
    assert.deepStrictEqual(quotes("WHERE a = E'a' AND b = '$x'"), ["'"]);
    assert.deepStrictEqual(quotes("WHERE a LIKE 'b' ESCAPE '\\' AND c = $x"), [null]);
    assert.deepStrictEqual(quotes("WHERE a LIKE 'b' ESCAPE '\\\\' AND c = $x"), [null]);
    assert.deepStrictEqual(quotes("WHERE a LIKE 'b' ESCAPE '\\' AND c = '$x'"), ["'"]);
  });

  test("conditions a comment would take away", () => {
    const hides = (text: string): boolean => hidesCondition(text, text.indexOf("$x") + 2);
    assert.ok(hides("SELECT a FROM t WHERE id = $x AND owner = 7"));
    assert.ok(hides("UPDATE t SET n = $x WHERE id = 7"));
    assert.ok(hides("SELECT a FROM t WHERE id = $x AND b IN (1, 2)"));
    assert.ok(hides("SELECT COUNT(*) FROM t GROUP BY b LIMIT $x HAVING c > 1"));
    assert.ok(!hides("SELECT a FROM t WHERE b = 1 AND id = $x ORDER BY brand LIMIT 5"));
    assert.ok(!hides("SELECT a FROM t WHERE (id = $x) AND owner = 7"));
    assert.ok(!hides("SELECT a FROM t WHERE id IN (SELECT id FROM u WHERE b = $x AND c = 1)"));
    assert.ok(!hides("SELECT a FROM t WHERE id = $x\nAND owner = 7"));
  });
});
