import { callArguments, CalleeInfo, describeCallee, lastSegment, SKIP_KEYS } from "./coreAst";
import { FlowEngine } from "./coreFlow";
import { maxRisk } from "./coreBuiltins";
import { DynPart, isSafeIn, Part, PartSpan, renderParts, unsafeInput, Value } from "./coreValue";
import { PhpParser } from "./phpParse";
import {
  hidesCondition, isSqlStatementText, looksLikeSqlAfterDynamicStart, looksLikeSqlStatement, quoteContexts,
} from "./coreSql";

export type TaintRisk = "HIGH" | "MEDIUM" | "LOW";

export interface SQLSafetySignals {
  /** Every dynamic part is safe and at least one is escaped inside quotes or fully quoted. */
  hasEscaping: boolean;
  /** At least one dynamic part is numeric (intval, (int), %d, is_numeric guard, int parameter). */
  hasNumericValidation: boolean;
  /** The SQL has dynamic parts and all of them are numeric / escaped inside quotes / quoted. */
  hasLegacySafeHandling: boolean;
  /** User input reaches the SQL text unsanitized. */
  hasTaintFlow: boolean;
  /** Highest risk among the user input that reaches the SQL text. */
  taintRisk: TaintRisk | null;
  /** Such input appears directly in the SQL argument (not via a variable). */
  hasDirectUserInput: boolean;
  /** sprintf conversion types used to build the SQL, in order. */
  sprintfPlaceholderTypes: string[];
  /**
   * Set by the AST analyzer: the SQL text has dynamic parts that are not trusted
   * constants (literals, class constants, table prefixes). Undefined for calls
   * built elsewhere; rules then fall back to inspecting the SQL text.
   */
  hasDynamicParts?: boolean;
  /** Set by the AST analyzer: an escaped value is used outside a quoted SQL literal. */
  hasUnquotedEscaping?: boolean;
  /** Set by the AST analyzer: a value is escaped in a way that does not fit its quotes or the database. */
  hasMismatchedEscaping?: boolean;
  /** Set by the AST analyzer: PHP source of the user input reaching the SQL text. */
  taintSources?: string[];
}

export function createDefaultSafetySignals(): SQLSafetySignals {
  return {
    hasEscaping: false,
    hasNumericValidation: false,
    hasLegacySafeHandling: false,
    hasTaintFlow: false,
    taintRisk: null,
    hasDirectUserInput: false,
    sprintfPlaceholderTypes: [],
  };
}

/** Lines of PHP code kept before and after the line of a call. */
export const CONTEXT_LINES = 5;

export interface SQLCall {
  sql: string;
  /** Position (1-based line, 0-based column) of the method / function name of the call. */
  line: number;
  column: number;
  framework: string;
  method: string;
  /** The function of this file that is called here, when that one makes the call of `method` with the SQL it gets. */
  wrapper?: string;
  hasBinding: boolean;
  isSafe: boolean;
  variables: string[];
  enclosingLoop: boolean;
  loopType: string | null;
  surroundingCode: string;
  usesSprintfInterpolation: boolean;
  safetySignals: SQLSafetySignals;
  /**
   * Source range of the SQL argument (the string literal / expression passed as
   * SQL), when known. Lines are 1-based like `line`; columns are 0-based.
   */
  sqlRange?: SourceRange;
  /** First line (1-based) of the statement the call is in, when that has no other query. */
  statementLine?: number;
  /** Last line of the call (1-based). */
  endLine?: number;
  /**
   * Set by the AST analyzer: `sql` is exactly the text PHP sends (no dynamic
   * parts rendered as PHP source such as `$id` or `{$wpdb->prefix}`), so it can
   * be previewed / EXPLAINed as is.
   */
  isLiteralSql?: boolean;
  /**
   * PHP source of the innermost enclosing function/method/closure, or the
   * whole file for top-level code (used by SELECT_FOR_UPDATE_NO_TX).
   */
  enclosingFunctionCode?: string;
  /**
   * PHP source of every enclosing function, method and closure, innermost
   * first (empty for top-level code). A closure passed to a call starts at that
   * call, so `DB::transaction(function () {` is part of its text.
   */
  enclosingFunctions?: string[];
  /** Where the outermost enclosing function starts in the file; undefined for top-level code. */
  scope?: number;
  /** The queries of the file in source order, this one included. */
  fileQueries?: ReadonlyArray<Pick<SQLCall, "line" | "column" | "scope">>;
}

export interface SourceRange {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface PHPAnalysisResult {
  calls: SQLCall[];
  /** Dynamic parts carrying unsanitized user input into each call's SQL text. */
  taintedParts: Map<SQLCall, DynPart[]>;
  /** Values of probed variables at the first call on a probed line. */
  probes: Map<number, Map<string, Value>>;
}

// -------------------------------------------------------------------------
// Database API knowledge
// -------------------------------------------------------------------------

/** Procedural database functions: index of the SQL argument for a given argument count. */
const FUNCTION_SQL_ARG: Record<string, (argCount: number) => number> = {
  mysqli_query: (n) => (n >= 2 ? 1 : 0),
  mysqli_prepare: (n) => (n >= 2 ? 1 : 0),
  mysqli_real_query: (n) => (n >= 2 ? 1 : 0),
  mysqli_multi_query: (n) => (n >= 2 ? 1 : 0),
  mysqli_execute_query: (n) => (n >= 2 ? 1 : 0),
  mysqli_stmt_prepare: () => 1,
  mysql_query: () => 0,
  mysql_unbuffered_query: () => 0,
  mysql_db_query: () => 1,
  pg_query: (n) => (n >= 2 ? 1 : 0),
  pg_send_query: (n) => (n >= 2 ? 1 : 0),
  pg_query_params: (n) => (n >= 3 ? 1 : 0),
  pg_send_query_params: (n) => (n >= 3 ? 1 : 0),
  pg_prepare: (n) => (n >= 3 ? 2 : 1),
  pg_send_prepare: (n) => (n >= 3 ? 2 : 1),
  sqlsrv_query: () => 1,
  sqlsrv_prepare: () => 1,
  oci_parse: () => 1,
  ociparse: () => 1,
  odbc_exec: () => 1,
  odbc_do: () => 1,
  odbc_prepare: () => 1,
  db2_exec: () => 1,
  db2_prepare: () => 1,
  mssql_query: () => 0,
  sybase_query: () => 0,
  sqlite_query: () => 1,
  sqlite_unbuffered_query: () => 1,
  sqlite_exec: () => 1,
  sqlite_array_query: () => 1,
  sqlite_single_query: () => 1,
  ibase_query: (n) => (n >= 2 ? 1 : 0),
  ibase_prepare: (n) => (n >= 2 ? 1 : 0),
  fbird_query: (n) => (n >= 2 ? 1 : 0),
  fbird_prepare: (n) => (n >= 2 ? 1 : 0),
  // Drupal
  db_query_range: () => 0,
  db_query_temporary: () => 0,
};

/** Functions that applications wrap their database in: `db_query("SELECT ...")`, `tep_db_query(...)`, `runQuery(...)`. */
const QUERY_FUNCTIONS = "(?:\\w+_)?(?:db|sql)_?(?:query|execute|exec)|(?:run|do|execute|exec)_?(?:query|sql)|query_?(?:db|sql)";
const QUERY_FUNCTION_RE = new RegExp(`^(?:${QUERY_FUNCTIONS})$`, "i");

const FUNCTION_FRAMEWORK: Array<[RegExp, string]> = [
  [/^mysqli_/, "mysqli"],
  [/^mysql_/, "mysql"],
  [/^pg_/, "pgsql"],
  [/^(?:sqlsrv|mssql|sybase)_/, "sqlsrv"],
  [/^oci/, "oci8"],
  [/^odbc_/, "odbc"],
  [/^db2_/, "db2"],
];

/** Databases in whose string literals a backslash is a character like any other. */
const STANDARD_SQL_FRAMEWORKS = new Set(["pgsql", "sqlsrv", "oci8", "db2", "sqlite"]);
const MYSQL_FRAMEWORKS = new Set(["mysqli", "mysql", "wordpress", "ezsql"]);
/** Data source names of PDO for them. */
const STANDARD_SQL_DSN_RE = /['"](?:pgsql|sqlite|sqlsrv|dblib|oci|ibm|firebird):|\bnew\s+\\?SQLite3\b/;
const MYSQL_DSN_RE = /['"]mysql:/;

/** Calls whose SQL is a prepared statement (values are bound separately). */
const PREPARE_APIS = new Set([
  "prepare", "mysqli_prepare", "mysqli_stmt_prepare", "pg_prepare", "pg_send_prepare", "sqlsrv_prepare", "odbc_prepare",
  "db2_prepare", "oci_parse", "ociparse", "ibase_prepare", "fbird_prepare", "createcommand",
]);

/**
 * Methods of other frameworks and database libraries. Other objects have methods
 * with these names as well, so they count only when their argument reads as SQL.
 */
const LIBRARY_METHODS = new Set([
  // Yii, CakePHP, Joomla, CodeIgniter, phpBB, SQLite3
  "createcommand", "execute", "setquery", "simple_query", "sql_query", "sql_query_limit", "querysingle",
  "findbysql", "findallbysql", "countbysql",
  // Drupal
  "queryrange", "querytemporary",
  // Doctrine DBAL 2, Zend, Laminas, Magento
  "fetchall", "fetchrow", "fetchcol", "fetchpairs", "fetchassoc", "fetcharray", "fetchcolumn",
  // ADOdb, RedBean, PEAR, PrestaShop
  "getall", "getrow", "getone", "getcol", "getcell", "getassoc", "getarray", "getvalue", "executes", "selectlimit",
  "pageexecute",
  // Moodle
  "get_records_sql", "get_records_sql_menu", "get_record_sql", "get_recordset_sql", "get_field_sql",
  "get_fieldset_sql", "record_exists_sql", "count_records_sql",
  // MeekroDB
  "queryfirstrow", "queryfirstfield", "queryfirstlist", "queryfirstcolumn", "queryonecolumn", "queryonerow",
]);

/** Calls that take a bindings argument right after the SQL. */
const BINDING_AFTER_SQL = new Set([
  // Laravel
  "select", "selectone", "scalar", "cursor", "insert", "update", "delete", "statement",
  "affectingstatement", "selectfromwriteconnection", "selectraw", "whereraw", "orwhereraw", "havingraw", "orhavingraw",
  "orderbyraw", "groupbyraw", "fromraw", "selectresultsets",
  // Doctrine DBAL
  "executequery", "executestatement", "executeupdate", "fetchallassociative", "fetchallnumeric",
  "fetchallkeyvalue", "fetchassociative", "fetchnumeric", "fetchone", "fetchfirstcolumn",
  "fetchallassociativeindexed", "iterateassociative", "iteratenumeric",
  // mysqli / pgsql / sqlsrv
  "execute_query", "mysqli_execute_query", "pg_query_params", "pg_send_query_params", "sqlsrv_query",
]);

/** Laravel methods that take raw SQL fragments rather than whole statements. */
const SQL_FRAGMENT_METHODS = new Set([
  "raw", "selectraw", "whereraw", "orwhereraw", "havingraw", "orhavingraw", "orderbyraw", "groupbyraw", "fromraw",
]);

const DOCTRINE_METHODS = new Set([
  "createquery", "createnativequery", "executequery", "executestatement", "executeupdate",
  "fetchallassociative", "fetchallnumeric", "fetchallkeyvalue", "fetchassociative", "fetchnumeric",
  "fetchone", "fetchfirstcolumn", "fetchallassociativeindexed", "iterateassociative", "iteratenumeric",
]);

const SQL_METHODS: Record<string, Set<string>> = {
  wordpress: new Set(["get_results", "get_row", "get_var", "get_col", "query", "prepare"]),
  "laravel-db": new Set([
    "select", "selectone", "scalar", "cursor", "insert", "update", "delete", "statement",
    "affectingstatement", "unprepared", "selectfromwriteconnection", ...SQL_FRAGMENT_METHODS,
  ]),
  doctrine: new Set([...DOCTRINE_METHODS, "query", "prepare", "exec"]),
  pdo: new Set(["query", "prepare", "exec"]),
  mysqli: new Set(["query", "prepare", "real_query", "multi_query", "execute_query"]),
  ezsql: new Set([
    "get_results", "get_row", "get_var", "get_col", "query", "prepare", "insert", "update", "delete",
    "replace", "show_errors", "hide_errors", "flush", "debug", "vardump",
  ]),
  unknown: new Set(["get_results", "get_row", "get_var", "get_col", "query", "prepare"]),
};

/** ezSQL methods reported even without SQL (for best-practice rules). */
const EZSQL_NON_QUERY_METHODS = new Set(["hide_errors", "show_errors", "debug", "vardump", "flush"]);

const EZSQL_DETECTION_METHODS = new Set([
  "get_results", "get_row", "get_var", "get_col", "escape", "insert", "update", "delete", "replace",
  "show_errors", "hide_errors", "flush", "debug", "vardump",
]);

/** Receivers that are never database connections even if they have query()/exec()/get(). */
const NON_DATABASE_RECEIVER_RE = /^(?:request|req|xpath|domxpath|dom|ssh|sftp|ssh2|redis|predis|memcache|memcached|cache|http|client|guzzle|curl|elastic|elasticsearch|es|mongo|mongodb|solr|ldap|input)$/i;

/**
 * Names of variables, properties, classes and accessors that hold a database
 * connection. `query()`, `prepare()`, `exec()` and `raw()` exist on many other
 * objects (search clients, mailers, template engines), whose text only counts
 * as SQL when it has the shape of a statement.
 */
const DATABASE_NAME_RE = /pdo|mysql|pgsql|postgres|sqlite|sqlsrv|mariadb|ezsql|database|connection|entitymanager|doctrine|dbal/i;
const DATABASE_SHORT_NAME_RE = /(?:^|_)(?:w?pdb|db[achio]?|conn|con|cnx|cn|link|em|sql|capsule)\d*(?:$|_)|[a-z](?:D[bB]|Dbh|Conn|Sql|Link)\d*$/i;

/** Query builders, whose raw() takes SQL. Template compilers, printers and HTML builders have one too. */
const QUERY_BUILDER_NAME_RE = /^(?:[qQ]uery(?:Builder)?|[bB]uilder|qb|q|Manager)$|[a-z](?:Query|QueryBuilder|Qb)$/;

/** Frameworks recognized by the receiver or by a method name no other library uses. */
const SPECIFIC_FRAMEWORKS = new Set(["wordpress", "ezsql", "laravel-db", "mysqli", "doctrine"]);

/** All method/function names worth looking at (lowercase). */
const CANDIDATE_NAMES = new Set<string>([
  ...Object.keys(FUNCTION_SQL_ARG),
  ...Object.values(SQL_METHODS).flatMap((set) => [...set]),
  ...LIBRARY_METHODS,
]);

/** Files that call none of them need no data-flow analysis. */
const CANDIDATE_CALL_RE = new RegExp(
  `\\b(?:${[...CANDIDATE_NAMES].join("|")}|call_user_func(?:_array)?|${QUERY_FUNCTIONS})\\s*[(/#]`
  + "|(?:->|::)\\s*(?:\\$+\\w+|\\{[^{}]*\\})\\s*[(/#]", "i"
);

/** Candidates that are words of HTML, CSS and many programs as well. */
const COMMON_NAMES = new Set([
  "select", "scalar", "cursor", "insert", "update", "delete", "replace", "statement", "raw", "flush", "debug",
]);

/** A function or method of this name (lowercase) may take SQL. */
function isCandidateName(name: string): boolean {
  return CANDIDATE_NAMES.has(name) || QUERY_FUNCTION_RE.test(name);
}

/** Length of the PHP source around a call that rules get, and of each line in it (minified files). */
const MAX_CONTEXT_LINE = 400;
const MAX_CONTEXT_CALL_LINE = 1200;

interface ReceiverInfo {
  /** `$wpdb` for `$wpdb->m()`, `$db` for `$this->db->m()`, class name for `Cls::m()`. */
  objectName: string;
  /** Class at the root of a chain (`DB` for `DB::connection()->select()`). */
  rootClass: string;
  /** Variable at the root of a chain, without `$`. */
  rootVar: string;
  /** Property / key names along the chain. */
  chain: string[];
}

/** A call that takes SQL. */
interface Sink {
  args: readonly any[];
  receiver: ReceiverInfo;
  isLibrary: boolean;
  framework: string;
  /** Which argument is the SQL; of a library, the first one when none reads like it. */
  sqlIndex: number;
}

/** Where a query is, and the code around it. */
type QueryPlace = Pick<SQLCall,
  "line" | "column" | "wrapper" | "sqlRange" | "statementLine" | "endLine" | "enclosingLoop" | "loopType"
  | "surroundingCode" | "enclosingFunctionCode" | "enclosingFunctions" | "scope">;

/** What a call makes a query, apart from its place. */
interface QueryFacts {
  facts: Omit<SQLCall, keyof QueryPlace>;
  /** User input in the SQL text. */
  tainted: DynPart[];
  /** The argument that holds the SQL. */
  sqlArg: any;
  /** The PHP value that the SQL starts with, as in `$sql LIMIT 1`. */
  opening: string | null;
}

interface FoundQuery extends Pick<QueryFacts, "tainted" | "opening"> {
  call: SQLCall;
}

/** A query in a function, with what the calls in this file that lead to it pass. */
interface ReachedQuery extends QueryFacts {
  /** Those calls, outermost first, and the one that runs the query. */
  path: readonly any[];
}

/** A call of a function of this file, which is the query when that function gets its SQL from it. */
interface OwnCall {
  place: QueryPlace;
  /** The query that its name and arguments suggest: `db_query("SELECT ...")`. */
  suggested: FoundQuery | null;
}

/** The result of `work`, or null for code of an unexpected shape. */
function safely<T>(work: () => T | null): T | null {
  try {
    return work();
  } catch {
    return null;
  }
}

function rangeOf(node: any): SourceRange | undefined {
  const loc = node?.loc;
  if (!loc?.start || !loc?.end) {
    return undefined;
  }
  return {
    startLine: loc.start.line,
    startColumn: loc.start.column,
    endLine: loc.end.line,
    endColumn: loc.end.column,
  };
}

/** 2: user input can change the statement; 1: it has a value of unknown origin; 0: only harmless ones. */
function dangerOf({ isSafe, safetySignals }: Pick<SQLCall, "isSafe" | "safetySignals">): number {
  return isSafe ? Number(safetySignals.hasDynamicParts === true && !safetySignals.hasLegacySafeHandling) : 2;
}

export class PHPASTAnalyzer {
  private readonly parser = new PhpParser();
  private sourceLines: string[] = [];
  /** The file connects to a database with standard string literals, and to no MySQL. */
  private hasStandardSql = false;

  analyzePHPCode(code: string): SQLCall[] {
    return this.analyze(code).calls;
  }

  /**
   * Analyze a PHP document. `probes` maps line numbers to variable names whose
   * values are captured at the first call on that line (used by TaintAnalyzer for
   * sinks that were not detected here).
   */
  analyze(code: string, probes?: Map<number, string[]>): PHPAnalysisResult {
    const result: PHPAnalysisResult = { calls: [], taintedParts: new Map(), probes: new Map() };
    if (!probes?.size && !CANDIDATE_CALL_RE.test(code)) {
      return result;
    }
    this.sourceLines = code.split("\n");
    this.hasStandardSql = STANDARD_SQL_DSN_RE.test(code) && !MYSQL_DSN_RE.test(code);
    const ast = this.parser.parse(code);
    if (!ast || !(probes?.size || safely(() => this.mayQuery(ast, code)) !== false)) {
      return result;
    }
    const queries = new Map<object, FoundQuery>();
    const ownCalls = new Map<object, OwnCall>();
    const reached = new Map<string, ReachedQuery>();
    const ids = new Map<object, number>();
    const engine = new FlowEngine(code, (node, eng) => {
      const query = safely(() => this.queryFacts(node, eng));
      if (eng.isInFollowedCall) {
        if (query) {
          const path = [...eng.followedCalls, node].filter(Boolean); // code that runs without a call has none
          const key = path.map((step) => ids.get(step) ?? ids.set(step, ids.size).size).join(" ");
          const known = reached.get(key);
          if (!known || !query.facts.isSafe || dangerOf(query.facts) > dangerOf(known.facts)) {
            reached.set(key, { ...query, path });
          }
        }
        return;
      }
      this.probe(node, eng, result, probes);
      const found = query && { ...query, call: { ...query.facts, ...this.placeOf(node, eng, query.sqlArg) } };
      const isOwn = safely(() => eng.isFollowed(node));
      if (isOwn && (!found || eng.declares(describeCallee(node).lower))) {
        const { name, nameNode } = describeCallee(eng.plainCall(node));
        const place = this.placeOf(node, eng, this.sqlArgument(node, eng));
        ownCalls.set(node, { place: { ...place, wrapper: name || `$${nameNode?.name ?? ""}` }, suggested: found });
      } else if (found) {
        queries.set(node, found);
      }
    });
    try {
      engine.run(ast);
    } catch {
      // Keep what was found before an unexpected AST shape.
    }
    this.addReached(queries, ownCalls, [...reached.values()]);
    const found = [...queries.values()].sort((a, b) => a.call.line - b.call.line || a.call.column - b.call.column);
    for (const { call, tainted } of found) {
      result.calls.push(call);
      if (tainted.length > 0) {
        result.taintedParts.set(call, tainted);
      }
    }
    return result;
  }

  /** The file has a call that can be a query. Without one, as in most classes of a library, there is nothing to follow. */
  private mayQuery(ast: any, code: string): boolean {
    const hasDatabase = /(?:\$|\b)db|ezsql/i.test(code);
    let isDynamic = false;
    let isNamed = false;
    for (const pending = [ast]; pending.length > 0;) {
      const node = pending.pop();
      if (node.kind === "call") {
        const callee = describeCallee(node);
        if (this.sinkOf(node, callee)) {
          return true;
        }
        isDynamic ||= callee.kind === "dynamic" || callee.lower.startsWith("call_user_func");
      } else if (node.kind === "string") {
        const name = String(node.value).split("::").pop()!.toLowerCase();
        isNamed ||= isCandidateName(name) && (hasDatabase || !COMMON_NAMES.has(name));
      }
      for (const key in node) {
        const child = SKIP_KEYS.has(key) ? null : node[key];
        for (const item of Array.isArray(child) ? child : [child]) {
          if (item && typeof item === "object") {
            pending.push(item);
          }
        }
      }
    }
    return isDynamic && isNamed;
  }

  /**
   * What the calls in this file tell about the queries in its functions: one that passes user input makes a query
   * unsafe, one that brings a value of unknown origin makes it one with such a value. A function that gets the SQL
   * from its caller has no query of its own, so that call is the query.
   */
  private addReached(queries: Map<object, FoundQuery>, ownCalls: Map<object, OwnCall>, reached: ReachedQuery[]): void {
    reached.sort((a, b) => a.path.length - b.path.length || dangerOf(b.facts) - dangerOf(a.facts));
    const completed = new Set<object>();
    for (const { path, facts, tainted, opening } of reached) {
      const known = path.filter((node) => queries.has(node)).reverse();
      // The innermost of these calls with SQL of its own. One that starts with a PHP value may get that from its caller.
      const own = known.find((node) => {
        const query = queries.get(node)!;
        return query.opening === null || query.opening === opening || !query.call.isSafe;
      });
      const site = own ?? (ownCalls.has(path[0]) ? path[0] : known[0]);
      const query = queries.get(site);
      if (!query && site) {
        queries.set(site, { call: { ...facts, ...ownCalls.get(site)!.place }, tainted, opening });
      } else if (query && dangerOf(facts) > dangerOf(query.call)) {
        Object.assign(query.call, { isSafe: facts.isSafe, safetySignals: facts.safetySignals });
        query.tainted = tainted;
      }
      if (!own && ownCalls.has(site)) {
        known.filter((node) => node !== site).forEach((node) => completed.add(node));
      }
    }
    for (const node of completed) {
      if (queries.get(node)?.call.isSafe) {
        queries.delete(node);
      }
    }
    for (const [node, { suggested }] of ownCalls) {
      if (suggested && !queries.has(node) && !completed.has(node)) {
        queries.set(node, suggested);
      }
    }
  }

  private probe(node: any, engine: FlowEngine, result: PHPAnalysisResult, probes?: Map<number, string[]>): void {
    if (probes && probes.size > 0) {
      const callee = describeCallee(node);
      const lines = new Set([node.loc?.start?.line, callee.nameNode?.loc?.start?.line]);
      for (const line of lines) {
        if (typeof line === "number" && probes.has(line) && !result.probes.has(line)) {
          const values = new Map<string, Value>();
          for (const name of probes.get(line)!) {
            values.set(name, engine.evaluateVariableName(name));
          }
          result.probes.set(line, values);
        }
      }
    }
  }

  /** The argument that a function of this file may run as SQL: one that reads like it, or that is user input. */
  private sqlArgument(node: any, engine: FlowEngine): any {
    const args = callArguments(node).map((arg) => ({ arg, ...renderParts(engine.stringParts(arg) ?? []) }));
    const found = args.find(({ text, spans }) => this.looksLikeSql(text, spans, true))
      ?? args.find(({ spans }) => spans.some(({ part }) => unsafeInput(part.value, null).length > 0));
    return found?.arg;
  }

  private placeOf(node: any, engine: FlowEngine, sqlArg: any): QueryPlace {
    const start = describeCallee(engine.plainCall(node)).nameNode?.loc?.start ?? node.loc?.start;
    const line = start?.line ?? 0;
    const column = start?.column ?? 0;
    return {
      line,
      column,
      sqlRange: rangeOf(sqlArg ?? { loc: { start, end: node.loc?.end } }),
      statementLine: engine.statementLine,
      endLine: node.loc?.end?.line,
      enclosingLoop: engine.inLoop,
      loopType: engine.loopType,
      surroundingCode: this.getSurroundingCode(line, column),
      enclosingFunctionCode: engine.enclosingFunctionCode,
      enclosingFunctions: engine.enclosingFunctions,
      scope: engine.outermostFunction,
    };
  }

  /** The lines around a call; very long ones are cut to the part next to the call. */
  private getSurroundingCode(line: number, column: number): string {
    const start = Math.max(0, line - 1 - CONTEXT_LINES);
    const end = Math.min(this.sourceLines.length, line + CONTEXT_LINES);
    return this.sourceLines.slice(start, end).map((text, i) => {
      const distance = start + i - (line - 1);
      if (distance === 0) {
        const from = text.length <= MAX_CONTEXT_CALL_LINE ? 0 : Math.max(0, column - MAX_CONTEXT_CALL_LINE / 2);
        return text.slice(from, from + MAX_CONTEXT_CALL_LINE);
      }
      return text.length <= MAX_CONTEXT_LINE ? text : distance < 0 ? text.slice(-MAX_CONTEXT_LINE) : text.slice(0, MAX_CONTEXT_LINE);
    }).join("\n");
  }

  /** The function or method that a call names takes SQL, whatever that is here. */
  private sinkOf(call: any, callee: CalleeInfo, args = callArguments(call)): Sink | null {
    const isWrapper = callee.kind === "function" && QUERY_FUNCTION_RE.test(callee.lower);
    if (!isCandidateName(callee.lower)) {
      return null;
    }
    const receiver = this.describeReceiver(callee);
    const isLibrary = isWrapper || (callee.kind !== "function" && this.isLibraryMethod(callee, receiver, args));
    const framework = isLibrary ? "unknown" : this.detectFramework(callee, receiver);
    if (!isLibrary && !this.isSQLMethod(framework, callee)) {
      return null;
    }
    if (NON_DATABASE_RECEIVER_RE.test(receiver.objectName.replace(/^\$/, ""))) {
      return null;
    }
    const sqlIndex = callee.kind === "function" && !isWrapper ? FUNCTION_SQL_ARG[callee.lower](args.length) : 0;
    const isReported = args[sqlIndex] || (framework === "ezsql" && EZSQL_NON_QUERY_METHODS.has(callee.lower));
    return isReported ? { args, receiver, isLibrary, framework, sqlIndex } : null;
  }

  /** What makes a call a query, or null for other calls. */
  private queryFacts(node: any, engine: FlowEngine): QueryFacts | null {
    if (node.kind !== "call") {
      return null;
    }
    const plain = engine.plainCall(node);
    const callee = describeCallee(plain);
    const sink = this.sinkOf(plain, callee, engine.argumentsIn(plain));
    if (!sink || (callee.kind === "method" && callee.receiver && engine.evaluate(callee.receiver).request)) {
      return null;
    }

    const { args, receiver, isLibrary, framework } = sink;
    // `run_query($connection, $sql)`, `DB::query(Database::SELECT, $sql)`
    const found = isLibrary && args.length > 1 ? args.findIndex((arg) => this.readsAsSql(arg, engine)) : -1;
    const sqlIndex = found === -1 ? sink.sqlIndex : found;
    const sqlArg = args[sqlIndex];
    if (!sqlArg) {
      return {
        facts: {
          sql: "",
          framework,
          method: callee.name,
          hasBinding: false,
          isSafe: true,
          variables: [],
          usesSprintfInterpolation: false,
          safetySignals: { ...createDefaultSafetySignals(), hasDynamicParts: false, hasUnquotedEscaping: false, taintSources: [] },
          isLiteralSql: true,
        },
        tainted: [],
        sqlArg: node,
        opening: null,
      };
    }

    // `$wpdb->get_results($wpdb->prepare(...))`: the inner prepare() is reported itself.
    if (sqlArg.kind === "call" && describeCallee(sqlArg).lower === "prepare") {
      return null;
    }

    const parts = framework === "wordpress" && callee.lower === "prepare" ? engine.preparedParts(args) : engine.stringParts(sqlArg);
    if (!parts) {
      return null;
    }

    const { text: sql, spans } = renderParts(parts);
    if (sql.trim().length === 0) {
      return null;
    }
    const isDatabase = callee.kind === "function" || SPECIFIC_FRAMEWORKS.has(framework) || this.isDatabaseReceiver(receiver);
    const isFragment = SQL_FRAGMENT_METHODS.has(callee.lower);
    if (parts.every((part) => typeof part !== "string" || part.trim() === "")) {
      // No SQL text to recognize: the whole statement comes from somewhere else.
      const fromInput = !isLibrary && spans.some(({ part }) => unsafeInput(part.value, null).length > 0);
      if (!isFragment && !(fromInput && isDatabase && this.takesStatement(callee, framework))) {
        return null;
      }
    } else if (!isFragment && !this.looksLikeSql(sql, spans, isDatabase)) {
      return null;
    }

    const analysis = this.analyzeParts(sql, spans, framework);
    const hasBinding = this.hasParameterBinding(callee, framework, args, sqlIndex);

    return {
      facts: {
        sql,
        framework,
        method: callee.name,
        hasBinding,
        isSafe: analysis.tainted.length === 0,
        variables: analysis.variables,
        usesSprintfInterpolation: analysis.placeholders.length > 0,
        safetySignals: analysis.signals,
        isLiteralSql: spans.length === 0,
      },
      tainted: analysis.tainted,
      sqlArg,
      opening: spans[0]?.start === sql.search(/\S/) ? sql.slice(spans[0].start, spans[0].end) : null,
    };
  }

  /** `DB::table('t')->insert($data)` takes data where `DB::insert($sql)` takes a statement. */
  private takesStatement(callee: CalleeInfo, framework: string): boolean {
    if (framework !== "laravel-db" || callee.kind === "static") {
      return framework !== "ezsql" || !["insert", "update", "delete", "replace"].includes(callee.lower);
    }
    return callee.receiver?.kind === "call" && describeCallee(callee.receiver).lower === "connection";
  }

  private isDatabaseReceiver(receiver: ReceiverInfo): boolean {
    return [receiver.objectName.replace(/^\$/, ""), receiver.rootClass, receiver.rootVar, ...receiver.chain]
      .some((name) => DATABASE_NAME_RE.test(name) || DATABASE_SHORT_NAME_RE.test(name));
  }

  private readsAsSql(node: any, engine: FlowEngine): boolean {
    const { text, spans } = renderParts(engine.stringParts(node) ?? []);
    return this.looksLikeSql(text, spans, true);
  }

  private looksLikeSql(sql: string, spans: readonly PartSpan[], isDatabase: boolean): boolean {
    if (isDatabase ? looksLikeSqlStatement(sql) : isSqlStatementText(sql)) {
      return true;
    }
    const first = sql.search(/\S/);
    if (first !== -1 && spans.some((span) => span.start === first)) {
      let literal = "";
      let pos = 0;
      for (const span of spans) {
        literal += sql.slice(pos, span.start) + " ";
        pos = span.end;
      }
      literal += sql.slice(pos);
      return looksLikeSqlAfterDynamicStart(literal, isDatabase ? 1 : 2);
    }
    return false;
  }

  private analyzeParts(
    sql: string,
    spans: readonly PartSpan[],
    framework: string
  ): { signals: SQLSafetySignals; tainted: DynPart[]; variables: string[]; placeholders: string[] } {
    const quotes = quoteContexts(sql, spans);
    const isMysql = MYSQL_FRAMEWORKS.has(framework);
    const isStandardSql = STANDARD_SQL_FRAMEWORKS.has(framework) || (this.hasStandardSql && !isMysql);
    const tainted: DynPart[] = [];
    const variables = new Set<string>();
    const placeholders: string[] = [];
    const sources = new Set<string>();
    let dynamic = false;
    let allSafe = true;
    let someEscaping = false;
    let someNumeric = false;
    let unquotedEscaping = false;
    let mismatchedEscaping = false;
    let direct = false;
    let risk: TaintRisk | null = null;

    spans.forEach((span, index) => {
      const part = span.part;
      const value = part.value;
      if (part.placeholder) {
        placeholders.push(part.placeholder);
      }
      if (value.trusted) {
        return;
      }
      dynamic = true;
      this.collectVariables(part.node, variables);

      const quote = quotes[index];
      const quoted = quote !== null;
      if (value.numeric || (value.signed && !quoted && !hidesCondition(sql, span.end))) {
        someNumeric = true;
        return;
      }
      if (value.quoted || (value.escaped && quoted)) {
        someEscaping = true;
      }
      if (value.escaped && !quoted && !isSafeIn(value, quote)) {
        unquotedEscaping = true;
      } else if (value.escaped && !isSafeIn(value, quote, isStandardSql)) {
        mismatchedEscaping = true;
      }
      if (isSafeIn(value, quote, isStandardSql)) {
        return;
      }
      allSafe = false;
      const input = unsafeInput(value, quote, isStandardSql);
      if (input.length === 0) {
        return;
      }
      tainted.push({ ...part, value: { ...value, taint: input } });
      // Quotes are doubled, but backslashes are not: that is enough in all databases but MySQL.
      const isEscapedElsewhere = !isMysql && isSafeIn(value, quote, true);
      for (const source of input) {
        // Quotes around a quoted literal end it. Rarer and easier to notice than a missing escape.
        const isRequoted = quoted && value.quotedTaint.includes(source) && !value.taint.includes(source);
        risk = maxRisk(risk, (isRequoted || isEscapedElsewhere) && source.risk === "HIGH" ? "MEDIUM" : source.risk);
        sources.add(source.variable);
        if (part.direct && source.path.length === 0) {
          direct = true;
        }
      }
    });

    const signals: SQLSafetySignals = {
      hasEscaping: someEscaping && allSafe,
      hasNumericValidation: someNumeric,
      hasLegacySafeHandling: dynamic && allSafe,
      hasTaintFlow: tainted.length > 0,
      taintRisk: risk,
      hasDirectUserInput: direct,
      sprintfPlaceholderTypes: placeholders.map((p) => p.toLowerCase()),
      hasDynamicParts: dynamic,
      hasUnquotedEscaping: unquotedEscaping,
      hasMismatchedEscaping: mismatchedEscaping,
      taintSources: [...sources],
    };
    return { signals, tainted, variables: [...variables], placeholders };
  }

  private collectVariables(node: any, variables: Set<string>): void {
    if (!node || typeof node !== "object") {
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((child) => this.collectVariables(child, variables));
      return;
    }
    if (node.kind === "variable") {
      if (typeof node.name === "string") {
        variables.add("$" + node.name);
      }
      return;
    }
    if (node.kind === "closure" || node.kind === "arrowfunc") {
      return;
    }
    for (const key in node) {
      if (key === "loc" || key === "kind") {
        continue;
      }
      const value = node[key];
      if (value && typeof value === "object") {
        this.collectVariables(value, variables);
      }
    }
  }

  private describeReceiver(callee: CalleeInfo): ReceiverInfo {
    const info: ReceiverInfo = { objectName: "", rootClass: "", rootVar: "", chain: [] };
    if (callee.kind === "static") {
      info.objectName = callee.className;
      info.rootClass = callee.className;
      return info;
    }
    const receiver = callee.receiver;
    if (!receiver) {
      return info;
    }
    if (receiver.kind === "variable" && typeof receiver.name === "string") {
      info.objectName = "$" + receiver.name;
    } else if (
      ["propertylookup", "nullsafepropertylookup", "staticlookup"].includes(receiver.kind)
      && typeof receiver.offset?.name === "string"
    ) {
      // $this->wpdb->method(), self::$wpdb->method(): the property names the object.
      info.objectName = "$" + receiver.offset.name;
    }

    let cur = receiver;
    for (let depth = 0; cur && depth < 32; depth++) {
      if (cur.kind === "propertylookup" || cur.kind === "nullsafepropertylookup") {
        if (typeof cur.offset?.name === "string") {
          info.chain.push(cur.offset.name);
        }
        cur = cur.what;
      } else if (cur.kind === "offsetlookup") {
        if (cur.offset?.kind === "string") {
          info.chain.push(String(cur.offset.value));
        }
        cur = cur.what;
      } else if (cur.kind === "call") {
        cur = cur.what;
      } else if (cur.kind === "staticlookup") {
        if (cur.offset?.kind === "variable" && typeof cur.offset.name === "string") {
          info.chain.push(cur.offset.name);
        }
        if (cur.what?.kind === "name" && typeof cur.what.name === "string") {
          info.rootClass = lastSegment(cur.what.name);
        }
        break;
      } else if (cur.kind === "variable") {
        info.rootVar = typeof cur.name === "string" ? cur.name : "";
        break;
      } else if (cur.kind === "name" && typeof cur.name === "string") {
        info.rootClass = lastSegment(cur.name);
        break;
      } else {
        break;
      }
    }
    return info;
  }

  private detectFramework(callee: CalleeInfo, receiver: ReceiverInfo): string {
    const method = callee.lower;
    if (callee.kind === "function") {
      for (const [pattern, framework] of FUNCTION_FRAMEWORK) {
        if (pattern.test(method)) {
          return framework;
        }
      }
      return "unknown";
    }

    const objectName = receiver.objectName;

    // WordPress before ezSQL: both share get_results/get_row/get_var/get_col.
    if (objectName === "$wpdb" || receiver.rootVar === "wpdb" || receiver.chain.includes("wpdb") || method.includes("wpdb")) {
      return "wordpress";
    }

    if (EZSQL_DETECTION_METHODS.has(method)) {
      if (
        objectName.startsWith("$db")
        || objectName.toLowerCase().includes("ezsql")
        || this.isEzSQLObjectPattern(objectName)
      ) {
        return "ezsql";
      }
      if (["get_results", "get_row", "get_var", "get_col"].includes(method)) {
        return "ezsql";
      }
    }

    if (/^(?:db|capsule)$/i.test(receiver.rootClass)) {
      return "laravel-db";
    }
    if (
      method === "raw" && !this.isDatabaseReceiver(receiver)
      && ![objectName.replace(/^\$/, ""), receiver.rootClass].some((name) => QUERY_BUILDER_NAME_RE.test(name))
    ) {
      return "unknown";
    }
    if (SQL_FRAGMENT_METHODS.has(method)) {
      return "laravel-db";
    }

    if (method === "real_query" || method === "multi_query" || method === "execute_query") {
      return "mysqli";
    }
    if (/mysqli/i.test(objectName) && (method === "query" || method === "prepare")) {
      return "mysqli";
    }

    if (DOCTRINE_METHODS.has(method)) {
      return "doctrine";
    }

    if (method === "query" || method === "prepare" || method === "exec") {
      return "pdo";
    }

    return "unknown";
  }

  private isEzSQLObjectPattern(name: string): boolean {
    if (!name) {
      return false;
    }
    return [
      /^\$database$/i,
      /^\$sql$/i,
      /^\$ezsql/i,
      /^\$ez_sql/i,
      /^\$connection$/i,
      /\bdb_/i,
      /_db$/i,
    ].some((pattern) => pattern.test(name));
  }

  private isLibraryMethod({ lower, kind }: CalleeInfo, { rootClass }: ReceiverInfo, args: readonly any[]): boolean {
    // MeekroDB has a class DB as well; query() of Laravel's takes no arguments.
    return LIBRARY_METHODS.has(lower) || (lower === "query" && kind === "static" && rootClass === "DB" && args.length > 0);
  }

  private isSQLMethod(framework: string, callee: CalleeInfo): boolean {
    if (callee.kind === "function") {
      return Object.prototype.hasOwnProperty.call(FUNCTION_SQL_ARG, callee.lower);
    }
    return SQL_METHODS[framework]?.has(callee.lower) ?? false;
  }

  private hasParameterBinding(callee: CalleeInfo, framework: string, args: readonly any[], sqlIndex: number): boolean {
    if (PREPARE_APIS.has(callee.lower)) {
      return true;
    }
    if (BINDING_AFTER_SQL.has(callee.lower) && (framework !== "pdo" && framework !== "ezsql" && framework !== "wordpress")) {
      return args[sqlIndex + 1] !== undefined;
    }
    if (framework === "laravel-db" || callee.kind === "function") {
      return false;
    }
    // Generic query()/exec(): an array literal after the SQL is a bindings list
    // (CodeIgniter, Zend). A plain variable there is usually a fetch mode.
    return args[sqlIndex + 1]?.kind === "array";
  }
}

export type { Part, Value, DynPart };
