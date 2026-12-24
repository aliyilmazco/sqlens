/**
 * SQL rewrites offered as quick fixes / refactors. Pure functions (no VS Code
 * dependency) that return small edits on the SQL text, so the provider can map
 * them back into the PHP literal.
 *
 * Rules:
 *  - tokens are located on maskSqlLiterals() output, so nothing inside a SQL
 *    string literal or comment is ever edited;
 *  - a fix that would delete a comment is not offered;
 *  - a fix is only offered when its preconditions are proven, otherwise none;
 *  - only semantics-preserving fixes are `isPreferred`. Rewrites that can
 *    change results (UNION ALL, EXISTS) are non-preferred refactors and say so.
 */
import { SQLCall } from "../analysis/phpAst";
import { findNullComparisons } from "../analysis/rules/correctnessRules";
import { ResultSite, onlyTestsForRows } from "../analysis/rules/emptinessUses";
import { replaceableUnions, sqlView } from "../analysis/rules/ruleSql";
import { maskSqlComments, maskSqlLiterals } from "../analysis/sqlText";
import { applyTextEdits, TextEdit } from "../utils/phpLiteral";

export type QuickFixKind = "quickfix" | "refactor";

export type SqlEdit = TextEdit;

export interface QuickFix {
  title: string;
  /** The SQL after applying `edits`. */
  newText: string;
  /** Edits on the SQL text (offsets into the SQL passed to computeQuickFixes). */
  edits: SqlEdit[];
  kind: QuickFixKind;
  isPreferred: boolean;
}

/** The PHP side of the query, for fixes that depend on how its result is used. */
export type QueryContext = Pick<SQLCall, "framework"> & ResultSite;

/**
 * Compute fixes for a SQL string and rule type.
 * Pure function: testable without the VS Code runtime.
 */
export function computeQuickFixes(sql: string, ruleType: string, call?: QueryContext): QuickFix[] {
  switch (ruleType) {
    case "NULL_COMPARISON":
      return fixNullComparison(sql);
    case "UNION_VS_UNION_ALL":
      return fixUnionAll(sql);
    case "REDUNDANT_DISTINCT":
      return fixRedundantDistinct(sql);
    case "COUNT_FOR_EXISTS":
      return call && !canReturnExists(call) ? [] : fixCountForExists(sql);
    default:
      return [];
  }
}

function makeFix(
  sql: string,
  title: string,
  edits: SqlEdit[],
  kind: QuickFixKind,
  isPreferred: boolean
): QuickFix[] {
  const code = maskSqlComments(sql);
  if (edits.length === 0 || edits.some(e => sql.slice(e.start, e.end) !== code.slice(e.start, e.end))) {
    return [];
  }
  return [{ title, newText: applyTextEdits(sql, edits), edits, kind, isPreferred }];
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

type TokenKind = "word" | "string" | "ident" | "number" | "op";

interface Token {
  value: string;
  upper: string;
  kind: TokenKind;
  start: number;
  end: number;
  /** Parenthesis depth the token sits at (a "(" has the depth outside it). */
  depth: number;
}

// Masked text: string literals are quotes around blanks, comments are blanks.
const TOKEN_RE =
  /'[^']*'?|"[^"]*"?|`[^`]*`?|[A-Za-z_][A-Za-z0-9_$]*|\d+(?:\.\d+)?|<=>|<>|!=|<=|>=|:=|::|\S/g;

function tokenize(sql: string): Token[] {
  const masked = maskSqlLiterals(sql);
  const tokens: Token[] = [];
  let depth = 0;
  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(masked)) !== null) {
    const raw = match[0];
    const start = match.index;
    const end = start + raw.length;
    const first = raw[0];
    let kind: TokenKind;
    if (first === "'" || first === '"') {
      kind = "string";
    } else if (first === "`") {
      kind = "ident";
    } else if (/[A-Za-z_]/.test(first)) {
      // "m.from" is a column, not the FROM clause.
      kind = tokens[tokens.length - 1]?.value === "." ? "ident" : "word";
    } else if (/\d/.test(first)) {
      kind = "number";
    } else {
      kind = "op";
    }
    if (raw === ")") {
      depth = Math.max(0, depth - 1);
    }
    // Keep the original text (masking only blanks string/comment contents).
    const value = sql.slice(start, end);
    tokens.push({ value, upper: value.toUpperCase(), kind, start, end, depth });
    if (raw === "(") {
      depth++;
    }
  }
  return tokens;
}

function isWord(token: Token | undefined, ...words: string[]): boolean {
  return token !== undefined && token.kind === "word" && words.includes(token.upper);
}

function isLowerCase(text: string): boolean {
  return text === text.toLowerCase() && text !== text.toUpperCase();
}

function matchCase(text: string, sample: string): string {
  return isLowerCase(sample) ? text.toLowerCase() : text;
}

// ---------------------------------------------------------------------------
// NULL_COMPARISON: `x = NULL` -> `x IS NULL`, `x != NULL` / `x <> NULL` -> `x IS NOT NULL`
// Only inside predicates (WHERE / ON / HAVING / WHEN), never in SET or select lists.
// ---------------------------------------------------------------------------

const CLAUSE_STATES = new Map<string, string>([
  ["SELECT", "select"],
  ["FROM", "from"],
  ["JOIN", "from"],
  ["WHERE", "where"],
  ["ON", "on"],
  ["HAVING", "having"],
  ["WHEN", "when"],
  ["THEN", "then"],
  ["ELSE", "else"],
  ["SET", "set"],
  ["VALUES", "values"],
  ["VALUE", "values"],
  ["UPDATE", "update"],
  ["GROUP", "group"],
  ["ORDER", "order"],
  ["LIMIT", "limit"],
  ["USING", "using"],
  ["INTO", "into"],
  ["RETURNING", "returning"],
  ["WINDOW", "window"],
  ["PARTITION", "partition"],
]);

const PREDICATE_STATES = new Set(["where", "on", "having", "when"]);

/** Tokens that may follow `NULL` when it is a complete comparison operand. */
const NULL_FOLLOWERS = new Set([
  "AND", "OR", "XOR", "THEN", "ELSE", "END", "WHEN", "ORDER", "GROUP", "HAVING",
  "LIMIT", "OFFSET", "UNION", "INTERSECT", "EXCEPT", "FOR", "WINDOW", "RETURNING",
  "LOCK", "JOIN", "INNER", "LEFT", "RIGHT", "CROSS", "NATURAL", "FULL",
  "STRAIGHT_JOIN", "WHERE", "ON", "USING", "FETCH",
]);

function fixNullComparison(sql: string): QuickFix[] {
  const tokens = tokenize(sql);
  const edits: SqlEdit[] = [];
  const stack: Array<{ state: string; kind: "paren" | "case" }> = [];
  let state = "";
  // Only what the rule reports: an assignment can follow a WHERE (SQL Server, MERGE).
  const comparisons = new Set(findNullComparisons(sql).map(c => c.start));

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];

    if (token.value === "(") {
      stack.push({ state, kind: "paren" });
      continue;
    }
    if (token.value === ")") {
      while (stack.length > 0 && stack[stack.length - 1].kind !== "paren") {
        stack.pop();
      }
      state = stack.pop()?.state ?? state;
      continue;
    }
    if (token.kind === "word") {
      if (token.upper === "CASE") {
        stack.push({ state, kind: "case" });
        state = "case";
      } else if (token.upper === "END" && stack.length > 0 && stack[stack.length - 1].kind === "case") {
        state = stack.pop()!.state;
      } else {
        state = CLAUSE_STATES.get(token.upper) ?? state;
      }
      continue;
    }

    if (token.value !== "=" && token.value !== "!=" && token.value !== "<>") {
      continue;
    }
    if (!PREDICATE_STATES.has(state) || !comparisons.has(token.start)) {
      continue;
    }
    const operand = tokens[i + 1];
    if (!isWord(operand, "NULL")) {
      continue;
    }
    const follower = tokens[i + 2];
    const endsOperand =
      follower === undefined ||
      follower.value === ")" ||
      follower.value === ";" ||
      follower.value === "," ||
      (follower.kind === "word" && NULL_FOLLOWERS.has(follower.upper));
    if (!endsOperand) {
      continue; // e.g. `= NULL::int` or `= NULL + 1`
    }

    let text = token.value === "=" ? "IS NULL" : "IS NOT NULL";
    text = matchCase(text, operand.value);
    const before = token.start > 0 ? sql[token.start - 1] : "";
    if (before !== "" && !/[\s(]/.test(before)) {
      text = " " + text;
    }
    edits.push({ start: token.start, end: operand.end, text });
    i++;
  }

  return makeFix(sql, "Use IS NULL / IS NOT NULL for NULL comparisons", edits, "quickfix", false);
}

// ---------------------------------------------------------------------------
// UNION_VS_UNION_ALL: refactor, can change results (duplicates are kept).
// ---------------------------------------------------------------------------

function fixUnionAll(sql: string): QuickFix[] {
  const view = sqlView(sql);
  const edits: SqlEdit[] = replaceableUnions(view).map((i) => {
    const union = view.tokens[i];
    return { start: union.end, end: union.end, text: matchCase(" ALL", union.text) };
  });
  return makeFix(
    sql,
    "Use UNION ALL (keeps duplicate rows: results change if the branches overlap)",
    edits,
    "refactor",
    false
  );
}

// ---------------------------------------------------------------------------
// REDUNDANT_DISTINCT: remove DISTINCT only when every GROUP BY key is in the
// select list (then each output row is already unique).
// ---------------------------------------------------------------------------

const GROUP_BY_TERMINATORS = new Set([
  "HAVING", "ORDER", "LIMIT", "WINDOW", "FOR", "INTO", "LOCK", "OFFSET", "FETCH", "QUALIFY",
]);

function splitTopLevel(tokens: Token[], depth: number): Token[][] {
  const parts: Token[][] = [];
  let current: Token[] = [];
  for (const token of tokens) {
    if (token.value === "," && token.depth === depth) {
      parts.push(current);
      current = [];
    } else {
      current.push(token);
    }
  }
  parts.push(current);
  return parts;
}

function normalizeExpression(text: string): string {
  const compact = text.replace(/`/g, "").replace(/\s+/g, "");
  // Quoted identifiers / strings are case-sensitive; compare those exactly.
  return /['"]/.test(compact) ? compact : compact.toLowerCase();
}

function textOf(sql: string, tokens: Token[]): string {
  return tokens.length === 0 ? "" : sql.slice(tokens[0].start, tokens[tokens.length - 1].end);
}

interface SelectItem {
  expression: string;
  alias?: string;
}

/**
 * The alias a GROUP BY key may refer to. "DATE(at) AS at ... GROUP BY at" groups
 * by the column, not by the alias, so an alias the expression reads is no key;
 * "u.dept AS dept" is the column itself.
 */
function keyAlias(tokens: Token[], alias: string): string | undefined {
  const name = normalizeExpression(alias);
  const reads = (t: Token, i: number): boolean =>
    (t.kind === "word" || t.kind === "ident") && tokens[i + 1]?.value !== "(" && normalizeExpression(t.value) === name;
  const plainColumn = tokens.length % 2 === 1
    && tokens.every((t, i) => (i % 2 === 0 ? t.kind === "word" || t.kind === "ident" : t.value === "."));
  return !plainColumn && tokens.some(reads) ? undefined : alias;
}

function parseSelectItem(sql: string, tokens: Token[]): SelectItem | undefined {
  if (tokens.length === 0) {
    return undefined;
  }
  const last = tokens[tokens.length - 1];
  const beforeLast = tokens[tokens.length - 2];
  const lastIsName = (last.kind === "word" || last.kind === "ident") && last.depth === tokens[0].depth;
  if (lastIsName && beforeLast && isWord(beforeLast, "AS")) {
    const expression = tokens.slice(0, -2);
    return { expression: textOf(sql, expression), alias: keyAlias(expression, last.value) };
  }
  if (
    lastIsName &&
    beforeLast &&
    (beforeLast.kind === "word" ||
      beforeLast.kind === "ident" ||
      beforeLast.kind === "number" ||
      beforeLast.kind === "string" ||
      beforeLast.value === ")") &&
    !isWord(beforeLast, "DISTINCT", "ALL")
  ) {
    const expression = tokens.slice(0, -1);
    return { expression: textOf(sql, expression), alias: keyAlias(expression, last.value) };
  }
  return { expression: textOf(sql, tokens) };
}

function fixRedundantDistinct(sql: string): QuickFix[] {
  const tokens = tokenize(sql);
  const topWords = tokens.filter((t) => t.depth === 0 && t.kind === "word");
  if (topWords.some((t) => ["UNION", "INTERSECT", "EXCEPT"].includes(t.upper))) {
    return [];
  }

  const selectIndex = tokens.findIndex((t) => t.depth === 0 && isWord(t, "SELECT"));
  if (selectIndex < 0) {
    return [];
  }
  const distinct = tokens[selectIndex + 1];
  const afterDistinct = tokens[selectIndex + 2];
  if (!isWord(distinct, "DISTINCT") || !afterDistinct || isWord(afterDistinct, "ON")) {
    return []; // PostgreSQL DISTINCT ON (...) is not redundant
  }

  const fromIndex = tokens.findIndex((t, i) => i > selectIndex && t.depth === 0 && isWord(t, "FROM"));
  const groupIndex = tokens.findIndex(
    (t, i) => i > fromIndex && t.depth === 0 && isWord(t, "GROUP") && isWord(tokens[i + 1], "BY")
  );
  if (fromIndex < 0 || groupIndex < 0) {
    return [];
  }

  const items: SelectItem[] = [];
  for (const part of splitTopLevel(tokens.slice(selectIndex + 2, fromIndex), 0)) {
    const item = parseSelectItem(sql, part);
    if (!item || /(^|\.)\*$/.test(item.expression.trim())) {
      return []; // empty item or `*` / `t.*`: cannot reason about coverage
    }
    items.push(item);
  }

  let keyEnd = groupIndex + 2;
  while (
    keyEnd < tokens.length &&
    !(tokens[keyEnd].depth === 0 &&
      (tokens[keyEnd].value === ";" ||
        (tokens[keyEnd].kind === "word" && GROUP_BY_TERMINATORS.has(tokens[keyEnd].upper))))
  ) {
    keyEnd++;
  }
  const keyTokens = tokens.slice(groupIndex + 2, keyEnd);
  if (keyTokens.some((t) => t.depth === 0 && isWord(t, "WITH", "ROLLUP", "CUBE", "GROUPING"))) {
    return [];
  }
  const keys = splitTopLevel(keyTokens, 0).map((part) => textOf(sql, part));
  if (keys.length === 0 || keys.some((k) => k.trim() === "")) {
    return [];
  }

  const expressions = new Set(items.map((item) => normalizeExpression(item.expression)));
  const aliases = new Set(
    items.filter((item) => item.alias).map((item) => normalizeExpression(item.alias!))
  );
  const covered = keys.every((key) => {
    if (/^\d+$/.test(key.trim())) {
      const position = parseInt(key.trim(), 10);
      return position >= 1 && position <= items.length;
    }
    const normalized = normalizeExpression(key);
    return expressions.has(normalized) || aliases.has(normalized);
  });
  if (!covered) {
    return [];
  }

  return makeFix(
    sql,
    "Remove redundant DISTINCT (every GROUP BY column is selected)",
    [{ start: distinct.start, end: afterDistinct.start, text: "" }],
    "quickfix",
    true
  );
}

// ---------------------------------------------------------------------------
// COUNT_FOR_EXISTS: `SELECT COUNT(*) FROM ... ` -> `SELECT EXISTS(SELECT 1 FROM ...)`
// Refactor: the result becomes 0/1 instead of the count. Only for a single
// plain aggregate (no GROUP BY / HAVING / LIMIT / UNION / window).
// ---------------------------------------------------------------------------

/**
 * APIs where the rewrite breaks working code: PostgreSQL returns 't' / 'f'
 * (and PHP finds 'f' > 0 true), the others have no SELECT EXISTS(...).
 */
const NO_EXISTS_FRAMEWORKS = new Set(["pgsql", "sqlsrv", "oci8", "db2", "odbc"]);

/** EXISTS returns 0 or 1, so nothing may need the count itself or its column name. */
function canReturnExists(call: QueryContext): boolean {
  return !NO_EXISTS_FRAMEWORKS.has(call.framework) && onlyTestsForRows(call);
}

const COUNT_REJECT_WORDS = new Set([
  "UNION", "INTERSECT", "EXCEPT", "GROUP", "HAVING", "LIMIT", "OFFSET", "INTO",
  "FOR", "FETCH", "WINDOW", "LOCK", "PROCEDURE", "QUALIFY",
]);

function fixCountForExists(sql: string): QuickFix[] {
  const all = tokenize(sql);
  // A trailing semicolon stays outside the rewrite; any other one rejects.
  const tokens = all.length > 0 && all[all.length - 1].value === ";" ? all.slice(0, -1) : all;
  if (tokens.some((t) => t.value === ";")) {
    return [];
  }
  if (tokens.some((t) => t.depth === 0 && t.kind === "word" && COUNT_REJECT_WORDS.has(t.upper))) {
    return [];
  }
  if (tokens.filter((t) => t.depth === 0 && isWord(t, "SELECT")).length !== 1) {
    return [];
  }

  const [select, count, open, star, close] = tokens;
  if (
    !isWord(select, "SELECT") ||
    !isWord(count, "COUNT") ||
    open?.value !== "(" ||
    !(star?.value === "*" || star?.value === "1") ||
    close?.value !== ")"
  ) {
    return [];
  }

  let index = 5;
  let alias: Token | undefined;
  if (isWord(tokens[index], "AS")) {
    alias = tokens[index + 1];
    index += 2;
  } else if (
    tokens[index] &&
    (tokens[index].kind === "ident" || tokens[index].kind === "word") &&
    !isWord(tokens[index], "FROM")
  ) {
    alias = tokens[index];
    index += 1;
  }
  if (alias && (!/^`?[A-Za-z_][A-Za-z0-9_$]*`?$/.test(alias.value) || isWord(alias, "OVER", "FILTER", "FROM"))) {
    return [];
  }
  const from = tokens[index];
  if (!isWord(from, "FROM") || tokens.length <= index + 1) {
    return [];
  }

  const bodyEnd = tokens[tokens.length - 1].end;
  const aliasText = alias ? `${matchCase(" AS ", select.value)}${alias.value}` : "";
  const replaceEnd = alias ? alias.end : close.end;
  const edits: SqlEdit[] = [
    { start: count.start, end: replaceEnd, text: matchCase("EXISTS(SELECT 1", select.value) },
    { start: bodyEnd, end: bodyEnd, text: `)${aliasText}` },
  ];

  return makeFix(
    sql,
    "Rewrite as SELECT EXISTS(...) (returns 0/1 instead of the row count)",
    edits,
    "refactor",
    false
  );
}
