import * as assert from "assert";
import { SQLDetector } from "../analysis/sqlDetect";
import { AntiPatternDetector } from "../analysis/antiPatterns";
import { TaintAnalyzer } from "../analysis/taint";

/** Generated file: `$vN = $_GET['pN'];` lines mixed with constant queries. */
function generate(lines: number): string {
  const out = ["<?php"];
  for (let i = 0; out.length < lines; i++) {
    out.push(`$v${i} = $_GET['p${i}'];`);
    out.push(`$name${i} = strtoupper($v${i}) . '-x';`);
    out.push(`$rows${i} = $db->query("SELECT id, name FROM t${i} WHERE status = 1 ORDER BY id");`);
    out.push(`if ($rows${i}) { echo $name${i}; }`);
    out.push(`$sql${i} = "SELECT id FROM u${i}";`);
    out.push(`$sql${i} .= " WHERE id = " . intval($v${i});`);
    out.push(`$pdo->query($sql${i});`);
  }
  return out.join("\n");
}

suite("Core performance", () => {
  test("5,000-line file: parse + taint + rules stay well under the budget", function () {
    this.timeout(10000);
    const code = generate(5000);
    const detector = new SQLDetector();
    const rules = new AntiPatternDetector();

    detector.detectSQLInDocument(generate(200)); // warm up the JIT

    const start = process.hrtime.bigint();
    const result = detector.detectSQLInDocument(code);
    for (const q of result.queries) {
      rules.detectAntiPatterns(q);
    }
    const ms = Number(process.hrtime.bigint() - start) / 1e6;

    assert.ok(result.totalQueries > 1000, `expected many queries, got ${result.totalQueries}`);
    assert.strictEqual(result.riskyQueries, 0, "No query uses the superglobals: none is risky");
    // Target is < 200 ms (measured ~30-60 ms); the bound is generous for slow CI machines.
    assert.ok(ms < 1500, `analysis took ${ms.toFixed(1)} ms`);
  });

  test("standalone TaintAnalyzer scales linearly", function () {
    this.timeout(10000);
    const analyzer = new TaintAnalyzer();
    const time = (lines: number): number => {
      const code = generate(lines);
      const sinks = new SQLDetector().detectSQLInDocument(code).queries;
      const start = process.hrtime.bigint();
      analyzer.analyzeTaintFlow(code, sinks);
      return Number(process.hrtime.bigint() - start) / 1e6;
    };
    time(300);
    const small = Math.max(time(1250), 1);
    const large = time(5000);
    // Linear would be ~4x; the old pairwise scan was ~64x. Allow noise.
    assert.ok(large < small * 16 + 50, `1250 lines: ${small.toFixed(1)} ms, 5000 lines: ${large.toFixed(1)} ms`);
  });

  test("1,600 queries on one line (minified file)", function () {
    this.timeout(10000);
    const code = "<?php " + `$pdo->query("SELECT a FROM t WHERE id = $id");`.repeat(1600);
    const start = Date.now();
    const { queries } = new SQLDetector().detectSQLInDocument(code);
    const rules = new AntiPatternDetector();
    queries.forEach((query) => rules.detectAntiPatterns(query));
    const ms = Date.now() - start;
    assert.strictEqual(queries.length, 1600);
    assert.ok(ms < 1000, `took ${ms} ms`);
  });

  const numbered = (count: number, item: (i: number) => string, separator: string): string =>
    Array.from({ length: count }, (_, i) => item(i)).join(separator);

  /** Shapes whose naive evaluation takes exponential time or never ends. */
  const SHAPES: Record<string, string> = {
    "nested pass-through calls": `$q = ${"str_pad(".repeat(60)}$_GET['a']${", 3)".repeat(60)};`,
    "sprintf inside the arguments of sprintf": `$q = sprintf("%s %s", sprintf("%s", $a), $b ? sprintf("%s", $c) : "x");`,
    "nested loops": "foreach ($a as $b) {".repeat(25) + `$q .= $_GET['a'];` + "}".repeat(25),
    "loops nested far deeper than real code": numbered(400, (i) => `foreach ($a${i} as $v${i}) { $q .= $v${i};`, " ") + "}".repeat(400),
    "conditions nested far deeper than real code": numbered(400, (i) => `if ($_GET['a${i}']) { $v${i} = $_GET['a${i}']; } else { $q .= $v${i};`, " ") + "}".repeat(400),
    "arrow functions called in each other": `$q = ${numbered(60, (i) => `(fn($x${i}) => $x${i} . `, "")}'a'${")($_GET['a'])".repeat(60)};`,
    "labels in nested blocks": numbered(200, (i) => `{ if ($a${i}) { goto l${i}; } $q .= $_GET['a${i}'];`, " ") + numbered(200, (i) => `l${199 - i}: $q .= 'x'; }`, " "),
    "an object that can be of many classes": `${numbered(10, (i) => `class K${i} { public $a; function set($v) { $this->a = $this->clean($v); return $this; } function clean($v) { return trim($v); } }`, " ")} switch ($_GET['k']) { ${numbered(10, (i) => `case ${i}: $o = new K${i}; break;`, " ")} } ${numbered(200, (i) => `$o->set($_GET['a${i}'])->set($_GET['b${i}']);`, " ")} $q = $o->a;`,
    "an array that contains itself": "while ($x) { $q = [$q, $q, 'k' => [$q]]; }",
    "functions calling each other": Array.from({ length: 40 }, (_, i) =>
      `function f${i}($v) { return f${i + 1}($v) . f${i + 1}($v) . f${(i + 7) % 40}($v); }`).join("\n") + "$q = f0($_GET['a']);",
    "a method that changes $this and calls itself":
      "class A { function f($v) { $this->a[] = [$this->a, $v]; return $this->f($this->a) . $this->f($v); } }",
    "a long chain of ||": `$q = $_GET['a']; if (${numbered(1000, (i) => `$q == '${i}'`, " || ")}) { $r = 1; }`,
    "a long chain of && that assigns": `$q = $_GET['a']; if (${numbered(1000, (i) => `($a${i} = $q)`, " && ")}) { $r = 1; }`,
    "a long chain of calls": `$q = $_GET['a']; if (${numbered(1000, (i) => `in_array($q, ['${i}'], true)`, " || ")}) { $r = 1; }`,
    "a long chain of ??": `$q = ${numbered(1000, (i) => `$_GET['a${i}']`, " ?? ")};`,
    "a match with many arms": `$q = match($_GET['a']) { ${numbered(1000, (i) => `'k${i}' => 'v${i}'`, ", ")}, default => 'd' };`,
    "a switch with many cases": `switch ($_GET['a']) { ${numbered(1000, (i) => `case 'k${i}': $q = 'v${i}'; break;`, " ")} }`,
    "many elseif branches": numbered(500, (i) => `if ($_GET['a'] == 'k${i}') { $q = 'v${i}'; }`, " else"),
    "an array with many items": `$a = [${numbered(10000, (i) => `'k${i}' => $_GET['a']`, ", ")}]; $q = $a['k7'];`,
    "many properties without an assignment": `class A { private $p; function f() { $this->p = $_GET['a']; } function g() { return [${numbered(8000, (i) => `$this->property${i}`, ", ")}]; } }`,
    "a long text of property names": `class A { private $p; function f() { $this->p = $_GET['a']; return '${"->abcdefgh[".repeat(20000)}'; } }`,
    "a long text of properties": `class A { private $p; function f() { $this->p = $_GET['a']; } function g() { return <<<T\n${"$this->abc and text\n".repeat(9000)}T;\n} }`,
    "a long placeholder of sprintf": `$q = sprintf("%${"0".repeat(200000)}", $_GET['a']);`,
    "a long regular expression": `$q = $_GET['a']; if (!preg_match('/^${"(a|".repeat(60000)}/', $q)) { exit; }`,
  };
  for (const [name, php] of Object.entries(SHAPES)) {
    test(`stays fast: ${name}`, function () {
      this.timeout(20000);
      const start = Date.now();
      const { queries } = new SQLDetector().detectSQLInDocument(`<?php\n${php}\n$pdo->query("SELECT a FROM t WHERE b = $q");`);
      const ms = Date.now() - start;
      assert.strictEqual(queries.length, 1);
      // Half a second at most when measured: a slow CI machine passes, exponential growth does not.
      assert.ok(ms < 5000, `took ${ms} ms`);
    });
  }
});
