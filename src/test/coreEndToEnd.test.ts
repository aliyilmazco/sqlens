import * as assert from "assert";
import { SQLDetector } from "../analysis/sqlDetect";
import { AntiPatternDetector } from "../analysis/antiPatterns";
import { AntiPattern } from "../analysis/rules/ruleTypes";
import { SQLCall } from "../analysis/phpAst";

/**
 * End-to-end tests: real PHP through php-parser, the data-flow engine and the
 * rule registry (no hand-built SQLCall objects).
 */
suite("Core end-to-end (parser -> detector -> rules)", () => {
  const detector = new SQLDetector();
  const rules = new AntiPatternDetector();

  function queries(php: string): SQLCall[] {
    return detector.detectSQLInDocument(php).queries;
  }

  function only(php: string): SQLCall {
    const qs = queries(php);
    assert.strictEqual(qs.length, 1, `Expected one query, got ${qs.map((q) => q.sql).join(" | ")}`);
    return qs[0];
  }

  function findings(q: SQLCall): AntiPattern[] {
    return rules.detectAntiPatterns(q);
  }

  function security(q: SQLCall): string[] {
    return findings(q).filter((p) => p.category === "security").map((p) => `${p.type}:${p.severity}`);
  }

  function injection(q: SQLCall): AntiPattern | undefined {
    return findings(q).find((p) => p.type === "SQL_INJECTION");
  }

  // ---- A1: binding alone does not make a query safe ----

  test("prepare() with concatenated input is still SQL injection", () => {
    const q = only(`<?php\n$stmt = $pdo->prepare("SELECT * FROM users WHERE id = " . $_GET['id']);`);
    assert.strictEqual(q.hasBinding, true);
    assert.strictEqual(q.isSafe, false);
    assert.deepStrictEqual(security(q), ["SQL_INJECTION:error"]);
    assert.ok(injection(q)!.message.includes("prepared"), "Message should explain the prepared-statement misuse");
  });

  test("mysqli_query($conn, $sql): the SQL argument is not a binding", () => {
    const q = only(`<?php\n$sql = "SELECT * FROM u WHERE a = " . $_POST['a'];\nmysqli_query($conn, $sql);`);
    assert.strictEqual(q.method, "mysqli_query");
    assert.strictEqual(q.hasBinding, false);
    assert.strictEqual(q.sql, "SELECT * FROM u WHERE a = $_POST['a']");
    assert.deepStrictEqual(security(q), ["SQL_INJECTION:error"]);
  });

  test("PDO::query fetch mode argument is not a binding", () => {
    const q = only(`<?php\n$res = $pdo->query("SELECT * FROM users WHERE id = " . $_GET['id'], $fetchMode);`);
    assert.strictEqual(q.hasBinding, false);
    assert.deepStrictEqual(security(q), ["SQL_INJECTION:error"]);
  });

  test("$wpdb->prepare() with input concatenated into the format string", () => {
    const q = only(`<?php\n$wpdb->query($wpdb->prepare("SELECT * FROM wp_posts WHERE post_title = '" . $_GET['t'] . "' AND ID = %d", 5));`);
    assert.strictEqual(q.method, "prepare");
    assert.deepStrictEqual(security(q), ["SQL_INJECTION:error"]);
    assert.ok(injection(q)!.suggestion!.includes("$wpdb->prepare() argument"));
  });

  test("properly bound queries stay clean", () => {
    const php = `<?php
$a = $pdo->prepare("SELECT * FROM users WHERE id = ?");
$b = $wpdb->get_results($wpdb->prepare("SELECT * FROM wp_posts WHERE ID = %d", $_GET['id']));
$c = DB::select("SELECT * FROM users WHERE id = ?", [$request->input('id')]);
$d = pg_query_params($conn, "SELECT * FROM t WHERE id = $1", [$_GET['id']]);`;
    const qs = queries(php);
    assert.strictEqual(qs.length, 4, "wrapped get_results(prepare()) is reported once, as the prepare call");
    for (const q of qs) {
      assert.strictEqual(q.hasBinding, true, q.sql);
      assert.strictEqual(q.isSafe, true, q.sql);
      assert.deepStrictEqual(security(q), [], q.sql);
    }
  });

  // ---- A2: escaping protects only inside quotes ----

  test("escaped value outside quotes is injectable", () => {
    const concat = only(`<?php\n$db->query("SELECT * FROM users WHERE id = " . mysqli_real_escape_string($c, $_GET['id']));`);
    assert.strictEqual(concat.safetySignals.hasLegacySafeHandling, false);
    assert.strictEqual(concat.safetySignals.hasUnquotedEscaping, true);
    assert.deepStrictEqual(security(concat), ["SQL_INJECTION:error"]);
    assert.ok(injection(concat)!.message.includes("outside quotes"));

    const sprintf = only(`<?php\n$db->query(sprintf("SELECT * FROM users WHERE id = %s", $db->escape($_GET['id'])));`);
    assert.deepStrictEqual(security(sprintf), ["SQL_INJECTION:error"]);
  });

  test("escaped value inside quotes and numeric values are safe", () => {
    const quoted = only(`<?php\n$db->query("SELECT * FROM users WHERE name = '" . $db->escape($_GET['n']) . "'");`);
    assert.strictEqual(quoted.safetySignals.hasEscaping, true);
    assert.strictEqual(quoted.safetySignals.hasLegacySafeHandling, true);
    assert.deepStrictEqual(security(quoted), []);

    const sprintfQuoted = only(`<?php\n$db->query(sprintf("SELECT * FROM users WHERE name = '%s'", esc_sql($_GET['n'])));`);
    assert.deepStrictEqual(security(sprintfQuoted), []);

    const numeric = only(`<?php\n$db->query("SELECT * FROM users WHERE id = " . (int)$_GET['id'] . " AND x = " . intval($_GET['x']));`);
    assert.strictEqual(numeric.safetySignals.hasNumericValidation, true);
    assert.deepStrictEqual(security(numeric), []);

    const quote = only(`<?php\n$db->query("SELECT * FROM t WHERE n = " . $pdo->quote($_GET['n']));`);
    assert.deepStrictEqual(security(quote), [], "PDO::quote returns a complete literal");
  });

  // ---- A4: evidence must come from the SQL itself ----

  test("escaping that does not fit the database or the quotes is named in the message", () => {
    const messages = (code: string): string[] =>
      queries("<?php\n" + code).flatMap(findings).filter(({ type }) => type === "SQL_INJECTION").map(({ message }) => message);
    const mismatched = [
      `$db = new PDO('pgsql:host=x'); $db->query("SELECT id FROM t WHERE a = '" . addslashes($_GET['a']) . "'");`,
      `$db = new SQLite3('x.db'); $db->query("SELECT id FROM t WHERE a = '" . addslashes($_GET['a']) . "'");`,
      `mysqli_query($c, "SELECT id FROM t WHERE a = '" . str_replace("'", "''", $_GET['a']) . "'");`,
      `pg_query($c, "SELECT id FROM t WHERE a = E'" . pg_escape_string($c, $_GET['a']) . "'");`,
      `pg_query($c, 'SELECT id FROM t WHERE a = "' . pg_escape_string($c, $_GET['a']) . '"');`,
    ];
    for (const code of mismatched) {
      const [message = "no message", ...others] = messages(code);
      assert.ok(message.includes("not in a way that fits these quotes and this database"), `${code}\n${message}`);
      assert.deepStrictEqual(others, [], code);
    }
    const fitting = [
      `mysqli_query($c, "SELECT id FROM t WHERE a = '" . addslashes($_GET['a']) . "'");`,
      `mysqli_query($c, 'SELECT id FROM t WHERE a = "' . mysqli_real_escape_string($c, $_GET['a']) . '"');`,
      `pg_query($c, "SELECT id FROM t WHERE a = '" . pg_escape_string($c, $_GET['a']) . "'");`,
      `pg_query($c, "SELECT id FROM t WHERE a = '" . str_replace("'", "''", $_GET['a']) . "'");`,
      `$db = new SQLite3('x.db'); $db->query("SELECT id FROM t WHERE a = '" . SQLite3::escapeString($_GET['a']) . "'");`,
    ];
    fitting.forEach((code) => assert.deepStrictEqual(messages(code), [], code));
    const [unquoted] = messages(`pg_query($c, "SELECT id FROM t WHERE a = " . pg_escape_string($c, $_GET['a']));`);
    assert.ok(unquoted.includes("only protects values inside a quoted SQL string literal"), unquoted);
    assert.ok(!unquoted.includes("fits these quotes"), unquoted);
  });

  test("constant query never gets SQL_INJECTION, whatever is nearby", () => {
    const php = `<?php
$name = $_GET['name'];
$path = getenv('PATH');
$first = $argv[1];
$body = file_get_contents('php://input');
if ($mode == $_GET['m']) { }
$rows = $db->query("SELECT * FROM posts ORDER BY id DESC");`;
    const q = only(php);
    assert.strictEqual(q.safetySignals.hasDynamicParts, false);
    assert.strictEqual(q.isSafe, true);
    assert.deepStrictEqual(security(q), []);
  });

  test("reassignment clears taint", () => {
    const q = only(`<?php\n$id = $_GET['id'];\n$id = 5;\n$db->query("SELECT * FROM t WHERE id = " . $id);`);
    assert.strictEqual(q.sql, "SELECT * FROM t WHERE id = 5");
    assert.deepStrictEqual(security(q), []);
  });

  // ---- A5: sanitizers apply to the flowing variable only ----

  test("unrelated sanitizers and comments do not hide taint", () => {
    const unrelated = only(`<?php\n$value = $_POST['value'];\n$other = intval($_POST['page']);\n$db->query("SELECT * FROM t WHERE v = '" . $value . "'");`);
    assert.deepStrictEqual(security(unrelated), ["SQL_INJECTION:error"]);

    const comment = only(`<?php\n$id = $_GET['id'];\n// TODO: intval() here\n$db->query("SELECT * FROM t WHERE id = " . $id);`);
    assert.deepStrictEqual(security(comment), ["SQL_INJECTION:error"]);
  });

  // ---- A6: per-function scopes ----

  test("escaping in another function does not protect a parameter", () => {
    const q = only(`<?php
function a($db) { $name = $db->escape($_GET['n']); }
function b($db, $name) { return $db->query("SELECT * FROM u WHERE n = '$name'"); }`);
    assert.strictEqual(q.safetySignals.hasEscaping, false);
    assert.strictEqual(q.safetySignals.hasLegacySafeHandling, false);
  });

  test("taint in another function does not flag a parameter", () => {
    const q = only(`<?php
function a() { $id = $_GET['id']; return $id; }
function b($db, $id) { return $db->query("SELECT * FROM t WHERE id = " . $id); }`);
    assert.strictEqual(q.isSafe, true);
    assert.ok(!injection(q));
  });

  test("closures see captured variables, typed int parameters are numeric", () => {
    const closure = only(`<?php\n$id = $_GET['id'];\n$f = function ($db) use ($id) { return $db->query("SELECT * FROM t WHERE id = " . $id); };`);
    assert.deepStrictEqual(security(closure), ["SQL_INJECTION:error"]);

    const typed = only(`<?php\nfunction f($db, int $id) { return $db->query("SELECT * FROM t WHERE id = $id"); }`);
    assert.strictEqual(typed.safetySignals.hasLegacySafeHandling, true);
  });

  // ---- B8 / B13: real SQL text for interpolation and concatenation ----

  test("interpolated strings keep their text and variables", () => {
    const q = only(`<?php\n$id = $_GET['id'];\n$db->query("DELETE FROM users WHERE id = $id");`);
    assert.strictEqual(q.sql, "DELETE FROM users WHERE id = $id");
    assert.deepStrictEqual(q.variables, ["$id"]);
    assert.deepStrictEqual(security(q), ["SQL_INJECTION:error"]);

    const curly = only(`<?php\n$db->query("SELECT * FROM {$this->table} WHERE a = {$arr['k']} AND b = {$this->b}");`);
    assert.strictEqual(curly.sql, "SELECT * FROM {$this->table} WHERE a = {$arr['k']} AND b = {$this->b}");
    assert.deepStrictEqual(curly.variables.sort(), ["$arr", "$this"]);
  });

  test("heredoc with input in quotes is injection", () => {
    const q = only(`<?php\n$db->query(<<<SQL\nSELECT * FROM users WHERE name = '{$_POST['n']}'\nSQL\n);`);
    assert.strictEqual(q.sql, "SELECT * FROM users WHERE name = '{$_POST['n']}'");
    assert.deepStrictEqual(security(q), ["SQL_INJECTION:error"]);
  });

  test("table prefixes and table-name properties are not user input", () => {
    const q = only(`<?php\n$wpdb->get_results("SELECT * FROM {$wpdb->prefix}posts WHERE post_status = 'publish'");`);
    assert.strictEqual(q.safetySignals.hasDynamicParts, false);
    assert.strictEqual(q.isLiteralSql, false, "the text still contains PHP source");
    assert.strictEqual(only(`<?php\n$s = "SELECT 1";\n$db->query($s);`).isLiteralSql, true);
    assert.deepStrictEqual(q.variables, []);
    assert.deepStrictEqual(security(q), []);

    const prop = only(`<?php\nclass R { function all() { global $wpdb; return $wpdb->get_results("SELECT * FROM {$this->tableName} ORDER BY id"); } }`);
    assert.strictEqual(prop.safetySignals.hasDynamicParts, false);
    assert.deepStrictEqual(security(prop), [], "no WPDB_NO_PREPARE for a table name prepare() cannot bind");
  });

  test("concatenation renders every dynamic part", () => {
    const props = only(`<?php\n$db->query("SELECT * FROM " . $this->table . " WHERE id = " . $this->id);`);
    assert.strictEqual(props.sql, "SELECT * FROM $this->table WHERE id = $this->id");

    const wp = only(`<?php\n$wpdb->get_results("SELECT * FROM {$wpdb->posts} WHERE ID = " . $_GET['id']);`);
    assert.strictEqual(wp.sql, "SELECT * FROM {$wpdb->posts} WHERE ID = $_GET['id']");
    assert.deepStrictEqual(security(wp), ["SQL_INJECTION:error"]);
  });

  // ---- B9: syntax errors ----

  test("a syntax error does not silence the whole file", () => {
    const typing = queries(`<?php\n$db->query("SELECT * FROM t WHERE id = " . $_GET['id']);\n$x = 1\n$y = $db->query("SELECT 2");`);
    assert.strictEqual(typing.length, 2);
    assert.strictEqual(typing[0].isSafe, false);

    const brokenIf = queries(`<?php\n$db->query("SELECT 4");\nif ($x {\n$db->query("SELECT 5");\n}\n$db->query("SELECT 6");`);
    assert.ok(brokenIf.some((q) => q.sql === "SELECT 4") && brokenIf.some((q) => q.sql === "SELECT 6"));
  });

  // ---- B10: more sources and flows ----

  test("foreach over input, array elements and multi-line assignments", () => {
    const loop = only(`<?php\nforeach ($_POST['ids'] as $id) {\n  $db->query("DELETE FROM t WHERE id = $id");\n}`);
    assert.strictEqual(loop.enclosingLoop, true);
    assert.deepStrictEqual(security(loop), ["SQL_INJECTION:error"]);

    const arr = only(`<?php\n$params['id'] = $_GET['id'];\n$db->query("SELECT * FROM t WHERE id = " . $params['id']);`);
    assert.deepStrictEqual(security(arr), ["SQL_INJECTION:error"]);

    const multi = only(`<?php\n$filter =\n    $_GET['f'];\n$db->query("SELECT * FROM t WHERE f = '" . $filter . "'");`);
    assert.deepStrictEqual(security(multi), ["SQL_INJECTION:error"]);
  });

  test("Laravel / Symfony request input is user input", () => {
    const php = `<?php
function show(Request $request) {
  DB::select("SELECT * FROM t WHERE a = " . $request->input('a'));
  DB::select("SELECT * FROM t WHERE b = " . $request->get('b'));
  DB::select("SELECT * FROM t WHERE c = " . $request->query('c'));
  DB::select("SELECT * FROM t WHERE d = " . $request->post('d'));
  DB::select("SELECT * FROM t WHERE e = '" . $request->name . "'");
  DB::select("SELECT * FROM t WHERE f = '" . request('f') . "'");
  DB::select("SELECT * FROM t WHERE g = '" . Request::input('g') . "'");
  DB::select("SELECT * FROM t WHERE h = " . $request->query->get('h'));
  DB::select("SELECT * FROM t WHERE i = " . $request->integer('i'));
}`;
    const qs = queries(php);
    assert.strictEqual(qs.length, 9, "request->query('c') itself is not a query");
    for (const q of qs.slice(0, 8)) {
      assert.deepStrictEqual(security(q), ["SQL_INJECTION:error"], q.sql);
    }
    assert.deepStrictEqual(security(qs[8]), [], "integer() is numeric");
  });

  test("filter_input / filter_var: only numeric filters sanitize", () => {
    const raw = only(`<?php\n$id = filter_input(INPUT_GET, 'id');\n$db->query("SELECT * FROM t WHERE name = '" . $id . "'");`);
    assert.deepStrictEqual(security(raw), ["SQL_INJECTION:error"]);

    const validated = only(`<?php\n$id = filter_input(INPUT_GET, 'id', FILTER_VALIDATE_INT);\n$db->query("SELECT * FROM t WHERE id = $id");`);
    assert.deepStrictEqual(security(validated), []);

    const passthrough = only(`<?php\n$id = filter_var($_GET['id'], FILTER_DEFAULT);\n$db->query("SELECT * FROM t WHERE id = $id");`);
    assert.deepStrictEqual(security(passthrough), ["SQL_INJECTION:error"]);
  });

  test("numeric guards: inline, early exit and whitelists", () => {
    const early = only(`<?php\n$id = $_GET['id'];\nif (!is_numeric($id)) { exit; }\n$db->query("SELECT * FROM t WHERE id = " . $id);`);
    assert.deepStrictEqual(security(early), []);

    const whitelist = only(`<?php\n$o = $_GET['o'];\nif (!in_array($o, ['ASC', 'DESC'], true)) { $o = 'ASC'; }\n$db->query("SELECT * FROM t ORDER BY id $o");`);
    assert.deepStrictEqual(security(whitelist), []);

    const inBranchOnly = queries(`<?php\nif (is_numeric($_GET['id'])) { $db->query("SELECT * FROM t WHERE id = " . $_GET['id']); }\n$db->query("SELECT * FROM t WHERE id = " . $_GET['id']);`);
    assert.deepStrictEqual(security(inBranchOnly[0]), []);
    assert.deepStrictEqual(security(inBranchOnly[1]), ["SQL_INJECTION:error"]);
  });

  // ---- B11: non-database calls ----

  test("XPath, shell, HTTP request and cache calls are not SQL", () => {
    const php = `<?php
$nodes = $xpath->query("//user[name='" . $_GET['n'] . "']");
exec("ls -la " . $_GET['dir']);
$page = $request->query('page');
$row = $cache->get_row("x");
$ssh->exec("rm -rf /tmp/x");
$redis->exec();`;
    assert.deepStrictEqual(queries(php), []);
  });

  // ---- B12: database APIs ----

  test("legacy mysql_*, pg_*, Laravel facades and nullsafe calls are detected", () => {
    const php = `<?php
mysql_query("SELECT * FROM t WHERE a = " . $_GET['a']);
pg_query($conn, "SELECT * FROM t WHERE a = " . $_GET['a']);
\\Illuminate\\Support\\Facades\\DB::select("SELECT * FROM users WHERE id = " . $_GET['id']);
DB::connection('mysql')->select("SELECT * FROM users WHERE id = " . $_GET['id']);
$this->db?->query("SELECT * FROM t WHERE id = " . $_GET['id']);
DB::select("SELECT * FROM users WHERE id = " . $request->input('id'));`;
    const qs = queries(php);
    assert.deepStrictEqual(qs.map((q) => `${q.framework}.${q.method}`), [
      "mysql.mysql_query",
      "pgsql.pg_query",
      "laravel-db.select",
      "laravel-db.select",
      "pdo.query",
      "laravel-db.select",
    ]);
    for (const q of qs) {
      assert.ok(security(q).includes("SQL_INJECTION:error"), q.sql);
    }
    assert.ok(security(qs[0]).includes("DEPRECATED_MYSQL:error"));
    assert.strictEqual(qs[5].sql, "SELECT * FROM users WHERE id = $request->input('id')");
  });

  test("$wpdb array APIs are not reported as SQL", () => {
    const php = `<?php\n$wpdb->insert('wp_t', array('a' => $_GET['a']));\n$wpdb->update('wp_t', ['a' => $_GET['a']], ['id' => 1]);\n$wpdb->delete('wp_t', array('id' => $_GET['id']));`;
    assert.deepStrictEqual(queries(php), []);
  });

  // ---- B14: .= accumulates ----

  test(".= accumulates the SQL in order", () => {
    const q = only(`<?php\n$sql = "SELECT * FROM users";\n$sql .= " WHERE 1=1";\n$sql .= " ORDER BY id";\n$pdo->query($sql);`);
    assert.strictEqual(q.sql, "SELECT * FROM users WHERE 1=1 ORDER BY id");
    assert.deepStrictEqual(security(q), []);

    const tainted = only(`<?php\n$sql = "SELECT * FROM users";\nif ($x) {\n  $sql .= " WHERE id = " . $_GET['id'];\n}\n$pdo->query($sql);`);
    assert.strictEqual(tainted.sql, "SELECT * FROM users WHERE id = $_GET['id']");
    assert.deepStrictEqual(security(tainted), ["SQL_INJECTION:error"]);
  });

  // ---- B16: positions ----

  test("multi-line chains anchor at the method name; sqlRange covers the SQL argument", () => {
    const q = only(`<?php\n$rows = $this\n    ->db\n    ->query(\n        "SELECT * FROM users"\n    );`);
    assert.strictEqual(q.line, 4);
    assert.strictEqual(q.column, 6);
    assert.deepStrictEqual(q.sqlRange, { startLine: 5, startColumn: 8, endLine: 5, endColumn: 29 });
  });

  test("every detected query has an sqlRange", () => {
    const php = `<?php
$db->query("SELECT 1");
$db->query($sql = "SELECT 2");
$s = "SELECT 3"; $pdo->exec($s);
mysqli_query($c, "SELECT 4");
DB::raw("COUNT(*)");
$db->hide_errors();
$wpdb->get_var(sprintf("SELECT %d", 5));`;
    const qs = queries(php);
    assert.strictEqual(qs.length, 7);
    for (const q of qs) {
      assert.ok(q.sqlRange, `missing sqlRange for ${q.method}`);
      assert.ok(q.sqlRange!.startLine >= 1 && q.sqlRange!.startColumn >= 0);
    }
    const viaVariable = qs.find((q) => q.sql === "SELECT 3")!;
    assert.deepStrictEqual(viaVariable.sqlRange, { startLine: 4, startColumn: 28, endLine: 4, endColumn: 30 });
  });

  test("taint flows are attached by position, not by line", () => {
    const result = detector.detectSQLInDocument(`<?php\n$a = $db->query("SELECT 1"); $b = $db->query("SELECT * FROM t WHERE id = " . $_GET['id']);`);
    assert.strictEqual(result.queries.length, 2);
    assert.strictEqual(result.queries[0].isSafe, true);
    assert.strictEqual(result.queries[0].safetySignals.hasTaintFlow, false);
    assert.strictEqual(result.queries[1].isSafe, false);
    assert.ok(result.taintFlows!.length > 0);
    assert.ok(result.taintFlows!.every((f) => f.sink.column === result.queries[1].column));
  });

  // ---- C18: one primary finding ----

  test("ezSQL + sprintf + $_GET yields a single injection finding with specific advice", () => {
    const q = only(`<?php\n$db->get_results(sprintf("SELECT * FROM u WHERE n = '%s'", $_GET['x']));`);
    assert.deepStrictEqual(security(q), ["SQL_INJECTION:error"]);
    const finding = injection(q)!;
    assert.ok(finding.suggestion!.includes("sprintf()"));
    assert.ok(finding.suggestion!.includes("$db->escape()"));
  });

  // ---- C19 / C20: framework hygiene rules ----

  test("WPDB_NO_PREPARE only for dynamic SQL that is not prepared", () => {
    assert.deepStrictEqual(security(only(`<?php\n$wpdb->get_results("SELECT * FROM wp_posts WHERE post_status = 'publish'");`)), []);

    const dynamic = queries(`<?php\n$x = $wpdb->prepare("SELECT 1 FROM t WHERE a = %d", 1);\nfunction f($id) { global $wpdb; $wpdb->query("DELETE FROM t WHERE id = " . $id); }`);
    assert.strictEqual(dynamic.length, 2);
    assert.deepStrictEqual(security(dynamic[0]), []);
    assert.deepStrictEqual(security(dynamic[1]), ["WPDB_NO_PREPARE:warning"], "a nearby prepare() does not count");
  });

  test("escape() that may add the quotes itself is no injection", () => {
    const [ci] = queries(`<?php\n$this->db->query("INSERT INTO t (a) VALUES (" . $this->db->escape($this->input->post('a')) . ")");`);
    assert.deepStrictEqual(security(ci), []);
    const [raw] = queries(`<?php\n$this->db->query("INSERT INTO t (a) VALUES (" . $this->input->post('a') . ")");`);
    assert.deepStrictEqual(security(raw), ["SQL_INJECTION:error"]);
  });

  test("quote() inside quotes is a warning", () => {
    const [query] = queries(`<?php\n$n = $pdo->quote($_GET['n']);\n$pdo->query("SELECT a FROM t WHERE n = '$n'");`);
    assert.deepStrictEqual(security(query), ["SQL_INJECTION:warning"]);
  });

  test("a query in a function gets the input of a call in the same file", () => {
    const query = only(`<?php\nfunction find($pdo, $id) { return $pdo->query("SELECT a FROM t WHERE id = $id"); }\nfind($pdo, 5);\nfind($pdo, $_GET['id']);`);
    assert.deepStrictEqual(security(query), ["SQL_INJECTION:error"]);
    assert.strictEqual(query.line, 2);
    assert.ok(injection(query)!.message.includes("$_GET['id']"), injection(query)!.message);
  });

  test("raw() of objects that have nothing to do with SQL", () => {
    for (const receiver of ["$compiler", "$view", "$printer", "$htmlBuilder", "$this->formBuilder"]) {
      assert.deepStrictEqual(queries(`<?php\n${receiver}->raw("FROM {$_GET['a']}");`), [], receiver);
    }
  });

  test("LARAVEL_RAW_NO_BINDING only for dynamic fragments, with per-method advice", () => {
    assert.deepStrictEqual(security(only(`<?php\n$q = DB::raw("COUNT(*) as total");`)), []);

    const raw = only(`<?php\nfunction f($col) { return DB::raw("COUNT($col) as total"); }`);
    const rawFinding = findings(raw).find((p) => p.type === "LARAVEL_RAW_NO_BINDING")!;
    assert.ok(rawFinding);
    assert.ok(rawFinding.message.includes("does not accept bindings"));
    assert.ok(!rawFinding.suggestion!.includes("second argument: raw("));

    const whereRaw = only(`<?php\nfunction f($q, $n) { return $q->whereRaw("name = '$n'"); }`);
    const whereFinding = findings(whereRaw).find((p) => p.type === "LARAVEL_RAW_NO_BINDING")!;
    assert.ok(whereFinding.suggestion!.includes("second argument"));

    const bound = only(`<?php\nfunction f($q, $n) { return $q->whereRaw("name = ?", [$n]); }`);
    assert.deepStrictEqual(security(bound), []);
  });

  // ---- C21: facts, not surrounding text ----

  test("literals, comments and nearby sprintf do not trigger security rules", () => {
    const stacked = only(`<?php\n$db->query("SELECT * FROM t WHERE note = 'x; DELETE FROM users'");`);
    assert.deepStrictEqual(security(stacked), []);

    const commented = only(`<?php\n// mysql_query("SELECT 1");\n$db->query("SELECT * FROM t");`);
    assert.deepStrictEqual(security(commented), []);

    const logging = only(`<?php\n$log = sprintf("%s", $user);\n$db->query("DELETE FROM sessions WHERE expired = 1");`);
    assert.deepStrictEqual(security(logging), []);

    const realStacked = only(`<?php\n$db->query("SELECT 1; DROP TABLE users");`);
    assert.deepStrictEqual(security(realStacked), ["STACKED_QUERIES:error"]);
  });

  // ---- C22: severities by source ----

  test("cookies and client headers are errors, server-defined values are warnings", () => {
    const sev = (expr: string): string[] => security(only(`<?php\n$db->query("SELECT * FROM t WHERE v = '" . ${expr} . "'");`));
    assert.deepStrictEqual(sev("$_COOKIE['t']"), ["SQL_INJECTION:error"]);
    assert.deepStrictEqual(sev("$_SERVER['HTTP_USER_AGENT']"), ["SQL_INJECTION:error"]);
    assert.deepStrictEqual(sev("$request->header('X-Id')"), ["SQL_INJECTION:error"]);
    assert.deepStrictEqual(sev("$_SERVER['REMOTE_ADDR']"), ["SQL_INJECTION:warning"]);
    assert.deepStrictEqual(sev("getenv('APP_MODE')"), ["SQL_INJECTION:warning"]);
    assert.deepStrictEqual(sev("$_SESSION['uid']"), ["SQL_INJECTION:info"]);
  });

  test("a number filter that keeps signs is a warning, and only where `5--` hides a condition", () => {
    const filtered = (rest: string): SQLCall =>
      only(`<?php\n$id = filter_var($_GET['id'], FILTER_SANITIZE_NUMBER_INT);\n$db->query("SELECT a FROM t WHERE id = $id${rest}");`);
    const hidden = filtered(" AND owner = 7");
    assert.deepStrictEqual(security(hidden), ["SQL_INJECTION:warning"]);
    assert.match(injection(hidden)!.message, /5-- to cut off the rest/);
    assert.deepStrictEqual(security(filtered(" LIMIT 5")), []);
  });
});
