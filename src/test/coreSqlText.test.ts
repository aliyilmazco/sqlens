import * as assert from "assert";
import { SQLDetector } from "../analysis/sqlDetect";
import { SQLCall } from "../analysis/phpAst";

/** Which calls count as queries, and the SQL text and source rules get to see. */
suite("Core query text", () => {
  function queries(php: string): SQLCall[] {
    return new SQLDetector().detectSQLInDocument("<?php\n" + php).queries;
  }

  function onlyQuery(php: string, label = php): SQLCall {
    const found = queries(php);
    assert.strictEqual(found.length, 1, `${found.length} queries found: ${label.slice(0, 80)}`);
    return found[0];
  }

  test("two alternative statements: the one with user input is shown", () => {
    const q = onlyQuery(`$q = $x ? "SELECT a FROM t" : "SELECT b FROM u WHERE id = " . $_GET['id']; $pdo->query($q);`);
    assert.strictEqual(q.isSafe, false);
    assert.strictEqual(q.sql, "SELECT b FROM u WHERE id = $_GET['id']");
  });

  test("input on a path without a readable statement is reported on the statement that is shown", () => {
    const q = onlyQuery(`$q = "SELECT a FROM t"; if ($x) { $q = $_POST['q']; } $pdo->query($q);`);
    assert.strictEqual(q.isSafe, false);
    assert.strictEqual(q.sql, "SELECT a FROM t");
    assert.strictEqual(q.isLiteralSql, false);
  });

  test("a query built by a method of the same class is shown", () => {
    const q = onlyQuery(`class A {
  private function base(): string { return "SELECT id, name FROM users"; }
  function find($id) { return $this->pdo->prepare($this->base() . " WHERE id = ?"); }
}`);
    assert.strictEqual(q.sql, "SELECT id, name FROM users WHERE id = ?");
    assert.strictEqual(q.line, 4);
  });

  test("a query completed in a loop keeps the text of the first round", () => {
    const [q] = queries(`$q = "SELECT a FROM t WHERE 1=1"; foreach ($f as $v) { $pdo->query($q); $q .= " AND b = 1"; }`);
    assert.strictEqual(q.sql, "SELECT a FROM t WHERE 1=1");
    assert.strictEqual(q.enclosingLoop, true);
  });

  test("the condition of a while loop is not inside the loop", () => {
    const q = onlyQuery(`while ($row = $pdo->query("SELECT a FROM t")->fetch()) { echo $row; }`);
    assert.strictEqual(q.enclosingLoop, false);
  });

  test("methods of other libraries are not queries", () => {
    for (const php of [
      `$compiler->raw("echo ")->raw($name);`,
      `$mailer->prepare('Create your account');`,
      `$solr->query("select everything");`,
      `$console->exec("update the app");`,
    ]) {
      assert.deepStrictEqual(queries(php).map((q) => q.sql), [], php);
    }
  });

  test("an unknown receiver counts when the text is a statement", () => {
    onlyQuery(`$this->storage->query("SELECT a FROM t WHERE id = 1");`);
  });

  test("database receivers are recognized by their usual names", () => {
    for (const receiver of ["$db", "$dbh", "$conn", "$this->dbi", "$this->userDb", "self::$pdo", "Database::get()"]) {
      onlyQuery(`${receiver}->query("UPDATE " . Util::ident($name) . "SET a = " . $b);`, receiver);
    }
  });

  test("whole statement from user input", () => {
    assert.strictEqual(onlyQuery(`$pdo->exec($_POST['sql']);`).isSafe, false);
    assert.deepStrictEqual(queries(`DB::table('t')->insert($_POST['row']);`), []);
  });

  test("$wpdb table properties are not dynamic parts", () => {
    const q = onlyQuery(`$wpdb->get_results("SELECT ID FROM {$wpdb->posts} LIMIT 5");`);
    assert.strictEqual(q.safetySignals.hasDynamicParts, false);
  });

  test("very long lines are cut around the call", () => {
    const filler = `$x = 1; `.repeat(5000);
    const php = `${filler}\n${filler}$pdo->query("SELECT a FROM t");${filler}\n${filler}`;
    const code = onlyQuery(php).surroundingCode;
    assert.ok(code.length < 5000, `${code.length} characters`);
    assert.ok(code.includes(`$pdo->query("SELECT a FROM t")`));
    assert.strictEqual(code.split("\n").length, 4);
  });

  test("lines of normal length are kept as they are", () => {
    const php = `$a = 1;\n$pdo->query("SELECT a FROM t");\n$b = 2;`;
    assert.strictEqual(onlyQuery(php).surroundingCode, "<?php\n" + php);
  });
});
