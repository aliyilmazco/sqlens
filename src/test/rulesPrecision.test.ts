import * as assert from "assert";
import { AntiPatternDetector } from "../analysis/antiPatterns";
import { createDefaultSafetySignals, SQLCall } from "../analysis/phpAst";
import { SQLDetector } from "../analysis/sqlDetect";
import { AntiPattern } from "../analysis/rules/ruleTypes";
import { literalEditsForFix } from "../providers/codeActionProvider";
import { computeQuickFixes } from "../providers/quickFixes";

// Correct code must stay quiet, and the real problem next to it must still be reported.

const detector = new SQLDetector();
const rules = new AntiPatternDetector();

/** Findings of every query the real PHP pipeline sees in `php`. */
function analyze(php: string): Array<{ call: SQLCall; findings: AntiPattern[] }> {
  return detector.detectSQLInDocument(`<?php\n${php}\n`).queries
    .map(call => ({ call, findings: rules.detectAntiPatterns(call) }));
}

/** Rule ids reported for any query in the PHP code. */
function php(code: string): string[] {
  const found = analyze(code);
  assert.ok(found.length > 0, `no query detected in: ${code}`);
  return found.flatMap(q => q.findings.map(p => p.type));
}

/** Rule ids for a static SQL string run with PDO. */
function sql(text: string): string[] {
  return php(`$r = $pdo->query(<<<'SQL'\n${text}\nSQL\n);`);
}

function quiet(types: string[], found: string[], input: string): void {
  for (const type of types) {
    assert.ok(!found.includes(type), `${type} should not fire for: ${input}`);
  }
}

function reported(types: string[], found: string[], input: string): void {
  for (const type of types) {
    assert.ok(found.includes(type), `${type} should fire for: ${input}\n  got: ${found.join(", ")}`);
  }
}

function sqlQuiet(types: string | string[], ...inputs: string[]): void {
  for (const input of inputs) {
    quiet([types].flat(), sql(input), input);
  }
}

function sqlFires(types: string | string[], ...inputs: string[]): void {
  for (const input of inputs) {
    reported([types].flat(), sql(input), input);
  }
}

function phpQuiet(types: string | string[], ...inputs: string[]): void {
  for (const input of inputs) {
    quiet([types].flat(), php(input), input);
  }
}

function phpFires(types: string | string[], ...inputs: string[]): void {
  for (const input of inputs) {
    reported([types].flat(), php(input), input);
  }
}

/** The SQL after each offered fix. */
function fixed(text: string, rule: string): string[] {
  return computeQuickFixes(text, rule).map(f => f.newText);
}

suite("Rule precision: lexing", () => {
  test("PostgreSQL # operators and SQL Server temp tables are not comments", () => {
    sqlQuiet(["UPDATE_NO_WHERE", "DELETE_NO_WHERE"],
      "UPDATE docs SET data = data #- '{a,b}' WHERE id = 5",
      "DELETE FROM #tmp_orders WHERE id = 1",
      "UPDATE #tmp SET a = 1 WHERE id = 2");
    sqlFires(["HARDCODED_CREDENTIALS", "PLAINTEXT_PASSWORD"], "SELECT data #>> '{b}' AS b FROM users WHERE password = 'x'");
    sqlFires("INSERT_NO_COLUMNS", "INSERT INTO #tmp VALUES (1)");
  });

  test("quoted and bracketed names are identifiers where only a name can stand", () => {
    sqlFires("INSERT_NO_COLUMNS", "INSERT INTO \"users\" VALUES (1, 'a')", "INSERT INTO [users] VALUES (1, 'a')",
      "INSERT INTO [dbo].[users] VALUES (1)");
    sqlFires("HARDCODED_CREDENTIALS", "UPDATE \"users\" SET \"password\" = 'secret123' WHERE \"id\" = 5",
      "UPDATE [users] SET name = 'a', [password] = 'secret123' WHERE id = 5");
    sqlQuiet("PLAINTEXT_PASSWORD", "UPDATE \"users\" SET \"password\" = 'secret123' WHERE \"id\" = 5");
    sqlFires("ALTER_DROP_COLUMN", "ALTER TABLE \"users\" DROP \"email\"");
    sqlFires("SELECT_STAR", "SELECT TOP (10) * FROM users", "SELECT TOP 10 * FROM users");
    // In value positions "x" stays a string (MySQL).
    sqlFires("LEADING_WILDCARD", "SELECT id FROM t WHERE name LIKE \"%x\"");
    sqlFires("HARDCODED_CREDENTIALS", "SELECT id FROM t WHERE password = \"secret\"");
  });

  test("clause words used as column names", () => {
    sqlQuiet("LIMIT_NO_ORDER_BY", "SELECT p.id, p.limit FROM plans p WHERE p.id > 5");
    sqlQuiet("NULL_COMPARISON", "UPDATE consumers SET offset = NULL WHERE id = 5");
    sqlFires("LIMIT_NO_ORDER_BY", "SELECT p.id FROM plans p WHERE p.id > 5 LIMIT 5");
  });

  test("standard SQL strings and comments that MySQL lexing cannot read", () => {
    sqlQuiet("UPDATE_NO_WHERE", "UPDATE files SET path = 'C:\\' WHERE id = 1");
    sqlQuiet("DELETE_NO_WHERE", "DELETE FROM logs --it's old\nWHERE d < 5");
    sqlFires("DELETE_NO_WHERE", "DELETE FROM logs --it's old");
    sqlQuiet("UPDATE_NO_WHERE", "UPDATE t SET a = 'it\\'s' WHERE id = 1");
  });
});

suite("Rule precision: transactions", () => {
  const select = "DB::select('SELECT id FROM t WHERE id = 1 FOR UPDATE');";

  test("a transaction closure or an earlier begin covers the lock", () => {
    phpQuiet("SELECT_FOR_UPDATE_NO_TX",
      `DB::transaction(function () { ${select} });`,
      "$conn->transactional(function ($conn) { $conn->executeQuery('SELECT id FROM t WHERE id = 1 FOR UPDATE'); });",
      "$em->wrapInTransaction(function () use ($conn) { $conn->executeQuery('SELECT id FROM t WHERE id = 1 FOR UPDATE'); });",
      `class A { function f($ids) { DB::beginTransaction(); array_map(function ($id) { ${select} }, $ids); DB::commit(); } }`,
      `class A { function f() { DB::transaction(function () { collect([1])->each(function () { ${select} }); }); } }`);
    phpFires("SELECT_FOR_UPDATE_NO_TX",
      `class A { function f() { ${select} } }`,
      `class A { function f() { DB::beginTransaction(); } function g() { ${select} } }`);
  });

  test("a locking read inside a writing statement is atomic", () => {
    sqlQuiet("SELECT_FOR_UPDATE_NO_TX",
      "UPDATE queue SET taken = 1 WHERE id = (SELECT id FROM queue ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id",
      "WITH job AS (SELECT id FROM jobs ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE jobs SET s = 1 FROM job WHERE jobs.id = job.id",
      "WITH d AS (DELETE FROM q WHERE id = (SELECT id FROM q ORDER BY id LIMIT 1 FOR UPDATE) RETURNING id) SELECT id FROM d",
      "INSERT INTO archive (id) SELECT id FROM jobs WHERE done = 1 FOR UPDATE");
    sqlFires("SELECT_FOR_UPDATE_NO_TX",
      "WITH job AS (SELECT id FROM jobs ORDER BY id LIMIT 1 FOR UPDATE) SELECT id FROM job");
  });
});

suite("Rule precision: DISTINCT with GROUP BY", () => {
  const shadowed = "SELECT DISTINCT DATE(created_at) AS created_at FROM orders GROUP BY created_at";

  test("an alias that hides the grouped column is no key", () => {
    sqlQuiet("REDUNDANT_DISTINCT", shadowed, "SELECT DISTINCT a.id FROM a JOIN b ON a.id = b.a_id GROUP BY b.id",
      "SELECT DISTINCT a, b FROM t GROUP BY ROLLUP(a, b)");
    assert.deepStrictEqual(fixed(shadowed, "REDUNDANT_DISTINCT"), []);
    assert.deepStrictEqual(
      fixed("SELECT DISTINCT a.id FROM a JOIN b ON a.id = b.a_id GROUP BY b.id", "REDUNDANT_DISTINCT"), []);
  });

  test("real keys are still found and fixed", () => {
    sqlFires("REDUNDANT_DISTINCT", "SELECT DISTINCT DATE(created_at) AS d FROM orders GROUP BY d",
      "SELECT DISTINCT a.id FROM a JOIN b ON a.id = b.a_id GROUP BY a.id",
      "SELECT DISTINCT u.* FROM users u GROUP BY u.id");
    assert.deepStrictEqual(fixed("SELECT DISTINCT u.dept AS dept FROM u GROUP BY dept", "REDUNDANT_DISTINCT"),
      ["SELECT u.dept AS dept FROM u GROUP BY dept"]);
    assert.deepStrictEqual(fixed("SELECT DISTINCT LOWER(n) AS l FROM u GROUP BY l", "REDUNDANT_DISTINCT"),
      ["SELECT LOWER(n) AS l FROM u GROUP BY l"]);
  });
});

suite("Rule precision: NULL comparisons", () => {
  test("assignments and named arguments are not comparisons", () => {
    sqlQuiet("NULL_COMPARISON",
      "WITH upd AS (UPDATE jobs SET locked_at = NULL WHERE id = 1 RETURNING id) SELECT id FROM upd",
      "MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN UPDATE SET t.note = NULL WHEN NOT MATCHED THEN INSERT (id) VALUES (s.id);",
      "EXEC dbo.GetUsers @status = NULL, @page = 1",
      "SELECT f(a => NULL)",
      "INSERT INTO t (id, a) VALUES (1, 2) ON CONFLICT (id) DO UPDATE SET a = NULL, b = EXCLUDED.b",
      "INSERT INTO t (id, a) VALUES (1, 2) ON DUPLICATE KEY UPDATE b = VALUES(a), a = NULL",
      "UPDATE t SET a = CASE WHEN b = 1 THEN 2 END, c = NULL WHERE id = 1",
      "SET @a = 1, @b = NULL");
  });

  test("comparisons next to assignments are reported and only they are fixed", () => {
    sqlFires("NULL_COMPARISON", "UPDATE t SET a = NULL WHERE b = NULL",
      "WITH u AS (UPDATE j SET a = 1 WHERE b = NULL RETURNING id) SELECT id FROM u",
      "UPDATE t SET a = CASE WHEN b = NULL THEN 2 END WHERE id = 1");
    assert.deepStrictEqual(fixed("MERGE INTO t USING s ON t.a = NULL WHEN MATCHED THEN UPDATE SET b = NULL", "NULL_COMPARISON"),
      ["MERGE INTO t USING s ON t.a IS NULL WHEN MATCHED THEN UPDATE SET b = NULL"]);
  });
});

suite("Rule precision: error disclosure", () => {
  const query = "$pdo->query('SELECT id FROM t');";

  test("a variable called $e is only an error when it was caught", () => {
    phpQuiet("ERROR_DISCLOSURE",
      "foreach ($pdo->query(\"SELECT id, title FROM events ORDER BY id\") as $e) { echo $e['title']; }",
      `$e = next_event();\n${query}\necho $e;`,
      `${query}\necho $form->error('email');`,
      `function a($pdo) {\n  ${query}\n}\nfunction b($m) {\n  try { $m->send(); } catch (Exception $e) { echo $e->getMessage(); }\n}`);
  });

  test("printed errors of the query's own function are reported", () => {
    phpFires("ERROR_DISCLOSURE",
      `try { ${query} } catch (PDOException $e) { echo $e; }`,
      `${query}\necho $db->error();`,
      `${query}\necho $this->conn->error;`,
      `class A { function f() { try { DB::transaction(function () { DB::select('SELECT 1 FROM t'); }); }\n catch (Exception $ex) { echo $ex->getMessage(); } } }`,
      "$c->query('SELECT 1 FROM t') or die($c->error);");
  });

  test("a later call that may not be a detected query does not take the report", () => {
    const prepare = "$st = $pdo->prepare('SELECT a FROM t WHERE id = ?');";
    const inTry = (later: string): string =>
      `function f($pdo, $x, $st, $queryParams) {\n  try {\n    ${prepare}\n    ${later}\n  } catch (PDOException $e) { echo $e->getMessage(); }\n}`;
    phpFires("ERROR_DISCLOSURE",
      inTry("$x->execute($queryParams);"),
      inTry("$st->bindParam(':q', $query);"),
      inTry("$st->bind_param('s', $sqlValue);"),
      inTry("$x->execute('SELECT 2 FROM t');"),
      inTry("$logger->query('SELECT 2 FROM t');"),
      inTry("$this->select('update profile');"));
  });

  test("the closest query only takes the report if its own window shows the output", () => {
    const found = analyze([
      "$note = \"one",
      "two",
      "\";",
      "",
      "",
      "$pdo->query('SELECT a FROM t');",
      "$pdo->query('SELECT b FROM t');",
      "echo $db->error;",
    ].join("\n"));
    assert.ok(found.some(q => q.findings.some(p => p.type === "ERROR_DISCLOSURE")));
  });

  test("a shared output statement is reported once, for the closest query", () => {
    const found = analyze([
      "try {",
      "  $pdo->query('SELECT a FROM t');",
      "  $pdo->query('SELECT b FROM t');",
      "  $pdo->query('SELECT c FROM t');",
      "} catch (PDOException $e) { echo $e->getMessage(); }",
    ].join("\n"));
    assert.deepStrictEqual(found.map(q => q.findings.some(p => p.type === "ERROR_DISCLOSURE")), [false, false, true]);
  });
});

suite("Rule precision: COUNT used as an existence check", () => {
  const count = "\"SELECT COUNT(*) FROM posts WHERE author = 1\"";

  test("comparisons that do not involve the result are ignored", () => {
    phpQuiet("COUNT_FOR_EXISTS",
      `if ($page < 1) { $page = 1; }\n$total = $pdo->query(${count})->fetchColumn();`,
      `$total = $pdo->query(${count})->fetchColumn();\nif (count($errors) > 0) { return; }`,
      `$total = $pdo->query(${count})->fetchColumn();\n$pages = ceil($total / 10);\nif ($pages > 1) { paginate(); }`,
      `if ($page < 1 && $pdo->query(${count})->fetchColumn()) { }`);
  });

  test("comparisons of the result are found", () => {
    phpFires("COUNT_FOR_EXISTS",
      `if ($pdo->query(${count})->fetchColumn() > 0) { }`,
      `if (0 < $wpdb->get_var(${count})) { }`,
      `$n = $wpdb->get_var(\n  $wpdb->prepare(${count}, $id)\n);\nif ($n > 0) { }`,
      `$sql = "SELECT id\n  FROM a\n  WHERE b = 1\n  ";\n$x = 1;\n$y = 2;\n$z = 3;\nif ($pdo->query(${count})->fetchColumn() > 0) { }`,
      `$n = (int) $wpdb->get_var(${count});\nif ($n === 0) { }`,
      `$stmt = $pdo->prepare(${count});\n$stmt->execute();\n$n = $stmt->fetchColumn();\nif ($n > 0) { }`,
      `$res = mysqli_query($c, ${count});\n$row = mysqli_fetch_row($res);\nif ($row[0] > 0) { }`,
      `$stmt = $db->prepare(${count});\n$stmt->execute();\n$stmt->bind_result($found);\n$stmt->fetch();\nif ($found == 0) { }`);
  });

  /** Is the EXISTS refactor offered for the first query of the PHP code? */
  const refactors = (code: string): number => {
    const [{ call }] = analyze(code);
    return computeQuickFixes(call.sql, "COUNT_FOR_EXISTS", call).length;
  };
  const inFunction = (body: string): string => `class A { function f($pdo, $db, $c, $id) {\n${body}\n} }`;
  const assigned = `$n = $pdo->query(${count})->fetchColumn();`;

  test("the EXISTS refactor is offered when the value only answers whether a row exists", () => {
    for (const body of [
      `${assigned}\nif ($n > 0) { run(); }`,
      `${assigned}\nif ($n >= 1 && $id) { run(); } elseif (!$n) { stop(); }`,
      `${assigned}\nreturn $n > 0;`,
      `${assigned}\n$found = $n != 0;\nreturn $found;`,
      `${assigned}\necho $n ? 'yes' : 'no';\nif (0 === (int) $n) { }`,
      `if (intval($wpdb->get_var($wpdb->prepare(${count}, $id))) > 0) { }`,
      `if (($n = $db->query(${count})->fetchColumn()) > 0) { }`,
      `$stmt = $pdo->prepare(${count});\n$stmt->execute([$id]);\nif ($stmt->fetchColumn() == 0) { }`,
      `$res = mysqli_query($c, ${count});\nif (!$res) { return; }\n$row = mysqli_fetch_row($res);\nif ($row[0] > 0) { }\nmysqli_free_result($res);`,
      `$stmt = $db->prepare(${count});\n$stmt->bind_param('i', $id);\n$stmt->execute();\n$stmt->bind_result($found);\n$stmt->fetch();\n$stmt->close();\nif ($found) { }`,
      `${assigned}\nif ($n > 0) { }\n$n = 7;\necho $n;`,
      `${assigned}\nif ((int) $n !== 0) { }`,
      `$n = (int) $pdo->query(${count})->fetchColumn();\nif ($n === 0) { return; }`,
      `$stmt = $pdo->prepare(${count});\n$stmt->execute();\n$stmt->bindColumn(1, $n);\n$stmt->fetch();\nif ($n > 0) { }`,
      `foreach ($ids as $id) {\n$n = 0;\n${assigned}\nif ($n > 0) { run($id); }\n}`,
    ]) {
      assert.strictEqual(refactors(inFunction(body)), 1, body);
    }
  });

  test("the EXISTS refactor is not offered when the count itself is used", () => {
    for (const body of [
      `${assigned}\nif ($n > 0) { echo $n; }`,
      `${assigned}\nif ($n > 0) { echo "Found $n posts"; }`,
      `${assigned}\nif ($n > 0) { }\nreturn $n;`,
      `${assigned}\nif ($n > 0) { }\n$this->total = $n;`,
      `${assigned}\nif ($n > 0) { }\n$data['total'] = $n;`,
      `${assigned}\nif ($n > 0) { }\nif ($n > 5) { }`,
      `${assigned}\nif ($n > 0) { }\nif ($n == 1) { }`,
      `${assigned}\nif ($n > 0) { }\n$pages = ceil($n / 10);`,
      `${assigned}\nif ($n > 0) { }\nrender(compact('n'));`,
      `${assigned}\nif ($n > 0) { }\nreturn $n ?: null;`,
      `${assigned}\nif ($n > 0) { }\n${"$a = 1;\n".repeat(20)}echo $n;`,
      `return $pdo->query(${count})->fetchColumn();`,
      `show($pdo->query(${count})->fetchColumn());`,
      `$this->total = $pdo->query(${count})->fetchColumn();\nif ($this->total > 0) { }`,
      `${assigned}`,
      `$row = $pdo->query(${count})->fetch();\nif ($row['COUNT(*)'] > 0) { }`,
      `${assigned}\nif ($n > 0) { echo "Found \${n} posts"; }`,
      `$stmt = $pdo->prepare(${count});\n$stmt->execute();\n$stmt->bindColumn(1, $n);\n$stmt->fetch();\nif ($n > 0) { echo $n; }`,
      `${assigned}\nif ($n > 0) { }\n$this->show($GLOBALS['n']);`,
      `$n = 0;\nforeach ($ids as $id) {\nif ($id) { $sum += $n; }\n${assigned}\nif ($n > 0) { run(); }\n}`,
    ]) {
      assert.strictEqual(refactors(inFunction(body)), 0, body);
    }
    assert.strictEqual(refactors(`${assigned}\nif ($n > 0) { }\n?><p><?= $n ?></p>`), 0);
  });

  test("the EXISTS refactor is not offered for a strict comparison: PostgreSQL returns a boolean", () => {
    for (const test of ["$n === 0", "0 !== $n", "$n === '0'", "(float) $n === 0"]) {
      assert.strictEqual(refactors(inFunction(`${assigned}\nif (${test}) { }`)), 0, test);
    }
  });

  test("the EXISTS refactor is not offered where it would break the code", () => {
    const offered = (code: string): number => {
      const [{ call, findings }] = analyze(code);
      assert.ok(findings.some(p => p.type === "COUNT_FOR_EXISTS"), code);
      return literalEditsForFix(count, "COUNT_FOR_EXISTS", call.sql, call).length;
    };
    assert.strictEqual(offered(`if ($pdo->query(${count})->fetchColumn() > 0) { }`), 1);
    assert.strictEqual(offered(`$r = pg_query($c, ${count});\nif (pg_fetch_result($r, 0) > 0) { }`), 0);
    assert.strictEqual(offered(`$r = sqlsrv_query($c, ${count});\n$row = sqlsrv_fetch_array($r);\nif ($row[0] > 0) { }`), 0);
    assert.strictEqual(offered(`$row = $pdo->query(${count})->fetch();\nif ($row['COUNT(*)'] > 0) { }`), 0);
    assert.strictEqual(offered(`$row = $db->get_row(${count});\nif ($row->total > 0) { }`), 0);
  });
});

suite("Rule precision: LIKE formats and joins", () => {
  test("a leading %s of prepare / sprintf is a placeholder", () => {
    phpQuiet("LEADING_WILDCARD",
      "$wpdb->prepare(\"SELECT ID FROM wp WHERE post_name LIKE '%s'\", $name);",
      "$wpdb->prepare(\"SELECT ID FROM wp WHERE post_name LIKE '%1$s'\", $name);",
      "$db->query(sprintf(\"SELECT id FROM t WHERE n LIKE '%s%%'\", $db->escape($x)));");
    phpFires("LEADING_WILDCARD",
      "$wpdb->prepare(\"SELECT ID FROM wp WHERE post_name LIKE '%%%s%%'\", $name);",
      "$db->query(sprintf(\"SELECT id FROM t WHERE n LIKE '%%smith%%' AND a = %d\", $a));");
  });

  test("lateral and table functions are not comma joins without a condition", () => {
    sqlQuiet(["CARTESIAN_JOIN", "OLD_STYLE_JOIN", "CORRELATED_SUBQUERY"],
      "SELECT o.id, i.value FROM orders o, jsonb_array_elements(o.items) i",
      "SELECT o.id, jt.sku FROM orders o, JSON_TABLE(o.doc, '$[*]' COLUMNS (sku VARCHAR(20) PATH '$.sku')) jt WHERE o.id = 5",
      "SELECT o.id, i.value FROM orders o, LATERAL (SELECT value FROM items WHERE order_id = o.id) i",
      "SELECT o.id, t.tag FROM orders o, UNNEST(o.tags) AS t(tag)",
      "SELECT o.id, g.n FROM orders o, generate_series(1, 3) g(n)");
    sqlFires("CARTESIAN_JOIN", "SELECT a.id FROM a, b", "SELECT a.id FROM a (NOLOCK), b (NOLOCK)");
    sqlFires("OLD_STYLE_JOIN", "SELECT a.id FROM a, jsonb_array_elements(a.x) i, b WHERE a.id = b.id");
  });
});

suite("Rule precision: GROUP BY", () => {
  test("casts, grouping constructs, aggregates and AT TIME ZONE", () => {
    sqlQuiet("GROUP_BY_NON_AGGREGATED",
      "SELECT a::text, COUNT(*) FROM t GROUP BY a",
      "SELECT a::double precision, b::timestamp(3) with time zone, COUNT(*) FROM t GROUP BY a, b",
      "SELECT region, city, SUM(x) FROM s GROUP BY ROLLUP(region, city)",
      "SELECT region, city, SUM(x) FROM s GROUP BY CUBE (region, city)",
      "SELECT region, city, SUM(x) FROM s GROUP BY GROUPING SETS ((region, city), (region), ())",
      "SELECT a, b, COUNT(*) FROM t GROUP BY (a, b)",
      "SELECT a, json_object_agg(b, c), jsonb_object_agg(b, c) FROM t GROUP BY a",
      "SELECT created_at AT TIME ZONE 'UTC' AS t, COUNT(*) FROM e GROUP BY created_at");
    sqlFires("GROUP_BY_NON_AGGREGATED",
      "SELECT a, b::text, COUNT(*) FROM t GROUP BY a",
      "SELECT region, city, SUM(x) FROM s GROUP BY ROLLUP(region)",
      "SELECT zone, COUNT(*) FROM e GROUP BY a");
  });
});

suite("Rule precision: prepared statement hint", () => {
  test("names, prefixes and numeric casts cannot be bound", () => {
    phpQuiet("SUGGEST_PREPARED_STMT",
      "$wpdb->get_results(\"SELECT ID FROM {$wpdb->posts} WHERE post_status = 'publish' ORDER BY ID\");",
      "$this->db->query(\"SELECT id FROM {$this->table} WHERE active = 1\");",
      "$db->query(\"SELECT id FROM $table ORDER BY $column\");",
      "$db->query(\"SELECT $columns FROM t\");",
      "$db->query(\"SELECT id FROM {$prefix}users u JOIN {$prefix}meta m ON m.uid = u.id\");",
      "$db->query(\"SELECT id FROM t WHERE id = \" . (int) $id);",
      "$db->query(\"SELECT id FROM t WHERE id = \" . intval($id));",
      "$id = intval($_GET['id']); $db->query(\"SELECT id FROM t WHERE id = $id\");",
      "$db->query(sprintf(\"SELECT id FROM %s WHERE n = %d\", $table, $n));",
      "$db->query(\"SHOW TABLES LIKE '{$this->tablePrefix}log'\");",
      "$db->query(\"SELECT 1 FROM t WHERE n = '{$this->userTable}' AND m = '$table_prefix'\");",
      "$db->query(\"UPDATE t SET $field = 1\");",
      "$db->query(\"INSERT INTO t ($cols) SELECT a FROM u\");");
  });

  test("values are still reported", () => {
    for (const code of [
      "$db->query(\"SELECT id FROM {$this->table} WHERE slug = '$slug'\");",
      "$db->query(\"SELECT id FROM t WHERE id = $id\");",
      "$db->query(\"SELECT id FROM t WHERE id IN (\" . implode(',', $ids) . \")\");",
      "$db->query(\"INSERT INTO t (a, b) VALUES (1, $b), (2, $c)\");",
      "$db->query(\"SELECT id FROM t WHERE d BETWEEN 1 AND $to\");",
      "$db->query(\"SELECT id FROM t ORDER BY id LIMIT 10, $count\");",
      "$db->query(\"SELECT id FROM t WHERE name = LOWER($name)\");",
      "$db->query(\"SELECT id FROM t WHERE name LIKE '%$q%'\");",
      "$db->query(sprintf(\"SELECT id FROM t WHERE name = %s\", $name));",
      "$db->query(\"SELECT id FROM t WHERE ref = '$timetable' AND k = '$tableId'\");",
      "$db->query(\"SELECT id FROM t WHERE MATCH (a) AGAINST ($term)\");",
    ]) {
      const found = php(code);
      // A security rule replaces the hint when it reports the same query.
      assert.ok(found.some(t => t === "SUGGEST_PREPARED_STMT" || t === "SPRINTF_TAINT" || t === "SQL_INJECTION"),
        `${code}\n  got: ${found.join(", ")}`);
    }
  });
});

suite("Rule precision: advice already followed", () => {
  test("CASE inside an aggregate needs no ELSE", () => {
    sqlQuiet("CASE_NO_ELSE",
      "SELECT COUNT(CASE WHEN paid = 1 THEN 1 END) FROM o",
      "SELECT COUNT(DISTINCT CASE WHEN paid = 1 THEN CASE WHEN x = 1 THEN id END END) FROM o");
    sqlFires("CASE_NO_ELSE", "SELECT CASE WHEN paid = 1 THEN 1 END FROM o",
      "SELECT SUM(COALESCE(CASE WHEN paid = 1 THEN 1 END, 0)) FROM o");
  });

  test("NOT IN, BETWEEN on dates and COUNT on an outer join", () => {
    sqlQuiet("NOT_IN_NULLABLE",
      "SELECT id FROM users WHERE id NOT IN (SELECT user_id FROM bans WHERE user_id IS NOT NULL)");
    sqlFires("NOT_IN_NULLABLE", "SELECT id FROM users WHERE id NOT IN (SELECT user_id FROM bans WHERE other IS NOT NULL)");
    sqlQuiet("BETWEEN_DATETIME",
      "SELECT id FROM o WHERE DATE(created_at) BETWEEN '2024-01-01' AND '2024-01-31'",
      "SELECT id FROM o WHERE created_at::date BETWEEN '2024-01-01' AND '2024-01-31'",
      "SELECT id FROM o WHERE CAST(created_at AS DATE) NOT BETWEEN '2024-01-01' AND '2024-01-31'");
    sqlFires("BETWEEN_DATETIME", "SELECT id FROM o WHERE created_at BETWEEN '2024-01-01' AND '2024-01-31'");
    sqlQuiet("COUNT_COLUMN_SEMANTICS",
      "SELECT u.id, COUNT(o.id) FROM users u LEFT JOIN orders o ON o.uid = u.id GROUP BY u.id",
      "SELECT u.id, COUNT(o.id) FROM orders o RIGHT JOIN users u ON o.uid = u.id GROUP BY u.id");
    sqlFires("COUNT_COLUMN_SEMANTICS",
      "SELECT COUNT(u.email) FROM users u LEFT JOIN orders o ON o.uid = u.id",
      "SELECT COUNT(o.id) FROM orders o JOIN users u ON o.uid = u.id");
  });

  test("a type name in CONVERT is no column", () => {
    sqlQuiet("FUNCTION_ON_COLUMN",
      "SELECT id, name FROM users WHERE created_at >= CONVERT(date, GETDATE())",
      "SELECT id FROM users WHERE created_at >= CONVERT(datetime, ?)");
    sqlFires("FUNCTION_ON_COLUMN", "SELECT id FROM users WHERE CONVERT(date, created_at) = ?",
      "SELECT id FROM users WHERE CONVERT(date, CHAR) = '1'");
  });
});

suite("Rule precision: statements", () => {
  test("sleep as a table or column name is not a call", () => {
    sqlQuiet("TIMING_ATTACK", "INSERT INTO sleep (user_id, hours) VALUES (?, ?)", "INSERT INTO benchmark (a) VALUES (1)",
      "CREATE TABLE IF NOT EXISTS sleep (id INT)");
    sqlFires("TIMING_ATTACK", "SELECT id FROM t WHERE id = 1 OR SLEEP(5)", "SELECT BENCHMARK(100, MD5('a'))");
  });

  test("every second statement is stacked; routine bodies are one statement", () => {
    sqlFires("STACKED_QUERIES", "SELECT 1; EXEC xp_cmdshell 'dir'", "SELECT 1; CALL p()", "SELECT 1; SET @a = 2",
      "SELECT 1; REPLACE INTO t (a) VALUES (1)",
      "DROP TRIGGER IF EXISTS x; CREATE TRIGGER x AFTER INSERT ON o FOR EACH ROW BEGIN SET @a = 1; END",
      "CREATE PROCEDURE p() BEGIN SELECT 1; END; DROP TABLE users");
    sqlQuiet("STACKED_QUERIES",
      "CREATE TRIGGER trg AFTER INSERT ON orders FOR EACH ROW BEGIN UPDATE stats SET n = n + 1 WHERE id = 1; UPDATE users SET o = o + 1 WHERE id = NEW.user_id; END",
      "CREATE DEFINER=`root`@`localhost` PROCEDURE p() BEGIN DECLARE x INT; IF 1 THEN SELECT 1; END IF; END",
      "CREATE OR REPLACE FUNCTION g() RETURNS void AS $$ BEGIN PERFORM 1; PERFORM 2; END $$ LANGUAGE plpgsql",
      "CREATE FUNCTION f() RETURNS int AS $body$ SELECT 1; SELECT 2; $body$ LANGUAGE sql",
      "SELECT 1;");
  });

  test("column renames and columns called like statements", () => {
    sqlQuiet("RENAME_TABLE", "ALTER TABLE a RENAME x TO y", "ALTER TABLE a RENAME COLUMN x TO y");
    sqlFires("RENAME_TABLE", "ALTER TABLE a RENAME TO b", "ALTER TABLE a RENAME b");
    sqlQuiet("DDL_IN_APP", "SELECT id FROM t WHERE revoke IS NULL", "SELECT grant FROM t");
    sqlFires("DDL_IN_APP", "REVOKE SELECT ON t FROM u", "SELECT 1; GRANT ALL ON db.* TO u");
  });

  test("a chunked delete loop is not N+1", () => {
    phpQuiet("N_PLUS_ONE",
      "do { $n = $pdo->exec('DELETE FROM logs WHERE d < 1 LIMIT 1000'); } while ($n > 0);");
    phpFires("N_PLUS_ONE",
      "do { $pdo->exec(\"DELETE FROM logs WHERE id = $id LIMIT 1\"); } while ($id = next($ids));",
      "do { $pdo->query('SELECT id FROM logs LIMIT 1000'); } while ($n > 0);");
  });
});

suite("Rule precision: many queries in one large function", () => {
  // Reading the whole function once per query takes seconds here; once in all, well under 100 ms.
  const BOUND_MS = 2000;
  const COUNT = 3000;

  test("the surrounding source is not rescanned for every query", function () {
    this.timeout(60000);
    for (const line of [
      "try { $pdo->query('SELECT a FROM t'); } catch (PDOException $e) { echo $e->getMessage(); }",
      "try { $pdo->query('SELECT a FROM t'); } catch (PDOException $e) { echo $e; }",
      "run(function () use ($pdo) { $pdo->query('SELECT a FROM t FOR UPDATE'); });",
      "$pdo->query('SELECT a FROM t FOR UPDATE');",
    ]) {
      for (const code of [`function f($pdo) {\n${`${line}\n`.repeat(COUNT)}}`, `${line}\n`.repeat(COUNT)]) {
        const queries = detector.detectSQLInDocument(`<?php\n${code}\n`).queries;
        assert.strictEqual(queries.length, COUNT);
        const started = Date.now();
        for (const call of queries) {
          rules.detectAntiPatterns(call);
        }
        assert.ok(Date.now() - started < BOUND_MS, `${line}: ${Date.now() - started} ms`);
      }
    }
  });
});

suite("Rule precision: quick fixes and large inputs", () => {
  test("no fix deletes a comment", () => {
    assert.deepStrictEqual(fixed("SELECT a FROM t WHERE a = /* why */ NULL", "NULL_COMPARISON"), []);
    assert.deepStrictEqual(fixed("SELECT DISTINCT -- keep\n a FROM t GROUP BY a", "REDUNDANT_DISTINCT"), []);
    assert.deepStrictEqual(fixed("SELECT COUNT(/* all */ *) FROM t", "COUNT_FOR_EXISTS"), []);
    assert.deepStrictEqual(fixed("SELECT a FROM t WHERE a = NULL -- why", "NULL_COMPARISON"),
      ["SELECT a FROM t WHERE a IS NULL -- why"]);
  });

  test("the recursive part of a recursive CTE keeps UNION", () => {
    const recursive = "WITH RECURSIVE t AS (SELECT id, parent_id FROM cat WHERE id = 1 UNION SELECT c.id, c.parent_id FROM cat c JOIN t ON c.parent_id = t.id) SELECT id FROM t";
    sqlQuiet("UNION_VS_UNION_ALL", recursive);
    assert.deepStrictEqual(fixed(recursive, "UNION_VS_UNION_ALL"), []);
    const mixed = `${recursive} UNION SELECT id FROM other`;
    assert.deepStrictEqual(fixed(mixed, "UNION_VS_UNION_ALL"), [`${recursive} UNION ALL SELECT id FROM other`]);
    sqlFires("UNION_VS_UNION_ALL", "WITH RECURSIVE t AS (SELECT a FROM x UNION SELECT a FROM y) SELECT a FROM t");
  });

  test("large adversarial inputs finish quickly and do not overflow", () => {
    const call = (text: string): SQLCall => ({
      sql: text, line: 1, column: 0, framework: "pdo", method: "query", hasBinding: false, isSafe: true,
      variables: [], enclosingLoop: false, loopType: null, surroundingCode: "", usesSprintfInterpolation: false,
      safetySignals: createDefaultSafetySignals(),
    });
    const inputs = [
      "SELECT 1" + " UNION x".repeat(130000),
      "SELECT a FROM t WHERE x = " + "$a[ ".repeat(250000),
      "SELECT a FROM t WHERE x IN (" + "$a,".repeat(20000) + "1)",
      "SELECT a FROM t GROUP BY " + "(".repeat(30000) + "a" + ")".repeat(30000),
      "SET " + ", SET ".repeat(10000),
    ];
    for (const input of inputs) {
      const started = Date.now();
      rules.detectAntiPatterns(call(input));
      assert.ok(Date.now() - started < 5000, `${input.slice(0, 40)}: ${Date.now() - started} ms`);
    }
  });
});

suite("Rule precision: columns with a single value", () => {
  /** Number of times the rule is reported for all queries of the code together. */
  function check(count: number, rule: string, name: string, code: string): void {
    test(`${rule} ${count === 0 ? "stays silent" : `is reported ${count === 1 ? "once" : `${count} times`}`}: ${name}`, () => {
      assert.strictEqual(php(code).filter(type => type === rule).length, count, code);
    });
  }

  check(0, "GROUP_BY_NON_AGGREGATED", "year and month", `$pdo->query("SELECT YEAR(created_at), MONTH(created_at), COUNT(*) FROM orders GROUP BY YEAR(created_at), MONTH(created_at)");`);
  check(0, "GROUP_BY_NON_AGGREGATED", "concat of grouped expressions", `$pdo->query("SELECT CONCAT(YEAR(d), '-', MONTH(d)) AS ym, COUNT(*) FROM orders GROUP BY YEAR(d), MONTH(d)");`);
  check(0, "GROUP_BY_NON_AGGREGATED", "grouped expression inside another", `$pdo->query("SELECT DATE_FORMAT(DATE(d), '%Y'), COUNT(*) FROM orders GROUP BY DATE(d)");`);
  check(0, "GROUP_BY_NON_AGGREGATED", "arithmetic on a grouped expression", `$pdo->query("SELECT FLOOR(price / 10) * 10 AS low, FLOOR(price / 10) * 10 + 9 AS high, COUNT(*) FROM p GROUP BY FLOOR(price / 10)");`);
  check(0, "GROUP_BY_NON_AGGREGATED", "grouped expression with other spacing", `$pdo->query("SELECT YEAR( d ), COUNT(*) FROM orders GROUP BY year(d)");`);
  check(0, "GROUP_BY_NON_AGGREGATED", "case over a grouped expression", `$pdo->query("SELECT CASE WHEN YEAR(d) > 2020 THEN 'new' ELSE 'old' END AS age, COUNT(*) FROM orders GROUP BY YEAR(d)");`);
  check(1, "GROUP_BY_NON_AGGREGATED", "another part of the same column", `$pdo->query("SELECT CONCAT(YEAR(d), '-', MONTH(d)) AS ym, COUNT(*) FROM orders GROUP BY YEAR(d)");`);
  check(1, "GROUP_BY_NON_AGGREGATED", "the column itself", `$pdo->query("SELECT d, COUNT(*) FROM orders GROUP BY YEAR(d)");`);
  check(1, "GROUP_BY_NON_AGGREGATED", "other column beside a grouped expression", `$pdo->query("SELECT CONCAT(YEAR(d), name), COUNT(*) FROM orders GROUP BY YEAR(d)");`);
  check(1, "GROUP_BY_NON_AGGREGATED", "plain", `$pdo->query("SELECT name, city, COUNT(*) FROM users GROUP BY city");`);
  check(0, "GROUP_BY_NON_AGGREGATED", "alias of a grouped expression", `$pdo->query("SELECT CONCAT(a, b) AS k, COUNT(*) FROM t GROUP BY k");`);
  check(0, "GROUP_BY_NON_AGGREGATED", "expression over an alias", `$pdo->query("SELECT DATE(d) AS day, COUNT(*) FROM t GROUP BY day");`);
  check(0, "GROUP_BY_NON_AGGREGATED", "ANY_VALUE", `$pdo->query("SELECT ANY_VALUE(name), city, COUNT(*) FROM users GROUP BY city");`);
  check(0, "GROUP_BY_NON_AGGREGATED", "constant expression", `$pdo->query("SELECT 'x' AS kind, city, NOW(), COUNT(*) FROM users GROUP BY city");`);
  check(0, "GROUP_BY_NON_AGGREGATED", "WHERE fixes the column", `$pdo->query("SELECT user_id, status, COUNT(*) FROM orders WHERE user_id = 5 GROUP BY status");`);
  check(0, "GROUP_BY_NON_AGGREGATED", "WHERE fixes the column, bound", `$s = $pdo->prepare("SELECT o.user_id, o.status, COUNT(*) FROM orders o WHERE o.user_id = ? GROUP BY o.status");`);
  check(1, "GROUP_BY_NON_AGGREGATED", "WHERE does not fix it", `$pdo->query("SELECT user_id, status, COUNT(*) FROM orders WHERE user_id > 5 GROUP BY status");`);
  check(1, "GROUP_BY_NON_AGGREGATED", "WHERE fixes it only in one branch", `$pdo->query("SELECT user_id, status, COUNT(*) FROM orders WHERE user_id = 5 OR vip = 1 GROUP BY status");`);
  check(0, "GROUP_BY_NON_AGGREGATED", "group by id column through a join", `$pdo->query("SELECT u.id, u.name, COUNT(o.id) FROM users u LEFT JOIN orders o ON o.user_id = u.id GROUP BY u.id");`);
  check(1, "GROUP_BY_NON_AGGREGATED", "group by foreign key", `$pdo->query("SELECT o.user_id, o.total, COUNT(*) FROM orders o GROUP BY o.user_id");`);
  check(0, "GROUP_BY_NON_AGGREGATED", "key reached through the join", `$pdo->query("SELECT o.user_id, u.name, COUNT(*) FROM orders o JOIN users u ON u.id = o.user_id GROUP BY o.user_id");`);
  check(0, "LIMIT_NO_ORDER_BY", "id", `$pdo->query("SELECT name FROM users WHERE id = 5 LIMIT 1");`);
  check(0, "LIMIT_NO_ORDER_BY", "email", `$s = $pdo->prepare("SELECT id, name FROM users WHERE email = ? LIMIT 1");`);
  check(0, "LIMIT_NO_ORDER_BY", "username", `$s = $pdo->prepare("SELECT id, password FROM users WHERE username = ? LIMIT 1");`);
  check(0, "LIMIT_NO_ORDER_BY", "login", `$s = $pdo->prepare("SELECT id, password FROM users WHERE login = ? LIMIT 1");`);
  check(0, "LIMIT_NO_ORDER_BY", "slug", `$s = $pdo->prepare("SELECT id, title FROM posts WHERE slug = ? LIMIT 1");`);
  check(0, "LIMIT_NO_ORDER_BY", "token", `$s = $pdo->prepare("SELECT user_id FROM password_resets WHERE token = ? LIMIT 1");`);
  check(0, "LIMIT_NO_ORDER_BY", "uuid", `$s = $pdo->prepare("SELECT name FROM files WHERE uuid = :uuid LIMIT 1");`);
  check(0, "LIMIT_NO_ORDER_BY", "sku", `$s = $pdo->prepare("SELECT name FROM products WHERE sku = :sku LIMIT 1");`);
  check(0, "LIMIT_NO_ORDER_BY", "api key", `$s = $pdo->prepare("SELECT user_id FROM clients WHERE api_key = :k LIMIT 1");`);
  check(0, "LIMIT_NO_ORDER_BY", "isbn and active", `$s = $pdo->prepare("SELECT title FROM books WHERE isbn = :k AND deleted_at IS NULL LIMIT 1");`);
  check(0, "LIMIT_NO_ORDER_BY", "session id", `$s = $pdo->prepare("SELECT data FROM sessions WHERE session_id = ? LIMIT 1");`);
  check(0, "LIMIT_NO_ORDER_BY", "option name", `$s = $pdo->prepare("SELECT value FROM settings WHERE \`key\` = ? LIMIT 1");`);
  check(1, "LIMIT_NO_ORDER_BY", "status", `$pdo->query("SELECT name FROM users WHERE status = 'active' LIMIT 1");`);
  check(1, "LIMIT_NO_ORDER_BY", "foreign key", `$pdo->query("SELECT total FROM orders WHERE user_id = 7 LIMIT 1");`);
  check(1, "LIMIT_NO_ORDER_BY", "several rows", `$pdo->query("SELECT name FROM users WHERE username = 'x' LIMIT 5");`);
  check(1, "LIMIT_NO_ORDER_BY", "username or", `$pdo->query("SELECT name FROM users WHERE username = 'x' OR nick = 'x' LIMIT 1");`);
});

suite("Rule precision: one output statement, several queries", () => {
  function check(count: number, name: string, code: string): void {
    test(`${count === 1 ? "one report" : `${count} reports`}: ${name}`, () => {
      assert.strictEqual(php(code).filter(type => type === "ERROR_DISCLOSURE").length, count, code);
    });
  }

  check(1, "two queries, one catch", `try { $a = $pdo->query("SELECT id, name FROM a WHERE id = 1"); $b = $pdo->query("SELECT id, name FROM b WHERE id = 1"); } catch (PDOException $e) { echo $e->getMessage(); }`);
  check(1, "two queries on lines of their own", [
    `try {`,
    `  $a = $pdo->query("SELECT id, name FROM a WHERE id = 1");`,
    `  $b = $pdo->query("SELECT id, name FROM b WHERE id = 1");`,
    `} catch (PDOException $e) {`,
    `  echo $e->getMessage();`,
    `}`,
  ].join("\n"));
  check(1, "query in a variable", [
    `try {`,
    `  $sql = "SELECT id, name FROM a WHERE id = 1";`,
    `  $a = $pdo->query($sql);`,
    `  $sql = "SELECT id, name FROM b WHERE id = 1";`,
    `  $b = $pdo->query($sql);`,
    `} catch (PDOException $e) {`,
    `  echo $e->getMessage();`,
    `}`,
  ].join("\n"));
  check(1, "prepare and execute", [
    `try {`,
    `  $a = $pdo->prepare("SELECT id, name FROM a WHERE id = ?");`,
    `  $a->execute([1]);`,
    `  $b = $pdo->prepare("SELECT id, name FROM b WHERE id = ?");`,
    `  $b->execute([1]);`,
    `} catch (PDOException $e) {`,
    `  die($e->getMessage());`,
    `}`,
  ].join("\n"));
  check(2, "two queries with a die each", [
    `$a = mysqli_query($c, "SELECT id, name FROM a WHERE id = 1") or die(mysqli_error($c));`,
    `$b = mysqli_query($c, "SELECT id, name FROM b WHERE id = 1") or die(mysqli_error($c));`,
  ].join("\n"));
  check(1, "other libraries, one catch", [
    `try {`,
    `  $a = $this->db->fetchAll("SELECT id, name FROM a WHERE id = 1");`,
    `  $b = $this->db->fetchAll("SELECT id, name FROM b WHERE id = 1");`,
    `} catch (Exception $e) {`,
    `  echo $e->getMessage();`,
    `}`,
  ].join("\n"));
  check(1, "wrapper, one catch", [
    `try {`,
    `  $a = db_query("SELECT id, name FROM a WHERE id = 1");`,
    `  $b = db_query("SELECT id, name FROM b WHERE id = 1");`,
    `} catch (Exception $e) {`,
    `  echo $e->getMessage();`,
    `}`,
  ].join("\n"));
  check(1, "dynamic method, one catch", [
    `try {`,
    `  $a = $pdo->{'query'}("SELECT id, name FROM a WHERE id = 1");`,
    `  $b = $pdo->query("SELECT id, name FROM b WHERE id = 1");`,
    `} catch (Exception $e) {`,
    `  echo $e->getMessage();`,
    `}`,
  ].join("\n"));
  check(2, "two functions, each with its own output", [
    "function a($pdo) { try { $pdo->query('SELECT a FROM t'); } catch (PDOException $e) { echo $e->getMessage(); } }",
    "function b($pdo) { try { $pdo->query('SELECT b FROM t'); } catch (PDOException $e) { echo $e->getMessage(); } }",
  ].join("\n"));
});

suite("rules precision: table names from PHP", () => {
  const query = (text: string): string => `$wpdb->get_results("${text}");`;

  test("{$wpdb->prefix}orders o: the alias is o", () => {
    phpFires("CORRELATED_SUBQUERY", query("SELECT o.id FROM {$wpdb->prefix}orders o"
      + " WHERE (SELECT COUNT(*) FROM {$wpdb->prefix}items i WHERE i.order_id = o.id) > 3"));
    phpFires("GROUP_BY_NON_AGGREGATED", query("SELECT o.total, COUNT(i.id) FROM {$wpdb->prefix}orders o"
      + " JOIN {$wpdb->prefix}items i ON i.order_id = o.id GROUP BY o.status"));
    phpQuiet("GROUP_BY_NON_AGGREGATED", query("SELECT o.total, COUNT(i.id) FROM {$wpdb->prefix}orders o"
      + " JOIN {$wpdb->prefix}items i ON i.order_id = o.id GROUP BY o.id"));
  });

  test("a table name in one piece, or without an alias", () => {
    phpFires("CORRELATED_SUBQUERY", query("SELECT p.ID FROM {$wpdb->posts} p"
      + " WHERE (SELECT COUNT(*) FROM {$wpdb->postmeta} m WHERE m.post_id = p.ID) > 3"));
    phpFires("CORRELATED_SUBQUERY", query("SELECT id FROM {$wpdb->prefix}orders"
      + " WHERE (SELECT COUNT(*) FROM {$wpdb->prefix}items i WHERE i.order_id = {$wpdb->prefix}orders.id) > 3"));
  });
});
