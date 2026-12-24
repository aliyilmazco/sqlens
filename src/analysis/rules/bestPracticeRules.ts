import { SQLCall } from "../phpAst";
import { AntiPattern, RuleChecker } from "./ruleTypes";
import { findBindableValue } from "./valuePositions";
import {
  KEYSET_HINT_THRESHOLD, LARGE_OFFSET_THRESHOLD, SqlView, assignmentOperators, identName, isDynamicLiteral, isWord,
  lockingClause, maxOffset, sqlView, starUsage, stringContent,
} from "./ruleSql";
import { TRANSACTION_START_RE, bySource, callContext, enclosingFunctionCode, maskPhp } from "./rulePhp";

const opensTransaction = bySource(source => TRANSACTION_START_RE.test(maskPhp(source, false)));

export class BestPracticeRuleChecker implements RuleChecker {
  category = "best-practice" as const;

  private static readonly CREDENTIAL_COLUMNS = new Set([
    "password", "passwd", "pwd", "secret", "client_secret", "api_key", "apikey", "token", "auth_token",
    "access_token", "private_key",
  ]);
  private static readonly PASSWORD_COLUMNS = new Set(["password", "passwd", "pwd", "user_pass"]);
  private static readonly HASH_FUNCTIONS = new Set(["MD5", "SHA", "SHA1", "SHA2", "PASSWORD", "ENCRYPT", "CRYPT"]);

  check(sqlCall: SQLCall): AntiPattern[] {
    const view = sqlView(sqlCall.sql);
    const patterns: AntiPattern[] = [];

    patterns.push(...this.checkSuggestCTE(sqlCall, view));
    patterns.push(...this.checkSuggestPreparedStmt(sqlCall, view));
    patterns.push(...this.checkHardcodedCredentials(sqlCall, view));
    patterns.push(...this.checkPlaintextPassword(sqlCall, view));
    patterns.push(...this.checkSuggestKeysetPagination(sqlCall, view));
    patterns.push(...this.checkSuggestExplicitColumns(sqlCall, view));
    patterns.push(...this.checkSelectForUpdateNoTx(sqlCall, view));

    // ezSQL specific
    if (sqlCall.framework === "ezsql") {
      patterns.push(...this.checkEzSQLErrorSuppression(sqlCall));
      patterns.push(...this.checkEzSQLDeprecatedMethods(sqlCall));
    }

    return patterns;
  }

  /** Real nesting depth of subqueries (siblings do not add up). */
  private checkSuggestCTE(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    let depth = 0;
    for (const scope of view.scopes) {
      depth = Math.max(depth, scope.level);
    }
    if (depth < 2) { return []; }
    // Already written with WITH.
    if (view.statements.some(id => isWord(view.tokens[view.scopes[id].start], "WITH"))) { return []; }
    return [{
      type: "SUGGEST_CTE",
      category: "best-practice",
      severity: "info",
      message: `Subqueries nested ${depth} levels deep. Common Table Expressions (CTEs) may make the query easier to read.`,
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "If your database supports CTEs (MySQL 8.0+, MariaDB 10.2+, PostgreSQL, SQLite 3.8.3+), rewrite with WITH ... AS (...). On MySQL 5.x keep the subqueries",
    }];
  }

  /**
   * Only for queries without parameter binding where a PHP value ($var,
   * {$expr}, sprintf %s) stands where a parameter could. When a security rule
   * already reports the query (SQL_INJECTION, SPRINTF_TAINT, ...), the registry
   * drops this hint.
   */
  private checkSuggestPreparedStmt(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    if (sqlCall.hasBinding) { return []; }
    if (sqlCall.method === "prepare" || sqlCall.method === "escape") { return []; }
    if (!findBindableValue(sqlCall, view)) { return []; }

    return [{
      type: "SUGGEST_PREPARED_STMT",
      category: "best-practice",
      severity: "info",
      message: "This query is built with PHP values and does not use prepared statements. Prepared statements improve security and can improve performance.",
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Use prepared statements with parameter binding",
    }];
  }

  /** credential_column = 'literal secret' (not an interpolated / concatenated / placeholder value). */
  private checkHardcodedCredentials(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const { tokens } = view;
    for (let i = 1; i + 1 < tokens.length; i++) {
      const t = tokens[i];
      if (t.kind !== "op" || t.text !== "=") {
        continue;
      }
      const left = tokens[i - 1];
      const right = tokens[i + 1];
      if ((left.kind !== "word" && left.kind !== "ident") || right.kind !== "string") {
        continue;
      }
      if (!BestPracticeRuleChecker.CREDENTIAL_COLUMNS.has(identName(left))) {
        continue;
      }
      const value = stringContent(right);
      if (!value.trim() || isDynamicLiteral(value)) {
        continue;
      }
      return [{
        type: "HARDCODED_CREDENTIALS",
        category: "security",
        severity: "error",
        message: "Hardcoded credential detected in SQL query. This is a security risk if the code is committed to version control.",
        line: sqlCall.line,
        column: sqlCall.column,
        suggestion: "Use environment variables or a secrets manager for credentials",
      }];
    }
    return [];
  }

  /** password_column = value used as a comparison (not an UPDATE ... SET assignment). */
  private checkPlaintextPassword(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const { tokens } = view;
    let assignments: Set<number> | null = null;
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.kind !== "op" || t.text !== "=") {
        continue;
      }
      const left = tokens[i - 1];
      if ((left.kind !== "word" && left.kind !== "ident") || !BestPracticeRuleChecker.PASSWORD_COLUMNS.has(identName(left))) {
        continue;
      }
      assignments = assignments ?? assignmentOperators(view);
      if (assignments.has(i)) {
        continue;
      }
      const right = tokens[i + 1];
      const hashFn = right && right.kind === "word" && BestPracticeRuleChecker.HASH_FUNCTIONS.has(right.upper)
        && tokens[i + 2]?.kind === "open" ? right.upper : null;
      return [{
        type: "PLAINTEXT_PASSWORD",
        category: "security",
        severity: "warning",
        message: hashFn
          ? `Password compared in SQL using ${hashFn}(). Fast unsalted hashes are not safe for passwords. Use password_hash() and password_verify().`
          : "Direct password comparison in SQL query suggests plaintext password storage. Use password_hash() and password_verify().",
        line: sqlCall.line,
        column: sqlCall.column,
        suggestion: "Hash passwords with password_hash(). Verify with password_verify() in PHP, not in SQL",
      }];
    }
    return [];
  }

  private checkEzSQLErrorSuppression(sqlCall: SQLCall): AntiPattern[] {
    if (sqlCall.method !== "hide_errors") { return []; }
    return [{
      type: "EZSQL_ERROR_SUPPRESSION",
      category: "best-practice",
      severity: "warning",
      message: "hide_errors() suppresses database errors. This can mask important issues.",
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Use proper error handling instead of suppressing errors",
    }];
  }

  /**
   * ezSQL debug helpers. (Deprecated mysql_* functions are reported by the
   * security rule DEPRECATED_MYSQL, which inspects the PHP code.)
   */
  private checkEzSQLDeprecatedMethods(sqlCall: SQLCall): AntiPattern[] {
    if (!["debug", "vardump"].includes(sqlCall.method)) { return []; }
    return [{
      type: "EZSQL_DEPRECATED_METHOD",
      category: "best-practice",
      severity: "warning",
      message: `${sqlCall.method}() should not be used in production code`,
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Remove debug methods from production code",
    }];
  }

  /**
   * Moderate OFFSET values (KEYSET_HINT_THRESHOLD .. LARGE_OFFSET_THRESHOLD - 1).
   * Larger offsets are reported once, as LARGE_OFFSET, whose suggestion carries
   * the keyset advice.
   */
  private checkSuggestKeysetPagination(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const offset = maxOffset(view);
    if (offset < KEYSET_HINT_THRESHOLD || offset >= LARGE_OFFSET_THRESHOLD) { return []; }

    return [{
      type: "SUGGEST_KEYSET_PAGINATION",
      category: "best-practice",
      severity: "info",
      message: `OFFSET ${offset} pagination degrades with larger values. Keyset pagination provides consistent performance.`,
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Use WHERE id > :last_seen_id ORDER BY id LIMIT n instead of OFFSET",
    }];
  }

  /** SELECT * only inside subqueries; an outer SELECT * is reported once, as SELECT_STAR. */
  private checkSuggestExplicitColumns(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const usage = starUsage(view);
    if (usage.outer || !usage.inner) { return []; }
    return [{
      type: "SUGGEST_EXPLICIT_COLUMNS",
      category: "best-practice",
      severity: "info",
      message: "SELECT * in subquery fetches all columns unnecessarily. Specify only needed columns.",
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Replace * with specific column names in subqueries",
    }];
  }

  private checkSelectForUpdateNoTx(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const lock = lockingClause(view);
    if (!lock) { return []; }

    const functionCode = enclosingFunctionCode(sqlCall);
    // A transaction opened by any enclosing function or closure covers the query.
    const sources = sqlCall.enclosingFunctions?.length
      ? sqlCall.enclosingFunctions
      : [functionCode ?? sqlCall.surroundingCode ?? ""];
    if (sources.some(opensTransaction)) { return []; }

    // Only the lines around the call are known. If the start of the enclosing
    // function is visible above the call, the missing transaction is certain
    // enough for a warning; otherwise beginTransaction() may be further up.
    let certain = functionCode !== undefined;
    if (!certain) {
      const ctx = callContext(sqlCall);
      certain = !!ctx.line && /\bfunction\b/i.test(maskPhp(ctx.before, true));
    }

    return [{
      type: "SELECT_FOR_UPDATE_NO_TX",
      category: "best-practice",
      severity: certain ? "warning" : "info",
      message: `SELECT ... ${lock} without an explicit transaction. Lock is released immediately after auto-commit.`
        + (certain ? "" : " (No transaction start found in the surrounding code.)"),
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Wrap in a transaction: $pdo->beginTransaction() ... $pdo->commit()",
    }];
  }
}
