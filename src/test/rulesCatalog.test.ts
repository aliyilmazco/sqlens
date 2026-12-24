import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { AntiPatternDetector } from "../analysis/antiPatterns";
import { createDefaultSafetySignals, SQLCall } from "../analysis/phpAst";
import { RULE_CATALOG } from "../analysis/rules/ruleTypes";

const CHECKER_FILES = ["securityRules", "safetyRules", "performanceRules", "correctnessRules", "bestPracticeRules"];

/** Rule types written as `type: "X"` in the checker sources (compiled JS next to this test, or TS). */
function emittedTypes(): Set<string> {
  const dir = path.resolve(__dirname, "../analysis/rules");
  const types = new Set<string>();
  for (const name of CHECKER_FILES) {
    const file = [".js", ".ts"].map(ext => path.join(dir, name + ext)).find(f => fs.existsSync(f));
    assert.ok(file, `checker source for ${name} not found in ${dir}`);
    const source = fs.readFileSync(file!, "utf8");
    for (const m of source.matchAll(/\btype:\s*"([A-Z][A-Z0-9_]*)"/g)) {
      types.add(m[1]);
    }
  }
  return types;
}

function makeCall(sql: string, over: Partial<SQLCall> = {}): SQLCall {
  return {
    sql, line: 1, column: 0, framework: "pdo", method: "query", hasBinding: false, isSafe: true, variables: [],
    enclosingLoop: false, loopType: null, surroundingCode: "", usesSprintfInterpolation: false,
    safetySignals: createDefaultSafetySignals(), ...over,
  };
}

suite("Rule catalog", () => {
  const catalogTypes = new Set(RULE_CATALOG.map(e => e.type as string));

  test("catalog entries are unique and well-formed", () => {
    assert.strictEqual(catalogTypes.size, RULE_CATALOG.length);
    for (const entry of RULE_CATALOG) {
      assert.ok(["security", "safety", "performance", "correctness", "best-practice"].includes(entry.category), entry.type);
      assert.ok(["error", "warning", "info"].includes(entry.defaultSeverity), entry.type);
      assert.ok(entry.description.length > 10, entry.type);
    }
  });

  test("every emitted rule type is in the catalog, and every catalog type is emitted", () => {
    const emitted = emittedTypes();
    assert.ok(emitted.size >= 50, `expected the full rule set, found ${emitted.size}`);
    const missing = [...emitted].filter(t => !catalogTypes.has(t));
    const dead = [...catalogTypes].filter(t => !emitted.has(t));
    assert.deepStrictEqual(missing, [], "emitted but not in RULE_CATALOG");
    assert.deepStrictEqual(dead, [], "in RULE_CATALOG but never emitted");
    assert.ok(!catalogTypes.has("MISSING_INDEX") && !catalogTypes.has("OLD_JOIN_SYNTAX"));
  });

  test("findings on a corpus carry the catalog category", () => {
    const corpus: SQLCall[] = [
      makeCall("SELECT * FROM users WHERE password = 'x' AND id = $_GET[id]", { isSafe: false }),
      makeCall("UPDATE users SET a = 1; DELETE FROM t; DROP TABLE x; RENAME TABLE a TO b"),
      makeCall("ALTER TABLE t DROP COLUMN c"),
      makeCall("INSERT INTO t VALUES (1)", { surroundingCode: "echo $e->getMessage();" }),
      makeCall("REPLACE INTO t (a) VALUES (1)"),
      makeCall("SELECT a, b FROM t, u WHERE a = NULL OR b = 1 AND c = 2 OR d = 3 OR e LIKE '%x' ORDER BY RAND() LIMIT 5 OFFSET 5000",
        { framework: "ezsql", enclosingLoop: true, loopType: "for" }),
      makeCall("SELECT COUNT(email) FROM t HAVING x > 1", { surroundingCode: "if ($n > 0) {}" }),
      makeCall("SELECT DISTINCT d, name, COUNT(*) FROM t JOIN u ON DATE(t.c) = u.d WHERE id NOT IN (SELECT x FROM y) GROUP BY d"),
      makeCall("SELECT CASE WHEN a THEN 1 END FROM t WHERE d BETWEEN '2024-01-01' AND '2024-01-31' UNION SELECT 1 FROM u"),
      makeCall("SELECT x FROM (SELECT * FROM (SELECT 1) a) b, c WHERE c.id = b.id LIMIT 3 FOR UPDATE"),
      makeCall("SELECT u.n, (SELECT 1 FROM o WHERE o.u = u.id) FROM users u LIMIT 10 OFFSET 200"),
    ];
    const seen = new Set<string>();
    const detector = new AntiPatternDetector();
    for (const call of corpus) {
      for (const p of detector.detectAntiPatterns(call)) {
        const entry = RULE_CATALOG.find(e => e.type === p.type);
        assert.ok(entry, `${p.type} missing from the catalog`);
        assert.strictEqual(p.category, entry!.category, `${p.type} category`);
        seen.add(p.type);
      }
    }
    assert.ok(seen.size >= 30, `corpus should exercise most rules, saw ${seen.size}`);
  });

  test("findings never exceed the catalog's default severity", () => {
    const rank = { info: 0, warning: 1, error: 2 } as const;
    const corpus: SQLCall[] = [
      makeCall("SELECT * FROM users WHERE id = $_GET[id]", { isSafe: false }),
      makeCall("SELECT * FROM t WHERE n = '$name'", { framework: "ezsql", variables: ["$name"] }),
      makeCall("SELECT * FROM wp_posts WHERE s = '$status'", { framework: "wordpress", variables: ["$status"] }),
      makeCall("SELECT * FROM users ORDER BY $column", { framework: "laravel-db", method: "raw", variables: ["$column"] }),
      makeCall("SELECT * FROM t WHERE a = '%s'", { usesSprintfInterpolation: true, variables: ["$a"] }),
      makeCall("SELECT 1; DELETE FROM t"),
      makeCall("SELECT LOAD_FILE('/etc/passwd'), SLEEP(5) FROM information_schema.tables"),
      makeCall("GRANT ALL ON *.* TO 'u'"),
    ];
    const detector = new AntiPatternDetector();
    for (const call of corpus) {
      for (const p of detector.detectAntiPatterns(call)) {
        const entry = RULE_CATALOG.find(e => e.type === p.type)!;
        assert.ok(
          rank[p.severity] <= rank[entry.defaultSeverity],
          `${p.type} emitted ${p.severity} but the catalog says ${entry.defaultSeverity}`
        );
      }
    }
  });
});
