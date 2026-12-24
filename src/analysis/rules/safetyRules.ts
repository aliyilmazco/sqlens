import { CONTEXT_LINES, SQLCall } from "../phpAst";
import { AntiPattern, RuleChecker } from "./ruleTypes";
import {
  SQL_KEYWORDS, SqlBlock, SqlToken, SqlView, findClause, identName, isWord, sqlView, stringContent, tableRefs, topLevel,
} from "./ruleSql";
import { PhpStatement, bySource, enclosingFunctionCode, maskPhp, splitPhpStatements } from "./rulePhp";

type Finding = Pick<AntiPattern, "severity" | "message" | "suggestion">;

/** What ERROR_DISCLOSURE reads from the PHP code, each computed at most once per query. */
interface PhpFacts {
  /** Source of the query's own function, or undefined at the top level. */
  ownFunction: () => string | undefined;
  /** Names of the variables caught there. */
  caught: () => Set<string>;
}

/** A function's source with comments blanked. */
const commentFree = bySource(source => maskPhp(source, false).replace(/\r/g, ""));

/** Names of the variables caught in the source. */
const caughtNames = bySource((source) => {
  const headers = [...maskPhp(source, true).matchAll(/\bcatch\s*\(([^()]*)\)/gi)];
  return headers.flatMap(([, header]) => header.match(/\$\w+/g) ?? []).map(name => name.slice(1));
});

type Place = Pick<SQLCall, "line" | "column">;

function isBefore(a: Place, b: Place): boolean {
  return a.line < b.line || (a.line === b.line && a.column < b.column);
}

/** Position in the file of an offset in the code around a query. */
function placeIn(sqlCall: SQLCall, offset: number): Place {
  const lines = sqlCall.surroundingCode.slice(0, offset).split("\n");
  const firstLine = Math.max(sqlCall.line - CONTEXT_LINES, 1);
  return { line: firstLine + lines.length - 1, column: lines[lines.length - 1].length };
}

function once<T>(compute: () => T): () => T {
  let result: { value: T } | undefined;
  return () => (result ??= { value: compute() }).value;
}

export class SafetyRuleChecker implements RuleChecker {
  category = "safety" as const;

  /** Output constructs that send text to the client. */
  private static readonly OUTPUT_SINK_RE = /(?:^|[^\w$>:\\])(?:echo|print|printf|vprintf|die|exit|var_dump|print_r|var_export|wp_die|wp_send_json_error|wp_send_json)\b|->\s*json\s*\(/i;
  /** Database error details: error functions, exception messages, error properties. */
  private static readonly ERROR_SOURCE_RE = /\b(?:mysql_error|mysqli_error|mysqli_connect_error|mysqli_stmt_error|pg_last_error|pg_result_error|sqlsrv_errors|oci_error)\s*\(|->\s*(?:errorInfo|getMessage|getTraceAsString|last_error|connect_error)\b|->\s*error\b(?!\s*\()|SQLSTATE/i;
  /** $db->error(), $this->conn->error(): a method, so the receiver must look like a database. */
  private static readonly ERROR_METHOD_RE = /\b(\w+)(?:\(\))?\s*->\s*error\s*\(/gi;
  private static readonly DB_RECEIVER_RE = /db|conn|^con$|link|sql|pdo|stmt|statement/i;
  /** The exception itself, not $e['title'] or $e->getCode(); counts only if caught. */
  private static readonly EXCEPTION_VAR_RE = /\$(e|ex|exception)\b(?!\s*(?:->|\[|::))/g;
  /** Where the code around a query must not be searched past: a function declaration. */
  private static readonly FUNCTION_DECLARATION_RE = /^\s*(?:(?:public|private|protected|static|final|abstract)\s+)*function\b/i;
  /** print_r($x, true) / var_export($x, true) return a string instead of printing it. */
  private static readonly RETURNING_DUMP_RE = /\b(?:print_r|var_export)\s*\([^;]{0,200}?,\s*(?:true|1)\s*\)/gi;

  private static readonly NON_COLUMN_DROPS = new Set([
    "INDEX", "KEY", "FOREIGN", "PRIMARY", "CONSTRAINT", "CHECK", "PARTITION", "DEFAULT", "NOT", "IDENTITY",
    "EXPRESSION", "UNIQUE", "FULLTEXT", "SPATIAL", "SYSTEM", "PERIOD", "TRIGGER",
  ]);

  check(sqlCall: SQLCall): AntiPattern[] {
    const view = sqlView(sqlCall.sql);
    const patterns: AntiPattern[] = [];

    patterns.push(...this.checkUnfilteredWrites(sqlCall, view));
    patterns.push(...this.checkDestructiveDDL(sqlCall, view));
    patterns.push(...this.checkInsertNoColumns(sqlCall, view));
    patterns.push(...this.checkErrorDisclosure(sqlCall));
    patterns.push(...this.checkReplaceStatement(sqlCall, view));
    patterns.push(...this.checkAlterTable(sqlCall, view));

    return patterns;
  }

  // -------------------------------------------------------------------------
  // UPDATE_NO_WHERE / DELETE_NO_WHERE
  // -------------------------------------------------------------------------

  private checkUnfilteredWrites(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const out: AntiPattern[] = [];
    const seen = new Set<string>();
    for (const id of view.statements) {
      const block = view.scopes[id].blocks[0];
      if (!block || (block.verb !== "UPDATE" && block.verb !== "DELETE")) {
        continue;
      }
      if (seen.has(block.verb)) {
        continue;
      }
      const finding = this.unfilteredWrite(view, block);
      if (!finding) {
        continue;
      }
      seen.add(block.verb);
      const where = { category: "safety" as const, line: sqlCall.line, column: sqlCall.column, ...finding };
      out.push(block.verb === "UPDATE"
        ? { type: "UPDATE_NO_WHERE", ...where }
        : { type: "DELETE_NO_WHERE", ...where });
    }
    return out;
  }

  private unfilteredWrite(view: SqlView, block: SqlBlock): Finding | null {
    const { tokens } = view;
    const verb = block.verb;
    const effect = verb === "UPDATE" ? "modify every row in the table" : "remove every row from the table";
    const action = verb === "UPDATE" ? "updated" : "deleted";

    const where = findClause(block, "WHERE");
    if (where) {
      if (this.isAlwaysTrue(tokens, where.start, where.end)) {
        return {
          severity: "warning",
          message: `${verb} with an always-true WHERE condition (such as WHERE 1=1) will ${effect}.`,
          suggestion: `Add a real condition that limits which rows are ${action}`,
        };
      }
      return null;
    }

    // UPDATE a JOIN b ON ... / DELETE a FROM a JOIN b ON ...: the inner join limits the rows.
    const refsClause = verb === "UPDATE" ? findClause(block, "UPDATE") : findClause(block, "FROM");
    if (refsClause) {
      const refs = tableRefs(view, refsClause.start, refsClause.end);
      if (refs.natural || refs.refs.some(r => r.conditioned && r.join === "INNER")) {
        return null;
      }
    }

    if (this.hasDynamicClause(view, block)) {
      return {
        severity: "warning",
        message: `${verb} has no visible WHERE clause; the filter seems to come from a dynamic part of the query. If that part is empty, the statement will ${effect}.`,
        suggestion: "Make sure the dynamic condition always produces a non-empty WHERE clause",
      };
    }

    if (findClause(block, "LIMIT")) {
      return {
        severity: "info",
        message: `${verb} without WHERE clause. LIMIT bounds the number of rows, but every row is a candidate.`,
        suggestion: `Add a WHERE clause (and ORDER BY) to control which rows are ${action}`,
      };
    }

    return {
      severity: "error",
      message: `${verb} without WHERE clause will ${effect}.`,
      suggestion: `Add a WHERE clause to limit which rows are ${action}`,
    };
  }

  /** A dynamic token placed right after a complete expression (DELETE FROM logs $where). */
  private hasDynamicClause(view: SqlView, block: SqlBlock): boolean {
    const { tokens } = view;
    const scope = view.scopes[block.scope];
    for (const idx of scope.direct) {
      if (idx < block.start || idx >= block.end) {
        continue;
      }
      const t = tokens[idx];
      if (t.kind !== "dyn") {
        continue;
      }
      const prev = tokens[idx - 1];
      if (!prev || prev.end === t.start) {
        continue;
      }
      const endsExpression = ["number", "string", "ident", "dyn", "close", "param"].includes(prev.kind)
        || (prev.kind === "word" && !SQL_KEYWORDS.has(prev.upper));
      if (endsExpression) {
        return true;
      }
    }
    return false;
  }

  private isAlwaysTrue(tokens: SqlToken[], start: number, end: number): boolean {
    if (end - start > 64 || end <= start) {
      return false;
    }
    let s = start;
    let e = end;
    while (e - s >= 2 && tokens[s].kind === "open" && tokens[s].match === e - 1) {
      s++;
      e--;
    }
    if (s >= e) {
      return false;
    }
    const top = topLevel(tokens, s, e);
    const split = (word: string): Array<[number, number]> => {
      const parts: Array<[number, number]> = [];
      let from = s;
      for (const i of top) {
        if (isWord(tokens[i], word)) {
          parts.push([from, i]);
          from = i + 1;
        }
      }
      parts.push([from, e]);
      return parts;
    };
    const ors = split("OR");
    if (ors.length > 1) {
      return ors.some(([a, b]) => this.isAlwaysTrue(tokens, a, b));
    }
    const ands = split("AND");
    if (ands.length > 1) {
      return ands.every(([a, b]) => this.isAlwaysTrue(tokens, a, b));
    }
    const len = e - s;
    const first = tokens[s];
    if (len === 1) {
      return (first.kind === "number" && Number(first.text) !== 0) || isWord(first, "TRUE");
    }
    if (len === 3 && tokens[s + 1].kind === "op" && (tokens[s + 1].text === "=" || tokens[s + 1].text === "<=>")) {
      const right = tokens[s + 2];
      if (first.kind === "number" && right.kind === "number") {
        return Number(first.text) === Number(right.text);
      }
      if (first.kind === "string" && right.kind === "string") {
        return stringContent(first) === stringContent(right);
      }
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // DESTRUCTIVE_DDL / INSERT_NO_COLUMNS / REPLACE_STATEMENT
  // -------------------------------------------------------------------------

  /** Direct tokens of a statement, starting at its verb. */
  private statementTokens(view: SqlView, id: number): SqlToken[] {
    const scope = view.scopes[id];
    const block = scope.blocks[0];
    if (!block) {
      return [];
    }
    const verbClause = findClause(block, block.verb);
    const from = verbClause ? verbClause.kw : block.start;
    return scope.direct.filter(i => i >= from && i < block.end).map(i => view.tokens[i]);
  }

  private checkDestructiveDDL(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    for (const id of view.statements) {
      const verb = view.scopes[id].blocks[0]?.verb;
      if (verb !== "DROP" && verb !== "TRUNCATE") {
        continue;
      }
      const toks = this.statementTokens(view, id);
      let operation = "";
      if (verb === "DROP") {
        if (isWord(toks[1], "TABLE", "DATABASE", "SCHEMA")) {
          operation = `DROP ${toks[1].upper}`;
        }
      } else if (toks[1] && toks[1].kind !== "open") {
        operation = isWord(toks[1], "TABLE") ? "TRUNCATE TABLE" : "TRUNCATE";
      }
      if (!operation) {
        continue;
      }
      return [{
        type: "DESTRUCTIVE_DDL",
        category: "safety",
        severity: "error",
        message: `${operation} detected in application code. This is a destructive operation that cannot be undone.`,
        line: sqlCall.line,
        column: sqlCall.column,
        suggestion: "Use migration scripts for schema changes, not application code",
      }];
    }
    return [];
  }

  private checkInsertNoColumns(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    for (const id of view.statements) {
      if (view.scopes[id].blocks[0]?.verb !== "INSERT") {
        continue;
      }
      const toks = this.statementTokens(view, id);
      let k = 1;
      while (isWord(toks[k], "LOW_PRIORITY", "DELAYED", "HIGH_PRIORITY", "IGNORE")) {
        k++;
      }
      if (isWord(toks[k], "INTO")) {
        k++;
      }
      // Table name: words / identifiers / dynamic parts joined by dots or written together.
      let consumed = 0;
      while (toks[k]) {
        const t = toks[k];
        const prev = toks[k - 1];
        const joined = consumed === 0 || prev.kind === "dot" || prev.end === t.start;
        if ((t.kind === "word" || t.kind === "ident" || t.kind === "dyn") && joined) {
          consumed++;
          k++;
          continue;
        }
        if (t.kind === "dot" && consumed > 0) {
          k++;
          continue;
        }
        break;
      }
      if (consumed === 0) {
        continue;
      }
      if (isWord(toks[k], "PARTITION")) {
        k += 2;
      }
      if (isWord(toks[k], "VALUES", "VALUE")) {
        return [{
          type: "INSERT_NO_COLUMNS",
          category: "safety",
          severity: "warning",
          message: "INSERT without explicit column list is fragile. Schema changes will break this query.",
          line: sqlCall.line,
          column: sqlCall.column,
          suggestion: "Specify column names: INSERT INTO table (col1, col2) VALUES (...)",
        }];
      }
    }
    return [];
  }

  private checkReplaceStatement(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    for (const id of view.statements) {
      if (view.scopes[id].blocks[0]?.verb !== "REPLACE") {
        continue;
      }
      const toks = this.statementTokens(view, id);
      if (toks[1] && toks[1].kind === "open") {
        continue;
      }
      return [{
        type: "REPLACE_STATEMENT",
        category: "safety",
        severity: "warning",
        message: "REPLACE INTO deletes existing rows before inserting. This can trigger DELETE cascades and lose data.",
        line: sqlCall.line,
        column: sqlCall.column,
        suggestion: "Use INSERT ... ON DUPLICATE KEY UPDATE for safer upsert behavior",
      }];
    }
    return [];
  }

  // -------------------------------------------------------------------------
  // ERROR_DISCLOSURE
  // -------------------------------------------------------------------------

  private checkErrorDisclosure(sqlCall: SQLCall): AntiPattern[] {
    const ctx = sqlCall.surroundingCode;
    if (!ctx) { return []; }

    const facts = this.phpFacts(sqlCall);
    for (const stmt of splitPhpStatements(ctx)) {
      const bare = stmt.bare.replace(SafetyRuleChecker.RETURNING_DUMP_RE, m => " ".repeat(m.length));
      if (!SafetyRuleChecker.OUTPUT_SINK_RE.test(bare)) {
        continue;
      }
      if (!this.showsError(facts, stmt) || this.belongsToOtherQuery(sqlCall, stmt)) {
        continue;
      }
      return [{
        type: "ERROR_DISCLOSURE",
        category: "safety",
        severity: "warning",
        message: "SQL error message may be exposed to the user. This leaks database structure information.",
        line: sqlCall.line,
        column: sqlCall.column,
        suggestion: "Log errors server-side (error_log / logger). Show generic error messages to users",
      }];
    }
    return [];
  }

  private phpFacts(sqlCall: SQLCall): PhpFacts {
    const ownFunction = once(() => {
      const outermost = sqlCall.enclosingFunctions?.[sqlCall.enclosingFunctions.length - 1];
      return outermost && SafetyRuleChecker.FUNCTION_DECLARATION_RE.test(outermost)
        ? commentFree(outermost)
        : undefined;
    });
    const caught = once(() => {
      const own = ownFunction();
      const sources = own !== undefined ? [own] : [sqlCall.surroundingCode, enclosingFunctionCode(sqlCall) ?? ""];
      return new Set(sources.flatMap(caughtNames));
    });
    return { ownFunction, caught };
  }

  /**
   * Does the output statement print error details of the query's own function?
   * The window around the call can reach into neighbouring functions.
   */
  private showsError(facts: PhpFacts, stmt: PhpStatement): boolean {
    const exceptions = [...stmt.code.matchAll(SafetyRuleChecker.EXCEPTION_VAR_RE)].map(m => m[1]);
    const direct = SafetyRuleChecker.ERROR_SOURCE_RE.test(stmt.code)
      || [...stmt.code.matchAll(SafetyRuleChecker.ERROR_METHOD_RE)]
        .some(m => SafetyRuleChecker.DB_RECEIVER_RE.test(m[1]));
    if (!direct && exceptions.length === 0) {
      return false;
    }
    const own = facts.ownFunction();
    if (own !== undefined && !own.includes(stmt.code.trim().replace(/\r/g, ""))) {
      return false;
    }
    return direct || exceptions.some(name => facts.caught().has(name));
  }

  /**
   * One output statement (a shared catch block) is reported once: for the query
   * closest before it, or closest after it when none precedes it.
   */
  private belongsToOtherQuery(sqlCall: SQLCall, stmt: PhpStatement): boolean {
    const [start, end] = [stmt.start, stmt.start + stmt.bare.trim().length].map(offset => placeIn(sqlCall, offset));
    if (!isBefore(sqlCall, start) && isBefore(sqlCall, end)) {
      return false;
    }
    const isAfter = isBefore(sqlCall, start);
    return this.queriesNear(sqlCall, start, end)
      .some(q => (isAfter ? isBefore(sqlCall, q) && isBefore(q, end) : isBefore(q, sqlCall)) && this.sees(q, sqlCall, stmt));
  }

  /** Does the code around the query at `q` show the statement? It can start in the middle of a string. */
  private sees(q: Place, sqlCall: SQLCall, stmt: PhpStatement): boolean {
    const missing = q.line - Math.max(sqlCall.line - CONTEXT_LINES, 1) - CONTEXT_LINES;
    return missing <= 0
      || splitPhpStatements(sqlCall.surroundingCode.split("\n").slice(missing).join("\n")).some(s => s.code === stmt.code);
  }

  /** The queries of the same function that have the lines of the statement around them. */
  private queriesNear({ fileQueries = [], scope }: SQLCall, start: Place, end: Place): Place[] {
    const [firstLine, lastLine] = [end.line - CONTEXT_LINES, start.line + CONTEXT_LINES];
    let [low, high] = [0, fileQueries.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (fileQueries[middle].line < firstLine) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    const found: Place[] = [];
    for (let i = low; i < fileQueries.length && fileQueries[i].line <= lastLine; i++) {
      if (fileQueries[i].scope === scope) {
        found.push(fileQueries[i]);
      }
    }
    return found;
  }

  // -------------------------------------------------------------------------
  // ALTER_DROP_COLUMN / RENAME_TABLE
  // -------------------------------------------------------------------------

  private checkAlterTable(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    let dropColumn: string | null = null;
    let renameTable = false;

    for (const id of view.statements) {
      const verb = view.scopes[id].blocks[0]?.verb;
      const toks = this.statementTokens(view, id);
      if (verb === "RENAME") {
        if (isWord(toks[1], "TABLE", "TABLES")) {
          renameTable = true;
        }
        continue;
      }
      if (verb !== "ALTER") {
        continue;
      }
      let k = 1;
      while (isWord(toks[k], "ONLINE", "OFFLINE", "IGNORE")) {
        k++;
      }
      if (!isWord(toks[k], "TABLE")) {
        continue;
      }
      for (k++; k < toks.length; k++) {
        const t = toks[k];
        if (isWord(t, "DROP")) {
          let j = k + 1;
          if (isWord(toks[j], "IF") && isWord(toks[j + 1], "EXISTS")) {
            j += 2;
          }
          const next = toks[j];
          if (isWord(next, "COLUMN")) {
            let c = j + 1;
            if (isWord(toks[c], "IF") && isWord(toks[c + 1], "EXISTS")) {
              c += 2;
            }
            dropColumn = dropColumn ?? (toks[c] ? identName(toks[c]) : "");
          } else if (next && next.kind === "word" && SafetyRuleChecker.NON_COLUMN_DROPS.has(next.upper)) {
            continue;
          } else if (next && (next.kind === "ident" || (next.kind === "word" && !SQL_KEYWORDS.has(next.upper)))) {
            dropColumn = dropColumn ?? identName(next);
          }
        } else if (isWord(t, "RENAME")) {
          const next = toks[k + 1];
          if (isWord(next, "TO", "AS")) {
            renameTable = true;
          } else if (next && !isWord(next, "COLUMN", "INDEX", "KEY", "CONSTRAINT") && !isWord(toks[k + 2], "TO")
            && (next.kind === "ident" || next.kind === "word" || next.kind === "dyn")) {
            // "RENAME x TO y" renames a column (PostgreSQL); "RENAME x" the table.
            renameTable = true;
          }
        }
      }
    }

    const patterns: AntiPattern[] = [];
    if (dropColumn !== null) {
      patterns.push({
        type: "ALTER_DROP_COLUMN",
        category: "safety",
        severity: "error",
        message: "ALTER TABLE DROP COLUMN is destructive and irreversible. All data in the column will be lost.",
        line: sqlCall.line,
        column: sqlCall.column,
        suggestion: "Use migration scripts with backup. Consider marking column as deprecated instead",
      });
    }
    if (renameTable) {
      patterns.push({
        type: "RENAME_TABLE",
        category: "safety",
        severity: "warning",
        message: "Renaming a table in application code can break other queries referencing the old name.",
        line: sqlCall.line,
        column: sqlCall.column,
        suggestion: "Use migration scripts for table renames. Create views with old names for backward compatibility",
      });
    }
    return patterns;
  }
}
