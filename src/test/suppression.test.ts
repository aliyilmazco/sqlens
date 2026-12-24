import * as assert from "assert";
import { AnalysisCache } from "../analysis/analysisCache";
import { phpRegions } from "../analysis/phpRegions";
import { IgnoreComments } from "../analysis/suppression";
import { applyTextEdits } from "../utils/phpLiteral";

const URI = "file:///ignore.php";

interface QueryReport {
  line: number;
  shown: string[];
  ignored: string[];
}

function report(code: string, disabledRules: string[] = []): QueryReport[] {
  const cache = new AnalysisCache();
  cache.updateDisabledRules(disabledRules);
  return cache.getDetection(URI, 1, code).queries.map((query) => {
    const { shown, ignored } = cache.getFindings(URI, 1, code, query);
    return { line: query.line, shown: shown.map((p) => p.type), ignored: ignored.map((p) => p.type) };
  });
}

/** Applies the edit that silences `rule` for a query (given by its place in the source), or in the file. */
function ignoreIn(code: string, rule: string, where: number | "file" = 0): string | null {
  const cache = new AnalysisCache();
  const queries = [...cache.getDetection(URI, 1, code).queries].sort((a, b) => a.line - b.line || a.column - b.column);
  const comments = cache.getIgnoreComments(URI, 1, code);
  const edit = where === "file" ? comments.fileEdit(rule) : comments.queryEdit(rule, queries[where]);
  return edit && applyTextEdits(code, [edit]);
}

const STAR = `$db->query("SELECT * FROM users");`;
const INJECTION = `$db->query("SELECT id FROM users WHERE id = " . $_GET['id']);`;

suite("Ignore comments", () => {
  test("ignore-next-line silences the named rule of the next query only", () => {
    const [first, second] = report(`<?php\n// sqlens-ignore-next-line SELECT_STAR\n${STAR}\n${STAR}`);
    assert.deepStrictEqual([first.shown, first.ignored], [[], ["SELECT_STAR"]]);
    assert.deepStrictEqual([second.shown, second.ignored], [["SELECT_STAR"], []]);
  });

  test("other rules of the same query stay", () => {
    const code = `<?php\n// sqlens-ignore-next-line SELECT_STAR\n$db->query("SELECT * FROM users WHERE a = NULL");`;
    assert.deepStrictEqual(report(code)[0].shown, ["NULL_COMPARISON"]);
  });

  test("ignore-line silences the line it is on", () => {
    const [first, second] = report(`<?php\n${STAR} // sqlens-ignore-line SELECT_STAR\n${STAR}`);
    assert.deepStrictEqual(first.ignored, ["SELECT_STAR"]);
    assert.deepStrictEqual(second.shown, ["SELECT_STAR"]);
  });

  test("ignore-file silences the whole file, wherever it stands", () => {
    const code = `<?php\n${STAR}\n/* sqlens-ignore-file SELECT_STAR */\n${STAR}`;
    assert.deepStrictEqual(report(code).map((q) => q.shown), [[], []]);
  });

  test("a comment without names silences every rule", () => {
    const code = `<?php\n# sqlens-ignore-next-line\n$db->query("SELECT * FROM users WHERE a = NULL AND b = " . $_GET['b']);`;
    const [query] = report(code);
    assert.deepStrictEqual(query.shown, []);
    assert.ok(query.ignored.includes("SQL_INJECTION") && query.ignored.includes("NULL_COMPARISON"));
  });

  test("a text that is not a rule name silences nothing", () => {
    for (const text of ["SELCT_STAR", "legacy report", "(checked)", "SELECT-STAR", "SELECT_STARS"]) {
      const code = `<?php\n// sqlens-ignore-next-line ${text}\n${STAR}`;
      assert.deepStrictEqual(report(code)[0].shown, ["SELECT_STAR"], text);
    }
  });

  test("a reason follows two hyphens", () => {
    for (const text of ["SELECT_STAR -- every column is exported", "-- NULL_COMPARISON is not meant here"]) {
      assert.deepStrictEqual(report(`<?php\n// sqlens-ignore-next-line ${text}\n${STAR}`)[0].ignored, ["SELECT_STAR"], text);
    }
    for (const reason of ["-- not SELECT_STAR", "because SELECT_STAR is fine", "(SELECT_STAR is fine)", "; SELECT_STAR"]) {
      const onlyOther = `<?php\n// sqlens-ignore-next-line NULL_COMPARISON ${reason}\n${STAR}`;
      assert.deepStrictEqual(report(onlyOther)[0].shown, ["SELECT_STAR"], reason);
    }
  });

  test("names can be separated by commas or spaces, in any case, after a colon", () => {
    for (const names of ["NULL_COMPARISON, SELECT_STAR", "null_comparison select_star", ": SELECT_STAR", "NULL_COMPARISON,SELECT_STAR"]) {
      assert.deepStrictEqual(report(`<?php\n// sqlens-ignore-next-line${names.startsWith(":") ? "" : " "}${names}\n${STAR}`)[0].shown, [], names);
    }
  });

  test("a list in a block comment goes on in the next line", () => {
    const names = `<?php\n/* sqlens-ignore-next-line NULL_COMPARISON,\n *   SELECT_STAR */\n${STAR}\n`;
    assert.deepStrictEqual(report(names)[0].ignored, ["SELECT_STAR"]);
    const prose = `<?php\n/**\n * sqlens-ignore-file\n * Generated code.\n */\n${STAR}\n`;
    assert.deepStrictEqual(report(prose)[0].ignored, ["SELECT_STAR"]);
  });

  test("a name in the next line of the comment never means every rule", () => {
    for (const name of ["NULL_COMPARISON", "null_comparison", "NULLCOMPARISON", "null-comparison", "NULL COMPARISON", "NUL_COMPARISON"]) {
      for (const comment of [`/* sqlens-ignore-next-line\n   ${name} */`, `// sqlens-ignore-next-line\n// ${name} is meant`]) {
        assert.deepStrictEqual(report(`<?php\n${comment}\n${STAR}\n`)[0].shown, ["SELECT_STAR"], comment);
      }
    }
    const lineComments = `<?php\n# sqlens-ignore-next-line NULL_COMPARISON,\n#   select_star\n${STAR}`;
    assert.deepStrictEqual(report(lineComments)[0].ignored, ["SELECT_STAR"]);
    const code = `<?php\n// sqlens-ignore-next-line\nmysql_query("SELECT * FROM users");`;
    assert.deepStrictEqual(report(code)[0].shown, [], "a function name is no rule name");
  });

  test("a block comment can hold several", () => {
    const code = `<?php\n/* sqlens-ignore-next-line SELECT_STAR,\n *   LARGE_OFFSET -- small\n * sqlens-ignore-file NULL_COMPARISON\n */\n${STAR}\n$db->query("SELECT * FROM a WHERE b = NULL");`;
    assert.deepStrictEqual(report(code).map((q) => q.shown), [[], ["SELECT_STAR"]]);
  });

  test("only what a comment starts with counts: not prose, not code that is commented out", () => {
    const comments = [
      `/*\n// sqlens-ignore-next-line SELECT_STAR\n$db->query("SELECT * FROM old");\n*/`,
      `/*\n    # sqlens-ignore-file\n*/`,
      `/**\n * To hide findings, write\n * sqlens-ignore-file\n */`,
      `/**\n * This file has no\n * sqlens-ignore-file comment, so every rule is checked.\n */`,
      `//    // sqlens-ignore-next-line SELECT_STAR`,
    ];
    for (const comment of comments) {
      assert.deepStrictEqual(report(`<?php\n${comment}\n${STAR}`)[0].shown, ["SELECT_STAR"], comment);
    }
  });

  test("blank lines and other comments may stand between the comment and the query", () => {
    const code = `<?php\n// sqlens-ignore-next-line SELECT_STAR\n// sqlens-ignore-next-line NULL_COMPARISON\n\n/* why\n   not */\n$db->query("SELECT * FROM users WHERE a = NULL");`;
    assert.deepStrictEqual(report(code)[0].ignored.sort(), ["NULL_COMPARISON", "SELECT_STAR"]);
  });

  test("the comment can stand above a statement that spans several lines", () => {
    const call = `$rows = User::query()\n    ->where('a', 1)\n    ->whereRaw("b = " . $_GET['b'])\n    ->get();`;
    assert.deepStrictEqual(report(`<?php\n${call}`)[0].shown.slice(0, 1), ["SQL_INJECTION"]);
    assert.deepStrictEqual(report(`<?php\n// sqlens-ignore-next-line\n${call}`)[0].shown, []);
    const argument = `<?php\n$db->query(\n    // sqlens-ignore-next-line SELECT_STAR\n    "SELECT * FROM users"\n);`;
    assert.deepStrictEqual(report(argument)[0].shown, []);
    const behind = `<?php\n$db->query(\n    "SELECT *\n     FROM users" // sqlens-ignore-line SELECT_STAR\n);`;
    assert.deepStrictEqual(report(behind)[0].shown, []);
  });

  test("a comment above a block does not reach the queries in it", () => {
    const code = `<?php\n// sqlens-ignore-next-line\nforeach ($db->query("SELECT * FROM users") as $row) {\n    ${INJECTION}\n}`;
    const [outer, inner] = report(code);
    assert.deepStrictEqual(outer.shown, []);
    assert.ok(inner.shown.includes("SQL_INJECTION"));
    const closure = `<?php\n// sqlens-ignore-next-line\nDB::transaction(function () use ($db) {\n    ${INJECTION}\n});`;
    assert.ok(report(closure)[0].shown.includes("SQL_INJECTION"));
  });

  test("a statement with several queries: a comment is for the query on its line", () => {
    const users = `$db->query("SELECT * FROM users WHERE id = " . $_GET['id'])`;
    const posts = `$db->query("SELECT * FROM posts WHERE id = " . $_GET['id'])`;
    const silenced = (code: string): boolean[] => report(`<?php\n${code}`).map((q) => q.shown.length === 0);
    assert.deepStrictEqual(silenced(`// sqlens-ignore-next-line\nreturn [\n  ${users},\n  ${posts},\n];`), [false, false]);
    assert.deepStrictEqual(silenced(`return [ // sqlens-ignore-line\n  ${users},\n  ${posts},\n];`), [false, false]);
    assert.deepStrictEqual(silenced(`return [\n  // sqlens-ignore-next-line\n  ${users},\n  ${posts},\n];`), [true, false]);
    assert.deepStrictEqual(silenced(`return [\n  ${users},\n  ${posts}, // sqlens-ignore-line\n];`), [false, true]);
    assert.deepStrictEqual(silenced(`// sqlens-ignore-next-line\n$a = ${users} ?:\n  ${posts};`), [true, false]);
    assert.deepStrictEqual(silenced(`// sqlens-ignore-next-line\n$a = ${users} ?: ${posts};`), [true, true]);
    const chain = `DB::table('users')\n  ->whereRaw("a = {$_GET['a']}")\n  ->orderByRaw($_GET['b'])`;
    assert.deepStrictEqual(silenced(`// sqlens-ignore-next-line\n$rows = ${chain}\n  ->get();`), [false, false]);
  });

  test("text in strings, heredocs and HTML is no comment", () => {
    const notComments = [
      `$a = "// sqlens-ignore-file";`,
      `$a = '\n// sqlens-ignore-file\n';`,
      `$a = "{$b["x"]}\n// sqlens-ignore-file\n";`,
      `$a = <<<SQL\n// sqlens-ignore-file\nSQL;`,
      `$a = <<<'SQL'\n  // sqlens-ignore-file\n  SQL;`,
      `?>\n// sqlens-ignore-file\n<!-- sqlens-ignore-file -->\n<?php`,
    ];
    for (const text of notComments) {
      assert.deepStrictEqual(report(`<?php\n${text}\n${STAR}`)[0].shown, ["SELECT_STAR"], text);
    }
    const after = `<?php\n$a = "it's {$b['x']} \\" ";\n$c = <<<T\nit's "\nT;\n// sqlens-ignore-next-line SELECT_STAR\n${STAR}`;
    assert.deepStrictEqual(report(after)[0].shown, [], "strings are left again");
  });

  test("a mention inside a sentence is no directive", () => {
    const code = `<?php\n// Do not write sqlens-ignore-file here.\n// sqlens-ignore-next-line-please\n${STAR}`;
    assert.deepStrictEqual(report(code)[0].shown, ["SELECT_STAR"]);
  });

  test("templates: the next line with PHP code counts", () => {
    const code = `<ul>\n<?php // sqlens-ignore-next-line SELECT_STAR ?>\n  <li>one</li>\n  <li><?= $db->query("SELECT * FROM users") ?></li>\n</ul>`;
    assert.deepStrictEqual(report(code)[0].shown, []);
  });

  test("a silenced injection does not bring back the hint it replaces", () => {
    const code = `<?php\n// sqlens-ignore-next-line SQL_INJECTION\n${INJECTION}`;
    assert.deepStrictEqual(report(code)[0].shown, []);
    assert.deepStrictEqual(report(`<?php\n${INJECTION}`, ["SQL_INJECTION"])[0].shown, ["SUGGEST_PREPARED_STMT"]);
  });

  test("Windows line endings", () => {
    const code = `<?php\r\n// sqlens-ignore-next-line SELECT_STAR\r\n${STAR}\r\n${STAR} // sqlens-ignore-line SELECT_STAR\r\n`;
    assert.deepStrictEqual(report(code).map((q) => q.shown), [[], []]);
    assert.strictEqual(
      ignoreIn(`<?php\r\n${STAR}\r\n`, "SELECT_STAR"),
      `<?php\r\n// sqlens-ignore-next-line SELECT_STAR\r\n${STAR}\r\n`
    );
  });
});

suite("Ignore comment edits", () => {
  /** The edit silences the rule, and the edit is what `expected` says. */
  function check(code: string, rule: string, expected: string | null, where: 0 | "file" = 0): void {
    const result = ignoreIn(code, rule, where);
    assert.strictEqual(result, expected);
    if (result !== null) {
      const [query] = report(result);
      assert.ok(!query.shown.includes(rule) && query.ignored.includes(rule), result);
    }
  }

  test("a comment above the statement, with its indentation", () => {
    check(
      `<?php\nif ($a) {\n\t$rows = $db->query("SELECT * FROM users");\n}`, "SELECT_STAR",
      `<?php\nif ($a) {\n\t// sqlens-ignore-next-line SELECT_STAR\n\t$rows = $db->query("SELECT * FROM users");\n}`
    );
    check(
      `<?php\nreturn $this->db\n    ->query("SELECT * FROM users");`, "SELECT_STAR",
      `<?php\n// sqlens-ignore-next-line SELECT_STAR\nreturn $this->db\n    ->query("SELECT * FROM users");`
    );
  });

  test("in a statement with several queries, the comment goes above the query itself", () => {
    const [a, b] = ["a", "b"].map((table) => `  '${table}' => $db->query("SELECT * FROM ${table}"),\n`);
    const result = ignoreIn(`<?php\nreturn [\n${a}${b}];\n`, "SELECT_STAR", 1)!;
    assert.strictEqual(result, `<?php\nreturn [\n${a}  // sqlens-ignore-next-line SELECT_STAR\n${b}];\n`);
    assert.deepStrictEqual(report(result).map((q) => q.shown), [["SELECT_STAR"], []]);
  });

  test("a comment above the SQL when none can stand above the call", () => {
    check(
      `<?php\n$a = "\n" . $db->query(\n  "SELECT * FROM users"\n) . $db->query("SELECT 1");`, "SELECT_STAR",
      `<?php\n$a = "\n" . $db->query(\n  // sqlens-ignore-next-line SELECT_STAR\n  "SELECT * FROM users"\n) . $db->query("SELECT 1");`
    );
  });

  test("an existing comment gets another name", () => {
    const query = `$db->query("SELECT * FROM users WHERE a = NULL");`;
    check(
      `<?php\n// sqlens-ignore-next-line SELECT_STAR -- small table\n${query}`, "NULL_COMPARISON",
      `<?php\n// sqlens-ignore-next-line SELECT_STAR, NULL_COMPARISON -- small table\n${query}`
    );
    check(
      `<?php\n${query} /* sqlens-ignore-line SELECT_STAR */`, "NULL_COMPARISON",
      `<?php\n${query} /* sqlens-ignore-line SELECT_STAR, NULL_COMPARISON */`
    );
    check(
      `<?php\n// sqlens-ignore-file SELECT_STAR\n${query}`, "NULL_COMPARISON",
      `<?php\n// sqlens-ignore-file SELECT_STAR, NULL_COMPARISON\n${query}`, "file"
    );
    check(
      `<?php\n// sqlens-ignore-next-line SELECT_STAR because it is small\n${query}`, "NULL_COMPARISON",
      `<?php\n// sqlens-ignore-next-line SELECT_STAR, NULL_COMPARISON because it is small\n${query}`
    );
  });

  test("a line that starts in HTML gets a PHP tag of its own", () => {
    check(
      `<ul>\n  <li><?= $db->query("SELECT * FROM users") ?></li>\n</ul>`, "SELECT_STAR",
      `<ul>\n<?php // sqlens-ignore-next-line SELECT_STAR ?>\n  <li><?= $db->query("SELECT * FROM users") ?></li>\n</ul>`
    );
    check(`<?php ${STAR}`, "SELECT_STAR", `<?php // sqlens-ignore-next-line SELECT_STAR ?>\n<?php ${STAR}`);
  });

  test("nothing is written where a comment would change the program", () => {
    for (const first of ["declare(strict_types=1);", "/* a */ declare(strict_types=1);", "namespace App;"]) {
      check(`<?php ${first} ${STAR}`, "SELECT_STAR", null);
      check(`<?php ${first} ${STAR}`, "SELECT_STAR", null, "file");
    }
    // Nothing may stand between `switch (...): ?>` and the first case.
    const cases = `<?php switch ($a): ?>\n<?php case 1: ${STAR} ?>\n<?php endswitch ?>\n`;
    check(cases, "SELECT_STAR", null);
    check(cases, "SELECT_STAR", `<?php // sqlens-ignore-file SELECT_STAR ?>\n${cases}`, "file");
    check(`<?php\n$a = "\n{$db->query("SELECT * FROM users")}";`, "SELECT_STAR",
      `<?php\n// sqlens-ignore-next-line SELECT_STAR\n$a = "\n{$db->query("SELECT * FROM users")}";`);
  });

  test("the file comment goes to the first line of code", () => {
    check(`<?php\n\ndeclare(strict_types=1);\n${STAR}`, "SELECT_STAR",
      `<?php\n// sqlens-ignore-file SELECT_STAR\n\ndeclare(strict_types=1);\n${STAR}`, "file");
    check(`#!/usr/bin/env php\n<?php\n${STAR}`, "SELECT_STAR",
      `#!/usr/bin/env php\n<?php\n// sqlens-ignore-file SELECT_STAR\n${STAR}`, "file");
    check(`<?php /* a\nb */\n${STAR}`, "SELECT_STAR",
      `<?php /* a\nb */\n// sqlens-ignore-file SELECT_STAR\n${STAR}`, "file");
    check(`<p>\n<?= $db->query("SELECT * FROM users") ?>\n</p>\n`, "SELECT_STAR",
      `<?php // sqlens-ignore-file SELECT_STAR ?>\n<p>\n<?= $db->query("SELECT * FROM users") ?>\n</p>\n`, "file");
  });
});

suite("PHP regions", () => {
  const kinds = (code: string): string[] => phpRegions(code).map((r) => `${r.kind}:${code.slice(r.start, r.end)}`);

  test("finds comments, strings and HTML", () => {
    assert.deepStrictEqual(
      kinds(`a<?php $a = 'it\\'s' . "x{$b["y"]}z"; // one ?>b<?= $c /* two */ # three\n#[Attr]\n`),
      ["html:a<?php", "string:'it\\'s'", `string:"x{$b["y"]}z"`, "comment:// one ", "html:?>b<?=", "comment:/* two */", "comment:# three"]
    );
  });

  test("an escaped brace starts no code in a string", () => {
    assert.deepStrictEqual(kinds(`<?php "\\{$a" . 'b' // c`), ["html:<?php", `string:"\\{$a"`, "string:'b'", "comment:// c"]);
  });

  test("text after __halt_compiler() is no code, and unfinished code ends with the file", () => {
    assert.deepStrictEqual(kinds(`<?php __halt_compiler(); // data`), ["html:<?php", "html:__halt_compiler(); // data"]);
    for (const open of [`"abc {$a["x`, "'abc", "/* abc", "<<<SQL\nabc", "`ls"]) {
      assert.strictEqual(kinds(`<?php ${open}`).length, 2, open);
    }
  });

  test("reads large files in linear time", () => {
    const pieces = [
      `"{$a["{$b["`, `/*`, `'`, `<<<A\n`, `?><?php `, `{{`, `//\n`, `"\\`,
      `# sqlens-ignore-next-line\n`, `/* sqlens-ignore-next-line A_B */`, `// sqlens-ignore-file\r`, `/*sqlens-ignore-file\n*`,
    ];
    const comments = ["sqlens-ignore-file ", "\n*sqlens-ignore-line ", " ", "*", "A_B,\n", "A_B ", "a_", "-- "].map((piece) => (
      "<?php /* sqlens-ignore-file " + piece.repeat(100_000)
    ));
    for (const code of [...pieces.map((piece) => "<?php " + piece.repeat(100_000)), ...comments]) {
      const piece = code.slice(0, 60);
      const start = Date.now();
      phpRegions(code);
      new IgnoreComments(code + "\n// sqlens-ignore-next-line\n");
      assert.ok(Date.now() - start < 2_000, `${JSON.stringify(piece)} took ${Date.now() - start} ms`);
    }
  });
});
