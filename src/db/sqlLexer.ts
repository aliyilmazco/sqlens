/**
 * Tokenizer behind the safety checks and the parameter binding. It knows just
 * enough SQL (comments, literals, quoted identifiers, dollar quotes, nesting)
 * to see a statement the way the server's own lexer does. Where the two could
 * disagree the difference matters: text the server runs as code must never be
 * hidden inside something this lexer takes for a string or a comment.
 */

export type SqlDialect = "mysql" | "postgresql";

/** Server settings that decide where a string ends. */
export interface LexicalMode {
  /** A backslash escapes the next character in a plain '...' literal. */
  backslashEscapes: boolean;
  /** "..." is an identifier, not a string. */
  doubleQuotedIdentifiers: boolean;
}

export function defaultLexicalMode(dialect: SqlDialect): LexicalMode {
  return dialect === "mysql"
    ? { backslashEscapes: true, doubleQuotedIdentifiers: false }
    : { backslashEscapes: false, doubleQuotedIdentifiers: true };
}

/** The mode for a MySQL session with this `@@SESSION.sql_mode`. */
export function mysqlLexicalMode(sqlMode: string): LexicalMode {
  const modes = sqlMode.toUpperCase().split(",").map((mode) => mode.trim());
  return {
    backslashEscapes: !modes.includes("NO_BACKSLASH_ESCAPES"),
    doubleQuotedIdentifiers: modes.includes("ANSI_QUOTES"),
  };
}

/** The mode for a PostgreSQL session with this `standard_conforming_strings`. */
export function postgresLexicalMode(standardConformingStrings: string): LexicalMode {
  return {
    backslashEscapes: standardConformingStrings.trim().toLowerCase() !== "on",
    doubleQuotedIdentifiers: true,
  };
}

/** "php" is a PHP expression or [EXPR] marker, "format" a printf directive; both only with `template`. */
export type TokenType = "word" | "string" | "ident" | "number" | "punct" | "space" | "php" | "format";

export interface Token {
  type: TokenType;
  value: string;
  depth: number;
  /** PHP expressions and [EXPR] markers inside a quoted token (only with `template`). */
  embedded?: string[];
}

export interface LexOptions {
  mode?: LexicalMode;
  /**
   * The text comes from PHP source: recognize PHP expressions as the analyzer
   * renders them (`$id`, `$user->id`, `$row['k']`, `{$expr}`, `[EXPR]`) and
   * printf / wpdb directives.
   */
  template?: boolean;
}

export interface LexResult {
  tokens: Token[];
  hasExecutableComment: boolean;
  unterminated: boolean;
}

/** `%1$s` is a printf directive, not a variable called `$s`. */
const PHP_EXPRESSION =
  /\[EXPR\]|\{\$[^{}]*\}|(?<!%\d{1,3})\$[A-Za-z_][A-Za-z0-9_]*(?:->[A-Za-z_][A-Za-z0-9_]*|\[[^\]\s]*\])*(?![A-Za-z0-9_])/y;
const PRINTF_DIRECTIVE = /%%|%(?:\d+\$)?[-+0]*\d*(?:\.\d+)?[sdfFi](?![A-Za-z0-9_])/y;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/y;
/** PostgreSQL joins literals that are separated by a line break and keeps their escape rules. */
const LITERAL_CONTINUATION = /[ \t\f\v]*[\r\n][ \t\f\v\r\n]*'/y;

const SPACE = /[ \t\n\v\f\r]+/y;
const WORD = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*/y;
/** In PHP text a `$` inside a word starts a variable. */
const TEMPLATE_WORD = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*/y;
const NUMBER = /\d+/y;

function matchAt(pattern: RegExp, text: string, index: number): string | undefined {
  pattern.lastIndex = index;
  return pattern.exec(text)?.[0];
}

interface QuotedText {
  end: number;
  closed: boolean;
  embedded: string[];
}

function readQuoted(
  sql: string,
  start: number,
  quote: string,
  backslashEscapes: boolean,
  template: boolean
): QuotedText {
  const embedded: string[] = [];
  let i = start + 1;
  while (i < sql.length) {
    const ch = sql[i];
    if (template && (ch === "$" || ch === "{" || ch === "[")) {
      // An expression may contain quotes: '{$row['k']}'.
      const expression = matchAt(PHP_EXPRESSION, sql, i);
      if (expression) {
        embedded.push(expression);
        i += expression.length;
        continue;
      }
    }
    if (backslashEscapes && ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return { end: i + 1, closed: true, embedded };
    }
    i++;
  }
  return { end: sql.length, closed: false, embedded };
}

/** A '...' literal including its PostgreSQL continuation lines. */
function readLiteral(
  sql: string,
  start: number,
  dialect: SqlDialect,
  backslashEscapes: boolean,
  template: boolean
): QuotedText {
  const literal = readQuoted(sql, start, "'", backslashEscapes, template);
  while (dialect === "postgresql" && literal.closed) {
    const gap = matchAt(LITERAL_CONTINUATION, sql, literal.end);
    if (!gap) {
      break;
    }
    const next = readQuoted(sql, literal.end + gap.length - 1, "'", backslashEscapes, template);
    literal.end = next.end;
    literal.closed = next.closed;
    literal.embedded.push(...next.embedded);
  }
  return literal;
}

function isLineComment(sql: string, i: number, dialect: SqlDialect): boolean {
  if (sql[i] === "#") {
    return dialect === "mysql";
  }
  // MySQL needs whitespace (or the end) after "--".
  return sql.startsWith("--", i) && (dialect === "postgresql" || /^[ \t\n\v\f\r]?$/.test(sql[i + 2] ?? ""));
}

function lineCommentEnd(sql: string, start: number, dialect: SqlDialect): number {
  const lineBreak = dialect === "postgresql" ? /[\r\n]/g : /\n/g;
  lineBreak.lastIndex = start;
  const match = lineBreak.exec(sql);
  return match ? match.index + 1 : sql.length;
}

/** End of a block comment (nested in PostgreSQL, flat in MySQL). */
function blockCommentEnd(sql: string, start: number, dialect: SqlDialect): { end: number; closed: boolean } {
  let level = 1;
  let i = start + 2;
  while (i < sql.length) {
    if (sql.startsWith("*/", i)) {
      i += 2;
      if (--level === 0) {
        return { end: i, closed: true };
      }
    } else if (dialect === "postgresql" && sql.startsWith("/*", i)) {
      level++;
      i += 2;
    } else {
      i++;
    }
  }
  return { end: sql.length, closed: false };
}

export function lex(sql: string, dialect: SqlDialect, options: LexOptions = {}): LexResult {
  const mode = options.mode ?? defaultLexicalMode(dialect);
  const template = options.template === true;
  const tokens: Token[] = [];
  let depth = 0;
  let hasExecutableComment = false;
  let unterminated = false;
  let i = 0;

  const push = (type: TokenType, value: string, embedded?: string[]) => {
    tokens.push({ type, value, depth, ...(embedded?.length ? { embedded } : {}) });
    i += value.length;
  };
  const pushQuoted = (type: TokenType, quoted: QuotedText) => {
    unterminated ||= !quoted.closed;
    push(type, sql.slice(i, quoted.end), quoted.embedded);
  };
  const skipAsSpace = (end: number) => {
    tokens.push({ type: "space", value: " ", depth });
    i = end;
  };

  while (i < sql.length) {
    const ch = sql[i];

    if (isLineComment(sql, i, dialect)) {
      skipAsSpace(lineCommentEnd(sql, i, dialect));
      continue;
    }
    if (sql.startsWith("/*", i)) {
      // "/*!" runs on MySQL and MariaDB, "/*M!" on MariaDB only.
      hasExecutableComment ||= dialect === "mysql" && /^M?!/.test(sql.slice(i + 2, i + 4));
      const comment = blockCommentEnd(sql, i, dialect);
      unterminated ||= !comment.closed;
      skipAsSpace(comment.end);
      continue;
    }
    const space = matchAt(SPACE, sql, i);
    if (space) {
      skipAsSpace(i + space.length);
      continue;
    }

    if (dialect === "postgresql" && (ch === "E" || ch === "e") && sql[i + 1] === "'") {
      pushQuoted("string", readLiteral(sql, i + 1, dialect, true, template));
      continue;
    }
    if (ch === "'") {
      pushQuoted("string", readLiteral(sql, i, dialect, mode.backslashEscapes, template));
      continue;
    }
    if (ch === '"') {
      const type = mode.doubleQuotedIdentifiers ? "ident" : "string";
      const escapes = type === "string" && mode.backslashEscapes;
      pushQuoted(type, readQuoted(sql, i, '"', escapes, template));
      continue;
    }
    if (ch === "`" && dialect === "mysql") {
      pushQuoted("ident", readQuoted(sql, i, "`", false, template));
      continue;
    }

    if (ch === "$" && dialect === "postgresql") {
      const tag = matchAt(DOLLAR_TAG, sql, i);
      const close = tag ? sql.indexOf(tag, i + tag.length) : -1;
      if (tag && close !== -1) {
        const body = sql.slice(i + tag.length, close);
        const embedded = template ? body.match(new RegExp(PHP_EXPRESSION.source, "g")) : null;
        push("string", sql.slice(i, close + tag.length), embedded ?? undefined);
        continue;
      }
      if (tag && !template) {
        unterminated = true;
        push("string", sql.slice(i));
        continue;
      }
    }

    if (template) {
      const expression = matchAt(PHP_EXPRESSION, sql, i);
      if (expression) {
        push("php", expression);
        continue;
      }
      const directive = matchAt(PRINTF_DIRECTIVE, sql, i);
      if (directive) {
        push("format", directive);
        continue;
      }
    }

    const word = matchAt(template ? TEMPLATE_WORD : WORD, sql, i);
    if (word) {
      push("word", word);
      continue;
    }
    const number = matchAt(NUMBER, sql, i);
    if (number) {
      push("number", number);
      continue;
    }

    if (ch === ")") {
      depth = Math.max(0, depth - 1);
    }
    push("punct", ch);
    if (ch === "(") {
      depth++;
    }
  }

  return { tokens, hasExecutableComment, unterminated };
}

/** Index of the closest token that is not whitespace, or -1. */
export function previousIndex(tokens: readonly Token[], index: number): number {
  let i = index - 1;
  while (i >= 0 && tokens[i].type === "space") {
    i--;
  }
  return i;
}

/** Index of the next token that is not whitespace, or -1. */
export function nextIndex(tokens: readonly Token[], index: number): number {
  for (let i = index + 1; i < tokens.length; i++) {
    if (tokens[i].type !== "space") {
      return i;
    }
  }
  return -1;
}

export function isPunct(token: Token | undefined, value: string): boolean {
  return token?.type === "punct" && token.value === value;
}

/** Upper-cased keyword text, or "" for anything that is not a bare word. */
export function wordOf(token: Token | undefined): string {
  return token?.type === "word" ? token.value.toUpperCase() : "";
}

/** Keywords that are followed by an operand or a clause, so they never end an operand themselves. */
const NON_OPERAND_WORDS = new Set(
  (
    "ALL AND ANY ARRAY AS ASC BETWEEN BINARY BOTH BY CASE COLLATE CROSS DELETE DESC DISTINCT DIV ELSE ESCAPE EXCEPT " +
    "EXISTS FETCH FIRST FOR FROM FULL GROUP HAVING ILIKE IN INNER INSERT INTERSECT INTERVAL INTO IS JOIN LEADING " +
    "LEFT LIKE LIMIT MOD NATURAL NEXT NOT OFFSET ON OR ORDER OUTER REGEXP REPLACE RETURNING RIGHT RLIKE SELECT " +
    "SEPARATOR SET SIMILAR SOME SYMMETRIC TABLE THEN TO TRAILING UNION UPDATE USING VALUE VALUES WHEN WHERE WITH XOR ZONE"
  ).split(" ")
);

export function isNonOperandWord(token: Token | undefined): boolean {
  return NON_OPERAND_WORDS.has(wordOf(token));
}

/** Facts about the text left of a token, needed to tell operators from placeholders. */
export interface TokenPosition {
  /** An operand (a column, a value, a closing bracket) stands before it, so an operator must follow. */
  afterOperand: boolean;
  /** Inside [ ... ]. */
  inBrackets: boolean;
}

/**
 * One position per token. It tells PostgreSQL's `meta ? 'key'` from the
 * placeholder in `id = ?`, the slice `[lo:hi]` from `:hi`, and `id %d` (modulo)
 * from the directive in `id = %d`.
 */
export function tokenPositions(tokens: readonly Token[], dialect: SqlDialect): TokenPosition[] {
  const positions: TokenPosition[] = [];
  let afterOperand = false;
  let brackets = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const position: TokenPosition = { afterOperand, inBrackets: brackets > 0 };
    positions.push(position);
    if (token.type === "space") {
      continue;
    }
    if (token.type === "word") {
      afterOperand = !isNonOperandWord(token);
    } else if (token.type === "format") {
      // As a directive it is a value, as a modulo it includes the right operand.
      afterOperand = true;
    } else if (token.type === "punct") {
      afterOperand =
        token.value === ")" || token.value === "]" || isValueQuestionMark(tokens, i, position, dialect);
      brackets = Math.max(0, brackets + (token.value === "[" ? 1 : 0) - (token.value === "]" ? 1 : 0));
    } else {
      afterOperand = true;
    }
  }
  return positions;
}

/** `?|`, `?&`, `@?` and PDO's escaped `??`: operators whatever stands around them. */
function isQuestionOperator(tokens: readonly Token[], i: number): boolean {
  const next = tokens[i + 1];
  const concatenation = isPunct(next, "|") && isPunct(tokens[i + 2], "|");
  return (
    isPunct(next, "?") ||
    isPunct(tokens[i - 1], "?") ||
    isPunct(tokens[i - 1], "@") ||
    isPunct(next, "&") ||
    (isPunct(next, "|") && !concatenation)
  );
}

/** True for a `?` that stands for a value, false for PostgreSQL's `?` operators. */
export function isValueQuestionMark(
  tokens: readonly Token[],
  i: number,
  position: TokenPosition,
  dialect: SqlDialect
): boolean {
  if (!isPunct(tokens[i], "?")) {
    return false;
  }
  return dialect === "mysql" || (!position.afterOperand && !isQuestionOperator(tokens, i));
}

/** True for the `:` of a named placeholder, false for casts and array slices. */
export function isNamedPlaceholder(tokens: readonly Token[], i: number, position: TokenPosition): boolean {
  return (
    isPunct(tokens[i], ":") &&
    tokens[i + 1]?.type === "word" &&
    !isPunct(tokens[i - 1], ":") &&
    !(position.inBrackets && position.afterOperand)
  );
}
