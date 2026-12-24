import * as assert from "assert";
import { AntiPatternDetector } from "../analysis/antiPatterns";
import { createDefaultSafetySignals, SQLCall } from "../analysis/phpAst";

// Adversarial inputs for the regex / scanner based rules. Every rule must stay
// roughly linear: the bound is generous (machines and CI vary), the real
// numbers are a few milliseconds per 50 KB input.
const SIZE = 50 * 1024;
const BOUND_MS = 1000;

function fill(unit: string, prefix = "", suffix = ""): string {
  const body = unit.repeat(Math.ceil((SIZE - prefix.length - suffix.length) / unit.length));
  return (prefix + body + suffix).slice(0, SIZE + suffix.length);
}

const SQL_INPUTS: Record<string, string> = {
  "spaces then (": "SELECT a, COUNT(*) FROM t GROUP BY" + " ".repeat(SIZE) + "(",
  "deep parentheses": "SELECT " + "(".repeat(SIZE / 2) + "1" + ")".repeat(SIZE / 2),
  "unclosed parentheses": "SELECT a FROM t WHERE " + "(".repeat(SIZE),
  "unmatched closing parentheses": "SELECT a FROM t WHERE " + ")".repeat(SIZE),
  "nested subqueries": fill("(SELECT a FROM t u WHERE u.x = t.x AND b IN ", "SELECT * FROM t WHERE y IN "),
  "AND/OR chain": fill("a = 1 AND b = 2 OR ", "SELECT a FROM t WHERE ", "c = 3"),
  "BETWEEN chain": fill("x BETWEEN 1 AND 2 OR ", "SELECT a FROM t WHERE ", "1"),
  "CASE without END": fill("CASE WHEN a = 1 THEN ", "SELECT ", "1 FROM t"),
  "quotes": "SELECT a FROM t WHERE x = " + "'".repeat(SIZE),
  "unclosed string": "SELECT a FROM t WHERE password = '%" + "0".repeat(SIZE),
  "commas": fill("a,", "SELECT ", " b FROM t GROUP BY c"),
  "select and group lists": "SELECT " + Array.from({ length: 3000 }, (_, i) => `c${i} AS a${i}`).join(", ")
    + " FROM t GROUP BY " + Array.from({ length: 3000 }, (_, i) => `a${i}`).join(", "),
  "nested functions": "SELECT a FROM t WHERE x = " + "LOWER(".repeat(SIZE / 6) + "1" + ")".repeat(SIZE / 6),
  "PHP braces": fill("{$", "SELECT a FROM t WHERE x = "),
  "PHP variables": fill("$a ", "DELETE FROM t "),
  "statements": fill("DELETE FROM t; "),
  "joins": fill("JOIN b ON a.x = b.y ", "SELECT id FROM a "),
  "comma joins": fill("t, ", "SELECT name FROM ", "u"),
  "comments": fill("-- x\n/* y */ # z\n", "SELECT a FROM t WHERE "),
  "dots": "SELECT " + fill("a.", "", "b") + " FROM t",
};

const CONTEXT_INPUTS: Record<string, string> = {
  "echo(": fill("echo("),
  "print_r(, spaces": fill("print_r(, " + " ".repeat(200)),
  "arrows": fill("-> "),
  "PHP quotes": fill("'\""),
  "foreach headers": fill("foreach ($pdo->query('x') as $r) {\n"),
  "> spaces": fill(">" + " ".repeat(100)),
};

function makeCall(sql: string, surroundingCode = ""): SQLCall {
  return {
    sql,
    line: 6,
    column: 0,
    framework: "ezsql",
    method: "query",
    hasBinding: false,
    isSafe: true,
    variables: [],
    enclosingLoop: true,
    loopType: "foreach",
    surroundingCode,
    usesSprintfInterpolation: false,
    safetySignals: createDefaultSafetySignals(),
  };
}

suite("Rule performance on adversarial 50 KB input", () => {
  const detector = new AntiPatternDetector();

  for (const [name, sql] of Object.entries(SQL_INPUTS)) {
    test(`SQL: ${name}`, () => {
      const start = Date.now();
      detector.detectAntiPatterns(makeCall(sql));
      const ms = Date.now() - start;
      assert.ok(ms < BOUND_MS, `${name}: ${ms} ms`);
    });
  }

  for (const [name, code] of Object.entries(CONTEXT_INPUTS)) {
    test(`PHP context: ${name}`, () => {
      const start = Date.now();
      detector.detectAntiPatterns(makeCall("SELECT COUNT(*) FROM t FOR UPDATE", code));
      const ms = Date.now() - start;
      assert.ok(ms < BOUND_MS, `${name}: ${ms} ms`);
    });
  }
});
