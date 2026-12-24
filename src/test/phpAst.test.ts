import * as assert from "assert";
import { PHPASTAnalyzer } from "../analysis/phpAst";

suite("PHPASTAnalyzer Test Suite", () => {
  let analyzer: PHPASTAnalyzer;

  setup(() => {
    analyzer = new PHPASTAnalyzer();
  });

  test("detects PDO query", () => {
    const code = `<?php
      $pdo->query("SELECT * FROM users WHERE id = 1");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect at least one SQL call");
    assert.strictEqual(results[0].method, "query");
    assert.ok(results[0].sql.includes("SELECT"));
  });

  test("detects PDO prepare", () => {
    const code = `<?php
      $pdo->prepare("SELECT * FROM users WHERE id = ?");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect prepared statement");
    assert.strictEqual(results[0].method, "prepare");
    assert.ok(results[0].hasBinding, "prepare with 2nd arg should be binding");
  });

  test("detects ezSQL get_results", () => {
    const code = `<?php
      $db->get_results("SELECT name FROM users");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect ezSQL query");
    assert.strictEqual(results[0].method, "get_results");
    assert.strictEqual(results[0].framework, "ezsql");
  });

  test("detects WordPress wpdb query", () => {
    const code = `<?php
      $wpdb->get_results("SELECT * FROM wp_posts");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect WordPress query");
  });

  test("extracts variables from concatenated SQL", () => {
    const code = `<?php
      $pdo->query("SELECT * FROM users WHERE id = " . $id);
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect concatenated SQL query");
    assert.ok(
      Array.isArray(results[0].variables),
      "Should return variables array"
    );
  });

  test("detects unsafe query with superglobals in SQL string", () => {
    const code = `<?php
      $pdo->query("SELECT * FROM users WHERE id = " . $_GET['id']);
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect query with superglobal");
    assert.strictEqual(results[0].isSafe, false, "Should detect unsafe query");
  });

  test("returns empty array for non-PHP code", () => {
    const code = "This is not PHP code";
    const results = analyzer.analyzePHPCode(code);
    assert.strictEqual(results.length, 0, "Should return empty for invalid PHP");
  });

  test("handles empty input", () => {
    const results = analyzer.analyzePHPCode("");
    assert.strictEqual(results.length, 0, "Should handle empty input");
  });

  test("detects multiple queries in one file", () => {
    const code = `<?php
      $pdo->query("SELECT * FROM users");
      $pdo->query("SELECT * FROM posts");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length >= 2, "Should detect multiple queries");
  });

  test("detects encapsed string variables", () => {
    const code = `<?php
      $pdo->query("SELECT * FROM users WHERE name = '$name'");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect query with encapsed string");
    assert.ok(results[0].sql.length > 0, "Should extract encapsed string");
  });

  test("detects MySQLi real_query", () => {
    const code = `<?php
      $mysqli->real_query("SELECT * FROM users");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect MySQLi real_query");
    assert.strictEqual(results[0].framework, "mysqli");
    assert.strictEqual(results[0].method, "real_query");
  });

  test("detects MySQLi multi_query", () => {
    const code = `<?php
      $mysqli->multi_query("SELECT * FROM users; SELECT * FROM posts");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect MySQLi multi_query");
    assert.strictEqual(results[0].framework, "mysqli");
  });

  test("detects MySQLi by object name hint", () => {
    const code = `<?php
      $mysqli->query("SELECT * FROM users");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect MySQLi query by name");
    assert.strictEqual(results[0].framework, "mysqli");
  });

  test("detects Laravel DB::select", () => {
    const code = `<?php
      DB::select("SELECT * FROM users WHERE id = ?", [1]);
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect Laravel DB::select");
    assert.strictEqual(results[0].framework, "laravel-db");
  });

  test("detects Laravel DB::raw", () => {
    const code = `<?php
      DB::raw("SELECT * FROM users");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect Laravel DB::raw");
    assert.strictEqual(results[0].framework, "laravel-db");
  });

  test("detects ezSQL get_col", () => {
    const code = `<?php
      $db->get_col("SELECT name FROM users");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect ezSQL get_col");
    assert.strictEqual(results[0].method, "get_col");
    assert.strictEqual(results[0].framework, "ezsql");
  });

  test("detects ezSQL insert method", () => {
    const code = `<?php
      $db->insert("INSERT INTO users (name) VALUES ('test')");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect ezSQL insert");
    assert.strictEqual(results[0].method, "insert");
    assert.strictEqual(results[0].framework, "ezsql");
  });

  test("detects ezSQL update method", () => {
    const code = `<?php
      $db->update("UPDATE users SET name = 'test' WHERE id = 1");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect ezSQL update");
    assert.strictEqual(results[0].method, "update");
  });

  test("detects ezSQL delete method", () => {
    const code = `<?php
      $db->delete("DELETE FROM users WHERE id = 1");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect ezSQL delete");
    assert.strictEqual(results[0].method, "delete");
  });

  test("detects sprintf SQL extraction", () => {
    const code = `<?php
      $db->query(sprintf("SELECT * FROM users WHERE id = %d", $id));
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect sprintf SQL");
    assert.ok(results[0].sql.includes("SELECT"), "Should extract SQL from sprintf");
    assert.ok(results[0].usesSprintfInterpolation, "Should detect sprintf interpolation");
  });

  test("treats numeric sprintf placeholders as validated", () => {
    const code = `<?php
      $db->query(sprintf("SELECT * FROM users WHERE id = %d", $_GET['id']));
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect sprintf SQL");
    assert.deepStrictEqual(
      results[0].safetySignals.sprintfPlaceholderTypes,
      ["d"],
      "Should capture numeric sprintf placeholder type"
    );
    assert.ok(
      results[0].safetySignals.hasNumericValidation,
      "Should treat numeric sprintf placeholders as validated"
    );
    assert.ok(results[0].isSafe, "Numeric sprintf placeholders should be considered safe enough");
  });

  test("treats inline intval concatenation as validated", () => {
    const code = `<?php
      $db->query("SELECT * FROM users WHERE id = " . intval($_GET['id']));
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect concatenated SQL");
    assert.ok(results[0].safetySignals.hasNumericValidation, "Should detect inline numeric validation");
    assert.ok(results[0].safetySignals.hasLegacySafeHandling, "Should mark inline intval as safe handling");
    assert.ok(results[0].isSafe, "Inline intval should be considered safe enough");
  });

  test("treats inline escapeString concatenation as escaped", () => {
    const code = `<?php
      $db->query("SELECT * FROM users WHERE name = '" . $cms->escapeString($_POST['name']) . "'");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect concatenated SQL");
    assert.ok(results[0].safetySignals.hasEscaping, "Should detect inline escaping");
    assert.ok(results[0].safetySignals.hasLegacySafeHandling, "Should mark inline escaping as safe handling");
    assert.ok(results[0].isSafe, "Inline escaping should be considered safe enough");
  });

  test("treats is_numeric guards as numeric validation for direct input", () => {
    const code = `<?php
      if (is_numeric($_POST['id'])) {
        $db->query(sprintf("SELECT * FROM users WHERE id = %s", $_POST['id']));
      }
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect guarded sprintf SQL");
    assert.ok(results[0].safetySignals.hasNumericValidation, "Should detect guard-based numeric validation");
    assert.ok(results[0].safetySignals.hasLegacySafeHandling, "Should mark guard-based numeric validation as safe handling");
    assert.ok(results[0].isSafe, "Guard-based numeric validation should be considered safe enough");
  });

  test("detects legacy escaping around string sprintf interpolation", () => {
    const code = `<?php
      $value = $cms->escapeString($cms->prepareForDb($_POST['value']));
      $db->query(sprintf("SELECT * FROM translations WHERE value = '%s'", $value));
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect escaped sprintf SQL");
    assert.ok(results[0].safetySignals.hasEscaping, "Should detect legacy escaping helpers");
    assert.ok(results[0].safetySignals.hasLegacySafeHandling, "Should mark legacy escaping as safe handling");
    assert.ok(results[0].isSafe, "Escaped sprintf string placeholders should be considered safe enough");
  });

  test("does not trust unrelated escaping helpers for sprintf safety", () => {
    const code = `<?php
      $safe = $cms->escapeString($_POST['safe']);
      $value = $_POST['value'];
      $db->query(sprintf("SELECT * FROM translations WHERE value = '%s'", $value));
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect sprintf SQL");
    assert.ok(!results[0].safetySignals.hasEscaping, "Should not trust unrelated escaping helpers");
    assert.ok(!results[0].safetySignals.hasLegacySafeHandling, "Should not mark unrelated escaping as safe handling");
  });

  test("detects query inside foreach loop", () => {
    const code = `<?php
    foreach ($ids as $id) {
      $pdo->query("SELECT * FROM users WHERE id = 1");
    }
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect query in loop");
    assert.ok(results[0].enclosingLoop, "Should mark as in loop");
    assert.strictEqual(results[0].loopType, "foreach");
  });

  test("detects query inside for loop", () => {
    const code = `<?php
    for ($i = 0; $i < 10; $i++) {
      $pdo->query("SELECT * FROM users WHERE id = 1");
    }
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect query in for loop");
    assert.ok(results[0].enclosingLoop, "Should mark as in loop");
    assert.strictEqual(results[0].loopType, "for");
  });

  test("detects query inside while loop", () => {
    const code = `<?php
    while ($row = $result->fetch()) {
      $pdo->query("SELECT * FROM orders WHERE user_id = 1");
    }
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect query in while loop");
    assert.ok(results[0].enclosingLoop, "Should mark as in loop");
    assert.strictEqual(results[0].loopType, "while");
  });

  test("detects chained $this->wpdb->method()", () => {
    const code = `<?php
      $this->wpdb->get_results("SELECT * FROM wp_posts");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect chained wpdb");
    assert.strictEqual(results[0].framework, "wordpress");
  });

  test("detects WordPress get_col", () => {
    const code = `<?php
      $wpdb->get_col("SELECT name FROM wp_users");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect WordPress get_col");
    assert.strictEqual(results[0].framework, "wordpress");
    assert.strictEqual(results[0].method, "get_col");
  });

  test("resolves SQL from variable assignment", () => {
    const code = `<?php
      $sql = "SELECT * FROM users WHERE active = 1";
      $pdo->query($sql);
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect query with variable SQL");
    assert.ok(results[0].sql.includes("SELECT"), "Should resolve variable to SQL string");
  });

  test("detects query outside loop is not N+1", () => {
    const code = `<?php
      $pdo->query("SELECT * FROM users WHERE id = 1");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0);
    assert.strictEqual(results[0].enclosingLoop, false, "Should not mark as in loop");
  });

  test("detects ezSQL replace method", () => {
    const code = `<?php
      $db->replace("REPLACE INTO cache (key_name, value) VALUES ('k', 'v')");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect ezSQL replace");
    assert.strictEqual(results[0].method, "replace");
  });

  test("detects Doctrine createQuery", () => {
    const code = `<?php
      $query = $em->createQuery("SELECT u FROM User u WHERE u.active = 1");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect Doctrine createQuery");
    assert.strictEqual(results[0].framework, "doctrine");
    assert.strictEqual(results[0].method, "createQuery");
  });

  test("detects Doctrine executeQuery with binding", () => {
    const code = `<?php
      $conn->executeQuery("SELECT * FROM users WHERE id = ?", [$id]);
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect Doctrine executeQuery");
    assert.strictEqual(results[0].framework, "doctrine");
    assert.ok(results[0].hasBinding, "Should detect binding parameter");
  });

  test("detects Doctrine executeStatement", () => {
    const code = `<?php
      $conn->executeStatement("UPDATE users SET active = 0 WHERE id = ?", [$id]);
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect Doctrine executeStatement");
    assert.strictEqual(results[0].framework, "doctrine");
  });

  test("detects Doctrine fetchAllAssociative", () => {
    const code = `<?php
      $rows = $conn->fetchAllAssociative("SELECT * FROM users");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect Doctrine fetchAllAssociative");
    assert.strictEqual(results[0].framework, "doctrine");
  });

  test("detects Doctrine fetchOne", () => {
    const code = `<?php
      $value = $conn->fetchOne("SELECT COUNT(*) FROM users");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.length > 0, "Should detect Doctrine fetchOne");
    assert.strictEqual(results[0].framework, "doctrine");
  });

  test("renders encapsed parts (php-parser encapsedpart nodes) as PHP source", () => {
    const code = `<?php
      $pdo->query("SELECT * FROM users WHERE name = '$name' AND id = {$ids['a']} AND t = {$this->t}");
    ?>`;
    const results = analyzer.analyzePHPCode(code);
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].sql, "SELECT * FROM users WHERE name = '$name' AND id = {$ids['a']} AND t = {$this->t}");
    assert.deepStrictEqual(results[0].variables.sort(), ["$ids", "$name", "$this"]);
    assert.strictEqual(results[0].safetySignals.hasDynamicParts, true);
  });

  test("recovers queries from a file with a syntax error", () => {
    const code = `<?php
$pdo->query("SELECT * FROM users");
$x = $pdo->query("SELECT * FROM posts WHERE
$y = 2;`;
    const results = analyzer.analyzePHPCode(code);
    assert.ok(results.some((r) => r.sql === "SELECT * FROM users"), "Should keep queries before the error");
  });

  test("positions point at the method name, sqlRange at the SQL argument", () => {
    const code = `<?php
$rows = $this->db?->query(
  "SELECT * FROM users"
);`;
    const results = analyzer.analyzePHPCode(code);
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].line, 2);
    assert.strictEqual(results[0].column, 20);
    assert.deepStrictEqual(results[0].sqlRange, { startLine: 3, startColumn: 2, endLine: 3, endColumn: 23 });
  });

  test("detects procedural pg_* and legacy mysql_* calls", () => {
    const code = `<?php
pg_query($conn, "SELECT 1 FROM t");
pg_query_params($conn, "SELECT * FROM t WHERE id = $1", [$id]);
mysql_query("SELECT 2 FROM t");
exec("ls -la");`;
    const results = analyzer.analyzePHPCode(code);
    assert.deepStrictEqual(results.map((r) => r.method), ["pg_query", "pg_query_params", "mysql_query"]);
    assert.deepStrictEqual(results.map((r) => r.hasBinding), [false, true, false]);
  });

  test("enclosingFunctions lists every enclosing function, innermost first", () => {
    const code = `<?php
class Repo {
  public function lock($id) {
    DB::transaction(function () use ($id) {
      return DB::select('SELECT id FROM t WHERE id = ? FOR UPDATE', [$id]);
    });
  }
}`;
    const [call] = new PHPASTAnalyzer().analyzePHPCode(code).filter((c) => c.sql.startsWith("SELECT"));
    const scopes = call.enclosingFunctions ?? [];
    assert.strictEqual(scopes.length, 2);
    assert.ok(scopes[0].startsWith("DB::transaction(function () use ($id) {"), scopes[0]);
    assert.ok(scopes[1].includes("public function lock($id)") || scopes[1].startsWith("function lock($id)"), scopes[1]);
    assert.deepStrictEqual(
      new PHPASTAnalyzer().analyzePHPCode("<?php $pdo->query('SELECT 1');")[0].enclosingFunctions,
      []
    );
  });
});
