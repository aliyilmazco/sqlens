/**
 * What the hover, the safety report and the static plan tell about a statement:
 * its type, its tables and the columns it selects. Dynamic parts of the SQL
 * keep their PHP source (`{$wpdb->prefix}orders`).
 */

import {
  allBlocks, findClause, isWord, selectList, skipGroup, SqlBlock, SqlToken, sqlView, SqlView, tableRefs,
} from "./rules/ruleSql";

export interface SqlSummary {
  /** SELECT, INSERT, ...; empty when the text is not a whole statement, such as a raw fragment. */
  type: string;
  tables: string[];
  /** Items of the SELECT list. */
  columns: string[];
}

/** First words of the statements that MySQL, PostgreSQL and the other databases know. */
const STATEMENT_WORDS = new Set([
  "SELECT", "INSERT", "UPDATE", "DELETE", "REPLACE", "MERGE", "UPSERT", "CREATE", "DROP", "ALTER", "TRUNCATE", "RENAME",
  "SHOW", "EXPLAIN", "DESCRIBE", "DESC", "SET", "USE", "CALL", "EXEC", "EXECUTE", "PREPARE", "DEALLOCATE", "DECLARE",
  "BEGIN", "START", "COMMIT", "ROLLBACK", "SAVEPOINT", "RELEASE", "LOCK", "UNLOCK", "GRANT", "REVOKE",
  "ANALYZE", "OPTIMIZE", "REPAIR", "CHECK", "CHECKSUM", "VACUUM", "FLUSH", "KILL", "LOAD", "COPY", "HANDLER",
  "LISTEN", "NOTIFY", "VALUES", "TABLE",
]);

/** Words between a verb and the table it works on. */
const TARGET_MODIFIERS = [
  "LOW_PRIORITY", "HIGH_PRIORITY", "DELAYED", "QUICK", "IGNORE", "ONLY", "INTO", "FROM", "IF", "NOT", "EXISTS",
];

const MAX_COLUMN_LENGTH = 60;
const MAX_LISTED = 12;

/** Names for one line of text. */
export function listNames(names: readonly string[]): string {
  const more = names.length - MAX_LISTED;
  return more > 0 ? `${names.slice(0, MAX_LISTED).join(", ")} and ${more} more` : names.join(", ");
}

function commonPrefix(a: string, b: string): string {
  let length = 0;
  while (length < a.length && a[length] === b[length]) {
    length++;
  }
  return a.slice(0, length);
}

/** SQL as it reads best on its own: without the indentation of the PHP code around it. */
export function dedentSql(sql: string): string {
  // The first line follows the opening quote, unless the string begins with a line break.
  const startsBelow = /^[^\S\n]*\n/.test(sql);
  const lines = sql.trimEnd().replace(/^(?:[^\S\n]*\n)+/, "").split(/\r?\n/);
  const indented = lines.slice(startsBelow ? 0 : 1).filter((line) => line.trim() !== "");
  const indent = indented.map((line) => line.slice(0, line.length - line.trimStart().length)).reduce(commonPrefix, indented[0] ?? "");
  return lines
    .map((line, i) => (i === 0 && !startsBelow) || !line.startsWith(indent) ? line.trimStart() : line.slice(indent.length))
    .join("\n");
}

export function summarizeSql(sql: string): SqlSummary {
  const view = sqlView(sql);
  const main = mainBlock(view);
  const type = main ? statementType(view, main) : "";
  return {
    type,
    tables: tableNames(view),
    columns: main && type === "SELECT" ? columnNames(view, main) : [],
  };
}

/** The block that gives the first statement its type; parentheses around a query do not count. */
function mainBlock(view: SqlView): SqlBlock | undefined {
  let scope = view.scopes[view.statements[0]];
  while (scope && view.tokens[scope.start]?.kind === "open" && view.subqueryAt[scope.start] !== -1) {
    scope = view.scopes[view.subqueryAt[scope.start]];
  }
  return scope?.blocks[0];
}

function statementType({ tokens }: SqlView, { start, verb }: SqlBlock): string {
  const first = tokens[start];
  if (first?.kind !== "word") {
    return "";
  }
  if (first.upper === "WITH") {
    return verb;
  }
  if (first.upper === "START") {
    return "START TRANSACTION";
  }
  return STATEMENT_WORDS.has(first.upper) ? first.upper : "";
}

function columnNames(view: SqlView, block: SqlBlock): string[] {
  return (selectList(view, block)?.items ?? []).map(({ start, end }) => {
    const text = textOf(view, start, end).replace(/\s+/g, " ");
    return text.length > MAX_COLUMN_LENGTH ? `${text.slice(0, MAX_COLUMN_LENGTH - 1)}…` : text;
  });
}

/** Tables of the statement and its subqueries in source order, without the names WITH defines. */
function tableNames(view: SqlView): string[] {
  const { tokens } = view;
  const names: string[] = [];
  const add = ([first, last]: [number, number]): void => {
    const name = tokens.slice(first, last + 1).map(plainText).join("");
    if (name && !names.includes(name)) {
      names.push(name);
    }
  };
  for (const block of allBlocks(view)) {
    for (const [start, end] of tableLists(view, block)) {
      tableRefs(view, start, end).refs.forEach(({ nameAt }) => nameAt && add(nameAt));
    }
  }
  const temporary = commonTableNames(view);
  return names.filter((name) => !temporary.has(name.toLowerCase()));
}

/** Token ranges of a block in which tables are named, as in FROM. */
function tableLists({ tokens }: SqlView, block: SqlBlock): Array<[number, number]> {
  const lists: Array<[number, number]> = [];
  const verb = block.clauses[0];
  const from = findClause(block, "FROM");
  if (from) {
    lists.push([from.start, from.end]);
  }
  if (!verb || block.verb === "SELECT") {
    return lists;
  }
  const target = (at: number, end: number): number => {
    while (at < end && isWord(tokens[at], ...TARGET_MODIFIERS)) {
      at++;
    }
    return at;
  };
  if (block.verb === "UPDATE") {
    lists.push([target(verb.start, verb.end), verb.end]);
  } else if (block.verb === "INSERT" || block.verb === "REPLACE" || block.verb === "MERGE") {
    // INSERT INTO t (a, b): the parentheses hold columns, t is no function.
    const { start, end } = findClause(block, "INTO") ?? verb;
    const at = target(start, end);
    lists.push([at, nameEnd(tokens, at, end)]);
  } else if (block.verb !== "DELETE") {
    // DROP TABLE a, b / TRUNCATE a / CREATE TABLE a (...) / DESCRIBE a
    const range = tokens.slice(verb.start, verb.end);
    const keyword = range.findIndex((t) => isWord(t, "TABLE", "TABLES"));
    if (keyword !== -1 || ["TRUNCATE", "DESCRIBE", "DESC"].includes(block.verb)) {
      let at = target(verb.start + keyword + 1, verb.end);
      for (;;) {
        const end = nameEnd(tokens, at, verb.end);
        lists.push([at, end]);
        if (tokens[end]?.kind !== "comma" || end >= verb.end) {
          break;
        }
        at = end + 1;
      }
    }
  }
  return lists;
}

/** Index after the name that starts at `at`, with its schema and the dynamic parts in it. */
function nameEnd(tokens: readonly SqlToken[], at: number, end: number): number {
  let i = at;
  while (i < end && ["word", "ident", "dyn"].includes(tokens[i].kind)
    && (i === at || tokens[i - 1].kind === "dot" || tokens[i].start === tokens[i - 1].end)) {
    i++;
    if (tokens[i]?.kind === "dot" && i < end) {
      i++;
    }
  }
  return i;
}

/** `x` and `y` of WITH x AS (...), y (a, b) AS MATERIALIZED (...). */
function commonTableNames(view: SqlView): Set<string> {
  const { tokens, scopeOf, subqueryAt } = view;
  const names = new Set<string>();
  const withs = new Set<number>();
  tokens.forEach((token, i) => {
    if (isWord(token, "WITH")) {
      withs.add(scopeOf[i]);
    }
    if (!withs.has(scopeOf[i]) || (token.kind !== "word" && token.kind !== "ident")) {
      return;
    }
    let at = tokens[i + 1]?.kind === "open" ? skipGroup(tokens, i + 1) : i + 1;
    if (!isWord(tokens[at], "AS")) {
      return;
    }
    do {
      at++;
    } while (isWord(tokens[at], "NOT", "MATERIALIZED"));
    if (tokens[at]?.kind === "open" && subqueryAt[at] !== -1) {
      names.add(plainText(token).toLowerCase());
    }
  });
  return names;
}

function textOf({ sql, tokens }: SqlView, start: number, end: number): string {
  return sql.slice(tokens[start].start, tokens[end - 1].end);
}

/** A name without its quotes. */
function plainText({ kind, text }: SqlToken): string {
  return kind === "ident" ? text.replace(/^[`"[]|[`"\]]$/g, "") : text;
}
