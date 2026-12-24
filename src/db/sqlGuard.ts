/**
 * Lexical safety checks for SQL that SQLens sends to a live database
 * (query preview and EXPLAIN).
 *
 * This is not a full SQL parser. The tokens of `sqlLexer` are enough to answer
 * the questions that matter before a statement touches a user's database:
 *   - is this exactly one statement?
 *   - what kind of statement is it really (SELECT, DML, DDL ...)?
 *   - does it hide writes (data-modifying CTEs, SELECT ... INTO, locking
 *     clauses, MySQL executable comments, admin functions)?
 *   - does it still contain unresolved PHP placeholders or variables?
 *
 * The drivers add protocol-level and transaction-level protection on top of
 * this (single-statement protocol, READ ONLY transaction, rollback, server-side
 * statement timeout), so a mistake here is not enough to modify data.
 */

import { UnsafeQueryError } from "./errors";
import { findRefusedFunctions } from "./functionPolicy";
import {
  isNamedPlaceholder,
  isPunct,
  isValueQuestionMark,
  lex,
  LexicalMode,
  nextIndex,
  previousIndex,
  SqlDialect,
  Token,
  tokenPositions,
  wordOf,
} from "./sqlLexer";

export { UnsafeQueryError } from "./errors";
export { parameterizeSql } from "./parameterize";
export type { ParameterizedSql, ParameterSlot } from "./parameterize";
export type { SqlDialect } from "./sqlLexer";

export type StatementKind =
  | "select"
  | "insert"
  | "update"
  | "delete"
  | "replace"
  | "merge"
  | "other";

export interface StatementAnalysis {
  /** Main statement kind (for WITH ... it is the kind of the main statement). */
  kind: StatementKind;
  /** First keyword of the statement, upper-cased ("" if none). */
  firstKeyword: string;
  /** Number of non-empty statements separated by top-level semicolons. */
  statementCount: number;
  /** SQL with comments removed and trailing semicolons trimmed. */
  normalized: string;
  /** A LIMIT or FETCH clause exists outside of parentheses. */
  hasTopLevelLimit: boolean;
  /** Where the number of rows of that LIMIT stands in `normalized`, when it is a plain number. */
  limitCount?: { start: number; end: number };
  /** An INTO keyword exists anywhere (SELECT INTO, INTO OUTFILE ...). */
  hasInto: boolean;
  /** FOR UPDATE / FOR SHARE / LOCK IN SHARE MODE ... */
  hasLockingClause: boolean;
  /** MySQL executable comment (slash-star-bang), which runs as code. */
  hasExecutableComment: boolean;
  /** WITH ... containing INSERT / UPDATE / DELETE / MERGE inside a CTE. */
  writesInCte: boolean;
  /** Called functions that can have side effects even in a read-only transaction. */
  dangerousFunctions: string[];
  /** U&"..." (PostgreSQL), which can spell any function name in escapes. */
  hasEscapedIdentifier: boolean;
  /** Control characters, which the servers read in ways of their own. */
  hasControlCharacter: boolean;
  /** Unresolved placeholders or PHP variables (?, :name, $var, %s, [EXPR]). */
  placeholders: string[];
  /** A string, quoted identifier or block comment was never closed. */
  unterminated: boolean;
}

const DML_KINDS: ReadonlySet<StatementKind> = new Set([
  "insert",
  "update",
  "delete",
  "replace",
  "merge",
]);

const KIND_BY_KEYWORD: Record<string, StatementKind> = {
  SELECT: "select",
  INSERT: "insert",
  UPDATE: "update",
  DELETE: "delete",
  REPLACE: "replace",
  MERGE: "merge",
};

const MAX_PLACEHOLDERS_REPORTED = 5;

function findPlaceholders(tokens: readonly Token[], dialect: SqlDialect): string[] {
  const positions = tokenPositions(tokens, dialect);
  const found = new Set<string>();
  for (let i = 0; i < tokens.length && found.size < MAX_PLACEHOLDERS_REPORTED; i++) {
    const token = tokens[i];
    if (token.type !== "punct") {
      continue;
    }
    const next = tokens[i + 1];

    if (isValueQuestionMark(tokens, i, positions[i], dialect)) {
      found.add("?");
    } else if (isNamedPlaceholder(tokens, i, positions[i])) {
      found.add(`:${next.value}`);
    } else if (token.value === "$" && next?.type === "word") {
      found.add(`$${next.value}`);
    } else if (token.value === "$" && dialect === "postgresql" && next?.type === "number") {
      found.add(`$${next.value}`);
    } else if (token.value === "%" && next?.type === "word" && isDirectiveLetter(next.value, positions[i].afterOperand)) {
      found.add(`%${next.value}`);
    } else if (token.value === "[" && next?.type === "word" && next.value === "EXPR") {
      found.add("[EXPR]");
    }
  }
  return Array.from(found);
}

/** `id %d` is "id modulo d"; `%s` is reported even there, as in "WHERE active = 1 %s". */
function isDirectiveLetter(letter: string, afterOperand: boolean): boolean {
  return letter === "s" || (!afterOperand && /^[dfF]$/.test(letter));
}

function countStatements(tokens: readonly Token[]): number {
  let count = 0;
  let hasContent = false;
  for (const token of tokens) {
    if (isPunct(token, ";")) {
      hasContent = false;
    } else if (token.type !== "space" && !hasContent) {
      hasContent = true;
      count++;
    }
  }
  return count;
}

function hasLockingClause(tokens: readonly Token[]): boolean {
  return tokens.some((token, i) => {
    const following = () => wordOf(tokens[nextIndex(tokens, i)]);
    switch (wordOf(token)) {
      case "FOR":
        return ["UPDATE", "SHARE", "NO", "KEY"].includes(following());
      case "LOCK":
        return following() === "IN";
      default:
        return false;
    }
  });
}

/** PostgreSQL reads U&"\0070g_sleep" as pg_sleep. */
function hasEscapedIdentifier(tokens: readonly Token[], dialect: SqlDialect): boolean {
  return (
    dialect === "postgresql" &&
    tokens.some((token, i) => token.type === "ident" && isPunct(tokens[i - 1], "&") && wordOf(tokens[i - 2]) === "U")
  );
}

function hasControlCharacter(tokens: readonly Token[]): boolean {
  return tokens.some((token) =>
    token.type === "punct" ? /[\u0000-\u001f\u007f]/.test(token.value) : token.value.includes("\0")
  );
}

/** The LIMIT / FETCH keyword of the statement itself; `x.limit` is a column. */
function topLevelLimitIndex(tokens: readonly Token[]): number {
  return tokens.findIndex(
    (token, i) =>
      token.depth === 0 &&
      ["LIMIT", "FETCH"].includes(wordOf(token)) &&
      !isPunct(tokens[previousIndex(tokens, i)], ".")
  );
}

/** Index of the row count in `LIMIT n`, `LIMIT offset, n` or `LIMIT n OFFSET m` at the end of a statement. */
function limitCountIndex(tokens: readonly Token[], limit: number): number {
  const first = nextIndex(tokens, limit);
  const separator = nextIndex(tokens, first);
  const second = nextIndex(tokens, separator);
  if (wordOf(tokens[limit]) !== "LIMIT" || tokens[first]?.type !== "number") {
    return -1;
  }
  if (separator === -1) {
    return first;
  }
  if (tokens[second]?.type !== "number" || nextIndex(tokens, second) !== -1) {
    return -1;
  }
  if (isPunct(tokens[separator], ",")) {
    return second;
  }
  return wordOf(tokens[separator]) === "OFFSET" ? first : -1;
}

/** Without leading and trailing whitespace and without trailing semicolons. */
function trimStatement(tokens: readonly Token[]): Token[] {
  let start = 0;
  let end = tokens.length;
  while (tokens[start]?.type === "space") {
    start++;
  }
  while (end > start && (tokens[end - 1].type === "space" || isPunct(tokens[end - 1], ";"))) {
    end--;
  }
  return tokens.slice(start, end);
}

export function analyzeStatement(sql: string, dialect: SqlDialect, mode?: LexicalMode): StatementAnalysis {
  const lexed = lex(sql ?? "", dialect, { mode });
  const tokens = trimStatement(lexed.tokens);
  const words = tokens.filter((token) => token.type === "word");

  const firstKeyword = wordOf(words[0]);
  let kind: StatementKind = KIND_BY_KEYWORD[firstKeyword] ?? "other";
  let writesInCte = false;
  if (firstKeyword === "WITH") {
    // The main statement is the first SELECT/DML keyword outside parentheses.
    const main = words.find((word) => word.depth === 0 && KIND_BY_KEYWORD[wordOf(word)] !== undefined);
    kind = KIND_BY_KEYWORD[wordOf(main)] ?? "other";
    writesInCte = words.some(
      (word) => word.depth > 0 && ["INSERT", "UPDATE", "DELETE", "MERGE"].includes(wordOf(word))
    );
  }

  const limit = topLevelLimitIndex(tokens);
  const count = limit === -1 ? -1 : limitCountIndex(tokens, limit);
  const offset = (index: number) => tokens.slice(0, index).reduce((length, token) => length + token.value.length, 0);

  return {
    kind,
    firstKeyword,
    statementCount: countStatements(tokens),
    // Comments are already gone; whitespace is collapsed.
    normalized: tokens.map((token) => token.value).join(""),
    hasTopLevelLimit: limit !== -1,
    ...(count !== -1 ? { limitCount: { start: offset(count), end: offset(count + 1) } } : {}),
    hasInto: words.some((word) => wordOf(word) === "INTO"),
    hasLockingClause: hasLockingClause(tokens),
    hasExecutableComment: lexed.hasExecutableComment,
    writesInCte,
    dangerousFunctions: findRefusedFunctions(tokens, dialect),
    hasEscapedIdentifier: hasEscapedIdentifier(tokens, dialect),
    hasControlCharacter: hasControlCharacter(tokens),
    placeholders: findPlaceholders(tokens, dialect),
    unterminated: lexed.unterminated,
  };
}

export interface GuardOptions {
  /**
   * Number of values that will be sent as bound parameters. When > 0, the
   * driver's own parameter markers (`?` for MySQL, `$1..$n` for PostgreSQL)
   * are allowed; every other placeholder is still rejected.
   */
  boundParameters?: number;
  /** How the connected server reads string literals; the server's defaults when unknown. */
  lexicalMode?: LexicalMode;
}

function isDriverParameter(placeholder: string, dialect: SqlDialect): boolean {
  return dialect === "mysql" ? placeholder === "?" : /^\$\d+$/.test(placeholder);
}

function assertCommon(
  analysis: StatementAnalysis,
  action: string,
  dialect: SqlDialect,
  options: GuardOptions = {}
): void {
  if (analysis.unterminated) {
    throw new UnsafeQueryError(
      `Cannot ${action}: the SQL has an unterminated string, identifier or comment.`
    );
  }
  if (analysis.statementCount === 0) {
    throw new UnsafeQueryError(`Cannot ${action}: no SQL statement found.`);
  }
  if (analysis.statementCount > 1) {
    throw new UnsafeQueryError(
      `Cannot ${action}: the SQL contains ${analysis.statementCount} statements. Only a single statement is allowed.`
    );
  }
  if (analysis.hasControlCharacter) {
    throw new UnsafeQueryError(`Cannot ${action}: the SQL contains control characters.`);
  }
  if (analysis.hasEscapedIdentifier) {
    throw new UnsafeQueryError(`Cannot ${action}: identifiers with Unicode escapes (U&"...") are not allowed.`);
  }
  if (analysis.hasExecutableComment) {
    throw new UnsafeQueryError(
      `Cannot ${action}: MySQL executable comments (/*! ... */) are not allowed.`
    );
  }
  const unresolved = (options.boundParameters ?? 0) > 0
    ? analysis.placeholders.filter((p) => !isDriverParameter(p, dialect))
    : analysis.placeholders;
  if (unresolved.length > 0) {
    throw new UnsafeQueryError(
      `Cannot ${action}: the SQL still contains placeholders or PHP variables (${unresolved.join(", ")}). ` +
        "Their values must be supplied as parameters."
    );
  }
  if (analysis.dangerousFunctions.length > 0) {
    throw new UnsafeQueryError(
      `Cannot ${action}: the SQL calls functions that can have side effects (${analysis.dangerousFunctions.join(", ")}).`
    );
  }
}

/**
 * Throws unless the statement is a single, side-effect-free SELECT that is safe
 * to execute for a preview. Returns the analysis for further use.
 */
export function assertPreviewable(
  sql: string,
  dialect: SqlDialect,
  options: GuardOptions = {}
): StatementAnalysis {
  const analysis = analyzeStatement(sql, dialect, options.lexicalMode);
  assertCommon(analysis, "preview this query", dialect, options);

  if (analysis.kind !== "select") {
    throw new UnsafeQueryError(
      `Only SELECT queries can be previewed (this is ${analysis.firstKeyword || "not a SELECT"}).`
    );
  }
  if (analysis.writesInCte) {
    throw new UnsafeQueryError(
      "Cannot preview this query: it contains a data-modifying CTE (INSERT/UPDATE/DELETE inside WITH)."
    );
  }
  if (analysis.hasInto) {
    throw new UnsafeQueryError(
      "Cannot preview this query: SELECT ... INTO writes data (table, file or variables)."
    );
  }
  if (analysis.hasLockingClause) {
    throw new UnsafeQueryError(
      "Cannot preview this query: locking clauses (FOR UPDATE / FOR SHARE / LOCK IN SHARE MODE) are not allowed."
    );
  }
  return analysis;
}

/**
 * Throws unless the statement may be passed to plain EXPLAIN (never ANALYZE).
 * A SELECT that only reads is always allowed; INSERT/UPDATE/DELETE/REPLACE/MERGE,
 * also inside WITH, and SELECT ... INTO only when `allowNonSelect` is true. EXPLAIN without ANALYZE never executes the statement.
 */
export function assertExplainable(
  sql: string,
  dialect: SqlDialect,
  allowNonSelect: boolean,
  options: GuardOptions = {}
): StatementAnalysis {
  const analysis = analyzeStatement(sql, dialect, options.lexicalMode);
  assertCommon(analysis, "explain this query", dialect, options);

  if (analysis.kind === "select") {
    if (!allowNonSelect && (analysis.writesInCte || analysis.hasInto)) {
      throw new UnsafeQueryError(
        "EXPLAIN for a SELECT that writes (INSERT/UPDATE/DELETE inside WITH, or SELECT ... INTO) is disabled. " +
          "Enable \"sqlens.preview.allowNonSelect\" to explain write statements (they are never executed)."
      );
    }
    return analysis;
  }
  if (DML_KINDS.has(analysis.kind)) {
    if (!allowNonSelect) {
      throw new UnsafeQueryError(
        `EXPLAIN for ${analysis.kind.toUpperCase()} statements is disabled. ` +
          "Enable \"sqlens.preview.allowNonSelect\" to explain write statements (they are never executed)."
      );
    }
    return analysis;
  }
  throw new UnsafeQueryError(
    `EXPLAIN is only supported for SELECT and DML statements (this is ${analysis.firstKeyword || "unknown"}).`
  );
}

/** Caps the statement at `maxRows`: lowers a larger LIMIT, or adds one when there is none. */
export function applyRowLimit(analysis: StatementAnalysis, maxRows: number): string {
  const limit = Math.max(1, Math.floor(maxRows));
  const { normalized, limitCount } = analysis;
  if (limitCount) {
    const { start, end } = limitCount;
    return BigInt(normalized.slice(start, end)) > BigInt(limit)
      ? `${normalized.slice(0, start)}${limit}${normalized.slice(end)}`
      : normalized;
  }
  // FETCH FIRST or LIMIT with a parameter: left alone, the driver stops reading.
  return analysis.hasTopLevelLimit ? normalized : `${normalized} LIMIT ${limit}`;
}
