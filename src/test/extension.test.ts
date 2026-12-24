// Integration tests: run inside a real VS Code extension host (npm test /
// vscode-test). Excluded from the plain mocha unit run.
import * as assert from "assert";
import { AddressInfo, createServer, Server } from "net";
import * as vscode from "vscode";

const EXTENSION_ID = "aliyilmazco.sqlens";

async function waitFor<T>(probe: () => T | undefined | Promise<T | undefined>, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error("timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function sqlensDiagnostics(uri: vscode.Uri): vscode.Diagnostic[] {
  return vscode.languages.getDiagnostics(uri).filter((d) => d.source === "SQLens");
}

async function setSetting(key: string, value: unknown): Promise<void> {
  await vscode.workspace.getConfiguration("sqlens").update(key, value, vscode.ConfigurationTarget.Global);
}

suite("Extension Test Suite", () => {
  let document: vscode.TextDocument;
  const php = `<?php\n$pdo->query("SELECT id FROM users WHERE deleted_at = NULL");\n`;

  suiteSetup(async function () {
    this.timeout(30000);
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, "extension is installed in the test host");
    await extension.activate();
    document = await vscode.workspace.openTextDocument({ language: "php", content: php });
    await vscode.window.showTextDocument(document);
  });

  suiteTeardown(async () => {
    await setSetting("enable", undefined);
    await setSetting("disabledRules", undefined);
    await setSetting("codeLens.actions", undefined);
  });

  test("commands are registered and the debug commands are gone", async () => {
    const commands = (await vscode.commands.getCommands(true)).filter((c) => c.startsWith("sqlens."));
    for (const command of [
      "sqlens.previewQuery",
      "sqlens.explainQuery",
      "sqlens.copyQuery",
      "sqlens.refreshQueries",
      "sqlens.showSafetyInfo",
      "sqlens.disableRule",
      "sqlens.enableAllRules",
    ]) {
      assert.ok(commands.includes(command), `${command} registered`);
    }
    assert.ok(!commands.includes("sqlens.testExtension"));
    assert.ok(!commands.includes("sqlens.resetExtension"));
  });

  test("views use the sqlens.enabled context key and new settings have defaults", () => {
    const pkg = vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON;
    const views = pkg.contributes.views.explorer as Array<{ id: string; when: string; type?: string }>;
    assert.deepStrictEqual(
      views.map((v) => [v.id, v.when, v.type]),
      [
        ["sqlensQueriesView", "sqlens.enabled", undefined],
        // Without this type VS Code expects a tree and reports "no data provider registered".
        ["sqlensExplainView", "sqlens.enabled", "webview"],
      ]
    );
    const config = vscode.workspace.getConfiguration("sqlens");
    assert.strictEqual(config.get("codeLens.enabled"), true);
    assert.deepStrictEqual(config.get("codeLens.actions"), ["preview", "explain", "copy", "safety"]);
    assert.deepStrictEqual(config.get("workspaceScan.exclude"), ["**/vendor/**", "**/node_modules/**", "**/storage/**", "**/cache/**"]);
    assert.strictEqual(config.get("workspaceScan.maxFiles"), 2000);
  });

  test("diagnostic range is the SQL literal and the quick fix edits it", async function () {
    this.timeout(15000);
    const diagnostic = await waitFor(() =>
      sqlensDiagnostics(document.uri).find((d) => d.code === "NULL_COMPARISON")
    );
    assert.strictEqual(document.getText(diagnostic.range), `"SELECT id FROM users WHERE deleted_at = NULL"`);

    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      "vscode.executeCodeActionProvider",
      document.uri,
      diagnostic.range,
      vscode.CodeActionKind.QuickFix.value
    );
    const fix = actions.find((a) => a.title.includes("IS NULL"));
    assert.ok(fix?.edit, "NULL quick fix offered");
    assert.ok(await vscode.workspace.applyEdit(fix.edit));
    assert.strictEqual(
      document.getText(),
      `<?php\n$pdo->query("SELECT id FROM users WHERE deleted_at IS NULL");\n`
    );
  });

  test("old revisions in diff views are not analyzed", async function () {
    this.timeout(20000);
    const provider = vscode.workspace.registerTextDocumentContentProvider("sqlens-old-revision", {
      provideTextDocumentContent: () => php,
    });
    try {
      const revision = await vscode.workspace.openTextDocument(vscode.Uri.parse("sqlens-old-revision:/app/db.php"));
      await vscode.languages.setTextDocumentLanguage(revision, "php");
      const current = await vscode.workspace.openTextDocument({ language: "php", content: php });
      // Analyzed in opening order: once the second one has results, the first would have them too.
      await waitFor(() => (sqlensDiagnostics(current.uri).length > 0 ? true : undefined));
      assert.deepStrictEqual(sqlensDiagnostics(revision.uri), []);
    } finally {
      provider.dispose();
    }
  });

  test("sqlens.enable applies without a reload", async function () {
    this.timeout(20000);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), php);
    await vscode.workspace.applyEdit(edit);
    await waitFor(() => (sqlensDiagnostics(document.uri).length > 0 ? true : undefined));

    await setSetting("enable", false);
    await waitFor(() => (sqlensDiagnostics(document.uri).length === 0 ? true : undefined));
    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", document.uri);
    assert.strictEqual(lenses.filter((l) => l.command?.command.startsWith("sqlens.")).length, 0);

    await setSetting("enable", true);
    await waitFor(() => (sqlensDiagnostics(document.uri).length > 0 ? true : undefined));
  });

  test("disabledRules and codeLens.actions changes apply immediately", async function () {
    this.timeout(20000);
    await setSetting("disabledRules", ["NULL_COMPARISON"]);
    await waitFor(() =>
      sqlensDiagnostics(document.uri).some((d) => d.code === "NULL_COMPARISON") ? undefined : true
    );
    await setSetting("disabledRules", undefined);
    await waitFor(() => sqlensDiagnostics(document.uri).find((d) => d.code === "NULL_COMPARISON"));

    await setSetting("codeLens.actions", ["copy"]);
    const lenses = await waitFor(async () => {
      const result = await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", document.uri);
      const ours = result.filter((l) => l.command?.command.startsWith("sqlens."));
      return ours.length === 1 ? ours : undefined;
    });
    assert.strictEqual(lenses[0].command!.command, "sqlens.copyQuery");
  });

  test("a rule can be turned off and on again", async function () {
    this.timeout(15000);
    const { showInformationMessage } = vscode.window;
    let answer: string | undefined;
    vscode.window.showInformationMessage = (async () => answer) as unknown as typeof showInformationMessage;
    const rules = () => vscode.workspace.getConfiguration("sqlens").get("disabledRules");
    try {
      await setSetting("disabledRules", ["select_star"]);
      await vscode.commands.executeCommand("sqlens.disableRule", "NULL_COMPARISON");
      assert.deepStrictEqual(rules(), ["select_star", "NULL_COMPARISON"]);
      await vscode.commands.executeCommand("sqlens.disableRule", "NO_SUCH_RULE");
      assert.deepStrictEqual(rules(), ["select_star", "NULL_COMPARISON"]);

      answer = "Undo";
      await vscode.commands.executeCommand("sqlens.disableRule", "OR_EXPLOSION");
      assert.deepStrictEqual(rules(), ["select_star", "NULL_COMPARISON"]);
      await vscode.commands.executeCommand("sqlens.enableAllRules");
      assert.deepStrictEqual(rules(), ["select_star", "NULL_COMPARISON"]);

      answer = undefined;
      await vscode.commands.executeCommand("sqlens.enableAllRules");
      assert.deepStrictEqual(rules(), []);
    } finally {
      vscode.window.showInformationMessage = showInformationMessage;
      await setSetting("disabledRules", undefined);
    }
  });

  suite("live preview", () => {
    const showInputBox = vscode.window.showInputBox;
    const servers: Server[] = [];
    let connections: number[];

    /** A server that only notes who connects; returns its port. */
    async function listen(): Promise<number> {
      const server = createServer((socket) => {
        connections.push((server.address() as AddressInfo).port);
        socket.destroy();
      });
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return (server.address() as AddressInfo).port;
    }

    /** Answers the question for a value, after doing something else. */
    function whileAsked(action: () => Promise<void>): void {
      vscode.window.showInputBox = (async () => {
        await action();
        return "1";
      }) as typeof vscode.window.showInputBox;
    }

    setup(async () => {
      connections = [];
      await setSetting("preview.enabled", true);
      await setSetting("schema.port", await listen());
    });

    teardown(async () => {
      vscode.window.showInputBox = showInputBox;
      servers.splice(0).forEach((server) => server.close());
      await setSetting("preview.enabled", undefined);
      await setSetting("schema.port", undefined);
    });

    const preview = () => vscode.commands.executeCommand("sqlens.previewQuery", "SELECT name FROM users WHERE id = $id");

    test("the server that was configured when the command started is used", async function () {
      this.timeout(15000);
      const shown = vscode.workspace.getConfiguration("sqlens").get<number>("schema.port");
      const other = await listen();
      whileAsked(() => setSetting("schema.port", other));
      await preview();
      assert.deepStrictEqual(connections, [shown]);
    });

    test("a value other than true does not turn live access on", async function () {
      this.timeout(15000);
      for (const value of ["true", 1]) {
        await setSetting("preview.enabled", value);
        await vscode.commands.executeCommand("sqlens.previewQuery", "SELECT 1");
      }
      assert.deepStrictEqual(connections, []);
    });

    test("nothing is sent when the preview was turned off meanwhile", async function () {
      this.timeout(15000);
      whileAsked(() => setSetting("preview.enabled", false));
      await preview();
      assert.deepStrictEqual(connections, []);
    });
  });

  test("closing the document clears its diagnostics", async function () {
    this.timeout(20000);
    await waitFor(() => (sqlensDiagnostics(document.uri).length > 0 ? true : undefined));
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    await waitFor(() => (sqlensDiagnostics(document.uri).length === 0 ? true : undefined), 15000);
  });
});
