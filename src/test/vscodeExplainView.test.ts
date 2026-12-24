import * as assert from "assert";
import * as vscode from "vscode";
import { ExplainWebviewProvider } from "../ui/explainWebview";

/** A webview view that records what the provider posts to it. */
function fakeView() {
  let receive: (message: unknown) => void = () => undefined;
  let close: () => void = () => undefined;
  const posted: Array<{ type: string }> = [];
  const view = {
    show: () => undefined,
    onDidDispose: (listener: () => void) => {
      close = listener;
      return { dispose: () => undefined };
    },
    webview: {
      cspSource: "test:",
      options: {},
      html: "",
      postMessage: (message: { type: string }) => {
        posted.push(message);
        return Promise.resolve(true);
      },
      onDidReceiveMessage: (listener: (message: unknown) => void) => {
        receive = listener;
        return { dispose: () => undefined };
      },
    },
  };
  return {
    view: view as unknown as vscode.WebviewView,
    posted,
    ready: () => receive({ type: "ready" }),
    close: () => close(),
  };
}

suite("Explain view", () => {
  const context = { extensionUri: vscode.Uri.file("/ext"), subscriptions: [] } as unknown as vscode.ExtensionContext;
  const result = { query: "SELECT 1", plan: [], warnings: [], suggestions: [] };
  const resolve = (provider: ExplainWebviewProvider, view: vscode.WebviewView) =>
    provider.resolveWebviewView(view, {} as vscode.WebviewViewResolveContext, {} as vscode.CancellationToken);

  test("a new view stays empty until there is a result", () => {
    const provider = new ExplainWebviewProvider(context);
    const { view, posted, ready } = fakeView();
    resolve(provider, view);
    ready();
    assert.deepStrictEqual(posted, []);
    provider.showExplainResult(result);
    assert.deepStrictEqual(posted, [{ type: "explainResult", result }]);
  });

  test("a view that (re)opens later shows the last result or error", () => {
    const provider = new ExplainWebviewProvider(context);
    provider.showError("Explain failed: no such table");
    const first = fakeView();
    resolve(provider, first.view);
    first.ready();
    assert.deepStrictEqual(first.posted, [{ type: "error", message: "Explain failed: no such table" }]);

    provider.showExplainResult(result);
    first.close();
    const second = fakeView();
    resolve(provider, second.view);
    second.ready();
    assert.deepStrictEqual(second.posted, [{ type: "explainResult", result }]);
  });

  test("the SQL is shown without the indentation of the PHP code", () => {
    const provider = new ExplainWebviewProvider(context);
    const { view, posted } = fakeView();
    resolve(provider, view);
    provider.showExplainResult({ ...result, query: "SELECT a\n        FROM t\n        WHERE b = 1" });
    assert.deepStrictEqual(posted, [{ type: "explainResult", result: { ...result, query: "SELECT a\nFROM t\nWHERE b = 1" } }]);
  });
});
