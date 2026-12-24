<p align="center">
  <img src="../../images/icon.png" alt="SQLens のロゴ" width="96" height="96">
</p>

<h1 align="center">SQLens</h1>

<p align="center">
  <b>PHP コード内の SQL に潜む SQL インジェクション、データ消失、パフォーマンスの問題を、入力しながら検出します。</b>
</p>

<p align="center">
  <a href="../../LICENSE"><img alt="ライセンス：MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="VS Code 1.103+" src="https://img.shields.io/badge/VS%20Code-1.103%2B-007ACC.svg">
  <img alt="PHP" src="https://img.shields.io/badge/PHP-PDO%20%7C%20MySQLi%20%7C%20WordPress%20%7C%20Laravel%20%7C%20Doctrine%20%7C%20ezSQL-777BB4.svg">
  <img alt="解析はローカルで実行" src="https://img.shields.io/badge/analysis-100%25%20local-2ea44f.svg">
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <a href="README.tr.md">Türkçe</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <b>日本語</b> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center"><i>この文書は翻訳版です。<a href="../../README.md">英語版の README</a> と内容が異なる場合は、英語版が正となります。</i></p>

<p align="center">
  <img src="../images/editor-overview.png" alt="エディター内の SQLens：各クエリの上に CodeLens アクション、危険なクエリの下に波線" width="900">
</p>

SQLens は PHP ファイルを解析し、データベース API に渡される SQL を見つけて、SQL インジェクションから `WHERE` のない `UPDATE` まで、52 個のルールでチェックします。すべての処理は VS Code 内でローカルに実行されます。データベース接続は任意で、ライブプレビューや `EXPLAIN` を要求したときにだけ使われます。

<a id="contents"></a>
## 目次

- [主な特長](#highlights)
- [クイックスタート](#quick-start)
- [対応している PHP データベース API](#supported-php-database-apis)
- [機能](#features)
- [SQLens がクエリの安全性を判定する仕組み](#how-sqlens-decides-whether-a-query-is-safe)
- [検出結果を抑制する](#silencing-findings)
- [ルールリファレンス](#rule-reference)
- [設定](#settings)
- [ライブデータベース（任意）](#live-database-optional)
- [コマンド](#commands)
- [フレームワーク別の例](#examples-by-framework)
- [FAQ とトラブルシューティング](#faq-and-troubleshooting)
- [既知の制限事項](#known-limitations)
- [開発](#development)
- [コントリビュート](#contributing)
- [ライセンス](#license)

<a id="highlights"></a>
## 主な特長

- **文字列だけでなく、PHP そのものを読みます。** 断片をつなぎ合わせて作る SQL は、変数、`.=`、文字列補間、heredoc、`sprintf()`、配列、ループ、分岐をたどり、さらに同じファイル内の関数、メソッド、オブジェクトもたどって追跡します。
- **誤検知の少ない SQL インジェクション検出。** 入力は、リクエストから SQL テキストに至るまで追跡されます。キャスト、エスケープ関数、`in_array()` によるチェックは、それが保護する値に対して、保護が効く場所でのみ有効とみなされます。
- **52 個のルール**を、セキュリティ、データ安全性、正確性、パフォーマンス、ベストプラクティスの 5 つのカテゴリで提供します。
- **対処につながる検出結果。** クイックフィックスは SQL を書き換え、コメントは 1 つのクエリを抑制し、設定はルールをオフにします。
- **任意のライブデータベース。** `SELECT` の先頭の行をプレビューしたり、MySQL、MariaDB、PostgreSQL から `EXPLAIN` の実行計画を取得して確認したりできます。常に、ロールバックされるトランザクション内で実行されます。

<a id="quick-start"></a>
## クイックスタート

1. **SQLens** をインストールし、PHP ファイルを含むフォルダーを開きます。
2. `.php` ファイルを開きます。クエリに CodeLens アクションが表示され、検出結果は **問題** パネルに表示されます。
3. クエリにホバーすると分析結果が表示されます。検出結果の上で <kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+<kbd>.</kbd> を押すと、クイックフィックスが表示されます。
4. 任意：[データベース](#live-database-optional)を接続すると、ライブの結果を取得できます。

<a id="supported-php-database-apis"></a>
## 対応している PHP データベース API

| API | Id | 検出される呼び出し |
| --- | --- | --- |
| PDO | `pdo` | `->query()`、`->prepare()`、`->exec()` |
| MySQLi | `mysqli` | `->query()`、`->prepare()`、`->real_query()`、`->multi_query()`、`->execute_query()` と `mysqli_*` 関数 |
| WordPress | `wordpress` | `$wpdb->get_results()`、`->get_row()`、`->get_var()`、`->get_col()`、`->query()`、`->prepare()` |
| Laravel | `laravel-db` | `DB::select()`、`insert()`、`update()`、`delete()`、`statement()`、`unprepared()`（`DB::connection()` の後に呼び出す場合も含む）、`DB::raw()`、`whereRaw()`、`selectRaw()`、`orderByRaw()`、`groupByRaw()`、`havingRaw()`、`fromRaw()` |
| Doctrine | `doctrine` | `executeQuery()`、`executeStatement()`、`fetchAllAssociative()`、`fetchAssociative()`、`fetchOne()`、...、`createQuery()`、`createNativeQuery()` |
| ezSQL | `ezsql` | `$db->get_results()`、`->get_row()`、`->get_var()`、`->get_col()`、`->query()` |
| PostgreSQL | `pgsql` | `pg_query()`、`pg_query_params()`、`pg_prepare()` と、それぞれの `pg_send_*` 版 |
| SQL Server | `sqlsrv` | `sqlsrv_query()`、`sqlsrv_prepare()`、`mssql_query()` |
| Oracle | `oci8` | `oci_parse()` |
| ODBC | `odbc` | `odbc_exec()`、`odbc_prepare()` |
| IBM Db2 | `db2` | `db2_exec()`、`db2_prepare()` |
| 旧 `mysql` 拡張 | `mysql` | `mysql_query()`、`mysql_unbuffered_query()`、`mysql_db_query()`（PHP 7 で削除） |

`sqlens.frameworks` 設定にはこれらの id を指定し、使わない API をオフにします。

CodeIgniter、Yii、CakePHP、Joomla、Drupal、Moodle、phpBB、PrestaShop、Magento、Laminas、ADOdb、RedBean、MeekroDB、SQLite3 のクエリも検出されます。`db_query()` や `run_query()` のような名前の関数の呼び出しも同様です。これらには id がなく、常に解析されます。

同じファイル内の、受け取った SQL を実行する関数やメソッドも対象です。SQLens は `$this->fetchAll("SELECT ...")` や `run($conn, "SELECT ...")` のような呼び出しを一つひとつ検査します。

<a id="features"></a>
## 機能

<a id="problems"></a>
### 問題

すべての検出結果は、ルール名をコードに持つ通常の VS Code の問題なので、コンパイラエラーと同じように絞り込み、並べ替え、移動ができます。

<p align="center"><img src="../images/problems-panel.png" alt="問題パネルに表示された SQLens の検出結果" width="900"></p>

<a id="hover"></a>
### ホバー

クエリにホバーすると、その種類、テーブルとカラム、クエリ内の PHP の値についてわかっていること、そしてすべての検出結果がルール名と提案とともに表示されます。

<p align="center"><img src="../images/hover.png" alt="クエリの分析結果と検出結果を表示するホバー" width="640"></p>

<a id="codelens"></a>
### CodeLens

すべてのクエリの上に、**Preview**（`SELECT` の場合）、**Explain**、**Copy** と、そのクエリのステータス（**Safe**、**Warning**、**Error**、**Ignored** のいずれか）が表示されます。ステータスをクリックすると、完全な安全性レポートが開きます。どれを表示するかは `sqlens.codeLens.actions` で選びます。

<a id="quick-fixes"></a>
### クイックフィックス

<p align="center"><img src="../images/quick-fix.png" alt="書き換え 1 つ、無視するアクション 2 つ、ルールをオフにするアクション 1 つを表示したクイックフィックスのメニュー" width="760"></p>

- **書き換え**：`= NULL` を `IS NULL` に、冗長な `DISTINCT` を削除、`UNION` を `UNION ALL` に、`COUNT(*)` を `EXISTS` に書き換えます。SQL が 1 つの単純な文字列である場合にだけ提示されるので、編集は正確です。
- **このクエリで、またはこのファイル内でルールを無視する**：[コメント](#silencing-findings)を自動で書き込みます。
- **このワークスペースでルールを無効にする**：ルールを `sqlens.disabledRules` に追加します。続いて表示されるメッセージから元に戻せます。

<a id="safety-report"></a>
### 安全性レポート

クエリの上のステータスをクリックすると、そのクエリについて SQLens が把握していることをすべてまとめたレポートが表示されます。

<p align="center"><img src="../images/safety-report.png" alt="出力パネルに表示された安全性レポート" width="820"></p>

<a id="sql-queries-and-sql-explain-plan"></a>
### SQL Queries と SQL Explain Plan

エクスプローラーに 2 つのビューがあります。**SQL Queries** は、ワークスペースのクエリをファイルごとに一覧表示します。`vendor/`、`node_modules/`、キャッシュ、`files.exclude` で非表示にしたものは除きます。**SQL Explain Plan** は *Explain* の結果を表示します。データベースから取得した実行計画か、データベースが接続されていない場合は SQL から読み取れる内容です。

<p align="center"><img src="../images/sidebar-views.png" alt="エクスプローラー内の SQL Queries ビューと SQL Explain Plan ビュー" width="560"></p>

<a id="how-sqlens-decides-whether-a-query-is-safe"></a>
## SQLens がクエリの安全性を判定する仕組み

PHP の値を含まないクエリがインジェクションになることはありません。SQL テキスト内の PHP の値ごとに、SQLens はその値がどこから来て、途中で何をされたかを調べます。

| PHP の値 | 扱い |
| --- | --- |
| リテラル、定数、enum の case、`$wpdb->prefix`、`$wpdb->posts`、`$this->table` のようなプロパティに入ったテーブル名 | コードの一部 |
| `(int)` と `(float)`、`intval()`、`absint()`、`count()`、算術演算、`%d` を使った `sprintf()`、`int`、`float`、`bool` 型の引数 | 数値：安全 |
| `ctype_digit()`、`is_numeric()`、固定のリストに対する `in_array()` や `isset()`、`match`、`switch`、アンカー付きの `preg_match()`、`FILTER_VALIDATE_INT` を指定した `filter_var()` でチェックされた値 | チェックを通過した場所では安全。たとえば `if (!ctype_digit($id)) { exit; }` の後 |
| `implode(',', array_map('intval', $ids))`、または `IN (...)` 用の `?` のリスト | 安全 |
| `md5()`、`hash()`、`uniqid()`、`date()` | 文字と数字のみ：安全 |
| `PDO::quote()`、`pg_escape_literal()` | 安全：引用符を自分で付加する |
| `real_escape_string()`、`esc_sql()`、`$db->escape()`、`addslashes()` | SQL の引用符の内側で、かつ対象のデータベースでのみ安全：PostgreSQL と SQLite では、バックスラッシュは引用符をエスケープしません |
| `$_GET`、`$_POST`、`$_REQUEST`、`$_COOKIE`、`$_FILES` とアップロードされたファイルの内容、`php://input`、`$argv`、`$_SERVER` 内の URL とヘッダー、Laravel、Symfony、PSR-7、WordPress、CodeIgniter、CakePHP、Yii、Joomla、Drupal、phpBB のリクエストオブジェクト、ルートパラメーター、Yii、Zend、CakePHP、CodeIgniter 3 のコントローラーのアクションパラメーター、Livewire コンポーネントの public プロパティ | ユーザー入力：**error** |
| `$_SERVER` のその他の部分、`$_ENV`、`getenv()`、コンソールコマンドの引数、その他のコントローラーのメソッドの文字列パラメーター | 環境、または入力の可能性がある値：**warning** |
| `$_SESSION` | セッション：**info** |
| その他すべて（別のファイルから来た値など） | 不明：インジェクションは報告されないが、`WPDB_NO_PREPARE`、`LARAVEL_RAW_NO_BINDING` などのルールがバインドを求める |

```php
// ✅ PHP の値がない
$pdo->query("SELECT id, name FROM settings WHERE active = 1");

// ✅ 数値
$pdo->query("SELECT name FROM users WHERE id = " . (int) $_GET['id']);

// ✅ 2 つの既知の値のどちらか
$order = $_GET['order'] === 'name' ? 'name' : 'id';
$pdo->query("SELECT id, name FROM users ORDER BY $order");

// ✅ エスケープ済みで、引用符の内側
$name = $mysqli->real_escape_string($_POST['name']);
$mysqli->query("SELECT id FROM users WHERE name = '$name'");

// ❌ SQL_INJECTION: 引用符がなければエスケープは役に立たない (1 OR 1=1)
$id = $mysqli->real_escape_string($_GET['id']);
$mysqli->query("SELECT name FROM users WHERE id = $id");

// ❌ SQL_INJECTION: 値がすでにテキストに含まれていると prepare() は役に立たない
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = " . $_GET['id']);

// ❌ SQL_INJECTION: 入力が関数を経由して届く
function searchTerm(): string {
    return trim($_GET['q']);
}
$pdo->query("SELECT id FROM products WHERE name LIKE '%" . searchTerm() . "%'");
```

これらの印が示すのは、インジェクションについてだけです。同じ行を他のルールが指摘することはあります。

<a id="silencing-findings"></a>
## 検出結果を抑制する

すべての検出結果にはルール名が表示されます。ホバー、問題パネル、安全性レポートで確認できます。次のようなコメントは、クイックフィックスが自動で書き込みます。

```php
// sqlens-ignore-next-line SELECT_STAR
$rows = $pdo->query("SELECT * FROM settings");

// sqlens-ignore-next-line SELECT_STAR, LIMIT_NO_ORDER_BY -- どの 10 行でもよい
$sample = $pdo->query("SELECT * FROM logs LIMIT 10");

$pdo->query("SELECT * FROM cache"); // sqlens-ignore-line SELECT_STAR

/* sqlens-ignore-file N_PLUS_ONE */
```

- `sqlens-ignore-next-line` は次のコード行から始まるクエリが対象、`sqlens-ignore-line` はコメントと同じ行のクエリが対象、`sqlens-ignore-file` はファイル全体が対象です。
- `//`、`#`、`/* */` のコメントで、コメントの先頭に書くと機能します。
- ルール名はカンマまたはスペースで区切ります。名前を指定しないと、すべてのルールが抑制されます。
- 理由は ` -- ` の後に書きます。それ以外のテキストはルール名として読まれるので、入力ミスがあっても何も抑制されません。
- error または warning を抑制したクエリの上には、**Safe** ではなく **Ignored** が表示されます。

ルールをすべての場所でオフにするには、`sqlens.disabledRules` に追加します。**SQLens: Enable All Rules** はそのリストを空にします。

```jsonc
{
  "sqlens.disabledRules": ["SELECT_STAR", "SUGGEST_PREPARED_STMT"],
  "sqlens.frameworks": ["pdo", "mysqli"]
}
```

設定は、再読み込みしなくてもすぐに反映されます。

<a id="rule-reference"></a>
## ルールリファレンス

重大度は、そのルールが報告する中で最も高いものです。

<a id="security"></a>
### セキュリティ

| ルール | 重大度 | 検出内容 |
| --- | --- | --- |
| `SQL_INJECTION` | error | SQL テキスト内のユーザー入力：リクエストデータは error、環境の値は warning、セッションデータは info |
| `SPRINTF_TAINT` | warning | `sprintf()` が出所不明の値を `%s` で SQL に埋め込む |
| `WPDB_NO_PREPARE` | warning | 出所不明の値を含み、`$wpdb->prepare()` を使っていない `$wpdb` クエリ |
| `LARAVEL_RAW_NO_BINDING` | warning | 出所不明の値を含み、バインディングのない raw 式 |
| `EZSQL_NO_ESCAPE` | warning | 出所不明の値を含み、`$db->escape()` を使っていない ezSQL クエリ |
| `DEPRECATED_MYSQL` | error | PHP 7 で削除された `mysql_*` 関数 |
| `STACKED_QUERIES` | error | 1 つの文字列内の複数のステートメント |
| `FILE_OPERATION` | error | `LOAD_FILE()`、`INTO OUTFILE`、`INTO DUMPFILE` |
| `DDL_IN_APP` | error | アプリケーションコード内の `GRANT` や `REVOKE` |
| `TIMING_ATTACK` | error | `SLEEP()` や `BENCHMARK()` |
| `HARDCODED_CREDENTIALS` | error | SQL に直接書かれたパスワード、トークン、API キー |
| `PLAINTEXT_PASSWORD` | warning | `password_verify()` ではなく SQL 内でのパスワード比較 |
| `INFO_SCHEMA_ACCESS` | warning | `information_schema` へのクエリ |

<a id="data-safety"></a>
### データ安全性

| ルール | 重大度 | 検出内容 |
| --- | --- | --- |
| `UPDATE_NO_WHERE` | error | `WHERE` のない `UPDATE`。条件が常に真の場合や PHP から来る場合は warning |
| `DELETE_NO_WHERE` | error | `WHERE` のない `DELETE`。例外は同じ |
| `DESTRUCTIVE_DDL` | error | `DROP TABLE`、`DROP DATABASE`、`TRUNCATE` |
| `ALTER_DROP_COLUMN` | error | `ALTER TABLE ... DROP COLUMN` |
| `RENAME_TABLE` | warning | `RENAME TABLE`、`ALTER TABLE ... RENAME TO` |
| `INSERT_NO_COLUMNS` | warning | カラムリストのない `INSERT INTO t VALUES (...)` |
| `REPLACE_STATEMENT` | warning | 挿入の前に行を削除する `REPLACE INTO` |
| `ERROR_DISCLOSURE` | warning | `die(mysqli_error($db))` のように、訪問者に表示されるデータベースエラー |

<a id="correctness"></a>
### 正確性

| ルール | 重大度 | 検出内容 |
| --- | --- | --- |
| `NULL_COMPARISON` | error | 決して真にならない `= NULL`、`!= NULL`、`<> NULL` |
| `GROUP_BY_NON_AGGREGATED` | warning | グループ化も集計もされず、グループ化されたキーによって値が定まることもない選択カラム |
| `HAVING_NO_GROUP_BY` | warning | `GROUP BY` も集計もない `HAVING` |
| `MIXED_AND_OR_PRECEDENCE` | warning | 括弧なしで混在する `AND` と `OR` |
| `AMBIGUOUS_COLUMN` | info | 結合で、テーブル名の付いていない `id`、`name`、`status` など |
| `BETWEEN_DATETIME` | info | 最終日の大部分が漏れる `BETWEEN '2026-01-01' AND '2026-01-31'` |
| `CASE_NO_ELSE` | info | `ELSE` がなく `NULL` になる `CASE` |
| `COUNT_COLUMN_SEMANTICS` | info | `NULL` を数えない `COUNT(column)` |
| `LIMIT_NO_ORDER_BY` | info | `ORDER BY` のない `LIMIT`。ただし、条件で 1 行に絞られる場合を除く |
| `NOT_IN_NULLABLE` | info | リストに `NULL` が 1 つでもあると何も返さない `NOT IN (SELECT ...)` |
| `REDUNDANT_DISTINCT` | info | `GROUP BY` ですでに一意になっている行への `DISTINCT` |

<a id="performance"></a>
### パフォーマンス

| ルール | 重大度 | 検出内容 |
| --- | --- | --- |
| `SELECT_STAR` | warning | `SELECT *` |
| `N_PLUS_ONE` | warning | ループ内のクエリ |
| `ORDER_BY_RAND` | warning | `ORDER BY RAND()` |
| `LEADING_WILDCARD` | warning | インデックスを使えない `LIKE '%...'` |
| `FUNCTION_ON_COLUMN` | warning | インデックスを使えない `WHERE DATE(col) = ...` |
| `LARGE_OFFSET` | warning | 1000 以上の `OFFSET` |
| `CARTESIAN_JOIN` | warning | `WHERE` のない `FROM a, b` |
| `CORRELATED_SUBQUERY` | warning | 外側のクエリの行ごとに繰り返し実行されるサブクエリ |
| `OR_EXPLOSION` | warning | 3 つ以上の `OR` |
| `EZSQL_CACHE_BYPASS` | warning | ezSQL での `RAND()` や `NOW()`。ezSQL のキャッシュは最初の結果を返し続ける |
| `COUNT_FOR_EXISTS` | info | 0 との比較にしか使われない `COUNT(*)` |
| `OLD_STYLE_JOIN` | info | 結合条件を `WHERE` に書いた `FROM a, b` |
| `UNION_VS_UNION_ALL` | info | `UNION ALL` で十分かもしれない `UNION` |

<a id="best-practice"></a>
### ベストプラクティス

| ルール | 重大度 | 検出内容 |
| --- | --- | --- |
| `SELECT_FOR_UPDATE_NO_TX` | warning | 周囲にトランザクションがない `FOR UPDATE` や `LOCK IN SHARE MODE` |
| `EZSQL_ERROR_SUPPRESSION` | warning | `$db->hide_errors()` |
| `EZSQL_DEPRECATED_METHOD` | warning | コードに残された `$db->debug()` や `$db->vardump()` |
| `SUGGEST_PREPARED_STMT` | info | SQL テキスト内の、バインドされていない PHP の値（セキュリティルールが報告していない場合） |
| `SUGGEST_EXPLICIT_COLUMNS` | info | サブクエリ内の `SELECT *` |
| `SUGGEST_KEYSET_PAGINATION` | info | 100 から 999 までの `OFFSET` |
| `SUGGEST_CTE` | info | 2 段以上ネストしたサブクエリ |

<a id="settings"></a>
## 設定

| 設定 | デフォルト | 説明 |
| --- | --- | --- |
| `sqlens.enable` | `true` | SQLens のオン／オフを切り替える |
| `sqlens.disabledRules` | `[]` | 報告しないルール |
| `sqlens.frameworks` | すべて | 解析する [API](#supported-php-database-apis) |
| `sqlens.codeLens.enabled` | `true` | クエリの上のアクションを表示する |
| `sqlens.codeLens.actions` | 4 つすべて | 表示するもの：`preview`、`explain`、`copy`、`safety` |
| `sqlens.workspaceScan.exclude` | `vendor`、`node_modules`、`storage`、`cache` | *SQL Queries* がスキップするフォルダー（glob パターン） |
| `sqlens.workspaceScan.maxFiles` | `2000` | *SQL Queries* が読み取る PHP ファイルの最大数 |
| `sqlens.preview.enabled` | `false` | *Preview* と *Explain* にデータベースの使用を許可する |
| `sqlens.preview.rowLimit` | `5` | プレビューの行数（1～100） |
| `sqlens.preview.timeoutMs` | `2000` | クエリの制限時間（ミリ秒、500～10000） |
| `sqlens.preview.allowNonSelect` | `false` | `INSERT`、`UPDATE`、`DELETE` の `EXPLAIN` を許可する。これらは実行されない |
| `sqlens.schema.driver` | `mysql` | `mysql`（MariaDB もこれ）または `postgresql` |
| `sqlens.schema.host` | `127.0.0.1` | サーバー |
| `sqlens.schema.port` | 3306 または 5432 | ポート。デフォルトはドライバーに従う |
| `sqlens.schema.database` | `app_db` | データベース |
| `sqlens.schema.user` | `readonly` | ユーザー。読み取り権限だけを持つようにする |
| `sqlens.schema.password` | `""` | 平文のパスワード。**SQLens: Set Database Password** の使用を推奨 |
| `sqlens.schema.ssl` | `disable` | `disable`、`require`（暗号化）または `verify`（暗号化し、証明書がそのサーバーに対して有効であることも必要） |
| `sqlens.schema.sslCaFile` | `""` | `verify` で使う CA 証明書の PEM ファイル |

<a id="live-database-optional"></a>
## ライブデータベース（任意）

SQLens は、指示されるまでどこにも接続しません。

1. `sqlens.schema.*` を入力し、`sqlens.preview.enabled` を `true` に設定します。
2. **SQLens: Set Database Password** を実行します。パスワードは `settings.json` ではなく、VS Code のシークレットストレージ（システムのキーチェーン）に、サーバーとユーザーの組ごとに保存されます。
3. クエリの上の **Preview** か **Explain** をクリックします。プレースホルダーや PHP の変数については、SQLens が値の入力を求めます。

データを保護する仕組み：

- **読み取りのみ。** Preview は 1 つの `SELECT` だけを実行します。書き込み、行のロック、ファイルの書き出し、副作用のある関数の呼び出しを行うステートメントは拒否され、1 つの文字列に複数のステートメントがある場合も拒否されます。
- **`ANALYZE` なしの `EXPLAIN`。** ステートメントの実行計画を立てるだけで、実行はしません。
- **常にロールバック。** どちらもロールバックされるトランザクション内で実行されます。`SELECT` の場合、そのトランザクションは読み取り専用でもあります。
- **値はバインドされ**、SQL テキストに書き込まれることはありません。PHP から来るテーブル名やカラム名はバインドできないため、そのようなクエリは拒否されます。
- **上限。** 行数は最大 `rowLimit` 行、制限時間はサーバー上のクエリも終了させ、結果のデータ量は 32 MB 以下です。
- **プロジェクトが勝手に接続することはできません。** 制限モードではライブアクセスは使えません。信頼済みワークスペースでも、プロジェクトの設定がライブアクセスを有効にした場合や、あなたのパスワードを送るサーバーを指定した場合は、SQLens は接続する前に確認します。

それでも、読み取り専用の権限を持つデータベースユーザーを使ってください。これらのチェックはデータベースの権限に追加されるもので、権限の代わりにはなりません。データベースに誰かが定義した関数は、その所有者に許されることを何でも実行できます。

<a id="commands"></a>
## コマンド

| コマンド | 内容 |
| --- | --- |
| `SQLens: Refresh Queries` | 開いているファイルを再解析し、ワークスペースを読み直す |
| `SQLens: Enable All Rules` | `sqlens.disabledRules` を空にする |
| `SQLens: Set Database Password` | 現在のサーバーとユーザーのパスワードを保存する |
| `SQLens: Clear Database Password` | そのパスワードを削除し、他のサーバーのパスワードも削除するか尋ねる |

*Preview*、*Explain*、*Copy*、安全性レポートは、クエリの CodeLens またはホバーから実行します。

<a id="examples-by-framework"></a>
## フレームワーク別の例

<details>
<summary><b>PDO</b></summary>

```php
// ✅ プリペアドステートメント
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = ?");
$stmt->execute([$_GET['id']]);

// ✅ 引用符で囲んでいる
$pdo->query("SELECT id FROM users WHERE email = " . $pdo->quote($_POST['email']));

// ❌ SQL_INJECTION
$pdo->query("SELECT id FROM users WHERE name = '" . $_POST['name'] . "'");
```
</details>

<details>
<summary><b>MySQLi</b></summary>

```php
// ✅ プリペアドステートメント
$stmt = $mysqli->prepare("SELECT name FROM users WHERE id = ?");
$stmt->bind_param("i", $_GET['id']);

// ✅ 数値のリスト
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
// ✅ prepare 済み
$wpdb->get_results($wpdb->prepare(
    "SELECT ID FROM {$wpdb->posts} WHERE post_status = %s AND post_author = %d",
    $_GET['status'],
    $_GET['author']
));

// ✅ テーブル名以外に PHP の値がない: prepare() は不要
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = 'publish'");

// ❌ SQL_INJECTION
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '" . $_GET['status'] . "'");

// ❌ WPDB_NO_PREPARE: $status がどこから来るのか誰にもわからない
function by_status($wpdb, $status) {
    return $wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '$status'");
}
```
</details>

<details>
<summary><b>Laravel</b></summary>

```php
// ✅ バインディング
DB::select('SELECT id, name FROM users WHERE email = ?', [$request->input('email')]);
Product::whereRaw('price > ?', [$request->input('price')])->get();

// ✅ PHP の値を含まない raw 式
DB::table('orders')->select(DB::raw('COUNT(*) AS total'));

// ❌ SQL_INJECTION
Product::orderByRaw($request->input('sort'))->get();
```
</details>

<details>
<summary><b>Doctrine</b></summary>

```php
// ✅ パラメーター
$conn->executeQuery('SELECT id, email FROM users WHERE id = ?', [$_GET['id']]);
$em->createQuery('SELECT u FROM App\Entity\User u WHERE u.id = :id')->setParameter('id', $_GET['id']);

// ❌ SQL_INJECTION
$conn->fetchAllAssociative("SELECT id FROM users WHERE email = '" . $_GET['email'] . "'");
```
</details>

<details>
<summary><b>ezSQL</b></summary>

```php
// ✅ エスケープ済みで、引用符の内側
$search = $db->escape($_GET['search']);
$db->get_results("SELECT id, name FROM users WHERE name = '$search'");

// ❌ SQL_INJECTION
$db->get_results("SELECT id, name FROM users WHERE email = '" . $_POST['email'] . "'");

// ❌ EZSQL_ERROR_SUPPRESSION
$db->hide_errors();
```
</details>

<a id="faq-and-troubleshooting"></a>
## FAQ とトラブルシューティング

**安全だとわかっているクエリが報告される。** ホバーすると、ルールと値が表示されます。チェックが別のファイルにある場合、SQLens にはそれが見えません。クエリの上に `// sqlens-ignore-next-line RULE_NAME -- 理由` を書くか、クイックフィックスを使ってください。チェックが同じファイルにある場合は、短い例を添えて issue を作成してください。

**古いプロジェクトで検出結果が多すぎる。** まず error から対応してください。関心のないルールは `sqlens.disabledRules` に入れ、生成されたファイルの先頭には `/* sqlens-ignore-file RULE_NAME */` を書いてください。

**Preview がクエリを拒否する。** 理由はメッセージに表示されます。よくある理由は、テーブル名やカラム名が PHP から来る場合（`ORDER BY $column`）と、PHP の値がより長いテキストの中にある場合（`'%$term%'`）です。どちらもパラメーターとして送れません。クエリをコピーし、値を埋めて、データベースクライアントで実行してください。

**SQL Queries ビューにファイルが表示されない。** このビューが読み取るのは `.php`、`.phtml`、`.inc` ファイルで、最大 `sqlens.workspaceScan.maxFiles` 件です。`sqlens.workspaceScan.exclude` のフォルダーと、`files.exclude` で非表示にしたものは除きます。他の機能は、開いたすべての PHP ファイルで使えます。

**SQLens はコードをどこかに送信しますか？** いいえ。テレメトリはなく、解析はお使いのコンピューター上で実行されます。接続するのは、ご自身で設定したデータベースだけです。

<a id="known-limitations"></a>
## 既知の制限事項

- SQLens は一度に 1 つのファイルを調べます。関数、クラス、インクルードしたファイルが別の場所で定義されている場合、それが何を返すかはわかりません。
- クエリビルダー（Eloquent の `where()`、Doctrine の QueryBuilder）は、その raw 式を除いて解析されません。
- ルールは SQL テキストを読みます。テーブルについては何も知らないため、インデックスに関する助言は推測であり、`EXPLAIN` で確認できます。
- ルールが最もよく理解しているのは MySQL の構文で、次が PostgreSQL の構文です。他のデータベースの特殊な構文は見逃される可能性があります。

<a id="development"></a>
## 開発

Node.js 24（22.22 以降でも動作します）と VS Code 1.103 以降が必要です。

```bash
git clone https://github.com/aliyilmazco/sqlens.git
cd sqlens
npm install
npm run compile      # 型チェック、lint、バンドル
npm run watch        # 変更のたびに再ビルド
npm test             # すべてのテスト（VS Code 内で実行）
```

VS Code で <kbd>F5</kbd> を押すと、2 つ目のウィンドウで変更を試せます。`test-project/` には、安全なクエリと安全でないクエリを含む PHP ファイルがあります。

```text
src/
├── extension.ts           アクティベーション、コマンド、設定、イベント
├── analysis/
│   ├── phpParse.ts        編集中の PHP をパースする
│   ├── phpAst.ts          SQL を実行する呼び出しを見つける
│   ├── core*.ts           データフロー：どの値が SQL テキストに届くか
│   ├── suppression.ts     sqlens-ignore コメント
│   └── rules/             カテゴリ別のルール
├── providers/             問題、ホバー、CodeLens、クイックフィックス、SQL Queries
├── ui/                    SQL Explain Plan
└── db/                    ライブデータベース：チェック、パラメーター、TLS、ドライバー
```

<a id="contributing"></a>
## コントリビュート

コントリビュートを歓迎します。[CONTRIBUTING.md](../../CONTRIBUTING.md) を参照してください。誤検知や見逃されたインジェクションの報告が最も役に立ちます。数行の PHP があれば十分です。

<a id="license"></a>
## ライセンス

[MIT](../../LICENSE)

SQLens は、PHP の読み取りに [php-parser](https://github.com/glayzzle/php-parser) を、データベースとの通信に [mysql2](https://github.com/sidorares/node-mysql2) と [node-postgres](https://github.com/brianc/node-postgres) を使っています。
