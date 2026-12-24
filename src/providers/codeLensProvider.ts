import * as vscode from "vscode";
import { AnalysisCache } from "../analysis/analysisCache";
import { SQLCall } from "../analysis/phpAst";
import { AntiPattern } from "../analysis/rules/ruleTypes";
import { summarizeSql } from "../analysis/sqlSummary";
import { createSettingsSource } from "../utils/config";
import { CodeLensAction, previewTooltip, selectCodeLensActions, SqlensSettingsSource } from "../utils/settings";
import { locateDocumentQueries, queryPosition } from "./queryRanges";
import { ignoredReason, queryStatus } from "./queryStatus";

export class CodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses: vscode.Event<void> = this.changeEmitter.event;

  constructor(
    private readonly cache: AnalysisCache,
    private readonly settings: SqlensSettingsSource = createSettingsSource()
  ) {}

  /** Re-render CodeLens (settings or rules changed). */
  refresh(): void {
    this.changeEmitter.fire();
  }

  async provideCodeLenses(
    document: vscode.TextDocument,
    _token: vscode.CancellationToken
  ): Promise<vscode.CodeLens[]> {
    if (!this.settings.isEnabled()) {
      return [];
    }
    const lensSettings = this.settings.codeLens();
    if (!lensSettings.enabled || lensSettings.actions.length === 0) {
      return [];
    }

    const uri = document.uri.toString();
    const code = document.getText();
    const codeLenses: vscode.CodeLens[] = [];
    let preview: string | undefined;

    for (const { query } of locateDocumentQueries(this.cache, document)) {
      // Lenses sit above the line where the call starts.
      const position = new vscode.Position(Math.max(0, query.line - 1), query.column);
      const range = new vscode.Range(position, position);
      let actions = selectCodeLensActions(lensSettings, summarizeSql(query.sql).type);
      if (query.sql.trim() === "") {
        // Calls without SQL (ezSQL hide_errors() ...) only get the safety lens.
        actions = actions.filter((action) => action === "safety");
      }

      for (const action of actions) {
        if (action === "preview") {
          preview ??= previewTooltip(this.settings.preview());
        }
        codeLenses.push(new vscode.CodeLens(range, this.commandFor(action, query, document, uri, code, preview)));
      }
    }

    return codeLenses;
  }

  private commandFor(
    action: CodeLensAction,
    query: SQLCall,
    document: vscode.TextDocument,
    uri: string,
    code: string,
    previewText: string | undefined
  ): vscode.Command {
    switch (action) {
      case "preview":
        return {
          title: `$(search) Preview`,
          command: "sqlens.previewQuery",
          arguments: [query.sql, document.uri, queryPosition(query)],
          tooltip: previewText,
        };
      case "explain":
        return {
          title: `$(graph) Explain`,
          command: "sqlens.explainQuery",
          arguments: [query.sql, document.uri, queryPosition(query)],
          tooltip: "Show query execution plan",
        };
      case "copy":
        return {
          title: `$(copy) Copy`,
          command: "sqlens.copyQuery",
          arguments: [query.sql],
          tooltip: "Copy SQL query to clipboard",
        };
      case "safety":
        return this.safetyCommand(query, document, uri, code);
    }
  }

  /** Safety indicator: considers both injection safety and anti-patterns. */
  private safetyCommand(query: SQLCall, document: vscode.TextDocument, uri: string, code: string): vscode.Command {
    const findings = this.cache.getFindings(uri, document.version, code, query);
    const errors = findings.shown.filter((ap) => ap.severity === "error");
    const messages = (patterns: readonly AntiPattern[]): string => patterns.map((ap) => ap.message).join("; ");
    const [title, tooltip] = {
      error: [`$(error) Error (${errors.length})`, messages(errors)],
      warning: [`$(warning) Warning (${findings.shown.length})`, messages(findings.shown)],
      ignored: ["$(circle-slash) Ignored", ignoredReason(findings)],
      safe: ["$(check) Safe", "This query appears to be safe"],
    }[queryStatus(findings)];
    return { title, command: "sqlens.showSafetyInfo", arguments: [query, document.uri], tooltip };
  }

  async resolveCodeLens(
    codeLens: vscode.CodeLens,
    _token: vscode.CancellationToken
  ): Promise<vscode.CodeLens> {
    return codeLens;
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }
}
