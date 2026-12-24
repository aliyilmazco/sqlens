import * as assert from "assert";
import { parameterizeSql, SqlDialect, UnsafeQueryError } from "../db/sqlGuard";

function bound(sql: string, dialect: SqlDialect = "mysql"): string | undefined {
  return parameterizeSql(sql, dialect)?.text;
}

function assertRefused(sql: string, dialect: SqlDialect = "mysql", pattern = /Cannot bind/): void {
  assert.throws(
    () => parameterizeSql(sql, dialect),
    (error: unknown) => error instanceof UnsafeQueryError && pattern.test(error.message),
    sql
  );
}

suite("parameterizeSql: PHP variables", () => {
  test("values are bound", () => {
    for (const [sql, text] of [
      ["SELECT * FROM t WHERE a > $x AND b != $y", "SELECT * FROM t WHERE a > ? AND b != ?"],
      ["SELECT * FROM t WHERE $min <= price AND price <= $max", "SELECT * FROM t WHERE ? <= price AND price <= ?"],
      ["SELECT * FROM t WHERE a BETWEEN $a AND $b AND c LIKE $c", "SELECT * FROM t WHERE a BETWEEN ? AND ? AND c LIKE ?"],
      ["SELECT * FROM t WHERE $day BETWEEN start_at AND end_at", "SELECT * FROM t WHERE ? BETWEEN start_at AND end_at"],
      ["SELECT * FROM t WHERE (a, b) = ($a, $b) AND c = ($c)", "SELECT * FROM t WHERE (a, b) = (?, ?) AND c = (?)"],
      ["INSERT INTO t (a, b) VALUES ($a, NOW()), ($b, '$c')", "INSERT INTO t (a, b) VALUES (?, NOW()), (?, ?)"],
      ["UPDATE t SET a = $a, b = b + $b WHERE id = -$id", "UPDATE t SET a = ?, b = b + ? WHERE id = -?"],
      ["SELECT * FROM t LIMIT $offset, $limit", "SELECT * FROM t LIMIT ?, ?"],
      ["SELECT * FROM t LIMIT $limit OFFSET $offset", "SELECT * FROM t LIMIT ? OFFSET ?"],
      ["SELECT COALESCE(a, $b), LEFT($c, 3) FROM t", "SELECT COALESCE(a, ?), LEFT(?, 3) FROM t"],
      ["SELECT CASE a WHEN $a THEN $b ELSE $c END FROM t", "SELECT CASE a WHEN ? THEN ? ELSE ? END FROM t"],
      ["SELECT * FROM t WHERE d > NOW() - INTERVAL $n DAY", "SELECT * FROM t WHERE d > NOW() - INTERVAL ? DAY"],
      ["SELECT * FROM t WHERE id IN ('$a', '$b')", "SELECT * FROM t WHERE id IN (?, ?)"],
      ["SELECT * FROM t WHERE id IN ($a, $b, {$c['d']})", "SELECT * FROM t WHERE id IN (?, ?, ?)"],
      ["SELECT * FROM t WHERE a LIKE'$x'AND b = 1", "SELECT * FROM t WHERE a LIKE ? AND b = 1"],
      ["SELECT * FROM t WHERE a = [EXPR] AND b = '[EXPR]'", "SELECT * FROM t WHERE a = ? AND b = ?"],
    ]) {
      assert.strictEqual(bound(sql), text);
    }
  });

  test("values after FROM are not table names", () => {
    assert.strictEqual(
      bound("SELECT SUBSTRING(a FROM $s FOR $n), EXTRACT(YEAR FROM $d), TRIM(BOTH $c FROM $x) FROM t"),
      "SELECT SUBSTRING(a FROM ? FOR ?), EXTRACT(YEAR FROM ?), TRIM(BOTH ? FROM ?) FROM t"
    );
    assert.strictEqual(
      bound("SELECT * FROM t WHERE a IS DISTINCT FROM $b OR a IS NOT DISTINCT FROM $c", "postgresql"),
      "SELECT * FROM t WHERE a IS DISTINCT FROM $1 OR a IS NOT DISTINCT FROM $2"
    );
    assertRefused("SELECT COUNT(*) FROM (SELECT id FROM $table) t");
  });

  test("pieces of SQL are refused", () => {
    for (const sql of [
      "$sql",
      "SELECT * FROM t WHERE $where",
      "SELECT * FROM t WHERE a = 1 AND $where",
      "SELECT * FROM t WHERE a = 1 && $where",
      "SELECT * FROM t WHERE ($where)",
      "SELECT * FROM t WHERE a = 1 $and",
      "SELECT * FROM t WHERE a $operator 5",
      "SELECT $columns FROM t",
      "SELECT DISTINCT a, $columns FROM t",
      "SELECT * $rest FROM t",
      "SELECT a AS $alias FROM t",
      "SELECT a AS '$alias' FROM t",
      "SELECT * FROM a, $table",
      "SELECT * FROM a JOIN $table ON 1 = 1",
      "SELECT * FROM `$table`",
      "SELECT * FROM wp_$table",
      "SELECT * FROM t ORDER BY id, $column",
      "SELECT * FROM t ORDER BY id $direction",
      "SELECT * FROM t GROUP BY $column",
      "SELECT a FROM t GROUP BY a HAVING $having",
      "SELECT GROUP_CONCAT(a ORDER BY $column) FROM t",
      "SELECT SUM($column) FROM t",
      "SELECT * FROM t LIMIT $limit $offset",
      "INSERT INTO t ($columns) VALUES (1)",
      "INSERT INTO t VALUES $rows",
      "UPDATE t SET $assignments",
      "UPDATE t SET a = 1, $column = 2",
      "SELECT * FROM t WHERE a = $function(1)",
      "SELECT * FROM t WHERE a = $a$b",
      "SELECT * FROM t WHERE a LIKE '%[EXPR]%'",
    ]) {
      assertRefused(sql);
    }
  });

  test("a variable compared with a constant is a column name", () => {
    for (const condition of ["$column = 5", "$column = '$value'", "$column LIKE 'a%'", "$column IN (1, 2)", "$column IS NULL"]) {
      assertRefused(`SELECT * FROM t WHERE ${condition}`);
    }
  });

  test("a bare variable in a list can hold the whole list", () => {
    for (const list of [
      "id IN ($ids)", "id IN (0, $ids)", "id IN ($ids, 0)", "id IN ($a $b)", "id NOT IN ($ids)", "id IN $ids", "FIELD(id, $ids)",
    ]) {
      assertRefused(`SELECT * FROM t WHERE ${list}`);
    }
    assertRefused("SELECT * FROM t WHERE id IN ($ids)", "mysql", /whole list/);
    assertRefused("SELECT * FROM t WHERE id = ANY(ARRAY[$ids])", "postgresql", /whole list/);
  });

  test("text that looks like an internal marker stays text", () => {
    assert.strictEqual(
      bound("SELECT * FROM t WHERE note = '__SQLENS_PHP_0__' OR id = $id"),
      "SELECT * FROM t WHERE note = '__SQLENS_PHP_0__' OR id = ?"
    );
  });

  test("MySQL gets numbers where PHP writes no quotes", () => {
    const params = (sql: string, ...values: unknown[]) => parameterizeSql(sql, "mysql")!.toParams(values);
    const bare = "SELECT * FROM t WHERE a = $a";
    for (const [typed, sent] of [["5", 5], [" -5 ", -5], ["1.50", 1.5], [".5", 0.5], ["0", 0], ["999999999999999", 999999999999999]]) {
      assert.deepStrictEqual(params(bare, typed), [sent], String(typed));
    }
    for (const typed of ["9007199254740993", "0.1234567890123456", "5 OR 1=1", "1e3", "0x1F", "", ".", "-", "2026-01-02", null]) {
      assert.deepStrictEqual(params(bare, typed), [typed], String(typed));
    }
    for (const code of ["007", "00.5", "+905321234567"]) {
      assert.deepStrictEqual(params(bare, code), [code], `${code} is more likely a zip code or a phone number`);
    }
    assert.deepStrictEqual(params("SELECT * FROM t WHERE a = $x OR b = '$x'", "5"), [5, "5"]);
    assert.deepStrictEqual(params("SELECT * FROM t WHERE a = %d AND b = %s AND c = '%s'", "5", "6", "7"), [5, "6", "7"]);
    assert.deepStrictEqual(params("SELECT * FROM t WHERE a = ? AND b = :b", "5", "6"), ["5", "6"]);
    assert.deepStrictEqual(parameterizeSql(bare, "postgresql")!.toParams(["5"]), ["5"]);
  });

  test("PostgreSQL gets separate parameters for a bare and a quoted use", () => {
    const p = parameterizeSql("SELECT * FROM t WHERE id = $x OR name = '$x' OR id = $x", "postgresql")!;
    assert.strictEqual(p.text, "SELECT * FROM t WHERE id = $1 OR name = $2 OR id = $1");
    assert.deepStrictEqual(p.slots, [{ label: "$x", occurrences: 3 }]);
    assert.deepStrictEqual(p.toParams(["7"]), ["7", "7"]);
  });

  test("places that need a literal are refused", () => {
    assertRefused("SELECT * FROM t WHERE d = DATE '$d'", "postgresql", /literal/);
    assertRefused("SELECT * FROM t WHERE a = N'$x'", "mysql", /literal/);
    assertRefused("SELECT * FROM t WHERE \"$column\" = 1", "postgresql");
  });
});

suite("parameterizeSql: PostgreSQL syntax", () => {
  test("? operators are not placeholders", () => {
    assert.strictEqual(parameterizeSql("SELECT * FROM t WHERE meta ? 'role' AND meta ?| ARRAY['a']", "postgresql"), null);
    assert.strictEqual(parameterizeSql("SELECT * FROM t WHERE meta @? '$.a'", "postgresql"), null);
    assert.strictEqual(
      bound("SELECT * FROM t WHERE meta ? $key AND meta ?& $keys AND id = ? AND n = ?||'x'", "postgresql"),
      "SELECT * FROM t WHERE meta ? $1 AND meta ?& $2 AND id = $3 AND n = $4||'x'"
    );
  });

  test("PDO's escaped ?? becomes the operator", () => {
    assert.strictEqual(bound("SELECT * FROM t WHERE meta ?? :key", "postgresql"), "SELECT * FROM t WHERE meta ? $1");
    const p = parameterizeSql("SELECT * FROM t WHERE meta ?? 'k'", "postgresql")!;
    assert.deepStrictEqual([p.text, p.slots, p.toParams([])], ["SELECT * FROM t WHERE meta ? 'k'", [], []]);
  });

  test("array slices are not named placeholders", () => {
    assert.strictEqual(parameterizeSql("SELECT a[lo:hi], b[1:n] FROM t", "postgresql"), null);
    assert.strictEqual(
      bound("SELECT a[$i], ARRAY[:x, :y] FROM t", "postgresql"),
      "SELECT a[$1], ARRAY[$2, $3] FROM t"
    );
  });

  test("dollar-quoted text is left alone", () => {
    assert.strictEqual(parameterizeSql("SELECT $$it's fine$$, $a$ $1 :x ? $a$", "postgresql"), null);
    assertRefused("SELECT $$hello $name$$", "postgresql", /string literal/);
  });
});

suite("parameterizeSql: printf and wpdb", () => {
  test("numbered directives share one value", () => {
    const p = parameterizeSql("SELECT * FROM t WHERE a = %1$d OR b = %1$d OR c = '%2$s'", "mysql")!;
    assert.strictEqual(p.text, "SELECT * FROM t WHERE a = ? OR b = ? OR c = ?");
    assert.deepStrictEqual(p.slots.map((slot) => slot.label), ["%1$d", "%2$s"]);
    assert.deepStrictEqual(p.toParams(["1", "x"]), [1, 1, "x"]);
  });

  test("%% is a percent sign once the text is a template", () => {
    assert.strictEqual(
      bound("SELECT * FROM t WHERE id = %d AND a LIKE '%%foo%%' AND b %% 2 = 0"),
      "SELECT * FROM t WHERE id = ? AND a LIKE '%foo%' AND b % 2 = 0"
    );
    assert.strictEqual(parameterizeSql("SELECT * FROM t WHERE a LIKE '%%foo%%'", "mysql"), null);
    assertRefused("SELECT * FROM t WHERE a LIKE '%%%s%%'", "mysql", /string literal/);
  });

  test("date formats are not directives", () => {
    assert.strictEqual(parameterizeSql("SELECT DATE_FORMAT(created_at, '%d') FROM t", "mysql"), null);
    assert.strictEqual(
      bound("SELECT DATE_FORMAT(NOW(), '%s'), STR_TO_DATE('1', '%d') FROM t WHERE id = ? AND a LIKE '%%x%%'"),
      "SELECT DATE_FORMAT(NOW(), '%s'), STR_TO_DATE('1', '%d') FROM t WHERE id = ? AND a LIKE '%%x%%'"
    );
    assert.strictEqual(
      bound("SELECT DATE_FORMAT(d, '%%d') FROM t WHERE id = %d"),
      "SELECT DATE_FORMAT(d, '%d') FROM t WHERE id = ?"
    );
    assertRefused("SELECT DATE_FORMAT(d, '%d') FROM t WHERE id = %d", "mysql", /string literal/);
  });

  test("only the format argument of a date function holds a date format", () => {
    for (const [sql, expected] of [
      ["d >= STR_TO_DATE('%s', '%%d.%%m.%%Y')", "d >= STR_TO_DATE(?, '%d.%m.%Y')"],
      ["d = DATE_FORMAT('%s', '%%Y')", "d = DATE_FORMAT(?, '%Y')"],
      ["d = DATE_FORMAT(IF(a, '%s', b), '%%Y')", "d = DATE_FORMAT(IF(a, ?, b), '%Y')"],
      ["d = FROM_UNIXTIME(%d, '%%d.%%m')", "d = FROM_UNIXTIME(?, '%d.%m')"],
    ]) {
      assert.strictEqual(bound(`SELECT * FROM t WHERE ${sql}`), `SELECT * FROM t WHERE ${expected}`);
    }
    assert.strictEqual(bound("SELECT strftime('%d', d) FROM t WHERE id = ?"), "SELECT strftime('%d', d) FROM t WHERE id = ?");
  });

  test("identifiers and pieces of SQL are refused", () => {
    for (const sql of ["SELECT * FROM %i", "SELECT * FROM %s", "SELECT * FROM %sposts", "SELECT * FROM t WHERE a = 1 %s", "SELECT * FROM t ORDER BY %s"]) {
      assertRefused(sql);
    }
    assert.strictEqual(parameterizeSql("SELECT * FROM t WHERE a LIKE '%i'", "mysql"), null);
  });

  test("lists of directives are single values", () => {
    assert.strictEqual(bound("SELECT * FROM t WHERE id IN (%d, %d) AND n IN (%s)"), "SELECT * FROM t WHERE id IN (?, ?) AND n IN (?)");
  });

  test("id %d is a modulo", () => {
    assert.strictEqual(parameterizeSql("SELECT id %d FROM t WHERE (a) %f = 0", "mysql"), null);
  });
});
