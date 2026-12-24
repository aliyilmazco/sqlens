import * as vscode from "vscode";
import { AnalysisCache } from "../analysis/analysisCache";
import { locateDocumentQueries, toVsRange } from "./queryRanges";

/** Schemes of real, editable documents. */
const EDITABLE_SCHEMES = new Set(["file", "untitled", "vscode-remote", "vscode-vfs"]);

/**
 * PHP documents the user can edit. Diff and history views open old revisions of
 * the same file under other, read-only schemes (`git:`); analyzing those would
 * list every problem twice.
 */
export function isAnalyzableDocument(document: vscode.TextDocument): boolean {
  const { scheme } = document.uri;
  return (
    document.languageId === "php" &&
    (EDITABLE_SCHEMES.has(scheme) || vscode.workspace.fs.isWritableFileSystem(scheme) === true)
  );
}

export class DiagnosticsProvider implements vscode.Disposable {
  private readonly diagnosticCollection: vscode.DiagnosticCollection;

  constructor(
    private readonly cache: AnalysisCache,
    private readonly isEnabled: () => boolean = () => true,
    collection?: vscode.DiagnosticCollection
  ) {
    this.diagnosticCollection = collection ?? vscode.languages.createDiagnosticCollection("sqlens");
  }

  /**
   * Diagnostics for a PHP document. Each issue is reported on the source
   * range of the query's SQL argument (the string literal / expression).
   */
  computeDiagnostics(document: vscode.TextDocument): vscode.Diagnostic[] {
    const diagnostics: vscode.Diagnostic[] = [];
    const uri = document.uri.toString();
    const code = document.getText();

    for (const { query, range } of locateDocumentQueries(this.cache, document)) {
      const antiPatterns = this.cache.getAntiPatterns(uri, document.version, code, query);
      if (antiPatterns.length === 0) {
        continue;
      }
      const vsRange = toVsRange(range);

      for (const pattern of antiPatterns) {
        const diagnostic = new vscode.Diagnostic(
          vsRange,
          pattern.message,
          this.mapSeverity(pattern.severity)
        );

        diagnostic.source = "SQLens";
        diagnostic.code = pattern.type;

        // Add related information if suggestion exists
        if (pattern.suggestion) {
          diagnostic.relatedInformation = [
            new vscode.DiagnosticRelatedInformation(
              new vscode.Location(document.uri, vsRange),
              `Suggestion: ${pattern.suggestion}`
            ),
          ];
        }

        diagnostics.push(diagnostic);
      }
    }

    return diagnostics;
  }

  updateDiagnostics(document: vscode.TextDocument): void {
    if (!isAnalyzableDocument(document)) {
      return;
    }
    if (!this.isEnabled()) {
      this.diagnosticCollection.delete(document.uri);
      return;
    }
    this.diagnosticCollection.set(document.uri, this.computeDiagnostics(document));
  }

  /** Removes the diagnostics of one document (closed, deleted, renamed). */
  clear(uri: vscode.Uri): void {
    this.diagnosticCollection.delete(uri);
  }

  /**
   * Removes diagnostics of `uri` and of every file below it (a deleted or
   * renamed folder). Returns the removed URIs.
   */
  clearUnder(uri: vscode.Uri): vscode.Uri[] {
    const target = uri.toString();
    const folderPrefix = target.endsWith("/") ? target : target + "/";
    const removed: vscode.Uri[] = [];
    this.diagnosticCollection.forEach((candidate) => {
      const key = candidate.toString();
      if (key === target || key.startsWith(folderPrefix)) {
        removed.push(candidate);
      }
    });
    for (const candidate of removed) {
      this.diagnosticCollection.delete(candidate);
    }
    return removed;
  }

  clearAll(): void {
    this.diagnosticCollection.clear();
  }

  private mapSeverity(severity: string): vscode.DiagnosticSeverity {
    switch (severity) {
      case "error":
        return vscode.DiagnosticSeverity.Error;
      case "warning":
        return vscode.DiagnosticSeverity.Warning;
      case "info":
        return vscode.DiagnosticSeverity.Information;
      default:
        return vscode.DiagnosticSeverity.Hint;
    }
  }

  dispose(): void {
    this.diagnosticCollection.dispose();
  }
}
