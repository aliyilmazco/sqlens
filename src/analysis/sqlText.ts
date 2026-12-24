/**
 * Position-preserving masking of SQL text for regex-based rules.
 *
 * Rules that look for keywords (DELETE ... WHERE, ; , TRUNCATE, UNION ...) must
 * not match text inside comments or string literals. These helpers replace
 * those regions with spaces (newlines are kept), so offsets, line numbers and
 * lengths stay identical to the original SQL.
 *
 * Lexing follows MySQL conventions, which is what PHP code mostly targets:
 *   - "-- " (dash dash + whitespace or end of input) and "#" start line comments,
 *     except where "#" is a PostgreSQL operator or a SQL Server temp table name
 *   - block comments are not nested
 *   - '...' and "..." are string literals with backslash escapes and doubled quotes
 *   - `...` are identifiers and are never masked
 *
 * When that leaves a string unclosed, the SQL is read again the standard way
 * (PostgreSQL, SQLite): no backslash escapes and "--" always starts a comment.
 */

export interface MaskOptions {
  /** Also blank out the contents of string literals (quotes are kept). */
  strings: boolean;
}

/** `data #> '{a}'`, `#>> $1`, `#- ?`: PostgreSQL operators followed by a path operand. */
const HASH_OPERATOR_RE = /^#(?:>>?|-)\s*(?:['$?:%({]|array\b)/i;

/** `#tmp` / `##tmp` where only a table name can stand. */
const TEMP_TABLE_RE =
  /(?:^|[^\w$])(?:from|join|into|update|table|exists|delete|insert|merge|using)\s+##?([a-z_]\w*)/gi;

/**
 * Tells for each "#" in `sql` whether it starts a comment. It does in MySQL,
 * but PostgreSQL has `#>`, `#>>` and `#-` operators and SQL Server names
 * temporary tables `#orders`. The dialect is unknown, so the context decides.
 */
export function createHashClassifier(sql: string): (index: number) => boolean {
  let tempTables: Set<string> | undefined;

  return (index) => {
    if (HASH_OPERATOR_RE.test(sql.slice(index, index + 24))) {
      return false;
    }
    const name = /^##?([a-z_]\w*)/i.exec(sql.slice(index, index + 130))?.[1].toLowerCase();
    if (name === undefined) {
      return true;
    }
    tempTables ??= new Set([...sql.matchAll(TEMP_TABLE_RE)].map((match) => match[1].toLowerCase()));
    return !tempTables.has(name);
  };
}

function blank(text: string): string {
  return text.replace(/[^\n]/g, " ");
}

export function maskSql(sql: string, options: MaskOptions): string {
  if (!sql) {
    return "";
  }

  const mysql = lexSql(sql, options, false);
  if (!mysql.unclosed) {
    return mysql.text;
  }
  // 'C:\' or --it's: broken for MySQL, but maybe complete standard SQL.
  const standard = lexSql(sql, options, true);
  return standard.unclosed ? mysql.text : standard.text;
}

/** One masking pass; `unclosed` tells that a string literal never ended. */
function lexSql(sql: string, options: MaskOptions, standard: boolean): { text: string; unclosed: boolean } {
  const isHashComment = createHashClassifier(sql);
  let out = "";
  let unclosed = false;
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1] ?? "";

    // Line comments: "-- " / "--" at end, and "#".
    if ((ch === "-" && next === "-" && (standard || /^(\s|$)/.test(sql[i + 2] ?? ""))) || (ch === "#" && isHashComment(i))) {
      const end = sql.indexOf("\n", i);
      const stop = end === -1 ? sql.length : end;
      out += blank(sql.slice(i, stop));
      i = stop;
      continue;
    }

    // Block comments (including MySQL /*! ... */ and optimizer hints).
    if (ch === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      const stop = end === -1 ? sql.length : end + 2;
      out += blank(sql.slice(i, stop));
      i = stop;
      continue;
    }

    // Backtick identifiers are copied verbatim.
    if (ch === "`") {
      const end = sql.indexOf("`", i + 1);
      const stop = end === -1 ? sql.length : end + 1;
      out += sql.slice(i, stop);
      i = stop;
      continue;
    }

    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "\\" && !standard) {
          j += 2;
          continue;
        }
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      const closed = j < sql.length;
      unclosed ||= !closed;
      const contentEnd = Math.min(j, sql.length);
      const content = sql.slice(i + 1, contentEnd);
      out += ch + (options.strings ? blank(content) : content) + (closed ? ch : "");
      i = closed ? j + 1 : sql.length;
      continue;
    }

    out += ch;
    i++;
  }

  return { text: out, unclosed };
}

/** Comments blanked; string literals kept. */
export function maskSqlComments(sql: string): string {
  return maskSql(sql, { strings: false });
}

/** Comments and string literal contents blanked (quotes kept). */
export function maskSqlLiterals(sql: string): string {
  return maskSql(sql, { strings: true });
}
