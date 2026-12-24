import { SQLCall } from "../phpAst";
import { SqlToken, SqlView, isWord, stringContent } from "./ruleSql";

/**
 * Where in a PHP-built query could a bound parameter replace a PHP value?
 * Names (tables, columns, prefixes), whole clauses and numeric casts cannot be
 * bound, so they are no reason to suggest prepared statements.
 */

/** PHP interpolation / concatenation markers in the SQL text. */
const PHP_PART_RE = /\$[A-Za-z_{]|\{\$|\[EXPR\]/;
/** A PHP variable with its property / method chain, braces included. */
const PHP_VARIABLE_RE = /\{?\$\w+(?:(?:->|::)\w+(?:\(\))?)*\}?/g;
/** table, prefix, userTable, table_prefix, getTable: names of tables (not tableId or suitable). */
const TABLE_MEMBER_RE = /(?:^|_|[a-z](?=[TP]))(?:[Tt]able(?:_?[Nn]ame|_?[Pp]refix)?|[Pp]refix)$/;
/** A %s (not %%s) left for sprintf to fill. */
const SPRINTF_STRING_RE = /(?<!%)(?:%%){0,8}%(?:\d+\$)?s/;
/** Keywords after which an expression is a value. */
const VALUE_INTRODUCERS = [
  "LIKE", "ILIKE", "RLIKE", "REGEXP", "BETWEEN", "LIMIT", "OFFSET", "INTERVAL", "THEN", "ELSE", "WHEN", "VALUES", "VALUE",
];
/** Words that can precede "(" without being a function call. */
const NOT_FUNCTIONS = [
  "IN", "VALUES", "VALUE", "AND", "OR", "NOT", "WHERE", "ON", "SELECT", "FROM", "EXISTS", "AS", "BY", "HAVING",
  "ANY", "ALL", "SOME", "UNION", "JOIN", "SET",
];
/** Words whose following "name (" lists columns: INSERT INTO t (a, b). */
const NAME_LIST_OWNERS = ["INTO", "TABLE", "UPDATE", "REFERENCES", "EXISTS", "INDEX", "KEY", "REPLACE"];
const PHP_NUMERIC_CASTS = ["INTVAL", "FLOATVAL", "BOOLVAL"];

export function findBindableValue(sqlCall: SQLCall, view: SqlView): boolean {
  const signals = sqlCall.safetySignals;
  // Every dynamic part was proven numeric.
  if (signals.hasLegacySafeHandling && signals.hasNumericValidation && !signals.hasEscaping) {
    return false;
  }
  const { tokens } = view;
  // Most queries have no PHP parts: only then is the structure worth reading.
  let slots: ((i: number) => boolean) | undefined;
  return tokens.some((t, i) => {
    if (t.kind === "string") {
      return hasPhpValue(stringContent(t), sqlCall.usesSprintfInterpolation);
    }
    const isValue = t.kind === "dyn"
      ? hasPhpValue(t.text, false)
      : t.kind === "param" && sqlCall.usesSprintfInterpolation && SPRINTF_STRING_RE.test(t.text);
    return isValue && !isPartOfName(tokens, i) && (slots ??= valueSlots(view))(i);
  });
}

function hasPhpValue(text: string, usesSprintf: boolean): boolean {
  const values = text.replace(PHP_VARIABLE_RE, variable => (isTableName(variable) ? "" : variable));
  return PHP_PART_RE.test(values) || (usesSprintf && SPRINTF_STRING_RE.test(text));
}

/** {$wpdb->posts}, {$this->table}, $table_prefix */
function isTableName(variable: string): boolean {
  const names = variable.match(/\w+/g)!;
  return (names[0] === "wpdb" && names.length > 1) || TABLE_MEMBER_RE.test(names[names.length - 1].slice(-64));
}

/** "{$p}users", "wp_$name", "$table.id": a piece of a name. */
function isPartOfName(tokens: SqlToken[], i: number): boolean {
  const t = tokens[i];
  const prev = tokens[i - 1];
  const next = tokens[i + 1];
  if (prev?.kind === "dot" || next?.kind === "dot") {
    return true;
  }
  const isName = (other: SqlToken): boolean => other.kind === "word" || other.kind === "ident";
  return (!!next && next.start === t.end && isName(next)) || (!!prev && prev.end === t.start && isName(prev));
}

/**
 * Tells whether the expression starting at a token stands in a value position.
 * The answer for each "(" is computed once, left to right, so long lists stay
 * linear.
 */
function valueSlots(view: SqlView): (i: number) => boolean {
  const { tokens } = view;
  /** For each "(": may its content be values? */
  const open = new Map<number, boolean>();
  /** For each token: the innermost "(" around it, or -1. */
  const parent = new Int32Array(tokens.length).fill(-1);

  const isCall = (p: number): boolean => {
    const name = tokens[p - 1];
    return !!name && name.kind === "word" && !NOT_FUNCTIONS.includes(name.upper)
      && !isWord(tokens[p - 2], ...NAME_LIST_OWNERS) && tokens[p - 2]?.kind !== "dot";
  };

  const isSlot = (i: number): boolean => {
    const prev = tokens[i - 1];
    if (!prev) {
      return false;
    }
    switch (prev.kind) {
      case "op":
        // "SELECT * $rest" is not a multiplication.
        return prev.text !== "::" && !(prev.text === "*" && (isWord(tokens[i - 2], "SELECT") || tokens[i - 2]?.kind === "comma"));
      case "word":
        return VALUE_INTRODUCERS.includes(prev.upper) || (prev.upper === "AND" && isWord(tokens[i - 3], "BETWEEN"));
      case "open":
        return open.get(i - 1) === true;
      case "comma": {
        const p = parent[i];
        // Outside parentheses only "LIMIT 10, $count" takes a value after a comma.
        return p === -1 ? isWord(tokens[i - 3], "LIMIT") : open.get(p) === true || isCall(p);
      }
      default:
        return false;
    }
  };

  const stack: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === "close") {
      stack.pop();
    }
    parent[i] = stack.length > 0 ? stack[stack.length - 1] : -1;
    if (t.kind !== "open") {
      continue;
    }
    const prev = tokens[i - 1];
    if (isWord(prev, "IN", "VALUES", "VALUE", "AGAINST")) {
      open.set(i, true);
    } else if (prev?.kind === "comma" && tokens[i - 2]?.kind === "close") {
      // The next row of VALUES (...), (...)
      open.set(i, open.get(tokens[i - 2].match) === true);
    } else if (isCall(i)) {
      open.set(i, !isWord(prev, ...PHP_NUMERIC_CASTS) && isSlot(i - 1));
    } else {
      open.set(i, isSlot(i));
    }
    stack.push(i);
  }
  // intval(...) rendered into the SQL text is a numeric value in all its arguments.
  return (i) => !isWord(tokens[parent[i] - 1], ...PHP_NUMERIC_CASTS) && isSlot(i);
}
