import * as assert from "assert";
import { SQLDetector } from "../analysis/sqlDetect";

/** Files that are not valid PHP (yet): the analysis must end and report what it can read. */
suite("Core parser recovery", () => {
  const INJECTION = `  function find($pdo) {
    return $pdo->query("SELECT id FROM users WHERE id = " . $_GET['id']);
  }
`;

  function unsafeLines(code: string): number[] {
    return new SQLDetector().detectSQLInDocument(code).queries.filter((q) => !q.isSafe).map((q) => q.line);
  }

  test("files that open code with <? are read, with their HTML", () => {
    const query = `mysql_query("SELECT id FROM users WHERE id = $_GET[id]");`;
    assert.deepStrictEqual(unsafeLines(`<p>it's</p>\n<? ${query} ?>\n<b><?= $name ?></b>\n<? if ($a) { ?><i>it's</i><? }\n${query}`), [2, 5]);
    assert.deepStrictEqual(unsafeLines(`<?php $a = 1; ?>\n<p>it's</p>\n<?\n${query}`), [4]);
  });

  test("the start of an XML file is no code", () => {
    const query = `mysql_query("SELECT id FROM users WHERE id = $_GET[id]");`;
    assert.deepStrictEqual(unsafeLines(`<?xml version="1.0"?>\n<? it's ?>\n<?php\n${query}`), [4]);
    assert.deepStrictEqual(unsafeLines(`<?php\necho '<? it\\'s ?>';\n${query}`), [3]);
  });

  const UNFINISHED: Record<string, string> = {
    "attribute without its bracket": "#[Test",
    "attribute with open arguments": "#[Route('/x', methods: [",
    "attribute at the end of the file": "function a() {}\n#[",
    "enum without a body": "enum Status",
    "enum with an open body": "enum Status: string { case A = ",
    "namespace without a name": "namespace ",
    "class without a body": "class A extends ",
    "open string": "$a = \"abc {$b",
    "open heredoc": "$a = <<<SQL\nSELECT {$b",
    "open match": "$a = match ($b) { 1 => ",
    "open comment": "/* abc",
    "property hook": "class A { public string $x { get => ",
    "closing tag in the middle": "$a = [1, ?> text <?php ",
    "use without a name": "use ",
  };

  for (const [name, tail] of Object.entries(UNFINISHED)) {
    test(`ends on: ${name}`, () => {
      for (const ending of ["", "\n", "\r\n"]) {
        const result = new SQLDetector().detectSQLInDocument("<?php\n" + tail + ending);
        assert.ok(Array.isArray(result.queries));
      }
    });
  }

  test("an unfinished attribute does not hide the other methods, and positions stay exact", () => {
    const code = `<?php\nclass A {\n  #[Test\n  function other() { return 1; }\n${INJECTION}}\n`;
    const { queries } = new SQLDetector().detectSQLInDocument(code);
    assert.strictEqual(queries.length, 1);
    assert.strictEqual(queries[0].isSafe, false);
    assert.strictEqual(queries[0].line, 6);
    assert.strictEqual(queries[0].column, code.split("\n")[5].indexOf("query"));
  });

  test("a broken line does not hide the rest of the file", () => {
    assert.deepStrictEqual(unsafeLines(`<?php\nclass A {\n  function b() { $x = ; }\n${INJECTION}}\n`), [5]);
  });

  test("a comment on the last line without a line break is read", () => {
    assert.deepStrictEqual(unsafeLines(`<?php\n$db->query("SELECT a FROM t WHERE id = $_GET[id]"); // done`), [2]);
  });
});
