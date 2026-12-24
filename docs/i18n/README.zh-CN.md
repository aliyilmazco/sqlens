<p align="center">
  <img src="../../images/icon.png" alt="SQLens 标志" width="96" height="96">
</p>

<h1 align="center">SQLens</h1>

<p align="center">
  <b>在你输入代码的同时，找出 PHP 代码里 SQL 语句中的 SQL 注入、数据丢失和性能问题。</b>
</p>

<p align="center">
  <a href="../../LICENSE"><img alt="许可证：MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="VS Code 1.103+" src="https://img.shields.io/badge/VS%20Code-1.103%2B-007ACC.svg">
  <img alt="PHP" src="https://img.shields.io/badge/PHP-PDO%20%7C%20MySQLi%20%7C%20WordPress%20%7C%20Laravel%20%7C%20Doctrine%20%7C%20ezSQL-777BB4.svg">
  <img alt="分析在本地运行" src="https://img.shields.io/badge/analysis-100%25%20local-2ea44f.svg">
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <a href="README.tr.md">Türkçe</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <a href="README.ru.md">Русский</a> ·
  <b>简体中文</b> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center"><i>本文为译文。如与<a href="../../README.md">英文 README</a>内容不一致，以英文版为准。</i></p>

<p align="center">
  <img src="../images/editor-overview.png" alt="编辑器中的 SQLens：每条查询上方有 CodeLens 操作，有风险的查询下方有波浪线" width="900">
</p>

SQLens 会解析你的 PHP 文件，找出传给数据库 API 的 SQL，并用 52 条规则进行检查，从 SQL 注入到不带 `WHERE` 的 `UPDATE`。所有分析都在 VS Code 内本地运行。数据库连接是可选的，只有在你请求实时预览或 `EXPLAIN` 时才会使用。

<a id="contents"></a>
## 目录

- [亮点](#highlights)
- [快速开始](#quick-start)
- [支持的 PHP 数据库 API](#supported-php-database-apis)
- [功能](#features)
- [SQLens 如何判断查询是否安全](#how-sqlens-decides-whether-a-query-is-safe)
- [屏蔽检查结果](#silencing-findings)
- [规则参考](#rule-reference)
- [设置](#settings)
- [实时数据库（可选）](#live-database-optional)
- [命令](#commands)
- [各框架示例](#examples-by-framework)
- [常见问题与故障排除](#faq-and-troubleshooting)
- [已知限制](#known-limitations)
- [开发](#development)
- [贡献](#contributing)
- [许可证](#license)

<a id="highlights"></a>
## 亮点

- **读懂 PHP，而不只是字符串**。由多个片段拼成的 SQL，会沿着变量、`.=`、字符串插值、heredoc、`sprintf()`、数组、循环和分支进行跟踪，也会穿过同一文件中的函数、方法和对象。
- **SQL 注入检测，误报少**。输入会从请求一直跟踪到 SQL 文本中。类型转换、转义函数或 `in_array()` 检查只对它所保护的值有效，并且只在它起保护作用的位置有效。
- **52 条规则**，分为五类：安全、数据安全、正确性、性能和最佳实践。
- **检查结果可以直接处理**。快速修复改写 SQL，注释屏蔽某一条查询，设置关闭某条规则。
- **可选的实时数据库**。预览 `SELECT` 的前几行，或查看 MySQL、MariaDB、PostgreSQL 给出的 `EXPLAIN` 执行计划，始终在一个会被回滚的事务中执行。

<a id="quick-start"></a>
## 快速开始

1. 安装 **SQLens**，并打开一个包含 PHP 文件的文件夹。
2. 打开一个 `.php` 文件。查询上方会出现 CodeLens 操作，检查结果显示在**问题**面板中。
3. 将鼠标悬停在查询上可查看分析结果。在检查结果上按 <kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+<kbd>.</kbd> 可使用快速修复。
4. 可选：连接[数据库](#live-database-optional)以获得实时结果。

<a id="supported-php-database-apis"></a>
## 支持的 PHP 数据库 API

| API | Id | 检测的调用 |
| --- | --- | --- |
| PDO | `pdo` | `->query()`、`->prepare()`、`->exec()` |
| MySQLi | `mysqli` | `->query()`、`->prepare()`、`->real_query()`、`->multi_query()`、`->execute_query()` 以及 `mysqli_*` 函数 |
| WordPress | `wordpress` | `$wpdb->get_results()`、`->get_row()`、`->get_var()`、`->get_col()`、`->query()`、`->prepare()` |
| Laravel | `laravel-db` | `DB::select()`、`insert()`、`update()`、`delete()`、`statement()`、`unprepared()`（在 `DB::connection()` 之后调用也能检测到）；`DB::raw()`、`whereRaw()`、`selectRaw()`、`orderByRaw()`、`groupByRaw()`、`havingRaw()`、`fromRaw()` |
| Doctrine | `doctrine` | `executeQuery()`、`executeStatement()`、`fetchAllAssociative()`、`fetchAssociative()`、`fetchOne()`、...、`createQuery()`、`createNativeQuery()` |
| ezSQL | `ezsql` | `$db->get_results()`、`->get_row()`、`->get_var()`、`->get_col()`、`->query()` |
| PostgreSQL | `pgsql` | `pg_query()`、`pg_query_params()`、`pg_prepare()` 以及它们的 `pg_send_*` 形式 |
| SQL Server | `sqlsrv` | `sqlsrv_query()`、`sqlsrv_prepare()`、`mssql_query()` |
| Oracle | `oci8` | `oci_parse()` |
| ODBC | `odbc` | `odbc_exec()`、`odbc_prepare()` |
| IBM Db2 | `db2` | `db2_exec()`、`db2_prepare()` |
| 旧的 `mysql` 扩展 | `mysql` | `mysql_query()`、`mysql_unbuffered_query()`、`mysql_db_query()`（已在 PHP 7 中移除） |

`sqlens.frameworks` 设置使用这些 id，可以关闭你不使用的 API。

CodeIgniter、Yii、CakePHP、Joomla、Drupal、Moodle、phpBB、PrestaShop、Magento、Laminas、ADOdb、RedBean、MeekroDB 和 SQLite3 的查询也能找到，名称类似 `db_query()` 或 `run_query()` 的函数调用同样能找到。它们没有 id，始终会被分析。

同一文件中执行传入 SQL 的函数或方法也会被识别：SQLens 会检查它的每一次调用，例如 `$this->fetchAll("SELECT ...")` 或 `run($conn, "SELECT ...")`。

<a id="features"></a>
## 功能

<a id="problems"></a>
### 问题

每个检查结果都是一个普通的 VS Code 问题，以规则名作为代码，因此你可以像处理编译器错误一样对它们进行筛选、排序和跳转。

<p align="center"><img src="../images/problems-panel.png" alt="问题面板中的 SQLens 检查结果" width="900"></p>

<a id="hover"></a>
### 悬停

将鼠标悬停在查询上，可以看到它的类型、表和列、已知的关于其中 PHP 值的信息，以及每个检查结果及其规则名和建议。

<p align="center"><img src="../images/hover.png" alt="显示查询分析及其检查结果的悬停提示" width="640"></p>

<a id="codelens"></a>
### CodeLens

每条查询上方都有：**Preview**（用于 `SELECT`）、**Explain**、**Copy** 以及它的状态：**Safe**、**Warning**、**Error** 或 **Ignored**。点击状态可打开完整的安全报告。`sqlens.codeLens.actions` 用于选择显示哪些项。

<a id="quick-fixes"></a>
### 快速修复

<p align="center"><img src="../images/quick-fix.png" alt="快速修复菜单：一个改写操作、两个忽略操作和一个关闭该规则的操作" width="760"></p>

- **改写**：把 `= NULL` 改为 `IS NULL`，删除冗余的 `DISTINCT`，把 `UNION` 改为 `UNION ALL`，把 `COUNT(*)` 改为 `EXISTS`。只有当 SQL 是单个普通字符串时才会提供，因此修改是精确的。
- **为这条查询忽略该规则**或**在此文件中忽略该规则**：替你写好[注释](#silencing-findings)。
- **在此工作区中禁用该规则**：将它添加到 `sqlens.disabledRules`。随后弹出的消息可以撤销这一操作。

<a id="safety-report"></a>
### 安全报告

点击查询上方的状态，可以查看一份报告，其中包含 SQLens 对该查询掌握的全部信息。

<p align="center"><img src="../images/safety-report.png" alt="输出面板中的安全报告" width="820"></p>

<a id="sql-queries-and-sql-explain-plan"></a>
### SQL Queries 和 SQL Explain Plan

资源管理器中有两个视图。**SQL Queries** 按文件列出工作区中的查询，不包括 `vendor/`、`node_modules/`、缓存以及被 `files.exclude` 隐藏的内容。**SQL Explain Plan** 显示 *Explain* 的结果：来自你数据库的执行计划；如果没有连接数据库，则显示能从 SQL 本身读出的信息。

<p align="center"><img src="../images/sidebar-views.png" alt="资源管理器中的 SQL Queries 和 SQL Explain Plan 视图" width="560"></p>

<a id="how-sqlens-decides-whether-a-query-is-safe"></a>
## SQLens 如何判断查询是否安全

不含 PHP 值的查询绝不会构成注入。对于 SQL 文本中的每个 PHP 值，SQLens 会查看它从哪里来，以及途中经过了哪些处理：

| PHP 值 | 视为 |
| --- | --- |
| 字面量、常量、enum case、`$wpdb->prefix`、`$wpdb->posts`、存放在 `$this->table` 这类属性中的表名 | 代码的一部分 |
| `(int)` 和 `(float)`、`intval()`、`absint()`、`count()`、算术运算、带 `%d` 的 `sprintf()`、类型声明为 `int`、`float` 或 `bool` 的参数 | 数字：安全 |
| 经过 `ctype_digit()`、`is_numeric()`、针对固定列表的 `in_array()` 或 `isset()`、`match`、`switch`、带锚点的 `preg_match()`、使用 `FILTER_VALIDATE_INT` 的 `filter_var()` 检查的值 | 在检查通过的位置安全，例如 `if (!ctype_digit($id)) { exit; }` 之后 |
| `implode(',', array_map('intval', $ids))`，或用于 `IN (...)` 的一组 `?` | 安全 |
| `md5()`、`hash()`、`uniqid()`、`date()` | 字母和数字：安全 |
| `PDO::quote()`、`pg_escape_literal()` | 安全：它们自己会加引号 |
| `real_escape_string()`、`esc_sql()`、`$db->escape()`、`addslashes()` | 只有在 SQL 引号内，并且用于对应的数据库时才安全：在 PostgreSQL 和 SQLite 中，反斜杠不能转义引号 |
| `$_GET`、`$_POST`、`$_REQUEST`、`$_COOKIE`、`$_FILES` 和上传文件的内容、`php://input`、`$argv`、`$_SERVER` 中的 URL 和请求头；Laravel、Symfony、PSR-7、WordPress、CodeIgniter、CakePHP、Yii、Joomla、Drupal 和 phpBB 的请求对象；路由参数；Yii、Zend、CakePHP 和 CodeIgniter 3 控制器的 action 参数；Livewire 组件的公共属性 | 用户输入：**error** |
| `$_SERVER` 的其余部分、`$_ENV`、`getenv()`；控制台命令的参数；其他控制器方法的文本参数 | 环境，或可能的输入：**warning** |
| `$_SESSION` | 会话：**info** |
| 其他任何情况，例如来自另一个文件的值 | 未知：不报告注入，但 `WPDB_NO_PREPARE`、`LARAVEL_RAW_NO_BINDING` 及类似规则会要求使用绑定 |

```php
// ✅ 没有 PHP 值
$pdo->query("SELECT id, name FROM settings WHERE active = 1");

// ✅ 数字
$pdo->query("SELECT name FROM users WHERE id = " . (int) $_GET['id']);

// ✅ 两个已知值之一
$order = $_GET['order'] === 'name' ? 'name' : 'id';
$pdo->query("SELECT id, name FROM users ORDER BY $order");

// ✅ 已转义，且位于引号内
$name = $mysqli->real_escape_string($_POST['name']);
$mysqli->query("SELECT id FROM users WHERE name = '$name'");

// ❌ SQL_INJECTION: 没有引号时，转义不起作用 (1 OR 1=1)
$id = $mysqli->real_escape_string($_GET['id']);
$mysqli->query("SELECT name FROM users WHERE id = $id");

// ❌ SQL_INJECTION: 值已经在文本中时，prepare() 不起作用
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = " . $_GET['id']);

// ❌ SQL_INJECTION: 输入经由函数传入
function searchTerm(): string {
    return trim($_GET['q']);
}
$pdo->query("SELECT id FROM products WHERE name LIKE '%" . searchTerm() . "%'");
```

这些标记只针对注入。其他规则仍可能对同一行给出提示。

<a id="silencing-findings"></a>
## 屏蔽检查结果

每个检查结果都会显示其规则名：在悬停提示中、在问题面板中和在安全报告中。快速修复可以替你写好下面这些注释。

```php
// sqlens-ignore-next-line SELECT_STAR
$rows = $pdo->query("SELECT * FROM settings");

// sqlens-ignore-next-line SELECT_STAR, LIMIT_NO_ORDER_BY -- 任意十行都可以
$sample = $pdo->query("SELECT * FROM logs LIMIT 10");

$pdo->query("SELECT * FROM cache"); // sqlens-ignore-line SELECT_STAR

/* sqlens-ignore-file N_PLUS_ONE */
```

- `sqlens-ignore-next-line` 用于从下一行代码开始的查询，`sqlens-ignore-line` 用于与注释同一行的查询，`sqlens-ignore-file` 用于整个文件。
- 它们在 `//`、`#` 和 `/* */` 注释中有效，须写在注释开头。
- 规则名用逗号或空格分隔。不写规则名则屏蔽所有规则。
- 原因写在 ` -- ` 之后。其他文字会被当作规则名读取，因此拼写错误不会屏蔽任何内容。
- 屏蔽了 error 或 warning 的查询，上方显示的是 **Ignored**，而不是 **Safe**。

要在所有地方关闭某条规则，请将它添加到 `sqlens.disabledRules`。**SQLens: Enable All Rules** 会清空该列表。

```jsonc
{
  "sqlens.disabledRules": ["SELECT_STAR", "SUGGEST_PREPARED_STMT"],
  "sqlens.frameworks": ["pdo", "mysqli"]
}
```

设置立即生效，无需重新加载。

<a id="rule-reference"></a>
## 规则参考

严重程度是该规则所报告的最高级别。

<a id="security"></a>
### 安全

| 规则 | 严重程度 | 检查内容 |
| --- | --- | --- |
| `SQL_INJECTION` | error | SQL 文本中的用户输入：请求数据为 error，环境值为 warning，会话数据为 info |
| `SPRINTF_TAINT` | warning | `sprintf()` 用 `%s` 把来源未知的值放进 SQL |
| `WPDB_NO_PREPARE` | warning | 含来源未知的值、且未使用 `$wpdb->prepare()` 的 `$wpdb` 查询 |
| `LARAVEL_RAW_NO_BINDING` | warning | 含来源未知的值、且没有绑定的 raw 表达式 |
| `EZSQL_NO_ESCAPE` | warning | 含来源未知的值、且未使用 `$db->escape()` 的 ezSQL 查询 |
| `DEPRECATED_MYSQL` | error | 已在 PHP 7 中移除的 `mysql_*` 函数 |
| `STACKED_QUERIES` | error | 一个字符串中包含多条语句 |
| `FILE_OPERATION` | error | `LOAD_FILE()`、`INTO OUTFILE`、`INTO DUMPFILE` |
| `DDL_IN_APP` | error | 应用代码中的 `GRANT` 或 `REVOKE` |
| `TIMING_ATTACK` | error | `SLEEP()` 或 `BENCHMARK()` |
| `HARDCODED_CREDENTIALS` | error | 直接写在 SQL 里的密码、令牌或 API 密钥 |
| `PLAINTEXT_PASSWORD` | warning | 在 SQL 中比较密码，而不是用 `password_verify()` |
| `INFO_SCHEMA_ACCESS` | warning | 对 `information_schema` 的查询 |

<a id="data-safety"></a>
### 数据安全

| 规则 | 严重程度 | 检查内容 |
| --- | --- | --- |
| `UPDATE_NO_WHERE` | error | 不带 `WHERE` 的 `UPDATE`；当条件恒为真或来自 PHP 时为 warning |
| `DELETE_NO_WHERE` | error | 不带 `WHERE` 的 `DELETE`，例外情况相同 |
| `DESTRUCTIVE_DDL` | error | `DROP TABLE`、`DROP DATABASE`、`TRUNCATE` |
| `ALTER_DROP_COLUMN` | error | `ALTER TABLE ... DROP COLUMN` |
| `RENAME_TABLE` | warning | `RENAME TABLE`、`ALTER TABLE ... RENAME TO` |
| `INSERT_NO_COLUMNS` | warning | 没有列清单的 `INSERT INTO t VALUES (...)` |
| `REPLACE_STATEMENT` | warning | `REPLACE INTO`，它会先删除行再插入 |
| `ERROR_DISCLOSURE` | warning | 展示给访问者的数据库错误，例如 `die(mysqli_error($db))` |

<a id="correctness"></a>
### 正确性

| 规则 | 严重程度 | 检查内容 |
| --- | --- | --- |
| `NULL_COMPARISON` | error | `= NULL`、`!= NULL`、`<> NULL`，它们永远不为真 |
| `GROUP_BY_NON_AGGREGATED` | warning | 既未分组也未聚合、也不由分组键确定的查询列 |
| `HAVING_NO_GROUP_BY` | warning | 既没有 `GROUP BY` 也没有聚合函数的 `HAVING` |
| `MIXED_AND_OR_PRECEDENCE` | warning | 不加括号混用 `AND` 和 `OR` |
| `AMBIGUOUS_COLUMN` | info | 连接查询中没有带表名的 `id`、`name`、`status` 等 |
| `BETWEEN_DATETIME` | info | `BETWEEN '2026-01-01' AND '2026-01-31'`，会漏掉最后一天的大部分时间 |
| `CASE_NO_ELSE` | info | 没有 `ELSE` 的 `CASE`，结果会是 `NULL` |
| `COUNT_COLUMN_SEMANTICS` | info | `COUNT(column)`，它会跳过 `NULL` |
| `LIMIT_NO_ORDER_BY` | info | 没有 `ORDER BY` 的 `LIMIT`，条件本来就只匹配一行时除外 |
| `NOT_IN_NULLABLE` | info | `NOT IN (SELECT ...)`，一旦列表中有 `NULL` 就什么也查不到 |
| `REDUNDANT_DISTINCT` | info | 对已被 `GROUP BY` 保证唯一的行使用 `DISTINCT` |

<a id="performance"></a>
### 性能

| 规则 | 严重程度 | 检查内容 |
| --- | --- | --- |
| `SELECT_STAR` | warning | `SELECT *` |
| `N_PLUS_ONE` | warning | 循环中的查询 |
| `ORDER_BY_RAND` | warning | `ORDER BY RAND()` |
| `LEADING_WILDCARD` | warning | `LIKE '%...'`，无法使用索引 |
| `FUNCTION_ON_COLUMN` | warning | `WHERE DATE(col) = ...`，无法使用索引 |
| `LARGE_OFFSET` | warning | 1000 及以上的 `OFFSET` |
| `CARTESIAN_JOIN` | warning | 不带 `WHERE` 的 `FROM a, b` |
| `CORRELATED_SUBQUERY` | warning | 外层查询的每一行都会重新执行一次的子查询 |
| `OR_EXPLOSION` | warning | 三个及以上的 `OR` |
| `EZSQL_CACHE_BYPASS` | warning | 在 ezSQL 中使用 `RAND()` 或 `NOW()`，其缓存会一直重复第一次的结果 |
| `COUNT_FOR_EXISTS` | info | 只用来与 0 比较的 `COUNT(*)` |
| `OLD_STYLE_JOIN` | info | 把连接条件写在 `WHERE` 中的 `FROM a, b` |
| `UNION_VS_UNION_ALL` | info | 用 `UNION ALL` 可能就够了的 `UNION` |

<a id="best-practice"></a>
### 最佳实践

| 规则 | 严重程度 | 检查内容 |
| --- | --- | --- |
| `SELECT_FOR_UPDATE_NO_TX` | warning | 外层没有事务的 `FOR UPDATE` 或 `LOCK IN SHARE MODE` |
| `EZSQL_ERROR_SUPPRESSION` | warning | `$db->hide_errors()` |
| `EZSQL_DEPRECATED_METHOD` | warning | 遗留在代码中的 `$db->debug()` 或 `$db->vardump()` |
| `SUGGEST_PREPARED_STMT` | info | SQL 文本中未经绑定的 PHP 值（在没有安全规则报告它们时） |
| `SUGGEST_EXPLICIT_COLUMNS` | info | 子查询中的 `SELECT *` |
| `SUGGEST_KEYSET_PAGINATION` | info | 100 到 999 之间的 `OFFSET` |
| `SUGGEST_CTE` | info | 嵌套两层及以上的子查询 |

<a id="settings"></a>
## 设置

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `sqlens.enable` | `true` | 开启或关闭 SQLens |
| `sqlens.disabledRules` | `[]` | 永不报告的规则 |
| `sqlens.frameworks` | 全部 | 要分析的 [API](#supported-php-database-apis) |
| `sqlens.codeLens.enabled` | `true` | 在查询上方显示操作 |
| `sqlens.codeLens.actions` | 全部四个 | 显示哪些：`preview`、`explain`、`copy`、`safety` |
| `sqlens.workspaceScan.exclude` | `vendor`、`node_modules`、`storage`、`cache` | *SQL Queries* 跳过的文件夹（glob 模式） |
| `sqlens.workspaceScan.maxFiles` | `2000` | *SQL Queries* 最多读取的 PHP 文件数 |
| `sqlens.preview.enabled` | `false` | 允许 *Preview* 和 *Explain* 使用数据库 |
| `sqlens.preview.rowLimit` | `5` | 预览的行数（1 到 100） |
| `sqlens.preview.timeoutMs` | `2000` | 查询的时间限制，单位为毫秒（500 到 10000） |
| `sqlens.preview.allowNonSelect` | `false` | 允许对 `INSERT`、`UPDATE` 和 `DELETE` 执行 `EXPLAIN`；这些语句本身不会被执行 |
| `sqlens.schema.driver` | `mysql` | `mysql`（也用于 MariaDB）或 `postgresql` |
| `sqlens.schema.host` | `127.0.0.1` | 服务器 |
| `sqlens.schema.port` | 3306 或 5432 | 端口；默认值取决于驱动 |
| `sqlens.schema.database` | `app_db` | 数据库 |
| `sqlens.schema.user` | `readonly` | 用户；应当只有读取权限 |
| `sqlens.schema.password` | `""` | 明文密码。更好的做法：**SQLens: Set Database Password** |
| `sqlens.schema.ssl` | `disable` | `disable`、`require`（加密）或 `verify`（加密，且证书必须对该服务器有效） |
| `sqlens.schema.sslCaFile` | `""` | `verify` 所用的 CA 证书 PEM 文件 |

<a id="live-database-optional"></a>
## 实时数据库（可选）

在你要求之前，SQLens 不会连接任何东西：

1. 填写 `sqlens.schema.*`，并将 `sqlens.preview.enabled` 设为 `true`。
2. 运行 **SQLens: Set Database Password**。密码保存在 VS Code 的机密存储（系统的钥匙串）中，按服务器和用户分别保存，不会写入 `settings.json`。
3. 点击查询上方的 **Preview** 或 **Explain**。对于占位符和 PHP 变量，SQLens 会要求你输入值。

保护你数据的措施：

- **只做读取**。Preview 只运行单条 `SELECT`。会写入、锁定行、写文件或调用有副作用函数的语句会被拒绝，一个字符串中包含多条语句也会被拒绝。
- **不带 `ANALYZE` 的 `EXPLAIN`**，它只为语句生成执行计划，从不执行语句。
- **始终回滚**。两者都在一个会被回滚的事务中运行；对于 `SELECT`，该事务还是只读的。
- **值以绑定方式传递**，从不写入 SQL 文本。来自 PHP 的表名或列名无法绑定，因此这类查询会被拒绝。
- **限制**。最多 `rowLimit` 行；时间限制到期时，服务器上的查询也会被终止；结果数据量不超过 32 MB。
- **项目无法自行连接**。在受限模式下没有实时访问。在受信任的工作区中，如果是项目的设置开启了实时访问，或指定了接收你密码的服务器，SQLens 会在连接前询问你。

尽管如此，仍请使用只有只读权限的数据库用户。这些检查是在数据库权限之上的附加保护，并不能取代权限：别人在你数据库中定义的函数，能做其所有者可以做的任何事情。

<a id="commands"></a>
## 命令

| 命令 | 作用 |
| --- | --- |
| `SQLens: Refresh Queries` | 重新分析打开的文件，并重新读取工作区 |
| `SQLens: Enable All Rules` | 清空 `sqlens.disabledRules` |
| `SQLens: Set Database Password` | 保存当前服务器和用户的密码 |
| `SQLens: Clear Database Password` | 删除该密码，并询问是否删除其他服务器的密码 |

*Preview*、*Explain*、*Copy* 和安全报告从查询的 CodeLens 或悬停提示中启动。

<a id="examples-by-framework"></a>
## 各框架示例

<details>
<summary><b>PDO</b></summary>

```php
// ✅ 预处理语句
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = ?");
$stmt->execute([$_GET['id']]);

// ✅ 已加引号
$pdo->query("SELECT id FROM users WHERE email = " . $pdo->quote($_POST['email']));

// ❌ SQL_INJECTION
$pdo->query("SELECT id FROM users WHERE name = '" . $_POST['name'] . "'");
```
</details>

<details>
<summary><b>MySQLi</b></summary>

```php
// ✅ 预处理语句
$stmt = $mysqli->prepare("SELECT name FROM users WHERE id = ?");
$stmt->bind_param("i", $_GET['id']);

// ✅ 一组数字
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
// ✅ 使用了 prepare
$wpdb->get_results($wpdb->prepare(
    "SELECT ID FROM {$wpdb->posts} WHERE post_status = %s AND post_author = %d",
    $_GET['status'],
    $_GET['author']
));

// ✅ 除表名外没有 PHP 值：不需要 prepare()
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = 'publish'");

// ❌ SQL_INJECTION
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '" . $_GET['status'] . "'");

// ❌ WPDB_NO_PREPARE: 没有人知道 $status 来自哪里
function by_status($wpdb, $status) {
    return $wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '$status'");
}
```
</details>

<details>
<summary><b>Laravel</b></summary>

```php
// ✅ 绑定
DB::select('SELECT id, name FROM users WHERE email = ?', [$request->input('email')]);
Product::whereRaw('price > ?', [$request->input('price')])->get();

// ✅ 不含 PHP 值的 raw 表达式
DB::table('orders')->select(DB::raw('COUNT(*) AS total'));

// ❌ SQL_INJECTION
Product::orderByRaw($request->input('sort'))->get();
```
</details>

<details>
<summary><b>Doctrine</b></summary>

```php
// ✅ 参数
$conn->executeQuery('SELECT id, email FROM users WHERE id = ?', [$_GET['id']]);
$em->createQuery('SELECT u FROM App\Entity\User u WHERE u.id = :id')->setParameter('id', $_GET['id']);

// ❌ SQL_INJECTION
$conn->fetchAllAssociative("SELECT id FROM users WHERE email = '" . $_GET['email'] . "'");
```
</details>

<details>
<summary><b>ezSQL</b></summary>

```php
// ✅ 已转义，且位于引号内
$search = $db->escape($_GET['search']);
$db->get_results("SELECT id, name FROM users WHERE name = '$search'");

// ❌ SQL_INJECTION
$db->get_results("SELECT id, name FROM users WHERE email = '" . $_POST['email'] . "'");

// ❌ EZSQL_ERROR_SUPPRESSION
$db->hide_errors();
```
</details>

<a id="faq-and-troubleshooting"></a>
## 常见问题与故障排除

**某条查询被报告了，但我知道它是安全的**。悬停提示会显示规则和相应的值。如果检查代码在另一个文件中，SQLens 是看不到的：请在查询上方加上 `// sqlens-ignore-next-line RULE_NAME -- 原因`，或使用快速修复。如果检查代码就在同一个文件中，请提交一个 issue 并附上简短示例。

**旧项目中的检查结果太多**。先从 error 开始处理。把你不关心的规则放进 `sqlens.disabledRules`，并在生成的文件顶部加上 `/* sqlens-ignore-file RULE_NAME */`。

**Preview 拒绝执行我的查询**。提示消息会说明原因。常见原因是表名或列名来自 PHP（`ORDER BY $column`），以及 PHP 值位于一段更长的文本内部（`'%$term%'`）：这两种都无法作为参数发送。请复制该查询，填入值，然后在你的数据库客户端中运行。

**SQL Queries 视图中看不到某个文件**。该视图读取 `.php`、`.phtml` 和 `.inc` 文件，最多 `sqlens.workspaceScan.maxFiles` 个，不包括 `sqlens.workspaceScan.exclude` 中的文件夹以及被 `files.exclude` 隐藏的内容。其他功能在你打开的任何 PHP 文件中都可用。

**SQLens 会把我的代码发送到别处吗**？不会。没有遥测，分析在你的计算机上运行。唯一的连接是到你所配置的数据库。

<a id="known-limitations"></a>
## 已知限制

- SQLens 一次只查看一个文件。如果函数、类或被包含的文件定义在别处，它返回什么是未知的。
- 不分析查询构建器（Eloquent 的 `where()`、Doctrine 的 QueryBuilder），但其中的 raw 表达式除外。
- 规则读取的是 SQL 文本。它们对你的表一无所知，因此有关索引的建议只是推测，可以用 `EXPLAIN` 来确认。
- 规则最熟悉 MySQL 的语法，其次是 PostgreSQL 的语法。其他数据库的特殊语法可能会被漏掉。

<a id="development"></a>
## 开发

你需要 Node.js 24（22.22 或更高版本也可以）以及 VS Code 1.103 或更高版本。

```bash
git clone https://github.com/aliyilmazco/sqlens.git
cd sqlens
npm install
npm run compile      # 类型检查、lint、打包
npm run watch        # 每次修改后重新构建
npm test             # 所有测试，在 VS Code 中运行
```

在 VS Code 中按 <kbd>F5</kbd>，可在第二个窗口中试用你的改动。`test-project/` 中有包含安全和不安全查询的 PHP 文件。

```text
src/
├── extension.ts           激活、命令、设置、事件
├── analysis/
│   ├── phpParse.ts        解析正在编辑中的 PHP
│   ├── phpAst.ts          查找执行 SQL 的调用
│   ├── core*.ts           数据流：哪些值会进入 SQL 文本
│   ├── suppression.ts     sqlens-ignore 注释
│   └── rules/             按类别划分的规则
├── providers/             问题、悬停、CodeLens、快速修复、SQL Queries
├── ui/                    SQL Explain Plan
└── db/                    实时数据库：检查、参数、TLS、驱动
```

<a id="contributing"></a>
## 贡献

欢迎贡献，请参阅 [CONTRIBUTING.md](../../CONTRIBUTING.md)。关于误报和漏报注入的反馈最有帮助：几行 PHP 代码就够了。

<a id="license"></a>
## 许可证

[MIT](../../LICENSE)

SQLens 使用 [php-parser](https://github.com/glayzzle/php-parser) 读取 PHP，使用 [mysql2](https://github.com/sidorares/node-mysql2) 和 [node-postgres](https://github.com/brianc/node-postgres) 与数据库通信。
