import * as assert from "assert";
import * as vscode from "vscode";
import { AnalysisCache } from "../analysis/analysisCache";
import { CodeLensProvider } from "../providers/codeLensProvider";
import { LineIndex } from "../providers/sqlLocation";
import { ConfigManager } from "../utils/config";
import { assertConnectable } from "../db/queryRunner";
import { ConnectionSettings } from "../db/types";
import { EnablementController, EnablementTargets } from "../utils/enablement";
import {
  classifyConfigChange,
  CodeLensSettings,
  normalizeCodeLensSettings,
  normalizeDisabledRules,
  PreviewState,
  previewTooltip,
  selectCodeLensActions,
  SqlensSettingsSource,
} from "../utils/settings";

let counter = 0;
function fakeDocument(text: string): vscode.TextDocument {
  const index = new LineIndex(text);
  return {
    uri: vscode.Uri.file(`/sqlens-test/settings-${++counter}.php`),
    version: 1,
    languageId: "php",
    getText: () => text,
    offsetAt: (p: vscode.Position) => index.offsetAt(p.line, p.character),
  } as unknown as vscode.TextDocument;
}

class FakeSettings implements SqlensSettingsSource {
  enabled = true;
  lens: CodeLensSettings = normalizeCodeLensSettings(undefined, undefined);
  previewState: PreviewState = { enabled: true, trusted: true, rowLimit: 25 };
  isEnabled(): boolean {
    return this.enabled;
  }
  codeLens(): CodeLensSettings {
    return this.lens;
  }
  preview(): PreviewState {
    return this.previewState;
  }
}

const token = { isCancellationRequested: false } as vscode.CancellationToken;
const PHP = [
  "<?php",
  "$pdo->query(\"SELECT id FROM users WHERE a = 1\");",
  "$pdo->query(\"DELETE FROM sessions WHERE id = 2\");",
  "",
].join("\n");

suite("Settings helpers", () => {
  test("CodeLens settings: defaults, filtering and fixed order", () => {
    assert.deepStrictEqual(normalizeCodeLensSettings(undefined, undefined), {
      enabled: true,
      actions: ["preview", "explain", "copy", "safety"],
    });
    assert.deepStrictEqual(normalizeCodeLensSettings(false, ["safety", "bogus", "explain"]), {
      enabled: false,
      actions: ["explain", "safety"],
    });
  });

  test("selectCodeLensActions: Preview for SELECT, Explain for statements with a plan, nothing when disabled", () => {
    const all = normalizeCodeLensSettings(true, undefined);
    assert.deepStrictEqual(selectCodeLensActions(all, "SELECT"), ["preview", "explain", "copy", "safety"]);
    assert.deepStrictEqual(selectCodeLensActions(all, "DELETE"), ["explain", "copy", "safety"]);
    assert.deepStrictEqual(selectCodeLensActions(all, "DROP"), ["copy", "safety"]);
    assert.deepStrictEqual(selectCodeLensActions(all, ""), ["copy", "safety"], "a raw fragment");
    assert.deepStrictEqual(selectCodeLensActions({ enabled: false, actions: all.actions }, "SELECT"), []);
  });

  test("preview tooltip follows sqlens.preview.rowLimit and trust", () => {
    assert.strictEqual(previewTooltip({ enabled: true, trusted: true, rowLimit: 25 }), "Preview query results (limited to 25 rows)");
    assert.strictEqual(previewTooltip({ enabled: true, trusted: true, rowLimit: 1 }), "Preview query results (limited to 1 row)");
    assert.match(previewTooltip({ enabled: false, trusted: true, rowLimit: 5 }), /static analysis/);
    assert.match(previewTooltip({ enabled: true, trusted: false, rowLimit: 5 }), /Restricted Mode/);
  });

  test("disabled rules are normalized", () => {
    assert.deepStrictEqual(normalizeDisabledRules([" SELECT_STAR ", 3, ""]), ["SELECT_STAR"]);
    assert.deepStrictEqual(normalizeDisabledRules("SELECT_STAR"), []);
  });

  test("configuration changes map to the right refreshes", () => {
    const changed = (...sections: string[]) => classifyConfigChange((s) => sections.some((c) => c === s || c.startsWith(s + ".")));
    assert.deepStrictEqual(changed("sqlens.disabledRules"), { enablement: false, rules: true, codeLens: true, workspaceScan: false });
    assert.deepStrictEqual(changed("sqlens.codeLens.actions"), { enablement: false, rules: false, codeLens: true, workspaceScan: false });
    assert.deepStrictEqual(changed("sqlens.preview.rowLimit"), { enablement: false, rules: false, codeLens: true, workspaceScan: false });
    assert.deepStrictEqual(changed("sqlens.workspaceScan.maxFiles"), { enablement: false, rules: false, codeLens: false, workspaceScan: true });
    assert.deepStrictEqual(changed("sqlens.enable"), { enablement: true, rules: false, codeLens: false, workspaceScan: false });
  });
});

suite("What a workspace decides about a live run", () => {
  type Values = Record<string, unknown>;

  function withSettings<T>(user: Values, workspace: Values, read: (config: ConfigManager) => T): T {
    const original = vscode.workspace.getConfiguration;
    const fake = {
      get: (key: string, fallback?: unknown) => workspace[key] ?? user[key] ?? fallback,
      inspect: (key: string) => ({ key, globalValue: user[key], workspaceValue: workspace[key] }),
    };
    vscode.workspace.getConfiguration = (() => fake) as unknown as typeof original;
    try {
      return read(new ConfigManager());
    } finally {
      vscode.workspace.getConfiguration = original;
    }
  }

  function influence(user: Values, workspace: Values) {
    const { turnsOnPreview, turnsOnNonSelect, choosesServerForUserPassword } =
      withSettings(user, workspace, (config) => config.getWorkspaceInfluence());
    return [turnsOnPreview, turnsOnNonSelect, choosesServerForUserPassword];
  }

  test("only true turns something on, because VS Code does not check the types of settings", () => {
    for (const value of ["true", 1, {}, [], "false", false, null]) {
      const workspace = { "preview.enabled": value, "preview.allowNonSelect": value };
      const [isOn, settings] = withSettings({}, workspace, (config) => [config.isPreviewEnabled(), config.getConnectionSettings()]);
      assert.strictEqual(isOn, false, JSON.stringify(value));
      assert.strictEqual((settings as ConnectionSettings).allowNonSelect, false, JSON.stringify(value));
    }
    assert.strictEqual(withSettings({}, { "preview.enabled": true }, (config) => config.isPreviewEnabled()), true);
  });

  test("a server that is not text is refused, not guessed", () => {
    const read = (workspace: Values) => withSettings({}, workspace, (config) => config.getConnectionSettings());
    assert.doesNotThrow(() => assertConnectable(read({})));
    assert.doesNotThrow(() => assertConnectable(read({ "schema.port": "3307", "schema.database": "" })));
    for (const [key, value] of [["host", 5], ["host", " "], ["host", ["db"]], ["port", "x"], ["port", 0], ["port", 70000], ["port", 1.5]]) {
      assert.throws(() => assertConnectable(read({ [`schema.${key}`]: value })), new RegExp(`sqlens\\.schema\\.${key}`), `${key}: ${value}`);
    }
    const noUser = { "schema.user": {} };
    assert.doesNotThrow(() => assertConnectable(read(noUser)), "MySQL knows anonymous users");
    assert.throws(() => assertConnectable(read({ ...noUser, "schema.driver": "postgresql" })), /sqlens\.schema\.user/);
  });

  test("live access that only the workspace turned on", () => {
    assert.deepStrictEqual(influence({}, { "preview.enabled": true, "preview.allowNonSelect": true }), [true, true, false]);
    assert.deepStrictEqual(influence({ "preview.enabled": false }, { "preview.enabled": true }), [true, false, false]);
    assert.deepStrictEqual(influence({ "preview.enabled": true }, { "preview.enabled": true }), [false, false, false]);
    assert.deepStrictEqual(influence({ "preview.enabled": true }, { "preview.enabled": false }), [false, false, false]);
    assert.deepStrictEqual(influence({ "preview.enabled": true, "schema.host": "db" }, {}), [false, false, false]);
  });

  test("the user's plain password and a server from the workspace", () => {
    const user = { "schema.password": "secret" };
    for (const key of ["driver", "host", "port", "user", "ssl", "sslCaFile"]) {
      assert.deepStrictEqual(influence(user, { [`schema.${key}`]: "x" }), [false, false, true], key);
    }
    assert.deepStrictEqual(influence(user, { "schema.database": "x" }), [false, false, false]);
    assert.deepStrictEqual(influence(user, { "schema.host": "x", "schema.password": "its own" }), [false, false, false]);
    assert.deepStrictEqual(influence({}, { "schema.host": "x" }), [false, false, false]);
  });
});

suite("Enable toggle", () => {
  function controller(initial: boolean) {
    const calls: string[] = [];
    let setting = initial;
    const targets: EnablementTargets = {
      setContext: (enabled) => calls.push(`context:${enabled}`),
      start: () => calls.push("start"),
      stop: () => calls.push("stop"),
      refresh: () => calls.push("refresh"),
    };
    const ctrl = new EnablementController(targets, () => setting);
    return { ctrl, calls, set: (value: boolean) => (setting = value) };
  }

  test("enabled at startup: context key set and open documents analyzed", () => {
    const { ctrl, calls } = controller(true);
    assert.strictEqual(ctrl.sync(), true);
    assert.deepStrictEqual(calls, ["context:true", "start"]);
    assert.strictEqual(ctrl.enabled, true);
  });

  test("disabled at startup: only the context key, nothing to clear", () => {
    const { ctrl, calls } = controller(false);
    ctrl.sync();
    assert.deepStrictEqual(calls, ["context:false"]);
    assert.strictEqual(ctrl.enabled, false);
  });

  test("toggling at runtime stops/starts without a reload; no-op when unchanged", () => {
    const { ctrl, calls, set } = controller(true);
    ctrl.sync();
    calls.length = 0;
    set(false);
    assert.strictEqual(ctrl.sync(), true);
    assert.deepStrictEqual(calls, ["context:false", "stop", "refresh"]);
    calls.length = 0;
    assert.strictEqual(ctrl.sync(), false);
    assert.deepStrictEqual(calls, []);
    set(true);
    ctrl.sync();
    assert.deepStrictEqual(calls, ["context:true", "start", "refresh"]);
  });
});

suite("CodeLens provider settings", () => {
  async function lenses(settings: FakeSettings): Promise<string[]> {
    const provider = new CodeLensProvider(new AnalysisCache(), settings);
    try {
      const result = await provider.provideCodeLenses(fakeDocument(PHP), token);
      return result.map((l) => `${l.range.start.line}:${l.command!.command}`);
    } finally {
      provider.dispose();
    }
  }

  test("all four actions by default (Preview only above the SELECT)", async () => {
    assert.deepStrictEqual(await lenses(new FakeSettings()), [
      "1:sqlens.previewQuery",
      "1:sqlens.explainQuery",
      "1:sqlens.copyQuery",
      "1:sqlens.showSafetyInfo",
      "2:sqlens.explainQuery",
      "2:sqlens.copyQuery",
      "2:sqlens.showSafetyInfo",
    ]);
  });

  test("sqlens.codeLens.actions limits the lenses", async () => {
    const settings = new FakeSettings();
    settings.lens = normalizeCodeLensSettings(true, ["safety"]);
    assert.deepStrictEqual(await lenses(settings), ["1:sqlens.showSafetyInfo", "2:sqlens.showSafetyInfo"]);
  });

  test("sqlens.codeLens.enabled = false or sqlens.enable = false: no lenses", async () => {
    const off = new FakeSettings();
    off.lens = normalizeCodeLensSettings(false, undefined);
    assert.deepStrictEqual(await lenses(off), []);
    const disabled = new FakeSettings();
    disabled.enabled = false;
    assert.deepStrictEqual(await lenses(disabled), []);
  });

  test("Preview tooltip uses the configured row limit", async () => {
    const settings = new FakeSettings();
    settings.previewState = { enabled: true, trusted: true, rowLimit: 42 };
    const provider = new CodeLensProvider(new AnalysisCache(), settings);
    try {
      const [preview] = await provider.provideCodeLenses(fakeDocument(PHP), token);
      assert.strictEqual(preview.command!.tooltip, "Preview query results (limited to 42 rows)");
    } finally {
      provider.dispose();
    }
  });

  test("refresh() fires onDidChangeCodeLenses", () => {
    const provider = new CodeLensProvider(new AnalysisCache(), new FakeSettings());
    let fired = 0;
    provider.onDidChangeCodeLenses(() => fired++);
    provider.refresh();
    assert.strictEqual(fired, 1);
    provider.dispose();
  });
});
