import * as vscode from "vscode";
import { AnalysisCache, QueryFindings } from "../analysis/analysisCache";
import { SQLCall } from "../analysis/phpAst";
import { LineRange, LocatedQuery, locateQueriesCached } from "./sqlLocation";

export function toVsRange(range: LineRange): vscode.Range {
  return new vscode.Range(range.startLine, range.startCharacter, range.endLine, range.endCharacter);
}

export function fromVsRange(range: vscode.Range): LineRange {
  return {
    startLine: range.start.line,
    startCharacter: range.start.character,
    endLine: range.end.line,
    endCharacter: range.end.character,
  };
}

/** Detected queries of a document with the source range of their SQL argument. */
export function locateDocumentQueries(cache: AnalysisCache, document: vscode.TextDocument): LocatedQuery[] {
  const code = document.getText();
  const detection = cache.getDetection(document.uri.toString(), document.version, code);
  return locateQueriesCached(detection, code);
}

/** Position of a query, as passed to the commands of its CodeLens and hover links. */
export interface QueryPosition {
  line: number;
  column: number;
}

export function queryPosition(query: SQLCall): QueryPosition {
  return { line: query.line, column: query.column };
}

/**
 * Findings of the query a command was started for. The SQL text alone does not
 * tell that user input reaches it, so the query is looked up in its document;
 * undefined when the document is closed or no longer contains it.
 */
export function findQueryFindings(
  cache: AnalysisCache,
  sql: string,
  uri: unknown,
  position: unknown,
  documents: readonly vscode.TextDocument[] = vscode.workspace.textDocuments
): QueryFindings | undefined {
  const document = uri ? documents.find((candidate) => candidate.uri.toString() === String(uri)) : undefined;
  if (!document) {
    return undefined;
  }
  const { line, column } = (position ?? {}) as Partial<QueryPosition>;
  const sameSql = locateDocumentQueries(cache, document).filter(({ query }) => query.sql === sql);
  const match = sameSql.find(({ query }) => query.line === line && query.column === column) ?? sameSql[0];
  return match && cache.getFindings(document.uri.toString(), document.version, document.getText(), match.query);
}

/**
 * Drops the cached analysis of a document. `invalidate` is part of the
 * AnalysisCache contract; the guard keeps older builds working.
 */
export function invalidateAnalysis(cache: AnalysisCache, uri: vscode.Uri | string): void {
  const key = typeof uri === "string" ? uri : uri.toString();
  const candidate = cache as unknown as { invalidate?: (uri: string) => void };
  if (typeof candidate.invalidate === "function") {
    candidate.invalidate(key);
  }
}
