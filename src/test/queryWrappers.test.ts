import * as assert from "assert";
import { AntiPatternDetector } from "../analysis/antiPatterns";
import { SQLCall } from "../analysis/phpAst";
import { resultUsage } from "../analysis/rules/rulePhp";
import { SQLDetector } from "../analysis/sqlDetect";

const queriesOf = (code: string): SQLCall[] => new SQLDetector().detectSQLInDocument(`<?php\n${code}`).queries;
const rulesOf = (query: SQLCall): string[] => new AntiPatternDetector().detectAntiPatterns(query).map(({ type }) => type).sort();

/** The only query of the code. */
function queryOf(code: string): SQLCall {
  const queries = queriesOf(code);
  assert.strictEqual(queries.length, 1, JSON.stringify(queries.map(({ line, sql }) => `${line}: ${sql}`)));
  return queries[0];
}

/** The source that `sqlRange` covers. */
function sqlSource(code: string, { sqlRange }: SQLCall): string {
  const lines = `<?php\n${code}`.split("\n");
  assert.ok(sqlRange && sqlRange.startLine === sqlRange.endLine);
  return lines[sqlRange.startLine - 1].slice(sqlRange.startColumn, sqlRange.endColumn);
}

suite("Functions that run the SQL they are given", () => {
  const q = "function q($sql) { global $db; return mysqli_query($db, $sql) or die('failed'); }\n";

  test("the call that passes the SQL is the query", () => {
    const code = `${q}$row = q("SELECT id FROM users WHERE id = " . $_GET['id']);`;
    const query = queryOf(code);
    assert.deepStrictEqual(
      [query.line, query.column, query.method, query.wrapper, query.framework, query.isSafe],
      [3, 7, "mysqli_query", "q", "mysqli", false]
    );
    assert.strictEqual(sqlSource(code, query), `"SELECT id FROM users WHERE id = " . $_GET['id']`);
    assert.deepStrictEqual(rulesOf(query), ["SQL_INJECTION"]);
  });

  test("all rules check that query", () => {
    const query = queryOf(`${q}$rows = q("SELECT * FROM users");`);
    assert.ok(query.isSafe && query.isLiteralSql);
    assert.deepStrictEqual(rulesOf(query), ["SELECT_STAR"]);
  });

  test("a call that casts or escapes the value is safe", () => {
    for (const value of ["(int) $_GET['id']", "\"'\" . mysqli_real_escape_string($db, $_GET['id']) . \"'\""]) {
      assert.ok(queryOf(`${q}q("SELECT id FROM users WHERE id = " . ${value});`).isSafe, value);
    }
  });

  test("each call is a query of its own, in the order of the source", () => {
    const queries = queriesOf(`${q}q("SELECT a FROM t");\n$db->query("SELECT b FROM t");\nq("SELECT c FROM t WHERE id = $_GET[id]");\nq("SELECT d FROM t");`);
    assert.deepStrictEqual(queries.map(({ sql, isSafe }) => [sql.slice(7, 8), isSafe]), [["a", true], ["b", true], ["c", false], ["d", true]]);
  });

  test("the function alone has no query, and other text it is given is none", () => {
    assert.deepStrictEqual(queriesOf(q), []);
    const say = "function say($text) { echo $text; q('DELETE FROM log'); }\n";
    assert.deepStrictEqual(queriesOf(`${q}${say}say("Select a file from the list");`).map(({ sql }) => sql), ["DELETE FROM log"]);
  });

  test("user input as the whole SQL is unsafe", () => {
    assert.deepStrictEqual(rulesOf(queryOf(`${q}q($_POST['sql']);`)), ["SQL_INJECTION"]);
  });

  test("the SQL is what reaches the database", () => {
    const one = "function one($pdo, $sql) { return $pdo->query($sql . ' LIMIT 1')->fetch(); }\n";
    assert.strictEqual(queryOf(`${one}one($pdo, "SELECT id FROM t ORDER BY id");`).sql, "SELECT id FROM t ORDER BY id LIMIT 1");
    const table = "function q($sql) { mysql_query(str_replace('#_', 'shop_', $sql)); }\n";
    assert.strictEqual(queryOf(`${table}q("DELETE FROM #_cart WHERE id = 1");`).sql, "DELETE FROM shop_cart WHERE id = 1");
  });

  test("a function between the call and the wrapper has the query when the SQL is there", () => {
    const find = "function find($id) {\n  return q(\"SELECT id FROM users WHERE id = $id\");\n}\n";
    const query = queryOf(`${q}${find}find(1);\nfind($_GET['id']);`);
    assert.deepStrictEqual([query.line, query.isSafe, query.sql], [4, false, "SELECT id FROM users WHERE id = $id"]);
    assert.ok(queryOf(`${q}${find}find(1);`).isSafe);
  });

  test("wrappers of wrappers", () => {
    const query = queryOf(`${q}function all($sql) { return q($sql); }\nall("SELECT id FROM t WHERE id = $_GET[id]");`);
    assert.deepStrictEqual([query.line, query.wrapper, query.isSafe], [4, "all", false]);
  });

  test("a function named like a query function counts once, with what it does", () => {
    const query = queryOf("function db_query($sql) { return mysql_query($sql); }\ndb_query(\"SELECT id FROM t WHERE id = $_GET[id]\");");
    assert.deepStrictEqual([query.line, query.method, query.isSafe], [3, "mysql_query", false]);
    const unknown = queryOf("function db_query($sql) { return $GLOBALS['link']->run($sql); }\ndb_query(\"SELECT id FROM t WHERE id = $_GET[id]\");");
    assert.deepStrictEqual([unknown.line, unknown.method, unknown.isSafe], [3, "db_query", false]);
  });

  test("methods, constructors and closures", () => {
    const body = "return $this->pdo->query($sql);";
    const sites = {
      "$this->run(": `class A { function run($sql) { ${body} }\nfunction page() { $this->run("SELECT id FROM t WHERE id = $_GET[id]"); } }`,
      "DB::row(": "class DB { static function row($sql) { return self::$pdo->query($sql)->fetch(); } }\nDB::row(\"SELECT id FROM t WHERE id = $_GET[id]\");",
      "$a->run(": `class A { function run($sql) { ${body} } }\n$a = new A(); $a->run("SELECT id FROM t WHERE id = $_GET[id]");`,
      "new Query(": `class Query { function __construct($sql) { $this->pdo->query($sql); } }\n$rows = new Query("SELECT id FROM t WHERE id = $_GET[id]");`,
      "$run(": "$run = function ($sql) use ($pdo) { return $pdo->query($sql); };\n$run(\"SELECT id FROM t WHERE id = $_GET[id]\");",
    };
    for (const [site, code] of Object.entries(sites)) {
      const query = queryOf(code);
      const called = `<?php\n${code}`.split("\n")[query.line - 1].slice(query.column);
      assert.ok(!query.isSafe && query.line === 3, site);
      assert.ok(site.endsWith(called.slice(0, called.indexOf("(") + 1)), `${site}: ${called}`);
    }
  });

  test("SQL that an object was given before", () => {
    const query = queryOf("class Q { public $sql; function run() { return $this->pdo->query($this->sql); } }\n$q = new Q();\n"
      + "$q->sql = \"SELECT id FROM t WHERE id = $_GET[id]\";\n$q->run();");
    assert.deepStrictEqual([query.line, query.isSafe], [5, false]);
  });

  test("a prepared statement with its values passed on", () => {
    const run = "function run($sql, $values) { global $pdo; $s = $pdo->prepare($sql); $s->execute($values); return $s; }\n";
    const query = queryOf(`${run}run("SELECT id FROM t WHERE id = ?", [$_GET['id']]);`);
    assert.ok(query.isSafe && query.hasBinding);
    assert.deepStrictEqual(rulesOf(query), []);
  });

  test("what the caller does with the result", () => {
    const query = queryOf(`${q}$n = q("SELECT COUNT(*) FROM t");\nif ($n > 0) { echo 1; }`);
    assert.strictEqual(resultUsage(query).comparedWithZeroOrOne, true);
    const looped = queryOf(`${q}foreach ($ids as $id) { q("SELECT id FROM t WHERE id = " . (int) $id); }`);
    assert.ok(looped.enclosingLoop && rulesOf(looped).includes("N_PLUS_ONE"));
  });

  test("the message names the database function, not the wrapper", () => {
    const query = queryOf("function rows($sql) { global $wpdb; return $wpdb->get_results($sql); }\nfunction page($id) { return rows(\"SELECT id FROM t WHERE id = $id\"); }");
    const [finding] = new AntiPatternDetector().detectAntiPatterns(query).filter(({ type }) => type === "WPDB_NO_PREPARE");
    assert.match(finding.message, /\$wpdb->get_results\(\)/);
  });
});
