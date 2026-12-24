import * as assert from "assert";
import { analyzeStatement, SqlDialect } from "../db/sqlGuard";

function refused(sql: string, dialect: SqlDialect): string[] {
  return analyzeStatement(sql, dialect).dangerousFunctions;
}

suite("function policy", () => {
  test("a refused function is recognized however its name is written", () => {
    for (const sql of [
      "SELECT pg_read_file('x')",
      "SELECT PG_Read_File('x')",
      "SELECT \"pg_read_file\"('x')",
      "SELECT pg_catalog.\"pg_read_file\"('x')",
      "SELECT \"pg_catalog\" . pg_read_file /* c */ -- c\n ('x')",
      "SELECT * FROM pg_read_file('x')",
    ]) {
      assert.deepStrictEqual(refused(sql, "postgresql"), ["pg_read_file"], sql);
    }
    for (const sql of ["SELECT `sleep`(1)", "SELECT SLEEP (1)", "SELECT sleep# c\n(1)", "SELECT db.`sleep`(1)", "SELECT @a := sleep(1)"]) {
      assert.deepStrictEqual(refused(sql, "mysql"), ["sleep"], sql);
    }
    assert.deepStrictEqual(refused("SELECT `šys_exec`('id')", "mysql"), ["sys_exec"], "MySQL ignores accents in names");
  });

  test("PostgreSQL's value.function notation is a call", () => {
    for (const sql of [
      "SELECT ('x'::text).pg_read_file",
      "SELECT ('x'::text).\"pg_read_file\"",
      "SELECT (ARRAY['x'])[1].pg_read_file",
      "SELECT $1.pg_read_file",
      "SELECT g.pg_read_file FROM unnest(ARRAY['x']) g",
      "SELECT g.pg_read_file FROM unnest(ARRAY['x']) AS \"g\"",
      "SELECT unnest.pg_read_file FROM unnest(ARRAY['x'])",
      "SELECT g.pg_read_file FROM ROWS FROM (unnest(ARRAY['x'])) AS g",
      "SELECT u.pg_read_file FROM CURRENT_USER u",
    ]) {
      assert.deepStrictEqual(refused(sql, "postgresql"), ["pg_read_file"], sql);
    }
  });

  test("columns, tables and strings with such a name are not calls", () => {
    for (const sql of [
      "SELECT set_config, t.pg_sleep, \"pg_read_file\" FROM pg_stat_activity t",
      "SELECT t.pg_sleep FROM (SELECT 1 AS pg_sleep) t",
      "SELECT t.pg_sleep FROM users u JOIN t ON (t.id = u.id)",
      "SELECT 'pg_read_file(1)', $$pg_sleep(1)$$",
    ]) {
      assert.deepStrictEqual(refused(sql, "postgresql"), [], sql);
    }
    assert.deepStrictEqual(refused("SELECT sleep, t.`get_lock`, \"sleep(1)\" FROM sleep t", "mysql"), []);
  });

  test("pg_* functions are refused unless they are known to only read", () => {
    for (const name of [
      "pg_advisory_lock", "pg_try_advisory_xact_lock", "pg_terminate_backend", "pg_stat_reset", "pg_stat_file",
      "pg_stat_statements_reset", "pg_sleep_for", "pg_notify", "pg_drop_replication_slot", "pg_ls_waldir",
      "pg_logical_slot_get_changes", "pg_get_wal_records_info", "pg_some_future_function",
    ]) {
      assert.deepStrictEqual(refused(`SELECT ${name}(1)`, "postgresql"), [name]);
    }
    for (const name of [
      "pg_typeof", "pg_size_pretty", "pg_total_relation_size", "pg_column_size", "pg_get_viewdef", "pg_get_indexdef",
      "pg_encoding_to_char", "pg_is_in_recovery", "pg_stat_get_live_tuples", "pg_table_is_visible", "pg_backend_pid",
    ]) {
      assert.deepStrictEqual(refused(`SELECT ${name}(1)`, "postgresql"), [], name);
    }
  });

  test("PostgreSQL functions that run SQL text or leave the transaction are refused", () => {
    for (const name of [
      "query_to_xml", "query_to_xmlschema", "query_to_xml_and_xmlschema", "table_to_xml", "cursor_to_xml",
      "schema_to_xml", "database_to_xml", "ts_stat", "ts_rewrite", "crosstab", "crosstab4", "connectby",
      "set_config", "lo_import", "lo_unlink", "dblink", "dblink_exec", "http", "http_post", "xpath_table",
      "heap_force_kill", "heap_force_freeze", "autoprewarm_start_worker", "autoprewarm_dump_now", "oracle_execute",
      "run_command_on_workers", "master_run_on_worker", "citus_move_shard_placement",
    ]) {
      assert.deepStrictEqual(refused(`SELECT * FROM ${name}('x')`, "postgresql"), [name]);
    }
  });

  test("extension schemas that act outside the database are refused", () => {
    for (const call of [
      "aws_lambda.invoke('f', '{}')", "\"aws_lambda\" . \"invoke\"('f', '{}')", "utl_file.fopen('/tmp', 'x', 'w')",
      "dbms_pipe.send_message('p')", "dbms_lock.sleep(9)", "cron.schedule('x', '* * * * *', 'SELECT 1')", "net.http_get('x')",
      "azure_storage.blob_put('a', 'b', 'c')",
    ]) {
      assert.strictEqual(refused(`SELECT ${call}`, "postgresql").length, 1, call);
    }
    assert.deepStrictEqual(refused("SELECT net.amount, cron.total(net.id), app.invoke(1) FROM net", "mysql"), []);
    for (const sql of [
      "SELECT net.amount, app.invoke(net.id) FROM net",
      "SELECT net.total, \"cron\".hours FROM calculate(5) AS net, shifts(1) cron",
      "SELECT dbms_random.value(1, 2), citus_version()",
    ]) {
      assert.deepStrictEqual(refused(sql, "postgresql"), [], sql);
    }
  });

  test("MySQL waiting, locking, file and server functions are refused", () => {
    for (const name of [
      "benchmark", "get_lock", "release_all_locks", "load_file", "sys_exec", "sys_eval", "source_pos_wait",
      "master_pos_wait", "wait_for_executed_gtid_set", "asynchronous_connection_failover_reset",
      "group_replication_set_as_primary", "keyring_key_remove", "audit_log_rotate", "mysql_firewall_flush_status",
      "set_firewall_mode", "version_tokens_set", "service_get_write_locks",
    ]) {
      assert.deepStrictEqual(refused(`SELECT ${name}('x')`, "mysql"), [name]);
    }
  });

  test("ordinary and user-defined functions stay allowed", () => {
    assert.deepStrictEqual(refused("SELECT count(*), upper(name), my_total(id), now() FROM users", "postgresql"), []);
    assert.deepStrictEqual(refused("SELECT COUNT(*), IF(a, 1, 2), app.total(id), SHA2(x, 256) FROM users", "mysql"), []);
  });
});
