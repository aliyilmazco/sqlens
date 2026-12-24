import * as assert from "assert";
import {
  analyzeStatement,
  applyRowLimit,
  assertExplainable,
  assertPreviewable,
  parameterizeSql,
  UnsafeQueryError,
} from "../db/sqlGuard";

function rejects(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof UnsafeQueryError, `expected UnsafeQueryError, got ${error}`);
    assert.match((error as Error).message, pattern);
    return true;
  });
}

suite("sqlGuard: statement analysis", () => {
  test("plain SELECT is a single select statement", () => {
    const a = analyzeStatement("SELECT id, name FROM users WHERE active = 1", "mysql");
    assert.strictEqual(a.kind, "select");
    assert.strictEqual(a.statementCount, 1);
    assert.strictEqual(a.hasTopLevelLimit, false);
  });

  test("lowercase and leading comments still classify as SELECT", () => {
    const a = analyzeStatement("/* report */ -- note\n  select 1", "postgresql");
    assert.strictEqual(a.kind, "select");
    assert.strictEqual(a.normalized, "select 1");
  });

  test("counts statements separated by top-level semicolons", () => {
    assert.strictEqual(analyzeStatement("SELECT 1; DELETE FROM users", "postgresql").statementCount, 2);
    assert.strictEqual(analyzeStatement("SELECT 1;", "postgresql").statementCount, 1);
    assert.strictEqual(analyzeStatement("SELECT 1;;  ", "mysql").statementCount, 1);
  });

  test("semicolons inside strings, identifiers and comments do not split", () => {
    assert.strictEqual(analyzeStatement("SELECT 'a; DELETE FROM t' AS x", "mysql").statementCount, 1);
    assert.strictEqual(analyzeStatement('SELECT "a;b" FROM t', "postgresql").statementCount, 1);
    assert.strictEqual(analyzeStatement("SELECT `a;b` FROM t", "mysql").statementCount, 1);
    assert.strictEqual(analyzeStatement("SELECT 1 /* ; DROP TABLE t */", "mysql").statementCount, 1);
    assert.strictEqual(analyzeStatement("SELECT $$a; b$$", "postgresql").statementCount, 1);
    assert.strictEqual(analyzeStatement("SELECT $tag$ ; $tag$", "postgresql").statementCount, 1);
  });

  test("MySQL backslash escapes keep the string open; PostgreSQL standard strings do not", () => {
    // MySQL: 'a\'; DELETE ...' is one string literal.
    assert.strictEqual(analyzeStatement("SELECT 'a\\'; DELETE FROM t'", "mysql").statementCount, 1);
    // PostgreSQL (standard_conforming_strings): the string ends at \' and DELETE is a second statement.
    assert.strictEqual(analyzeStatement("SELECT 'a\\'; DELETE FROM t", "postgresql").statementCount, 2);
    // PostgreSQL E'' strings use backslash escapes.
    assert.strictEqual(analyzeStatement("SELECT E'a\\'; b'", "postgresql").statementCount, 1);
  });

  test("PostgreSQL block comments nest", () => {
    const a = analyzeStatement("SELECT /* a /* b */ ; still comment */ 1", "postgresql");
    assert.strictEqual(a.statementCount, 1);
    assert.strictEqual(a.unterminated, false);
  });

  test("MySQL '--' needs whitespace to start a comment, '#' is a comment", () => {
    assert.strictEqual(analyzeStatement("SELECT 1 -- ; DELETE FROM t", "mysql").statementCount, 1);
    assert.strictEqual(analyzeStatement("SELECT 1 # ; DELETE FROM t", "mysql").statementCount, 1);
    assert.strictEqual(analyzeStatement("SELECT 5--1", "mysql").normalized, "SELECT 5--1");
  });

  test("WITH ... main statement kind and data-modifying CTEs", () => {
    const readOnly = analyzeStatement("WITH x AS (SELECT 1) SELECT * FROM x", "postgresql");
    assert.strictEqual(readOnly.kind, "select");
    assert.strictEqual(readOnly.writesInCte, false);

    const deleting = analyzeStatement(
      "WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d",
      "postgresql"
    );
    assert.strictEqual(deleting.kind, "select");
    assert.strictEqual(deleting.writesInCte, true);

    const mainDelete = analyzeStatement("WITH old AS (SELECT id FROM t) DELETE FROM t", "postgresql");
    assert.strictEqual(mainDelete.kind, "delete");
  });

  test("detects INTO, locking clauses and MySQL executable comments", () => {
    assert.strictEqual(analyzeStatement("SELECT * INTO copy FROM users", "postgresql").hasInto, true);
    assert.strictEqual(analyzeStatement("SELECT * FROM t INTO OUTFILE '/tmp/x'", "mysql").hasInto, true);
    assert.strictEqual(analyzeStatement("SELECT * FROM t FOR UPDATE", "mysql").hasLockingClause, true);
    assert.strictEqual(analyzeStatement("SELECT * FROM t FOR NO KEY UPDATE", "postgresql").hasLockingClause, true);
    assert.strictEqual(analyzeStatement("SELECT * FROM t LOCK IN SHARE MODE", "mysql").hasLockingClause, true);
    assert.strictEqual(analyzeStatement("SELECT SUBSTRING(a FROM 1 FOR 2) FROM t", "postgresql").hasLockingClause, false);
    assert.strictEqual(analyzeStatement("SELECT 1 /*!50000 INTO OUTFILE '/x' */", "mysql").hasExecutableComment, true);
    assert.strictEqual(analyzeStatement("SELECT 'INTO' AS word", "mysql").hasInto, false);
  });

  test("top-level LIMIT ignores LIMIT inside subqueries, strings and comments", () => {
    assert.strictEqual(analyzeStatement("SELECT * FROM t LIMIT 10", "mysql").hasTopLevelLimit, true);
    assert.strictEqual(analyzeStatement("SELECT * FROM t FETCH FIRST 3 ROWS ONLY", "postgresql").hasTopLevelLimit, true);
    assert.strictEqual(
      analyzeStatement("SELECT * FROM t WHERE id IN (SELECT id FROM u LIMIT 1)", "mysql").hasTopLevelLimit,
      false
    );
    assert.strictEqual(analyzeStatement("SELECT 'LIMIT 1' FROM t", "mysql").hasTopLevelLimit, false);
    assert.strictEqual(analyzeStatement("SELECT * FROM t -- LIMIT 1", "postgresql").hasTopLevelLimit, false);
  });

  test("finds unresolved placeholders and PHP variables outside strings", () => {
    assert.deepStrictEqual(analyzeStatement("SELECT * FROM t WHERE id = ?", "mysql").placeholders, ["?"]);
    assert.deepStrictEqual(analyzeStatement("SELECT * FROM t WHERE e = :email", "mysql").placeholders, [":email"]);
    assert.deepStrictEqual(analyzeStatement("SELECT * FROM t WHERE id = $id", "mysql").placeholders, ["$id"]);
    assert.deepStrictEqual(analyzeStatement("SELECT * FROM t WHERE id = $1", "postgresql").placeholders, ["$1"]);
    assert.deepStrictEqual(analyzeStatement("SELECT * FROM t WHERE n = %s", "mysql").placeholders, ["%s"]);
    assert.deepStrictEqual(analyzeStatement("SELECT [EXPR][EXPR]", "mysql").placeholders, ["[EXPR]"]);
    assert.deepStrictEqual(analyzeStatement("SELECT created_at::date FROM t", "postgresql").placeholders, []);
    assert.deepStrictEqual(analyzeStatement("SELECT '?', ':x', '$y' FROM t", "mysql").placeholders, []);
    assert.deepStrictEqual(analyzeStatement("SELECT * FROM t WHERE name LIKE '%s%'", "mysql").placeholders, []);
  });

  test("flags side-effecting functions only when called", () => {
    assert.deepStrictEqual(
      analyzeStatement("SELECT pg_terminate_backend(pid) FROM pg_stat_activity", "postgresql").dangerousFunctions,
      ["pg_terminate_backend"]
    );
    assert.deepStrictEqual(analyzeStatement("SELECT LOAD_FILE('/etc/passwd')", "mysql").dangerousFunctions, ["load_file"]);
    assert.deepStrictEqual(analyzeStatement("SELECT set_config FROM t", "postgresql").dangerousFunctions, []);
  });

  test("reports unterminated strings and comments", () => {
    assert.strictEqual(analyzeStatement("SELECT 'abc", "mysql").unterminated, true);
    assert.strictEqual(analyzeStatement("SELECT 1 /* open", "postgresql").unterminated, true);
    assert.strictEqual(analyzeStatement("SELECT $x$ open", "postgresql").unterminated, true);
  });
});

suite("sqlGuard: preview rules", () => {
  test("allows simple SELECT, WITH ... SELECT and parenthesized UNION", () => {
    assertPreviewable("SELECT id FROM users", "mysql");
    assertPreviewable("WITH x AS (SELECT 1 AS a) SELECT a FROM x", "postgresql");
    assertPreviewable("(SELECT 1) UNION (SELECT 2)", "mysql");
  });

  test("rejects write statements and multiple statements", () => {
    rejects(() => assertPreviewable("DELETE FROM users", "mysql"), /Only SELECT/);
    rejects(() => assertPreviewable("UPDATE users SET a = 1", "postgresql"), /Only SELECT/);
    rejects(() => assertPreviewable("SELECT 1; DELETE FROM users -- x", "postgresql"), /2 statements/);
    rejects(() => assertPreviewable("SELECT 1; COMMIT", "mysql"), /2 statements/);
  });

  test("rejects hidden writes inside a SELECT", () => {
    rejects(
      () => assertPreviewable("WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d", "postgresql"),
      /data-modifying CTE/
    );
    rejects(() => assertPreviewable("SELECT * INTO users_copy FROM users", "postgresql"), /INTO/);
    rejects(() => assertPreviewable("SELECT * FROM t INTO OUTFILE '/tmp/x'", "mysql"), /INTO/);
    rejects(() => assertPreviewable("SELECT * FROM t FOR UPDATE", "mysql"), /locking/);
    rejects(() => assertPreviewable("SELECT 1 /*!50000 INTO OUTFILE '/x' */", "mysql"), /executable comments/);
    rejects(() => assertPreviewable("SELECT pg_terminate_backend(42)", "postgresql"), /side effects/);
  });

  test("rejects text the server would read differently", () => {
    // MySQL takes "--" plus a control character for a comment, so the quote after it opens nothing.
    rejects(() => assertPreviewable("SELECT 1 --\u0001'\n, 2 -- '", "mysql"), /control characters/);
    rejects(() => assertPreviewable("SELECT 'a\0b'", "postgresql"), /control characters/);
    rejects(() => assertPreviewable('SELECT U&"\\0070g_sleep"(1)', "postgresql"), /Unicode escapes/);
    rejects(() => assertPreviewable("SELECT 1 /*M! , 2 */", "mysql"), /executable comments/);
    assertPreviewable("SELECT U&'\\0061' AS a, u & \"b\" FROM t", "postgresql");
  });

  test("follows the lexical mode of the server", () => {
    const modes = {
      noBackslash: { backslashEscapes: false, doubleQuotedIdentifiers: false },
      ansiQuotes: { backslashEscapes: true, doubleQuotedIdentifiers: true },
      nonConforming: { backslashEscapes: true, doubleQuotedIdentifiers: true },
    };
    const inNoBackslash = "SELECT '\\' AS a, get_lock('x', 0) -- '";
    assertPreviewable(inNoBackslash, "mysql");
    rejects(() => assertPreviewable(inNoBackslash, "mysql", { lexicalMode: modes.noBackslash }), /get_lock/);
    const inAnsiQuotes = 'SELECT 1 AS "a\\", get_lock(\'x\', 0) -- "';
    assertPreviewable(inAnsiQuotes, "mysql");
    rejects(() => assertPreviewable(inAnsiQuotes, "mysql", { lexicalMode: modes.ansiQuotes }), /get_lock/);
    const inNonConforming = "SELECT 'a\\'' AS a, pg_read_file('x') AS f, '\\'' AS b";
    assertPreviewable(inNonConforming, "postgresql");
    rejects(() => assertPreviewable(inNonConforming, "postgresql", { lexicalMode: modes.nonConforming }), /pg_read_file/);
  });

  test("PostgreSQL literals continued on the next line stay one literal", () => {
    assert.strictEqual(assertPreviewable("SELECT 'a'\n  'b'", "postgresql").normalized, "SELECT 'a'\n  'b'");
    // The second line of an E'' literal still has backslash escapes.
    rejects(
      () => assertPreviewable("SELECT E'a'\n'\\'', pg_read_file($$x$$), '\\''", "postgresql"),
      /pg_read_file|unterminated/
    );
  });

  test("dollar quote tags may contain letters outside ASCII", () => {
    rejects(() => assertPreviewable("SELECT $é$'$é$, pg_read_file('x'), $é$'$é$", "postgresql"), /pg_read_file/);
  });

  test("rejects placeholders and unterminated SQL with a clear message", () => {
    rejects(() => assertPreviewable("SELECT * FROM t WHERE id = ?", "mysql"), /placeholders/);
    rejects(() => assertPreviewable("SELECT [EXPR][EXPR]", "mysql"), /placeholders/);
    rejects(() => assertPreviewable("SELECT 'abc", "mysql"), /unterminated/);
    rejects(() => assertPreviewable("   ", "mysql"), /no SQL statement/);
  });
});

suite("sqlGuard: explain rules", () => {
  test("SELECT is always explainable", () => {
    assert.strictEqual(assertExplainable("SELECT * FROM t", "postgresql", false).kind, "select");
  });

  test("DML needs allowNonSelect", () => {
    rejects(() => assertExplainable("DELETE FROM sessions WHERE expires_at < now()", "postgresql", false), /disabled/);
    assert.strictEqual(assertExplainable("DELETE FROM sessions", "postgresql", true).kind, "delete");
    assert.strictEqual(assertExplainable("UPDATE t SET a = 1", "mysql", true).kind, "update");
  });

  test("a SELECT that writes needs allowNonSelect too", () => {
    for (const sql of ["WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d", "SELECT * INTO copy FROM t"]) {
      rejects(() => assertExplainable(sql, "postgresql", false), /allowNonSelect/);
      assert.strictEqual(assertExplainable(sql, "postgresql", true).kind, "select");
    }
  });

  test("DDL and other statements are never explained", () => {
    rejects(() => assertExplainable("DROP TABLE users", "mysql", true), /only supported/);
    rejects(() => assertExplainable("ANALYZE SELECT 1", "mysql", true), /only supported/);
    rejects(() => assertExplainable("SELECT 1; DROP TABLE t", "postgresql", true), /2 statements/);
  });
});

suite("sqlGuard: row limit", () => {
  test("appends LIMIT when there is no top-level LIMIT", () => {
    assert.strictEqual(applyRowLimit(analyzeStatement("SELECT * FROM t", "mysql"), 5), "SELECT * FROM t LIMIT 5");
  });

  test("trailing comments and semicolons cannot swallow the LIMIT", () => {
    assert.strictEqual(
      applyRowLimit(analyzeStatement("SELECT * FROM t -- all rows", "postgresql"), 5),
      "SELECT * FROM t LIMIT 5"
    );
    assert.strictEqual(applyRowLimit(analyzeStatement("SELECT * FROM t;", "mysql"), 3), "SELECT * FROM t LIMIT 3");
  });

  test("a LIMIT inside a subquery does not stop the outer LIMIT", () => {
    assert.strictEqual(
      applyRowLimit(analyzeStatement("SELECT * FROM t WHERE id IN (SELECT id FROM u LIMIT 1)", "mysql"), 5),
      "SELECT * FROM t WHERE id IN (SELECT id FROM u LIMIT 1) LIMIT 5"
    );
  });

  test("a larger top-level LIMIT is lowered, a smaller one is kept", () => {
    const capped = (sql: string) => applyRowLimit(analyzeStatement(sql, "mysql"), 5);
    assert.strictEqual(capped("SELECT * FROM t LIMIT 100000"), "SELECT * FROM t LIMIT 5");
    assert.strictEqual(capped("SELECT * FROM t LIMIT 18446744073709551615"), "SELECT * FROM t LIMIT 5");
    assert.strictEqual(capped("  SELECT * FROM t LIMIT 20, 100 ;"), "SELECT * FROM t LIMIT 20, 5");
    assert.strictEqual(capped("SELECT * FROM t limit 100 /* n */ OFFSET 20"), "SELECT * FROM t limit 5   OFFSET 20");
    assert.strictEqual(capped("SELECT * FROM t LIMIT 3"), "SELECT * FROM t LIMIT 3");
  });

  test("a LIMIT that is not a number is left to the driver", () => {
    const capped = (sql: string) => applyRowLimit(analyzeStatement(sql, "mysql"), 5);
    assert.strictEqual(capped("SELECT * FROM t LIMIT ?"), "SELECT * FROM t LIMIT ?");
    assert.strictEqual(capped("SELECT * FROM t FETCH FIRST 100 ROWS ONLY"), "SELECT * FROM t FETCH FIRST 100 ROWS ONLY");
  });

  test("a column called limit is not a LIMIT clause", () => {
    assert.strictEqual(
      applyRowLimit(analyzeStatement("SELECT x.limit FROM x", "mysql"), 5),
      "SELECT x.limit FROM x LIMIT 5"
    );
  });

  test("string contents are preserved verbatim", () => {
    assert.strictEqual(
      applyRowLimit(analyzeStatement("SELECT 'a  --  b' AS x", "mysql"), 2),
      "SELECT 'a  --  b' AS x LIMIT 2"
    );
  });
});

suite("sqlGuard: parameterizeSql", () => {
  test("returns null when nothing needs a value", () => {
    assert.strictEqual(parameterizeSql("SELECT * FROM users WHERE id = 1", "mysql"), null);
  });

  test("PHP variables become bound parameters (quoted or not)", () => {
    const p = parameterizeSql("SELECT * FROM users WHERE id = $id AND name = '$name'", "mysql")!;
    assert.strictEqual(p.text, "SELECT * FROM users WHERE id = ? AND name = ?");
    assert.deepStrictEqual(p.slots.map((s) => s.label), ["$id", "$name"]);
    assert.deepStrictEqual(p.toParams(["7", "ann"]), [7, "ann"]);
  });

  test("braced and property/array expressions", () => {
    const p = parameterizeSql("SELECT * FROM t WHERE a = {$user->id} AND b = '{$row['k']}' AND c = $obj->x", "postgresql")!;
    assert.strictEqual(p.text, "SELECT * FROM t WHERE a = $1 AND b = $2 AND c = $3");
    assert.deepStrictEqual(p.slots.map((s) => s.label), ["{$user->id}", "{$row['k']}", "$obj->x"]);
  });

  test("named placeholders repeat one value; MySQL gets one param per occurrence", () => {
    const mysql = parameterizeSql("SELECT * FROM t WHERE a = :id OR b = :id", "mysql")!;
    assert.strictEqual(mysql.text, "SELECT * FROM t WHERE a = ? OR b = ?");
    assert.deepStrictEqual(mysql.slots, [{ label: ":id", occurrences: 2 }]);
    assert.deepStrictEqual(mysql.toParams([5]), [5, 5]);

    const pg = parameterizeSql("SELECT * FROM t WHERE a = :id OR b = :id", "postgresql")!;
    assert.strictEqual(pg.text, "SELECT * FROM t WHERE a = $1 OR b = $1");
    assert.deepStrictEqual(pg.toParams([5]), [5]);
  });

  test("positional ?, wpdb %s/%d (quoted or not), [EXPR] and PostgreSQL $n", () => {
    const p = parameterizeSql("SELECT * FROM t WHERE a = ? AND b = %d AND c = '%s' AND d = [EXPR]", "mysql")!;
    assert.strictEqual(p.text, "SELECT * FROM t WHERE a = ? AND b = ? AND c = ? AND d = ?");
    assert.strictEqual(p.slots.length, 4);

    const pg = parameterizeSql("SELECT * FROM t WHERE a = $1 AND b = $2", "postgresql")!;
    assert.strictEqual(pg.text, "SELECT * FROM t WHERE a = $1 AND b = $2");
    assert.deepStrictEqual(pg.slots.map((s) => s.label), ["$1", "$2"]);
  });

  test("casts, LIKE patterns and strings are left alone", () => {
    const p = parameterizeSql("SELECT created_at::date FROM t WHERE n LIKE '%sale%' AND x = ':no' AND id = :id", "postgresql")!;
    assert.strictEqual(p.text, "SELECT created_at::date FROM t WHERE n LIKE '%sale%' AND x = ':no' AND id = $1");
  });

  test("interpolation inside a larger literal is refused", () => {
    rejects(() => parameterizeSql("SELECT * FROM t WHERE n LIKE '%$term%'", "mysql"), /inside the string literal '%\$term%'/);
  });

  test("the parameterized SQL passes the guard only with bound parameters", () => {
    const p = parameterizeSql("SELECT * FROM users WHERE email = :email", "postgresql")!;
    rejects(() => assertPreviewable(p.text, "postgresql"), /placeholders/);
    assert.strictEqual(assertPreviewable(p.text, "postgresql", { boundParameters: 1 }).kind, "select");
    // Other placeholder kinds are still rejected even with bound parameters.
    rejects(() => assertPreviewable("SELECT * FROM t WHERE a = $1 AND b = $x", "postgresql", { boundParameters: 1 }), /\$x/);
  });

  test("table and column names built from PHP cannot be bound", () => {
    rejects(() => parameterizeSql("SELECT * FROM {$wpdb->prefix}posts WHERE ID = 1", "mysql"), /table or column name/);
    rejects(() => parameterizeSql("SELECT * FROM $this->table WHERE id = $id", "mysql"), /\$this->table/);
    rejects(() => parameterizeSql("SELECT * FROM t ORDER BY $column", "postgresql"), /\$column/);
    rejects(() => parameterizeSql("SELECT $alias.id FROM t", "mysql"), /\$alias/);
  });
});
