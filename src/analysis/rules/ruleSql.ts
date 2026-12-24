import { maskSqlLiterals } from "../sqlText";

/**
 * Lightweight, linear-time SQL structure helpers shared by the rule checkers.
 *
 * The SQL is first masked with maskSqlLiterals (comments blanked, string literal
 * contents blanked, positions preserved) and then tokenized, so no rule built on
 * these helpers can match keywords inside comments or string literals. String
 * tokens still expose their real text (taken from the original SQL by position)
 * for the few rules that inspect literal values.
 *
 * On top of the tokens the SQL is split into statements (top-level ";"), scopes
 * (a statement, or a parenthesised subquery) and query blocks (one SELECT /
 * UPDATE / DELETE / INSERT ... with its clauses). Every structure is built in a
 * single pass; helpers that walk a clause jump over nested parentheses through
 * the precomputed matching index, so the cost stays linear in the SQL length
 * even for adversarial input.
 *
 * Dynamic parts of PHP-built SQL ($id, {$this->table}, $row['x'], legacy
 * [EXPR]) become "dyn" tokens; placeholders (?, :name, %s, $1) become "param".
 */

export type TokenKind =
  | "word"
  | "ident"
  | "number"
  | "string"
  | "dyn"
  | "param"
  | "op"
  | "open"
  | "close"
  | "comma"
  | "semi"
  | "dot"
  | "other";

export interface SqlToken {
  kind: TokenKind;
  /** Raw text from the original SQL (string tokens include quotes and real content). */
  text: string;
  /** Upper-cased text (meaningful for words). */
  upper: string;
  start: number;
  end: number;
  /** Parenthesis depth; "(" and ")" carry the depth outside them. */
  depth: number;
  /** For "(" / ")": index of the matching token. Unclosed "(" points past the last token. */
  match: number;
}

export interface SqlClause {
  /** Normalised clause name, e.g. "SELECT", "WHERE", "GROUP BY", "ON DUPLICATE KEY UPDATE". */
  name: string;
  /** Token index of the clause keyword. */
  kw: number;
  /** First token index after the clause keyword(s). */
  start: number;
  /** Exclusive end token index (next clause keyword or block end). */
  end: number;
}

export interface SqlBlock {
  scope: number;
  start: number;
  end: number;
  /** Main verb of the block: SELECT, UPDATE, DELETE, INSERT, REPLACE, SET, ... or "". */
  verb: string;
  clauses: SqlClause[];
}

export interface SqlScope {
  id: number;
  kind: "statement" | "subquery";
  /** Token index of the opening "(" (subqueries) or -1 (statements). */
  open: number;
  start: number;
  end: number;
  /** Paren depth of the tokens that belong directly to this scope. */
  depth: number;
  parent: number;
  /** Nesting level: statements are 0, a subquery inside a statement is 1, ... */
  level: number;
  /** Token just before the opening "(" (EXISTS, IN, FROM, =, ...), or null. */
  prev: SqlToken | null;
  /** Indices of tokens at `depth` owned by this scope (clause keywords live here). */
  direct: number[];
  blocks: SqlBlock[];
}

export interface SqlView {
  sql: string;
  masked: string;
  tokens: SqlToken[];
  scopes: SqlScope[];
  /** Scope ids of the top-level statements, in order. */
  statements: number[];
  /** Innermost scope of each token. */
  scopeOf: Int32Array;
  /** Scope id started by an opening "(" token, or -1. */
  subqueryAt: Int32Array;
}

// ---------------------------------------------------------------------------
// Character classes
// ---------------------------------------------------------------------------

function isWordStart(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c >= 128;
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

function isWordChar(c: number): boolean {
  return isWordStart(c) || isDigit(c) || c === 36;
}

function isSpace(c: number): boolean {
  return c === 32 || (c >= 9 && c <= 13) || c === 160;
}

const THREE_CHAR_OPS = new Set(["<=>", "->>", "#>>"]);
const TWO_CHAR_OPS = new Set(["<>", "!=", ">=", "<=", ":=", "=>", "||", "&&", "::", "->", "<<", ">>", "#>", "#-"]);
export const SPRINTF_RE = /^%(?:\d+\$)?[-+ 0#']*\d*(?:\.\d+)?[bcdeEfFgGosuxX](?![A-Za-z0-9_])/;

/** Words after which only a name can stand, so "x" and [x] are identifiers there. */
const NAME_INTRODUCERS = new Set(["FROM", "JOIN", "INTO", "UPDATE", "TABLE", "DROP", "SET"]);
/** `"name"` or `[name]`; text that cannot be a name stays a value. */
const QUOTED_NAME_RE = /^(?:"[A-Za-z_][\w$]*"|\[[A-Za-z_#][\w$# -]*\])$/;

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

function matchBrace(masked: string, from: number): number {
  let depth = 0;
  const limit = Math.min(masked.length, from + 128);
  for (let i = from; i < limit; i++) {
    const ch = masked[i];
    if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return -1;
}

function readPhpVariable(masked: string, from: number): number {
  // from points at "$" followed by a word start.
  let j = from + 1;
  while (j < masked.length && isWordChar(masked.charCodeAt(j)) && masked[j] !== "$") {
    j++;
  }
  for (;;) {
    if (masked[j] === "-" && masked[j + 1] === ">" && isWordStart(masked.charCodeAt(j + 2))) {
      j += 2;
      while (j < masked.length && isWordChar(masked.charCodeAt(j)) && masked[j] !== "$") {
        j++;
      }
      continue;
    }
    if (masked[j] === "[") {
      // A bounded look-ahead: "$a[" repeated without "]" must stay linear.
      const close = masked.slice(j + 1, j + 65).indexOf("]");
      if (close !== -1) {
        j += close + 2;
        continue;
      }
    }
    break;
  }
  return j;
}

/** Is the quoted or bracketed text in [start, end) used as a name (not as a value)? */
function isQuotedName(sql: string, start: number, end: number, prev: SqlToken | undefined): boolean {
  if (!QUOTED_NAME_RE.test(sql.slice(start, end))) {
    return false;
  }
  if (prev?.kind === "dot" || sql[end] === ".") {
    return true;
  }
  if (prev?.kind === "word") {
    return NAME_INTRODUCERS.has(prev.upper);
  }
  // SET a = 1, "b" = 2
  return prev?.kind === "comma" && /^\s{0,16}=/.test(sql.slice(end, end + 17));
}

export function tokenizeSql(sql: string, masked: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  const stack: number[] = [];
  let depth = 0;
  const n = masked.length;
  let i = 0;

  const push = (kind: TokenKind, start: number, end: number): void => {
    const text = sql.slice(start, end);
    tokens.push({
      kind,
      text,
      upper: kind === "word" ? text.toUpperCase() : text,
      start,
      end,
      depth,
      match: -1,
    });
  };

  while (i < n) {
    const c = masked.charCodeAt(i);
    if (isSpace(c)) {
      i++;
      continue;
    }
    const ch = masked[i];
    const next = masked.charCodeAt(i + 1);

    if (ch === "'" || ch === '"') {
      const close = masked.indexOf(ch, i + 1);
      const end = close === -1 ? n : close + 1;
      push(ch === '"' && isQuotedName(sql, i, end, tokens[tokens.length - 1]) ? "ident" : "string", i, end);
      i = end;
      continue;
    }
    if (ch === "[") {
      const close = masked.slice(i + 1, i + 130).indexOf("]");
      const end = close === -1 ? -1 : i + close + 2;
      if (end !== -1 && isQuotedName(sql, i, end, tokens[tokens.length - 1])) {
        push("ident", i, end);
        i = end;
        continue;
      }
    }
    if (ch === "#") {
      // Comments are masked already, so "#name" is a SQL Server temporary table.
      let j = masked[i + 1] === "#" ? i + 2 : i + 1;
      if (j < n && isWordStart(masked.charCodeAt(j))) {
        while (j < n && isWordChar(masked.charCodeAt(j))) {
          j++;
        }
        push("word", i, j);
        i = j;
        continue;
      }
    }
    if (ch === "`") {
      const close = masked.indexOf("`", i + 1);
      const end = close === -1 ? n : close + 1;
      push("ident", i, end);
      i = end;
      continue;
    }
    if (ch === "(") {
      push("open", i, i + 1);
      stack.push(tokens.length - 1);
      depth++;
      i++;
      continue;
    }
    if (ch === ")") {
      if (stack.length > 0) {
        depth--;
        const open = stack.pop()!;
        push("close", i, i + 1);
        tokens[open].match = tokens.length - 1;
        tokens[tokens.length - 1].match = open;
      } else {
        push("close", i, i + 1);
      }
      i++;
      continue;
    }
    if (ch === ",") {
      push("comma", i, i + 1);
      i++;
      continue;
    }
    if (ch === ";") {
      push("semi", i, i + 1);
      i++;
      continue;
    }
    if (ch === "$") {
      if (next === 123) {
        const end = matchBrace(masked, i + 1);
        if (end !== -1) {
          push("dyn", i, end);
          i = end;
          continue;
        }
      } else if (isWordStart(next)) {
        const end = readPhpVariable(masked, i);
        push("dyn", i, end);
        i = end;
        continue;
      } else if (isDigit(next)) {
        let j = i + 1;
        while (j < n && isDigit(masked.charCodeAt(j))) {
          j++;
        }
        push("param", i, j);
        i = j;
        continue;
      }
      push("other", i, i + 1);
      i++;
      continue;
    }
    if (ch === "{") {
      if (masked[i + 1] === "$") {
        const end = matchBrace(masked, i);
        if (end !== -1) {
          push("dyn", i, end);
          i = end;
          continue;
        }
      }
      push("other", i, i + 1);
      i++;
      continue;
    }
    if (ch === "[" && masked.startsWith("[EXPR]", i)) {
      push("dyn", i, i + 6);
      i += 6;
      continue;
    }
    if (ch === "?") {
      push("param", i, i + 1);
      i++;
      continue;
    }
    if (ch === ":" && isWordStart(next) && masked[i - 1] !== ":") {
      let j = i + 1;
      while (j < n && isWordChar(masked.charCodeAt(j))) {
        j++;
      }
      push("param", i, j);
      i = j;
      continue;
    }
    if (ch === "%") {
      const m = SPRINTF_RE.exec(masked.slice(i, i + 16));
      if (m) {
        push("param", i, i + m[0].length);
        i += m[0].length;
        continue;
      }
    }
    if (ch === "@") {
      let j = i + 1;
      if (masked[j] === "@") {
        j++;
      }
      while (j < n && (isWordChar(masked.charCodeAt(j)) || masked[j] === ".")) {
        j++;
      }
      push("word", i, j);
      i = j;
      continue;
    }
    if (isDigit(c) || (ch === "." && isDigit(next))) {
      let j = i;
      if (ch === "0" && (masked[i + 1] === "x" || masked[i + 1] === "X")) {
        j = i + 2;
        while (j < n && /[0-9a-fA-F]/.test(masked[j])) {
          j++;
        }
      } else {
        while (j < n && (isDigit(masked.charCodeAt(j)) || masked[j] === ".")) {
          j++;
        }
        if ((masked[j] === "e" || masked[j] === "E") && (isDigit(masked.charCodeAt(j + 1))
          || ((masked[j + 1] === "+" || masked[j + 1] === "-") && isDigit(masked.charCodeAt(j + 2))))) {
          j += 2;
          while (j < n && isDigit(masked.charCodeAt(j))) {
            j++;
          }
        }
      }
      push("number", i, j);
      i = j;
      continue;
    }
    if (isWordStart(c)) {
      let j = i + 1;
      while (j < n && isWordChar(masked.charCodeAt(j))) {
        j++;
      }
      push("word", i, j);
      i = j;
      continue;
    }
    if (ch === ".") {
      push("dot", i, i + 1);
      i++;
      continue;
    }
    const three = masked.slice(i, i + 3);
    if (THREE_CHAR_OPS.has(three)) {
      push("op", i, i + 3);
      i += 3;
      continue;
    }
    const two = masked.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(two)) {
      push("op", i, i + 2);
      i += 2;
      continue;
    }
    push(ch === "[" || ch === "]" || ch === "}" ? "other" : "op", i, i + 1);
    i++;
  }

  for (const open of stack) {
    tokens[open].match = tokens.length;
  }
  return tokens;
}

// ---------------------------------------------------------------------------
// Scopes and blocks
// ---------------------------------------------------------------------------

const SET_OPERATORS = new Set(["UNION", "INTERSECT", "EXCEPT", "MINUS"]);
const VERBS = new Set([
  "SELECT", "INSERT", "UPDATE", "DELETE", "REPLACE", "ALTER", "DROP", "TRUNCATE", "RENAME",
  "CREATE", "CALL", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "GRANT", "REVOKE", "LOAD", "DO",
  "USE", "SET", "VALUES", "TABLE", "MERGE", "LOCK", "UNLOCK", "OPTIMIZE", "ANALYZE", "START",
  "BEGIN", "COMMIT", "ROLLBACK", "HANDLER", "PREPARE", "EXECUTE",
]);
const SIMPLE_CLAUSES = new Set(["FROM", "WHERE", "HAVING", "WINDOW", "QUALIFY", "LIMIT", "OFFSET", "FETCH", "RETURNING", "INTO"]);

function isSubqueryStart(tokens: SqlToken[], open: number): boolean {
  const next = tokens[open + 1];
  return !!next && next.kind === "word" && (next.upper === "SELECT" || next.upper === "WITH");
}

const COMPARISON_OPS = new Set(["=", "!=", "<>", "<", ">", "<=", ">=", "<=>"]);

/** A clause word that is really a column: "p.limit", "offset = 5". */
function isUsedAsName(tokens: SqlToken[], i: number): boolean {
  const next = tokens[i + 1];
  return tokens[i - 1]?.kind === "dot" || (next?.kind === "op" && COMPARISON_OPS.has(next.text));
}

function buildBlocks(tokens: SqlToken[], scope: SqlScope): SqlBlock[] {
  const blocks: SqlBlock[] = [];
  const direct = scope.direct;
  let block: SqlBlock | null = null;
  let seenAssign = false;

  const startBlock = (at: number): SqlBlock => {
    seenAssign = false;
    const b: SqlBlock = { scope: scope.id, start: at, end: scope.end, verb: "", clauses: [] };
    blocks.push(b);
    return b;
  };
  const wordAt = (k: number): string => {
    const idx = direct[k];
    const t = idx === undefined ? undefined : tokens[idx];
    return t && t.kind === "word" ? t.upper : "";
  };

  for (let k = 0; k < direct.length; k++) {
    const idx = direct[k];
    const t = tokens[idx];
    if (!block) {
      block = startBlock(idx);
    }
    if (t.kind !== "word" || isUsedAsName(tokens, idx)) {
      continue;
    }
    const w = t.upper;
    const add = (name: string, skip: number): void => {
      const lastKw = skip > 0 ? direct[k + skip] : idx;
      block!.clauses.push({ name, kw: idx, start: lastKw + 1, end: scope.end });
      k += skip;
    };

    if (SET_OPERATORS.has(w)) {
      block.end = idx;
      let skip = 0;
      const nw = wordAt(k + 1);
      if (nw === "ALL" || nw === "DISTINCT") {
        skip = 1;
      }
      k += skip;
      const nextIdx = direct[k + 1];
      block = nextIdx === undefined ? null : startBlock(nextIdx);
      continue;
    }

    if (w === "SELECT") {
      if (!block.verb) {
        block.verb = "SELECT";
      }
      add("SELECT", 0);
    } else if (w === "GROUP" || w === "ORDER") {
      if (wordAt(k + 1) === "BY") {
        add(w + " BY", 1);
      }
    } else if (w === "FOR") {
      const nw = wordAt(k + 1);
      if (nw === "UPDATE" || nw === "SHARE" || nw === "NO" || nw === "KEY") {
        add("FOR", 0);
        k += 1;
      }
    } else if (w === "LOCK" && block.verb !== "" && wordAt(k + 1) === "IN") {
      add("LOCK", 0);
    } else if (w === "ON" && wordAt(k + 1) === "DUPLICATE") {
      seenAssign = true;
      add("ON DUPLICATE KEY UPDATE", 3);
    } else if (w === "ON" && wordAt(k + 1) === "CONFLICT") {
      add("ON CONFLICT", 1);
    } else if (w === "SET") {
      if (!block.verb) {
        block.verb = "SET";
        add("SET", 0);
      } else if ((block.verb === "UPDATE" || block.verb === "INSERT" || block.verb === "REPLACE") && !seenAssign) {
        seenAssign = true;
        add("SET", 0);
      }
    } else if (w === "VALUES" || w === "VALUE") {
      if (!block.verb) {
        block.verb = "VALUES";
        add("VALUES", 0);
      } else if ((block.verb === "INSERT" || block.verb === "REPLACE") && !seenAssign) {
        add("VALUES", 0);
      }
    } else if (SIMPLE_CLAUSES.has(w)) {
      if (w === "FROM" && block.verb === "DELETE" && block.clauses.some(c => c.name === "FROM")) {
        continue;
      }
      add(w, 0);
    } else if (!block.verb && VERBS.has(w)) {
      block.verb = w;
      add(w, 0);
    }
  }

  for (const b of blocks) {
    b.clauses.sort((a, c) => a.kw - c.kw);
    for (let k = 0; k < b.clauses.length; k++) {
      const nextKw = k + 1 < b.clauses.length ? b.clauses[k + 1].kw : b.end;
      b.clauses[k].end = nextKw;
      if (b.clauses[k].start > nextKw) {
        b.clauses[k].start = nextKw;
      }
    }
  }
  return blocks;
}

function buildView(sql: string): SqlView {
  const masked = maskSqlLiterals(sql);
  const tokens = tokenizeSql(sql, masked);
  const scopes: SqlScope[] = [];
  const statements: number[] = [];
  const scopeOf = new Int32Array(tokens.length).fill(-1);
  const subqueryAt = new Int32Array(tokens.length).fill(-1);
  let stack: number[] = [];

  const closeAll = (end: number): void => {
    for (const id of stack) {
      if (scopes[id].end < 0) {
        scopes[id].end = end;
      }
    }
    stack = [];
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === "semi" && t.depth === 0) {
      closeAll(i);
      continue;
    }
    if (stack.length === 0) {
      const id = scopes.length;
      scopes.push({
        id, kind: "statement", open: -1, start: i, end: -1, depth: 0, parent: -1,
        level: 0, prev: null, direct: [], blocks: [],
      });
      statements.push(id);
      stack.push(id);
    }
    if (t.kind === "close") {
      const top = scopes[stack[stack.length - 1]];
      if (top.kind === "subquery" && top.open === t.match) {
        top.end = i;
        stack.pop();
      }
    }
    const cur = scopes[stack[stack.length - 1]];
    scopeOf[i] = cur.id;
    if (t.depth === cur.depth) {
      cur.direct.push(i);
    }
    if (t.kind === "open" && isSubqueryStart(tokens, i)) {
      const id = scopes.length;
      scopes.push({
        id, kind: "subquery", open: i, start: i + 1, end: -1, depth: t.depth + 1, parent: cur.id,
        level: cur.level + 1, prev: i > 0 ? tokens[i - 1] : null, direct: [], blocks: [],
      });
      subqueryAt[i] = id;
      stack.push(id);
    }
  }
  closeAll(tokens.length);

  for (const scope of scopes) {
    scope.blocks = buildBlocks(tokens, scope);
  }

  return { sql, masked, tokens, scopes, statements, scopeOf, subqueryAt };
}

let cachedSql: string | null = null;
let cachedView: SqlView | null = null;

/** Tokens + structure of a SQL string. The last result is cached (rules share it). */
export function sqlView(sql: string): SqlView {
  const text = sql ?? "";
  if (cachedView && cachedSql === text) {
    return cachedView;
  }
  const view = buildView(text);
  cachedSql = text;
  cachedView = view;
  return view;
}

// ---------------------------------------------------------------------------
// Navigation helpers
// ---------------------------------------------------------------------------

export function findClause(block: SqlBlock, name: string): SqlClause | undefined {
  return block.clauses.find(c => c.name === name);
}

export function hasClause(block: SqlBlock, name: string): boolean {
  return block.clauses.some(c => c.name === name);
}

/** All blocks of all scopes. */
export function allBlocks(view: SqlView): SqlBlock[] {
  // Not push(...blocks): a very long UNION chain would overflow the call stack.
  return view.scopes.flatMap(scope => scope.blocks);
}

/** Statement-level blocks (one per top-level statement, plus set-operation branches). */
export function statementBlocks(view: SqlView): SqlBlock[] {
  return view.statements.flatMap(id => view.scopes[id].blocks);
}

/** Index of the first token after a parenthesised group starting at `i`, or i + 1. */
export function skipGroup(tokens: SqlToken[], i: number): number {
  const t = tokens[i];
  if (t && t.kind === "open") {
    return Math.min(t.match, tokens.length) + 1;
  }
  return i + 1;
}

/**
 * Split [start, end) on commas at the range's own depth. Nested parentheses are
 * jumped over, so this is linear in the number of top-level tokens.
 */
export function splitByComma(tokens: SqlToken[], start: number, end: number): Array<[number, number]> {
  const items: Array<[number, number]> = [];
  let s = start;
  for (let i = start; i < end; i++) {
    const t = tokens[i];
    if (t.kind === "open") {
      i = Math.min(t.match, end);
      continue;
    }
    if (t.kind === "comma") {
      items.push([s, i]);
      s = i + 1;
    }
  }
  if (s < end) {
    items.push([s, end]);
  }
  return items;
}

/** Top-level token indices in [start, end): parenthesised groups contribute only their "(" and ")". */
export function topLevel(tokens: SqlToken[], start: number, end: number): number[] {
  const out: number[] = [];
  for (let i = start; i < end; i++) {
    out.push(i);
    const t = tokens[i];
    if (t.kind === "open") {
      if (t.match >= end) {
        break;
      }
      out.push(t.match);
      i = t.match;
    }
  }
  return out;
}

/**
 * Visit every token in [start, end) except those inside nested subqueries
 * (function-call and expression parentheses are entered).
 */
export function forEachOwned(view: SqlView, start: number, end: number, visit: (i: number) => void): void {
  const { tokens, subqueryAt } = view;
  for (let i = start; i < end; i++) {
    visit(i);
    if (tokens[i].kind === "open" && subqueryAt[i] !== -1) {
      i = Math.min(tokens[i].match, end);
    }
  }
}

export function isWord(t: SqlToken | undefined, ...words: string[]): boolean {
  return !!t && t.kind === "word" && words.includes(t.upper);
}

/** Identifier text without quotes, lower-cased. */
export function identName(t: SqlToken): string {
  const text = t.kind === "ident" ? t.text.replace(/^[`"[]|[`"\]]$/g, "") : t.text;
  return text.toLowerCase();
}

/** Raw content of a string token (without the quotes). */
export function stringContent(t: SqlToken): string {
  if (t.kind !== "string") {
    return "";
  }
  const quote = t.text[0];
  const body = t.text.slice(1);
  return body.endsWith(quote) ? body.slice(0, -1) : body;
}

/** True when a literal value is actually built from PHP (interpolation, concatenation, placeholder). */
export function isDynamicLiteral(content: string): boolean {
  if (/\$[A-Za-z_{]|\{\$|\[EXPR\]/.test(content)) {
    return true;
  }
  // A lone placeholder ('%s', '?', ':name'). Length-capped: the sprintf pattern has adjacent optional parts.
  const trimmed = content.trim();
  if (trimmed.length > 24) {
    return false;
  }
  const sprintf = SPRINTF_RE.exec(trimmed);
  return (!!sprintf && sprintf[0].length === trimmed.length) || trimmed === "?" || /^:[A-Za-z_]\w*$/.test(trimmed);
}

// ---------------------------------------------------------------------------
// Expressions: keywords, column references, aggregates
// ---------------------------------------------------------------------------

export const SQL_KEYWORDS = new Set([
  "SELECT", "FROM", "WHERE", "AND", "OR", "NOT", "NULL", "IS", "IN", "LIKE", "ILIKE", "RLIKE", "REGEXP",
  "BETWEEN", "CASE", "WHEN", "THEN", "ELSE", "END", "AS", "ON", "USING", "JOIN", "INNER", "LEFT", "RIGHT",
  "FULL", "OUTER", "CROSS", "NATURAL", "STRAIGHT_JOIN", "GROUP", "ORDER", "BY", "HAVING", "LIMIT", "OFFSET",
  "UNION", "ALL", "DISTINCT", "DISTINCTROW", "EXISTS", "ANY", "SOME", "TRUE", "FALSE", "UNKNOWN", "ASC",
  "DESC", "INTERVAL", "COLLATE", "BINARY", "ESCAPE", "DIV", "MOD", "XOR", "SOUNDS", "INSERT", "INTO",
  "VALUES", "UPDATE", "SET", "DELETE", "REPLACE", "WITH", "RECURSIVE", "OVER", "PARTITION", "ROWS", "RANGE",
  "UNBOUNDED", "PRECEDING", "FOLLOWING", "CURRENT", "ROW", "FOR", "SHARE", "LOCK", "SEPARATOR", "LEADING",
  "TRAILING", "BOTH", "DEFAULT", "CURRENT_DATE", "CURRENT_TIME", "CURRENT_TIMESTAMP", "LOCALTIME",
  "LOCALTIMESTAMP", "CURRENT_USER", "UTC_DATE", "UTC_TIME", "UTC_TIMESTAMP", "SIGNED", "UNSIGNED", "CHAR",
  "CHARACTER", "VARCHAR", "INT", "INTEGER", "BIGINT", "SMALLINT", "TINYINT", "DECIMAL", "NUMERIC", "FLOAT",
  "DOUBLE", "REAL", "BOOLEAN", "WINDOW", "QUALIFY", "FETCH", "RETURNING", "IGNORE", "FORCE", "USE", "INDEX",
  "KEY", "PRIMARY", "DUPLICATE", "LOW_PRIORITY", "HIGH_PRIORITY", "DELAYED", "QUICK", "SQL_CALC_FOUND_ROWS",
  "SQL_NO_CACHE", "SQL_CACHE", "SQL_SMALL_RESULT", "SQL_BIG_RESULT", "SQL_BUFFER_RESULT", "TOP", "NULLS",
  "FILTER", "WITHIN", "LATERAL", "ROLLUP", "CUBE", "GROUPING", "SETS", "EXCEPT", "INTERSECT", "MINUS",
  "MATERIALIZED", "TABLE", "NOWAIT", "LOCKED", "OF", "CONFLICT", "DO", "NOTHING", "IF", "ARRAY", "SYMMETRIC",
  "SIMILAR", "AGAINST", "ONLY",
]);

/** Date/time units: keywords only right after INTERVAL n, or as EXTRACT/TIMESTAMPDIFF unit. */
const UNIT_WORDS = new Set([
  "MICROSECOND", "SECOND", "MINUTE", "HOUR", "DAY", "WEEK", "MONTH", "QUARTER", "YEAR", "SECOND_MICROSECOND",
  "MINUTE_MICROSECOND", "MINUTE_SECOND", "HOUR_MICROSECOND", "HOUR_SECOND", "HOUR_MINUTE", "DAY_MICROSECOND",
  "DAY_SECOND", "DAY_MINUTE", "DAY_HOUR", "YEAR_MONTH", "EPOCH", "DOW", "DOY",
]);

export const AGGREGATE_FUNCTIONS = new Set([
  "COUNT", "SUM", "AVG", "MIN", "MAX", "GROUP_CONCAT", "STRING_AGG", "ARRAY_AGG", "JSON_ARRAYAGG",
  "JSON_OBJECTAGG", "JSON_AGG", "JSONB_AGG", "BIT_AND", "BIT_OR", "BIT_XOR", "STD", "STDDEV", "STDDEV_POP",
  "STDDEV_SAMP", "VARIANCE", "VAR_POP", "VAR_SAMP", "ANY_VALUE", "LISTAGG", "BOOL_AND", "BOOL_OR", "EVERY",
  "JSON_OBJECT_AGG", "JSONB_OBJECT_AGG", "JSON_AGG_STRICT", "JSONB_AGG_STRICT", "JSON_OBJECT_AGG_STRICT",
  "XMLAGG", "RANGE_AGG", "RANGE_INTERSECT_AGG", "CORR", "COVAR_POP", "COVAR_SAMP", "REGR_AVGX", "REGR_AVGY",
  "REGR_COUNT", "REGR_INTERCEPT", "REGR_R2", "REGR_SLOPE", "REGR_SXX", "REGR_SXY", "REGR_SYY", "PERCENTILE_CONT",
  "PERCENTILE_DISC", "MODE", "MEDIAN", "APPROX_COUNT_DISTINCT", "COUNT_BIG", "STDEV", "STDEVP", "VAR", "VARP",
  "CHECKSUM_AGG",
]);

export interface ColumnRef {
  qualifier: string | null;
  name: string;
  /** Token index of the first and last token of the reference chain. */
  first: number;
  last: number;
}

function isUnitContext(tokens: SqlToken[], i: number): boolean {
  const prev = tokens[i - 1];
  const next = tokens[i + 1];
  if (!prev) {
    return false;
  }
  if (prev.kind === "number" || prev.kind === "param" || prev.kind === "dyn" || prev.kind === "string") {
    return true;
  }
  if (prev.kind === "open") {
    const fn = tokens[i - 2];
    if (isWord(next, "FROM") || isWord(fn, "EXTRACT", "TIMESTAMPDIFF", "TIMESTAMPADD", "DATE_PART")) {
      return true;
    }
  }
  return false;
}

/** Words of multi-word type names that may follow "::" (double precision, timestamp with time zone). */
const CAST_TYPE_PARTS = new Set(["DOUBLE", "CHARACTER", "BIT", "TIMESTAMP", "TIME", "WITH", "WITHOUT"]);
const DATA_TYPES = [
  "BIGINT", "BINARY", "BIT", "CHAR", "DATE", "DATETIME", "DATETIME2", "DATETIMEOFFSET", "DECIMAL", "FLOAT", "INT",
  "INTEGER", "MONEY", "NCHAR", "NTEXT", "NUMERIC", "NVARCHAR", "REAL", "SIGNED", "SMALLDATETIME", "SMALLINT",
  "SMALLMONEY", "TEXT", "TIME", "TIMESTAMP", "TINYINT", "UNIQUEIDENTIFIER", "UNSIGNED", "VARBINARY", "VARCHAR",
];

/** Is tokens[i] part of a type name: after "::", or SQL Server's CONVERT(date, x)? */
function isTypeName(tokens: SqlToken[], i: number): boolean {
  if (isWord(tokens[i - 2], "CONVERT", "TRY_CONVERT") && tokens[i + 1]?.kind === "comma") {
    // MySQL writes CONVERT(expr, type), so a type as second argument means the first is a column.
    return isWord(tokens[i], ...DATA_TYPES) && !isWord(tokens[i + 2], ...DATA_TYPES);
  }
  for (let k = i - 1, steps = 0; k >= 0 && steps < 6; k--, steps++) {
    const t = tokens[k];
    if (t.kind === "op" && t.text === "::") {
      return true;
    }
    if (t.kind === "close" && t.match >= 0) {
      k = t.match;
    } else if (!(t.kind === "word" && CAST_TYPE_PARTS.has(t.upper))) {
      return false;
    }
  }
  return false;
}

/** "AT", "TIME" or "ZONE" of the operator in "created_at AT TIME ZONE 'UTC'". */
function isAtTimeZone(tokens: SqlToken[], i: number): boolean {
  const at = isWord(tokens[i], "AT") ? i : isWord(tokens[i], "TIME") ? i - 1 : i - 2;
  return isWord(tokens[at], "AT") && isWord(tokens[at + 1], "TIME") && isWord(tokens[at + 2], "ZONE");
}

/** Is tokens[i] (a word or `ident`) the start of a column reference? */
function startsColumnRef(tokens: SqlToken[], i: number): boolean {
  const t = tokens[i];
  if (t.kind !== "word" && t.kind !== "ident") {
    return false;
  }
  const prev = tokens[i - 1];
  const next = tokens[i + 1];
  if (prev && prev.kind === "dot") {
    return false;
  }
  if (t.kind === "word") {
    if (t.text.startsWith("@")) {
      return false;
    }
    if (SQL_KEYWORDS.has(t.upper)) {
      return false;
    }
    if (UNIT_WORDS.has(t.upper) && isUnitContext(tokens, i)) {
      return false;
    }
    if (next && (next.kind === "open" || next.kind === "string")) {
      // Function call or typed literal (DATE '2024-01-01').
      return false;
    }
    if (isTypeName(tokens, i) || isAtTimeZone(tokens, i)) {
      return false;
    }
  }
  if (isWord(prev, "AS", "COLLATE", "USING", "SEPARATOR")) {
    return false;
  }
  return true;
}

/**
 * Read the reference chain starting at i (a.b.c). Returns null for stars
 * (t.*) and schema-qualified function calls.
 */
function readChain(tokens: SqlToken[], i: number): ColumnRef | null {
  const parts = [identName(tokens[i])];
  let j = i;
  while (tokens[j + 1]?.kind === "dot") {
    const after = tokens[j + 2];
    if (!after) {
      break;
    }
    if (after.kind === "word" || after.kind === "ident") {
      parts.push(identName(after));
      j += 2;
      continue;
    }
    if (after.kind === "op" && after.text === "*") {
      return null;
    }
    break;
  }
  if (tokens[j + 1]?.kind === "open") {
    return null;
  }
  return {
    qualifier: parts.length >= 2 ? parts[parts.length - 2] : null,
    name: parts[parts.length - 1],
    first: i,
    last: j,
  };
}

/** Column references in [start, end), skipping nested subqueries. */
export function columnRefs(view: SqlView, start: number, end: number): ColumnRef[] {
  const { tokens } = view;
  const refs: ColumnRef[] = [];
  let skipUntil = -1;
  forEachOwned(view, start, end, (i) => {
    if (i <= skipUntil || !startsColumnRef(tokens, i)) {
      return;
    }
    const ref = readChain(tokens, i);
    if (ref) {
      refs.push(ref);
      skipUntil = ref.last;
    }
  });
  return refs;
}

/** Does [start, end) contain an aggregate or window function call (outside subqueries)? */
export function hasAggregate(view: SqlView, start: number, end: number): boolean {
  const { tokens } = view;
  let found = false;
  forEachOwned(view, start, end, (i) => {
    if (found) {
      return;
    }
    const t = tokens[i];
    if (t.kind !== "word") {
      return;
    }
    if (AGGREGATE_FUNCTIONS.has(t.upper) && tokens[i + 1]?.kind === "open") {
      found = true;
    } else if (t.upper === "OVER" && (tokens[i + 1]?.kind === "open" || tokens[i + 1]?.kind === "word")) {
      found = true;
    }
  });
  return found;
}

/** Does [start, end) contain a nested subquery? */
export function hasSubquery(view: SqlView, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    if (view.subqueryAt[i] !== -1) {
      return true;
    }
  }
  return false;
}

/** Normalised text of a token: lower-cased, without the quotes around identifiers. */
export function normalizeToken(t: SqlToken): string {
  return t.kind === "string" ? t.text : t.kind === "ident" ? identName(t) : t.text.toLowerCase();
}

/** Normalised text of [start, end), without whitespace. */
export function normalizeRange(tokens: SqlToken[], start: number, end: number): string {
  let out = "";
  const limit = Math.min(end, start + 400);
  for (let i = start; i < limit; i++) {
    out += normalizeToken(tokens[i]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// SELECT lists, GROUP BY lists, table references
// ---------------------------------------------------------------------------

const SELECT_MODIFIERS = new Set([
  "DISTINCT", "ALL", "DISTINCTROW", "HIGH_PRIORITY", "STRAIGHT_JOIN", "SQL_SMALL_RESULT", "SQL_BIG_RESULT",
  "SQL_BUFFER_RESULT", "SQL_NO_CACHE", "SQL_CACHE", "SQL_CALC_FOUND_ROWS",
]);

export interface SelectItem {
  start: number;
  /** End of the expression (before AS alias). */
  exprEnd: number;
  end: number;
  alias: string | null;
  star: boolean;
  norm: string;
}

export interface SelectList {
  distinct: boolean;
  items: SelectItem[];
}

const selectListCache = new WeakMap<SqlBlock, SelectList | null>();

export function selectList(view: SqlView, block: SqlBlock): SelectList | null {
  if (selectListCache.has(block)) {
    return selectListCache.get(block)!;
  }
  const list = parseSelectList(view, block);
  selectListCache.set(block, list);
  return list;
}

function parseSelectList(view: SqlView, block: SqlBlock): SelectList | null {
  const clause = findClause(block, "SELECT");
  if (!clause) {
    return null;
  }
  const { tokens } = view;
  let start = clause.start;
  let distinct = false;
  while (start < clause.end) {
    const t = tokens[start];
    if (t.kind === "word" && SELECT_MODIFIERS.has(t.upper)) {
      if (t.upper === "DISTINCT" || t.upper === "DISTINCTROW") {
        distinct = true;
        if (isWord(tokens[start + 1], "ON") && tokens[start + 2]?.kind === "open") {
          // PostgreSQL DISTINCT ON (...): not a plain DISTINCT.
          distinct = false;
          start = skipGroup(tokens, start + 2);
          continue;
        }
      }
      start++;
      continue;
    }
    if (isWord(t, "TOP")) {
      // TOP 10 and TOP (10)
      start = skipGroup(tokens, start + 1);
      continue;
    }
    break;
  }

  const items: SelectItem[] = [];
  for (const [s, e] of splitByComma(tokens, start, clause.end)) {
    let exprEnd = e;
    let alias: string | null = null;
    const top = topLevel(tokens, s, e);
    const asIdx = top.find(i => isWord(tokens[i], "AS"));
    if (asIdx !== undefined && asIdx + 1 < e) {
      exprEnd = asIdx;
      alias = identName(tokens[asIdx + 1]);
    } else if (top.length >= 2) {
      const last = tokens[top[top.length - 1]];
      const before = tokens[top[top.length - 2]];
      const lastIsName = last.kind === "ident" || (last.kind === "word" && !SQL_KEYWORDS.has(last.upper) && !last.text.startsWith("@"));
      const beforeEndsExpr = ["word", "ident", "number", "string", "close", "dyn", "param"].includes(before.kind)
        && !isWord(before, "COLLATE", "DISTINCT", "BINARY", "INTERVAL", "NOT", "AND", "OR", "IS", "LIKE", "IN", "ELSE", "THEN", "WHEN", "CASE");
      if (lastIsName && beforeEndsExpr && (before.kind !== "word" || !SQL_KEYWORDS.has(before.upper) || before.upper === "END")) {
        exprEnd = top[top.length - 1];
        alias = identName(last);
      }
    }
    const star = (exprEnd - s === 1 && tokens[s].kind === "op" && tokens[s].text === "*")
      || (exprEnd - s === 3 && tokens[s + 1].kind === "dot" && tokens[s + 2].text === "*");
    items.push({ start: s, exprEnd, end: e, alias, star, norm: normalizeRange(tokens, s, exprEnd) });
  }
  return { distinct, items };
}

export interface GroupItem {
  start: number;
  end: number;
  norm: string;
}

export function groupByItems(view: SqlView, block: SqlBlock): GroupItem[] | null {
  const clause = findClause(block, "GROUP BY");
  if (!clause) {
    return null;
  }
  const { tokens } = view;
  let end = clause.end;
  for (const i of topLevel(tokens, clause.start, clause.end)) {
    if (isWord(tokens[i], "WITH")) {
      end = i;
      break;
    }
  }
  const items: GroupItem[] = [];
  // An explicit stack, not recursion: parentheses can be nested arbitrarily deep.
  const pending = splitByComma(tokens, clause.start, end).map(([s, e]) => ({ s, e, grouped: false })).reverse();
  while (pending.length > 0) {
    const { s, e: e0, grouped } = pending.pop()!;
    let e = e0;
    while (e > s && isWord(tokens[e - 1], "ASC", "DESC")) {
      e--;
    }
    if (e <= s) {
      continue;
    }
    const open = groupedList(tokens, s, e, grouped);
    if (open !== -1) {
      const inner = splitByComma(tokens, open + 1, tokens[open].match);
      for (let k = inner.length - 1; k >= 0; k--) {
        pending.push({ s: inner[k][0], e: inner[k][1], grouped: true });
      }
      continue;
    }
    items.push({ start: s, end: e, norm: normalizeRange(tokens, s, e) });
  }
  return items;
}

/**
 * The "(" of ROLLUP (...), CUBE (...), GROUPING SETS (...) or (a, b) covering
 * the whole GROUP BY item, or -1. Inside these, "(a)" is unwrapped too.
 */
function groupedList(tokens: SqlToken[], start: number, end: number, grouped: boolean): number {
  let open = start;
  if (isWord(tokens[start], "ROLLUP", "CUBE")) {
    open = start + 1;
  } else if (isWord(tokens[start], "GROUPING") && isWord(tokens[start + 1], "SETS")) {
    open = start + 2;
  }
  if (tokens[open]?.kind !== "open" || tokens[open].match !== end - 1) {
    return -1;
  }
  const isList = grouped || open !== start || splitByComma(tokens, open + 1, end - 1).length > 1;
  return isList ? open : -1;
}

/** Does GROUP BY add super-aggregate rows (ROLLUP, CUBE, GROUPING SETS)? */
export function hasSuperAggregate(view: SqlView, block: SqlBlock): boolean {
  const clause = findClause(block, "GROUP BY");
  for (let i = clause?.start ?? 0; clause && i < clause.end; i++) {
    if (isWord(view.tokens[i], "ROLLUP", "CUBE", "GROUPING")) {
      return true;
    }
  }
  return false;
}

export interface TableRef {
  /** Table name (last part, lower-cased) or null for derived tables / functions. */
  name: string | null;
  /** First and last token of the name with its schema; undefined for derived tables / functions. */
  nameAt?: [number, number];
  alias: string | null;
  derived: boolean;
  /** Join type for refs introduced by JOIN ("INNER", "LEFT", "CROSS", "NATURAL", ...), "" for the first / comma refs. */
  join: string;
  /** True when a JOIN ref has an ON / USING condition. */
  conditioned: boolean;
  /** Token range of its ON condition. */
  on?: [number, number];
  /** Columns of its USING condition. */
  using?: string[];
}

export interface TableRefs {
  refs: TableRef[];
  /** Comma-separated refs that need a join condition (not LATERAL or table functions). */
  commaJoins: number;
  joins: number;
  natural: boolean;
  usingColumns: Set<string>;
  /** Token ranges of ON conditions. */
  onRanges: Array<[number, number]>;
  /** Token indices that are table names / aliases (not column references). */
  nameTokens: Set<number>;
}

const JOIN_MODIFIERS = new Set(["INNER", "LEFT", "RIGHT", "FULL", "OUTER", "CROSS", "NATURAL"]);
const TABLE_STOP_WORDS = new Set([
  "ON", "USING", "JOIN", "STRAIGHT_JOIN", "INNER", "LEFT", "RIGHT", "FULL", "OUTER", "CROSS", "NATURAL",
  "WHERE", "GROUP", "ORDER", "LIMIT", "HAVING", "SET", "UNION", "FOR", "LOCK", "WINDOW", "USE", "FORCE",
  "IGNORE", "PARTITION", "WITH", "TABLESAMPLE", "RETURNING", "OFFSET", "FETCH", "INTO", "VALUES", "SELECT",
]);

/** SQL Server writes "FROM a, b (NOLOCK)": a hint list, not a function call. */
const TABLE_HINTS = [
  "NOLOCK", "READUNCOMMITTED", "READCOMMITTED", "ROWLOCK", "PAGLOCK", "TABLOCK", "TABLOCKX", "UPDLOCK",
  "HOLDLOCK", "XLOCK", "READPAST", "NOEXPAND", "FORCESEEK", "INDEX",
];

/** The next piece of a name: after a dot (`shop.orders`) or next to a PHP value (`{$prefix}orders`). */
function nextNamePart(tokens: SqlToken[], i: number): number {
  const isName = (t: SqlToken | undefined): boolean => t?.kind === "word" || t?.kind === "ident" || t?.kind === "dyn";
  const next = tokens[i + 1];
  if (next?.kind === "dot") {
    return isName(tokens[i + 2]) ? i + 2 : -1;
  }
  const isGlued = isName(next) && next.start === tokens[i].end && (next.kind === "dyn" || tokens[i].kind === "dyn");
  return isGlued ? i + 1 : -1;
}

/** Parse the table references in [start, end) (a FROM clause, or UPDATE's table list). */
export function tableRefs(view: SqlView, start: number, end: number): TableRefs {
  const { tokens } = view;
  const result: TableRefs = {
    refs: [], commaJoins: 0, joins: 0, natural: false, usingColumns: new Set(), onRanges: [], nameTokens: new Set(),
  };
  let expectRef = true;
  let joinKind = "";
  let onStart = -1;
  let afterComma = false;
  /** A comma ref that reads from the row before it is no join without a condition. */
  const dropCommaJoin = (): void => {
    if (afterComma) {
      result.commaJoins--;
      afterComma = false;
    }
  };

  const closeOn = (at: number): void => {
    if (onStart !== -1) {
      result.onRanges.push([onStart, at]);
      const last = result.refs[result.refs.length - 1];
      if (last) {
        last.on = [onStart, at];
      }
      onStart = -1;
    }
  };

  for (let i = start; i < end; i++) {
    const t = tokens[i];
    if (expectRef) {
      if (isWord(t, "LATERAL")) {
        dropCommaJoin();
        continue;
      }
      if (isWord(t, "ONLY")) {
        continue;
      }
      expectRef = false;
      const ref: TableRef = { name: null, alias: null, derived: false, join: joinKind, conditioned: false };
      let j = i;
      if (t.kind === "open") {
        ref.derived = true;
        j = Math.min(t.match, end - 1);
      } else if (t.kind === "word" || t.kind === "ident" || t.kind === "dyn") {
        result.nameTokens.add(j);
        for (let next = nextNamePart(tokens, j); next !== -1 && next < end; next = nextNamePart(tokens, j)) {
          j = next;
          result.nameTokens.add(j);
        }
        ref.name = tokens[j].kind === "dyn" ? null : identName(tokens[j]);
        ref.nameAt = [i, j];
        if (tokens[j + 1]?.kind === "open" && j + 1 < end && !isWord(tokens[j + 2], ...TABLE_HINTS)) {
          // Table function (JSON_TABLE(...), generate_series(...)).
          dropCommaJoin();
          ref.name = null;
          ref.nameAt = undefined;
          ref.derived = true;
          j = Math.min(tokens[j + 1].match, end - 1);
        }
      } else {
        continue;
      }
      let k = j + 1;
      if (isWord(tokens[k], "AS") && k + 1 < end) {
        k++;
      }
      const aliasTok = tokens[k];
      if (k < end && aliasTok && (aliasTok.kind === "ident"
        || (aliasTok.kind === "word" && !TABLE_STOP_WORDS.has(aliasTok.upper) && !SQL_KEYWORDS.has(aliasTok.upper)))) {
        ref.alias = identName(aliasTok);
        result.nameTokens.add(k);
        j = k;
      }
      result.refs.push(ref);
      joinKind = "";
      afterComma = false;
      i = j;
      continue;
    }

    if (t.kind === "open") {
      i = Math.min(t.match, end);
      continue;
    }
    if (t.kind === "comma") {
      closeOn(i);
      result.commaJoins++;
      afterComma = true;
      expectRef = true;
      continue;
    }
    if (t.kind !== "word") {
      continue;
    }
    if (JOIN_MODIFIERS.has(t.upper)) {
      closeOn(i);
      if (t.upper === "NATURAL") {
        result.natural = true;
      }
      if (t.upper !== "OUTER") {
        joinKind = joinKind || t.upper;
      }
      continue;
    }
    if (t.upper === "JOIN" || t.upper === "STRAIGHT_JOIN") {
      closeOn(i);
      result.joins++;
      joinKind = joinKind || "INNER";
      expectRef = true;
      continue;
    }
    if (t.upper === "ON") {
      closeOn(i);
      onStart = i + 1;
      const last = result.refs[result.refs.length - 1];
      if (last) {
        last.conditioned = true;
      }
      continue;
    }
    if (t.upper === "USING") {
      closeOn(i);
      const next = tokens[i + 1];
      if (next && next.kind === "open") {
        const columns = tokens.slice(i + 2, Math.min(next.match, end))
          .filter((c) => c.kind === "word" || c.kind === "ident").map(identName);
        columns.forEach((name) => result.usingColumns.add(name));
        const last = result.refs[result.refs.length - 1];
        if (last) {
          last.conditioned = true;
          last.using = columns;
        }
        i = Math.min(next.match, end);
      } else {
        // DELETE FROM t USING t JOIN u ...: a new table list starts.
        expectRef = true;
      }
      continue;
    }
    if (t.upper === "USE" || t.upper === "FORCE" || t.upper === "IGNORE" || t.upper === "PARTITION") {
      // Index hints / partition selection: skip the following "(...)".
      continue;
    }
  }
  closeOn(end);
  return result;
}

/** Table names and aliases introduced by a block (FROM clause and UPDATE target list). */
export function blockAliases(view: SqlView, block: SqlBlock): Set<string> {
  const names = new Set<string>();
  const add = (refs: TableRefs): void => {
    for (const ref of refs.refs) {
      if (ref.name) {
        names.add(ref.name);
      }
      if (ref.alias) {
        names.add(ref.alias);
      }
    }
  };
  const from = findClause(block, "FROM");
  if (from) {
    add(tableRefs(view, from.start, from.end));
  }
  if (block.verb === "UPDATE") {
    const upd = findClause(block, "UPDATE");
    if (upd) {
      add(tableRefs(view, upd.start, upd.end));
    }
  }
  return names;
}

// ---------------------------------------------------------------------------
// LIMIT / OFFSET
// ---------------------------------------------------------------------------

export interface LimitInfo {
  count: number | null;
  offset: number | null;
}

/** Parse LIMIT n / LIMIT o, n / OFFSET o of a block. Unknown parts (placeholders) are null. */
export function limitInfo(view: SqlView, block: SqlBlock): LimitInfo | null {
  const { tokens } = view;
  const limit = findClause(block, "LIMIT");
  const offset = findClause(block, "OFFSET");
  if (!limit && !offset) {
    return null;
  }
  const num = (i: number): number | null => {
    const t = tokens[i];
    return t && t.kind === "number" && /^\d+$/.test(t.text) ? parseInt(t.text, 10) : null;
  };
  const info: LimitInfo = { count: null, offset: null };
  if (limit) {
    const items = splitByComma(tokens, limit.start, limit.end);
    if (items.length >= 2) {
      info.offset = num(items[0][0]);
      info.count = num(items[1][0]);
    } else if (items.length === 1) {
      info.count = num(items[0][0]);
    }
  }
  if (offset && offset.start < offset.end) {
    info.offset = num(offset.start);
  }
  return info;
}

/** Largest literal OFFSET in the SQL (OFFSET n or MySQL LIMIT n, m), or 0. */
export function maxOffset(view: SqlView): number {
  let max = 0;
  for (const block of allBlocks(view)) {
    const info = limitInfo(view, block);
    if (info && info.offset !== null && info.offset > max) {
      max = info.offset;
    }
  }
  return max;
}

/** OFFSET at or above this value is a LARGE_OFFSET warning (keyset advice is merged into it). */
export const LARGE_OFFSET_THRESHOLD = 1000;
/** OFFSET in [this, LARGE_OFFSET_THRESHOLD) gets the informational SUGGEST_KEYSET_PAGINATION hint. */
export const KEYSET_HINT_THRESHOLD = 100;

// ---------------------------------------------------------------------------
// Assignments vs comparisons
// ---------------------------------------------------------------------------

/** Words that end a SET list (unless they are the name being assigned to). */
const ASSIGNMENT_LIST_END = new Set([
  "WHERE", "FROM", "WHEN", "ON", "ORDER", "LIMIT", "RETURNING", "OUTPUT", "SELECT", "INSERT", "UPDATE", "DELETE",
]);

/**
 * Token indices of "=" operators that are assignments: the first "=" of each
 * item of any SET list (UPDATE, also in CTE bodies and MERGE, INSERT ... SET,
 * ON CONFLICT DO UPDATE, SET @v), of ON DUPLICATE KEY UPDATE, the "@name ="
 * arguments of EXEC, and every ":=". Every other "=" is a comparison.
 */
export function assignmentOperators(view: SqlView): Set<number> {
  const { tokens } = view;
  const out = new Set<number>();
  let inExec = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === "semi") {
      inExec = false;
    } else if (isWord(t, "EXEC", "EXECUTE")) {
      inExec = true;
    } else if (t.kind === "op" && (t.text === ":=" || (inExec && t.text === "=" && tokens[i - 1]?.text.startsWith("@")))) {
      out.add(i);
    } else if ((isWord(t, "SET") && tokens[i - 1]?.kind !== "dot")
      || (isWord(t, "UPDATE") && isWord(tokens[i - 1], "KEY") && isWord(tokens[i - 2], "DUPLICATE"))) {
      addListAssignments(tokens, i + 1, out);
    }
  }
  return out;
}

/** Walk the "a = x, b = y" list starting at `from`. */
function addListAssignments(tokens: SqlToken[], from: number, out: Set<number>): void {
  let awaitingTarget = true;
  let cases = 0;
  for (let i = from; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === "open") {
      i = Math.min(t.match, tokens.length);
    } else if (t.kind === "close" || t.kind === "semi") {
      return;
    } else if (t.kind === "comma") {
      awaitingTarget ||= cases === 0;
    } else if (awaitingTarget && t.kind === "op" && t.text === "=") {
      out.add(i);
      awaitingTarget = false;
    } else if (t.kind === "word" && tokens[i - 1]?.kind !== "dot") {
      if (t.upper === "CASE") {
        cases++;
      } else if (t.upper === "END" && cases > 0) {
        cases--;
      } else if (t.upper === "SET") {
        return;
      } else if (cases === 0 && ASSIGNMENT_LIST_END.has(t.upper) && i !== from && tokens[i - 1]?.kind !== "comma") {
        return;
      }
    }
  }
}

/** Statement verb of a top-level statement (after a leading WITH clause). */
export function statementVerb(view: SqlView, statementId: number): string {
  const scope = view.scopes[statementId];
  return scope.blocks[0]?.verb ?? "";
}

// ---------------------------------------------------------------------------
// Facts shared by several rule files
// ---------------------------------------------------------------------------

export interface StarUsage {
  /** SELECT * in a statement-level query block. */
  outer: boolean;
  /** SELECT * in a subquery / CTE body / derived table (EXISTS (SELECT * ...) excluded). */
  inner: boolean;
}

/** Where SELECT * (or t.*) is used. EXISTS (SELECT * ...) is idiomatic and ignored. */
export function starUsage(view: SqlView): StarUsage {
  const usage: StarUsage = { outer: false, inner: false };
  for (const block of allBlocks(view)) {
    const list = selectList(view, block);
    if (!list || !list.items.some(item => item.star)) {
      continue;
    }
    const scope = view.scopes[block.scope];
    if (scope.kind === "statement") {
      usage.outer = true;
    } else if (!isWord(scope.prev ?? undefined, "EXISTS")) {
      usage.inner = true;
    }
  }
  return usage;
}

/** Token indices of RAND() / RANDOM() / NEWID() calls used as ORDER BY items. */
export function orderByRandomCalls(view: SqlView): number[] {
  const { tokens } = view;
  const out: number[] = [];
  for (const block of allBlocks(view)) {
    const clause = findClause(block, "ORDER BY");
    if (!clause) {
      continue;
    }
    for (const [s] of splitByComma(tokens, clause.start, clause.end)) {
      if (isWord(tokens[s], "RAND", "RANDOM", "NEWID") && tokens[s + 1]?.kind === "open") {
        out.push(s);
      }
    }
  }
  return out;
}

const WRITE_VERBS = new Set(["UPDATE", "DELETE", "INSERT", "REPLACE", "MERGE"]);

/** Does the statement change rows itself, directly or in a data-modifying CTE? */
function writesRows(view: SqlView, statementId: number): boolean {
  const { tokens } = view;
  const { start, end } = view.scopes[statementId];
  if (WRITE_VERBS.has(statementVerb(view, statementId))) {
    return true;
  }
  for (let i = start + 1; i < end; i++) {
    if (tokens[i].kind === "open" && isWord(tokens[i - 1], "AS", "MATERIALIZED")
      && isWord(tokens[i + 1], "UPDATE", "DELETE", "INSERT")) {
      return true;
    }
  }
  return false;
}

/**
 * Locking read clause of the SQL ("FOR UPDATE", "FOR SHARE", "LOCK IN SHARE
 * MODE", ...) or null. Locks inside a writing statement do not count: the
 * statement holds them until its own changes are committed.
 */
export function lockingClause(view: SqlView): string | null {
  const { tokens } = view;
  const writing = new Set(view.statements.filter(id => writesRows(view, id)));
  // Parents are created before their children, so one pass finds each scope's statement.
  const statementOf: number[] = [];
  for (const scope of view.scopes) {
    statementOf[scope.id] = scope.parent === -1 ? scope.id : statementOf[scope.parent];
  }
  for (const block of allBlocks(view)) {
    if (writing.has(statementOf[block.scope])) {
      continue;
    }
    for (const clause of block.clauses) {
      if (clause.name === "FOR") {
        const words: string[] = ["FOR"];
        for (let i = clause.start; i < clause.end && words.length < 4; i++) {
          const t = tokens[i];
          if (!isWord(t, "UPDATE", "SHARE", "NO", "KEY")) {
            break;
          }
          words.push(t.upper);
        }
        return words.join(" ");
      }
      if (clause.name === "LOCK") {
        return "LOCK IN SHARE MODE";
      }
    }
  }
  return null;
}

/** Name of the CTE whose body opens at `open` ("name AS (", "name (cols) AS ("), or null. */
function cteName(tokens: SqlToken[], open: number): string | null {
  let k = open - 1;
  if (isWord(tokens[k], "MATERIALIZED")) {
    k -= isWord(tokens[k - 1], "NOT") ? 2 : 1;
  }
  if (!isWord(tokens[k], "AS")) {
    return null;
  }
  k--;
  if (tokens[k]?.kind === "close" && tokens[k].match > 0) {
    k = tokens[k].match - 1;
  }
  const name = tokens[k];
  return name && (name.kind === "word" || name.kind === "ident") ? identName(name) : null;
}

/**
 * Token indices of the UNIONs that could be written as UNION ALL: those without
 * ALL / DISTINCT, except in the body of a recursive CTE, where removing
 * duplicates is what ends the recursion on cyclic data.
 */
export function replaceableUnions(view: SqlView): number[] {
  const { tokens } = view;
  const recursive = tokens.some((t, i) => isWord(t, "WITH") && isWord(tokens[i + 1], "RECURSIVE"));
  interface Group { name: string | null; unions: number[]; refersToItself: boolean }
  const groups: Group[] = [];
  const openCtes = new Map<string, Group[]>();
  const found: number[] = [];
  const close = (group: Group): void => {
    if (group.name !== null) {
      openCtes.get(group.name)!.pop();
    }
    if (!group.refersToItself) {
      for (const i of group.unions) {
        found.push(i);
      }
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === "open") {
      const name = recursive ? cteName(tokens, i) : null;
      const group: Group = { name, unions: [], refersToItself: false };
      groups.push(group);
      if (name !== null) {
        const sameName = openCtes.get(name) ?? [];
        sameName.push(group);
        openCtes.set(name, sameName);
      }
    } else if (t.kind === "close") {
      const group = groups.pop();
      if (group) {
        close(group);
      }
    } else if (isWord(t, "UNION") && !isWord(tokens[i + 1], "ALL", "DISTINCT")) {
      (groups[groups.length - 1]?.unions ?? found).push(i);
    } else if ((t.kind === "word" || t.kind === "ident")
      && (tokens[i - 1]?.kind === "comma" || isWord(tokens[i - 1], "FROM", "JOIN"))) {
      const sameName = openCtes.get(identName(t));
      if (sameName && sameName.length > 0) {
        sameName[sameName.length - 1].refersToItself = true;
      }
    }
  }
  while (groups.length > 0) {
    close(groups.pop()!);
  }
  return found.sort((a, b) => a - b);
}
