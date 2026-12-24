import * as assert from "assert";
import { normalizeRuleIds, RuleRegistry, SUPERSEDED_BY } from "../analysis/rules/index";
import { createDefaultSafetySignals, SQLCall } from "../analysis/phpAst";

suite("RuleRegistry Configuration Test Suite", () => {
  function makeSQLCall(overrides: Partial<SQLCall>): SQLCall {
    return {
      sql: "",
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
      ...overrides,
    };
  }

  test("filters disabled rules", () => {
    const registry = new RuleRegistry(["SELECT_STAR"]);
    const call = makeSQLCall({ sql: "SELECT * FROM users" });
    const patterns = registry.runAll(call);
    const selectStar = patterns.find(p => p.type === "SELECT_STAR");
    assert.ok(!selectStar, "SELECT_STAR should be filtered when disabled");
  });

  test("returns all rules when no rules disabled", () => {
    const registry = new RuleRegistry([]);
    const call = makeSQLCall({ sql: "SELECT * FROM users" });
    const patterns = registry.runAll(call);
    const selectStar = patterns.find(p => p.type === "SELECT_STAR");
    assert.ok(selectStar, "SELECT_STAR should be present when not disabled");
  });

  test("filters multiple disabled rules", () => {
    const registry = new RuleRegistry(["SELECT_STAR", "NULL_COMPARISON"]);
    const call = makeSQLCall({ sql: "SELECT * FROM users WHERE deleted_at = NULL" });
    const patterns = registry.runAll(call);
    assert.ok(!patterns.find(p => p.type === "SELECT_STAR"), "SELECT_STAR should be filtered");
    assert.ok(!patterns.find(p => p.type === "NULL_COMPARISON"), "NULL_COMPARISON should be filtered");
  });

  test("disabled rule ids are case-insensitive and trimmed", () => {
    const registry = new RuleRegistry([" select_star ", "Null_Comparison"]);
    const call = makeSQLCall({ sql: "SELECT * FROM users WHERE deleted_at = NULL" });
    const patterns = registry.runAll(call);
    assert.ok(!patterns.find(p => p.type === "SELECT_STAR"), "lower-case id with spaces disables SELECT_STAR");
    assert.ok(!patterns.find(p => p.type === "NULL_COMPARISON"), "mixed-case id disables NULL_COMPARISON");
  });

  test("blank and non-string entries are ignored", () => {
    const registry = new RuleRegistry(["", "   ", 42 as unknown as string, null as unknown as string]);
    const patterns = registry.runAll(makeSQLCall({ sql: "SELECT * FROM users" }));
    assert.ok(patterns.find(p => p.type === "SELECT_STAR"));
    assert.deepStrictEqual([...normalizeRuleIds([" a_b ", "C", 1, undefined, ""])], ["A_B", "C"]);
  });

  test("superseded hints are dropped only while the stronger rule is reported", () => {
    const call = makeSQLCall({ sql: "SELECT id FROM users WHERE id = $_GET[id]", isSafe: false, variables: ["$_GET"] });
    const all = new RuleRegistry().runAll(call);
    assert.ok(all.find(p => p.type === "SQL_INJECTION"));
    assert.ok(!all.find(p => p.type === "SUGGEST_PREPARED_STMT"));
    assert.deepStrictEqual([...SUPERSEDED_BY.SUGGEST_PREPARED_STMT].sort(), ["EZSQL_NO_ESCAPE", "LARAVEL_RAW_NO_BINDING", "SPRINTF_TAINT", "SQL_INJECTION", "WPDB_NO_PREPARE"]);
    const withoutInjection = new RuleRegistry(["sql_injection"]).runAll(call);
    assert.ok(withoutInjection.find(p => p.type === "SUGGEST_PREPARED_STMT"));
  });

  test("default constructor works without arguments", () => {
    const registry = new RuleRegistry();
    const call = makeSQLCall({ sql: "SELECT * FROM users" });
    const patterns = registry.runAll(call);
    assert.ok(patterns.find(p => p.type === "SELECT_STAR"), "Should work with default constructor");
  });
});
