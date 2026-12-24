import * as assert from "assert";
import { AntiPatternDetector } from "../analysis/antiPatterns";
import { createDefaultSafetySignals, PHPASTAnalyzer, SQLCall } from "../analysis/phpAst";
import { AntiPattern } from "../analysis/rules/ruleTypes";
import { findNullComparisons } from "../analysis/rules/correctnessRules";

function makeCall(sql: string, over: Partial<SQLCall> = {}): SQLCall {
  return {
    sql,
    line: 1,
    column: 0,
    framework: "pdo",
    method: "query",
    hasBinding: false,
    isSafe: true,
    variables: [],
    enclosingLoop: false,
    loopType: null,
    surroundingCode: "",
    usesSprintfInterpolation: false,
    safetySignals: createDefaultSafetySignals(),
    ...over,
  };
}

function run(sql: string, over: Partial<SQLCall> = {}, disabled: string[] = []): AntiPattern[] {
  return new AntiPatternDetector(disabled).detectAntiPatterns(makeCall(sql, over));
}

function find(type: string, sql: string, over: Partial<SQLCall> = {}, disabled: string[] = []): AntiPattern | undefined {
  return run(sql, over, disabled).find(p => p.type === type);
}

function fires(type: string, sql: string, over: Partial<SQLCall> = {}): AntiPattern {
  const found = find(type, sql, over);
  assert.ok(found, `${type} should fire for: ${sql}\n  got: ${run(sql, over).map(p => p.type).join(", ")}`);
  return found!;
}

function silent(type: string, sql: string, over: Partial<SQLCall> = {}): void {
  const found = find(type, sql, over);
  assert.ok(!found, `${type} should not fire for: ${sql}`);
}

// Every keyword-based rule: one SQL that fires, and variants where the trigger
// only appears inside a string literal or a comment.
const MASKING_CASES: Array<{ type: string; fires: string; silent: string[]; over?: Partial<SQLCall> }> = [
  { type: "UPDATE_NO_WHERE", fires: "UPDATE users SET a = 1 -- WHERE id = 1", silent: ["SELECT id FROM t WHERE note = 'UPDATE users SET a = 1'", "SELECT id FROM t WHERE id = 1 /* UPDATE users SET a = 1 */"] },
  { type: "DELETE_NO_WHERE", fires: "DELETE FROM logs /* WHERE id = 1 */", silent: ["SELECT id FROM t WHERE note = 'x; DELETE FROM users'", "SELECT id FROM t WHERE id = 1 # DELETE FROM users"] },
  { type: "DESTRUCTIVE_DDL", fires: "TRUNCATE TABLE logs", silent: ["SELECT id FROM audit WHERE action = 'truncate table'", "SELECT id FROM t WHERE id = 1 -- DROP TABLE users"] },
  { type: "INSERT_NO_COLUMNS", fires: "INSERT INTO users VALUES (1, 'a')", silent: ["SELECT id FROM t WHERE q = 'INSERT INTO users VALUES (1)'", "INSERT INTO users /* VALUES */ (id) VALUES (1)"] },
  { type: "REPLACE_STATEMENT", fires: "REPLACE INTO users (id) VALUES (1)", silent: ["SELECT REPLACE(name, 'a', 'b') FROM t", "SELECT id FROM t WHERE q = 'REPLACE INTO users'"] },
  { type: "ALTER_DROP_COLUMN", fires: "ALTER TABLE users DROP COLUMN email", silent: ["ALTER TABLE users ADD COLUMN note VARCHAR(10) DEFAULT 'DROP COLUMN x'", "ALTER TABLE users ADD INDEX idx (a) -- DROP COLUMN email"] },
  { type: "RENAME_TABLE", fires: "RENAME TABLE a TO b", silent: ["SELECT id FROM t WHERE q = 'RENAME TABLE a TO b'", "SELECT 1 -- RENAME TABLE a TO b"] },
  { type: "SELECT_STAR", fires: "SELECT * FROM users", silent: ["SELECT id FROM t WHERE q = 'SELECT * FROM x'", "SELECT id -- SELECT * FROM x\nFROM t"] },
  { type: "OR_EXPLOSION", fires: "SELECT id FROM t WHERE a = 1 OR a = 2 OR a = 3 OR a = 4", silent: ["SELECT id FROM t WHERE a = 'x OR y OR z OR w'", "SELECT id FROM t WHERE a = 1 /* OR b OR c OR d */"] },
  { type: "EZSQL_CACHE_BYPASS", fires: "SELECT id FROM t WHERE created_at > NOW()", silent: ["SELECT id FROM t WHERE note = 'NOW() RAND()'", "SELECT id FROM t -- RAND()"], over: { framework: "ezsql" } },
  { type: "ORDER_BY_RAND", fires: "SELECT id FROM t ORDER BY RAND()", silent: ["SELECT id FROM t WHERE q = 'ORDER BY RAND()'", "SELECT id FROM t ORDER BY id -- ORDER BY RAND()"] },
  { type: "LEADING_WILDCARD", fires: "SELECT id FROM t WHERE name LIKE '%x'", silent: ["SELECT id FROM t WHERE name = 'LIKE ''%x'''", "SELECT id FROM t WHERE name LIKE 'x%' -- LIKE '%x'"] },
  { type: "FUNCTION_ON_COLUMN", fires: "SELECT id FROM t WHERE DATE(created_at) = ?", silent: ["SELECT id FROM t WHERE note = 'DATE(created_at)'", "SELECT id FROM t WHERE id = 1 -- AND DATE(created_at) = 1"] },
  { type: "LARGE_OFFSET", fires: "SELECT id FROM t ORDER BY id LIMIT 10 OFFSET 5000", silent: ["SELECT id FROM t WHERE q = 'OFFSET 5000' ORDER BY id", "SELECT id FROM t ORDER BY id LIMIT 10 /* OFFSET 5000 */"] },
  { type: "CARTESIAN_JOIN", fires: "SELECT a.id FROM a, b", silent: ["SELECT id FROM a /* , b */", "SELECT 'FROM a, b' AS x FROM a"] },
  { type: "UNION_VS_UNION_ALL", fires: "SELECT a FROM t UNION SELECT b FROM u", silent: ["SELECT a FROM t WHERE x = 'UNION'", "SELECT a FROM t -- UNION SELECT b FROM u"] },
  { type: "COUNT_FOR_EXISTS", fires: "SELECT COUNT(*) FROM orders WHERE uid = 1", silent: ["SELECT id FROM orders WHERE note = 'SELECT COUNT(*) FROM x'", "SELECT id FROM orders -- SELECT COUNT(*)"], over: { surroundingCode: "$n = $pdo->query($sql); if ($n > 0) {}" } },
  { type: "OLD_STYLE_JOIN", fires: "SELECT u.id FROM users u, orders o WHERE u.id = o.uid", silent: ["SELECT id FROM users WHERE x = 'FROM users u, orders o'", "SELECT id FROM users /* , orders */ WHERE id = 1"] },
  { type: "CORRELATED_SUBQUERY", fires: "SELECT u.id, (SELECT COUNT(*) FROM orders o WHERE o.uid = u.id) FROM users u", silent: ["SELECT u.id, (SELECT COUNT(*) FROM orders o WHERE o.note = 'u.id') FROM users u", "SELECT u.id, (SELECT COUNT(*) FROM orders o -- WHERE o.uid = u.id\n) FROM users u"] },
  { type: "NULL_COMPARISON", fires: "SELECT id FROM t WHERE a = NULL", silent: ["SELECT id FROM t WHERE a = 'x = NULL'", "SELECT id FROM t WHERE a IS NULL -- a = NULL"] },
  { type: "BETWEEN_DATETIME", fires: "SELECT id FROM t WHERE d BETWEEN '2024-01-01' AND '2024-01-31'", silent: ["SELECT id FROM t WHERE q = 'BETWEEN ''2024-01-01'' AND ''2024-01-31'''", "SELECT id FROM t -- WHERE d BETWEEN '2024-01-01' AND '2024-01-31'"] },
  { type: "COUNT_COLUMN_SEMANTICS", fires: "SELECT COUNT(email) FROM users", silent: ["SELECT COUNT(*) FROM users WHERE q = 'COUNT(email)'", "SELECT COUNT(*) FROM users -- COUNT(email)"] },
  { type: "HAVING_NO_GROUP_BY", fires: "SELECT * FROM orders HAVING total > 100", silent: ["SELECT id FROM orders WHERE q = 'HAVING total > 100'", "SELECT id FROM orders /* HAVING total > 100 */"] },
  { type: "LIMIT_NO_ORDER_BY", fires: "SELECT id FROM users LIMIT 10", silent: ["SELECT id FROM users WHERE q = 'LIMIT 10'", "SELECT id FROM users -- LIMIT 10"] },
  { type: "NOT_IN_NULLABLE", fires: "SELECT id FROM t WHERE id NOT IN (SELECT uid FROM u)", silent: ["SELECT id FROM t WHERE q = 'NOT IN (SELECT 1)'", "SELECT id FROM t -- WHERE id NOT IN (SELECT uid FROM u)"] },
  { type: "REDUNDANT_DISTINCT", fires: "SELECT DISTINCT dept, COUNT(*) FROM e GROUP BY dept", silent: ["SELECT dept, COUNT(*) FROM e WHERE q = 'SELECT DISTINCT' GROUP BY dept", "SELECT /* DISTINCT */ dept, COUNT(*) FROM e GROUP BY dept"] },
  { type: "AMBIGUOUS_COLUMN", fires: "SELECT u.name FROM users u JOIN orders o ON o.uid = u.id WHERE status = 1", silent: ["SELECT u.name FROM users u JOIN orders o ON o.uid = u.id WHERE u.note = 'status = 1'", "SELECT u.name FROM users u JOIN orders o ON o.uid = u.id WHERE u.id = 1 -- AND status = 1"] },
  { type: "CASE_NO_ELSE", fires: "SELECT CASE WHEN a = 1 THEN 'x' END FROM t", silent: ["SELECT 'CASE WHEN a THEN 1 END' FROM t", "SELECT a FROM t -- CASE WHEN a THEN 1 END"] },
  { type: "GROUP_BY_NON_AGGREGATED", fires: "SELECT name, COUNT(*) FROM t GROUP BY dept", silent: ["SELECT dept, COUNT(*) FROM t WHERE q = 'SELECT name' GROUP BY dept", "SELECT dept, /* name, */ COUNT(*) FROM t GROUP BY dept"] },
  { type: "MIXED_AND_OR_PRECEDENCE", fires: "SELECT id FROM t WHERE a = 1 OR b = 2 AND c = 3", silent: ["SELECT id FROM t WHERE a = 1 AND note = 'this or that'", "SELECT id FROM t WHERE a = 1 AND b = 2 -- OR c = 3"] },
  { type: "SUGGEST_CTE", fires: "SELECT * FROM (SELECT a FROM (SELECT a FROM t) x) y", silent: ["SELECT a FROM t WHERE q = '(SELECT (SELECT 1))'", "SELECT a FROM (SELECT a FROM t) x -- (SELECT (SELECT 1))"] },
  { type: "SUGGEST_KEYSET_PAGINATION", fires: "SELECT id FROM t ORDER BY id LIMIT 10 OFFSET 500", silent: ["SELECT id FROM t WHERE q = 'OFFSET 500' ORDER BY id", "SELECT id FROM t ORDER BY id LIMIT 10 -- OFFSET 500"] },
  { type: "SUGGEST_PREPARED_STMT", fires: "SELECT id FROM t WHERE id = $id", silent: ["SELECT id FROM t WHERE id = 1 -- $id", "SELECT id FROM t WHERE id = 1 /* {$id} */"] },
  { type: "HARDCODED_CREDENTIALS", fires: "SELECT id FROM users WHERE password = 'hunter2'", silent: ["SELECT id FROM users WHERE note = 'password = ''hunter2'''", "SELECT id FROM users WHERE id = 1 -- password = 'hunter2'"] },
  { type: "PLAINTEXT_PASSWORD", fires: "SELECT id FROM users WHERE password = ?", silent: ["SELECT id FROM users WHERE note = 'password = ?'", "SELECT id FROM users WHERE id = ? -- AND password = ?"] },
  { type: "SUGGEST_EXPLICIT_COLUMNS", fires: "SELECT id FROM (SELECT * FROM users) sub", silent: ["SELECT id FROM users WHERE q = '(SELECT * FROM x)'", "SELECT id FROM users -- (SELECT * FROM x)"] },
  { type: "SELECT_FOR_UPDATE_NO_TX", fires: "SELECT id FROM t WHERE id = 1 FOR UPDATE", silent: ["SELECT id FROM t WHERE q = 'FOR UPDATE'", "SELECT id FROM t WHERE id = 1 -- FOR UPDATE"] },
];

suite("Rule review: comments and string literals are ignored", () => {
  for (const c of MASKING_CASES) {
    test(`${c.type} ignores comments and string literals`, () => {
      fires(c.type, c.fires, c.over);
      for (const sql of c.silent) {
        silent(c.type, sql, c.over);
      }
    });
  }

  test("ERROR_DISCLOSURE ignores commented-out PHP", () => {
    silent("ERROR_DISCLOSURE", "SELECT id FROM t", { surroundingCode: "// echo $e->getMessage();\n/* die(mysqli_error($c)); */" });
  });
});

suite("Rule review: NULL_COMPARISON (item 1)", () => {
  test("assignments to NULL are not comparisons", () => {
    silent("NULL_COMPARISON", "UPDATE users SET deleted_at = NULL WHERE id = 5");
    silent("NULL_COMPARISON", "INSERT INTO t (a, b) VALUES (1, 2) ON DUPLICATE KEY UPDATE b = NULL");
    silent("NULL_COMPARISON", "INSERT INTO t SET a = NULL, b = 2");
    silent("NULL_COMPARISON", "SET @x = NULL");
    silent("NULL_COMPARISON", "UPDATE t SET a = NULL, b = VALUES(b) WHERE id = 1");
    silent("NULL_COMPARISON", "INSERT INTO t (a) VALUES (1) ON CONFLICT (a) DO UPDATE SET b = NULL");
  });

  test("comparisons with NULL are reported, including <, >, <=, >=", () => {
    fires("NULL_COMPARISON", "UPDATE users SET deleted_at = NULL WHERE parent_id = NULL");
    fires("NULL_COMPARISON", "UPDATE t SET a = CASE WHEN b = NULL THEN 1 ELSE 2 END WHERE id = 1");
    fires("NULL_COMPARISON", "SELECT id FROM t WHERE NULL = a");
    fires("NULL_COMPARISON", "SELECT id FROM t JOIN u ON u.x <> NULL");
    const ge = fires("NULL_COMPARISON", "SELECT id FROM t WHERE a >= NULL");
    assert.ok(ge.message.includes(">="), "message names the operator");
    assert.ok(!/IS NULL instead of >=/.test(ge.message));
    silent("NULL_COMPARISON", "SELECT id FROM t WHERE a <=> NULL");
    silent("NULL_COMPARISON", "SELECT id FROM t WHERE a IS NOT NULL");
  });

  test("findNullComparisons returns precise replacements", () => {
    const sql = "UPDATE t SET a = NULL WHERE b = NULL AND c <> NULL";
    const found = findNullComparisons(sql);
    assert.deepStrictEqual(found.map(f => f.replacement), ["IS NULL", "IS NOT NULL"]);
    assert.strictEqual(sql.slice(found[0].start, found[0].end), "= NULL");
    assert.strictEqual(sql.slice(found[1].start, found[1].end), "<> NULL");
  });
});

suite("Rule review: UPDATE/DELETE without WHERE (item 2)", () => {
  test("WHERE inside comments, CTEs and subqueries does not count", () => {
    assert.strictEqual(fires("DELETE_NO_WHERE", "DELETE FROM logs -- WHERE id = 1").severity, "error");
    assert.strictEqual(fires("UPDATE_NO_WHERE", "/* bulk */ UPDATE users SET active = 0").severity, "error");
    fires("DELETE_NO_WHERE", "WITH old AS (SELECT id FROM t WHERE x = 1) DELETE FROM t");
    fires("UPDATE_NO_WHERE", "UPDATE users SET score = (SELECT MAX(s) FROM scores WHERE scores.uid = 1)");
    fires("DELETE_NO_WHERE", "SELECT 1; DELETE FROM users");
  });

  test("statement-level WHERE and inner joins are filters", () => {
    silent("DELETE_NO_WHERE", "WITH old AS (SELECT id FROM t) DELETE FROM t WHERE id IN (SELECT id FROM old)");
    silent("DELETE_NO_WHERE", "DELETE t FROM t JOIN u ON t.uid = u.id");
    silent("DELETE_NO_WHERE", "DELETE t FROM t INNER JOIN u ON t.uid = u.id WHERE u.banned = 1");
    silent("DELETE_NO_WHERE", "DELETE FROM t USING t JOIN u ON t.uid = u.id");
    silent("UPDATE_NO_WHERE", "UPDATE a JOIN b ON a.id = b.aid SET a.x = b.y");
    fires("DELETE_NO_WHERE", "DELETE t FROM t LEFT JOIN u ON t.uid = u.id");
    silent("UPDATE_NO_WHERE", "SELECT id FROM t FOR UPDATE");
    silent("UPDATE_NO_WHERE", "INSERT INTO t (a) VALUES (1) ON DUPLICATE KEY UPDATE a = 2");
  });

  test("tautologies, dynamic filters and LIMIT", () => {
    assert.strictEqual(fires("UPDATE_NO_WHERE", "UPDATE users SET a = 1 WHERE 1=1").severity, "warning");
    assert.strictEqual(fires("DELETE_NO_WHERE", "DELETE FROM t WHERE (1 = 1) OR id = 5").severity, "warning");
    silent("DELETE_NO_WHERE", "DELETE FROM t WHERE 1=1 AND id = 5");
    silent("DELETE_NO_WHERE", "DELETE FROM t WHERE 1=1 {$conditions}");
    assert.strictEqual(fires("DELETE_NO_WHERE", "DELETE FROM logs $where").severity, "warning");
    assert.strictEqual(fires("UPDATE_NO_WHERE", "UPDATE t SET a = 1 {$where}").severity, "warning");
    assert.strictEqual(fires("UPDATE_NO_WHERE", "UPDATE {$this->table} SET a = $value").severity, "error");
    assert.strictEqual(fires("DELETE_NO_WHERE", "DELETE FROM wp_{$suffix}").severity, "error");
    assert.strictEqual(fires("DELETE_NO_WHERE", "DELETE FROM logs ORDER BY id LIMIT 1000").severity, "info");
  });
});

suite("Rule review: DDL rules (item 4)", () => {
  test("TRUNCATE() function and DROP TEMPORARY TABLE are not destructive DDL", () => {
    silent("DESTRUCTIVE_DDL", "SELECT TRUNCATE(price, 2) AS p FROM products WHERE id = 1");
    silent("DESTRUCTIVE_DDL", "DROP TEMPORARY TABLE IF EXISTS tmp_x");
    fires("DESTRUCTIVE_DDL", "TRUNCATE logs");
    fires("DESTRUCTIVE_DDL", "DROP DATABASE shop");
    assert.ok(fires("DESTRUCTIVE_DDL", "DROP TABLE IF EXISTS tmp_import").message.startsWith("DROP TABLE"));
  });

  test("ALTER_DROP_COLUMN only for columns", () => {
    for (const sql of [
      "ALTER TABLE users DROP INDEX idx_email",
      "ALTER TABLE orders DROP FOREIGN KEY fk_user",
      "ALTER TABLE orders DROP PRIMARY KEY",
      "ALTER TABLE orders DROP CONSTRAINT chk_total",
      "ALTER TABLE orders ALTER COLUMN total DROP DEFAULT",
      "ALTER TABLE orders ALTER total DROP NOT NULL",
    ]) {
      silent("ALTER_DROP_COLUMN", sql);
    }
    fires("ALTER_DROP_COLUMN", "ALTER TABLE users DROP email");
    fires("ALTER_DROP_COLUMN", "ALTER TABLE {$table} ADD x INT, DROP COLUMN IF EXISTS email");
  });

  test("RENAME TABLE has its own rule type and can be disabled separately", () => {
    const patterns = run("RENAME TABLE a TO b");
    assert.ok(patterns.find(p => p.type === "RENAME_TABLE" && p.severity === "warning"));
    assert.ok(!patterns.find(p => p.type === "ALTER_DROP_COLUMN"));
    fires("RENAME_TABLE", "ALTER TABLE a RENAME TO b");
    silent("RENAME_TABLE", "ALTER TABLE a RENAME COLUMN x TO y");
    const both = "ALTER TABLE a DROP COLUMN x, RENAME TO b";
    assert.ok(find("ALTER_DROP_COLUMN", both, {}, ["RENAME_TABLE"]));
    assert.ok(!find("RENAME_TABLE", both, {}, ["RENAME_TABLE"]));
  });
});

suite("Rule review: credentials and error disclosure (items 5, 6)", () => {
  test("HARDCODED_CREDENTIALS ignores dynamic values", () => {
    silent("HARDCODED_CREDENTIALS", "UPDATE users SET password = '\" . $hash . \"' WHERE id = 1");
    silent("HARDCODED_CREDENTIALS", "UPDATE users SET password = '$hash' WHERE id = 1");
    silent("HARDCODED_CREDENTIALS", "UPDATE users SET password = '{$hash}' WHERE id = 1");
    silent("HARDCODED_CREDENTIALS", "UPDATE users SET password = '[EXPR]' WHERE id = 1");
    silent("HARDCODED_CREDENTIALS", "SELECT id FROM users WHERE token = '%s'");
    silent("HARDCODED_CREDENTIALS", "UPDATE users SET password = '' WHERE id = 1");
    fires("HARDCODED_CREDENTIALS", "INSERT INTO settings SET api_key = 'sk_live_123'");
    fires("HARDCODED_CREDENTIALS", "SELECT id FROM users WHERE u.`password` = 'admin123'");
  });

  test("ERROR_DISCLOSURE: printing errors is reported, logging is not", () => {
    fires("ERROR_DISCLOSURE", "SELECT id FROM t", { surroundingCode: "try { $pdo->query('x'); } catch (PDOException $e) { echo $e->getMessage(); }" });
    fires("ERROR_DISCLOSURE", "SELECT id FROM t", { surroundingCode: "$r = mysqli_query($c, $q) or die(\"Error: \" . mysqli_error($c));" });
    fires("ERROR_DISCLOSURE", "SELECT id FROM t", { surroundingCode: "echo json_encode(['error' => $e->getMessage()]);" });
    fires("ERROR_DISCLOSURE", "SELECT id FROM t", { surroundingCode: "print \"Failed: {$e->getMessage()}\";" });
    silent("ERROR_DISCLOSURE", "SELECT id FROM t", { surroundingCode: "print(\"starting\");\n$pdo->query('x');\ntry {} catch (Exception $e) { error_log($e->getMessage()); }" });
    silent("ERROR_DISCLOSURE", "SELECT id FROM t", { surroundingCode: "error_log(print_r($stmt->errorInfo(), true));\necho 'Something went wrong';" });
    silent("ERROR_DISCLOSURE", "SELECT id FROM t", { surroundingCode: "$logger->error($e->getMessage()); echo 'Please try again';" });
  });
});

suite("Rule review: one issue, one diagnostic (item 7)", () => {
  test("LARGE_OFFSET carries the keyset advice; SUGGEST_KEYSET_PAGINATION covers smaller offsets", () => {
    const big = run("SELECT id FROM t ORDER BY id LIMIT 20 OFFSET 5000");
    const large = big.find(p => p.type === "LARGE_OFFSET");
    assert.ok(large && /keyset/i.test(large.suggestion || ""));
    assert.ok(!big.find(p => p.type === "SUGGEST_KEYSET_PAGINATION"));
    const mid = run("SELECT id FROM t ORDER BY id LIMIT 20 OFFSET 500");
    assert.ok(mid.find(p => p.type === "SUGGEST_KEYSET_PAGINATION"));
    assert.ok(!mid.find(p => p.type === "LARGE_OFFSET"));
    fires("LARGE_OFFSET", "SELECT id FROM t ORDER BY id LIMIT 50000, 20");
    silent("LARGE_OFFSET", "SELECT id FROM t ORDER BY id LIMIT 20 OFFSET $offset");
  });

  test("SELECT * is SELECT_STAR in the outer query, SUGGEST_EXPLICIT_COLUMNS only inside subqueries", () => {
    const outer = run("SELECT * FROM (SELECT * FROM users) sub");
    assert.ok(outer.find(p => p.type === "SELECT_STAR" && /subqueries/.test(p.suggestion || "")));
    assert.ok(!outer.find(p => p.type === "SUGGEST_EXPLICIT_COLUMNS"));
    const inner = run("SELECT id FROM (SELECT * FROM users) sub");
    assert.ok(inner.find(p => p.type === "SUGGEST_EXPLICIT_COLUMNS"));
    assert.ok(!inner.find(p => p.type === "SELECT_STAR"));
    const exists = run("SELECT id FROM users u WHERE EXISTS (SELECT * FROM orders o WHERE o.uid = u.id)");
    assert.ok(!exists.find(p => p.type === "SELECT_STAR" || p.type === "SUGGEST_EXPLICIT_COLUMNS"));
    fires("SELECT_STAR", "SELECT DISTINCT * FROM users");
  });

  test("ezSQL: ORDER BY RAND() is ORDER_BY_RAND; other cache bypasses are one EZSQL_CACHE_BYPASS", () => {
    const ez = { framework: "ezsql" };
    const both = run("SELECT id FROM t WHERE d > NOW() ORDER BY RAND()", ez);
    assert.ok(both.find(p => p.type === "ORDER_BY_RAND"));
    const bypass = both.filter(p => p.type === "EZSQL_CACHE_BYPASS");
    assert.strictEqual(bypass.length, 1);
    assert.strictEqual(bypass[0].severity, "info");
    assert.ok(!/RAND/.test(bypass[0].message));
    const randAndNow = run("SELECT RAND() AS r, NOW() AS n FROM t", ez).filter(p => p.type === "EZSQL_CACHE_BYPASS");
    assert.strictEqual(randAndNow.length, 1);
    assert.strictEqual(randAndNow[0].severity, "warning");
  });

  test("SUGGEST_PREPARED_STMT only for dynamic SQL, and not next to a security finding", () => {
    silent("SUGGEST_PREPARED_STMT", "SELECT id FROM users WHERE active = 1", { variables: ["$sql"] });
    fires("SUGGEST_PREPARED_STMT", "SELECT id FROM users WHERE id = {$id}");
    fires("SUGGEST_PREPARED_STMT", "SELECT id FROM users WHERE name = '%s'", { usesSprintfInterpolation: true, safetySignals: { ...createDefaultSafetySignals(), hasLegacySafeHandling: true } });
    const tainted = { variables: ["$_GET"], isSafe: false };
    const sql = "SELECT id FROM users WHERE id = $_GET[id]";
    assert.ok(find("SQL_INJECTION", sql, tainted));
    assert.ok(!find("SUGGEST_PREPARED_STMT", sql, tainted), "dropped when SQL_INJECTION reports the query");
    assert.ok(find("SUGGEST_PREPARED_STMT", sql, tainted, ["SQL_INJECTION"]), "kept when SQL_INJECTION is disabled");
  });
});

suite("Rule review: noisy rules (item 8)", () => {
  test("GROUP_BY_NON_AGGREGATED understands aliases, positions, wrapped aggregates and keys", () => {
    silent("GROUP_BY_NON_AGGREGATED", "SELECT DATE(created_at) AS d, COUNT(*) AS c FROM orders GROUP BY d");
    silent("GROUP_BY_NON_AGGREGATED", "SELECT user_id, COUNT(*) FROM orders GROUP BY 1");
    silent("GROUP_BY_NON_AGGREGATED", "SELECT user_id, COALESCE(SUM(amount), 0) AS total FROM orders GROUP BY user_id");
    silent("GROUP_BY_NON_AGGREGATED", "SELECT EXTRACT(YEAR FROM d) AS y, COUNT(*) FROM t GROUP BY y");
    silent("GROUP_BY_NON_AGGREGATED", "SELECT YEAR(d), COUNT(*) FROM t GROUP BY YEAR(d)");
    silent("GROUP_BY_NON_AGGREGATED", "SELECT u.id, u.name, COUNT(o.id) FROM users u JOIN orders o ON o.uid = u.id GROUP BY u.id");
    silent("GROUP_BY_NON_AGGREGATED", "SELECT dept, 'x' AS label, ROW_NUMBER() OVER (ORDER BY dept) FROM t GROUP BY dept");
    const found = fires("GROUP_BY_NON_AGGREGATED", "SELECT dept, name, COUNT(*) FROM employees GROUP BY dept");
    assert.ok(found.message.includes("name"));
  });

  test("FUNCTION_ON_COLUMN only for functions wrapping a column in WHERE / ON", () => {
    silent("FUNCTION_ON_COLUMN", "SELECT id FROM t WHERE created_at >= DATE(NOW()) ORDER BY id");
    silent("FUNCTION_ON_COLUMN", "SELECT id FROM t WHERE id = 5 ORDER BY LOWER(name)");
    silent("FUNCTION_ON_COLUMN", "SELECT LOWER(name) FROM t WHERE email = LOWER(?)");
    fires("FUNCTION_ON_COLUMN", "SELECT id FROM users u JOIN emails e ON LOWER(e.address) = u.email");
    fires("FUNCTION_ON_COLUMN", "SELECT id FROM t WHERE COALESCE(deleted, 0) = 0");
  });

  test("CORRELATED_SUBQUERY needs a real outer reference", () => {
    silent("CORRELATED_SUBQUERY", "SELECT u.id FROM users u WHERE u.id IN (SELECT user_id FROM orders) AND u.active = 1");
    silent("CORRELATED_SUBQUERY", "SELECT (SELECT MAX(o.total) FROM orders o) AS m, u.name FROM users u");
    silent("CORRELATED_SUBQUERY", "SELECT x.id FROM (SELECT o.id FROM orders o) x JOIN users u ON u.id = x.id");
    assert.strictEqual(fires("CORRELATED_SUBQUERY", "SELECT u.name, (SELECT COUNT(*) FROM orders o WHERE o.uid = u.id) FROM users u").severity, "warning");
    assert.strictEqual(fires("CORRELATED_SUBQUERY", "SELECT id FROM users u WHERE EXISTS (SELECT 1 FROM orders o WHERE o.uid = u.id)").severity, "info");
    fires("CORRELATED_SUBQUERY", "UPDATE users u SET total = (SELECT SUM(o.amount) FROM orders o WHERE o.uid = u.id) WHERE u.id > 0");
  });

  test("HAVING_NO_GROUP_BY only advises WHERE without aggregates / aliases", () => {
    silent("HAVING_NO_GROUP_BY", "SELECT COUNT(*) FROM orders HAVING COUNT(*) > 5");
    silent("HAVING_NO_GROUP_BY", "SELECT COUNT(*) AS c FROM orders HAVING c > 5");
    const alias = fires("HAVING_NO_GROUP_BY", "SELECT id, (lat - 1) AS dist FROM places HAVING dist < 10 ORDER BY dist");
    assert.strictEqual(alias.severity, "info");
    assert.ok(!/Replace HAVING with WHERE/.test(alias.suggestion || ""));
    assert.strictEqual(fires("HAVING_NO_GROUP_BY", "SELECT * FROM orders HAVING total > 100").severity, "warning");
  });

  test("MIXED_AND_OR_PRECEDENCE: BETWEEN, strings and unrelated parentheses", () => {
    silent("MIXED_AND_OR_PRECEDENCE", "SELECT id FROM t WHERE d BETWEEN 1 AND 5 OR e = 2");
    silent("MIXED_AND_OR_PRECEDENCE", "SELECT id FROM t WHERE a = 1 AND note = 'this or that'");
    fires("MIXED_AND_OR_PRECEDENCE", "SELECT id FROM t WHERE a = 1 AND b = 2 OR c = NOW()");
    fires("MIXED_AND_OR_PRECEDENCE", "SELECT id FROM t WHERE (a = 1 OR b = 2 AND c = 3)");
    fires("MIXED_AND_OR_PRECEDENCE", "SELECT id FROM t JOIN u ON u.a = t.a OR u.b = t.b AND u.c = 1");
    silent("MIXED_AND_OR_PRECEDENCE", "SELECT id FROM t WHERE (a = 1 OR b = 2) AND c IN (SELECT x FROM y WHERE p = 1 OR q = 2)");
  });

  test("N_PLUS_ONE skips the query that feeds a foreach", () => {
    const loop = { enclosingLoop: true, loopType: "foreach" };
    const code = "<?php\n$pdo = db();\nforeach ($pdo->query(\"SELECT id FROM users\") as $row) {\n  $pdo->query(\"SELECT * FROM orders WHERE uid = {$row['id']}\");\n}";
    silent("N_PLUS_ONE", "SELECT id FROM users", { ...loop, line: 3, surroundingCode: code });
    fires("N_PLUS_ONE", "SELECT * FROM orders WHERE uid = {$row['id']}", { ...loop, line: 4, surroundingCode: code });
    const nested = "<?php\nforeach ($users as $u) {\n  foreach ($pdo->query(\"SELECT id FROM orders WHERE uid = $u\") as $o) {}\n}";
    fires("N_PLUS_ONE", "SELECT id FROM orders WHERE uid = $u", { ...loop, line: 3, surroundingCode: nested });
  });

  test("N_PLUS_ONE: foreach source detected through the real PHP analyzer", () => {
    const php = "<?php\n$pdo = new PDO('sqlite::memory:');\nforeach ($pdo->query(\"SELECT id FROM users ORDER BY id\") as $row) {\n  echo $row['id'];\n}\n";
    const calls = new PHPASTAnalyzer().analyzePHPCode(php);
    const call = calls.find(c => /FROM users/.test(c.sql));
    assert.ok(call, "query found");
    const patterns = new AntiPatternDetector().detectAntiPatterns(call!);
    assert.ok(!patterns.find(p => p.type === "N_PLUS_ONE"), "query in the foreach header runs once");
  });

  test("SELECT_FOR_UPDATE_NO_TX: lock flavours, visible function start, enclosing function code", () => {
    fires("SELECT_FOR_UPDATE_NO_TX", "SELECT id FROM t WHERE id = 1 FOR SHARE");
    fires("SELECT_FOR_UPDATE_NO_TX", "SELECT id FROM t WHERE id = 1 LOCK IN SHARE MODE");
    const far = "$a = 1;\n$b = 2;\n$c = 3;\n$d = 4;\n$e = 5;\n$s = $pdo->query(\"SELECT qty FROM stock WHERE id = 1 FOR UPDATE\");";
    assert.strictEqual(fires("SELECT_FOR_UPDATE_NO_TX", "SELECT qty FROM stock WHERE id = 1 FOR UPDATE", { line: 9, surroundingCode: far }).severity, "info");
    const fn = "function reserve($pdo) {\n  $s = $pdo->query(\"SELECT qty FROM stock WHERE id = 1 FOR UPDATE\");";
    assert.strictEqual(fires("SELECT_FOR_UPDATE_NO_TX", "SELECT qty FROM stock WHERE id = 1 FOR UPDATE", { line: 2, surroundingCode: fn }).severity, "warning");
    const withFunctionCode = { line: 9, surroundingCode: far, enclosingFunctionCode: "$pdo->beginTransaction();\n" + far } as Partial<SQLCall>;
    silent("SELECT_FOR_UPDATE_NO_TX", "SELECT qty FROM stock WHERE id = 1 FOR UPDATE", withFunctionCode);
    silent("SELECT_FOR_UPDATE_NO_TX", "SELECT id FROM t WHERE id = 1 FOR UPDATE", { surroundingCode: "DB::transaction(function () use ($pdo) {" });
  });

  test("COUNT_FOR_EXISTS ignores => and comparisons inside strings", () => {
    silent("COUNT_FOR_EXISTS", "SELECT COUNT(*) FROM orders", { surroundingCode: "$opts = [\"offset\" => 0];\n$n = $pdo->query(\"SELECT COUNT(*) FROM orders\")->fetchColumn();" });
    silent("COUNT_FOR_EXISTS", "SELECT COUNT(*) FROM orders WHERE total > 0", { surroundingCode: "$n = $pdo->query(\"SELECT COUNT(*) FROM orders WHERE total > 0\")->fetchColumn();" });
    fires("COUNT_FOR_EXISTS", "SELECT COUNT(1) FROM orders", { surroundingCode: "if ($pdo->query($sql)->fetchColumn() !== 0) {" });
    silent("COUNT_FOR_EXISTS", "SELECT COUNT(*) FROM orders GROUP BY uid", { surroundingCode: "if ($n > 0) {" });
  });

  test("COUNT(1), NOT IN literal lists and LIMIT 1 key lookups are not reported", () => {
    silent("COUNT_COLUMN_SEMANTICS", "SELECT COUNT(1) FROM users WHERE active = 1");
    silent("COUNT_COLUMN_SEMANTICS", "SELECT COUNT(DISTINCT email) FROM users");
    fires("COUNT_COLUMN_SEMANTICS", "SELECT COUNT(u.email) FROM users u");
    silent("NOT_IN_NULLABLE", "SELECT id FROM users WHERE status NOT IN (1, 2, 3) ORDER BY id");
    silent("NOT_IN_NULLABLE", "SELECT id FROM users WHERE status NOT IN ($ids) ORDER BY id");
    silent("LIMIT_NO_ORDER_BY", "SELECT name FROM users WHERE id = 5 LIMIT 1");
    silent("LIMIT_NO_ORDER_BY", "SELECT name FROM users u WHERE u.email = ? AND active = 1 LIMIT 1");
    silent("LIMIT_NO_ORDER_BY", "SELECT 1 FROM users WHERE name = ? LIMIT 1");
    silent("LIMIT_NO_ORDER_BY", "SELECT COUNT(*) FROM users LIMIT 1");
    fires("LIMIT_NO_ORDER_BY", "SELECT name FROM users WHERE id = 5 OR id = 6 LIMIT 1");
    fires("LIMIT_NO_ORDER_BY", "SELECT name FROM users WHERE status = 1 LIMIT 1");
  });

  test("REDUNDANT_DISTINCT only when every GROUP BY expression is selected", () => {
    silent("REDUNDANT_DISTINCT", "SELECT DISTINCT category FROM products GROUP BY category, brand");
    fires("REDUNDANT_DISTINCT", "SELECT DISTINCT category, brand FROM products GROUP BY category, brand");
    fires("REDUNDANT_DISTINCT", "SELECT DISTINCT p.category FROM products p GROUP BY 1");
  });

  test("SUGGEST_CTE measures real depth and mentions version support", () => {
    silent("SUGGEST_CTE", "SELECT id FROM t WHERE a IN (SELECT x FROM y) AND b IN (SELECT z FROM w)");
    const found = fires("SUGGEST_CTE", "SELECT * FROM (SELECT a FROM (SELECT a FROM t) x) y");
    assert.strictEqual(found.severity, "info");
    assert.ok(/MySQL 8/.test(found.suggestion || ""));
    silent("SUGGEST_CTE", "WITH a AS (SELECT 1) SELECT * FROM (SELECT x FROM (SELECT 1 AS x) p) q");
  });

  test("AMBIGUOUS_COLUMN covers all join types and skips qualified columns", () => {
    fires("AMBIGUOUS_COLUMN", "SELECT name FROM users JOIN orders ON users.id = orders.user_id WHERE status = 1");
    fires("AMBIGUOUS_COLUMN", "SELECT u.name FROM users u LEFT JOIN orders o ON o.user_id = u.id WHERE status = 1");
    fires("AMBIGUOUS_COLUMN", "SELECT u.name FROM users u RIGHT OUTER JOIN orders o ON o.user_id = u.id WHERE o.total > 1 ORDER BY created_at");
    fires("AMBIGUOUS_COLUMN", "SELECT id FROM users u, orders o WHERE u.id = o.user_id");
    silent("AMBIGUOUS_COLUMN", "SELECT u.id, u.name FROM users u INNER JOIN orders o ON o.user_id = u.id WHERE o.status = 1");
    silent("AMBIGUOUS_COLUMN", "SELECT id, u.name FROM users u JOIN profiles p USING (id)");
    silent("AMBIGUOUS_COLUMN", "SELECT name FROM users WHERE status = 1");
  });

  test("EZSQL_DEPRECATED_METHOD reports debug methods only (mysql_* is DEPRECATED_MYSQL)", () => {
    fires("EZSQL_DEPRECATED_METHOD", "", { framework: "ezsql", method: "vardump" });
    silent("EZSQL_DEPRECATED_METHOD", "SELECT mysql_query FROM t", { framework: "ezsql", method: "query" });
  });

  test("dialect gaps: RANDOM() and LIMIT offset, count", () => {
    fires("ORDER_BY_RAND", "SELECT id FROM t ORDER BY RANDOM() LIMIT 1");
    fires("ORDER_BY_RAND", "SELECT id FROM t ORDER BY created_at DESC, RAND()");
    fires("LEADING_WILDCARD", "SELECT id FROM t WHERE name LIKE CONCAT('%', ?, '%')");
    silent("LEADING_WILDCARD", "SELECT id FROM t WHERE name LIKE CONCAT(?, '%')");
  });

  test("rules tolerate PHP tokens inside SQL", () => {
    const patterns = run("SELECT {$this->cols} FROM {$this->table} t WHERE t.id = $id AND t.x IN ({$ids}) GROUP BY $group ORDER BY {$order} LIMIT $limit OFFSET $offset");
    assert.ok(Array.isArray(patterns));
    silent("LIMIT_NO_ORDER_BY", "SELECT id FROM {$this->table} ORDER BY {$order} LIMIT $n");
    fires("INSERT_NO_COLUMNS", "INSERT INTO {$this->table} VALUES (1, 2)");
  });
});
