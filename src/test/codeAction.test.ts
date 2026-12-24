import * as assert from "assert";
import { computeQuickFixes } from "../providers/quickFixes";

/** The single fix's resulting SQL, or undefined when no fix is offered. */
function fixed(sql: string, rule: string): string | undefined {
  const fixes = computeQuickFixes(sql, rule);
  assert.ok(fixes.length <= 1, "at most one fix per rule");
  return fixes[0]?.newText;
}

suite("CodeAction QuickFix transforms", () => {
  // ---- NULL_COMPARISON ----

  test("= NULL in WHERE becomes IS NULL", () => {
    assert.strictEqual(
      fixed("SELECT * FROM users WHERE status = NULL", "NULL_COMPARISON"),
      "SELECT * FROM users WHERE status IS NULL"
    );
  });

  test("!= NULL and <> NULL become IS NOT NULL", () => {
    assert.strictEqual(
      fixed("SELECT * FROM users WHERE a != NULL AND b <> NULL", "NULL_COMPARISON"),
      "SELECT * FROM users WHERE a IS NOT NULL AND b IS NOT NULL"
    );
  });

  test("SET assignments are not touched, the WHERE comparison is", () => {
    assert.strictEqual(
      fixed("UPDATE users SET deleted_at = NULL WHERE archived_at = NULL", "NULL_COMPARISON"),
      "UPDATE users SET deleted_at = NULL WHERE archived_at IS NULL"
    );
  });

  test("UPDATE ... SET x = NULL alone gets no fix", () => {
    assert.strictEqual(fixed("UPDATE users SET deleted_at = NULL WHERE id = 1", "NULL_COMPARISON"), undefined);
  });

  test(">= NULL / <= NULL / <=> NULL are not rewritten into broken SQL", () => {
    assert.strictEqual(fixed("SELECT * FROM t WHERE a >= NULL", "NULL_COMPARISON"), undefined);
    assert.strictEqual(fixed("SELECT * FROM t WHERE a <= NULL", "NULL_COMPARISON"), undefined);
    assert.strictEqual(fixed("SELECT * FROM t WHERE a <=> NULL", "NULL_COMPARISON"), undefined);
  });

  test("no space before the operator still yields valid SQL", () => {
    assert.strictEqual(
      fixed("SELECT * FROM t WHERE a=NULL", "NULL_COMPARISON"),
      "SELECT * FROM t WHERE a IS NULL"
    );
  });

  test("JOIN ... ON, HAVING and CASE WHEN are predicates", () => {
    assert.strictEqual(
      fixed("SELECT * FROM a JOIN b ON b.x = NULL", "NULL_COMPARISON"),
      "SELECT * FROM a JOIN b ON b.x IS NULL"
    );
    assert.strictEqual(
      fixed("SELECT CASE WHEN a = NULL THEN 1 ELSE 0 END FROM t", "NULL_COMPARISON"),
      "SELECT CASE WHEN a IS NULL THEN 1 ELSE 0 END FROM t"
    );
  });

  test("select-list comparison and string literals are left alone", () => {
    assert.strictEqual(fixed("SELECT a = NULL AS flag FROM t", "NULL_COMPARISON"), undefined);
    assert.strictEqual(fixed("SELECT * FROM t WHERE note = 'x = NULL'", "NULL_COMPARISON"), undefined);
  });

  test("lower-case null keeps lower case; subquery in WHERE handled", () => {
    assert.strictEqual(
      fixed("select * from t where a in (select b from c) and d = null", "NULL_COMPARISON"),
      "select * from t where a in (select b from c) and d is null"
    );
  });

  test("NULL comparison fix is a quick fix but not preferred (it changes results)", () => {
    const [fix] = computeQuickFixes("SELECT * FROM t WHERE a = NULL", "NULL_COMPARISON");
    assert.strictEqual(fix.kind, "quickfix");
    assert.strictEqual(fix.isPreferred, false);
  });

  test("already correct IS NULL gets no fix", () => {
    assert.strictEqual(fixed("SELECT * FROM users WHERE status IS NULL", "NULL_COMPARISON"), undefined);
  });

  // ---- UNION_VS_UNION_ALL ----

  test("UNION becomes UNION ALL as a non-preferred refactor", () => {
    const [fix] = computeQuickFixes("SELECT id FROM a UNION SELECT id FROM b", "UNION_VS_UNION_ALL");
    assert.strictEqual(fix.newText, "SELECT id FROM a UNION ALL SELECT id FROM b");
    assert.strictEqual(fix.kind, "refactor");
    assert.strictEqual(fix.isPreferred, false);
    assert.match(fix.title, /duplicate/i, "title says results can change");
  });

  test("UNION inside a string literal or comment is not rewritten", () => {
    assert.strictEqual(
      fixed("SELECT 'a UNION b' AS t FROM a /* UNION */ UNION SELECT 'UNION' FROM b", "UNION_VS_UNION_ALL"),
      "SELECT 'a UNION b' AS t FROM a /* UNION */ UNION ALL SELECT 'UNION' FROM b"
    );
  });

  test("UNION ALL and UNION DISTINCT are kept", () => {
    assert.strictEqual(fixed("SELECT id FROM a UNION ALL SELECT id FROM b", "UNION_VS_UNION_ALL"), undefined);
    assert.strictEqual(fixed("SELECT id FROM a UNION DISTINCT SELECT id FROM b", "UNION_VS_UNION_ALL"), undefined);
  });

  test("multiple UNIONs are all rewritten", () => {
    assert.strictEqual(
      fixed("SELECT id FROM a UNION SELECT id FROM b union SELECT id FROM c", "UNION_VS_UNION_ALL"),
      "SELECT id FROM a UNION ALL SELECT id FROM b union all SELECT id FROM c"
    );
  });

  // ---- REDUNDANT_DISTINCT ----

  test("DISTINCT is removed when every GROUP BY key is selected (preferred)", () => {
    const [fix] = computeQuickFixes(
      "SELECT DISTINCT dept, COUNT(*) FROM employees GROUP BY dept",
      "REDUNDANT_DISTINCT"
    );
    assert.strictEqual(fix.newText, "SELECT dept, COUNT(*) FROM employees GROUP BY dept");
    assert.strictEqual(fix.isPreferred, true);
  });

  test("DISTINCT is kept when GROUP BY has a column that is not selected", () => {
    assert.strictEqual(
      fixed("SELECT DISTINCT category FROM products GROUP BY category, brand", "REDUNDANT_DISTINCT"),
      undefined
    );
  });

  test("aliases, positions and backticks count as selected keys", () => {
    assert.strictEqual(
      fixed("SELECT DISTINCT `u`.`dept` AS d, COUNT(*) n FROM u GROUP BY d", "REDUNDANT_DISTINCT"),
      "SELECT `u`.`dept` AS d, COUNT(*) n FROM u GROUP BY d"
    );
    assert.strictEqual(
      fixed("SELECT DISTINCT a, b FROM t GROUP BY 1, 2", "REDUNDANT_DISTINCT"),
      "SELECT a, b FROM t GROUP BY 1, 2"
    );
  });

  test("DISTINCT ON, SELECT *, WITH ROLLUP and UNION get no fix", () => {
    assert.strictEqual(fixed("SELECT DISTINCT ON (a) a, b FROM t GROUP BY a, b", "REDUNDANT_DISTINCT"), undefined);
    assert.strictEqual(fixed("SELECT DISTINCT * FROM t GROUP BY a", "REDUNDANT_DISTINCT"), undefined);
    assert.strictEqual(fixed("SELECT DISTINCT a FROM t GROUP BY a WITH ROLLUP", "REDUNDANT_DISTINCT"), undefined);
    assert.strictEqual(
      fixed("SELECT DISTINCT a FROM t GROUP BY a UNION SELECT b FROM u", "REDUNDANT_DISTINCT"),
      undefined
    );
  });

  // ---- COUNT_FOR_EXISTS ----

  test("COUNT(*) becomes EXISTS and keeps the whole multi-line query", () => {
    const [fix] = computeQuickFixes(
      "SELECT COUNT(*) FROM orders\n  WHERE user_id = ?\n  AND status = 'open'",
      "COUNT_FOR_EXISTS"
    );
    assert.strictEqual(fix.newText, "SELECT EXISTS(SELECT 1 FROM orders\n  WHERE user_id = ?\n  AND status = 'open')");
    assert.strictEqual(fix.kind, "refactor");
    assert.strictEqual(fix.isPreferred, false);
    assert.match(fix.title, /0\/1/);
  });

  test("COUNT alias and trailing semicolon are preserved", () => {
    assert.strictEqual(
      fixed("SELECT COUNT(*) AS cnt FROM t WHERE a = 1;", "COUNT_FOR_EXISTS"),
      "SELECT EXISTS(SELECT 1 FROM t WHERE a = 1) AS cnt;"
    );
  });

  test("a trailing comment stays outside the closing parenthesis", () => {
    assert.strictEqual(
      fixed("SELECT COUNT(*) FROM t WHERE a = 1 -- check", "COUNT_FOR_EXISTS"),
      "SELECT EXISTS(SELECT 1 FROM t WHERE a = 1) -- check"
    );
  });

  test("GROUP BY / HAVING / LIMIT / UNION / other columns: no rewrite", () => {
    assert.strictEqual(fixed("SELECT COUNT(*) FROM t GROUP BY a", "COUNT_FOR_EXISTS"), undefined);
    assert.strictEqual(fixed("SELECT COUNT(*) FROM t HAVING COUNT(*) > 1", "COUNT_FOR_EXISTS"), undefined);
    assert.strictEqual(fixed("SELECT COUNT(*) FROM t LIMIT 1", "COUNT_FOR_EXISTS"), undefined);
    assert.strictEqual(fixed("SELECT COUNT(*) FROM a UNION SELECT COUNT(*) FROM b", "COUNT_FOR_EXISTS"), undefined);
    assert.strictEqual(fixed("SELECT a, COUNT(*) FROM t", "COUNT_FOR_EXISTS"), undefined);
    assert.strictEqual(fixed("SELECT COUNT(*) OVER () FROM t", "COUNT_FOR_EXISTS"), undefined);
  });

  // ---- Unsupported rules ----

  test("returns empty for unsupported or unknown rule types", () => {
    assert.deepStrictEqual(computeQuickFixes("SELECT * FROM users", "SELECT_STAR"), []);
    assert.deepStrictEqual(computeQuickFixes("SELECT * FROM users", "UNKNOWN_RULE"), []);
  });
});
