/**
 * Where is the SQL of a detected call in the source?
 *
 * `SQLCall.sqlRange` (filled by the PHP analyzer) is the source range of the
 * SQL argument expression. When it is missing, the argument is located by a
 * light PHP lexer that starts at the call position (`line`/`column`), walks
 * the call's argument list and picks the argument holding the SQL. As a last
 * resort the range covers the call from its start to the end of its line.
 *
 * No VS Code dependency: ranges are plain 0-based line/character objects.
 */
import type { SQLCall } from "../analysis/phpAst";
import { LineIndex, LineRange } from "../utils/lineIndex";
import { findClosingQuote } from "../utils/phpLiteral";

export { LineIndex } from "../utils/lineIndex";
export type { LineRange } from "../utils/lineIndex";

export interface LocatedQuery {
  query: SQLCall;
  /** Range of the SQL argument (or the best fallback). */
  range: LineRange;
  /** False when only the line fallback was possible. */
  exact: boolean;
}

/** Upper bound for the fallback lexer, so a broken file cannot cost much. */
const MAX_SCAN_CHARS = 20000;

const MYSQLI_PROCEDURAL = new Set([
  "mysqli_query",
  "mysqli_prepare",
  "mysqli_real_query",
  "mysqli_real_escape_string",
  "mysqli_multi_query",
]);

/** Converts and validates `sqlRange` (1-based lines, 0-based columns). */
export function rangeFromSqlRange(query: SQLCall, index: LineIndex): LineRange | undefined {
  const r = query.sqlRange;
  if (!r) {
    return undefined;
  }
  const values = [r.startLine, r.startColumn, r.endLine, r.endColumn];
  if (!values.every((v) => Number.isInteger(v) && v >= 0)) {
    return undefined;
  }
  const startLine = r.startLine - 1;
  const endLine = r.endLine - 1;
  if (startLine < 0 || endLine >= index.lineCount) {
    return undefined;
  }
  const startCharacter = Math.min(r.startColumn, index.lineLength(startLine));
  const endCharacter = Math.min(r.endColumn, index.lineLength(endLine));
  if (endLine < startLine || (endLine === startLine && endCharacter <= startCharacter)) {
    return undefined;
  }
  return { startLine, startCharacter, endLine, endCharacter };
}

/**
 * Comparable start of a SQL text: leading whitespace removed, cut before the
 * first char that may be written differently in source and value (`$`, `\`,
 * `{`, `[`), whitespace collapsed, lower-cased.
 */
function comparablePrefix(text: string): string {
  const trimmed = text.replace(/^\s+/, "");
  const cut = trimmed.search(/[$\\{[]/);
  const head = cut === -1 ? trimmed : trimmed.slice(0, cut);
  return head.replace(/\s+/g, " ").toLowerCase().slice(0, 24);
}

function prefixesMatch(a: string, b: string): boolean {
  const shorter = Math.min(a.trim().length, b.trim().length);
  if (shorter < 3) {
    return false;
  }
  return a.startsWith(b) || b.startsWith(a);
}

interface LiteralSpan {
  /** Offset where the literal content starts. */
  contentStart: number;
  end: number;
}

interface ArgumentSpan {
  start: number;
  end: number;
  literals: LiteralSpan[];
}

/** End offset (exclusive) of the heredoc/nowdoc starting at `start`, or -1. */
function skipHeredoc(text: string, start: number, limit: number): { contentStart: number; end: number } | undefined {
  const header = /^<<<[ \t]*(["']?)([A-Za-z_\x80-￿][A-Za-z0-9_\x80-￿]*)\1\r?\n/.exec(
    text.slice(start, Math.min(limit, start + 200))
  );
  if (!header) {
    return undefined;
  }
  const id = header[2];
  const contentStart = start + header[0].length;
  const closing = new RegExp(`^[ \\t]*${id}(?![A-Za-z0-9_\\x80-\\uffff])`, "m");
  const rest = text.slice(contentStart, limit);
  const match = closing.exec(rest);
  if (!match) {
    return undefined;
  }
  return { contentStart, end: contentStart + match.index + match[0].length };
}

function trimSpan(text: string, start: number, end: number): { start: number; end: number } {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(text[s])) {
    s++;
  }
  while (e > s && /\s/.test(text[e - 1])) {
    e--;
  }
  return { start: s, end: e };
}

/** Name of the function/method whose argument list opens at `parenOffset`. */
function calleeBefore(text: string, parenOffset: number): string {
  let i = parenOffset - 1;
  while (i >= 0 && /\s/.test(text[i])) {
    i--;
  }
  const end = i + 1;
  while (i >= 0 && /[A-Za-z0-9_\x80-￿]/.test(text[i])) {
    i--;
  }
  return text.slice(i + 1, end);
}

/**
 * Finds the SQL argument of the call that starts at `startOffset`.
 * Returns [start, end) offsets of the argument expression, or undefined.
 */
export function findSqlArgumentOffsets(
  text: string,
  startOffset: number,
  query: Pick<SQLCall, "sql" | "method" | "wrapper">
): { start: number; end: number } | undefined {
  const limit = Math.min(text.length, startOffset + MAX_SCAN_CHARS);
  const sqlPrefix = comparablePrefix(query.sql);
  const method = (query.wrapper ?? query.method ?? "").toLowerCase();

  let depth = 0;
  let args: ArgumentSpan[] | undefined;
  let current: ArgumentSpan | undefined;
  let callee = "";
  let candidate: { start: number; end: number } | undefined;

  const literalMatches = (literal: LiteralSpan): boolean =>
    prefixesMatch(comparablePrefix(text.slice(literal.contentStart, Math.min(literal.end, literal.contentStart + 200))), sqlPrefix);

  const closeGroup = (): { start: number; end: number } | undefined => {
    const list = args ?? [];
    const nonEmpty = list.map((a) => ({ ...a, ...trimSpan(text, a.start, a.end) })).filter((a) => a.end > a.start);
    const byLiteral = nonEmpty.find((a) => a.literals.some(literalMatches));
    if (callee.toLowerCase() === method && method !== "") {
      if (byLiteral) {
        return { start: byLiteral.start, end: byLiteral.end };
      }
      const indexOfSql = MYSQLI_PROCEDURAL.has(method) && nonEmpty.length >= 2 ? 1 : 0;
      const arg = nonEmpty[indexOfSql];
      return arg ? { start: arg.start, end: arg.end } : undefined;
    }
    if (byLiteral && !candidate) {
      candidate = { start: byLiteral.start, end: byLiteral.end };
    }
    return undefined;
  };

  let i = startOffset;
  while (i < limit) {
    const ch = text[i];
    const next = text[i + 1];

    // Comments
    if ((ch === "/" && next === "/") || (ch === "#" && next !== "[")) {
      const newline = text.indexOf("\n", i);
      i = newline === -1 ? limit : newline;
      continue;
    }
    if (ch === "/" && next === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close === -1 ? limit : close + 2;
      continue;
    }

    // Strings
    if (ch === "'" || ch === '"' || ch === "`") {
      const close = findClosingQuote(text, i, ch);
      const end = close === -1 ? limit : close + 1;
      if (current && ch !== "`") {
        current.literals.push({ contentStart: i + 1, end });
      }
      i = end;
      continue;
    }
    if (ch === "<" && text.startsWith("<<<", i)) {
      const heredoc = skipHeredoc(text, i, limit);
      if (heredoc) {
        if (current) {
          current.literals.push(heredoc);
        }
        i = heredoc.end;
        continue;
      }
    }

    if (ch === "(" || ch === "[" || ch === "{") {
      if (depth === 0 && ch === "(") {
        args = [];
        current = { start: i + 1, end: i + 1, literals: [] };
        callee = calleeBefore(text, i);
      }
      depth++;
      i++;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) {
        break; // left the enclosing expression
      }
      depth--;
      if (depth === 0 && current && args) {
        current.end = i;
        args.push(current);
        const found = closeGroup();
        if (found) {
          return found;
        }
        args = undefined;
        current = undefined;
      }
      i++;
      continue;
    }
    if (ch === "," && depth === 1 && current && args) {
      current.end = i;
      args.push(current);
      current = { start: i + 1, end: i + 1, literals: [] };
      i++;
      continue;
    }
    if (ch === ";" && depth === 0) {
      break;
    }
    i++;
  }

  return candidate;
}

/** Range of the SQL argument of `query` in `text` (see module comment). */
export function findSqlArgumentRange(text: string, query: SQLCall, index = new LineIndex(text)): LocatedQuery {
  const fromAnalyzer = rangeFromSqlRange(query, index);
  if (fromAnalyzer) {
    return { query, range: fromAnalyzer, exact: true };
  }

  const line = Math.max(0, Math.min(query.line - 1, index.lineCount - 1));
  const startOffset = index.offsetAt(line, query.column);
  const found = query.line >= 1 ? findSqlArgumentOffsets(text, startOffset, query) : undefined;
  if (found) {
    return { query, range: index.rangeOf(found.start, found.end), exact: true };
  }

  // Last resort: the call from its start to the end of its line.
  const lineEnd = index.offsetAt(line, index.lineLength(line));
  const trimmed = trimSpan(text, startOffset, lineEnd);
  const end = trimmed.end > startOffset ? trimmed.end : Math.min(lineEnd, startOffset + 1);
  return { query, range: index.rangeOf(startOffset, end), exact: false };
}

/** Locates every query of a document text. */
export function locateQueries(text: string, queries: readonly SQLCall[]): LocatedQuery[] {
  const index = new LineIndex(text);
  return queries.map((query) => findSqlArgumentRange(text, query, index));
}

const locatedCache = new WeakMap<object, LocatedQuery[]>();

/**
 * locateQueries() memoized on the detection result object (AnalysisCache
 * returns the same object for the same document version).
 */
export function locateQueriesCached(
  detection: { queries: readonly SQLCall[] },
  text: string
): LocatedQuery[] {
  const cached = locatedCache.get(detection);
  if (cached) {
    return cached;
  }
  const located = locateQueries(text, detection.queries);
  locatedCache.set(detection, located);
  return located;
}

export function rangeContains(range: LineRange, line: number, character: number): boolean {
  if (line < range.startLine || line > range.endLine) {
    return false;
  }
  if (line === range.startLine && character < range.startCharacter) {
    return false;
  }
  if (line === range.endLine && character > range.endCharacter) {
    return false;
  }
  return true;
}

export function rangesEqual(a: LineRange, b: LineRange): boolean {
  return (
    a.startLine === b.startLine &&
    a.startCharacter === b.startCharacter &&
    a.endLine === b.endLine &&
    a.endCharacter === b.endCharacter
  );
}

/**
 * The query under the cursor: the one whose SQL argument contains the
 * position; otherwise, among the calls starting on that line, the nearest one
 * that starts at or before the cursor (or the first one on the line).
 */
export function pickQueryAtPosition(
  located: readonly LocatedQuery[],
  line: number,
  character: number
): LocatedQuery | undefined {
  const inside = located.filter((l) => rangeContains(l.range, line, character));
  if (inside.length > 0) {
    // Innermost (latest start) wins for nested calls.
    return inside.reduce((best, l) =>
      l.range.startLine > best.range.startLine ||
      (l.range.startLine === best.range.startLine && l.range.startCharacter > best.range.startCharacter)
        ? l
        : best
    );
  }

  const onLine = located.filter((l) => l.query.line - 1 === line);
  if (onLine.length === 0) {
    return undefined;
  }
  const before = onLine.filter((l) => l.query.column <= character);
  if (before.length === 0) {
    return onLine.reduce((best, l) => (l.query.column < best.query.column ? l : best));
  }
  return before.reduce((best, l) => (l.query.column > best.query.column ? l : best));
}
