import { SQLCall, TaintRisk } from "../phpAst";
import { AntiPattern, RuleChecker } from "./ruleTypes";
import { SqlToken, SqlView, isWord, sqlView } from "./ruleSql";

/**
 * What is known about user input reaching a query's SQL text.
 *
 * Calls produced by the PHP analyzer carry AST facts in their safety signals
 * (`hasDynamicParts` is defined). For calls built elsewhere (tests, command
 * arguments) the facts are inferred from the SQL text and variables only, never
 * from the surrounding code.
 */
interface InjectionFacts {
  /** The SQL text has untrusted dynamic parts. */
  dynamic: boolean;
  /** All dynamic parts are numeric, escaped inside quotes, or fully quoted. */
  safe: boolean;
  /** User input reaches the SQL text unsanitized. */
  evidence: boolean;
  risk: TaintRisk | null;
  sources: string[];
}

const LARAVEL_RAW_METHODS = new Set([
  "raw", "selectraw", "whereraw", "orwhereraw", "havingraw", "orhavingraw", "orderbyraw", "groupbyraw", "fromraw", "unprepared",
]);

/** Raw-SQL methods that accept a bindings array as second argument. */
const LARAVEL_RAW_WITH_BINDINGS = new Set([
  "selectraw", "whereraw", "orwhereraw", "havingraw", "orhavingraw", "orderbyraw", "groupbyraw", "fromraw",
]);

export class SecurityRuleChecker implements RuleChecker {
  category = "security" as const;

  private static readonly DEPRECATED_MYSQL_RE = /\bmysql_(query|db_query|unbuffered_query|escape_string)\s*\(/i;
  private static readonly DEPRECATED_MYSQL_METHOD_RE = /^mysql_(query|db_query|unbuffered_query)$/i;
  private static readonly FILE_OPERATION_RE = /\b(LOAD_FILE|INTO\s+OUTFILE|INTO\s+DUMPFILE)\b/i;
  private static readonly INFO_SCHEMA_RE = /\binformation_schema\b/i;
  /** $$ or $tag$: delimiters of a PostgreSQL function body. */
  private static readonly DOLLAR_QUOTE_RE = /\$(?:[A-Za-z_]\w{0,60})?\$/g;
  /** Words before "sleep (" that make it a table: INSERT INTO sleep (...). */
  private static readonly TABLE_INTRODUCERS = ["INTO", "FROM", "JOIN", "UPDATE", "TABLE", "EXISTS", "REFERENCES"];

  /** User input written into the SQL text (text fallback for calls without AST facts). */
  private static readonly USER_INPUT_TEXT_RE = /\$_(?:GET|POST|REQUEST|COOKIE|SERVER|SESSION|FILES|ENV)\b|file_get_contents\s*\(\s*['"]php:\/\/input['"]|\bgetenv\s*\(|\$argv\b/i;
  private static readonly HIGH_RISK_TAINT_RE = /\$_(?:GET|POST|REQUEST|COOKIE|FILES)\b|\$_SERVER\s*\[\s*['"]?(?:HTTP_|REQUEST_URI|QUERY_STRING|PHP_SELF|PATH_INFO)|file_get_contents\s*\(\s*['"]php:\/\/input['"]/i;
  private static readonly MEDIUM_RISK_TAINT_RE = /\$_(?:SERVER|ENV)\b|\bgetenv\s*\(|getallheaders\s*\(|\$argv\b/i;
  private static readonly LOW_RISK_TAINT_RE = /\$_SESSION\b/;
  private static readonly DYNAMIC_TEXT_RE = /\$[A-Za-z_\x7f-￿]|\{\$/;
  private static readonly SPRINTF_PLACEHOLDER_RE = /%(?:\d+\$)?(?:[-+ 0]|'.)*\d*(?:\.\d+)?[bcdeEfFgGosuxX]/;

  check(sqlCall: SQLCall): AntiPattern[] {
    const patterns: AntiPattern[] = [];
    const facts = this.injectionFacts(sqlCall);

    // One primary finding per root cause: when user input reaches the SQL text,
    // SQL_INJECTION carries the API-specific advice and the hygiene rules below
    // (sprintf, ezSQL escaping, wpdb prepare, Laravel raw bindings) stay silent.
    const injection = this.checkSQLInjection(sqlCall, facts);
    patterns.push(...injection);
    if (injection.length === 0) {
      patterns.push(...this.checkSprintfTaint(sqlCall, facts));
      patterns.push(...this.checkWpdbNoPrepare(sqlCall, facts));
      patterns.push(...this.checkLaravelRawNoBinding(sqlCall, facts));
      if (sqlCall.framework === "ezsql") {
        patterns.push(...this.checkEzSQLEscaping(sqlCall, facts));
      }
    }

    patterns.push(...this.checkDeprecatedMysql(sqlCall));

    const view = sqlView(sqlCall.sql);
    patterns.push(...this.checkStackedQueries(sqlCall, view));
    patterns.push(...this.checkFileOperations(sqlCall, view.masked));
    patterns.push(...this.checkDDLInApp(sqlCall, view));
    patterns.push(...this.checkTimingAttack(sqlCall, view));
    patterns.push(...this.checkInfoSchemaAccess(sqlCall, view.masked));

    return patterns;
  }

  private hasAstFacts(sqlCall: SQLCall): boolean {
    return sqlCall.safetySignals.hasDynamicParts !== undefined;
  }

  private injectionFacts(sqlCall: SQLCall): InjectionFacts {
    const signals = sqlCall.safetySignals;
    const safe = signals.hasLegacySafeHandling;

    if (this.hasAstFacts(sqlCall)) {
      const dynamic = signals.hasDynamicParts === true;
      const evidence = dynamic && !safe && (signals.hasTaintFlow || signals.hasDirectUserInput);
      return {
        dynamic,
        safe,
        evidence,
        risk: signals.taintRisk ?? (evidence ? this.textRisk(sqlCall) : null),
        sources: signals.taintSources ?? [],
      };
    }

    const sql = sqlCall.sql || "";
    const variables = (sqlCall.variables || []).filter((v) => v !== "$this" && v !== "$self");
    const textInput = SecurityRuleChecker.USER_INPUT_TEXT_RE.test(`${sql} ${variables.join(" ")}`);
    const dynamic = SecurityRuleChecker.DYNAMIC_TEXT_RE.test(sql)
      || variables.length > 0
      || (sqlCall.usesSprintfInterpolation && SecurityRuleChecker.SPRINTF_PLACEHOLDER_RE.test(sql));
    const evidence = dynamic && !safe && (signals.hasTaintFlow || signals.hasDirectUserInput || textInput);
    return {
      dynamic,
      safe,
      evidence,
      risk: signals.taintRisk ?? (evidence ? this.textRisk(sqlCall) : null),
      sources: [],
    };
  }

  /** Risk read from the SQL text when no taint risk was computed. */
  private textRisk(sqlCall: SQLCall): TaintRisk | null {
    const haystack = `${sqlCall.sql || ""} ${(sqlCall.variables || []).join(" ")}`;
    if (SecurityRuleChecker.HIGH_RISK_TAINT_RE.test(haystack)) {
      return "HIGH";
    }
    if (SecurityRuleChecker.MEDIUM_RISK_TAINT_RE.test(haystack)) {
      return "MEDIUM";
    }
    if (SecurityRuleChecker.LOW_RISK_TAINT_RE.test(haystack)) {
      return "LOW";
    }
    return null;
  }

  private severityForRisk(risk: TaintRisk | null): "error" | "warning" | "info" {
    switch (risk) {
      case "HIGH":
        return "error";
      case "MEDIUM":
        return "warning";
      default:
        return "info";
    }
  }

  private checkSQLInjection(sqlCall: SQLCall, facts: InjectionFacts): AntiPattern[] {
    // Binding protects only values that are bound; input concatenated into the
    // SQL text of a prepared statement is still injectable, so hasBinding is not
    // an exemption here.
    if (!facts.evidence) { return []; }

    const shown = facts.sources.slice(0, 3);
    const subject = shown.length > 0
      ? `User input (${shown.join(", ")}${facts.sources.length > shown.length ? ", ..." : ""})`
      : "User input";
    let message = `Potential SQL injection: ${subject} reaches the SQL text without parameter binding.`;
    if (sqlCall.safetySignals.hasUnquotedEscaping) {
      message += " Escaping or filtering characters only protects values inside a quoted SQL string literal; here the value is used outside quotes (e.g. 1 OR 1=1, or 5-- to cut off the rest).";
    }
    if (sqlCall.safetySignals.hasMismatchedEscaping) {
      message += " The value is escaped, but not in a way that fits these quotes and this database: a backslash, as addslashes() writes it, escapes a quote only in MySQL and in E'...' literals of PostgreSQL, and there doubled quotes are not enough.";
    }
    if (sqlCall.hasBinding) {
      message += " The statement is prepared, but the input is concatenated into the SQL text instead of being bound.";
    }

    return [{
      type: "SQL_INJECTION",
      category: "security",
      severity: this.severityForRisk(facts.risk),
      message,
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: this.injectionAdvice(sqlCall),
    }];
  }

  /** API-specific way to fix an injection (kept from the rules it supersedes). */
  private injectionAdvice(sqlCall: SQLCall): string {
    const method = sqlCall.method;
    const lower = method.toLowerCase();
    const advice: string[] = [];

    if (sqlCall.usesSprintfInterpolation) {
      advice.push("sprintf() does not escape %s arguments: use a placeholder and bind the value (use %d only for integers)");
    }

    switch (sqlCall.framework) {
      case "ezsql":
        advice.push("Use prepared statements, or wrap the value in $db->escape() inside quotes ('...') and cast numbers with intval()");
        break;
      case "wordpress":
        advice.push(lower === "prepare"
          ? "Pass the value as a $wpdb->prepare() argument with a %s/%d placeholder instead of concatenating it into the format string"
          : "Use $wpdb->prepare() with %s/%d placeholders");
        break;
      case "laravel-db":
        advice.push(this.laravelAdvice(method));
        break;
      case "pgsql":
        advice.push("Use pg_query_params() with $1, $2 placeholders");
        break;
      case "mysqli":
      case "mysql":
        advice.push("Use mysqli/PDO prepare() with ? placeholders and bind the value");
        break;
      case "doctrine":
        advice.push("Use a placeholder and pass the value in the parameters array");
        break;
      default:
        advice.push(sqlCall.hasBinding
          ? "Replace the concatenated value with a ? / :name placeholder and bind it"
          : "Use prepared statements with parameter binding");
    }

    return advice.join(". ");
  }

  private laravelAdvice(method: string): string {
    const lower = method.toLowerCase();
    if (LARAVEL_RAW_WITH_BINDINGS.has(lower)) {
      return `Use ? placeholders and pass bindings as the second argument: ${method}('... = ?', [$value])`;
    }
    if (lower === "raw") {
      return "DB::raw() does not accept bindings: use a builder method that does (where(), whereRaw('... = ?', [$value]), selectRaw('...', [$value])) or whitelist the value";
    }
    if (lower === "unprepared") {
      return "DB::unprepared() does not accept bindings: use DB::statement('... = ?', [$value])";
    }
    return `Pass the value as a binding: DB::${method}('... = ?', [$value])`;
  }

  /** Dynamic parts of unknown origin that are neither validated nor escaped. */
  private hasUnprotectedDynamicParts(facts: InjectionFacts): boolean {
    return facts.dynamic && !facts.safe;
  }

  private checkSprintfTaint(sqlCall: SQLCall, facts: InjectionFacts): AntiPattern[] {
    if (sqlCall.hasBinding || !sqlCall.usesSprintfInterpolation) { return []; }

    const placeholderTypes = sqlCall.safetySignals.sprintfPlaceholderTypes;
    const hasStringPlaceholder = placeholderTypes.length > 0
      ? placeholderTypes.includes("s")
      : /%(?:\d+\$)?s/.test(sqlCall.sql || "");
    if (!hasStringPlaceholder || !this.hasUnprotectedDynamicParts(facts)) { return []; }

    return [{
      type: "SPRINTF_TAINT",
      category: "security",
      severity: "warning",
      message: "sprintf() with %s builds SQL from a value that is neither escaped nor validated. If it can come from user input, this is injectable.",
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Replace sprintf() with prepared statements and parameter binding (use %d only for integers)",
    }];
  }

  private checkDeprecatedMysql(sqlCall: SQLCall): AntiPattern[] {
    const deprecated = this.hasAstFacts(sqlCall)
      ? SecurityRuleChecker.DEPRECATED_MYSQL_METHOD_RE.test(sqlCall.method)
      : SecurityRuleChecker.DEPRECATED_MYSQL_RE.test(`${stripPhpComments(sqlCall.surroundingCode || "")} ${sqlCall.sql || ""}`)
        || SecurityRuleChecker.DEPRECATED_MYSQL_METHOD_RE.test(sqlCall.method);
    if (!deprecated) {
      return [];
    }
    return [{
      type: "DEPRECATED_MYSQL",
      category: "security",
      severity: "error",
      message: "Deprecated mysql_* functions detected. These were removed in PHP 7.",
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Migrate to PDO or MySQLi with prepared statements",
    }];
  }

  private checkWpdbNoPrepare(sqlCall: SQLCall, facts: InjectionFacts): AntiPattern[] {
    if (sqlCall.framework !== "wordpress") { return []; }
    if (sqlCall.method.toLowerCase() === "prepare" || sqlCall.hasBinding) { return []; }
    // Static SQL needs no prepare() (WordPress itself warns about prepare() without placeholders).
    if (!this.hasUnprotectedDynamicParts(facts)) { return []; }

    return [{
      type: "WPDB_NO_PREPARE",
      category: "security",
      severity: "warning",
      message: `WordPress $wpdb->${sqlCall.method}() builds SQL from a dynamic value without $wpdb->prepare().`,
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Wrap the query with $wpdb->prepare() using %s/%d placeholders",
    }];
  }

  private checkLaravelRawNoBinding(sqlCall: SQLCall, facts: InjectionFacts): AntiPattern[] {
    if (sqlCall.framework !== "laravel-db") { return []; }
    const lower = sqlCall.method.toLowerCase();
    if (!LARAVEL_RAW_METHODS.has(lower)) { return []; }
    if (sqlCall.hasBinding) { return []; }
    // A constant fragment such as DB::raw("COUNT(*) as total") is fine.
    if (!this.hasUnprotectedDynamicParts(facts)) { return []; }

    const acceptsBindings = LARAVEL_RAW_WITH_BINDINGS.has(lower);
    return [{
      type: "LARAVEL_RAW_NO_BINDING",
      category: "security",
      severity: "warning",
      message: acceptsBindings
        ? `Laravel ${sqlCall.method}() interpolates a dynamic value instead of using bindings.`
        : `Laravel ${sqlCall.method}() interpolates a dynamic value; ${sqlCall.method}() does not accept bindings.`,
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: this.laravelAdvice(sqlCall.method),
    }];
  }

  /**
   * Statements in the SQL, counting a routine or trigger body (BEGIN ... END,
   * $$ ... $$) as part of the statement that defines it.
   */
  private countStatements(view: SqlView): number {
    const { tokens } = view;
    const bodies: Array<[number, number]> = [];
    let opening: RegExpExecArray | null = null;
    for (const quote of view.masked.matchAll(SecurityRuleChecker.DOLLAR_QUOTE_RE)) {
      if (!opening) {
        opening = quote;
      } else if (quote[0] === opening[0]) {
        bodies.push([opening.index, quote.index]);
        opening = null;
      }
    }

    let count = 0;
    let body = 0;
    let routineEnd = -1;
    for (const id of view.statements) {
      const { start, end } = view.scopes[id];
      const first = tokens[start];
      while (body < bodies.length && bodies[body][1] < first.start) {
        body++;
      }
      const inDollarBody = body < bodies.length && first.start > bodies[body][0];
      if (inDollarBody || start <= routineEnd || (first.kind !== "word" && first.kind !== "open")) {
        continue;
      }
      count++;
      if (this.startsRoutine(tokens.slice(start, Math.min(end, start + 16)))
        && tokens.slice(start, end).some(t => isWord(t, "BEGIN"))) {
        // The body's own ";" split it: it lasts to the final END.
        routineEnd = this.lastEnd(tokens);
      }
    }
    return count;
  }

  /** CREATE / ALTER [DEFINER = ...] PROCEDURE | FUNCTION | TRIGGER | EVENT. */
  private startsRoutine(head: SqlToken[]): boolean {
    return isWord(head[0], "CREATE", "ALTER") && head.some(t => isWord(t, "PROCEDURE", "PROC", "FUNCTION", "TRIGGER", "EVENT"));
  }

  private lastEnd(tokens: SqlToken[]): number {
    for (let i = tokens.length - 1; i >= 0; i--) {
      if (isWord(tokens[i], "END")) {
        return i;
      }
    }
    return tokens.length;
  }

  private checkStackedQueries(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    if (view.statements.length < 2 || this.countStatements(view) < 2) { return []; }
    return [{
      type: "STACKED_QUERIES",
      category: "security",
      severity: "error",
      message: "Multiple SQL statements in a single query string (stacked queries). This is a SQL injection risk.",
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Execute each SQL statement separately",
    }];
  }

  private checkFileOperations(sqlCall: SQLCall, masked: string): AntiPattern[] {
    if (!SecurityRuleChecker.FILE_OPERATION_RE.test(masked)) { return []; }
    return [{
      type: "FILE_OPERATION",
      category: "security",
      severity: "error",
      message: "SQL file operation detected (LOAD_FILE/INTO OUTFILE/DUMPFILE). This can lead to data exfiltration.",
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Avoid file operations in SQL. Use application-level file handling",
    }];
  }

  /** GRANT / REVOKE where a statement starts; elsewhere they are column names. */
  private checkDDLInApp(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const { tokens } = view;
    const found = tokens.some((t, i) => isWord(t, "GRANT", "REVOKE") && ["word", "ident", "string"].includes(tokens[i + 1]?.kind ?? "")
      && (i === 0 || tokens[i - 1].kind === "semi" || isWord(tokens[i - 1], "BEGIN")));
    if (!found) { return []; }
    return [{
      type: "DDL_IN_APP",
      category: "security",
      severity: "error",
      message: "GRANT/REVOKE statement in application code. Privilege management should not be in application logic.",
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Manage database privileges through migration scripts or DBA tools",
    }];
  }

  private checkTimingAttack(sqlCall: SQLCall, view: SqlView): AntiPattern[] {
    const { tokens } = view;
    const isName = (i: number): boolean => {
      const prev = tokens[i - 1];
      return prev?.kind === "dot" || isWord(prev, ...SecurityRuleChecker.TABLE_INTRODUCERS)
        // CREATE INDEX i ON sleep (hours)
        || (isWord(prev, "ON") && isWord(tokens[i - 3], "INDEX"));
    };
    const found = tokens.some((t, i) => isWord(t, "SLEEP", "BENCHMARK") && tokens[i + 1]?.kind === "open" && !isName(i));
    if (!found) { return []; }
    return [{
      type: "TIMING_ATTACK",
      category: "security",
      severity: "error",
      message: "SLEEP()/BENCHMARK() detected in SQL. These are commonly used in timing-based SQL injection attacks.",
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Remove SLEEP/BENCHMARK calls. If used for testing, use application-level delays instead",
    }];
  }

  private checkInfoSchemaAccess(sqlCall: SQLCall, masked: string): AntiPattern[] {
    if (!SecurityRuleChecker.INFO_SCHEMA_RE.test(masked)) { return []; }
    return [{
      type: "INFO_SCHEMA_ACCESS",
      category: "security",
      severity: "warning",
      message: "Query accesses information_schema. This exposes database structure metadata.",
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Avoid querying information_schema in application code. Use migrations or admin tools",
    }];
  }

  private checkEzSQLEscaping(sqlCall: SQLCall, facts: InjectionFacts): AntiPattern[] {
    if (sqlCall.hasBinding || !this.hasUnprotectedDynamicParts(facts)) { return []; }
    return [{
      type: "EZSQL_NO_ESCAPE",
      category: "security",
      severity: "warning",
      message: "Dynamic value in ezSQL query is neither escaped nor validated",
      line: sqlCall.line,
      column: sqlCall.column,
      suggestion: "Use $db->escape() inside quotes ('...'), intval() for numbers, or prepared statements",
    }];
  }
}

/** Remove PHP comments (approximate; used only for calls without AST facts). */
function stripPhpComments(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1")
    .replace(/(^|\s)#(?!\[)[^\n]*/g, "$1");
}
