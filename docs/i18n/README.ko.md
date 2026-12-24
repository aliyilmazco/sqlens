<p align="center">
  <img src="../../images/icon.png" alt="SQLens 로고" width="96" height="96">
</p>

<h1 align="center">SQLens</h1>

<p align="center">
  <b>PHP 코드 안의 SQL에서 SQL 인젝션, 데이터 손실, 성능 문제를 입력하는 즉시 찾아냅니다.</b>
</p>

<p align="center">
  <a href="../../LICENSE"><img alt="라이선스: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="VS Code 1.103+" src="https://img.shields.io/badge/VS%20Code-1.103%2B-007ACC.svg">
  <img alt="PHP" src="https://img.shields.io/badge/PHP-PDO%20%7C%20MySQLi%20%7C%20WordPress%20%7C%20Laravel%20%7C%20Doctrine%20%7C%20ezSQL-777BB4.svg">
  <img alt="분석은 로컬에서 실행" src="https://img.shields.io/badge/analysis-100%25%20local-2ea44f.svg">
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
  <a href="README.ja.md">日本語</a> ·
  <b>한국어</b>
</p>

<p align="center"><i>이 문서는 번역본입니다. 내용이 다를 경우 <a href="../../README.md">영어 README</a>가 기준입니다.</i></p>

<p align="center">
  <img src="../images/editor-overview.png" alt="편집기 속 SQLens: 각 쿼리 위에는 CodeLens 작업이, 위험한 쿼리 아래에는 물결선이 표시됨" width="900">
</p>

SQLens는 PHP 파일을 파싱해 데이터베이스 API에 전달되는 SQL을 찾고, SQL 인젝션부터 `WHERE` 없는 `UPDATE`까지
52개의 규칙으로 검사합니다. 모든 작업은 VS Code 안에서 로컬로 실행됩니다. 데이터베이스 연결은 선택 사항이며,
실시간 미리보기나 `EXPLAIN`을 요청할 때만 사용됩니다.

<a id="contents"></a>
## 목차

- [주요 특징](#highlights)
- [빠른 시작](#quick-start)
- [지원하는 PHP 데이터베이스 API](#supported-php-database-apis)
- [기능](#features)
- [SQLens가 쿼리의 안전 여부를 판단하는 방법](#how-sqlens-decides-whether-a-query-is-safe)
- [탐지 결과 숨기기](#silencing-findings)
- [규칙 참조](#rule-reference)
- [설정](#settings)
- [실시간 데이터베이스(선택 사항)](#live-database-optional)
- [명령](#commands)
- [프레임워크별 예제](#examples-by-framework)
- [FAQ 및 문제 해결](#faq-and-troubleshooting)
- [알려진 제한 사항](#known-limitations)
- [개발](#development)
- [기여하기](#contributing)
- [라이선스](#license)

<a id="highlights"></a>
## 주요 특징

- **문자열만이 아니라 PHP를 읽습니다.** 여러 조각을 이어 붙여 만든 SQL은 변수, `.=`, 문자열 보간, heredoc,
  `sprintf()`, 배열, 반복문과 분기를 따라, 그리고 같은 파일 안의 함수, 메서드, 객체를 거쳐 추적합니다.
- **오탐이 적은 SQL 인젝션 탐지.** 입력값은 요청에서 SQL 텍스트까지 추적됩니다. 형 변환, 이스케이프 함수,
  `in_array()` 검사는 그것이 보호하는 값에 대해, 그리고 보호가 미치는 위치에서만 인정됩니다.
- **52개의 규칙**을 보안, 데이터 안전, 정확성, 성능, 모범 사례의 다섯 가지 범주로 제공합니다.
- **바로 조치할 수 있는 탐지 결과.** 빠른 수정은 SQL을 다시 작성하고, 주석은 쿼리 하나를 숨기고, 설정은 규칙을 끕니다.
- **선택적인 실시간 데이터베이스.** `SELECT`의 처음 몇 행을 미리 보거나 MySQL, MariaDB, PostgreSQL의 `EXPLAIN`
  실행 계획을 확인할 수 있으며, 항상 롤백되는 트랜잭션 안에서 실행됩니다.

<a id="quick-start"></a>
## 빠른 시작

1. **SQLens**를 설치하고 PHP 파일이 있는 폴더를 엽니다.
2. `.php` 파일을 엽니다. 쿼리에 CodeLens 작업이 표시되고, 탐지 결과는 **문제** 패널에 나타납니다.
3. 쿼리에 마우스를 올리면 분석 결과가 보입니다. 탐지 결과에서 <kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+<kbd>.</kbd>를 누르면
   빠른 수정이 나타납니다.
4. 선택 사항: [데이터베이스](#live-database-optional)를 연결하면 실시간 결과를 볼 수 있습니다.

<a id="supported-php-database-apis"></a>
## 지원하는 PHP 데이터베이스 API

| API | Id | 감지하는 호출 |
| --- | --- | --- |
| PDO | `pdo` | `->query()`, `->prepare()`, `->exec()` |
| MySQLi | `mysqli` | `->query()`, `->prepare()`, `->real_query()`, `->multi_query()`, `->execute_query()` 및 `mysqli_*` 함수 |
| WordPress | `wordpress` | `$wpdb->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()`, `->prepare()` |
| Laravel | `laravel-db` | `DB::select()`, `insert()`, `update()`, `delete()`, `statement()`, `unprepared()`(`DB::connection()` 뒤에서 호출해도 감지), `DB::raw()`, `whereRaw()`, `selectRaw()`, `orderByRaw()`, `groupByRaw()`, `havingRaw()`, `fromRaw()` |
| Doctrine | `doctrine` | `executeQuery()`, `executeStatement()`, `fetchAllAssociative()`, `fetchAssociative()`, `fetchOne()`, ..., `createQuery()`, `createNativeQuery()` |
| ezSQL | `ezsql` | `$db->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()` |
| PostgreSQL | `pgsql` | `pg_query()`, `pg_query_params()`, `pg_prepare()` 및 각각의 `pg_send_*` 형태 |
| SQL Server | `sqlsrv` | `sqlsrv_query()`, `sqlsrv_prepare()`, `mssql_query()` |
| Oracle | `oci8` | `oci_parse()` |
| ODBC | `odbc` | `odbc_exec()`, `odbc_prepare()` |
| IBM Db2 | `db2` | `db2_exec()`, `db2_prepare()` |
| 옛 `mysql` 확장 | `mysql` | `mysql_query()`, `mysql_unbuffered_query()`, `mysql_db_query()`(PHP 7에서 제거됨) |

`sqlens.frameworks` 설정에는 이 id들을 지정하며, 사용하지 않는 API를 끌 수 있습니다.

CodeIgniter, Yii, CakePHP, Joomla, Drupal, Moodle, phpBB, PrestaShop, Magento, Laminas, ADOdb, RedBean, MeekroDB,
SQLite3의 쿼리도 찾아내며, `db_query()`나 `run_query()` 같은 이름의 함수 호출도 찾아냅니다. 이들은 id가 없고
항상 분석됩니다.

같은 파일에서 전달받은 SQL을 실행하는 함수나 메서드도 인식합니다. SQLens는 `$this->fetchAll("SELECT ...")`나 `run($conn, "SELECT ...")`처럼 그 함수를 호출하는 곳을 모두 검사합니다.

<a id="features"></a>
## 기능

<a id="problems"></a>
### 문제

모든 탐지 결과는 규칙 이름을 코드로 갖는 일반적인 VS Code 문제이므로, 컴파일러 오류처럼 필터링하고 정렬하고
탐색할 수 있습니다.

<p align="center"><img src="../images/problems-panel.png" alt="문제 패널에 표시된 SQLens 탐지 결과" width="900"></p>

<a id="hover"></a>
### 호버

쿼리에 마우스를 올리면 쿼리 유형, 테이블과 열, 쿼리에 들어 있는 PHP 값에 대해 알려진 정보, 그리고 모든 탐지
결과가 규칙 이름 및 제안과 함께 표시됩니다.

<p align="center"><img src="../images/hover.png" alt="쿼리의 분석 결과와 탐지 결과를 보여 주는 호버" width="640"></p>

<a id="codelens"></a>
### CodeLens

모든 쿼리 위에 **Preview**(`SELECT`인 경우), **Explain**, **Copy**와 쿼리의 상태(**Safe**, **Warning**, **Error** 또는
**Ignored**)가 표시됩니다. 상태를 클릭하면 전체 안전성 보고서가 열립니다. 무엇을 표시할지는
`sqlens.codeLens.actions`로 선택합니다.

<a id="quick-fixes"></a>
### 빠른 수정

<p align="center"><img src="../images/quick-fix.png" alt="다시 작성 항목 하나, 무시 작업 두 개, 규칙을 끄는 작업 하나가 있는 빠른 수정 메뉴" width="760"></p>

- **다시 작성**: `= NULL`을 `IS NULL`로, 불필요한 `DISTINCT` 제거, `UNION`을 `UNION ALL`로, `COUNT(*)`를 `EXISTS`로
  바꿉니다. SQL이 하나의 단순한 문자열일 때만 제공되므로 수정이 정확합니다.
- **이 쿼리에서** 또는 **이 파일에서** 규칙 무시: [주석](#silencing-findings)을 대신 작성해 줍니다.
- **이 작업 영역에서 규칙 비활성화**: 규칙을 `sqlens.disabledRules`에 추가합니다. 이어서 표시되는 메시지에서
  되돌릴 수 있습니다.

<a id="safety-report"></a>
### 안전성 보고서

쿼리 위의 상태를 클릭하면 SQLens가 그 쿼리에 대해 알고 있는 모든 내용을 담은 보고서가 표시됩니다.

<p align="center"><img src="../images/safety-report.png" alt="출력 패널의 안전성 보고서" width="820"></p>

<a id="sql-queries-and-sql-explain-plan"></a>
### SQL Queries와 SQL Explain Plan

탐색기에 뷰가 두 개 있습니다. **SQL Queries**는 작업 영역의 쿼리를 파일별로 나열하며, `vendor/`, `node_modules/`,
캐시, `files.exclude`로 숨긴 항목은 제외합니다. **SQL Explain Plan**은 *Explain*의 결과를 보여 줍니다. 데이터베이스의
실행 계획을 보여 주고, 연결된 데이터베이스가 없으면 SQL에서 읽어 낼 수 있는 내용을 보여 줍니다.

<p align="center"><img src="../images/sidebar-views.png" alt="탐색기의 SQL Queries 뷰와 SQL Explain Plan 뷰" width="560"></p>

<a id="how-sqlens-decides-whether-a-query-is-safe"></a>
## SQLens가 쿼리의 안전 여부를 판단하는 방법

PHP 값이 없는 쿼리는 인젝션이 될 수 없습니다. SQLens는 SQL 텍스트에 들어가는 모든 PHP 값에 대해, 그 값이 어디에서
오고 도중에 어떤 처리를 거쳤는지 살펴봅니다.

| PHP 값 | 처리 방식 |
| --- | --- |
| 리터럴, 상수, enum case, `$wpdb->prefix`, `$wpdb->posts`, `$this->table` 같은 속성에 담긴 테이블 이름 | 코드의 일부 |
| `(int)`와 `(float)`, `intval()`, `absint()`, `count()`, 산술 연산, `%d`를 사용하는 `sprintf()`, `int`, `float` 또는 `bool` 타입의 매개변수 | 숫자: 안전 |
| `ctype_digit()`, `is_numeric()`, 고정된 목록에 대한 `in_array()` 또는 `isset()`, `match`, `switch`, 앵커가 있는 `preg_match()`, `FILTER_VALIDATE_INT`를 쓴 `filter_var()`로 검사한 값 | 검사를 통과한 곳에서는 안전. 예: `if (!ctype_digit($id)) { exit; }` 이후 |
| `implode(',', array_map('intval', $ids))`, 또는 `IN (...)`에 쓰는 `?` 목록 | 안전 |
| `md5()`, `hash()`, `uniqid()`, `date()` | 문자와 숫자만 있음: 안전 |
| `PDO::quote()`, `pg_escape_literal()` | 안전: 따옴표를 직접 붙임 |
| `real_escape_string()`, `esc_sql()`, `$db->escape()`, `addslashes()` | SQL 따옴표 안에서, 그리고 그 함수가 대상으로 하는 데이터베이스에서만 안전: PostgreSQL과 SQLite에서는 백슬래시가 따옴표를 이스케이프하지 않음 |
| `$_GET`, `$_POST`, `$_REQUEST`, `$_COOKIE`, `$_FILES`와 업로드된 파일의 내용, `php://input`, `$argv`, `$_SERVER`의 URL과 헤더, Laravel, Symfony, PSR-7, WordPress, CodeIgniter, CakePHP, Yii, Joomla, Drupal, phpBB의 요청 객체, 라우트 매개변수, Yii, Zend, CakePHP, CodeIgniter 3 컨트롤러의 액션 매개변수, Livewire 컴포넌트의 public 속성 | 사용자 입력: **error** |
| `$_SERVER`의 나머지, `$_ENV`, `getenv()`, 콘솔 명령의 인수, 그 밖의 컨트롤러 메서드의 문자열 매개변수 | 환경 또는 입력일 수 있는 값: **warning** |
| `$_SESSION` | 세션: **info** |
| 그 밖의 모든 것(예: 다른 파일에서 온 값) | 알 수 없음: 인젝션은 보고하지 않지만, `WPDB_NO_PREPARE`, `LARAVEL_RAW_NO_BINDING` 및 비슷한 규칙이 바인딩을 요구함 |

```php
// ✅ PHP 값 없음
$pdo->query("SELECT id, name FROM settings WHERE active = 1");

// ✅ 숫자
$pdo->query("SELECT name FROM users WHERE id = " . (int) $_GET['id']);

// ✅ 알려진 두 값 중 하나
$order = $_GET['order'] === 'name' ? 'name' : 'id';
$pdo->query("SELECT id, name FROM users ORDER BY $order");

// ✅ 이스케이프했고 따옴표 안에 있음
$name = $mysqli->real_escape_string($_POST['name']);
$mysqli->query("SELECT id FROM users WHERE name = '$name'");

// ❌ SQL_INJECTION: 따옴표가 없으면 이스케이프는 소용없음 (1 OR 1=1)
$id = $mysqli->real_escape_string($_GET['id']);
$mysqli->query("SELECT name FROM users WHERE id = $id");

// ❌ SQL_INJECTION: 값이 이미 텍스트에 들어 있으면 prepare()는 소용없음
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = " . $_GET['id']);

// ❌ SQL_INJECTION: 입력값이 함수를 거쳐 들어옴
function searchTerm(): string {
    return trim($_GET['q']);
}
$pdo->query("SELECT id FROM products WHERE name LIKE '%" . searchTerm() . "%'");
```

이 표시는 인젝션에 관한 것일 뿐입니다. 같은 줄을 다른 규칙이 지적할 수는 있습니다.

<a id="silencing-findings"></a>
## 탐지 결과 숨기기

모든 탐지 결과에는 규칙 이름이 표시됩니다. 호버, 문제 패널, 안전성 보고서에서 확인할 수 있습니다. 빠른 수정이
다음과 같은 주석을 대신 작성해 줍니다.

```php
// sqlens-ignore-next-line SELECT_STAR
$rows = $pdo->query("SELECT * FROM settings");

// sqlens-ignore-next-line SELECT_STAR, LIMIT_NO_ORDER_BY -- 아무 행이나 10개면 충분함
$sample = $pdo->query("SELECT * FROM logs LIMIT 10");

$pdo->query("SELECT * FROM cache"); // sqlens-ignore-line SELECT_STAR

/* sqlens-ignore-file N_PLUS_ONE */
```

- `sqlens-ignore-next-line`은 다음 코드 줄에서 시작하는 쿼리에, `sqlens-ignore-line`은 주석과 같은 줄의 쿼리에,
  `sqlens-ignore-file`은 파일 전체에 적용됩니다.
- `//`, `#`, `/* */` 주석에서 주석 맨 앞에 쓰면 동작합니다.
- 규칙 이름은 쉼표나 공백으로 구분합니다. 이름을 쓰지 않으면 모든 규칙이 숨겨집니다.
- 이유는 ` -- ` 뒤에 씁니다. 그 밖의 텍스트는 규칙 이름으로 읽히므로, 잘못 입력하면 아무것도 숨겨지지 않습니다.
- error나 warning을 숨긴 쿼리 위에는 **Safe**가 아니라 **Ignored**가 표시됩니다.

규칙을 모든 곳에서 끄려면 `sqlens.disabledRules`에 추가합니다. **SQLens: Enable All Rules**는 이 목록을 비웁니다.

```jsonc
{
  "sqlens.disabledRules": ["SELECT_STAR", "SUGGEST_PREPARED_STMT"],
  "sqlens.frameworks": ["pdo", "mysqli"]
}
```

설정은 창을 다시 로드하지 않아도 바로 적용됩니다.

<a id="rule-reference"></a>
## 규칙 참조

심각도는 해당 규칙이 보고하는 가장 높은 수준입니다.

<a id="security"></a>
### 보안

| 규칙 | 심각도 | 찾아내는 것 |
| --- | --- | --- |
| `SQL_INJECTION` | error | SQL 텍스트에 들어간 사용자 입력: 요청 데이터는 error, 환경 값은 warning, 세션 데이터는 info |
| `SPRINTF_TAINT` | warning | `sprintf()`가 출처를 알 수 없는 값을 `%s`로 SQL에 넣음 |
| `WPDB_NO_PREPARE` | warning | 출처를 알 수 없는 값이 있는데 `$wpdb->prepare()`를 쓰지 않은 `$wpdb` 쿼리 |
| `LARAVEL_RAW_NO_BINDING` | warning | 출처를 알 수 없는 값이 있는데 바인딩이 없는 raw 표현식 |
| `EZSQL_NO_ESCAPE` | warning | 출처를 알 수 없는 값이 있는데 `$db->escape()`를 쓰지 않은 ezSQL 쿼리 |
| `DEPRECATED_MYSQL` | error | PHP 7에서 제거된 `mysql_*` 함수 |
| `STACKED_QUERIES` | error | 문자열 하나에 든 여러 문 |
| `FILE_OPERATION` | error | `LOAD_FILE()`, `INTO OUTFILE`, `INTO DUMPFILE` |
| `DDL_IN_APP` | error | 애플리케이션 코드의 `GRANT` 또는 `REVOKE` |
| `TIMING_ATTACK` | error | `SLEEP()` 또는 `BENCHMARK()` |
| `HARDCODED_CREDENTIALS` | error | SQL에 직접 써 넣은 비밀번호, 토큰, API 키 |
| `PLAINTEXT_PASSWORD` | warning | `password_verify()` 대신 SQL에서 비교하는 비밀번호 |
| `INFO_SCHEMA_ACCESS` | warning | `information_schema`에 대한 쿼리 |

<a id="data-safety"></a>
### 데이터 안전

| 규칙 | 심각도 | 찾아내는 것 |
| --- | --- | --- |
| `UPDATE_NO_WHERE` | error | `WHERE` 없는 `UPDATE`. 조건이 항상 참이거나 PHP에서 오면 warning |
| `DELETE_NO_WHERE` | error | `WHERE` 없는 `DELETE`. 예외는 위와 같음 |
| `DESTRUCTIVE_DDL` | error | `DROP TABLE`, `DROP DATABASE`, `TRUNCATE` |
| `ALTER_DROP_COLUMN` | error | `ALTER TABLE ... DROP COLUMN` |
| `RENAME_TABLE` | warning | `RENAME TABLE`, `ALTER TABLE ... RENAME TO` |
| `INSERT_NO_COLUMNS` | warning | 열 목록이 없는 `INSERT INTO t VALUES (...)` |
| `REPLACE_STATEMENT` | warning | 삽입하기 전에 행을 삭제하는 `REPLACE INTO` |
| `ERROR_DISCLOSURE` | warning | `die(mysqli_error($db))`처럼 방문자에게 보여 주는 데이터베이스 오류 |

<a id="correctness"></a>
### 정확성

| 규칙 | 심각도 | 찾아내는 것 |
| --- | --- | --- |
| `NULL_COMPARISON` | error | 절대 참이 되지 않는 `= NULL`, `!= NULL`, `<> NULL` |
| `GROUP_BY_NON_AGGREGATED` | warning | 그룹화되지도 집계되지도 않고, 그룹화된 키로 값이 정해지지도 않는 선택 열 |
| `HAVING_NO_GROUP_BY` | warning | `GROUP BY`나 집계 함수 없이 쓴 `HAVING` |
| `MIXED_AND_OR_PRECEDENCE` | warning | 괄호 없이 섞어 쓴 `AND`와 `OR` |
| `AMBIGUOUS_COLUMN` | info | 조인에서 테이블 이름 없이 쓴 `id`, `name`, `status` 등 |
| `BETWEEN_DATETIME` | info | 마지막 날의 대부분을 놓치는 `BETWEEN '2026-01-01' AND '2026-01-31'` |
| `CASE_NO_ELSE` | info | `ELSE`가 없어 `NULL`이 되는 `CASE` |
| `COUNT_COLUMN_SEMANTICS` | info | `NULL`을 건너뛰는 `COUNT(column)` |
| `LIMIT_NO_ORDER_BY` | info | `ORDER BY` 없는 `LIMIT`. 조건으로 어차피 한 행만 찾는 경우는 제외 |
| `NOT_IN_NULLABLE` | info | 목록에 `NULL`이 하나라도 있으면 아무것도 찾지 못하는 `NOT IN (SELECT ...)` |
| `REDUNDANT_DISTINCT` | info | `GROUP BY`로 이미 고유해진 행에 쓴 `DISTINCT` |

<a id="performance"></a>
### 성능

| 규칙 | 심각도 | 찾아내는 것 |
| --- | --- | --- |
| `SELECT_STAR` | warning | `SELECT *` |
| `N_PLUS_ONE` | warning | 반복문 안의 쿼리 |
| `ORDER_BY_RAND` | warning | `ORDER BY RAND()` |
| `LEADING_WILDCARD` | warning | 인덱스를 사용할 수 없는 `LIKE '%...'` |
| `FUNCTION_ON_COLUMN` | warning | 인덱스를 사용할 수 없는 `WHERE DATE(col) = ...` |
| `LARGE_OFFSET` | warning | 1000 이상의 `OFFSET` |
| `CARTESIAN_JOIN` | warning | `WHERE` 없는 `FROM a, b` |
| `CORRELATED_SUBQUERY` | warning | 바깥 쿼리의 행마다 다시 실행되는 서브쿼리 |
| `OR_EXPLOSION` | warning | 세 개 이상의 `OR` |
| `EZSQL_CACHE_BYPASS` | warning | ezSQL에서 쓰는 `RAND()` 또는 `NOW()`. ezSQL 캐시는 첫 번째 결과를 계속 반복함 |
| `COUNT_FOR_EXISTS` | info | 0과 비교하는 데만 쓰는 `COUNT(*)` |
| `OLD_STYLE_JOIN` | info | 조인 조건을 `WHERE`에 둔 `FROM a, b` |
| `UNION_VS_UNION_ALL` | info | `UNION ALL`로 충분할 수 있는 `UNION` |

<a id="best-practice"></a>
### 모범 사례

| 규칙 | 심각도 | 찾아내는 것 |
| --- | --- | --- |
| `SELECT_FOR_UPDATE_NO_TX` | warning | 감싸는 트랜잭션이 없는 `FOR UPDATE` 또는 `LOCK IN SHARE MODE` |
| `EZSQL_ERROR_SUPPRESSION` | warning | `$db->hide_errors()` |
| `EZSQL_DEPRECATED_METHOD` | warning | 코드에 남아 있는 `$db->debug()` 또는 `$db->vardump()` |
| `SUGGEST_PREPARED_STMT` | info | SQL 텍스트에 바인딩 없이 들어간 PHP 값(보안 규칙이 보고하지 않는 경우) |
| `SUGGEST_EXPLICIT_COLUMNS` | info | 서브쿼리의 `SELECT *` |
| `SUGGEST_KEYSET_PAGINATION` | info | 100에서 999 사이의 `OFFSET` |
| `SUGGEST_CTE` | info | 두 단계 이상 중첩된 서브쿼리 |

<a id="settings"></a>
## 설정

| 설정 | 기본값 | 설명 |
| --- | --- | --- |
| `sqlens.enable` | `true` | SQLens를 켜거나 끔 |
| `sqlens.disabledRules` | `[]` | 보고하지 않을 규칙 |
| `sqlens.frameworks` | 전체 | 분석할 [API](#supported-php-database-apis) |
| `sqlens.codeLens.enabled` | `true` | 쿼리 위에 작업을 표시함 |
| `sqlens.codeLens.actions` | 네 가지 모두 | 표시할 항목: `preview`, `explain`, `copy`, `safety` |
| `sqlens.workspaceScan.exclude` | `vendor`, `node_modules`, `storage`, `cache` | *SQL Queries*가 건너뛰는 폴더(glob 패턴) |
| `sqlens.workspaceScan.maxFiles` | `2000` | *SQL Queries*가 읽는 최대 PHP 파일 수 |
| `sqlens.preview.enabled` | `false` | *Preview*와 *Explain*이 데이터베이스를 사용하도록 허용 |
| `sqlens.preview.rowLimit` | `5` | 미리보기의 행 수(1~100) |
| `sqlens.preview.timeoutMs` | `2000` | 쿼리 제한 시간(밀리초, 500~10000) |
| `sqlens.preview.allowNonSelect` | `false` | `INSERT`, `UPDATE`, `DELETE`에 대한 `EXPLAIN` 허용. 이 문들은 실행되지 않음 |
| `sqlens.schema.driver` | `mysql` | `mysql`(MariaDB에도 사용) 또는 `postgresql` |
| `sqlens.schema.host` | `127.0.0.1` | 서버 |
| `sqlens.schema.port` | 3306 또는 5432 | 포트. 기본값은 드라이버에 따름 |
| `sqlens.schema.database` | `app_db` | 데이터베이스 |
| `sqlens.schema.user` | `readonly` | 사용자. 읽기 권한만 있어야 함 |
| `sqlens.schema.password` | `""` | 평문 비밀번호. 더 나은 방법: **SQLens: Set Database Password** |
| `sqlens.schema.ssl` | `disable` | `disable`, `require`(암호화) 또는 `verify`(암호화하며, 인증서가 해당 서버에 유효해야 함) |
| `sqlens.schema.sslCaFile` | `""` | `verify`에 사용할 CA 인증서가 담긴 PEM 파일 |

<a id="live-database-optional"></a>
## 실시간 데이터베이스(선택 사항)

SQLens는 요청하기 전에는 어디에도 연결하지 않습니다.

1. `sqlens.schema.*`를 채우고 `sqlens.preview.enabled`를 `true`로 설정합니다.
2. **SQLens: Set Database Password**를 실행합니다. 비밀번호는 `settings.json`이 아니라 VS Code의 비밀 저장소(시스템의
   키체인)에 서버와 사용자별로 따로 보관됩니다.
3. 쿼리 위의 **Preview** 또는 **Explain**을 클릭합니다. 자리 표시자와 PHP 변수에 대해서는 SQLens가 값을 묻습니다.

데이터를 보호하는 방식:

- **읽기만 합니다.** Preview는 단일 `SELECT`만 실행합니다. 쓰기, 행 잠금, 파일 쓰기를 하거나 부작용이 있는 함수를
  호출하는 문은 거부되며, 문자열 하나에 든 여러 문도 거부됩니다.
- **`ANALYZE` 없는 `EXPLAIN`.** 문의 실행 계획만 세우고 실행은 하지 않습니다.
- **항상 롤백합니다.** 둘 다 롤백되는 트랜잭션 안에서 실행되며, `SELECT`의 경우 트랜잭션은 읽기 전용이기도 합니다.
- **값은 바인딩되며**, SQL 텍스트에 써 넣지 않습니다. PHP에서 오는 테이블 이름이나 열 이름은 바인딩할 수 없으므로
  그런 쿼리는 거부됩니다.
- **제한.** 최대 `rowLimit`개의 행, 서버에서도 쿼리를 종료시키는 제한 시간, 32 MB 이하의 결과 데이터.
- **프로젝트가 스스로 연결할 수 없습니다.** 제한 모드에서는 실시간 접근이 없습니다. 신뢰할 수 있는 작업 영역에서도,
  프로젝트 설정이 실시간 접근을 켰거나 사용자의 비밀번호를 보낼 서버를 정한 경우 SQLens는 연결하기 전에 묻습니다.

그래도 읽기 전용 권한을 가진 데이터베이스 사용자를 사용하세요. 이 검사들은 데이터베이스의 권한에 더해지는 것이지
권한을 대신하지 않습니다. 누군가 데이터베이스에 정의한 함수는 그 소유자가 할 수 있는 모든 일을 할 수 있습니다.

<a id="commands"></a>
## 명령

| 명령 | 하는 일 |
| --- | --- |
| `SQLens: Refresh Queries` | 열린 파일을 다시 분석하고 작업 영역을 다시 읽음 |
| `SQLens: Enable All Rules` | `sqlens.disabledRules`를 비움 |
| `SQLens: Set Database Password` | 현재 서버와 사용자의 비밀번호를 저장 |
| `SQLens: Clear Database Password` | 그 비밀번호를 삭제하고, 다른 서버의 비밀번호도 삭제할지 물음 |

*Preview*, *Explain*, *Copy*, 안전성 보고서는 쿼리의 CodeLens나 호버에서 실행합니다.

<a id="examples-by-framework"></a>
## 프레임워크별 예제

<details>
<summary><b>PDO</b></summary>

```php
// ✅ 준비된 문
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = ?");
$stmt->execute([$_GET['id']]);

// ✅ 따옴표로 감쌈
$pdo->query("SELECT id FROM users WHERE email = " . $pdo->quote($_POST['email']));

// ❌ SQL_INJECTION
$pdo->query("SELECT id FROM users WHERE name = '" . $_POST['name'] . "'");
```
</details>

<details>
<summary><b>MySQLi</b></summary>

```php
// ✅ 준비된 문
$stmt = $mysqli->prepare("SELECT name FROM users WHERE id = ?");
$stmt->bind_param("i", $_GET['id']);

// ✅ 숫자 목록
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
// ✅ prepare 사용
$wpdb->get_results($wpdb->prepare(
    "SELECT ID FROM {$wpdb->posts} WHERE post_status = %s AND post_author = %d",
    $_GET['status'],
    $_GET['author']
));

// ✅ 테이블 이름 외에는 PHP 값 없음: prepare()가 필요 없음
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = 'publish'");

// ❌ SQL_INJECTION
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '" . $_GET['status'] . "'");

// ❌ WPDB_NO_PREPARE: $status가 어디에서 오는지 아무도 알 수 없음
function by_status($wpdb, $status) {
    return $wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '$status'");
}
```
</details>

<details>
<summary><b>Laravel</b></summary>

```php
// ✅ 바인딩
DB::select('SELECT id, name FROM users WHERE email = ?', [$request->input('email')]);
Product::whereRaw('price > ?', [$request->input('price')])->get();

// ✅ PHP 값이 없는 raw 표현식
DB::table('orders')->select(DB::raw('COUNT(*) AS total'));

// ❌ SQL_INJECTION
Product::orderByRaw($request->input('sort'))->get();
```
</details>

<details>
<summary><b>Doctrine</b></summary>

```php
// ✅ 매개변수
$conn->executeQuery('SELECT id, email FROM users WHERE id = ?', [$_GET['id']]);
$em->createQuery('SELECT u FROM App\Entity\User u WHERE u.id = :id')->setParameter('id', $_GET['id']);

// ❌ SQL_INJECTION
$conn->fetchAllAssociative("SELECT id FROM users WHERE email = '" . $_GET['email'] . "'");
```
</details>

<details>
<summary><b>ezSQL</b></summary>

```php
// ✅ 이스케이프했고 따옴표 안에 있음
$search = $db->escape($_GET['search']);
$db->get_results("SELECT id, name FROM users WHERE name = '$search'");

// ❌ SQL_INJECTION
$db->get_results("SELECT id, name FROM users WHERE email = '" . $_POST['email'] . "'");

// ❌ EZSQL_ERROR_SUPPRESSION
$db->hide_errors();
```
</details>

<a id="faq-and-troubleshooting"></a>
## FAQ 및 문제 해결

**쿼리가 보고되었지만 안전하다는 것을 알고 있습니다.**
호버에 규칙과 값이 표시됩니다. 검사가 다른 파일에 있으면 SQLens는 볼 수 없습니다. 쿼리 위에
`// sqlens-ignore-next-line RULE_NAME -- 이유`을 넣거나 빠른 수정을 사용하세요. 검사가 같은 파일에 있다면
짧은 예제와 함께 이슈를 열어 주세요.

**오래된 프로젝트에 탐지 결과가 너무 많습니다.**
error부터 처리하세요. 관심 없는 규칙은 `sqlens.disabledRules`에 넣고, 생성된 파일 맨 위에는
`/* sqlens-ignore-file RULE_NAME */`을 넣으세요.

**Preview가 쿼리를 거부합니다.**
메시지에 이유가 표시됩니다. 흔한 이유는 PHP에서 오는 테이블 이름이나 열 이름(`ORDER BY $column`), 그리고 더 긴
텍스트 안에 들어 있는 PHP 값(`'%$term%'`)입니다. 둘 다 매개변수로 보낼 수 없습니다. 쿼리를 복사해 값을 채운 뒤
데이터베이스 클라이언트에서 실행하세요.

**SQL Queries 뷰에 파일이 보이지 않습니다.**
이 뷰는 `.php`, `.phtml`, `.inc` 파일을 `sqlens.workspaceScan.maxFiles`개까지 읽으며,
`sqlens.workspaceScan.exclude`의 폴더와 `files.exclude`로 숨긴 항목은 제외합니다. 다른 기능은 여는 모든 PHP 파일에서
동작합니다.

**SQLens가 내 코드를 어딘가로 보내나요?**
아니요. 원격 분석(telemetry)은 없으며, 코드 분석은 사용자의 컴퓨터에서 실행됩니다. 연결하는 곳은 사용자가 구성한
데이터베이스뿐입니다.

<a id="known-limitations"></a>
## 알려진 제한 사항

- SQLens는 한 번에 파일 하나만 봅니다. 함수, 클래스, 포함된 파일이 다른 곳에 정의되어 있으면 무엇을 반환하는지
  알 수 없습니다.
- 쿼리 빌더(Eloquent의 `where()`, Doctrine의 QueryBuilder)는 raw 표현식을 제외하고는 분석하지 않습니다.
- 규칙은 SQL 텍스트를 읽습니다. 테이블에 대해서는 아무것도 모르므로, 인덱스에 관한 조언은 `EXPLAIN`으로 확인할 수
  있는 추측입니다.
- 규칙은 MySQL 문법을 가장 잘 알고, 그다음이 PostgreSQL 문법입니다. 다른 데이터베이스의 특수 문법은 놓칠 수
  있습니다.

<a id="development"></a>
## 개발

Node.js 24(22.22 이상도 동작함)와 VS Code 1.103 이상이 필요합니다.

```bash
git clone https://github.com/aliyilmazco/sqlens.git
cd sqlens
npm install
npm run compile      # 타입 검사, lint, 번들
npm run watch        # 변경할 때마다 다시 빌드
npm test             # 모든 테스트, VS Code 안에서 실행
```

VS Code에서 <kbd>F5</kbd>를 누르면 두 번째 창에서 변경 사항을 시험해 볼 수 있습니다. `test-project/`에는 안전한 쿼리와
안전하지 않은 쿼리가 담긴 PHP 파일이 있습니다.

```text
src/
├── extension.ts           활성화, 명령, 설정, 이벤트
├── analysis/
│   ├── phpParse.ts        편집 중인 PHP를 파싱
│   ├── phpAst.ts          SQL을 실행하는 호출을 찾음
│   ├── core*.ts           데이터 흐름: 어떤 값이 SQL 텍스트에 도달하는지
│   ├── suppression.ts     sqlens-ignore 주석
│   └── rules/             범주별 규칙
├── providers/             문제, 호버, CodeLens, 빠른 수정, SQL Queries
├── ui/                    SQL Explain Plan
└── db/                    실시간 데이터베이스: 검사, 매개변수, TLS, 드라이버
```

<a id="contributing"></a>
## 기여하기

기여를 환영합니다. [CONTRIBUTING.md](../../CONTRIBUTING.md)를 참고하세요. 오탐과 놓친 인젝션에 대한 제보가 가장 큰
도움이 됩니다. PHP 코드 몇 줄이면 충분합니다.

<a id="license"></a>
## 라이선스

[MIT](../../LICENSE)

SQLens는 PHP를 읽는 데 [php-parser](https://github.com/glayzzle/php-parser)를, 데이터베이스와 통신하는 데
[mysql2](https://github.com/sidorares/node-mysql2)와 [node-postgres](https://github.com/brianc/node-postgres)를
사용합니다.
