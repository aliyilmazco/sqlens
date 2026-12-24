import * as vscode from "vscode";
import { HoverProvider } from "./providers/hoverProvider";
import { CodeLensProvider } from "./providers/codeLensProvider";
import { DiagnosticsProvider, isAnalyzableDocument } from "./providers/diagnosticsProvider";
import { createVsCodeTreeHost, QueriesTreeProvider, QUERIES_VIEW_ID } from "./providers/treeViewProvider";
import { ExplainWebviewProvider } from "./ui/explainWebview";
import { ConfigManager, createSettingsSource } from "./utils/config";
import { EnablementController, ENABLED_CONTEXT_KEY } from "./utils/enablement";
import { connectionConcerns } from "./utils/connectionConsent";
import { PasswordStore } from "./utils/passwordStore";
import { classifyConfigChange } from "./utils/settings";
import { disableRule, enableAllRules, hasProjectSettings } from "./utils/ruleSettings";
import { findQueryFindings, invalidateAnalysis, queryPosition } from "./providers/queryRanges";
import { findingLines, injectionRisk, queryStatus } from "./providers/queryStatus";
import { mayBeFolder, PHP_FILE_GLOB } from "./providers/workspaceScan";
import { AntiPatternDetector } from "./analysis/antiPatterns";
import { dedentSql, listNames, summarizeSql } from "./analysis/sqlSummary";
import { AnalysisCache, QueryFindings } from "./analysis/analysisCache";
import { createDefaultSafetySignals, SQLCall } from "./analysis/phpAst";
import { AntiPattern, RULE_CATALOG } from "./analysis/rules/ruleTypes";
import { describeTarget, passwordSecretKey, quoteName } from "./db/credentials";
import { describeDbError, isConnectionError } from "./db/errors";
import { formatPreview } from "./db/previewFormat";
import { assertConnectable, runExplain, runPreview } from "./db/queryRunner";
import { ParameterSlot, parameterizeSql, UnsafeQueryError } from "./db/sqlGuard";
import { ConnectionSettings } from "./db/types";
import { QuickFixProvider } from "./providers/codeActionProvider";

/** Connections the user agreed to although the workspace had a say in them. */
const APPROVED_CONNECTIONS_KEY = "sqlens.approvedConnections";

/** Asks once per workspace and connection when there are concerns about it. */
async function confirmConnection(
  settings: ConnectionSettings,
  concerns: readonly string[],
  context: vscode.ExtensionContext
): Promise<boolean> {
  if (concerns.length === 0) {
    return true;
  }
  const approved = context.workspaceState.get<string[]>(APPROVED_CONNECTIONS_KEY, []);
  const { database, ssl, sslCaPath } = settings;
  const key = JSON.stringify([passwordSecretKey(settings), database, ssl, sslCaPath, concerns]);
  if (approved.includes(key)) {
    return true;
  }
  const connect = "Connect";
  const choice = await vscode.window.showWarningMessage(
    `SQLens: connect to ${describeTarget(settings)}?`,
    {
      modal: true,
      detail: [
        ...(database ? [`Database: ${quoteName(database)}`] : []),
        ...concerns,
        "SQLens asks once per workspace and connection.",
      ].join("\n"),
    },
    connect
  );
  if (choice !== connect) {
    return false;
  }
  await context.workspaceState.update(APPROVED_CONNECTIONS_KEY, [...approved, key]);
  return true;
}

/**
 * Asks for the value of every placeholder and PHP variable. They are sent as
 * bound parameters. Returns undefined when the user cancels.
 */
async function askForValues(slots: readonly ParameterSlot[]): Promise<unknown[] | undefined> {
  const values: unknown[] = [];
  for (const [index, slot] of slots.entries()) {
    const value = await vscode.window.showInputBox({
      title: `SQLens: value ${index + 1} of ${slots.length} for ${slot.label}`,
      prompt:
        "Sent as a bound parameter, never inserted into the SQL text." +
        (slot.occurrences > 1 ? ` Used ${slot.occurrences} times.` : "") +
        " Type NULL for SQL NULL.",
      ignoreFocusOut: true,
    });
    if (value === undefined) {
      return undefined;
    }
    values.push(value === "NULL" ? null : value);
  }
  return values;
}

/** A statement with everything that is needed to run it. */
interface LiveRun {
  text: string;
  params: unknown[];
  settings: ConnectionSettings;
}

/**
 * Asks everything a live run needs. `settings` were read before the first
 * question and are used until the end: the settings files can change meanwhile,
 * and a password must not go to another server than the one that was shown.
 * Returns undefined when the user cancels.
 */
async function prepareLiveRun(
  sql: string,
  settings: ConnectionSettings,
  config: ConfigManager,
  context: vscode.ExtensionContext
): Promise<LiveRun | undefined> {
  assertConnectable(settings);
  const influence = config.getWorkspaceInfluence();
  const parameterized = parameterizeSql(sql, settings.driver);
  const saved = await new PasswordStore(context.secrets).get(settings);
  if (!(await confirmConnection(settings, connectionConcerns(influence, settings, saved), context))) {
    return undefined;
  }
  const values = await askForValues(parameterized?.slots ?? []);
  // SQLens or the live preview may have been turned off while a question was open.
  if (!values || !config.isEnabled() || !isLiveDatabaseAllowed(config)) {
    return undefined;
  }
  return {
    text: parameterized?.text ?? sql,
    params: parameterized?.toParams(values) ?? [],
    settings: saved ? { ...settings, password: saved.password } : settings,
  };
}

async function setDatabasePassword(context: vscode.ExtensionContext): Promise<void> {
  const settings = new ConfigManager().getConnectionSettings();
  const server = describeTarget(settings);
  const password = await vscode.window.showInputBox({
    title: `SQLens: password for ${server}`,
    prompt: "Used only for this server and user. Stored in VS Code's secret storage (OS keychain), not in settings.json.",
    password: true,
    ignoreFocusOut: true,
  });
  if (password === undefined) {
    return;
  }
  await new PasswordStore(context.secrets).set(settings, password);

  const config = vscode.workspace.getConfiguration("sqlens");
  const inspected = config.inspect<string>("schema.password");
  const plainTargets: vscode.ConfigurationTarget[] = [];
  if (inspected?.globalValue) {
    plainTargets.push(vscode.ConfigurationTarget.Global);
  }
  if (inspected?.workspaceValue) {
    plainTargets.push(vscode.ConfigurationTarget.Workspace);
  }
  if (inspected?.workspaceFolderValue) {
    plainTargets.push(vscode.ConfigurationTarget.WorkspaceFolder);
  }

  if (plainTargets.length === 0) {
    vscode.window.showInformationMessage(`SQLens: password for ${server} saved in secret storage.`);
    return;
  }
  const remove = "Remove from settings.json";
  const choice = await vscode.window.showInformationMessage(
    `SQLens: password for ${server} saved in secret storage. A plain-text sqlens.schema.password is still in your settings.`,
    remove
  );
  if (choice === remove) {
    for (const target of plainTargets) {
      await config.update("schema.password", undefined, target);
    }
  }
}

async function clearDatabasePassword(context: vscode.ExtensionContext): Promise<void> {
  const store = new PasswordStore(context.secrets);
  const settings = new ConfigManager().getConnectionSettings();
  const server = describeTarget(settings);
  const removed = await store.delete(settings);
  const outcome = removed ? `password for ${server} removed` : `no password is stored for ${server}`;

  const others = await store.targets();
  if (others.length === 0) {
    vscode.window.showInformationMessage(`SQLens: ${outcome}.`);
    return;
  }
  const removeAll = "Remove All";
  const choice = await vscode.window.showInformationMessage(
    `SQLens: ${outcome}. Passwords are still stored for: ${others.join(", ")}.`,
    removeAll
  );
  if (choice === removeAll) {
    await store.clear();
  }
}

/** Tells what was changed in the settings and offers to take it back. */
async function offerUndo(message: string, undo: () => Promise<void>): Promise<void> {
  const choice = await vscode.window.showInformationMessage(`SQLens: ${message}`, "Undo");
  if (choice === "Undo") {
    await undo();
  }
}

/** Shows why the settings could not be changed (VS Code refuses while settings.json has errors). */
async function changeSettings(change: () => Promise<void>): Promise<void> {
  try {
    await change();
  } catch (error) {
    vscode.window.showErrorMessage(`SQLens: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Commands receive the SQL from CodeLens/hover arguments; the palette passes nothing. */
function requireSqlArgument(sql: unknown, commandTitle: string): sql is string {
  if (typeof sql === "string" && sql.trim().length > 0) {
    return true;
  }
  vscode.window.showInformationMessage(
    `SQLens: run "${commandTitle}" from the CodeLens or hover above a SQL query.`
  );
  return false;
}

/**
 * Live database access only when the user enabled it and the workspace is
 * trusted. In Restricted Mode SQLens falls back to static analysis.
 */
function isLiveDatabaseAllowed(config: ConfigManager): boolean {
  if (!config.isPreviewEnabled()) {
    return false;
  }
  if (!vscode.workspace.isTrusted) {
    vscode.window.showInformationMessage(
      "SQLens: database preview is disabled in Restricted Mode. Showing static analysis instead."
    );
    return false;
  }
  return true;
}

function buildSQLCallFromInfo(info: any): SQLCall {
  return {
    sql: info.sql ?? "",
    line: info.line ?? 0,
    column: info.column ?? 0,
    framework: info.framework ?? "unknown",
    method: info.method ?? "query",
    wrapper: info.wrapper,
    hasBinding: info.hasBinding ?? false,
    isSafe: info.isSafe ?? true,
    variables: info.variables ?? [],
    enclosingLoop: info.enclosingLoop ?? false,
    loopType: info.loopType ?? null,
    surroundingCode: info.surroundingCode ?? "",
    usesSprintfInterpolation: info.usesSprintfInterpolation ?? false,
    safetySignals: info.safetySignals ?? createDefaultSafetySignals(),
    sqlRange: info.sqlRange,
    statementLine: info.statementLine,
    endLine: info.endLine,
    isLiteralSql: info.isLiteralSql,
    enclosingFunctionCode: info.enclosingFunctionCode,
    enclosingFunctions: info.enclosingFunctions,
  };
}

// Reusable output channels (avoid creating new ones on every call)
let previewOutputChannel: vscode.OutputChannel | undefined;
let safetyOutputChannel: vscode.OutputChannel | undefined;

function getPreviewOutputChannel(): vscode.OutputChannel {
  if (!previewOutputChannel) {
    previewOutputChannel = vscode.window.createOutputChannel("SQLens");
  }
  return previewOutputChannel;
}

function getSafetyOutputChannel(): vscode.OutputChannel {
  if (!safetyOutputChannel) {
    safetyOutputChannel = vscode.window.createOutputChannel("SQLens - Safety");
  }
  return safetyOutputChannel;
}

// Debounce support
const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

function cancelDebounce(key: string): void {
  const existing = debounceTimers.get(key);
  if (existing) {
    clearTimeout(existing);
    debounceTimers.delete(key);
  }
}

function clearDebounceTimers(): void {
  for (const timer of debounceTimers.values()) {
    clearTimeout(timer);
  }
  debounceTimers.clear();
}

function debounce(key: string, fn: () => void, delayMs: number): void {
  const existing = debounceTimers.get(key);
  if (existing) {
    clearTimeout(existing);
  }
  debounceTimers.set(key, setTimeout(() => {
    debounceTimers.delete(key);
    fn();
  }, delayMs));
}

function showDisabledMessage(): void {
  vscode.window.showInformationMessage(
    "SQLens is disabled. Turn on the \"sqlens.enable\" setting to use it."
  );
}

export function activate(context: vscode.ExtensionContext) {
  const config = new ConfigManager();
  const settings = createSettingsSource(config);
  const isEnabled = () => config.isEnabled();

  // Shared analysis cache (disabled rules are applied when SQLens starts).
  const analysisCache = new AnalysisCache();

  // Providers and commands are always registered (so views and commands never
  // report "no data provider" / "command not found"); each one checks the
  // current `sqlens.enable` value and does nothing while SQLens is off.
  const hoverProvider = new HoverProvider(analysisCache, settings);
  const codeLensProvider = new CodeLensProvider(analysisCache, settings);
  const diagnosticsProvider = new DiagnosticsProvider(analysisCache, isEnabled);
  const quickFixProvider = new QuickFixProvider(analysisCache, isEnabled);
  const queriesTreeProvider = new QueriesTreeProvider(
    createVsCodeTreeHost({
      isEnabled,
      scanSettings: () => config.getWorkspaceScanSettings(),
      analyze: (text, document) =>
        document
          ? analysisCache.getDetection(document.uri.toString(), document.version, text).queries
          : analysisCache.detector.detectSQLInDocument(text).queries,
    })
  );
  const explainWebviewProvider = new ExplainWebviewProvider(context);
  const queriesTreeView = vscode.window.createTreeView(QUERIES_VIEW_ID, {
    treeDataProvider: queriesTreeProvider,
    showCollapseAll: true,
  });
  queriesTreeProvider.attachView(queriesTreeView);

  context.subscriptions.push(
    vscode.languages.registerHoverProvider({ language: "php" }, hoverProvider),
    vscode.languages.registerCodeLensProvider({ language: "php" }, codeLensProvider),
    vscode.languages.registerCodeActionsProvider(
      { language: "php" },
      quickFixProvider,
      { providedCodeActionKinds: QuickFixProvider.providedCodeActionKinds }
    ),
    queriesTreeView,
    queriesTreeProvider,
    vscode.window.registerWebviewViewProvider(
      ExplainWebviewProvider.viewType,
      explainWebviewProvider,
      // Keep the rendered plan when the view is collapsed or scrolled away.
      { webviewOptions: { retainContextWhenHidden: true } }
    ),
    codeLensProvider,
    diagnosticsProvider
  );

  const analyzeOpenDocuments = () => {
    for (const document of vscode.workspace.textDocuments) {
      if (isAnalyzableDocument(document)) {
        diagnosticsProvider.updateDiagnostics(document);
      }
    }
  };

  const enablement = new EnablementController(
    {
      setContext: (enabled) => {
        void vscode.commands.executeCommand("setContext", ENABLED_CONTEXT_KEY, enabled);
      },
      start: () => {
        // Rules may have changed while SQLens was off.
        analysisCache.updateFrameworks(config.getAll().frameworks);
        analysisCache.updateDisabledRules(config.getDisabledRules());
        analyzeOpenDocuments();
      },
      stop: () => {
        clearDebounceTimers();
        diagnosticsProvider.clearAll();
        analysisCache.clear();
      },
      refresh: () => {
        codeLensProvider.refresh();
        queriesTreeProvider.refresh();
      },
    },
    isEnabled
  );

  /** Clears everything SQLens knows about a closed document. */
  const forgetDocument = (uri: vscode.Uri) => {
    cancelDebounce(uri.toString());
    invalidateAnalysis(analysisCache, uri);
    diagnosticsProvider.clear(uri);
  };

  /** Same for everything below a deleted/renamed folder. */
  const forgetFolder = (uri: vscode.Uri) => {
    for (const removed of diagnosticsProvider.clearUnder(uri)) {
      cancelDebounce(removed.toString());
      invalidateAnalysis(analysisCache, removed);
    }
  };
  const forgetPath = (uri: vscode.Uri) => {
    forgetDocument(uri);
    forgetFolder(uri);
  };

  /**
   * Findings for the static views: those of the analyzed query, or what the SQL
   * text alone shows when the query is no longer open in an editor.
   */
  const findingsFor = (query: SQLCall, uri: unknown, position: unknown): QueryFindings =>
    findQueryFindings(analysisCache, query.sql, uri, position) ?? {
      isSafe: query.isSafe,
      shown: new AntiPatternDetector(config.getDisabledRules()).detectAntiPatterns(query),
      ignored: [],
    };

  // Register commands
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "sqlens.previewQuery",
      async (sql: unknown, uri?: unknown, position?: unknown) => {
        if (!enablement.enabled) {
          showDisabledMessage();
          return;
        }
        if (!requireSqlArgument(sql, "Preview Query")) {
          return;
        }
        if (isLiveDatabaseAllowed(config)) {
          await previewQuery(sql, config, context);
        } else {
          await staticPreviewQuery(sql, findingsFor(buildSQLCallFromInfo({ sql }), uri, position));
        }
      }
    ),
    vscode.commands.registerCommand(
      "sqlens.explainQuery",
      async (sql: unknown, uri?: unknown, position?: unknown) => {
        if (!enablement.enabled) {
          showDisabledMessage();
          return;
        }
        if (!requireSqlArgument(sql, "Explain Query")) {
          return;
        }
        if (isLiveDatabaseAllowed(config)) {
          await explainQuery(sql, explainWebviewProvider, config, context);
        } else {
          const { shown } = findingsFor(buildSQLCallFromInfo({ sql }), uri, position);
          await staticExplainQuery(sql, explainWebviewProvider, shown);
        }
      }
    ),
    vscode.commands.registerCommand("sqlens.setDatabasePassword", () => setDatabasePassword(context)),
    vscode.commands.registerCommand("sqlens.clearDatabasePassword", () => clearDatabasePassword(context)),
    vscode.commands.registerCommand("sqlens.copyQuery", async (sql: unknown) => {
      if (!enablement.enabled) {
        showDisabledMessage();
        return;
      }
      if (!requireSqlArgument(sql, "Copy Query")) {
        return;
      }
      await vscode.env.clipboard.writeText(sql);
      vscode.window.showInformationMessage("SQL query copied to clipboard");
    }),
    vscode.commands.registerCommand("sqlens.refreshQueries", () => {
      if (!enablement.enabled) {
        showDisabledMessage();
        return;
      }
      analysisCache.clear();
      analyzeOpenDocuments();
      queriesTreeProvider.refresh();
    }),
    // Started by the quick fix of a finding.
    vscode.commands.registerCommand("sqlens.disableRule", (rule: unknown) => changeSettings(async () => {
      if (!RULE_CATALOG.some(({ type }) => type === rule)) {
        return;
      }
      const undo = await disableRule(String(rule));
      await offerUndo(`rule ${rule} is off in ${hasProjectSettings() ? "this workspace" : "your user settings"}.`, undo);
    })),
    vscode.commands.registerCommand("sqlens.enableAllRules", () => changeSettings(async () => {
      const undo = await enableAllRules();
      if (undo) {
        await offerUndo("all rules are on again.", undo);
      } else {
        vscode.window.showInformationMessage("SQLens: no rule is turned off in the settings.");
      }
    })),
    vscode.commands.registerCommand("sqlens.showSafetyInfo", (queryInfo: any, uri?: unknown) => {
      if (!enablement.enabled) {
        showDisabledMessage();
        return;
      }
      if (!queryInfo) {
        vscode.window.showWarningMessage("No query information available.");
        return;
      }

      const query = buildSQLCallFromInfo(queryInfo);
      const findings = findingsFor(query, uri, queryPosition(query));
      const userVars = query.variables.filter((v) => v !== "$this" && v !== "$self");

      const output = getSafetyOutputChannel();
      output.clear();
      output.appendLine("-- Security Analysis --\n");
      output.appendLine(`${dedentSql(query.sql)}\n`);
      output.appendLine(`Status:     ${queryStatus(findings).toUpperCase()}`);
      output.appendLine(`Framework:  ${query.framework}`);
      output.appendLine(`Method:     ${query.method}()${query.wrapper ? `, called by ${query.wrapper}()` : ""}`);
      summaryLines(query.sql).forEach((line) => output.appendLine(line));
      output.appendLine(`Injection:  ${injectionRisk(query)}`);
      output.appendLine(`Binding:    ${query.hasBinding ? "Yes" : "No"}`);

      if (userVars.length > 0) {
        output.appendLine("\n-- Variables --");
        userVars.forEach((v) => output.appendLine(`  ${v}`));
      }
      findingLines(findings).forEach((line) => output.appendLine(line));
      output.show(true);
    })
  );

  // Document lifecycle
  context.subscriptions.push(
    // Edits: re-analyze only this document (debounced), and update its entry
    // in the queries view. No workspace rescan.
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (!isAnalyzableDocument(e.document) || !enablement.enabled || e.contentChanges.length === 0) {
        return;
      }
      const document = e.document;
      debounce(document.uri.toString(), () => {
        if (document.isClosed || !enablement.enabled) {
          return;
        }
        diagnosticsProvider.updateDiagnostics(document);
        queriesTreeProvider.updateFromDocument(document);
      }, 300);
    }),
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (isAnalyzableDocument(document) && enablement.enabled) {
        diagnosticsProvider.updateDiagnostics(document);
      }
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor && isAnalyzableDocument(editor.document) && enablement.enabled) {
        // Cheap: served from the analysis cache unless the version changed.
        diagnosticsProvider.updateDiagnostics(editor.document);
      }
    }),
    // Closed (or language changed): drop diagnostics and the cache entry.
    vscode.workspace.onDidCloseTextDocument((document) => {
      forgetDocument(document.uri);
      queriesTreeProvider.onDocumentClosed(document);
    }),
    // Deleted / renamed from inside VS Code (folders included).
    vscode.workspace.onDidDeleteFiles((e) => {
      for (const uri of e.files) {
        forgetPath(uri);
        queriesTreeProvider.onFileEvent(uri, "delete");
      }
    }),
    vscode.workspace.onDidRenameFiles((e) => {
      for (const { oldUri, newUri } of e.files) {
        forgetPath(oldUri);
        queriesTreeProvider.onFileEvent(oldUri, "delete");
        queriesTreeProvider.onFileEvent(newUri, "create");
      }
    })
  );

  // File-system changes, including those made outside VS Code (git, terminal):
  // the queries view re-analyzes single files; deletions also drop diagnostics.
  const phpFileWatcher = vscode.workspace.createFileSystemWatcher(PHP_FILE_GLOB);
  context.subscriptions.push(
    phpFileWatcher,
    phpFileWatcher.onDidCreate((uri) => queriesTreeProvider.onFileEvent(uri, "create")),
    phpFileWatcher.onDidChange((uri) => queriesTreeProvider.onFileEvent(uri, "change")),
    phpFileWatcher.onDidDelete((uri) => {
      forgetPath(uri);
      queriesTreeProvider.onFileEvent(uri, "delete");
    })
  );

  // A folder moved, renamed or deleted outside VS Code is one event for the
  // folder itself, which the PHP file pattern does not match.
  const folderWatcher = vscode.workspace.createFileSystemWatcher("**/*", false, true, false);
  context.subscriptions.push(
    folderWatcher,
    folderWatcher.onDidCreate((uri) => {
      if (mayBeFolder(uri.path)) {
        queriesTreeProvider.onFileEvent(uri, "create");
      }
    }),
    folderWatcher.onDidDelete((uri) => {
      if (mayBeFolder(uri.path)) {
        forgetFolder(uri);
        queriesTreeProvider.onFileEvent(uri, "delete");
      }
    })
  );

  // Configuration changes apply immediately.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      const effects = classifyConfigChange((section) => e.affectsConfiguration(section));
      if (effects.enablement && enablement.sync()) {
        return; // enabling re-analyzes and refreshes everything
      }
      if (!enablement.enabled) {
        return;
      }
      if (effects.rules) {
        analysisCache.updateFrameworks(config.getAll().frameworks);
        analysisCache.updateDisabledRules(config.getDisabledRules());
        analyzeOpenDocuments();
        queriesTreeProvider.refresh();
      }
      if (effects.codeLens) {
        codeLensProvider.refresh();
      }
      if (effects.workspaceScan) {
        queriesTreeProvider.refresh();
      }
    }),
    // The Preview lens tooltip depends on workspace trust.
    vscode.workspace.onDidGrantWorkspaceTrust(() => codeLensProvider.refresh())
  );

  // Sets the context key and runs the initial analysis of open PHP files.
  enablement.sync();
}

/** Shows why a live run failed and returns the text (never empty). */
function reportDbError(action: "Preview" | "Explain", error: unknown, settings: ConnectionSettings): string {
  if (error instanceof UnsafeQueryError) {
    vscode.window.showWarningMessage(`SQLens: ${error.message}`);
    return error.message;
  }
  const server = describeTarget(settings);
  const message = describeDbError(error, server);
  if (isConnectionError(error)) {
    vscode.window.showWarningMessage(`Could not connect to ${server}: ${message}. Check Settings > SQLens.`);
  } else {
    vscode.window.showErrorMessage(`${action} failed: ${message}`);
  }
  return message;
}

async function previewQuery(sql: string, config: ConfigManager, context: vscode.ExtensionContext) {
  const settings = config.getConnectionSettings();
  try {
    const run = await prepareLiveRun(sql, settings, config, context);
    if (!run) {
      return;
    }
    const result = await runPreview(run.text, run.settings, run.params);

    const output = getPreviewOutputChannel();
    output.clear();
    output.appendLine(`-- Query Preview --`);
    output.appendLine(dedentSql(sql));
    output.appendLine(`\n-- Results (${result.rows.length} ${result.rows.length === 1 ? "row" : "rows"}) --`);
    for (const line of formatPreview(result)) {
      output.appendLine(line);
    }
    output.show(true);
  } catch (error) {
    reportDbError("Preview", error, settings);
  }
}

async function explainQuery(
  sql: string,
  webviewProvider: ExplainWebviewProvider,
  config: ConfigManager,
  context: vscode.ExtensionContext
) {
  const settings = config.getConnectionSettings();
  try {
    const run = await prepareLiveRun(sql, settings, config, context);
    if (!run) {
      return;
    }
    const outcome = await runExplain(run.text, run.settings, run.params);
    webviewProvider.showExplainResult({ ...outcome, query: sql });
  } catch (error) {
    // Show the error in the view. Never re-run the EXPLAIN from here.
    webviewProvider.showError(`Explain failed: ${reportDbError("Explain", error, settings)}`);
  }
}

/** What the output channels say about the statement itself. */
function summaryLines(sql: string): string[] {
  const { type, tables, columns } = summarizeSql(sql);
  const lines = [
    `Query Type: ${type || "part of a statement"}`,
    `Tables:     ${listNames(tables) || "none found"}`,
  ];
  if (type === "SELECT") {
    lines.push(`Columns:    ${listNames(columns) || "none found"}`);
  }
  return lines;
}

async function staticPreviewQuery(sql: string, findings: QueryFindings) {
  const output = getPreviewOutputChannel();
  output.clear();
  output.appendLine("-- Query Analysis (Static) --\n");
  output.appendLine(`${dedentSql(sql)}\n`);
  summaryLines(sql).forEach((line) => output.appendLine(line));

  findingLines(findings).forEach((line) => output.appendLine(line));

  output.appendLine("\n-- Tip --");
  output.appendLine("Enable database connection in settings for live query preview.");
  output.show(true);
}

async function staticExplainQuery(
  sql: string,
  webviewProvider: ExplainWebviewProvider,
  antiPatterns: readonly AntiPattern[]
) {
  const { type, tables, columns } = summarizeSql(sql);
  const warnings: string[] = [];
  const suggestions: string[] = [];

  for (const ap of antiPatterns) {
    warnings.push(ap.message);
    if (ap.suggestion) {
      suggestions.push(ap.suggestion);
    }
  }

  // Build a static plan from SQL parsing
  const plan: Record<string, string>[] = tables.map((table) => ({
    select_type: type === "SELECT" ? "SIMPLE" : type || "-",
    table,
    type: "(static analysis)",
    key: "(requires DB)",
    rows: "(requires DB)",
    Extra: columns.some((column) => /^(?:.+\.)?\*$/.test(column)) ? "Using SELECT *" : "",
  }));

  if (plan.length === 0) {
    plan.push({
      select_type: type || "-",
      table: "(none found)",
      type: "(static analysis)",
      key: "(requires DB)",
      rows: "(requires DB)",
      Extra: "Enable DB connection for full EXPLAIN plan",
    });
  }

  if (!warnings.length && !suggestions.length) {
    suggestions.push("Enable database connection in settings for a full EXPLAIN plan.");
  }

  webviewProvider.showExplainResult({ query: sql, plan, warnings, suggestions });
}

export function deactivate() {
  clearDebounceTimers();
  previewOutputChannel?.dispose();
  safetyOutputChannel?.dispose();
  previewOutputChannel = undefined;
  safetyOutputChannel = undefined;
}
