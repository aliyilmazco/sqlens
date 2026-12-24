<p align="center">
  <img src="../../images/icon.png" alt="Логотип SQLens" width="96" height="96">
</p>

<h1 align="center">SQLens</h1>

<p align="center">
  <b>Находит SQL-инъекции, риски потери данных и проблемы производительности в SQL внутри вашего PHP-кода прямо во время набора.</b>
</p>

<p align="center">
  <a href="../../LICENSE"><img alt="Лицензия: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="VS Code 1.103+" src="https://img.shields.io/badge/VS%20Code-1.103%2B-007ACC.svg">
  <img alt="PHP" src="https://img.shields.io/badge/PHP-PDO%20%7C%20MySQLi%20%7C%20WordPress%20%7C%20Laravel%20%7C%20Doctrine%20%7C%20ezSQL-777BB4.svg">
  <img alt="Анализ выполняется локально" src="https://img.shields.io/badge/analysis-100%25%20local-2ea44f.svg">
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <a href="README.tr.md">Türkçe</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <b>Русский</b> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center"><i>Это перевод. При расхождениях ориентируйтесь на <a href="../../README.md">README на английском</a>.</i></p>

<p align="center">
  <img src="../images/editor-overview.png" alt="SQLens в редакторе: действия CodeLens над каждым запросом и волнистые подчёркивания под рискованными" width="900">
</p>

SQLens разбирает ваши PHP-файлы, находит SQL, который передаётся в API базы данных, и проверяет его по 52 правилам — от
SQL-инъекций до `UPDATE` без `WHERE`. Всё работает локально внутри VS Code. Подключение к базе данных необязательно и
используется только тогда, когда вы запрашиваете живой предпросмотр или `EXPLAIN`.

<a id="contents"></a>
## Содержание

- [Ключевые особенности](#highlights)
- [Быстрый старт](#quick-start)
- [Поддерживаемые API баз данных в PHP](#supported-php-database-apis)
- [Возможности](#features)
- [Как SQLens решает, безопасен ли запрос](#how-sqlens-decides-whether-a-query-is-safe)
- [Подавление замечаний](#silencing-findings)
- [Справочник правил](#rule-reference)
- [Настройки](#settings)
- [Живая база данных (необязательно)](#live-database-optional)
- [Команды](#commands)
- [Примеры для фреймворков](#examples-by-framework)
- [Частые вопросы и устранение неполадок](#faq-and-troubleshooting)
- [Известные ограничения](#known-limitations)
- [Разработка](#development)
- [Участие в разработке](#contributing)
- [Лицензия](#license)

<a id="highlights"></a>
## Ключевые особенности

- **Читает PHP, а не просто строки.** SQL, собранный по частям, прослеживается через переменные, `.=`, интерполяцию,
  heredoc, `sprintf()`, массивы, циклы и ветвления, а также через функции, методы и объекты того же файла.
- **SQL-инъекции с малым числом ложных срабатываний.** Ввод прослеживается от запроса клиента до текста SQL. Приведение
  типа, функция экранирования или проверка `in_array()` учитываются только для того значения, которое они защищают, и
  только там, где они его защищают.
- **52 правила** в пяти категориях: безопасность, сохранность данных, корректность, производительность и лучшие практики.
- **Замечания, с которыми можно что-то сделать.** Быстрые исправления переписывают SQL, комментарий подавляет замечания
  для одного запроса, настройка отключает правило.
- **Живая база данных по желанию.** Посмотрите первые строки `SELECT` или его план `EXPLAIN` из MySQL, MariaDB или
  PostgreSQL — всегда внутри транзакции, которая откатывается.

<a id="quick-start"></a>
## Быстрый старт

1. Установите **SQLens** и откройте папку с PHP-файлами.
2. Откройте файл `.php`. Над запросами появятся действия CodeLens, а замечания — на панели **Проблемы**.
3. Наведите курсор на запрос, чтобы увидеть его анализ. Нажмите <kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+<kbd>.</kbd> на
   замечании, чтобы открыть быстрые исправления.
4. Необязательно: подключите [базу данных](#live-database-optional), чтобы получать живые результаты.

<a id="supported-php-database-apis"></a>
## Поддерживаемые API баз данных в PHP

| API | Id | Распознаваемые вызовы |
| --- | --- | --- |
| PDO | `pdo` | `->query()`, `->prepare()`, `->exec()` |
| MySQLi | `mysqli` | `->query()`, `->prepare()`, `->real_query()`, `->multi_query()`, `->execute_query()` и функции `mysqli_*` |
| WordPress | `wordpress` | `$wpdb->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()`, `->prepare()` |
| Laravel | `laravel-db` | `DB::select()`, `insert()`, `update()`, `delete()`, `statement()`, `unprepared()`, в том числе после `DB::connection()`; `DB::raw()`, `whereRaw()`, `selectRaw()`, `orderByRaw()`, `groupByRaw()`, `havingRaw()`, `fromRaw()` |
| Doctrine | `doctrine` | `executeQuery()`, `executeStatement()`, `fetchAllAssociative()`, `fetchAssociative()`, `fetchOne()`, ..., `createQuery()`, `createNativeQuery()` |
| ezSQL | `ezsql` | `$db->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()` |
| PostgreSQL | `pgsql` | `pg_query()`, `pg_query_params()`, `pg_prepare()` и их формы `pg_send_*` |
| SQL Server | `sqlsrv` | `sqlsrv_query()`, `sqlsrv_prepare()`, `mssql_query()` |
| Oracle | `oci8` | `oci_parse()` |
| ODBC | `odbc` | `odbc_exec()`, `odbc_prepare()` |
| IBM Db2 | `db2` | `db2_exec()`, `db2_prepare()` |
| Старое расширение `mysql` | `mysql` | `mysql_query()`, `mysql_unbuffered_query()`, `mysql_db_query()` (удалены в PHP 7) |

Настройка `sqlens.frameworks` принимает эти id и отключает API, которыми вы не пользуетесь.

Запросы CodeIgniter, Yii, CakePHP, Joomla, Drupal, Moodle, phpBB, PrestaShop, Magento, Laminas, ADOdb, RedBean,
MeekroDB и SQLite3 тоже находятся, как и вызовы функций с именами вроде `db_query()` или `run_query()`. У них нет id, и
анализируются они всегда.

Учитываются также функции и методы того же файла, которые выполняют переданный им SQL: SQLens проверяет каждый их вызов,
например `$this->fetchAll("SELECT ...")` или `run($conn, "SELECT ...")`.

<a id="features"></a>
## Возможности

<a id="problems"></a>
### Проблемы

Каждое замечание — это обычная проблема VS Code, кодом которой служит имя правила, поэтому их можно фильтровать,
сортировать и переходить по ним, как по ошибкам компилятора.

<p align="center"><img src="../images/problems-panel.png" alt="Замечания SQLens на панели «Проблемы»" width="900"></p>

<a id="hover"></a>
### Подсказка при наведении

Наведите курсор на запрос, чтобы увидеть его тип, таблицы и столбцы, всё, что известно о PHP-значениях в нём, и каждое
замечание с именем правила и рекомендацией.

<p align="center"><img src="../images/hover.png" alt="Всплывающая подсказка с анализом запроса и замечаниями к нему" width="640"></p>

<a id="codelens"></a>
### CodeLens

Над каждым запросом: **Preview** (для `SELECT`), **Explain**, **Copy** и его статус: **Safe**, **Warning**, **Error** или
**Ignored**. Статус открывает полный отчёт о безопасности. Настройка `sqlens.codeLens.actions` определяет, что из этого
показывать.

<a id="quick-fixes"></a>
### Быстрые исправления

<p align="center"><img src="../images/quick-fix.png" alt="Меню быстрых исправлений: переписывание запроса, два действия игнорирования и отключение правила" width="760"></p>

- **Переписывание**: `= NULL` в `IS NULL`, удаление избыточного `DISTINCT`, `UNION` в `UNION ALL`, `COUNT(*)` в `EXISTS`.
  Оно предлагается, когда SQL — это одна простая строка, поэтому правка точна.
- **Игнорировать правило для этого запроса** или **в этом файле**: [комментарий](#silencing-findings) будет написан за
  вас.
- **Отключить правило в этой рабочей области**: добавляет его в `sqlens.disabledRules`. В появившемся после этого
  сообщении действие можно отменить.

<a id="safety-report"></a>
### Отчёт о безопасности

Нажмите на статус над запросом, чтобы получить отчёт со всем, что SQLens о нём знает.

<p align="center"><img src="../images/safety-report.png" alt="Отчёт о безопасности на панели вывода" width="820"></p>

<a id="sql-queries-and-sql-explain-plan"></a>
### SQL Queries и SQL Explain Plan

Два представления в проводнике. **SQL Queries** перечисляет запросы рабочей области по файлам, без `vendor/`,
`node_modules/`, кэшей и того, что скрывает `files.exclude`. **SQL Explain Plan** показывает результат *Explain*: план из
вашей базы данных или, если база не подключена, то, что можно прочитать из самого SQL.

<p align="center"><img src="../images/sidebar-views.png" alt="Представления SQL Queries и SQL Explain Plan в проводнике" width="560"></p>

<a id="how-sqlens-decides-whether-a-query-is-safe"></a>
## Как SQLens решает, безопасен ли запрос

Запрос без PHP-значений никогда не является инъекцией. Для каждого PHP-значения в тексте SQL SQLens смотрит, откуда оно
берётся и что с ним происходило по пути:

| PHP-значение | Как расценивается |
| --- | --- |
| Литералы, константы, варианты enum, `$wpdb->prefix`, `$wpdb->posts`, имена таблиц в свойствах вроде `$this->table` | Часть кода |
| `(int)` и `(float)`, `intval()`, `absint()`, `count()`, арифметика, `sprintf()` с `%d`, параметры с типом `int`, `float` или `bool` | Число: безопасно |
| Проверенное через `ctype_digit()`, `is_numeric()`, `in_array()` или `isset()` по фиксированному списку, `match`, `switch`, `preg_match()` с якорями, `filter_var()` с `FILTER_VALIDATE_INT` | Безопасно там, где проверка пройдена, например после `if (!ctype_digit($id)) { exit; }` |
| `implode(',', array_map('intval', $ids))` или список из `?` для `IN (...)` | Безопасно |
| `md5()`, `hash()`, `uniqid()`, `date()` | Буквы и цифры: безопасно |
| `PDO::quote()`, `pg_escape_literal()` | Безопасно: они сами добавляют кавычки |
| `real_escape_string()`, `esc_sql()`, `$db->escape()`, `addslashes()` | Безопасно только внутри кавычек SQL и только в тех базах данных, для которых эти функции предназначены: в PostgreSQL и SQLite обратная косая черта не экранирует кавычку |
| `$_GET`, `$_POST`, `$_REQUEST`, `$_COOKIE`, `$_FILES` и содержимое загруженных файлов, `php://input`, `$argv`, URL и заголовки в `$_SERVER`; объекты запроса Laravel, Symfony, PSR-7, WordPress, CodeIgniter, CakePHP, Yii, Joomla, Drupal и phpBB; параметры маршрута; параметры действий в контроллерах Yii, Zend, CakePHP и CodeIgniter 3; публичные свойства компонентов Livewire | Пользовательский ввод: **error** |
| Остальное из `$_SERVER`, `$_ENV`, `getenv()`; аргументы консольных команд; текстовые параметры методов других контроллеров | Окружение или возможный ввод: **warning** |
| `$_SESSION` | Сессия: **info** |
| Всё остальное, например значение из другого файла | Неизвестно: об инъекции не сообщается, но `WPDB_NO_PREPARE`, `LARAVEL_RAW_NO_BINDING` и подобные правила требуют привязки параметра |

```php
// ✅ нет PHP-значений
$pdo->query("SELECT id, name FROM settings WHERE active = 1");

// ✅ число
$pdo->query("SELECT name FROM users WHERE id = " . (int) $_GET['id']);

// ✅ одно из двух известных значений
$order = $_GET['order'] === 'name' ? 'name' : 'id';
$pdo->query("SELECT id, name FROM users ORDER BY $order");

// ✅ экранировано и стоит в кавычках
$name = $mysqli->real_escape_string($_POST['name']);
$mysqli->query("SELECT id FROM users WHERE name = '$name'");

// ❌ SQL_INJECTION: без кавычек экранирование не помогает (1 OR 1=1)
$id = $mysqli->real_escape_string($_GET['id']);
$mysqli->query("SELECT name FROM users WHERE id = $id");

// ❌ SQL_INJECTION: prepare() не помогает, когда значение уже в тексте
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = " . $_GET['id']);

// ❌ SQL_INJECTION: ввод приходит через функцию
function searchTerm(): string {
    return trim($_GET['q']);
}
$pdo->query("SELECT id FROM products WHERE name LIKE '%" . searchTerm() . "%'");
```

Отметки относятся только к инъекциям. У других правил всё равно могут быть замечания к той же строке.

<a id="silencing-findings"></a>
## Подавление замечаний

У каждого замечания видно имя правила: во всплывающей подсказке, на панели «Проблемы» и в отчёте о безопасности. Быстрые
исправления пишут эти комментарии за вас.

```php
// sqlens-ignore-next-line SELECT_STAR
$rows = $pdo->query("SELECT * FROM settings");

// sqlens-ignore-next-line SELECT_STAR, LIMIT_NO_ORDER_BY -- подойдут любые десять строк
$sample = $pdo->query("SELECT * FROM logs LIMIT 10");

$pdo->query("SELECT * FROM cache"); // sqlens-ignore-line SELECT_STAR

/* sqlens-ignore-file N_PLUS_ONE */
```

- `sqlens-ignore-next-line` относится к запросу, который начинается на следующей строке кода, `sqlens-ignore-line` — к
  запросу на той же строке, `sqlens-ignore-file` — ко всему файлу.
- Они работают в комментариях `//`, `#` и `/* */`, в начале комментария.
- Имена правил разделяются запятыми или пробелами. Если имя не указано, подавляются все правила.
- Причина пишется после ` -- `. Любой другой текст читается как имя правила, поэтому опечатка ничего не подавляет.
- Над запросом с подавленными замечаниями уровня error или warning показывается **Ignored**, а не **Safe**.

Чтобы отключить правило везде, добавьте его в `sqlens.disabledRules`. **SQLens: Enable All Rules** очищает этот список.

```jsonc
{
  "sqlens.disabledRules": ["SELECT_STAR", "SUGGEST_PREPARED_STMT"],
  "sqlens.frameworks": ["pdo", "mysqli"]
}
```

Настройки применяются сразу, без перезагрузки.

<a id="rule-reference"></a>
## Справочник правил

Указан самый высокий уровень серьёзности, с которым сообщает правило.

<a id="security"></a>
### Безопасность

| Правило | Уровень | Что находит |
| --- | --- | --- |
| `SQL_INJECTION` | error | Пользовательский ввод в тексте SQL: error для данных запроса клиента, warning для значений окружения, info для данных сессии |
| `SPRINTF_TAINT` | warning | `sprintf()` подставляет в SQL значение неизвестного происхождения через `%s` |
| `WPDB_NO_PREPARE` | warning | Запрос `$wpdb` со значениями неизвестного происхождения без `$wpdb->prepare()` |
| `LARAVEL_RAW_NO_BINDING` | warning | Raw-выражение со значениями неизвестного происхождения без привязки параметров |
| `EZSQL_NO_ESCAPE` | warning | Запрос ezSQL со значениями неизвестного происхождения без `$db->escape()` |
| `DEPRECATED_MYSQL` | error | Функции `mysql_*`, удалённые в PHP 7 |
| `STACKED_QUERIES` | error | Несколько инструкций в одной строке |
| `FILE_OPERATION` | error | `LOAD_FILE()`, `INTO OUTFILE`, `INTO DUMPFILE` |
| `DDL_IN_APP` | error | `GRANT` или `REVOKE` в коде приложения |
| `TIMING_ATTACK` | error | `SLEEP()` или `BENCHMARK()` |
| `HARDCODED_CREDENTIALS` | error | Пароль, токен или ключ API, записанный прямо в SQL |
| `PLAINTEXT_PASSWORD` | warning | Пароль сравнивается в SQL, а не через `password_verify()` |
| `INFO_SCHEMA_ACCESS` | warning | Запросы к `information_schema` |

<a id="data-safety"></a>
### Сохранность данных

| Правило | Уровень | Что находит |
| --- | --- | --- |
| `UPDATE_NO_WHERE` | error | `UPDATE` без `WHERE`; warning, когда условие всегда истинно или приходит из PHP |
| `DELETE_NO_WHERE` | error | `DELETE` без `WHERE`, с теми же исключениями |
| `DESTRUCTIVE_DDL` | error | `DROP TABLE`, `DROP DATABASE`, `TRUNCATE` |
| `ALTER_DROP_COLUMN` | error | `ALTER TABLE ... DROP COLUMN` |
| `RENAME_TABLE` | warning | `RENAME TABLE`, `ALTER TABLE ... RENAME TO` |
| `INSERT_NO_COLUMNS` | warning | `INSERT INTO t VALUES (...)` без списка столбцов |
| `REPLACE_STATEMENT` | warning | `REPLACE INTO`, который удаляет строки перед вставкой |
| `ERROR_DISCLOSURE` | warning | Ошибка базы данных, которую видит посетитель, как в `die(mysqli_error($db))` |

<a id="correctness"></a>
### Корректность

| Правило | Уровень | Что находит |
| --- | --- | --- |
| `NULL_COMPARISON` | error | `= NULL`, `!= NULL`, `<> NULL`, которые никогда не бывают истинными |
| `GROUP_BY_NON_AGGREGATED` | warning | Выбранные столбцы, которые не сгруппированы, не агрегированы и не определяются сгруппированным ключом |
| `HAVING_NO_GROUP_BY` | warning | `HAVING` без `GROUP BY` или агрегатной функции |
| `MIXED_AND_OR_PRECEDENCE` | warning | `AND` и `OR` вперемешку без скобок |
| `AMBIGUOUS_COLUMN` | info | `id`, `name`, `status`, ... без имени таблицы в соединении |
| `BETWEEN_DATETIME` | info | `BETWEEN '2026-01-01' AND '2026-01-31'`, который упускает большую часть последнего дня |
| `CASE_NO_ELSE` | info | `CASE` без `ELSE`, который даёт `NULL` |
| `COUNT_COLUMN_SEMANTICS` | info | `COUNT(column)`, который пропускает `NULL` |
| `LIMIT_NO_ORDER_BY` | info | `LIMIT` без `ORDER BY`, если только условие и так не находит одну строку |
| `NOT_IN_NULLABLE` | info | `NOT IN (SELECT ...)`, который ничего не находит, если в списке есть `NULL` |
| `REDUNDANT_DISTINCT` | info | `DISTINCT` для строк, которые `GROUP BY` уже делает уникальными |

<a id="performance"></a>
### Производительность

| Правило | Уровень | Что находит |
| --- | --- | --- |
| `SELECT_STAR` | warning | `SELECT *` |
| `N_PLUS_ONE` | warning | Запрос в цикле |
| `ORDER_BY_RAND` | warning | `ORDER BY RAND()` |
| `LEADING_WILDCARD` | warning | `LIKE '%...'`, который не может использовать индекс |
| `FUNCTION_ON_COLUMN` | warning | `WHERE DATE(col) = ...`, который не может использовать индекс |
| `LARGE_OFFSET` | warning | `OFFSET` от 1000 и больше |
| `CARTESIAN_JOIN` | warning | `FROM a, b` без `WHERE` |
| `CORRELATED_SUBQUERY` | warning | Подзапрос, который выполняется заново для каждой строки внешнего запроса |
| `OR_EXPLOSION` | warning | Три и более `OR` |
| `EZSQL_CACHE_BYPASS` | warning | `RAND()` или `NOW()` с ezSQL, кэш которого продолжает повторять первый результат |
| `COUNT_FOR_EXISTS` | info | `COUNT(*)`, который только сравнивается с 0 |
| `OLD_STYLE_JOIN` | info | `FROM a, b` с условием соединения в `WHERE` |
| `UNION_VS_UNION_ALL` | info | `UNION` там, где может хватить `UNION ALL` |

<a id="best-practice"></a>
### Лучшие практики

| Правило | Уровень | Что находит |
| --- | --- | --- |
| `SELECT_FOR_UPDATE_NO_TX` | warning | `FOR UPDATE` или `LOCK IN SHARE MODE` без окружающей транзакции |
| `EZSQL_ERROR_SUPPRESSION` | warning | `$db->hide_errors()` |
| `EZSQL_DEPRECATED_METHOD` | warning | `$db->debug()` или `$db->vardump()`, оставленные в коде |
| `SUGGEST_PREPARED_STMT` | info | PHP-значения в тексте SQL без привязки, когда о них не сообщает ни одно правило безопасности |
| `SUGGEST_EXPLICIT_COLUMNS` | info | `SELECT *` в подзапросе |
| `SUGGEST_KEYSET_PAGINATION` | info | `OFFSET` от 100 до 999 |
| `SUGGEST_CTE` | info | Подзапросы, вложенные на два уровня или глубже |

<a id="settings"></a>
## Настройки

| Настройка | По умолчанию | Описание |
| --- | --- | --- |
| `sqlens.enable` | `true` | Включает или выключает SQLens |
| `sqlens.disabledRules` | `[]` | Правила, о которых никогда не сообщается |
| `sqlens.frameworks` | все | [API](#supported-php-database-apis), которые анализируются |
| `sqlens.codeLens.enabled` | `true` | Показывает действия над запросами |
| `sqlens.codeLens.actions` | все четыре | Какие именно: `preview`, `explain`, `copy`, `safety` |
| `sqlens.workspaceScan.exclude` | `vendor`, `node_modules`, `storage`, `cache` | Папки, которые *SQL Queries* пропускает (glob-шаблоны) |
| `sqlens.workspaceScan.maxFiles` | `2000` | Максимальное число PHP-файлов, которые читает *SQL Queries* |
| `sqlens.preview.enabled` | `false` | Разрешает *Preview* и *Explain* обращаться к базе данных |
| `sqlens.preview.rowLimit` | `5` | Число строк предпросмотра (от 1 до 100) |
| `sqlens.preview.timeoutMs` | `2000` | Ограничение времени запроса в миллисекундах (от 500 до 10000) |
| `sqlens.preview.allowNonSelect` | `false` | Разрешает `EXPLAIN` для `INSERT`, `UPDATE` и `DELETE`; сами они не выполняются |
| `sqlens.schema.driver` | `mysql` | `mysql` (также для MariaDB) или `postgresql` |
| `sqlens.schema.host` | `127.0.0.1` | Сервер |
| `sqlens.schema.port` | 3306 или 5432 | Порт; значение по умолчанию зависит от драйвера |
| `sqlens.schema.database` | `app_db` | База данных |
| `sqlens.schema.user` | `readonly` | Пользователь; у него должно быть только право на чтение |
| `sqlens.schema.password` | `""` | Пароль открытым текстом. Лучше: **SQLens: Set Database Password** |
| `sqlens.schema.ssl` | `disable` | `disable`, `require` (с шифрованием) или `verify` (с шифрованием, и сертификат должен быть действителен для сервера) |
| `sqlens.schema.sslCaFile` | `""` | PEM-файл с сертификатом CA для `verify` |

<a id="live-database-optional"></a>
## Живая база данных (необязательно)

SQLens ни к чему не подключается, пока вы сами об этом не попросите:

1. Заполните `sqlens.schema.*` и установите `sqlens.preview.enabled` в `true`.
2. Выполните **SQLens: Set Database Password**. Пароль хранится в защищённом хранилище VS Code (в связке ключей вашей
   системы), отдельно для каждого сервера и пользователя, а не в `settings.json`.
3. Нажмите **Preview** или **Explain** над запросом. Для плейсхолдеров и переменных PHP SQLens запросит значение.

Что защищает ваши данные:

- **Только чтение.** Preview выполняет один-единственный `SELECT`. Инструкции, которые изменяют данные, блокируют строки,
  пишут файлы или вызывают функции с побочными эффектами, отклоняются, как и несколько инструкций в одной строке.
- **`EXPLAIN` без `ANALYZE`**: он строит план инструкции, но никогда её не выполняет.
- **Всегда откат.** Оба действия выполняются в транзакции, которая откатывается; для `SELECT` она к тому же только для
  чтения.
- **Значения передаются через привязку параметров** и никогда не вписываются в текст SQL. Имена таблиц и столбцов,
  приходящие из PHP, привязать нельзя, поэтому такие запросы отклоняются.
- **Ограничения.** Не более `rowLimit` строк, лимит времени, по истечении которого запрос прерывается и на сервере, и не
  более 32 МБ результатов.
- **Проект не может подключиться сам по себе.** В ограниченном режиме живого доступа нет. В доверенной рабочей области
  SQLens спрашивает разрешение перед подключением, если настройки проекта включили живой доступ или выбрали сервер для
  вашего пароля.

Всё равно используйте пользователя базы данных с правами только на чтение. Эти проверки дополняют права доступа в вашей
базе данных, а не заменяют их: функция, которую кто-то определил в вашей базе, может делать всё, что разрешено делать её
владельцу.

<a id="commands"></a>
## Команды

| Команда | Что делает |
| --- | --- |
| `SQLens: Refresh Queries` | Заново анализирует открытые файлы и заново читает рабочую область |
| `SQLens: Enable All Rules` | Очищает `sqlens.disabledRules` |
| `SQLens: Set Database Password` | Сохраняет пароль для текущих сервера и пользователя |
| `SQLens: Clear Database Password` | Удаляет этот пароль и предлагает удалить пароли других серверов |

*Preview*, *Explain*, *Copy* и отчёт о безопасности запускаются из CodeLens или всплывающей подсказки запроса.

<a id="examples-by-framework"></a>
## Примеры для фреймворков

<details>
<summary><b>PDO</b></summary>

```php
// ✅ подготовленный запрос
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = ?");
$stmt->execute([$_GET['id']]);

// ✅ заключено в кавычки
$pdo->query("SELECT id FROM users WHERE email = " . $pdo->quote($_POST['email']));

// ❌ SQL_INJECTION
$pdo->query("SELECT id FROM users WHERE name = '" . $_POST['name'] . "'");
```
</details>

<details>
<summary><b>MySQLi</b></summary>

```php
// ✅ подготовленный запрос
$stmt = $mysqli->prepare("SELECT name FROM users WHERE id = ?");
$stmt->bind_param("i", $_GET['id']);

// ✅ список чисел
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
// ✅ подготовленный запрос
$wpdb->get_results($wpdb->prepare(
    "SELECT ID FROM {$wpdb->posts} WHERE post_status = %s AND post_author = %d",
    $_GET['status'],
    $_GET['author']
));

// ✅ из PHP-значений только имя таблицы: prepare() не нужен
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = 'publish'");

// ❌ SQL_INJECTION
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '" . $_GET['status'] . "'");

// ❌ WPDB_NO_PREPARE: неизвестно, откуда берётся $status
function by_status($wpdb, $status) {
    return $wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '$status'");
}
```
</details>

<details>
<summary><b>Laravel</b></summary>

```php
// ✅ привязка параметров
DB::select('SELECT id, name FROM users WHERE email = ?', [$request->input('email')]);
Product::whereRaw('price > ?', [$request->input('price')])->get();

// ✅ raw-выражение без PHP-значений
DB::table('orders')->select(DB::raw('COUNT(*) AS total'));

// ❌ SQL_INJECTION
Product::orderByRaw($request->input('sort'))->get();
```
</details>

<details>
<summary><b>Doctrine</b></summary>

```php
// ✅ параметры
$conn->executeQuery('SELECT id, email FROM users WHERE id = ?', [$_GET['id']]);
$em->createQuery('SELECT u FROM App\Entity\User u WHERE u.id = :id')->setParameter('id', $_GET['id']);

// ❌ SQL_INJECTION
$conn->fetchAllAssociative("SELECT id FROM users WHERE email = '" . $_GET['email'] . "'");
```
</details>

<details>
<summary><b>ezSQL</b></summary>

```php
// ✅ экранировано и стоит в кавычках
$search = $db->escape($_GET['search']);
$db->get_results("SELECT id, name FROM users WHERE name = '$search'");

// ❌ SQL_INJECTION
$db->get_results("SELECT id, name FROM users WHERE email = '" . $_POST['email'] . "'");

// ❌ EZSQL_ERROR_SUPPRESSION
$db->hide_errors();
```
</details>

<a id="faq-and-troubleshooting"></a>
## Частые вопросы и устранение неполадок

**SQLens сообщает о запросе, но я знаю, что он безопасен.**
Всплывающая подсказка показывает правило и значение. Если проверка находится в другом файле, SQLens её не видит:
поставьте `// sqlens-ignore-next-line RULE_NAME -- причина` над запросом или воспользуйтесь быстрым исправлением. Если
проверка находится в том же файле, откройте, пожалуйста, issue с коротким примером.

**В старом проекте слишком много замечаний.**
Начните с замечаний уровня error. Правила, которые вас не интересуют, добавьте в `sqlens.disabledRules`, а в начало
сгенерированных файлов — `/* sqlens-ignore-file RULE_NAME */`.

**Preview отклоняет мой запрос.**
В сообщении сказано почему. Обычные причины — имя таблицы или столбца, приходящее из PHP (`ORDER BY $column`), и
PHP-значение внутри более длинного текста (`'%$term%'`): ни то ни другое нельзя передать параметром. Скопируйте запрос,
подставьте значение и выполните его в своём клиенте базы данных.

**В представлении SQL Queries нет какого-то файла.**
Оно читает файлы `.php`, `.phtml` и `.inc`, не больше `sqlens.workspaceScan.maxFiles`, без папок из
`sqlens.workspaceScan.exclude` и того, что скрывает `files.exclude`. Остальные функции работают в любом PHP-файле,
который вы откроете.

**Отправляет ли SQLens мой код куда-нибудь?**
Нет. Телеметрии нет, а анализ выполняется на вашем компьютере. Единственное соединение — с базой данных, которую вы сами
настроили.

<a id="known-limitations"></a>
## Известные ограничения

- SQLens рассматривает по одному файлу за раз. Что возвращает функция, класс или подключаемый файл, неизвестно, если они
  определены где-то в другом месте.
- Конструкторы запросов (`where()` в Eloquent, QueryBuilder в Doctrine) не анализируются, за исключением их
  raw-выражений.
- Правила читают текст SQL. О ваших таблицах они ничего не знают, поэтому совет насчёт индексов — это предположение,
  которое можно подтвердить с помощью `EXPLAIN`.
- Лучше всего правила знают синтаксис MySQL, затем PostgreSQL. Особый синтаксис других баз данных может быть упущен.

<a id="development"></a>
## Разработка

Нужны Node.js 24 (подойдёт и 22.22 или новее) и VS Code 1.103 или новее.

```bash
git clone https://github.com/aliyilmazco/sqlens.git
cd sqlens
npm install
npm run compile      # типы, линтинг, сборка
npm run watch        # пересборка после каждого изменения
npm test             # все тесты, внутри VS Code
```

Нажмите <kbd>F5</kbd> в VS Code, чтобы опробовать свои изменения во втором окне. В `test-project/` лежат PHP-файлы с
безопасными и небезопасными запросами.

```text
src/
├── extension.ts           активация, команды, настройки, события
├── analysis/
│   ├── phpParse.ts        разбирает PHP, который сейчас редактируется
│   ├── phpAst.ts          находит вызовы, выполняющие SQL
│   ├── core*.ts           поток данных: какие значения попадают в текст SQL
│   ├── suppression.ts     комментарии sqlens-ignore
│   └── rules/             правила по категориям
├── providers/             проблемы, hover, CodeLens, быстрые исправления, SQL Queries
├── ui/                    SQL Explain Plan
└── db/                    живая база данных: проверки, параметры, TLS, драйверы
```

<a id="contributing"></a>
## Участие в разработке

Мы рады вашему участию, см. [CONTRIBUTING.md](../../CONTRIBUTING.md). Больше всего помогают сообщения о ложных
срабатываниях и пропущенных инъекциях: достаточно нескольких строк PHP.

<a id="license"></a>
## Лицензия

[MIT](../../LICENSE)

SQLens использует [php-parser](https://github.com/glayzzle/php-parser) для чтения PHP, а также
[mysql2](https://github.com/sidorares/node-mysql2) и [node-postgres](https://github.com/brianc/node-postgres) для работы
с базами данных.
