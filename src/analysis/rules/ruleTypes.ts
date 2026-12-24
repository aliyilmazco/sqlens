import { SQLCall } from "../phpAst";

// =========================================================================
// Anti-Pattern Categories
// =========================================================================

export type RuleCategory =
  | "security"
  | "safety"
  | "performance"
  | "correctness"
  | "best-practice";

export type RuleSeverity = "error" | "warning" | "info";

// =========================================================================
// Anti-Pattern Type Literals (exactly the types the rule checkers emit)
// =========================================================================

export type SecurityRuleType =
  | "SQL_INJECTION"
  | "EZSQL_NO_ESCAPE"
  | "SPRINTF_TAINT"
  | "DEPRECATED_MYSQL"
  | "WPDB_NO_PREPARE"
  | "LARAVEL_RAW_NO_BINDING"
  | "STACKED_QUERIES"
  | "FILE_OPERATION"
  | "DDL_IN_APP"
  | "TIMING_ATTACK"
  | "INFO_SCHEMA_ACCESS";

export type SafetyRuleType =
  | "UPDATE_NO_WHERE"
  | "DELETE_NO_WHERE"
  | "DESTRUCTIVE_DDL"
  | "INSERT_NO_COLUMNS"
  | "ERROR_DISCLOSURE"
  | "REPLACE_STATEMENT"
  | "ALTER_DROP_COLUMN"
  | "RENAME_TABLE";

export type PerformanceRuleType =
  | "SELECT_STAR"
  | "OR_EXPLOSION"
  | "EZSQL_CACHE_BYPASS"
  | "ORDER_BY_RAND"
  | "LEADING_WILDCARD"
  | "FUNCTION_ON_COLUMN"
  | "LARGE_OFFSET"
  | "N_PLUS_ONE"
  | "CARTESIAN_JOIN"
  | "UNION_VS_UNION_ALL"
  | "COUNT_FOR_EXISTS"
  | "OLD_STYLE_JOIN"
  | "CORRELATED_SUBQUERY";

export type CorrectnessRuleType =
  | "NULL_COMPARISON"
  | "BETWEEN_DATETIME"
  | "COUNT_COLUMN_SEMANTICS"
  | "HAVING_NO_GROUP_BY"
  | "LIMIT_NO_ORDER_BY"
  | "NOT_IN_NULLABLE"
  | "REDUNDANT_DISTINCT"
  | "AMBIGUOUS_COLUMN"
  | "CASE_NO_ELSE"
  | "GROUP_BY_NON_AGGREGATED"
  | "MIXED_AND_OR_PRECEDENCE";

/** Emitted by the best-practice checker; HARDCODED_CREDENTIALS and PLAINTEXT_PASSWORD carry category "security". */
export type BestPracticeRuleType =
  | "EZSQL_ERROR_SUPPRESSION"
  | "EZSQL_DEPRECATED_METHOD"
  | "SUGGEST_CTE"
  | "SUGGEST_KEYSET_PAGINATION"
  | "SUGGEST_PREPARED_STMT"
  | "HARDCODED_CREDENTIALS"
  | "PLAINTEXT_PASSWORD"
  | "SUGGEST_EXPLICIT_COLUMNS"
  | "SELECT_FOR_UPDATE_NO_TX";

export type AntiPatternType =
  | SecurityRuleType
  | SafetyRuleType
  | PerformanceRuleType
  | CorrectnessRuleType
  | BestPracticeRuleType;

// =========================================================================
// Anti-Pattern Interface
// =========================================================================

export interface AntiPattern {
  type: AntiPatternType;
  category: RuleCategory;
  severity: RuleSeverity;
  message: string;
  line: number;
  column: number;
  suggestion?: string;
}

// =========================================================================
// Rule Checker Interface
// =========================================================================

export interface RuleChecker {
  category: RuleCategory;
  check(sqlCall: SQLCall): AntiPattern[];
}

// =========================================================================
// Rule Catalog (machine-readable list of every emitted rule type)
// =========================================================================

export interface RuleCatalogEntry {
  type: AntiPatternType;
  /** Category the diagnostics carry. */
  category: RuleCategory;
  /** Usual / highest severity; some rules downgrade in specific situations (see description). */
  defaultSeverity: RuleSeverity;
  description: string;
}

// Keyed by type so the compiler enforces one entry per AntiPatternType.
const CATALOG: Record<AntiPatternType, Omit<RuleCatalogEntry, "type">> = {
  // ---- security ----
  SQL_INJECTION: {
    category: "security", defaultSeverity: "error",
    description: "User input (request data, cookies, headers, ...) flows into the SQL text, including through prepare() with concatenation or escaping outside quotes. Error for client-controlled input, warning for environment values, info for session data.",
  },
  SPRINTF_TAINT: {
    category: "security", defaultSeverity: "warning",
    description: "sprintf() with %s puts a dynamic value of unknown origin into the SQL without escaping or binding (user input is reported as SQL_INJECTION).",
  },
  DEPRECATED_MYSQL: {
    category: "security", defaultSeverity: "error",
    description: "The query is sent with a mysql_* function, removed in PHP 7.",
  },
  WPDB_NO_PREPARE: {
    category: "security", defaultSeverity: "warning",
    description: "A $wpdb query has dynamic parts of unknown origin and is not wrapped in $wpdb->prepare() (user input is reported as SQL_INJECTION).",
  },
  LARAVEL_RAW_NO_BINDING: {
    category: "security", defaultSeverity: "warning",
    description: "A Laravel raw method (raw, whereRaw, selectRaw, orderByRaw, havingRaw, unprepared, ...) has dynamic parts of unknown origin and no bindings.",
  },
  STACKED_QUERIES: {
    category: "security", defaultSeverity: "error",
    description: "Several SQL statements separated by ';' in one query string.",
  },
  FILE_OPERATION: {
    category: "security", defaultSeverity: "error",
    description: "File access from SQL: LOAD_FILE(), INTO OUTFILE, INTO DUMPFILE.",
  },
  DDL_IN_APP: {
    category: "security", defaultSeverity: "error",
    description: "GRANT / REVOKE privilege management in application code.",
  },
  TIMING_ATTACK: {
    category: "security", defaultSeverity: "error",
    description: "SLEEP() / BENCHMARK() calls, typical of time-based SQL injection.",
  },
  INFO_SCHEMA_ACCESS: {
    category: "security", defaultSeverity: "warning",
    description: "Query reads information_schema metadata.",
  },
  EZSQL_NO_ESCAPE: {
    category: "security", defaultSeverity: "warning",
    description: "An ezSQL query has dynamic values of unknown origin without $db->escape() (user input is reported as SQL_INJECTION).",
  },
  HARDCODED_CREDENTIALS: {
    category: "security", defaultSeverity: "error",
    description: "A credential column (password, secret, token, api_key, ...) is compared with or set to a literal value. Interpolated, concatenated and placeholder values are ignored.",
  },
  PLAINTEXT_PASSWORD: {
    category: "security", defaultSeverity: "warning",
    description: "A password column is compared inside SQL (plaintext or with MD5()/SHA1()-style hashing) instead of password_verify() in PHP.",
  },

  // ---- safety ----
  UPDATE_NO_WHERE: {
    category: "safety", defaultSeverity: "error",
    description: "UPDATE without a WHERE clause at the statement level. Warning when the WHERE is always true (1=1) or the filter seems to come from a dynamic part; info when only LIMIT bounds it; not reported for UPDATE a JOIN b ON ...",
  },
  DELETE_NO_WHERE: {
    category: "safety", defaultSeverity: "error",
    description: "DELETE without a WHERE clause at the statement level (CTE and subquery WHERE clauses do not count). Same downgrades as UPDATE_NO_WHERE; not reported for DELETE t FROM t JOIN u ON ...",
  },
  DESTRUCTIVE_DDL: {
    category: "safety", defaultSeverity: "error",
    description: "DROP TABLE / DROP DATABASE / DROP SCHEMA / TRUNCATE [TABLE] statements (not the TRUNCATE() function).",
  },
  INSERT_NO_COLUMNS: {
    category: "safety", defaultSeverity: "warning",
    description: "INSERT INTO table VALUES (...) without a column list.",
  },
  ERROR_DISCLOSURE: {
    category: "safety", defaultSeverity: "warning",
    description: "A database error (getMessage(), errorInfo, mysqli_error(), ...) is printed to the client by echo/print/die/exit/var_dump/... in the same statement. Logging is not reported.",
  },
  REPLACE_STATEMENT: {
    category: "safety", defaultSeverity: "warning",
    description: "REPLACE INTO deletes conflicting rows before inserting.",
  },
  ALTER_DROP_COLUMN: {
    category: "safety", defaultSeverity: "error",
    description: "ALTER TABLE ... DROP [COLUMN] col. Dropping indexes, keys and constraints is not reported.",
  },
  RENAME_TABLE: {
    category: "safety", defaultSeverity: "warning",
    description: "RENAME TABLE or ALTER TABLE ... RENAME TO in application code.",
  },

  // ---- performance ----
  SELECT_STAR: {
    category: "performance", defaultSeverity: "warning",
    description: "SELECT * in the outer query (EXISTS (SELECT * ...) is fine). A star only inside subqueries is reported as SUGGEST_EXPLICIT_COLUMNS instead.",
  },
  OR_EXPLOSION: {
    category: "performance", defaultSeverity: "warning",
    description: "Three or more OR operators in one query.",
  },
  EZSQL_CACHE_BYPASS: {
    category: "performance", defaultSeverity: "warning",
    description: "ezSQL: the query cache stores the result of RAND() (warning) or of time functions such as NOW() (info) and repeats it. ORDER BY RAND() is reported only as ORDER_BY_RAND.",
  },
  ORDER_BY_RAND: {
    category: "performance", defaultSeverity: "warning",
    description: "ORDER BY RAND() / RANDOM() / NEWID() sorts the whole table. On ezSQL the message also notes what the query cache does.",
  },
  LEADING_WILDCARD: {
    category: "performance", defaultSeverity: "warning",
    description: "LIKE '%...' (also LIKE CONCAT('%', ...)) cannot use an index.",
  },
  FUNCTION_ON_COLUMN: {
    category: "performance", defaultSeverity: "warning",
    description: "A function (DATE, LOWER, COALESCE, ...) wraps a column inside a WHERE or JOIN ... ON condition. Functions on constants and in ORDER BY / SELECT are not reported.",
  },
  LARGE_OFFSET: {
    category: "performance", defaultSeverity: "warning",
    description: "OFFSET >= 1000 (OFFSET n or MySQL LIMIT n, m). The suggestion carries the keyset pagination advice.",
  },
  N_PLUS_ONE: {
    category: "performance", defaultSeverity: "warning",
    description: "Query executed inside a loop body. A query that is the source of foreach (...) runs once and is not reported.",
  },
  CARTESIAN_JOIN: {
    category: "performance", defaultSeverity: "warning",
    description: "Comma-separated tables in FROM without any WHERE clause.",
  },
  UNION_VS_UNION_ALL: {
    category: "performance", defaultSeverity: "info",
    description: "UNION (implicit DISTINCT) where UNION ALL may be enough.",
  },
  COUNT_FOR_EXISTS: {
    category: "performance", defaultSeverity: "info",
    description: "SELECT COUNT(*) whose result the PHP code compares with 0 / 1 (an existence check).",
  },
  OLD_STYLE_JOIN: {
    category: "performance", defaultSeverity: "info",
    description: "Comma join with the join condition in WHERE (FROM a, b WHERE ...).",
  },
  CORRELATED_SUBQUERY: {
    category: "performance", defaultSeverity: "warning",
    description: "A subquery references a table alias of an enclosing query. Info for EXISTS / IN subqueries, which optimizers usually turn into semi-joins.",
  },

  // ---- correctness ----
  NULL_COMPARISON: {
    category: "correctness", defaultSeverity: "error",
    description: "Comparison with NULL using =, !=, <>, <, >, <=, >= (never true). Assignments such as SET col = NULL are not comparisons.",
  },
  BETWEEN_DATETIME: {
    category: "correctness", defaultSeverity: "info",
    description: "BETWEEN 'YYYY-MM-DD' AND 'YYYY-MM-DD' misses the last day on DATETIME columns.",
  },
  COUNT_COLUMN_SEMANTICS: {
    category: "correctness", defaultSeverity: "info",
    description: "COUNT(column) skips NULLs; COUNT(*), COUNT(1) and COUNT(DISTINCT ...) are not reported.",
  },
  HAVING_NO_GROUP_BY: {
    category: "correctness", defaultSeverity: "warning",
    description: "HAVING without GROUP BY and without aggregates (use WHERE). Info when it filters a SELECT alias (MySQL extension); not reported for HAVING COUNT(*) > n.",
  },
  LIMIT_NO_ORDER_BY: {
    category: "correctness", defaultSeverity: "info",
    description: "LIMIT without ORDER BY in a SELECT. Not reported for single-row results: aggregate-only SELECTs, LIMIT 1 key lookups (WHERE id = ...) and SELECT 1 ... LIMIT 1 probes.",
  },
  NOT_IN_NULLABLE: {
    category: "correctness", defaultSeverity: "info",
    description: "NOT IN (subquery) returns nothing if the subquery yields NULL. Literal lists are not reported.",
  },
  REDUNDANT_DISTINCT: {
    category: "correctness", defaultSeverity: "info",
    description: "SELECT DISTINCT with GROUP BY when every GROUP BY expression is selected.",
  },
  AMBIGUOUS_COLUMN: {
    category: "correctness", defaultSeverity: "info",
    description: "Unqualified common column (id, name, status, ...) in a query that joins several tables (any JOIN type or comma join).",
  },
  CASE_NO_ELSE: {
    category: "correctness", defaultSeverity: "info",
    description: "CASE expression without ELSE returns NULL for unmatched rows.",
  },
  GROUP_BY_NON_AGGREGATED: {
    category: "correctness", defaultSeverity: "warning",
    description: "SELECT column that is neither aggregated nor grouped (aliases, positions and GROUP BY primary key are understood).",
  },
  MIXED_AND_OR_PRECEDENCE: {
    category: "correctness", defaultSeverity: "warning",
    description: "AND and OR at the same parenthesis level of a WHERE / HAVING / ON condition (BETWEEN ... AND does not count).",
  },

  // ---- best practice ----
  EZSQL_ERROR_SUPPRESSION: {
    category: "best-practice", defaultSeverity: "warning",
    description: "ezSQL hide_errors() call.",
  },
  EZSQL_DEPRECATED_METHOD: {
    category: "best-practice", defaultSeverity: "warning",
    description: "ezSQL debug() / vardump() in production code. (mysql_* functions are DEPRECATED_MYSQL.)",
  },
  SUGGEST_CTE: {
    category: "best-practice", defaultSeverity: "info",
    description: "Subqueries nested two or more levels deep; CTEs need MySQL 8.0+ / MariaDB 10.2+.",
  },
  SUGGEST_KEYSET_PAGINATION: {
    category: "best-practice", defaultSeverity: "info",
    description: "OFFSET between 100 and 999. From 1000 on the advice is part of LARGE_OFFSET.",
  },
  SUGGEST_PREPARED_STMT: {
    category: "best-practice", defaultSeverity: "info",
    description: "Query built with PHP values ($var, {$expr}, sprintf) and no binding. Dropped when SQL_INJECTION, SPRINTF_TAINT, WPDB_NO_PREPARE, LARAVEL_RAW_NO_BINDING or EZSQL_NO_ESCAPE reports the same query.",
  },
  SUGGEST_EXPLICIT_COLUMNS: {
    category: "best-practice", defaultSeverity: "info",
    description: "SELECT * only inside subqueries / CTEs / derived tables (an outer SELECT * is SELECT_STAR).",
  },
  SELECT_FOR_UPDATE_NO_TX: {
    category: "best-practice", defaultSeverity: "warning",
    description: "Locking read (FOR UPDATE, FOR SHARE, LOCK IN SHARE MODE) with no transaction start in the enclosing code. Info when only a few surrounding lines are known.",
  },
};

export const RULE_CATALOG: ReadonlyArray<RuleCatalogEntry> = Object.freeze(
  (Object.keys(CATALOG) as AntiPatternType[]).map(type => Object.freeze({ type, ...CATALOG[type] }))
);
