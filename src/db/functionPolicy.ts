/**
 * Which function calls are refused in a preview or EXPLAIN: a READ ONLY
 * transaction that is rolled back does not undo killing a session, taking a
 * lock, reading a server file or writing through a second connection.
 *
 * User-defined functions stay allowed, so a read-only database user is still
 * the real boundary.
 */
import { isPunct, nextIndex, previousIndex, SqlDialect, Token, wordOf } from "./sqlLexer";

/**
 * PostgreSQL's own `pg_*` functions are refused unless listed here, because the
 * administrative ones grow with every release. All of these only read.
 */
const HARMLESS_PG_FUNCTIONS: readonly RegExp[] = [
  /^pg_typeof$/,
  /^pg_(?:column|database|indexes|relation|table|tablespace|total_relation)_size$/,
  /^pg_size_(?:pretty|bytes)$/,
  /^pg_get_\w*def$/,
  /^pg_get_(?:expr|keywords|object_address|partition_constraintdef|serial_sequence|userbyid)$/,
  /^pg_get_function_(?:arg_default|arguments|identity_arguments|result|sqlbody)$/,
  /^pg_get_statisticsobjdef_(?:columns|expressions)$/,
  /^pg_stat_get_\w+$/,
  /^pg_stat_statements(?:_info)?$/,
  /^pg_\w+_is_visible$/,
  /^pg_(?:relation|column)_is_updatable$/,
  /^pg_index(?:am|_column)?_has_property$/,
  /^pg_has_role$/,
  /^pg_(?:encoding_to_char|char_to_encoding|client_encoding|encoding_max_length)$/,
  /^pg_(?:is_in_recovery|is_wal_replay_paused|is_other_temp_schema|my_temp_schema)$/,
  /^pg_(?:backend_pid|blocking_pids|safe_snapshot_blocking_pids|lock_status|trigger_depth)$/,
  /^pg_(?:postmaster_start_time|conf_load_time|jit_available|settings_get_flags|show_all_settings)$/,
  /^pg_(?:collation_for|collation_actual_version|column_compression|basetype)$/,
  /^pg_(?:describe_object|identify_object|identify_object_as_address|options_to_table)$/,
  /^pg_(?:relation_filenode|relation_filepath|filenode_relation|tablespace_location|tablespace_databases)$/,
  /^pg_partition_(?:tree|ancestors|root)$/,
  /^pg_sequence_(?:last_value|parameters)$/,
  /^pg_timezone_(?:names|abbrevs)$/,
  /^pg_input_(?:is_valid|error_info)$/,
  /^pg_(?:lsn|wal_lsn_diff|current_wal_(?:lsn|insert_lsn|flush_lsn)|last_wal_(?:receive|replay)_lsn)$/,
  /^pg_(?:last_xact_replay_timestamp|xact_commit_timestamp|xact_status)$/,
  /^pg_(?:snapshot|current_snapshot|snapshot_(?:xip|xmin|xmax)|visible_in_snapshot)$/,
];

const REFUSED_FUNCTIONS: Record<SqlDialect, readonly RegExp[]> = {
  postgresql: [
    // Settings of the session, among them the read-only mode itself.
    /^set_config$/,
    // Large objects on the server's file system, second connections, web requests.
    /^lo_/,
    /^lowrite$/,
    /^dblink/,
    /^postgres_fdw_disconnect/,
    /^http(?:_|$)/,
    /^(?:query_export_to_s3|table_import_from_s3)$/,
    /^oracle_(?:execute|close_connections)$/,
    // Citus: runs commands on the worker nodes, moves shards, changes the cluster.
    /^(?:run_command_on_\w+|master_run_on_worker|citus_(?!version$)\w+)$/,
    // Maintenance that is not undone by a rollback, and repairs that delete rows.
    /^(?:brin_(?:de)?summarize_\w+|gin_clean_pending_list)$/,
    /^(?:heap_force|autoprewarm)_/,
    // These run SQL given as text, which the checks here cannot see.
    /^(?:query|table|cursor|schema|database)_to_xml/,
    /^ts_(?:stat|rewrite)$/,
    /^crosstab/,
    /^connectby$/,
    /^xpath_table$/,
  ],
  mysql: [
    /^(?:sleep|benchmark|load_file)$/,
    // Named locks and the locking service.
    /^(?:get|release|is_free|is_used)_lock$/,
    /^release_all_locks$/,
    /^service_(?:get|release)_\w*locks$/,
    // Shell access of the common lib_mysqludf_sys library.
    /^sys_/,
    // Replication: waiting, failover and group membership.
    /^(?:master|source)_pos_wait$/,
    /^master_gtid_wait$/,
    /^wait_(?:for_executed_gtid_set|until_sql_thread_after_gtids)$/,
    /^asynchronous_connection_failover_/,
    /^group_replication_/,
    // Server plugins and components.
    /^keyring_/,
    /^rotate_system_key$/,
    /^audit_/,
    /^mysql_firewall_/,
    /^(?:set_firewall_mode|read_firewall_\w+|normalize_statement)$/,
    /^version_tokens_/,
    /^flush_rewrite_rules$/,
    /^masking_dictionar\w+$/,
    /^gen_dictionary_(?:load|drop)$/,
    /^http(?:_|$)/,
  ],
};

/**
 * Schemas of PostgreSQL extensions that write files, call other services or
 * start jobs. Here the schema tells what a function does (`aws_lambda.invoke`).
 */
const REFUSED_SCHEMAS = /^(?:aws_\w+|azure_\w+|cron|dbms_(?!random$)\w+|net|utl_file)$/;

function isRefused(name: string, schema: string, dialect: SqlDialect): boolean {
  if (dialect === "postgresql" && REFUSED_SCHEMAS.test(schema)) {
    return true;
  }
  if (dialect === "postgresql" && name.startsWith("pg_")) {
    return !HARMLESS_PG_FUNCTIONS.some((pattern) => pattern.test(name));
  }
  return REFUSED_FUNCTIONS[dialect].some((pattern) => pattern.test(name));
}

/**
 * The name as the server looks it up, or "" when the token is not a name:
 * quotes removed, lower case, and without accents, which MySQL ignores when it
 * compares names.
 */
function functionName(token: Token | undefined): string {
  if (token?.type !== "word" && token?.type !== "ident") {
    return "";
  }
  const quote = token.value[0];
  const name = token.type === "word" ? token.value : token.value.slice(1, -1).replaceAll(quote + quote, quote);
  return name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

/** `pg_catalog` in `pg_catalog.pg_sleep`, "" for a name without one. */
function schemaName(tokens: readonly Token[], index: number): string {
  const dot = previousIndex(tokens, index);
  return isPunct(tokens[dot], ".") ? functionName(tokens[previousIndex(tokens, dot)]) : "";
}

/** Words before a parenthesis that open a subquery or a group, not a call. */
const GROUP_WORDS = new Set(["", "FROM", "JOIN", "LATERAL", "AS", "MATERIALIZED", "ON", "USING", "WHERE", "AND", "OR"]);

/** Functions that are written without parentheses. */
const VALUE_FUNCTION = /^(?:CURRENT_\w+|SESSION_USER|SYSTEM_USER|USER|LOCALTIME|LOCALTIMESTAMP)$/;

/** `FROM f(...)`, `FROM ROWS FROM (f(...))`, but not `FROM (SELECT ...)`. */
function isFunctionResult(tokens: readonly Token[], open: number): boolean {
  const before = previousIndex(tokens, open);
  const word = wordOf(tokens[before]);
  const isRowsFrom = word === "FROM" && wordOf(tokens[previousIndex(tokens, before)]) === "ROWS";
  return tokens[before]?.type === "ident" || isRowsFrom || !GROUP_WORDS.has(word);
}

/**
 * Names in FROM that stand for a function result: the function itself and the
 * alias after the call. PostgreSQL accepts such a name as a plain value, so
 * `alias.pg_read_file` calls the function.
 */
function functionResultNames(tokens: readonly Token[]): Set<string> {
  const names = new Set<string>();
  const opened: number[] = [];
  const addWithAlias = (callee: number, end: number) => {
    let alias = nextIndex(tokens, end);
    if (wordOf(tokens[alias]) === "AS") {
      alias = nextIndex(tokens, alias);
    }
    names.add(functionName(tokens[callee])).add(functionName(tokens[alias]));
  };

  tokens.forEach((token, i) => {
    if (isPunct(token, "(")) {
      opened.push(i);
    } else if (isPunct(token, ")") && opened.length > 0) {
      const open = opened.pop() as number;
      if (isFunctionResult(tokens, open)) {
        addWithAlias(previousIndex(tokens, open), i);
      }
    } else if (VALUE_FUNCTION.test(wordOf(token))) {
      addWithAlias(i, i);
    }
  });
  names.delete("");
  return names;
}

/** `(value).name`, `arr[1].name`, `$1.name` and `alias.name` call a one-argument function in PostgreSQL. */
function isAttributeCall(tokens: readonly Token[], index: number, resultNames: () => Set<string>): boolean {
  const dot = previousIndex(tokens, index);
  if (!isPunct(tokens[dot], ".")) {
    return false;
  }
  const owner = tokens[previousIndex(tokens, dot)];
  return (
    isPunct(owner, ")") ||
    isPunct(owner, "]") ||
    owner?.type === "number" ||
    resultNames().has(functionName(owner))
  );
}

/** Names of the refused functions a statement calls, however the name is written. */
export function findRefusedFunctions(tokens: readonly Token[], dialect: SqlDialect): string[] {
  const found = new Set<string>();
  let names: Set<string> | undefined;
  const resultNames = () => (names ??= functionResultNames(tokens));

  tokens.forEach((token, index) => {
    const name = functionName(token);
    const hasArguments = isPunct(tokens[nextIndex(tokens, index)], "(");
    // `net.total` is a column of the table alias `net`.
    const schema = hasArguments ? schemaName(tokens, index) : "";
    if (!name || !isRefused(name, schema, dialect)) {
      return;
    }
    if (hasArguments || (dialect === "postgresql" && isAttributeCall(tokens, index, resultNames))) {
      found.add(name);
    }
  });
  return Array.from(found);
}
