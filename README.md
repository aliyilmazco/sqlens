<p align="center">
  <img src="images/icon.png" alt="SQLens logo" width="96" height="96">
</p>

<h1 align="center">SQLens</h1>

<p align="center">
  <b>Find SQL injection, data loss and performance problems in the SQL inside your PHP code, while you type.</b>
</p>

<p align="center">
  <a href="https://github.com/aliyilmazco/sqlens/blob/main/LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="VS Code 1.103+" src="https://img.shields.io/badge/VS%20Code-1.103%2B-007ACC.svg">
  <img alt="PHP" src="https://img.shields.io/badge/PHP-PDO%20%7C%20MySQLi%20%7C%20WordPress%20%7C%20Laravel%20%7C%20Doctrine%20%7C%20ezSQL-777BB4.svg">
  <img alt="Analysis runs locally" src="https://img.shields.io/badge/analysis-100%25%20local-2ea44f.svg">
</p>

<p align="center">
  <b>English</b> ·
  <a href="https://github.com/aliyilmazco/sqlens/blob/main/docs/i18n/README.tr.md">Türkçe</a> ·
  <a href="https://github.com/aliyilmazco/sqlens/blob/main/docs/i18n/README.es.md">Español</a> ·
  <a href="https://github.com/aliyilmazco/sqlens/blob/main/docs/i18n/README.de.md">Deutsch</a> ·
  <a href="https://github.com/aliyilmazco/sqlens/blob/main/docs/i18n/README.fr.md">Français</a> ·
  <a href="https://github.com/aliyilmazco/sqlens/blob/main/docs/i18n/README.pt-BR.md">Português (Brasil)</a> ·
  <a href="https://github.com/aliyilmazco/sqlens/blob/main/docs/i18n/README.ru.md">Русский</a> ·
  <a href="https://github.com/aliyilmazco/sqlens/blob/main/docs/i18n/README.zh-CN.md">简体中文</a> ·
  <a href="https://github.com/aliyilmazco/sqlens/blob/main/docs/i18n/README.ja.md">日本語</a> ·
  <a href="https://github.com/aliyilmazco/sqlens/blob/main/docs/i18n/README.ko.md">한국어</a>
</p>

<p align="center">
  <img src="docs/images/editor-overview.png" alt="SQLens in the editor: CodeLens actions above each query and squiggles under risky ones" width="900">
</p>

SQLens parses your PHP files, finds the SQL that is passed to a database API and checks it with 52 rules, from SQL
injection to `UPDATE` without `WHERE`. Everything runs locally inside VS Code. A database connection is optional and
only used when you ask for a live preview or `EXPLAIN`.

## Contents

- [Highlights](#highlights)
- [Quick start](#quick-start)
- [Supported PHP database APIs](#supported-php-database-apis)
- [Features](#features)
- [How SQLens decides whether a query is safe](#how-sqlens-decides-whether-a-query-is-safe)
- [Silencing findings](#silencing-findings)
- [Rule reference](#rule-reference)
- [Settings](#settings)
- [Live database (optional)](#live-database-optional)
- [Commands](#commands)
- [Examples by framework](#examples-by-framework)
- [FAQ and troubleshooting](#faq-and-troubleshooting)
- [Known limitations](#known-limitations)
- [Development](#development)
- [Contributing](#contributing)
- [License](#license)

## Highlights

- **Reads PHP, not just strings.** SQL that is put together from pieces is followed through variables, `.=`,
  interpolation, heredoc, `sprintf()`, arrays, loops and branches, and through the functions, methods and objects of
  the same file.
- **SQL injection with few false alarms.** Input is traced from the request into the SQL text. A cast, an escape
  function or an `in_array()` check counts only for the value it protects, and only where it protects it.
- **52 rules** in five categories: security, data safety, correctness, performance and best practice.
- **Findings you can act on.** Quick fixes rewrite the SQL, a comment silences one query, a setting turns a rule off.
- **Optional live database.** Preview the first rows of a `SELECT`, or see its `EXPLAIN` plan from MySQL, MariaDB or
  PostgreSQL, always in a transaction that is rolled back.

## Quick start

1. Install **SQLens** and open a folder with PHP files.
2. Open a `.php` file. Queries get CodeLens actions, and findings appear in the **Problems** panel.
3. Hover a query to see its analysis. Press <kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+<kbd>.</kbd> on a finding for quick fixes.
4. Optional: connect a [database](#live-database-optional) for live results.

## Supported PHP database APIs

| API | Id | Detected calls |
| --- | --- | --- |
| PDO | `pdo` | `->query()`, `->prepare()`, `->exec()` |
| MySQLi | `mysqli` | `->query()`, `->prepare()`, `->real_query()`, `->multi_query()`, `->execute_query()` and the `mysqli_*` functions |
| WordPress | `wordpress` | `$wpdb->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()`, `->prepare()` |
| Laravel | `laravel-db` | `DB::select()`, `insert()`, `update()`, `delete()`, `statement()`, `unprepared()`, also after `DB::connection()`; `DB::raw()`, `whereRaw()`, `selectRaw()`, `orderByRaw()`, `groupByRaw()`, `havingRaw()`, `fromRaw()` |
| Doctrine | `doctrine` | `executeQuery()`, `executeStatement()`, `fetchAllAssociative()`, `fetchAssociative()`, `fetchOne()`, ..., `createQuery()`, `createNativeQuery()` |
| ezSQL | `ezsql` | `$db->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()` |
| PostgreSQL | `pgsql` | `pg_query()`, `pg_query_params()`, `pg_prepare()` and their `pg_send_*` forms |
| SQL Server | `sqlsrv` | `sqlsrv_query()`, `sqlsrv_prepare()`, `mssql_query()` |
| Oracle | `oci8` | `oci_parse()` |
| ODBC | `odbc` | `odbc_exec()`, `odbc_prepare()` |
| IBM Db2 | `db2` | `db2_exec()`, `db2_prepare()` |
| Old `mysql` extension | `mysql` | `mysql_query()`, `mysql_unbuffered_query()`, `mysql_db_query()` (removed in PHP 7) |

The `sqlens.frameworks` setting takes these ids and turns off the APIs you do not use.

Queries of CodeIgniter, Yii, CakePHP, Joomla, Drupal, Moodle, phpBB, PrestaShop, Magento, Laminas, ADOdb, RedBean,
MeekroDB and SQLite3 are found too, and so are calls of functions named like `db_query()` or `run_query()`. They have
no id and are always analyzed.

A function or method of the same file that runs the SQL it is given counts too: SQLens checks every call of it, such as
`$this->fetchAll("SELECT ...")` or `run($conn, "SELECT ...")`.

## Features

### Problems

Every finding is a normal VS Code problem with the rule as its code, so you can filter, sort and navigate them like
compiler errors.

<p align="center"><img src="docs/images/problems-panel.png" alt="SQLens findings in the Problems panel" width="900"></p>

### Hover

Hover a query to see its type, tables and columns, what is known about the PHP values in it, and every finding with its
rule name and a suggestion.

<p align="center"><img src="docs/images/hover.png" alt="Hover with the analysis of a query and its findings" width="640"></p>

### CodeLens

Above every query: **Preview** (for `SELECT`), **Explain**, **Copy** and its status: **Safe**, **Warning**, **Error** or
**Ignored**. The status opens the full safety report. `sqlens.codeLens.actions` chooses which of them are shown.

### Quick fixes

<p align="center"><img src="docs/images/quick-fix.png" alt="Quick fix menu with a rewrite, two ignore actions and an action that turns the rule off" width="760"></p>

- **Rewrites**: `= NULL` to `IS NULL`, a redundant `DISTINCT` removed, `UNION` to `UNION ALL`, `COUNT(*)` to `EXISTS`.
  They are offered when the SQL is one plain string, so the edit is exact.
- **Ignore the rule for this query** or **in this file**: writes the [comment](#silencing-findings) for you.
- **Disable the rule in this workspace**: adds it to `sqlens.disabledRules`. The message that follows can undo it.

### Safety report

Click the status above a query for a report of everything SQLens knows about it.

<p align="center"><img src="docs/images/safety-report.png" alt="Safety report in the output panel" width="820"></p>

### SQL Queries and SQL Explain Plan

Two views in the Explorer. **SQL Queries** lists the queries of the workspace by file, without `vendor/`,
`node_modules/`, caches and what `files.exclude` hides. **SQL Explain Plan** shows the result of *Explain*: the plan from your
database, or what can be read from the SQL when no database is connected.

<p align="center"><img src="docs/images/sidebar-views.png" alt="The SQL Queries and SQL Explain Plan views in the Explorer" width="560"></p>

## How SQLens decides whether a query is safe

A query without PHP values is never an injection. For every PHP value in the SQL text, SQLens looks at where it comes
from and what happened to it on the way:

| PHP value | Treated as |
| --- | --- |
| Literals, constants, enum cases, `$wpdb->prefix`, `$wpdb->posts`, names of tables in properties such as `$this->table` | Part of the code |
| `(int)` and `(float)`, `intval()`, `absint()`, `count()`, arithmetic, `sprintf()` with `%d`, parameters typed `int`, `float` or `bool` | A number: safe |
| Checked with `ctype_digit()`, `is_numeric()`, `in_array()` or `isset()` against a fixed list, `match`, `switch`, an anchored `preg_match()`, `filter_var()` with `FILTER_VALIDATE_INT` | Safe where the check has passed, for example after `if (!ctype_digit($id)) { exit; }` |
| `implode(',', array_map('intval', $ids))`, or a list of `?` for `IN (...)` | Safe |
| `md5()`, `hash()`, `uniqid()`, `date()` | Letters and digits: safe |
| `PDO::quote()`, `pg_escape_literal()` | Safe: they add the quotes themselves |
| `real_escape_string()`, `esc_sql()`, `$db->escape()`, `addslashes()` | Safe only between SQL quotes, and only in the databases they are made for: in PostgreSQL and SQLite a backslash does not escape a quote |
| `$_GET`, `$_POST`, `$_REQUEST`, `$_COOKIE`, `$_FILES` and the contents of uploaded files, `php://input`, `$argv`, URL and headers in `$_SERVER`; request objects of Laravel, Symfony, PSR-7, WordPress, CodeIgniter, CakePHP, Yii, Joomla, Drupal and phpBB; route parameters; action parameters in Yii, Zend, CakePHP and CodeIgniter 3 controllers; public properties of Livewire components | User input: **error** |
| The rest of `$_SERVER`, `$_ENV`, `getenv()`; arguments of console commands; text parameters of methods in other controllers | Environment, or possibly input: **warning** |
| `$_SESSION` | Session: **info** |
| Anything else, such as a value from another file | Unknown: no injection is reported, but `WPDB_NO_PREPARE`, `LARAVEL_RAW_NO_BINDING` and similar rules ask for a binding |

```php
// ✅ no PHP values
$pdo->query("SELECT id, name FROM settings WHERE active = 1");

// ✅ a number
$pdo->query("SELECT name FROM users WHERE id = " . (int) $_GET['id']);

// ✅ one of two known values
$order = $_GET['order'] === 'name' ? 'name' : 'id';
$pdo->query("SELECT id, name FROM users ORDER BY $order");

// ✅ escaped, between quotes
$name = $mysqli->real_escape_string($_POST['name']);
$mysqli->query("SELECT id FROM users WHERE name = '$name'");

// ❌ SQL_INJECTION: escaping does not help without quotes (1 OR 1=1)
$id = $mysqli->real_escape_string($_GET['id']);
$mysqli->query("SELECT name FROM users WHERE id = $id");

// ❌ SQL_INJECTION: prepare() does not help when the value is already in the text
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = " . $_GET['id']);

// ❌ SQL_INJECTION: the input arrives through a function
function searchTerm(): string {
    return trim($_GET['q']);
}
$pdo->query("SELECT id FROM products WHERE name LIKE '%" . searchTerm() . "%'");
```

The marks are about injection only. Other rules may still have something to say about the same line.

## Silencing findings

Every finding shows its rule name: in the hover, in the Problems panel and in the safety report. The quick fixes write
these comments for you.

```php
// sqlens-ignore-next-line SELECT_STAR
$rows = $pdo->query("SELECT * FROM settings");

// sqlens-ignore-next-line SELECT_STAR, LIMIT_NO_ORDER_BY -- any ten rows will do
$sample = $pdo->query("SELECT * FROM logs LIMIT 10");

$pdo->query("SELECT * FROM cache"); // sqlens-ignore-line SELECT_STAR

/* sqlens-ignore-file N_PLUS_ONE */
```

- `sqlens-ignore-next-line` is for the query that starts on the next line of code, `sqlens-ignore-line` for the query on
  its own line, `sqlens-ignore-file` for the whole file.
- They work in `//`, `#` and `/* */` comments, at the start of the comment.
- Rule names are separated by commas or spaces. Without a name, every rule is silenced.
- A reason goes after ` -- `. Other text is read as a rule name, so a typing mistake silences nothing.
- A query with silenced errors or warnings shows **Ignored** above it, not **Safe**.

To turn a rule off everywhere, add it to `sqlens.disabledRules`. **SQLens: Enable All Rules** empties that list.

```jsonc
{
  "sqlens.disabledRules": ["SELECT_STAR", "SUGGEST_PREPARED_STMT"],
  "sqlens.frameworks": ["pdo", "mysqli"]
}
```

Settings apply at once, without a reload.

## Rule reference

The severity is the highest one a rule reports.

### Security

| Rule | Severity | What it finds |
| --- | --- | --- |
| `SQL_INJECTION` | error | User input in the SQL text: error for request data, warning for environment values, info for session data |
| `SPRINTF_TAINT` | warning | `sprintf()` puts a value of unknown origin into the SQL with `%s` |
| `WPDB_NO_PREPARE` | warning | A `$wpdb` query with values of unknown origin, without `$wpdb->prepare()` |
| `LARAVEL_RAW_NO_BINDING` | warning | A raw expression with values of unknown origin, without bindings |
| `EZSQL_NO_ESCAPE` | warning | An ezSQL query with values of unknown origin, without `$db->escape()` |
| `DEPRECATED_MYSQL` | error | `mysql_*` functions, removed in PHP 7 |
| `STACKED_QUERIES` | error | Several statements in one string |
| `FILE_OPERATION` | error | `LOAD_FILE()`, `INTO OUTFILE`, `INTO DUMPFILE` |
| `DDL_IN_APP` | error | `GRANT` or `REVOKE` in application code |
| `TIMING_ATTACK` | error | `SLEEP()` or `BENCHMARK()` |
| `HARDCODED_CREDENTIALS` | error | A password, token or API key written into the SQL |
| `PLAINTEXT_PASSWORD` | warning | A password compared in SQL instead of with `password_verify()` |
| `INFO_SCHEMA_ACCESS` | warning | Queries on `information_schema` |

### Data safety

| Rule | Severity | What it finds |
| --- | --- | --- |
| `UPDATE_NO_WHERE` | error | `UPDATE` without `WHERE`; warning when the condition is always true or comes from PHP |
| `DELETE_NO_WHERE` | error | `DELETE` without `WHERE`, with the same exceptions |
| `DESTRUCTIVE_DDL` | error | `DROP TABLE`, `DROP DATABASE`, `TRUNCATE` |
| `ALTER_DROP_COLUMN` | error | `ALTER TABLE ... DROP COLUMN` |
| `RENAME_TABLE` | warning | `RENAME TABLE`, `ALTER TABLE ... RENAME TO` |
| `INSERT_NO_COLUMNS` | warning | `INSERT INTO t VALUES (...)` without a column list |
| `REPLACE_STATEMENT` | warning | `REPLACE INTO`, which deletes rows before it inserts |
| `ERROR_DISCLOSURE` | warning | A database error that is shown to the visitor, as in `die(mysqli_error($db))` |

### Correctness

| Rule | Severity | What it finds |
| --- | --- | --- |
| `NULL_COMPARISON` | error | `= NULL`, `!= NULL`, `<> NULL`, which are never true |
| `GROUP_BY_NON_AGGREGATED` | warning | Selected columns that are neither grouped nor aggregated, nor fixed by a grouped key |
| `HAVING_NO_GROUP_BY` | warning | `HAVING` without `GROUP BY` or an aggregate |
| `MIXED_AND_OR_PRECEDENCE` | warning | `AND` and `OR` mixed without parentheses |
| `AMBIGUOUS_COLUMN` | info | `id`, `name`, `status`, ... without a table name in a join |
| `BETWEEN_DATETIME` | info | `BETWEEN '2026-01-01' AND '2026-01-31'`, which misses most of the last day |
| `CASE_NO_ELSE` | info | `CASE` without `ELSE`, which gives `NULL` |
| `COUNT_COLUMN_SEMANTICS` | info | `COUNT(column)`, which skips `NULL` |
| `LIMIT_NO_ORDER_BY` | info | `LIMIT` without `ORDER BY`, unless the condition finds one row anyway |
| `NOT_IN_NULLABLE` | info | `NOT IN (SELECT ...)`, which finds nothing once the list has a `NULL` |
| `REDUNDANT_DISTINCT` | info | `DISTINCT` on rows that `GROUP BY` already makes unique |

### Performance

| Rule | Severity | What it finds |
| --- | --- | --- |
| `SELECT_STAR` | warning | `SELECT *` |
| `N_PLUS_ONE` | warning | A query in a loop |
| `ORDER_BY_RAND` | warning | `ORDER BY RAND()` |
| `LEADING_WILDCARD` | warning | `LIKE '%...'`, which cannot use an index |
| `FUNCTION_ON_COLUMN` | warning | `WHERE DATE(col) = ...`, which cannot use an index |
| `LARGE_OFFSET` | warning | `OFFSET` of 1000 or more |
| `CARTESIAN_JOIN` | warning | `FROM a, b` without `WHERE` |
| `CORRELATED_SUBQUERY` | warning | A subquery that runs again for every row of the outer query |
| `OR_EXPLOSION` | warning | Three or more `OR` |
| `EZSQL_CACHE_BYPASS` | warning | `RAND()` or `NOW()` with ezSQL, whose cache keeps repeating the first result |
| `COUNT_FOR_EXISTS` | info | `COUNT(*)` that is only compared with 0 |
| `OLD_STYLE_JOIN` | info | `FROM a, b` with the join condition in `WHERE` |
| `UNION_VS_UNION_ALL` | info | `UNION` where `UNION ALL` may be enough |

### Best practice

| Rule | Severity | What it finds |
| --- | --- | --- |
| `SELECT_FOR_UPDATE_NO_TX` | warning | `FOR UPDATE` or `LOCK IN SHARE MODE` without a transaction around it |
| `EZSQL_ERROR_SUPPRESSION` | warning | `$db->hide_errors()` |
| `EZSQL_DEPRECATED_METHOD` | warning | `$db->debug()` or `$db->vardump()` left in the code |
| `SUGGEST_PREPARED_STMT` | info | PHP values in the SQL text without a binding, when no security rule reports them |
| `SUGGEST_EXPLICIT_COLUMNS` | info | `SELECT *` in a subquery |
| `SUGGEST_KEYSET_PAGINATION` | info | `OFFSET` between 100 and 999 |
| `SUGGEST_CTE` | info | Subqueries nested two or more levels deep |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `sqlens.enable` | `true` | Turns SQLens on or off |
| `sqlens.disabledRules` | `[]` | Rules that are never reported |
| `sqlens.frameworks` | all | [APIs](#supported-php-database-apis) to analyze |
| `sqlens.codeLens.enabled` | `true` | Shows the actions above queries |
| `sqlens.codeLens.actions` | all four | Which ones: `preview`, `explain`, `copy`, `safety` |
| `sqlens.workspaceScan.exclude` | `vendor`, `node_modules`, `storage`, `cache` | Folders that *SQL Queries* skips (glob patterns) |
| `sqlens.workspaceScan.maxFiles` | `2000` | Most PHP files that *SQL Queries* reads |
| `sqlens.preview.enabled` | `false` | Allows *Preview* and *Explain* to use the database |
| `sqlens.preview.rowLimit` | `5` | Rows of a preview (1 to 100) |
| `sqlens.preview.timeoutMs` | `2000` | Time limit for a query in milliseconds (500 to 10000) |
| `sqlens.preview.allowNonSelect` | `false` | Allows `EXPLAIN` for `INSERT`, `UPDATE` and `DELETE`; they are not executed |
| `sqlens.schema.driver` | `mysql` | `mysql` (also for MariaDB) or `postgresql` |
| `sqlens.schema.host` | `127.0.0.1` | Server |
| `sqlens.schema.port` | 3306 or 5432 | Port; the default follows the driver |
| `sqlens.schema.database` | `app_db` | Database |
| `sqlens.schema.user` | `readonly` | User; should only have the right to read |
| `sqlens.schema.password` | `""` | Password in plain text. Better: **SQLens: Set Database Password** |
| `sqlens.schema.ssl` | `disable` | `disable`, `require` (encrypted) or `verify` (encrypted, and the certificate must be valid for the server) |
| `sqlens.schema.sslCaFile` | `""` | PEM file with the CA certificate for `verify` |

## Live database (optional)

SQLens connects to nothing until you ask it to:

1. Fill in `sqlens.schema.*` and set `sqlens.preview.enabled` to `true`.
2. Run **SQLens: Set Database Password**. The password is kept in the secret storage of VS Code (the keychain of your
   system), separately for each server and user, not in `settings.json`.
3. Click **Preview** or **Explain** above a query. For placeholders and PHP variables SQLens asks for a value.

What protects your data:

- **Only reading.** Preview runs a single `SELECT`. Statements that write, lock rows, write files or call functions with
  side effects are refused, and so are several statements in one string.
- **`EXPLAIN` without `ANALYZE`**, which plans a statement but never runs it.
- **Always rolled back.** Both run in a transaction that is rolled back; for `SELECT` it is also read-only.
- **Values are bound**, never written into the SQL text. Names of tables or columns that come from PHP cannot be bound,
  so such queries are refused.
- **Limits.** At most `rowLimit` rows, a time limit that also ends the query on the server, and no more than 32 MB of
  results.
- **Projects cannot connect on their own.** In Restricted Mode there is no live access. In a trusted workspace, SQLens
  asks before it connects when the settings of the project turned live access on or chose the server for your password.

Use a database user with read-only rights all the same. The checks come on top of the permissions of your database,
they do not replace them: a function that somebody defined in your database can do anything its owner may do.

## Commands

| Command | What it does |
| --- | --- |
| `SQLens: Refresh Queries` | Analyzes the open files again and reads the workspace again |
| `SQLens: Enable All Rules` | Empties `sqlens.disabledRules` |
| `SQLens: Set Database Password` | Stores the password for the current server and user |
| `SQLens: Clear Database Password` | Removes it, and offers to remove those of other servers |

*Preview*, *Explain*, *Copy* and the safety report start from the CodeLens or the hover of a query.

## Examples by framework

<details>
<summary><b>PDO</b></summary>

```php
// ✅ prepared
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = ?");
$stmt->execute([$_GET['id']]);

// ✅ quoted
$pdo->query("SELECT id FROM users WHERE email = " . $pdo->quote($_POST['email']));

// ❌ SQL_INJECTION
$pdo->query("SELECT id FROM users WHERE name = '" . $_POST['name'] . "'");
```
</details>

<details>
<summary><b>MySQLi</b></summary>

```php
// ✅ prepared
$stmt = $mysqli->prepare("SELECT name FROM users WHERE id = ?");
$stmt->bind_param("i", $_GET['id']);

// ✅ a list of numbers
$ids = implode(',', array_map('intval', $_POST['ids']));
$mysqli->query("SELECT name FROM users WHERE id IN ($ids)");

// ❌ SQL_INJECTION
$sql = "DELETE FROM users WHERE name = '" . $_REQUEST['name'] . "'";
mysqli_query($conn, $sql);
```
</details>

<details>
<summary><b>WordPress</b></summary>

```php
// ✅ prepared
$wpdb->get_results($wpdb->prepare(
    "SELECT ID FROM {$wpdb->posts} WHERE post_status = %s AND post_author = %d",
    $_GET['status'],
    $_GET['author']
));

// ✅ no PHP values but the table name: prepare() is not needed
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = 'publish'");

// ❌ SQL_INJECTION
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '" . $_GET['status'] . "'");

// ❌ WPDB_NO_PREPARE: nobody knows where $status comes from
function by_status($wpdb, $status) {
    return $wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '$status'");
}
```
</details>

<details>
<summary><b>Laravel</b></summary>

```php
// ✅ bindings
DB::select('SELECT id, name FROM users WHERE email = ?', [$request->input('email')]);
Product::whereRaw('price > ?', [$request->input('price')])->get();

// ✅ a raw expression without PHP values
DB::table('orders')->select(DB::raw('COUNT(*) AS total'));

// ❌ SQL_INJECTION
Product::orderByRaw($request->input('sort'))->get();
```
</details>

<details>
<summary><b>Doctrine</b></summary>

```php
// ✅ parameters
$conn->executeQuery('SELECT id, email FROM users WHERE id = ?', [$_GET['id']]);
$em->createQuery('SELECT u FROM App\Entity\User u WHERE u.id = :id')->setParameter('id', $_GET['id']);

// ❌ SQL_INJECTION
$conn->fetchAllAssociative("SELECT id FROM users WHERE email = '" . $_GET['email'] . "'");
```
</details>

<details>
<summary><b>ezSQL</b></summary>

```php
// ✅ escaped, between quotes
$search = $db->escape($_GET['search']);
$db->get_results("SELECT id, name FROM users WHERE name = '$search'");

// ❌ SQL_INJECTION
$db->get_results("SELECT id, name FROM users WHERE email = '" . $_POST['email'] . "'");

// ❌ EZSQL_ERROR_SUPPRESSION
$db->hide_errors();
```
</details>

## FAQ and troubleshooting

**A query is reported, but I know that it is safe.**
The hover shows the rule and the value. When the check is in another file, SQLens cannot see it: put
`// sqlens-ignore-next-line RULE_NAME -- the reason` above the query, or use the quick fix. When the check is in the same
file, please open an issue with a short example.

**There are too many findings in an old project.**
Start with the errors. Put the rules you do not care about into `sqlens.disabledRules`, and
`/* sqlens-ignore-file RULE_NAME */` at the top of generated files.

**Preview refuses my query.**
The message says why. The usual reasons are a table or column name that comes from PHP (`ORDER BY $column`) and a PHP
value inside a longer text (`'%$term%'`): neither can be sent as a parameter. Copy the query, fill in the value and run it
in your database client.

**The SQL Queries view does not show a file.**
It reads `.php`, `.phtml` and `.inc` files, up to `sqlens.workspaceScan.maxFiles`, without the folders in
`sqlens.workspaceScan.exclude` and what `files.exclude` hides. The other features work in every PHP file you open.

**Does SQLens send my code anywhere?**
No. There is no telemetry, and the analysis runs on your computer. The only connection is the one to the database that you
configure.

## Known limitations

- SQLens looks at one file at a time. What a function, a class or an included file returns is unknown when it is defined
  somewhere else.
- Query builders (`where()` in Eloquent, the QueryBuilder of Doctrine) are not analyzed, except for their raw expressions.
- The rules read the SQL text. They know nothing about your tables, so advice about indexes is a guess that `EXPLAIN` can
  confirm.
- The rules know the syntax of MySQL best, then that of PostgreSQL. Special syntax of other databases may be missed.

## Development

You need Node.js 24 (22.22 or later also works) and VS Code 1.103 or later.

```bash
git clone https://github.com/aliyilmazco/sqlens.git
cd sqlens
npm install
npm run compile      # types, lint, bundle
npm run watch        # build again after every change
npm test             # all tests, inside VS Code
```

Press <kbd>F5</kbd> in VS Code to try your changes in a second window. `test-project/` has PHP files with safe and unsafe
queries.

```text
src/
├── extension.ts           activation, commands, settings, events
├── analysis/
│   ├── phpParse.ts        parses PHP that is being edited
│   ├── phpAst.ts          finds the calls that run SQL
│   ├── core*.ts           data flow: which values reach the SQL text
│   ├── suppression.ts     sqlens-ignore comments
│   └── rules/             the rules, by category
├── providers/             problems, hover, CodeLens, quick fixes, SQL Queries
├── ui/                    SQL Explain Plan
└── db/                    live database: checks, parameters, TLS, drivers
```

## Contributing

Contributions are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md). Reports of false alarms and missed injections help the
most: a few lines of PHP are enough.

## License

[MIT](LICENSE)

SQLens uses [php-parser](https://github.com/glayzzle/php-parser) to read PHP, and
[mysql2](https://github.com/sidorares/node-mysql2) and [node-postgres](https://github.com/brianc/node-postgres) to talk to
databases.
