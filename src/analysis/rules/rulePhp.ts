import { CONTEXT_LINES, SQLCall } from "../phpAst";

/**
 * Helpers for rules that look at the PHP code around a query
 * (SQLCall.surroundingCode). All of them are linear-time scanners; regexes used
 * on their output have no nested or overlapping quantifiers.
 */

function blank(text: string): string {
  return text.replace(/[^\n]/g, " ");
}

/**
 * Blank PHP comments (//, #, /* *\/) and, when `strings` is set, the contents of
 * single- and double-quoted strings. Length and newlines are preserved.
 */
export function maskPhp(code: string, strings: boolean): string {
  let out = "";
  let i = 0;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];
    if ((ch === "/" && next === "/") || (ch === "#" && next !== "[")) {
      let end = code.indexOf("\n", i);
      if (end === -1) {
        end = n;
      }
      out += blank(code.slice(i, end));
      i = end;
      continue;
    }
    if (ch === "/" && next === "*") {
      const close = code.indexOf("*/", i + 2);
      const end = close === -1 ? n : close + 2;
      out += blank(code.slice(i, end));
      i = end;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < n && code[j] !== ch) {
        j += code[j] === "\\" ? 2 : 1;
      }
      const end = Math.min(j, n);
      const body = code.slice(i + 1, end);
      out += ch + (strings ? blank(body) : body) + (j < n ? ch : "");
      i = j < n ? j + 1 : n;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Every query of a function (or file) reads its source again. Keep the results
 * for the last few sources, so that a large one is read once, not per query.
 */
export function bySource<T>(read: (source: string) => T): (source: string) => T {
  const results = new Map<string, T>();
  return (source) => {
    const result = results.get(source) ?? read(source);
    // Re-inserting keeps the sources in use; the oldest one is dropped.
    results.delete(source);
    results.set(source, result);
    if (results.size > 8) {
      results.delete(results.keys().next().value as string);
    }
    return result;
  };
}

export interface PhpStatement {
  /** Raw statement text (comments blanked, strings kept). */
  code: string;
  /** Same text with string contents blanked as well. */
  bare: string;
  /** Offset of the statement's first non-blank character. */
  start: number;
}

/** Split PHP code into rough statements at ; { } outside strings and comments. */
export function splitPhpStatements(code: string): PhpStatement[] {
  const noComments = maskPhp(code, false);
  const bare = maskPhp(code, true);
  const out: PhpStatement[] = [];
  let start = 0;
  for (let i = 0; i <= bare.length; i++) {
    const ch = bare[i];
    if (i === bare.length || ch === ";" || ch === "{" || ch === "}") {
      if (i > start) {
        const piece = bare.slice(start, i);
        if (piece.trim()) {
          out.push({ code: noComments.slice(start, i), bare: piece, start: start + piece.search(/\S/) });
        }
      }
      start = i + 1;
    }
  }
  return out;
}

/** What of a query is needed to find its call in the PHP code. */
export type CallSite = Pick<SQLCall, "line" | "method" | "wrapper" | "surroundingCode">;

/** Name of the function that the source calls at the place of a query. */
export function calledName(sqlCall: Pick<SQLCall, "method" | "wrapper">): string {
  return (sqlCall.wrapper ?? sqlCall.method ?? "").replace(/\W/g, "");
}

export interface CallContext {
  /** Lines of surroundingCode before the call line (comments blanked). */
  before: string;
  /** The call line itself (comments blanked), or "" when it cannot be located. */
  line: string;
  /** Lines after the call line (comments blanked). */
  after: string;
  /** Offset of the call line in surroundingCode. */
  offset: number;
}

/**
 * Locate the call line inside surroundingCode, which has CONTEXT_LINES lines
 * before it unless the file starts there.
 * If that line does not mention the function the location is treated as unknown.
 */
export function callContext(sqlCall: CallSite): CallContext {
  const code = maskPhp(sqlCall.surroundingCode || "", false);
  const lines = code.split("\n");
  const idx = Math.min(Math.max(sqlCall.line - 1, 0), CONTEXT_LINES);
  if (idx >= lines.length || !lines[idx].includes(calledName(sqlCall))) {
    return { before: code, line: "", after: "", offset: 0 };
  }
  const before = lines.slice(0, idx).join("\n");
  return {
    before,
    line: lines[idx],
    after: lines.slice(idx + 1).join("\n"),
    offset: idx === 0 ? 0 : before.length + 1,
  };
}

/** PHP / SQL ways of opening a transaction. */
export const TRANSACTION_START_RE = new RegExp(
  [
    "\\b(?:beginTransaction|begin_transaction|startTransaction|beginTrans|trans_start|trans_begin|transactional|wrapInTransaction)\\s*\\(",
    "->\\s*begin\\s*\\(",
    "\\btransaction\\s*\\(",
    "\\bSTART\\s+TRANSACTION\\b",
    "[\"']\\s*BEGIN(?:\\s+(?:WORK|TRANSACTION))?\\s*;?\\s*[\"']",
    "\\bautocommit\\s*\\(\\s*(?:false|0)\\s*\\)",
    "\\bautocommit\\s*=\\s*0\\b",
  ].join("|"),
  "i"
);

/** What the PHP code does with the result of a query, as far as surroundingCode shows. */
export interface ResultUsage {
  /** The call, or a variable holding its result, is compared with 0 / 1. */
  comparedWithZeroOrOne: boolean;
}

/** "> 0", "== 0", "!== 0", "<= 0", "< 1", ">= 1" right after an operand. */
const COMPARED_AFTER_RE = /\s*(?:(?:>(?!=)|[!=]==?|<=)\s*0(?![\w.])|(?:<(?![=<>])|>=)\s*1(?![\w.]))/y;
/** "0 <", "0 ==", "0 !==" in front of an operand, possibly cast or wrapped in a call. */
const COMPARED_BEFORE_RE = /(?<![\w.$\]])0\s*(?:<(?![=<>])|[!=]==?)\s*(?:\(\s*\w+\s*\)\s*)?(?:\w+\s*\(\s*){0,2}(?:\$?\w+\s*(?:->|::)\s*){0,4}$/;
/** Longest bracketed group followed after an operand; keeps the scan linear. */
const MAX_GROUP = 400;

/** Index after the bracket closing the one at `open`. */
export function skipBrackets(code: string, open: number, longest = MAX_GROUP): number {
  let depth = 0;
  const limit = Math.min(code.length, open + longest);
  for (let i = open; i < limit; i++) {
    const ch = code[i];
    if (ch === "(" || ch === "[") {
      depth++;
    } else if ((ch === ")" || ch === "]") && --depth === 0) {
      return i + 1;
    }
  }
  return limit;
}

/**
 * Skip what reads from the value ending at `from`: ->method(), ->property,
 * [index] and the rest of a wrapping call such as pg_fetch_result(..., 0).
 */
function skipAccess(code: string, from: number): number {
  const member = /\s*\??->\s*\w*\s*/y;
  const next = /\s*([([),])/y;
  let end = from;
  for (let step = 0; step < 16; step++) {
    member.lastIndex = end;
    if (member.test(code)) {
      end = member.lastIndex;
      continue;
    }
    next.lastIndex = end;
    const ch = next.exec(code)?.[1];
    if (ch === undefined) {
      break;
    }
    const at = next.lastIndex - 1;
    if (ch === ")") {
      end = at + 1;
    } else if (ch === ",") {
      // Further arguments of the wrapping call, up to its ")".
      end = at + 1 + Math.max(0, code.slice(at + 1, at + MAX_GROUP).indexOf(")"));
    } else {
      end = skipBrackets(code, at);
    }
  }
  return end;
}

/** Record how the operand in code[start, end) is used. */
function noteUse(code: string, start: number, end: number, usage: ResultUsage): void {
  COMPARED_AFTER_RE.lastIndex = skipAccess(code, end);
  usage.comparedWithZeroOrOne ||= COMPARED_AFTER_RE.test(code)
    || COMPARED_BEFORE_RE.test(code.slice(Math.max(0, start - 80), start));
}

/** Variables that hold the result, or something fetched from it, after `statement`. */
function trackResults(statement: string, tracked: Set<string>): void {
  const used = [...statement.matchAll(/\$\w+(?:->\w+)*/g)].some(m => tracked.has(m[0].split("->")[0]) || tracked.has(m[0]));
  const bound = used ? /\bbind_result\s*\(([^()]*)\)/.exec(statement) : null;
  for (const name of bound?.[1].match(/\$\w+/g) ?? []) {
    tracked.add(name);
  }
  const assignment = /(\$\w+(?:->\w+)*)\s*=(?![=>])/.exec(statement);
  if (!assignment) {
    return;
  }
  const value = statement.slice(assignment.index + assignment[0].length);
  // A fetch, or a plain (cast) read such as (int) $row[0]; not $total / 10.
  const read = /^\s*(?:(?:\(\s*(?:int|float|bool|string)\s*\)|(?:intval|floatval|current|reset)\s*\()\s*)*(\$\w+)/.exec(value);
  const rest = read ? value.slice(skipAccess(value, read[0].length)).trim() : "";
  if (used && (/fetch|get_result|_result\s*\(/i.test(value) || (read && tracked.has(read[1]) && /^(?:\?\?\s*0)?$/.test(rest)))) {
    tracked.add(assignment[1]);
  } else {
    tracked.delete(assignment[1]);
  }
}

/** The statement holding the call and those after it, as far as surroundingCode shows. */
export function callStatements(sqlCall: CallSite): PhpStatement[] {
  const ctx = callContext(sqlCall);
  const method = calledName(sqlCall);
  if (!ctx.line || !method) {
    return [];
  }
  const callRe = new RegExp(`\\b${method}\\s*\\(`);
  const statementOfCall = (from: number): PhpStatement[] => {
    const statements = splitPhpStatements(sqlCall.surroundingCode.slice(from));
    const lineStart = ctx.offset - from;
    const index = statements.findIndex(s => s.start <= lineStart + ctx.line.length
      && s.start + s.bare.trim().length > lineStart && callRe.test(s.bare));
    return index === -1 ? [] : statements.slice(index);
  };
  // The window can start inside a multi-line string; then read from the call line.
  const statements = statementOfCall(0);
  return statements.length > 0 ? statements : statementOfCall(ctx.offset);
}

/** Follow the result of the call from its statement through the lines below it. */
export function resultUsage(sqlCall: CallSite): ResultUsage {
  const usage: ResultUsage = { comparedWithZeroOrOne: false };
  const statements = callStatements(sqlCall);
  if (statements.length === 0) {
    return usage;
  }

  const statement = statements[0].bare;
  const call = new RegExp(`\\b${calledName(sqlCall)}\\s*\\(`).exec(statement)!;
  // The call itself holds the SQL, which can be long; it is scanned only once.
  noteUse(statement, call.index, skipBrackets(statement, call.index + call[0].length - 1, statement.length), usage);

  const tracked = new Set<string>();
  const target = /(\$\w+(?:->\w+)*)\s*=(?![=>])/.exec(statement.slice(0, call.index));
  if (target) {
    tracked.add(target[1]);
  }
  // Bounded: one very long line can hold thousands of statements.
  for (const later of statements.slice(1, 41)) {
    if (tracked.size === 0) {
      break;
    }
    for (const name of tracked) {
      for (const use of later.bare.matchAll(new RegExp(`\\${name}(?!\\w)`, "g"))) {
        noteUse(later.bare, use.index, use.index + name.length, usage);
      }
    }
    trackResults(later.bare, tracked);
  }
  return usage;
}

/** Code that is an enclosing function's body, when the extractor provides it. */
export function enclosingFunctionCode(sqlCall: SQLCall): string | undefined {
  return sqlCall.enclosingFunctionCode;
}
