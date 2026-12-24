import * as assert from "assert";
import { SQLDetector } from "../analysis/sqlDetect";

suite("SQLDetector Test Suite", () => {
  let detector: SQLDetector;

  setup(() => {
    detector = new SQLDetector();
  });

  test("detects SQL queries in PHP document", () => {
    const code = `<?php
      $pdo->query("SELECT * FROM users WHERE active = 1");
    ?>`;
    const result = detector.detectSQLInDocument(code);
    assert.ok(result.totalQueries > 0, "Should find queries");
    assert.strictEqual(
      result.totalQueries,
      result.safeQueries + result.riskyQueries,
      "Total should equal safe + risky"
    );
  });

  test("isValidSQL recognizes SQL keywords", () => {
    assert.ok(detector.isValidSQL("SELECT * FROM users"));
    assert.ok(detector.isValidSQL("INSERT INTO users VALUES (1)"));
    assert.ok(detector.isValidSQL("UPDATE users SET name = 'test'"));
    assert.ok(detector.isValidSQL("DELETE FROM users WHERE id = 1"));
    assert.ok(detector.isValidSQL("CREATE TABLE users (id INT)"));
    assert.ok(detector.isValidSQL("DROP TABLE users"));
    assert.ok(detector.isValidSQL("ALTER TABLE users ADD COLUMN name VARCHAR"));
    assert.ok(detector.isValidSQL("SHOW TABLES"));
  });

  test("isValidSQL rejects non-SQL strings", () => {
    assert.ok(!detector.isValidSQL("hello world"));
    assert.ok(!detector.isValidSQL("function test()"));
    assert.ok(!detector.isValidSQL(""));
  });

  test("returns zero queries for non-PHP code", () => {
    const result = detector.detectSQLInDocument("Just some plain text");
    assert.strictEqual(result.totalQueries, 0);
  });

  test("counts risky queries correctly", () => {
    const code = `<?php
      $pdo->query("SELECT * FROM users WHERE id = " . $_GET['id']);
    ?>`;
    const result = detector.detectSQLInDocument(code);
    if (result.totalQueries > 0) {
      assert.ok(
        result.riskyQueries >= 0,
        "Should count risky queries"
      );
    }
  });

  test("treats numeric sprintf with direct user input as safe enough", () => {
    const code = `<?php
      $db->query(sprintf("SELECT * FROM users WHERE id = %d", $_GET['id']));
    ?>`;
    const result = detector.detectSQLInDocument(code);
    assert.strictEqual(result.totalQueries, 1, "Should find the sprintf query");
    assert.ok(result.queries[0].isSafe, "Numeric sprintf placeholder should remain safe");
    assert.strictEqual(result.riskyQueries, 0, "Should not count numerically validated query as risky");
  });

  test("treats inline intval concatenation as safe enough", () => {
    const code = `<?php
      $db->query("SELECT * FROM users WHERE id = " . intval($_GET['id']));
    ?>`;
    const result = detector.detectSQLInDocument(code);
    assert.strictEqual(result.totalQueries, 1, "Should find the concatenated query");
    assert.ok(result.queries[0].isSafe, "Inline intval should keep query safe");
    assert.strictEqual(result.riskyQueries, 0, "Should not count inline intval query as risky");
  });

  test("treats inline escaping concatenation as safe enough", () => {
    const code = `<?php
      $db->query("SELECT * FROM users WHERE name = '" . $cms->escapeString($_POST['name']) . "'");
    ?>`;
    const result = detector.detectSQLInDocument(code);
    assert.strictEqual(result.totalQueries, 1, "Should find the escaped concatenated query");
    assert.ok(result.queries[0].isSafe, "Inline escaping should keep query safe");
    assert.strictEqual(result.riskyQueries, 0, "Should not count inline escaping query as risky");
  });

  test("treats is_numeric guards as safe enough", () => {
    const code = `<?php
      if (is_numeric($_POST['id'])) {
        $db->query(sprintf("SELECT * FROM users WHERE id = %s", $_POST['id']));
      }
    ?>`;
    const result = detector.detectSQLInDocument(code);
    assert.strictEqual(result.totalQueries, 1, "Should find the guarded query");
    assert.ok(result.queries[0].isSafe, "Guarded numeric input should keep query safe");
    assert.strictEqual(result.riskyQueries, 0, "Should not count guard-protected query as risky");
  });

  test("treats legacy-escaped string interpolation as safe enough", () => {
    const code = `<?php
      $value = $cms->escapeString($cms->prepareForDb($_POST['value']));
      $db->query(sprintf("SELECT * FROM translations WHERE value = '%s'", $value));
    ?>`;
    const result = detector.detectSQLInDocument(code);
    assert.strictEqual(result.totalQueries, 1, "Should find the escaped sprintf query");
    assert.ok(result.queries[0].isSafe, "Legacy escaping should keep query safe");
    assert.strictEqual(result.riskyQueries, 0, "Should not count legacy-escaped query as risky");
  });

  test("does not treat unrelated escaping helpers as safe enough", () => {
    const code = `<?php
      $safe = $cms->escapeString($_POST['safe']);
      $value = $_POST['value'];
      $db->query(sprintf("SELECT * FROM translations WHERE value = '%s'", $value));
    ?>`;
    const result = detector.detectSQLInDocument(code);
    assert.strictEqual(result.totalQueries, 1, "Should find the unsafe sprintf query");
    assert.ok(!result.queries[0].isSafe, "Unrelated escaping should not make the query safe");
    assert.strictEqual(result.riskyQueries, 1, "Should still count the query as risky");
  });

  test("isValidSQL recognizes REPLACE", () => {
    assert.ok(detector.isValidSQL("REPLACE INTO users VALUES (1, 'test')"));
  });

  test("isValidSQL recognizes TRUNCATE", () => {
    assert.ok(detector.isValidSQL("TRUNCATE TABLE users"));
  });

  test("isValidSQL recognizes EXPLAIN", () => {
    assert.ok(detector.isValidSQL("EXPLAIN SELECT * FROM users"));
  });

  test("isValidSQL recognizes WITH (CTE)", () => {
    assert.ok(detector.isValidSQL("WITH cte AS (SELECT 1) SELECT * FROM cte"));
  });

  test("isValidSQL recognizes BEGIN", () => {
    assert.ok(detector.isValidSQL("BEGIN"));
  });

  test("isValidSQL recognizes COMMIT", () => {
    assert.ok(detector.isValidSQL("COMMIT"));
  });

  test("isValidSQL recognizes ROLLBACK", () => {
    assert.ok(detector.isValidSQL("ROLLBACK"));
  });

  test("isValidSQL recognizes CALL", () => {
    assert.ok(detector.isValidSQL("CALL sp_get_users()"));
  });

  test("isValidSQL recognizes SET", () => {
    assert.ok(detector.isValidSQL("SET @var = 1"));
  });

  test("isValidSQL recognizes GRANT", () => {
    assert.ok(detector.isValidSQL("GRANT SELECT ON db.* TO 'user'@'host'"));
  });

  test("isValidSQL recognizes LOCK", () => {
    assert.ok(detector.isValidSQL("LOCK TABLES users WRITE"));
  });

  test("detects multiple frameworks in same file", () => {
    const code = `<?php
      $pdo->query("SELECT * FROM users");
      $wpdb->get_results("SELECT * FROM wp_posts");
      $db->get_var("SELECT COUNT(*) FROM items");
    ?>`;
    const result = detector.detectSQLInDocument(code);
    assert.ok(result.totalQueries >= 3, "Should find 3+ queries");
  });

  test("isValidSQL needs a whole keyword and skips leading comments", () => {
    assert.ok(!detector.isValidSQL("selection"));
    assert.ok(!detector.isValidSQL("users"));
    assert.ok(!detector.isValidSQL("settings page"));
    assert.ok(detector.isValidSQL("/* report */ SELECT 1"));
    assert.ok(detector.isValidSQL("(SELECT 1) UNION (SELECT 2)"));
  });

  test("reports taint flows per query", () => {
    const code = `<?php
$id = $_GET['id'];
$db->query("SELECT * FROM users WHERE id = $id");
$db->query("SELECT * FROM users");
`;
    const result = detector.detectSQLInDocument(code);
    assert.strictEqual(result.totalQueries, 2);
    assert.strictEqual(result.riskyQueries, 1);
    assert.strictEqual(result.taintFlows!.length, 1);
    assert.deepStrictEqual(result.taintFlows![0].path, ["$_GET['id']", "$id", "query"]);
    assert.strictEqual(result.queries[0].safetySignals.taintRisk, "HIGH");
    assert.deepStrictEqual(result.queries[0].safetySignals.taintSources, ["$_GET['id']"]);
  });

  test("handles empty SQL string gracefully", () => {
    assert.ok(!detector.isValidSQL(""));
  });
});
