import * as assert from "assert";
import * as vscode from "vscode";
import { AnalysisCache } from "../analysis/analysisCache";
import { literalEditsForFix, QuickFixProvider } from "../providers/codeActionProvider";
import { DiagnosticsProvider } from "../providers/diagnosticsProvider";
import { LineIndex } from "../providers/sqlLocation";
import { applyTextEdits, parsePhpStringLiteral } from "../utils/phpLiteral";

let counter = 0;

/** Minimal TextDocument over a string (works with the stub and real VS Code). */
function fakeDocument(text: string): vscode.TextDocument {
  const index = new LineIndex(text);
  const uri = vscode.Uri.file(`/sqlens-test/quickfix-${++counter}.php`);
  const offsetOf = (p: vscode.Position) => index.offsetAt(p.line, p.character);
  return {
    uri,
    version: 1,
    languageId: "php",
    isDirty: false,
    isClosed: false,
    lineCount: index.lineCount,
    getText: (range?: vscode.Range) =>
      range ? text.slice(offsetOf(range.start), offsetOf(range.end)) : text,
    offsetAt: offsetOf,
    positionAt: (offset: number) => {
      const p = index.positionAt(offset);
      return new vscode.Position(p.line, p.character);
    },
  } as unknown as vscode.TextDocument;
}

function applyWorkspaceEdit(text: string, edit: vscode.WorkspaceEdit): string {
  const index = new LineIndex(text);
  const edits = edit.entries().flatMap(([, list]) =>
    list.map((e) => ({
      start: index.offsetAt(e.range.start.line, e.range.start.character),
      end: index.offsetAt(e.range.end.line, e.range.end.character),
      text: e.newText,
    }))
  );
  return applyTextEdits(text, edits);
}

const noToken = { isCancellationRequested: false } as vscode.CancellationToken;

/** Actions every finding has, whatever the rule. */
const isIgnoreAction = ({ title }: vscode.CodeAction): boolean => /^SQLens: (?:Ignore|Disable rule) /.test(title);

/** Runs diagnostics + code actions on PHP source; returns the actions of the rule and their results. */
function quickFixesFor(php: string, rule: string): Array<{ action: vscode.CodeAction; result: string }> {
  const cache = new AnalysisCache();
  const document = fakeDocument(php);
  const diagnosticsProvider = new DiagnosticsProvider(cache);
  try {
    const diagnostics = diagnosticsProvider.computeDiagnostics(document).filter((d) => d.code === rule);
    const provider = new QuickFixProvider(cache);
    const actions: Array<{ action: vscode.CodeAction; result: string }> = [];
    for (const diagnostic of diagnostics) {
      const context = { diagnostics: [diagnostic], only: undefined, triggerKind: 1 } as unknown as vscode.CodeActionContext;
      const all = provider.provideCodeActions(document, diagnostic.range, context, noToken);
      for (const action of all.filter((a) => !isIgnoreAction(a))) {
        actions.push({ action, result: applyWorkspaceEdit(php, action.edit!) });
      }
    }
    return actions;
  } finally {
    diagnosticsProvider.dispose();
  }
}

suite("PHP literal decoding", () => {
  test("double-quoted escapes decode and map back to source offsets", () => {
    const literal = parsePhpStringLiteral('"a\\"b\\n\\x41\\$c"')!;
    assert.strictEqual(literal.kind, "double");
    assert.strictEqual(literal.value, 'a"b\nA$c');
    // value[1] is the quote, written as \" starting at source offset 2.
    assert.strictEqual(literal.offsets[1], 2);
    assert.strictEqual(literal.offsets[literal.value.length], 14);
  });

  test("single-quoted strings only unescape \\\\ and \\'", () => {
    assert.strictEqual(parsePhpStringLiteral("'it\\'s \\n \\\\'")!.value, "it's \\n \\");
  });

  test("interpolation, concatenation and variables are not plain literals", () => {
    assert.strictEqual(parsePhpStringLiteral('"SELECT * FROM t WHERE id = $id"'), null);
    assert.strictEqual(parsePhpStringLiteral('"SELECT {$row[1]}"'), null);
    assert.strictEqual(parsePhpStringLiteral('"SELECT " . $x'), null);
    assert.strictEqual(parsePhpStringLiteral("$sql"), null);
  });

  test("nowdoc and heredoc remove the closing marker indentation", () => {
    const nowdoc = parsePhpStringLiteral("<<<'SQL'\n    SELECT a\n      FROM t\n    SQL")!;
    assert.strictEqual(nowdoc.value, "SELECT a\n  FROM t");
    const heredoc = parsePhpStringLiteral("<<<SQL\n  SELECT \\x41\n  SQL")!;
    assert.strictEqual(heredoc.value, "SELECT A");
    assert.strictEqual(parsePhpStringLiteral("<<<SQL\n  SELECT $a\n  SQL"), null);
  });
});

suite("Quick fix edits on PHP source", () => {
  test("NULL fix edits only the comparison inside the literal", () => {
    const php = `<?php\n$pdo->query("SELECT id FROM users WHERE deleted_at = NULL");\n`;
    const [only, ...rest] = quickFixesFor(php, "NULL_COMPARISON");
    assert.strictEqual(rest.length, 0);
    assert.strictEqual(only.result, `<?php\n$pdo->query("SELECT id FROM users WHERE deleted_at IS NULL");\n`);
    assert.strictEqual(only.action.isPreferred, false);
  });

  test("escaped quotes in a double-quoted literal stay valid", () => {
    const php = `<?php\n$pdo->query("SELECT \\"id\\" FROM t WHERE note = \\"x\\" AND a != NULL");\n`;
    const [only] = quickFixesFor(php, "NULL_COMPARISON");
    assert.ok(only, "fix offered");
    assert.strictEqual(
      only.result,
      `<?php\n$pdo->query("SELECT \\"id\\" FROM t WHERE note = \\"x\\" AND a IS NOT NULL");\n`
    );
  });

  test("single-quoted literal with \\' keeps its escapes", () => {
    const php = `<?php\n$db->get_results('SELECT * FROM t WHERE name = \\'NULL\\' OR b = NULL');\n`;
    const [only] = quickFixesFor(php, "NULL_COMPARISON");
    assert.strictEqual(
      only.result,
      `<?php\n$db->get_results('SELECT * FROM t WHERE name = \\'NULL\\' OR b IS NULL');\n`
    );
  });

  test("multi-line literal: COUNT -> EXISTS keeps all lines, as a refactor", () => {
    const php = [
      "<?php",
      "$n = $pdo->query(\"SELECT COUNT(*) FROM orders",
      "    WHERE user_id = 5",
      "    AND status = 'open'\")->fetchColumn();",
      "if ($n > 0) { echo 1; }",
      "",
    ].join("\n");
    const [only] = quickFixesFor(php, "COUNT_FOR_EXISTS");
    assert.ok(only, "refactor offered");
    assert.strictEqual(only.action.kind?.value, vscode.CodeActionKind.RefactorRewrite.value);
    assert.strictEqual(only.action.isPreferred, false);
    assert.strictEqual(
      only.result,
      php.replace("SELECT COUNT(*) FROM orders", "SELECT EXISTS(SELECT 1 FROM orders").replace("'open'\")", "'open')\")")
    );
  });

  test("interpolated or concatenated SQL gets no edit", () => {
    assert.deepStrictEqual(
      quickFixesFor(`<?php\n$pdo->query("SELECT * FROM t WHERE a = NULL AND id = $id");\n`, "NULL_COMPARISON"),
      []
    );
    assert.deepStrictEqual(
      quickFixesFor(`<?php\n$pdo->query("SELECT * FROM t WHERE a = NULL AND id = " . $id);\n`, "NULL_COMPARISON"),
      []
    );
  });

  test("literalEditsForFix refuses a literal that does not hold the expected SQL", () => {
    assert.deepStrictEqual(literalEditsForFix('"SELECT 1 FROM t WHERE a = NULL"', "NULL_COMPARISON", "SELECT 2"), []);
    const [{ edits }] = literalEditsForFix('"SELECT 1 FROM t WHERE a = NULL"', "NULL_COMPARISON");
    assert.strictEqual(applyTextEdits('"SELECT 1 FROM t WHERE a = NULL"', edits), '"SELECT 1 FROM t WHERE a IS NULL"');
  });

  test("context.only filters refactors out of a quick-fix request", () => {
    const php = `<?php\n$pdo->query("SELECT id FROM a UNION SELECT id FROM b");\n`;
    const cache = new AnalysisCache();
    const document = fakeDocument(php);
    const diagnosticsProvider = new DiagnosticsProvider(cache);
    const diagnostic = diagnosticsProvider.computeDiagnostics(document).find((d) => d.code === "UNION_VS_UNION_ALL");
    diagnosticsProvider.dispose();
    assert.ok(diagnostic, "UNION diagnostic present");
    const provider = new QuickFixProvider(cache);
    const quickFixOnly = { diagnostics: [diagnostic], only: vscode.CodeActionKind.QuickFix, triggerKind: 1 } as unknown as vscode.CodeActionContext;
    assert.ok(provider.provideCodeActions(document, diagnostic.range, quickFixOnly, noToken).every(isIgnoreAction));
    const all = { diagnostics: [diagnostic], only: undefined, triggerKind: 1 } as unknown as vscode.CodeActionContext;
    const [action] = provider.provideCodeActions(document, diagnostic.range, all, noToken);
    assert.strictEqual(applyWorkspaceEdit(php, action.edit!), php.replace("UNION", "UNION ALL"));
  });

  test("disabled provider returns no actions", () => {
    const php = `<?php\n$pdo->query("SELECT id FROM users WHERE deleted_at = NULL");\n`;
    const cache = new AnalysisCache();
    const document = fakeDocument(php);
    const diagnosticsProvider = new DiagnosticsProvider(cache);
    const diagnostics = diagnosticsProvider.computeDiagnostics(document);
    diagnosticsProvider.dispose();
    const provider = new QuickFixProvider(cache, () => false);
    const context = { diagnostics, only: undefined, triggerKind: 1 } as unknown as vscode.CodeActionContext;
    assert.strictEqual(provider.provideCodeActions(document, diagnostics[0].range, context, noToken).length, 0);
  });

  test("every finding can be ignored for the query, in the file and in the settings", () => {
    const php = `<?php\nfunction f($db) {\n    $db->query("SELECT * FROM users WHERE a = NULL");\n}\n`;
    const cache = new AnalysisCache();
    const document = fakeDocument(php);
    const diagnosticsProvider = new DiagnosticsProvider(cache);
    const diagnostics = diagnosticsProvider.computeDiagnostics(document);
    assert.deepStrictEqual(diagnostics.map((d) => d.code).sort(), ["NULL_COMPARISON", "SELECT_STAR"]);
    const actionsFor = (only?: vscode.CodeActionKind) => new QuickFixProvider(cache).provideCodeActions(
      document, diagnostics[0].range, { diagnostics, only, triggerKind: 1 } as unknown as vscode.CodeActionContext, noToken
    );
    const actions = actionsFor();
    const ignores = actions.filter(isIgnoreAction);
    assert.ok(actions.indexOf(ignores[0]) > 0 && actions.slice(-6).every(isIgnoreAction), "fixes of the rules come first");
    assert.deepStrictEqual(
      ignores.map(({ title }) => title.replace(/ in (?:this workspace|the user settings)$/, "")),
      ["for this query", "in this file", ""].flatMap((where) => diagnostics.map(({ code }) => (
        where ? `SQLens: Ignore ${code} ${where}` : `SQLens: Disable rule ${code}`
      )))
    );
    for (const action of ignores.slice(0, 4)) {
      const result = applyWorkspaceEdit(php, action.edit!);
      const left = diagnosticsProvider.computeDiagnostics(fakeDocument(result)).map((d) => d.code);
      assert.deepStrictEqual(left, diagnostics.map((d) => d.code).filter((code) => code !== action.diagnostics![0].code), result);
    }
    for (const action of ignores.slice(4)) {
      assert.deepStrictEqual(action.command?.arguments, [action.diagnostics![0].code]);
      assert.strictEqual(action.command?.command, "sqlens.disableRule");
    }
    assert.deepStrictEqual(actionsFor(vscode.CodeActionKind.RefactorRewrite).filter(isIgnoreAction), []);
    diagnosticsProvider.dispose();
  });

  test("the ignore action says when it also silences the other queries of the line", () => {
    const php = `<?php\n$a = [$db->query("SELECT * FROM a"), $db->query("SELECT * FROM b")];\n$c = $db->query("SELECT * FROM c");\n`;
    const cache = new AnalysisCache();
    const document = fakeDocument(php);
    const diagnosticsProvider = new DiagnosticsProvider(cache);
    const diagnostics = diagnosticsProvider.computeDiagnostics(document);
    const titles = diagnostics.map((diagnostic) => {
      const context = { diagnostics: [diagnostic], only: undefined, triggerKind: 1 } as unknown as vscode.CodeActionContext;
      return new QuickFixProvider(cache).provideCodeActions(document, diagnostic.range, context, noToken).find(isIgnoreAction)!.title;
    });
    const shared = "SQLens: Ignore SELECT_STAR for the queries on this line";
    assert.deepStrictEqual(titles, [shared, shared, "SQLens: Ignore SELECT_STAR for this query"]);
    diagnosticsProvider.dispose();
  });

  test("a finding whose SQL is not a plain literal can be ignored too", () => {
    const php = `<?php\n$db->query("SELECT id FROM users WHERE id = " . $_GET['id']);\n`;
    const cache = new AnalysisCache();
    const document = fakeDocument(php);
    const diagnosticsProvider = new DiagnosticsProvider(cache);
    const [diagnostic] = diagnosticsProvider.computeDiagnostics(document);
    diagnosticsProvider.dispose();
    const context = { diagnostics: [diagnostic], only: undefined, triggerKind: 1 } as unknown as vscode.CodeActionContext;
    const [first] = new QuickFixProvider(cache).provideCodeActions(document, diagnostic.range, context, noToken);
    assert.strictEqual(
      applyWorkspaceEdit(php, first.edit!),
      `<?php\n// sqlens-ignore-next-line SQL_INJECTION\n$db->query("SELECT id FROM users WHERE id = " . $_GET['id']);\n`
    );
  });
});
