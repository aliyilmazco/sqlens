# CHANGELOG

All notable changes to the "SQLens" extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - Unreleased

The first version after 0.0.1. Explain no longer executes the statement it explains, and the analysis was rewritten: it
follows PHP values through the code into the SQL text, instead of looking for patterns near a query. It finds many more
injections and reports far fewer queries that are safe.

### Security

- **PostgreSQL Explain no longer executes the query.** 0.0.1 ran `EXPLAIN (ANALYZE)`, which executes the statement: clicking Explain on a `DELETE`/`UPDATE` with database preview enabled modified data. Explain now uses plain `EXPLAIN`, which only plans.
- Explain is limited to `SELECT` by default. `INSERT`/`UPDATE`/`DELETE` can be explained only with `sqlens.preview.allowNonSelect` (still never executed).
- Preview and Explain run in a transaction that is always rolled back (`READ ONLY` for `SELECT`), with a time limit on the server (MySQL `MAX_EXECUTION_TIME`, MariaDB `max_statement_time`, PostgreSQL `statement_timeout`). When it is reached, the query is also ended there. The MySQL timeout setting was previously ignored.
- SQL is validated before it reaches the database: exactly one statement, no MySQL executable comments, and no functions that act outside the transaction (`dblink`, `pg_terminate_backend`, `get_lock`, `sys_exec`, ...), also when their name is quoted or has a schema. Preview also refuses data-modifying CTEs, `SELECT ... INTO` and locking clauses. Comments and string literals are handled correctly, so `SELECT 1; DELETE ...` and trailing `-- comments` no longer slip through. PostgreSQL uses the extended query protocol, which also rejects multiple statements at the server.
- The row limit can no longer be swallowed by a trailing comment. A result over 32 MB is refused with a message.
- SQLens asks once per workspace and connection before it uses a database when the settings of the project turned live access on, allowed `EXPLAIN` for writing statements, or chose the server for your password. It asks again when a stored password would travel over weaker TLS.
- Workspace Trust: static analysis now works in Restricted Mode; live database access is disabled there and database settings from untrusted workspace settings are ignored.
- Hover links can only run SQLens' own Preview/Explain commands, and text taken from the PHP/SQL source is escaped (a crafted query could previously render a working `command:` link).
- mysql2 updated to 3.27.0 (GHSA-3f6p-5ww8-9rcr, GHSA-rgwj-5xj2-c3m3, GHSA-f763-mv98-7rv9), pg to 8.23.1 and php-parser to 3.7.0.

### Fixed

- **Unfinished PHP no longer freezes VS Code.** An attribute without its closing bracket (`#[Route`) or an `enum` without a body at the end of the file sent the PHP parser into an endless loop. Typing one stopped every extension of the window until it was reloaded.
- **The SQL Explain Plan view works.** It was declared as the wrong kind of view and stayed empty, so plans went to an output channel.
- Explain no longer runs a second time from the Explain view after a failure.
- PostgreSQL plans are shown in the Explain table (they rendered as one empty row).
- MySQL 8.3+ servers that default to `explain_format=TREE` now return a tabular plan.
- Preview/Explain/Copy no longer throw when run without a query; they are hidden from the Command Palette.
- The Explain view has a Content Security Policy and no longer leaks output channels or listeners.
- The database port follows the driver when it is not set. `PG*` environment variables are ignored.

### Added

- **Ignore comments**: `sqlens-ignore-next-line`, `sqlens-ignore-line` and `sqlens-ignore-file` silence the named rules, or all of them, with an optional reason after ` -- `. Quick fixes write them. A query with silenced findings shows *Ignored* above it.
- Quick fix *Disable rule ... in this workspace* (or in the user settings) with Undo, and the command **SQLens: Enable All Rules**.
- **SQLens: Set Database Password** and **SQLens: Clear Database Password**: the password is kept in VS Code's secret storage, separately for each server and user, and takes precedence over `sqlens.schema.password`.
- TLS for the database connection: `sqlens.schema.ssl` (`disable`, `require`, `verify`) and `sqlens.schema.sslCaFile`.
- Preview and Explain ask for the values of placeholders and PHP variables and send them as bound parameters. Names of tables and columns that come from PHP are refused.
- More APIs: `mysql_*`, `pg_*`, `sqlsrv_*`, `oci_parse()`, `odbc_*`, `db2_*`, `mysqli::execute_query()`, `DB::connection()->...`, `fromRaw()` and the `or...Raw()` methods, and nullsafe calls. Queries of CodeIgniter, Yii, CakePHP, Joomla, Drupal, Moodle, phpBB, PrestaShop, Magento, Laminas, ADOdb, RedBean, MeekroDB and SQLite3, and functions named like `db_query()` or `run_query()`.
- Functions and methods of a file that run the SQL they are given (`$this->fetchAll("SELECT ...")`, `run($conn, "SELECT ...")`): every call of them is checked as a query.
- `RENAME_TABLE` rule. Renamed tables used to be reported as `ALTER_DROP_COLUMN`.
- Settings `sqlens.codeLens.enabled`, `sqlens.codeLens.actions`, `sqlens.workspaceScan.exclude` and `sqlens.workspaceScan.maxFiles`.
- The README in nine more languages.

### Injection analysis

- Values are followed through variables, `.=`, interpolation, heredoc, `sprintf()`, arrays (also sorted, sliced, shifted and merged ones, and keys that are only known at run time), `foreach` and `list()`, references, globals, `$GLOBALS` and variable variables.
- Functions, methods, closures, callables, properties and objects of the same file are followed, with named arguments, spreads and shared objects. So are properties that a constructor or another method fills, private helper methods, static variables, magic methods, singletons, callbacks, functions that are chosen by name (`$this->$action()`, `call_user_func()`), constants, enums, collections and exceptions.
- Every path counts for itself: a check protects a value where it has passed, also through flags (`$ok = ctype_digit($id)`), lists of errors, early `return`, `exit`, `continue` and `throw`, `finally` and `goto`. A reassignment clears what was known.
- A check counts for what it proves: `ctype_digit()`, `is_numeric()`, `in_array()`, `isset($allowed[$x])`, `switch`, `match`, comparisons, `array_diff()`, anchored `preg_match()`, numeric `filter_var()`, the rules of Laravel's `validate()`, and loops that check every element or `unset()` the bad ones. A pattern that lets quotes or operators through does not count, and a check of `array_shift($parts)` or `fgets($file)` says nothing about what the next call gives.
- Escaping protects a value between quotes only: `"id = " . $db->escape($_GET['id'])` is reported. Functions that undo or break escaping (`stripslashes()`, `substr()`, `urldecode()`, ...) are known, and so is escaping written by hand with `str_replace()`.
- Escaping has to fit the database: `addslashes()` in PostgreSQL or SQLite, doubled quotes in MySQL, and `%1$s` in `$wpdb->prepare()`, which adds no quotes, are reported.
- New sources: request objects of Laravel, Symfony, PSR-7, WordPress, CodeIgniter, CakePHP, Yii, Laminas, Joomla, Drupal, phpBB, Moodle and PrestaShop, route parameters, action parameters of controllers, arguments of console commands, `request()`, public properties and actions of Livewire components, `php://input`, `$_FILES` and the contents of uploaded files, `$argv`, client-controlled keys of `$_SERVER`. Cookies and headers are errors, environment values are warnings, session data is info.
- Interpolated strings and heredoc are read correctly. They used to become `[EXPR]`, which hid even a `DELETE` without `WHERE`.
- Files with syntax errors, as they are while you type, are still analyzed, and so are files that open code with `<?`.
- Long and deeply nested files stay fast: a form handler with 1,000 fields or 1,000 nested loops takes about a second.
- XPath, HTTP, cache and shell calls are no longer mistaken for SQL.
- `sqlens.frameworks` now filters the analyzed APIs. Before, it had no effect.

### Rules

- User input in the SQL text is reported once, as `SQL_INJECTION`, also when it goes through `prepare()`. `SPRINTF_TAINT`, `WPDB_NO_PREPARE`, `LARAVEL_RAW_NO_BINDING` and `EZSQL_NO_ESCAPE` report values of unknown origin. Queries without PHP values are never reported by these rules.
- All rules read the SQL as tokens. Comments and string literals no longer cause findings, and no query makes a rule slow (the `GROUP BY` rule needed 35 seconds for 4 KB).
- `GROUP_BY_NON_AGGREGATED` follows functional dependencies as MySQL does: columns that a grouped key, an equality or a join fixes are fine.
- `UPDATE_NO_WHERE` and `DELETE_NO_WHERE` look at the `WHERE` of the statement itself, not at one in a comment or subquery, know `WITH ... DELETE` and multi-table forms, and warn about conditions that are always true or come from PHP.
- `NULL_COMPARISON` ignores assignments such as `SET x = NULL`. `DESTRUCTIVE_DDL` ignores the `TRUNCATE()` function. `ALTER_DROP_COLUMN` ignores dropped indexes, keys and constraints.
- `LIMIT_NO_ORDER_BY` is silent when the condition finds one row anyway. `N_PLUS_ONE` is silent for the query that a loop reads its rows from, and for writes that a loop splits into batches. `SELECT_FOR_UPDATE_NO_TX` checks the whole function around the query.
- `ORDER_BY_RAND` covers `RANDOM()`, `LARGE_OFFSET` covers `LIMIT offset, n`. `EZSQL_CACHE_BYPASS` says what happens: the ezSQL cache keeps the first result of `NOW()` or `RAND()` and repeats it.
- Fewer false alarms in `HARDCODED_CREDENTIALS`, `ERROR_DISCLOSURE`, `FUNCTION_ON_COLUMN`, `CORRELATED_SUBQUERY`, `HAVING_NO_GROUP_BY`, `MIXED_AND_OR_PRECEDENCE`, `COUNT_FOR_EXISTS`, `COUNT_COLUMN_SEMANTICS`, `NOT_IN_NULLABLE`, `REDUNDANT_DISTINCT`, `SUGGEST_CTE` and `AMBIGUOUS_COLUMN`.
- One finding per problem (`SELECT_STAR` or `SUGGEST_EXPLICIT_COLUMNS`, `LARGE_OFFSET` or `SUGGEST_KEYSET_PAGINATION`, `ORDER_BY_RAND` or `EZSQL_CACHE_BYPASS`).
- `sqlens.disabledRules` ignores case and completes rule names.

### Editor

- Problems, hover and the SQL Queries view mark the SQL itself, and the hover describes the query under the cursor.
- Quick fixes work. They used to replace the text with itself. They never touch string literals or comments of the SQL.
- The hover, the safety report and the static preview show the right type, tables and columns, also for statements over several lines, `WITH`, quoted names and `{$wpdb->prefix}` tables, and say which PHP values reach the SQL. *Preview* appears only for statements that read, *Explain* only for those that have a plan.
- The SQL Queries view reads files in the background, skips `vendor/`, `node_modules/`, `storage/`, `cache/` and `files.exclude`, groups queries by file and includes `.phtml` and `.inc`.
- Problems disappear when a file is closed, deleted or renamed.
- All settings apply at once, without a reload.
- The SQL Explain Plan view keeps its content when it is hidden and stays when another file is opened.
- The safety report, the previews and the Explain view show the SQL without the indentation of the PHP code around it.

### Removed

- The debug commands `sqlens.testExtension` and `sqlens.resetExtension`.
- `sqlens.schema.autoDiscover`, which had no effect.
- The rule names `MISSING_INDEX` and `OLD_JOIN_SYNTAX`, which were never reported. `OLD_STYLE_JOIN` covers the latter.
- The category "Debuggers" on the Marketplace.

### Project

- 2,959 tests run inside VS Code. The data-flow analysis was checked against PHP itself: hundreds of thousands of generated programs were run with PHP, and the values they put into the SQL were compared with what SQLens said about them.
- CI runs on VS Code 1.103 and stable. Releases are built from a tag and published with trusted publishing, without stored access tokens. CodeQL and Dependabot are set up.

## [0.0.1] - 2025-09-03

Published on the VS Code Marketplace as 0.0.1. The GitHub release of the same code is tagged v1.0.0, so later versions continue from 1.0.0.

### Added

- Initial release of SQLens
- PHP AST parsing for SQL query detection
- Support for multiple PHP frameworks:
  - WordPress ($wpdb methods)
  - Laravel (DB facade)
  - PDO (query, prepare, exec)
  - MySQLi (query, prepare)
  - ezSQL (get_results, query)
- Security analysis features:
  - SQL injection vulnerability detection
  - Taint analysis for unsafe user input
  - Parameter binding validation
- Performance analysis:
  - SELECT \* usage warnings
  - NULL comparison anti-patterns
  - OR explosion detection
  - Index usage recommendations
- VS Code integration:
  - Hover provider with query analysis
  - CodeLens with Preview/Explain/Copy actions
  - Diagnostics with severity levels
  - Tree view for workspace queries
  - Webview for EXPLAIN plan visualization
- Database connectivity (optional):
  - MySQL support with mysql2
  - PostgreSQL support with pg
  - Safe query preview (SELECT only, limited rows)
  - EXPLAIN plan execution
  - Schema discovery and caching
- Comprehensive configuration options
- Security-first approach with read-only defaults

### Security

- All database operations are opt-in and read-only by default
- Query preview limited to SELECT statements only
- Row limits and timeouts for safety
- No external data transmission
- Local-only analysis and storage
