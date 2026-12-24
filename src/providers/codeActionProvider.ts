import * as vscode from "vscode";
import { AnalysisCache } from "../analysis/analysisCache";
import { isFor } from "../analysis/suppression";
import { hasProjectSettings } from "../utils/ruleSettings";
import { mapValueEditsToSource, parsePhpStringLiteral, TextEdit } from "../utils/phpLiteral";
import { computeQuickFixes, QueryContext, QuickFix } from "./quickFixes";
import { fromVsRange, locateDocumentQueries } from "./queryRanges";
import { LocatedQuery, rangesEqual } from "./sqlLocation";

export { computeQuickFixes } from "./quickFixes";
export type { QuickFix } from "./quickFixes";

/** Whitespace- and backslash-insensitive comparison of two SQL texts. */
function sameSql(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/\\/g, "").replace(/\s+/g, " ").trim();
  return norm(a) === norm(b);
}

/**
 * Edits (offsets relative to `literalText`) applying `fix` to the SQL inside a
 * plain PHP string literal, or null when the source is not a single plain
 * literal (concatenation, interpolation, variable) or the literal does not
 * hold `expectedSql`. Pure: exported for tests.
 */
export function literalEditsForFix(
  literalText: string,
  ruleType: string,
  expectedSql?: string,
  call?: QueryContext
): Array<{ fix: QuickFix; edits: TextEdit[] }> {
  const literal = parsePhpStringLiteral(literalText);
  if (!literal) {
    return [];
  }
  if (expectedSql !== undefined && !sameSql(literal.value, expectedSql)) {
    return [];
  }
  const results: Array<{ fix: QuickFix; edits: TextEdit[] }> = [];
  for (const fix of computeQuickFixes(literal.value, ruleType, call)) {
    const edits = mapValueEditsToSource(literal, fix.edits);
    if (edits && edits.length > 0) {
      results.push({ fix, edits });
    }
  }
  return results;
}

/** Actions that silence findings, by how far they reach. */
interface IgnoreActions {
  query: vscode.CodeAction[];
  file: vscode.CodeAction[];
  everywhere: vscode.CodeAction[];
}

export class QuickFixProvider implements vscode.CodeActionProvider {
  static readonly providedCodeActionKinds = [
    vscode.CodeActionKind.QuickFix,
    vscode.CodeActionKind.RefactorRewrite,
  ];

  constructor(
    private cache: AnalysisCache,
    private readonly isEnabled: () => boolean = () => true
  ) {}

  provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext,
    _token: vscode.CancellationToken
  ): vscode.CodeAction[] {
    const diagnostics = context.diagnostics.filter((d) => d.source === "SQLens");
    if (diagnostics.length === 0 || !this.isEnabled()) {
      return [];
    }

    const located = locateDocumentQueries(this.cache, document);
    const fixes: vscode.CodeAction[] = [];
    const ignores: IgnoreActions = { query: [], file: [], everywhere: [] };
    for (const diagnostic of diagnostics) {
      const target = this.findQuery(located, diagnostic.range);
      if (!target) {
        continue; // stale diagnostic (document changed since it was computed)
      }
      if (target.exact) {
        fixes.push(...this.fixesFor(document, diagnostic, target));
      }
      this.addIgnoreActions(ignores, document, diagnostic, target, located);
    }
    return [...fixes, ...ignores.query, ...ignores.file, ...ignores.everywhere]
      .filter((action) => !context.only || context.only.contains(action.kind!));
  }

  private fixesFor(document: vscode.TextDocument, diagnostic: vscode.Diagnostic, target: LocatedQuery): vscode.CodeAction[] {
    const literalStart = document.offsetAt(diagnostic.range.start);
    const literalText = document.getText(diagnostic.range);
    const found = literalEditsForFix(literalText, String(diagnostic.code), target.query.sql, target.query);
    return found.map(({ fix, edits }) => {
      const kind = fix.kind === "refactor" ? vscode.CodeActionKind.RefactorRewrite : vscode.CodeActionKind.QuickFix;
      const action = this.editAction(document, diagnostic, fix.title, edits.map((edit) => (
        { ...edit, start: literalStart + edit.start, end: literalStart + edit.end }
      )), kind);
      action.isPreferred = fix.isPreferred;
      return action;
    });
  }

  /** Ways to silence the finding: a comment for the query, one for the file, and the settings. */
  private addIgnoreActions(
    actions: IgnoreActions,
    document: vscode.TextDocument,
    diagnostic: vscode.Diagnostic,
    { query }: LocatedQuery,
    located: readonly LocatedQuery[]
  ): void {
    const rule = String(diagnostic.code);
    const comments = this.cache.getIgnoreComments(document.uri.toString(), document.version, document.getText());
    const queryEdit = comments.queryEdit(rule, query);
    if (queryEdit) {
      const isShared = located.some(({ query: other }) => other !== query && isFor(queryEdit.directive, other));
      const target = isShared ? "the queries on this line" : "this query";
      actions.query.push(this.editAction(document, diagnostic, `SQLens: Ignore ${rule} for ${target}`, [queryEdit]));
    }
    const fileEdit = comments.fileEdit(rule);
    if (fileEdit) {
      actions.file.push(this.editAction(document, diagnostic, `SQLens: Ignore ${rule} in this file`, [fileEdit]));
    }
    const title = `SQLens: Disable rule ${rule} ${hasProjectSettings() ? "in this workspace" : "in the user settings"}`;
    const disable = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
    disable.diagnostics = [diagnostic];
    disable.command = { title, command: "sqlens.disableRule", arguments: [rule] };
    actions.everywhere.push(disable);
  }

  /** An action that replaces text; the offsets are those of the document. */
  private editAction(
    document: vscode.TextDocument,
    diagnostic: vscode.Diagnostic,
    title: string,
    edits: readonly TextEdit[],
    kind = vscode.CodeActionKind.QuickFix
  ): vscode.CodeAction {
    const action = new vscode.CodeAction(title, kind);
    action.diagnostics = [diagnostic];
    action.edit = new vscode.WorkspaceEdit();
    for (const { start, end, text } of edits) {
      action.edit.replace(document.uri, new vscode.Range(document.positionAt(start), document.positionAt(end)), text);
    }
    return action;
  }

  /** The query the diagnostic was reported for. */
  private findQuery(located: LocatedQuery[], range: vscode.Range): LocatedQuery | undefined {
    const wanted = fromVsRange(range);
    return located.find((l) => rangesEqual(l.range, wanted));
  }
}
