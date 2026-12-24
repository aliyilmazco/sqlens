import * as assert from "assert";
import { TaintAnalyzer } from "../analysis/taint";
import { createDefaultSafetySignals, SQLCall } from "../analysis/phpAst";

suite("TaintAnalyzer Test Suite", () => {
  let analyzer: TaintAnalyzer;

  setup(() => {
    analyzer = new TaintAnalyzer();
  });

  function makeSQLCall(overrides: Partial<SQLCall>): SQLCall {
    return {
      sql: "",
      line: 5,
      column: 0,
      framework: "pdo",
      method: "query",
      hasBinding: false,
      isSafe: false,
      variables: [],
      enclosingLoop: false,
      loopType: null,
      surroundingCode: "",
      usesSprintfInterpolation: false,
      safetySignals: createDefaultSafetySignals(),
      ...overrides,
    };
  }

  test("detects taint flow from $_GET to SQL", () => {
    const code = `<?php
$id = $_GET['id'];
$result = $pdo->query("SELECT * FROM users WHERE id = $id");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$id"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.ok(flows.length > 0, "Should detect taint flow from $_GET");
    assert.strictEqual(flows[0].risk, "HIGH");
  });

  test("detects taint flow from $_POST to SQL", () => {
    const code = `<?php
$name = $_POST['name'];
$db->query("SELECT * FROM users WHERE name = '$name'");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$name"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.ok(flows.length > 0, "Should detect taint flow from $_POST");
    assert.strictEqual(flows[0].risk, "HIGH");
  });

  test("assigns HIGH risk to $_COOKIE (client-controlled)", () => {
    const code = `<?php
$token = $_COOKIE['session'];
$db->query("SELECT * FROM sessions WHERE token = '$token'");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$token"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.ok(flows.length > 0, "Should detect taint from $_COOKIE");
    assert.strictEqual(flows[0].risk, "HIGH");
  });

  test("assigns LOW risk to $_SESSION", () => {
    const code = `<?php
$uid = $_SESSION['user_id'];
$db->query("SELECT * FROM users WHERE id = $uid");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$uid"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    if (flows.length > 0) {
      assert.strictEqual(flows[0].risk, "LOW");
    }
  });

  test("returns empty flows for safe code", () => {
    const code = `<?php
$db->query("SELECT * FROM users WHERE active = 1");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 2,
        method: "query",
        variables: [],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.strictEqual(flows.length, 0, "Should not detect flows in safe code");
  });

  test("isVariableTainted works correctly", () => {
    const sources = [
      {
        type: "GET" as const,
        variable: "$_GET[",
        line: 1,
        column: 0,
      },
    ];
    assert.ok(
      analyzer.isVariableTainted("$_GET", sources),
      "Should detect tainted variable"
    );
    assert.ok(
      !analyzer.isVariableTainted("$safe_var", sources),
      "Should not flag safe variable"
    );
  });

  test("handles code with no superglobals", () => {
    const code = `<?php
$name = "test";
$db->query("SELECT * FROM users WHERE name = '$name'");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$name"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.strictEqual(
      flows.length,
      0,
      "Should not detect flows without superglobals"
    );
  });

  test("handles empty code", () => {
    const flows = analyzer.analyzeTaintFlow("", []);
    assert.strictEqual(flows.length, 0, "Should handle empty input");
  });

  test("detects taint from $_FILES", () => {
    const code = `<?php
$name = $_FILES['upload']['name'];
$db->query("INSERT INTO files (name) VALUES ('$name')");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$name"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.ok(flows.length > 0, "Should detect taint from $_FILES");
    assert.strictEqual(flows[0].risk, "HIGH");
  });

  test("detects taint from $_ENV", () => {
    const code = `<?php
$dbname = $_ENV['DB_NAME'];
$db->query("SELECT * FROM $dbname");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$dbname"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.ok(flows.length > 0, "Should detect taint from $_ENV");
    assert.strictEqual(flows[0].risk, "MEDIUM");
  });

  test("detects taint from getenv()", () => {
    const code = `<?php
$path = getenv('UPLOAD_PATH');
$db->query("SELECT * FROM uploads WHERE path = '$path'");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$path"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.ok(flows.length > 0, "Should detect taint from getenv()");
  });

  test("detects taint from php://input", () => {
    const code = `<?php
$body = file_get_contents('php://input');
$db->query("INSERT INTO logs (data) VALUES ('$body')");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$body"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.ok(flows.length > 0, "Should detect taint from php://input");
  });

  test("detects taint from $argv", () => {
    const code = `<?php
$id = $argv[1];
$db->query("SELECT * FROM users WHERE id = $id");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$id"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.ok(flows.length > 0, "Should detect taint from $argv");
  });

  test("does not flag sanitized input with intval", () => {
    const code = `<?php
$id = intval($_GET['id']);
$db->query("SELECT * FROM users WHERE id = $id");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$id"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    // intval sanitizes the input, so no taint flow through assignment
    const directFlows = flows.filter((f) => f.path.includes("$id"));
    // The assignment-based flow should be blocked by sanitizer
    assert.ok(
      directFlows.length === 0 || directFlows.every((f) => f.path.length <= 2),
      "Should recognize intval as sanitizer"
    );
  });

  test("does not flag sanitized input with escapeString and prepareForDb", () => {
    const code = `<?php
$value = $cms->escapeString($cms->prepareForDb($_POST['value']));
$db->query("SELECT * FROM translations WHERE value = '$value'");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$value"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.strictEqual(flows.length, 0, "Should recognize legacy escaping helpers as sanitizers");
  });

  test("the result of an unknown method is not user input", () => {
    const code = `<?php
$value = $cms->prepareForDb($_POST['value']);
$db->query("SELECT * FROM translations WHERE value = '$value'");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$value"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.strictEqual(flows.length, 0, "What prepareForDb() returns is not known");
  });

  test("tracks multi-step taint propagation", () => {
    const code = `<?php
$a = $_GET['id'];
$b = $a;
$db->query("SELECT * FROM users WHERE id = $b");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 4,
        method: "query",
        variables: ["$b"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.ok(flows.length > 0, "Should track multi-step taint");
  });

  test("tracks taint through .= concatenation", () => {
    const code = `<?php
$sql = "SELECT * FROM users";
$sql .= " WHERE id = " . $_GET['id'];
$db->query($sql);
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 4,
        method: "query",
        variables: ["$sql"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.ok(flows.length > 0, "Should track taint through .= concatenation");
  });

  test("tracks bare superglobal assignment", () => {
    const code = `<?php
$data = $_POST;
$name = $data['name'];
$db->query("SELECT * FROM users WHERE name = '$name'");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 4,
        method: "query",
        variables: ["$name"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.ok(flows.length > 0, "Should track bare superglobal assignment");
  });

  test("assigns HIGH risk to $_REQUEST", () => {
    const code = `<?php
$input = $_REQUEST['search'];
$db->query("SELECT * FROM items WHERE name = '$input'");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$input"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.ok(flows.length > 0, "Should detect $_REQUEST taint");
    assert.strictEqual(flows[0].risk, "HIGH");
  });

  test("assigns HIGH risk to client headers in $_SERVER", () => {
    const code = `<?php
$host = $_SERVER['HTTP_HOST'];
$db->query("SELECT * FROM sites WHERE host = '$host'");
?>`;
    const sqlCalls = [
      makeSQLCall({
        line: 3,
        method: "query",
        variables: ["$host"],
      }),
    ];
    const flows = analyzer.analyzeTaintFlow(code, sqlCalls);
    assert.ok(flows.length > 0, "Should detect taint from $_SERVER['HTTP_HOST']");
    assert.strictEqual(flows[0].risk, "HIGH");
  });

  test("assigns MEDIUM risk to server-defined $_SERVER keys", () => {
    const code = `<?php
$ip = $_SERVER['REMOTE_ADDR'];
$db->query("SELECT * FROM sites WHERE ip = '$ip'");
?>`;
    const flows = analyzer.analyzeTaintFlow(code, [makeSQLCall({ line: 3, variables: ["$ip"] })]);
    assert.ok(flows.length > 0, "Should detect taint from $_SERVER['REMOTE_ADDR']");
    assert.strictEqual(flows[0].risk, "MEDIUM");
  });

  // ---- Flow precision (review items 4, 5, 6, 10) ----

  test("does not link a nearby superglobal to a constant query", () => {
    const code = `<?php
$name = $_GET['name'];
echo "Hello " . $name;
$rows = $db->query("SELECT * FROM posts ORDER BY id DESC");
?>`;
    const flows = analyzer.analyzeTaintFlow(code, [makeSQLCall({ line: 4, variables: [] })]);
    assert.strictEqual(flows.length, 0, "A constant query has no taint flow");
  });

  test("a comparison is not an assignment", () => {
    const code = `<?php
$mode = 'x';
if ($mode == $_GET['m']) { }
$db->query("SELECT * FROM t WHERE mode = '" . $mode . "'");
?>`;
    const flows = analyzer.analyzeTaintFlow(code, [makeSQLCall({ line: 4, variables: ["$mode"] })]);
    assert.strictEqual(flows.length, 0, "== must not taint $mode");
  });

  test("reassignment with a constant clears taint", () => {
    const code = `<?php
$id = $_GET['id'];
$id = 5;
$db->query("SELECT * FROM t WHERE id = " . $id);
?>`;
    const flows = analyzer.analyzeTaintFlow(code, [makeSQLCall({ line: 4, variables: ["$id"] })]);
    assert.strictEqual(flows.length, 0);
  });

  test("an unrelated sanitizer does not clear taint", () => {
    const code = `<?php
$value = $_POST['value'];
$other = intval($_POST['page']);
$db->query("SELECT * FROM t WHERE v = '" . $value . "'");
?>`;
    const flows = analyzer.analyzeTaintFlow(code, [makeSQLCall({ line: 4, variables: ["$value"] })]);
    assert.ok(flows.length > 0, "intval() on another variable must not sanitize $value");
  });

  test("a sanitizer mentioned in a comment does not clear taint", () => {
    const code = `<?php
$id = $_GET['id'];
// TODO: use intval() here
$db->query("SELECT * FROM t WHERE id = " . $id);
?>`;
    const flows = analyzer.analyzeTaintFlow(code, [makeSQLCall({ line: 4, variables: ["$id"] })]);
    assert.ok(flows.length > 0);
  });

  test("taint does not cross function scopes", () => {
    const code = `<?php
function a() {
  $id = $_GET['id'];
  return $id;
}
function b($db, $id) {
  return $db->query("SELECT * FROM t WHERE id = " . $id);
}
?>`;
    const flows = analyzer.analyzeTaintFlow(code, [makeSQLCall({ line: 7, variables: ["$id"] })]);
    assert.strictEqual(flows.length, 0, "$id in b() is a parameter, not the $id of a()");
  });

  test("tracks taint far from the sink, across a multi-line assignment", () => {
    const code = `<?php
$filter =
    $_GET['f'];
${"$x = 1;\n".repeat(15)}$db->query("SELECT * FROM t WHERE f = '" . $filter . "'");
?>`;
    const flows = analyzer.analyzeTaintFlow(code, [makeSQLCall({ line: 19, variables: ["$filter"] })]);
    assert.ok(flows.length > 0, "Distance must not matter");
    assert.deepStrictEqual(flows[0].path, ["$_GET['f']", "$filter", "query"]);
  });

  test("tracks taint through array elements and foreach", () => {
    const code = `<?php
$params = [];
$params['id'] = $_GET['id'];
$params['limit'] = 10;
$db->query("SELECT * FROM t WHERE id = " . $params['id'] . " LIMIT " . $params['limit']);
foreach ($_POST['ids'] as $id) {
  $db->query("DELETE FROM t WHERE id = $id");
}
?>`;
    const flows = analyzer.analyzeTaintFlow(code, [
      makeSQLCall({ line: 5, variables: ["$params"] }),
      makeSQLCall({ line: 7, method: "query", variables: ["$id"] }),
    ]);
    assert.strictEqual(flows.filter((f) => f.sink.line === 5).length, 1, "Only $params['id'] is tainted");
    assert.ok(flows.some((f) => f.sink.line === 7 && f.source.type === "POST"), "foreach over $_POST taints $id");
  });

  test("tracks framework request input", () => {
    const code = `<?php
function show(Request $request) {
  $id = $request->input('id');
  return DB::select("SELECT * FROM t WHERE id = " . $id);
}
?>`;
    const flows = analyzer.analyzeTaintFlow(code, [makeSQLCall({ line: 4, method: "select", variables: ["$id"] })]);
    assert.ok(flows.length > 0);
    assert.strictEqual(flows[0].source.type, "REQUEST");
    assert.strictEqual(flows[0].risk, "HIGH");
  });

  test("filter_input without a numeric filter is raw input", () => {
    const code = `<?php
$name = filter_input(INPUT_GET, 'name');
$id = filter_input(INPUT_GET, 'id', FILTER_VALIDATE_INT);
$db->query("SELECT * FROM t WHERE name = '" . $name . "' AND id = " . $id);
?>`;
    const flows = analyzer.analyzeTaintFlow(code, [makeSQLCall({ line: 4, variables: ["$name", "$id"] })]);
    assert.strictEqual(flows.length, 1);
    assert.strictEqual(flows[0].source.type, "GET");
    assert.ok(flows[0].path.includes("$name"));
  });

  test("falls back to variable values for sinks that are not detected queries", () => {
    const code = `<?php
$id = $_GET['id'];
$repo->run($id);
?>`;
    const flows = analyzer.analyzeTaintFlow(code, [makeSQLCall({ line: 3, method: "run", variables: ["$id"] })]);
    assert.strictEqual(flows.length, 1);
    assert.strictEqual(flows[0].source.variable, "$_GET['id']");
  });
});
