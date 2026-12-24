import * as assert from "assert";
import { AnalysisCache } from "../analysis/analysisCache";
import { findingLines, ignoredReason, injectionRisk, queryStatus } from "../providers/queryStatus";

/** Status, report lines and reason of the only query of a file. */
function describeQuery(code: string, disabledRules: string[] = []): { status: string; lines: string[]; reason: string; risk: string } {
  const cache = new AnalysisCache();
  cache.updateDisabledRules(disabledRules);
  const source = `<?php\n${code}`;
  const [query] = cache.getDetection("file:///status.php", 1, source).queries;
  const findings = cache.getFindings("file:///status.php", 1, source, query);
  return {
    status: queryStatus(findings), lines: findingLines(findings), reason: ignoredReason(findings), risk: injectionRisk(query),
  };
}

const INJECTION = `$pdo->query("SELECT id FROM users WHERE id = " . $_GET['id']);`;
const TURNED_OFF = "User input reaches this query, but the rule that reports it is turned off";

suite("Query status", () => {
  test("a query is safe when nothing was found", () => {
    const { status, lines, risk } = describeQuery(`$pdo->query("SELECT id FROM users");`);
    assert.deepStrictEqual([status, lines], ["safe", ["", "-- Issues --", "[OK] No issues detected."]]);
    assert.strictEqual(risk, "none, there are no PHP values in the SQL text");
  });

  test("findings decide, by the worst of them", () => {
    const { status, lines, risk } = describeQuery(INJECTION);
    assert.strictEqual(status, "error");
    assert.ok(lines[2].startsWith("[ERROR] ") && lines[2].endsWith("(SQL_INJECTION)"), lines[2]);
    assert.strictEqual(risk, "$_GET['id'] reaches the SQL text");
    assert.strictEqual(describeQuery(`$pdo->query("SELECT * FROM users");`).status, "warning");
  });

  test("a query with silenced findings is not safe", () => {
    const { status, lines, reason } = describeQuery(`// sqlens-ignore-next-line\n$pdo->query("DELETE FROM users");`);
    assert.strictEqual(status, "ignored");
    assert.strictEqual(reason, "A comment silences: DELETE_NO_WHERE");
    assert.deepStrictEqual(lines.slice(0, 2), ["", "-- Ignored by a comment --"]);
    assert.ok(lines[2].endsWith("(DELETE_NO_WHERE)") && !lines.some((line) => line.includes("No issues")), lines.join("\n"));
  });

  test("neither is one whose rule is turned off", () => {
    const { status, lines, reason } = describeQuery(INJECTION, ["SQL_INJECTION", "SUGGEST_PREPARED_STMT"]);
    assert.deepStrictEqual([status, reason], ["ignored", TURNED_OFF]);
    assert.deepStrictEqual(lines, ["", "-- Issues --", `${TURNED_OFF}.`]);
    const withHint = describeQuery(INJECTION, ["SQL_INJECTION"]);
    assert.ok(withHint.lines[2].startsWith("[INFO] ") && withHint.lines.at(-1) === `${TURNED_OFF}.`, withHint.lines.join("\n"));
  });
});
