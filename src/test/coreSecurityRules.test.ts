import * as assert from "assert";
import { SecurityRuleChecker } from "../analysis/rules/securityRules";
import { createDefaultSafetySignals, SQLCall, SQLSafetySignals } from "../analysis/phpAst";

/** Security rules on SQLCall objects (with and without AST facts). */
suite("Core security rules", () => {
  const checker = new SecurityRuleChecker();

  function call(overrides: Partial<SQLCall>, signals: Partial<SQLSafetySignals> = {}): SQLCall {
    return {
      sql: "SELECT * FROM users WHERE id = $id",
      line: 3,
      column: 7,
      framework: "pdo",
      method: "query",
      hasBinding: false,
      isSafe: false,
      variables: ["$id"],
      enclosingLoop: false,
      loopType: null,
      surroundingCode: "",
      usesSprintfInterpolation: false,
      ...overrides,
      safetySignals: { ...createDefaultSafetySignals(), ...signals },
    };
  }

  /** Facts as the AST analyzer sets them for tainted dynamic SQL. */
  function tainted(risk: "HIGH" | "MEDIUM" | "LOW", extra: Partial<SQLSafetySignals> = {}): Partial<SQLSafetySignals> {
    return {
      hasDynamicParts: true,
      hasTaintFlow: true,
      taintRisk: risk,
      taintSources: ["$_GET['id']"],
      hasUnquotedEscaping: false,
      ...extra,
    };
  }

  function types(c: SQLCall): string[] {
    return checker.check(c).map((p) => `${p.type}:${p.severity}`);
  }

  // ---- Item 7: taint risk -> severity ----

  test("maps taint risk HIGH / MEDIUM / LOW to error / warning / info", () => {
    assert.deepStrictEqual(types(call({}, tainted("HIGH"))), ["SQL_INJECTION:error"]);
    assert.deepStrictEqual(types(call({}, tainted("MEDIUM"))), ["SQL_INJECTION:warning"]);
    assert.deepStrictEqual(types(call({}, tainted("LOW"))), ["SQL_INJECTION:info"]);
  });

  test("reports position and names the sources", () => {
    const [finding] = checker.check(call({}, tainted("HIGH")));
    assert.strictEqual(finding.line, 3);
    assert.strictEqual(finding.column, 7);
    assert.ok(finding.message.includes("$_GET['id']"));
  });

  test("static SQL never gets SQL_INJECTION, even with a taint flag", () => {
    assert.deepStrictEqual(types(call({ sql: "SELECT 1", variables: [] }, tainted("HIGH", { hasDynamicParts: false }))), []);
  });

  test("safe dynamic parts are not injection", () => {
    assert.deepStrictEqual(types(call({}, tainted("HIGH", { hasLegacySafeHandling: true }))), []);
  });

  test("binding is not an exemption when input is in the SQL text", () => {
    const findings = checker.check(call({ method: "prepare", hasBinding: true }, tainted("HIGH")));
    assert.deepStrictEqual(findings.map((p) => p.type), ["SQL_INJECTION"]);
    assert.ok(findings[0].message.includes("prepared"));
  });

  test("unquoted escaping is explained", () => {
    const [finding] = checker.check(call({}, tainted("HIGH", { hasUnquotedEscaping: true })));
    assert.ok(finding.message.includes("outside quotes"));
  });

  // ---- Text fallback (no AST facts) ----

  test("text fallback: severity by superglobal", () => {
    const sev = (sql: string): string[] => types(call({ sql, variables: [] }));
    assert.deepStrictEqual(sev("SELECT * FROM t WHERE a = $_GET['a']"), ["SQL_INJECTION:error"]);
    assert.deepStrictEqual(sev("SELECT * FROM t WHERE a = '$_COOKIE[a]'"), ["SQL_INJECTION:error"]);
    assert.deepStrictEqual(sev("SELECT * FROM t WHERE a = '$_SERVER[HTTP_X_ID]'"), ["SQL_INJECTION:error"]);
    assert.deepStrictEqual(sev("SELECT * FROM t WHERE a = '$_SERVER[REMOTE_ADDR]'"), ["SQL_INJECTION:warning"]);
    assert.deepStrictEqual(sev("SELECT * FROM t WHERE a = $_SESSION[uid]"), ["SQL_INJECTION:info"]);
  });

  test("text fallback ignores input-looking code around a static query", () => {
    const c = call({
      sql: "SELECT * FROM posts",
      variables: [],
      surroundingCode: "$a = $argv[1];\n$b = getenv('X');\n$c = file_get_contents('php://input');\n// mysql_query('x')",
    });
    assert.deepStrictEqual(types(c), []);
  });

  // ---- Item 18: one primary finding ----

  test("framework rules are folded into SQL_INJECTION when input reaches the SQL", () => {
    const ez = checker.check(call({
      framework: "ezsql",
      method: "get_results",
      sql: "SELECT * FROM u WHERE n = '%s'",
      usesSprintfInterpolation: true,
    }, tainted("HIGH", { sprintfPlaceholderTypes: ["s"] })));
    assert.deepStrictEqual(ez.map((p) => p.type), ["SQL_INJECTION"]);
    assert.ok(ez[0].suggestion!.includes("sprintf()") && ez[0].suggestion!.includes("$db->escape()"));

    const wp = checker.check(call({ framework: "wordpress", method: "get_results" }, tainted("HIGH")));
    assert.deepStrictEqual(wp.map((p) => p.type), ["SQL_INJECTION"]);
    assert.ok(wp[0].suggestion!.includes("$wpdb->prepare()"));

    const raw = checker.check(call({ framework: "laravel-db", method: "raw", sql: "COUNT($id)" }, tainted("HIGH")));
    assert.deepStrictEqual(raw.map((p) => p.type), ["SQL_INJECTION"]);
    assert.ok(raw[0].suggestion!.includes("does not accept bindings"));
  });

  test("hygiene rules fire as warnings for dynamic values of unknown origin", () => {
    const unknown: Partial<SQLSafetySignals> = { hasDynamicParts: true, hasUnquotedEscaping: false, taintSources: [] };
    assert.deepStrictEqual(
      types(call({ framework: "ezsql", method: "get_results" }, unknown)),
      ["EZSQL_NO_ESCAPE:warning"]
    );
    assert.deepStrictEqual(
      types(call({ sql: "SELECT * FROM u WHERE n = '%s'", usesSprintfInterpolation: true }, { ...unknown, sprintfPlaceholderTypes: ["s"] })),
      ["SPRINTF_TAINT:warning"]
    );
    assert.deepStrictEqual(
      types(call({ sql: "SELECT * FROM u WHERE id = %d", usesSprintfInterpolation: true }, { ...unknown, hasLegacySafeHandling: true, sprintfPlaceholderTypes: ["d"] })),
      []
    );
  });

  // ---- Items 19 / 20 ----

  test("WPDB_NO_PREPARE and LARAVEL_RAW_NO_BINDING ignore static SQL", () => {
    const facts: Partial<SQLSafetySignals> = { hasDynamicParts: false, hasUnquotedEscaping: false, taintSources: [] };
    assert.deepStrictEqual(types(call({ framework: "wordpress", method: "get_results", sql: "SELECT * FROM wp_posts", variables: [] }, facts)), []);
    assert.deepStrictEqual(types(call({ framework: "laravel-db", method: "raw", sql: "COUNT(*) as total", variables: [] }, facts)), []);
    // Without AST facts the SQL text decides.
    assert.deepStrictEqual(types(call({ framework: "wordpress", method: "get_results", sql: "SELECT * FROM wp_posts WHERE status = 'publish'", variables: [] })), []);
  });

  test("WPDB_NO_PREPARE ignores prepare() elsewhere in the surrounding code", () => {
    const c = call(
      { framework: "wordpress", method: "query", surroundingCode: "$wpdb->prepare('SELECT 1 WHERE a = %d', 1);" },
      { hasDynamicParts: true, hasUnquotedEscaping: false, taintSources: [] }
    );
    assert.deepStrictEqual(types(c), ["WPDB_NO_PREPARE:warning"]);
  });

  // ---- Item 21 ----

  test("DEPRECATED_MYSQL comes from the call, not from comments", () => {
    const facts: Partial<SQLSafetySignals> = { hasDynamicParts: false, hasUnquotedEscaping: false, taintSources: [] };
    assert.deepStrictEqual(types(call({ sql: "SELECT 1", variables: [], method: "mysql_query", framework: "mysql" }, facts)), ["DEPRECATED_MYSQL:error"]);
    assert.deepStrictEqual(types(call({ sql: "SELECT 1", variables: [], surroundingCode: "mysql_query('SELECT 1');" }, facts)), []);
    // Text fallback strips PHP comments.
    assert.deepStrictEqual(types(call({ sql: "SELECT 1", variables: [], surroundingCode: "// mysql_query('SELECT 1');\n/* mysql_query() */" })), []);
    assert.deepStrictEqual(types(call({ sql: "SELECT 1", variables: [], surroundingCode: "mysql_query('SELECT 1');" })), ["DEPRECATED_MYSQL:error"]);
  });

  test("text rules ignore string literals and comments", () => {
    const facts: Partial<SQLSafetySignals> = { hasDynamicParts: false, hasUnquotedEscaping: false, taintSources: [] };
    const none = (sql: string): void => assert.deepStrictEqual(types(call({ sql, variables: [] }, facts)), [], sql);
    none("SELECT * FROM t WHERE note = 'x; DELETE FROM users'");
    none("SELECT * FROM t -- ; DROP TABLE t");
    none("SELECT * FROM t WHERE note = 'SLEEP(5) and information_schema'");
    none("SELECT * FROM t WHERE note = 'GRANT ALL'");
    assert.deepStrictEqual(types(call({ sql: "SELECT 1; DROP TABLE users", variables: [] }, facts)), ["STACKED_QUERIES:error"]);
  });
});
