import * as assert from "assert";
import * as vscode from "vscode";
import { AnalysisCache } from "../analysis/analysisCache";
import { createDefaultSafetySignals, SQLCall } from "../analysis/phpAst";
import { SQLDetector } from "../analysis/sqlDetect";
import { CodeLensProvider } from "../providers/codeLensProvider";
import { DiagnosticsProvider } from "../providers/diagnosticsProvider";
import { HoverProvider } from "../providers/hoverProvider";
import { findQueryFindings } from "../providers/queryRanges";
import {
  findSqlArgumentRange,
  LineIndex,
  LineRange,
  locateQueries,
  pickQueryAtPosition,
} from "../providers/sqlLocation";

function call(partial: Partial<SQLCall>): SQLCall {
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
    ...partial,
  };
}

/** Source text covered by a 0-based range. */
function textAt(text: string, range: LineRange): string {
  const index = new LineIndex(text);
  return text.slice(
    index.offsetAt(range.startLine, range.startCharacter),
    index.offsetAt(range.endLine, range.endCharacter)
  );
}

let counter = 0;
function fakeDocument(text: string): vscode.TextDocument {
  const index = new LineIndex(text);
  const offsetOf = (p: vscode.Position) => index.offsetAt(p.line, p.character);
  return {
    uri: vscode.Uri.file(`/sqlens-test/location-${++counter}.php`),
    version: 1,
    languageId: "php",
    getText: (range?: vscode.Range) => (range ? text.slice(offsetOf(range.start), offsetOf(range.end)) : text),
    offsetAt: offsetOf,
    positionAt: (o: number) => {
      const p = index.positionAt(o);
      return new vscode.Position(p.line, p.character);
    },
  } as unknown as vscode.TextDocument;
}

suite("SQL argument ranges", () => {
  test("sqlRange from the analyzer is used as-is (1-based lines, 0-based columns)", () => {
    const text = `<?php\n$pdo->query("SELECT id FROM users");\n`;
    const located = findSqlArgumentRange(
      text,
      call({ sql: "SELECT id FROM users", line: 2, column: 0, sqlRange: { startLine: 2, startColumn: 12, endLine: 2, endColumn: 34 } })
    );
    assert.ok(located.exact);
    assert.strictEqual(textAt(text, located.range), `"SELECT id FROM users"`);
  });

  test("invalid sqlRange falls back to searching the call", () => {
    const text = `<?php\n$pdo->query("SELECT id FROM users");\n`;
    const located = findSqlArgumentRange(
      text,
      call({ sql: "SELECT id FROM users", line: 2, sqlRange: { startLine: 9, startColumn: 0, endLine: 9, endColumn: 5 } })
    );
    assert.strictEqual(textAt(text, located.range), `"SELECT id FROM users"`);
  });

  test("fallback: only the SQL literal, not the call prefix (the old bug)", () => {
    const text = `<?php\n$pdo->query("SELECT id FROM users WHERE deleted_at = NULL");\n`;
    const located = findSqlArgumentRange(text, call({ sql: "SELECT id FROM users WHERE deleted_at = NULL", line: 2 }));
    assert.ok(located.exact);
    assert.strictEqual(textAt(text, located.range), `"SELECT id FROM users WHERE deleted_at = NULL"`);
  });

  test("fallback: multi-line literal, concatenation, sprintf and chained calls", () => {
    const multi = `<?php\n$this->db->query("SELECT id\n  FROM users\n  WHERE a = 1");\n`;
    assert.strictEqual(
      textAt(multi, findSqlArgumentRange(multi, call({ sql: "SELECT id\n  FROM users\n  WHERE a = 1", line: 2 })).range),
      `"SELECT id\n  FROM users\n  WHERE a = 1"`
    );

    const concat = `<?php\n$pdo->query("SELECT * FROM " . $table . " WHERE id = 1", $opts);\n`;
    assert.strictEqual(
      textAt(concat, findSqlArgumentRange(concat, call({ sql: "SELECT * FROM $table WHERE id = 1", line: 2 })).range),
      `"SELECT * FROM " . $table . " WHERE id = 1"`
    );

    const wrapped = `<?php\n$db->query(sprintf("SELECT * FROM t WHERE id = %d", $id));\n`;
    assert.strictEqual(
      textAt(wrapped, findSqlArgumentRange(wrapped, call({ sql: "SELECT * FROM t WHERE id = %d", line: 2 })).range),
      `sprintf("SELECT * FROM t WHERE id = %d", $id)`
    );

    const chained = `<?php\n$this->getDb('main')->query('SELECT 1 FROM dual');\n`;
    assert.strictEqual(
      textAt(chained, findSqlArgumentRange(chained, call({ sql: "SELECT 1 FROM dual", line: 2 })).range),
      `'SELECT 1 FROM dual'`
    );
  });

  test("fallback: mysqli procedural SQL is the second argument; variables are found by method name", () => {
    const text = `<?php\nmysqli_query($conn, $sql);\n`;
    const located = findSqlArgumentRange(text, call({ sql: "SELECT 1", method: "mysqli_query", line: 2 }));
    assert.strictEqual(textAt(text, located.range), "$sql");
  });

  test("fallback: heredoc argument", () => {
    const text = `<?php\n$pdo->query(<<<SQL\n    SELECT id FROM users\n    SQL);\n`;
    const located = findSqlArgumentRange(text, call({ sql: "SELECT id FROM users", line: 2 }));
    assert.strictEqual(textAt(text, located.range), `<<<SQL\n    SELECT id FROM users\n    SQL`);
  });

  test("ranges from the real analyzer cover the SQL argument", () => {
    const text = [
      "<?php",
      "$a = $pdo->query(\"SELECT id FROM users WHERE x = NULL\"); $b = $pdo->query('SELECT 2 FROM orders');",
      "",
    ].join("\n");
    const queries = new SQLDetector().detectSQLInDocument(text).queries;
    const ranges = locateQueries(text, queries).map((l) => textAt(text, l.range));
    assert.deepStrictEqual(ranges, [`"SELECT id FROM users WHERE x = NULL"`, `'SELECT 2 FROM orders'`]);
  });

  test("diagnostics never fade the query (the range is the whole statement)", () => {
    const document = fakeDocument(`<?php\n$pdo->query("SELECT * FROM users");\n`);
    const provider = new DiagnosticsProvider(new AnalysisCache());
    const diagnostics = provider.computeDiagnostics(document);
    assert.ok(diagnostics.some((d) => d.code === "SELECT_STAR"));
    assert.deepStrictEqual(diagnostics.flatMap((d) => d.tags ?? []), []);
    provider.dispose();
  });

  test("diagnostics highlight exactly the SQL literal", () => {
    const text = `<?php\n$pdo->query("SELECT id FROM users WHERE deleted_at = NULL");\n`;
    const provider = new DiagnosticsProvider(new AnalysisCache());
    try {
      const diagnostics = provider.computeDiagnostics(fakeDocument(text));
      const nullDiagnostic = diagnostics.find((d) => d.code === "NULL_COMPARISON");
      assert.ok(nullDiagnostic, "NULL_COMPARISON reported");
      const r = nullDiagnostic.range;
      assert.strictEqual(
        textAt(text, { startLine: r.start.line, startCharacter: r.start.character, endLine: r.end.line, endCharacter: r.end.character }),
        `"SELECT id FROM users WHERE deleted_at = NULL"`
      );
    } finally {
      provider.dispose();
    }
  });
});

suite("Query under the cursor", () => {
  const text = `<?php\n$a = $pdo->query("SELECT 1 FROM users"); $b = $pdo->query("SELECT 2 FROM orders");\n`;
  const queries = [
    call({ sql: "SELECT 1 FROM users", line: 2, column: 5 }),
    call({ sql: "SELECT 2 FROM orders", line: 2, column: 46 }),
  ];
  const located = locateQueries(text, queries);

  test("position inside the second SQL literal picks the second query", () => {
    assert.strictEqual(pickQueryAtPosition(located, 1, 70)?.query.sql, "SELECT 2 FROM orders");
    assert.strictEqual(pickQueryAtPosition(located, 1, 25)?.query.sql, "SELECT 1 FROM users");
  });

  test("outside any literal: nearest call starting before the cursor", () => {
    assert.strictEqual(pickQueryAtPosition(located, 1, 50)?.query.sql, "SELECT 2 FROM orders");
    assert.strictEqual(pickQueryAtPosition(located, 1, 0)?.query.sql, "SELECT 1 FROM users");
    assert.strictEqual(pickQueryAtPosition(located, 0, 0), undefined);
  });

  test("hover shows the query under the cursor when two share a line", async () => {
    const php = `<?php\n$a = $pdo->query("SELECT id FROM users"); $b = $pdo->query("SELECT id FROM orders");\n`;
    const hover = new HoverProvider(new AnalysisCache(), { isEnabled: () => true });
    const document = fakeDocument(php);
    const token = { isCancellationRequested: false } as vscode.CancellationToken;
    const value = async (character: number) => {
      const result = await hover.provideHover(document, new vscode.Position(1, character), token);
      return (result?.contents[0] as vscode.MarkdownString | undefined)?.value ?? "";
    };
    assert.match(await value(70), /orders/);
    assert.doesNotMatch(await value(70), /users/);
    assert.match(await value(25), /users/);
  });

  test("hover links survive parentheses and quotes in the SQL and carry the query position", async () => {
    const sql = "SELECT id FROM posts WHERE body LIKE '%:)%' OR body = ':('";
    const document = fakeDocument(`<?php\n$pdo->query("${sql}");\n`);
    const hover = new HoverProvider(new AnalysisCache(), { isEnabled: () => true });
    const token = { isCancellationRequested: false } as vscode.CancellationToken;
    const result = await hover.provideHover(document, new vscode.Position(1, 30), token);
    const markdown = (result?.contents[0] as vscode.MarkdownString).value;

    const targets = [...markdown.matchAll(/\]\(command:(sqlens\.\w+)\?([^)]*)\)/g)];
    assert.deepStrictEqual(targets.map((m) => m[1]), ["sqlens.previewQuery", "sqlens.explainQuery"]);
    for (const [, , query] of targets) {
      assert.deepStrictEqual(JSON.parse(decodeURIComponent(query)), [sql, document.uri.toString(), { line: 2, column: 6 }]);
    }
  });

  test("findings of the query a command was started for", () => {
    const php = `<?php\n$pdo->query("SELECT name FROM users WHERE id = " . $_GET['id']);\n`;
    const document = fakeDocument(php);
    const cache = new AnalysisCache();
    const [query] = cache.detector.detectSQLInDocument(php).queries;
    const types = (position: unknown, documents = [document]) =>
      findQueryFindings(cache, query.sql, document.uri.toString(), position, documents)?.shown.map((p) => `${p.type}:${p.severity}`);

    assert.ok(types({ line: 2, column: 6 })?.includes("SQL_INJECTION:error"));
    assert.ok(types(undefined)?.includes("SQL_INJECTION:error"), "moved query: found by its text");
    assert.strictEqual(types({ line: 2, column: 6 }, []), undefined, "document closed");
    assert.strictEqual(findQueryFindings(cache, "SELECT 1", document.uri, undefined, [document]), undefined);
    assert.strictEqual(findQueryFindings(cache, query.sql, undefined, undefined, [document]), undefined);
  });

  test("the hover names the rules and what a comment ignores", async () => {
    const php = `<?php\n// sqlens-ignore-next-line SELECT_STAR\n$pdo->query("SELECT * FROM users WHERE a = NULL");\n`;
    const hover = new HoverProvider(new AnalysisCache(), { isEnabled: () => true });
    const token = { isCancellationRequested: false } as vscode.CancellationToken;
    const result = await hover.provideHover(fakeDocument(php), new vscode.Position(2, 20), token);
    const markdown = (result?.contents[0] as vscode.MarkdownString).value;
    assert.match(markdown, /`NULL_COMPARISON`/);
    assert.match(markdown, /Ignored by a comment:\*\* SELECT\\_STAR/);
    assert.doesNotMatch(markdown, /`SELECT_STAR`/);
  });

  test("the hover describes the statement and what is known about its PHP values", async () => {
    const hover = new HoverProvider(new AnalysisCache(), { isEnabled: () => true });
    const token = { isCancellationRequested: false } as vscode.CancellationToken;
    const text = async (query: string) => {
      const php = `<?php\nfunction f($pdo, $db, $order) {\n  ${query}\n}\n`;
      const position = new vscode.Position(2, query.indexOf("(") + 3);
      const result = await hover.provideHover(fakeDocument(php), position, token);
      return (result?.contents[0] as vscode.MarkdownString).value.replace(/\\/g, "");
    };

    const input = await text(`$pdo->query("WITH a AS (SELECT id FROM b) SELECT id FROM a WHERE id = " . $_GET['id']);`);
    assert.match(input, /\*\*Type:\*\* SELECT\n/);
    assert.match(input, /\*\*Tables:\*\* b\n/);
    assert.match(input, /\*\*Injection risk:\*\* ⚠️ \$_GET\['id'\] reaches the SQL text/);
    assert.match(input, /\[Preview Query\].* \| \[Explain Plan\]/);

    const constant = await text(`$pdo->exec("DROP TABLE users");`);
    assert.match(constant, /\*\*Injection risk:\*\* none, there are no PHP values/);
    assert.doesNotMatch(constant, /Preview Query|Explain Plan/);

    assert.match(await text(`$pdo->query("SELECT id FROM b WHERE id = " . (int) $_GET['id']);`), /none found, the PHP values/);
    assert.match(await text(`$pdo->query("SELECT id FROM b ORDER BY $order");`), /unknown, the SQL text has PHP values of unknown origin/);

    const ez = await text(`$db->get_var("SELECT COUNT(*) FROM b WHERE a = NULL");`);
    assert.ok(ez.indexOf("NULL_COMPARISON") < ez.indexOf("### ezSQL"), "findings come before the help");
    assert.match(ez, /`get_var\(\)` returns the first column/);
  });

  test("text from the PHP code stays text in the hover, with spaces where it can wrap", async () => {
    const php = "<?php\n$pdo->query(\"SELECT * FROM `[x](command:workbench.action.quit)` WHERE a LIKE '%<b>' AND n = {$_GET['[y](http://z)']}\");\n";
    const hover = new HoverProvider(new AnalysisCache(), { isEnabled: () => true });
    const token = { isCancellationRequested: false } as vscode.CancellationToken;
    const result = await hover.provideHover(fakeDocument(php), new vscode.Position(1, 20), token);
    const markdown = (result?.contents[0] as vscode.MarkdownString).value;
    const links = [...markdown.matchAll(/(?<!\\)\]\((?!command:sqlens\.)/g)];
    assert.deepStrictEqual(links, [], markdown);
    assert.match(markdown, /Tables:\*\* \\\[x\\\]\\\(command\\:workbench/);
    assert.match(markdown, /\\\[y\\\]\\\(http\\:/);
    assert.doesNotMatch(markdown, /&nbsp;|<b>/);
  });

  test("the safety lens says what is ignored", async () => {
    const settings = {
      isEnabled: () => true,
      codeLens: () => ({ enabled: true, actions: ["safety" as const] }),
      preview: () => ({ enabled: false, trusted: true, rowLimit: 5 }),
    };
    const token = { isCancellationRequested: false } as vscode.CancellationToken;
    const lensFor = async (php: string, disabledRules: string[] = []) => {
      const cache = new AnalysisCache();
      cache.updateDisabledRules(disabledRules);
      const [lens] = await new CodeLensProvider(cache, settings).provideCodeLenses(fakeDocument(php), token);
      return [lens.command?.title, lens.command?.tooltip];
    };
    const query = `$pdo->query("SELECT id FROM users WHERE id = " . $_GET['id']);\n`;
    assert.strictEqual((await lensFor(`<?php\n${query}`))[0], "$(error) Error (1)");
    assert.deepStrictEqual(
      await lensFor(`<?php\n// sqlens-ignore-next-line SQL_INJECTION\n${query}`),
      ["$(circle-slash) Ignored", "A comment silences: SQL_INJECTION"]
    );
    assert.deepStrictEqual(
      await lensFor(`<?php\n${query}`, ["SQL_INJECTION", "SUGGEST_PREPARED_STMT"]),
      ["$(circle-slash) Ignored", "User input reaches this query, but the rule that reports it is turned off"]
    );
    assert.strictEqual((await lensFor(`<?php\n$pdo->query("SELECT id FROM users");\n`))[0], "$(check) Safe");
  });

  test("hover is off when SQLens is disabled", async () => {
    const php = `<?php\n$pdo->query("SELECT id FROM users");\n`;
    const hover = new HoverProvider(new AnalysisCache(), { isEnabled: () => false });
    const token = { isCancellationRequested: false } as vscode.CancellationToken;
    assert.strictEqual(await hover.provideHover(fakeDocument(php), new vscode.Position(1, 20), token), undefined);
  });
});
