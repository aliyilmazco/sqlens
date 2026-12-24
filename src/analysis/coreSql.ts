/**
 * SQL text helpers used by the PHP detector: deciding whether an extracted
 * string looks like a SQL statement, and finding out whether a dynamic part of
 * a rendered query sits inside a quoted SQL string literal.
 */

import { createHashClassifier } from "./sqlText";

/** Statement keywords that are unambiguous at the start of a SQL statement. */
const STRONG_STATEMENT_RE = new RegExp(
  "^(?:select|insert|update|delete|replace|create|drop|alter|truncate|explain|describe"
  + "|with|begin|commit|rollback|savepoint|release\\s+savepoint|start\\s+transaction"
  + "|grant|revoke|rename|lock|unlock|merge|upsert|analyze|optimize|repair|vacuum"
  + "|load\\s+data|handler|prepare|execute|exec|deallocate|declare|listen|notify)\\b",
  "i"
);

/**
 * Keywords that are also common English words; they only count when followed by
 * something that looks like the SQL statement they start.
 */
const WEAK_STATEMENT_RE = new RegExp(
  "^(?:show\\s+(?:full\\s+|global\\s+|session\\s+|extended\\s+)*(?:tables|databases|schemas|columns|fields"
  + "|index|indexes|keys|create|variables|status|processlist|grants|warnings|errors|engines?|triggers|events"
  + "|table|plugins|privileges|procedure|function|master|slave|replica|replicas|binary|open|character"
  + "|collation|profiles?|count|search_path|all|server_version|transaction|time\\s+zone|timezone)\\b"
  + "|set\\s+(?:@|names\\b|session\\b|global\\b|local\\b|transaction\\b|autocommit\\b|search_path\\b"
  + "|role\\b|time\\s+zone\\b|constraints\\b|character\\b|[\\w.`@]+\\s*(?::=|=|\\bto\\b))"
  + "|use\\s+\\S+\\s*;?\\s*$"
  + "|call\\s+[\\w.`]+\\s*\\("
  + "|desc\\s+`?\\w+"
  + "|(?:check|checksum)\\s+table\\b"
  + "|flush\\s+(?:privileges|tables|logs|status|hosts)\\b"
  + "|kill\\s+(?:\\d+|query\\b|connection\\b)"
  + "|copy\\s+[\\w.\"]+)",
  "i"
);

/**
 * Statements recognized by their shape, not only by a first word that is also
 * plain English ("Create your account", "Update available for ..."). A PHP
 * expression may stand for any name.
 */
const STATEMENT_SHAPE_RE = new RegExp(
  "^(?:select\\s(?=[\\s\\S]*\\bfrom\\b|\\s*[\\d@$:'\"{(*`]|\\s*\\w+\\s*\\()"
  + "|insert\\s+(?:\\w+\\s+)?into\\b|replace\\s+into\\b|delete\\s+(?:[\\w.`]+\\s+)?from\\b"
  + "|update\\b[\\s\\S]*\\sset\\b"
  + "|(?:create|drop|alter|truncate|rename|lock|unlock|analyze|optimize|repair)\\s+(?:or\\s+replace\\s+)?"
  + "(?:(?:global|local|temporary|temp|unlogged|unique|fulltext|spatial|materialized)\\s+)*"
  + "(?:table|tables|index|view|database|schema|trigger|procedure|function|sequence)\\b"
  + "|with\\s+(?:recursive\\s+)?[\\w`\"]+\\s*(?:\\([^)]*\\)\\s*)?as\\b"
  + "|merge\\s+into\\b|load\\s+data\\b|start\\s+transaction\\b"
  + "|(?:begin|commit|rollback|vacuum)(?:\\s+(?:work|transaction))?\\s*;?\\s*$"
  + "|(?:release\\s+)?savepoint\\s+\\S+\\s*$|rollback\\s+to\\b"
  + "|(?:grant|revoke)\\b[\\s\\S]*\\son\\s"
  + "|(?:explain|describe)\\s+(?:\\w+\\s+)?(?:select|insert|update|delete|replace)\\b"
  + "|describe\\s+\\S+\\s*;?\\s*$)",
  "i"
);

/** Clause keywords that make a text starting with a dynamic part look like SQL. */
const CLAUSE_RE = /\b(?:from|where|set|into|values|join|order\s+by|group\s+by|limit|having)\b/gi;

/**
 * Strip what may legally precede the first keyword of a statement: whitespace,
 * SQL comments and opening parentheses.
 */
export function stripSqlPrefix(text: string): string {
  let rest = text;
  for (;;) {
    const before = rest;
    rest = rest.replace(/^[\s(]+/, "");
    if (rest.startsWith("--") || rest.startsWith("#")) {
      const end = rest.indexOf("\n");
      rest = end === -1 ? "" : rest.slice(end + 1);
    } else if (rest.startsWith("/*")) {
      const end = rest.indexOf("*/");
      rest = end === -1 ? "" : rest.slice(end + 2);
    }
    if (rest === before) {
      return rest;
    }
  }
}

/** True when `text` starts (after comments/parentheses) with a SQL statement keyword. */
export function looksLikeSqlStatement(text: string): boolean {
  const rest = stripSqlPrefix(text);
  return rest.length > 0 && (STRONG_STATEMENT_RE.test(rest) || WEAK_STATEMENT_RE.test(rest));
}

/** True when `text` is a SQL statement by its shape; stricter than `looksLikeSqlStatement`. */
export function isSqlStatementText(text: string): boolean {
  const rest = stripSqlPrefix(text);
  return rest.length > 0 && (STATEMENT_SHAPE_RE.test(rest) || WEAK_STATEMENT_RE.test(rest));
}

/**
 * True for SQL text whose first token is a dynamic part (for example
 * `$select . " FROM t WHERE ..."`): the literal remainder must contain at least
 * `clauses` clause keywords.
 */
export function looksLikeSqlAfterDynamicStart(literalText: string, clauses = 1): boolean {
  return (literalText.match(CLAUSE_RE)?.length ?? 0) >= clauses;
}

/**
 * A comment from `pos` to the end of the line would take a condition away
 * (`id = 5-- AND owner = 7`) without leaving a parenthesis open.
 */
export function hidesCondition(text: string, pos: number): boolean {
  const newline = text.indexOf("\n", pos);
  const rest = text.slice(pos, newline === -1 ? text.length : newline);
  let depth = 0;
  for (const paren of rest.match(/[()]/g) ?? []) {
    depth += paren === "(" ? 1 : -1;
    if (depth < 0) {
      return false;
    }
  }
  return /\b(?:and|where|having)\b/i.test(rest);
}

export interface TextSpan {
  start: number;
  end: number;
}

type LexMode = "normal" | "single" | "double" | "backtick" | "line" | "block";

/** What a SQL string literal is quoted with; `E'...'` of PostgreSQL has escapes with a backslash, as in MySQL. */
export type LiteralQuote = "'" | "\"" | "E'";

/**
 * For each span (sorted, non-overlapping offsets into `text`), report the quote
 * of the SQL string literal the span starts in, or null when the span is outside
 * a string literal (also inside identifiers quoted with backticks and inside
 * comments). Span contents are opaque: quotes inside them never change the lexer
 * state, because they are PHP source, not SQL.
 */
export function quoteContexts(text: string, spans: readonly TextSpan[]): Array<LiteralQuote | null> {
  const result: Array<LiteralQuote | null> = new Array(spans.length).fill(null);
  const isHashComment = createHashClassifier(text);
  let mode: LexMode = "normal";
  let single: LiteralQuote = "'";
  let i = 0;
  let s = 0;

  const spanStartsAt = (pos: number): boolean => s < spans.length && spans[s].start === pos;

  while (s < spans.length || i < text.length) {
    if (s < spans.length && i >= spans[s].start) {
      result[s] = mode === "single" ? single : mode === "double" ? "\"" : null;
      i = Math.max(i, spans[s].end);
      s++;
      continue;
    }
    if (i >= text.length) {
      break;
    }

    const ch = text[i];
    const next = text[i + 1] ?? "";

    switch (mode) {
      case "single":
      case "double": {
        const quote = mode === "single" ? "'" : "\"";
        if (ch === "\\") {
          // A backslash escapes the next character unless that character
          // belongs to a dynamic part (its value decides what follows).
          i += spanStartsAt(i + 1) ? 1 : 2;
          continue;
        }
        if (ch === quote) {
          if (next === quote && !spanStartsAt(i + 1)) {
            i += 2;
            continue;
          }
          mode = "normal";
        }
        i++;
        continue;
      }
      case "backtick":
        if (ch === "`") {
          mode = "normal";
        }
        i++;
        continue;
      case "line":
        if (ch === "\n") {
          mode = "normal";
        }
        i++;
        continue;
      case "block":
        if (ch === "*" && next === "/") {
          mode = "normal";
          i += 2;
          continue;
        }
        i++;
        continue;
      default:
        break;
    }

    if (ch === "'") {
      if (text.startsWith("'\\'", i) && /\bESCAPE\s*$/i.test(text.slice(Math.max(0, i - 20), i))) {
        i += 3; // LIKE '...' ESCAPE '\': a whole literal, except in MySQL, where it is not valid
        continue;
      }
      mode = "single";
      single = /(?:^|[^\w$])E$/i.test(text.slice(Math.max(0, i - 2), i)) ? "E'" : "'";
    } else if (ch === "\"") {
      mode = "double";
    } else if (ch === "`") {
      mode = "backtick";
    } else if ((ch === "#" && isHashComment(i)) || (ch === "-" && next === "-" && /^(\s|$)/.test(text[i + 2] ?? ""))) {
      mode = "line";
    } else if (ch === "/" && next === "*") {
      mode = "block";
      i += 2;
      continue;
    }
    i++;
  }

  return result;
}
