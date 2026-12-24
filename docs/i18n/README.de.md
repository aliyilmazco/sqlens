<p align="center">
  <img src="../../images/icon.png" alt="SQLens-Logo" width="96" height="96">
</p>

<h1 align="center">SQLens</h1>

<p align="center">
  <b>Findet SQL-Injection, Datenverlust- und Performance-Probleme im SQL Ihres PHP-Codes, schon während Sie tippen.</b>
</p>

<p align="center">
  <a href="../../LICENSE"><img alt="Lizenz: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="VS Code 1.103+" src="https://img.shields.io/badge/VS%20Code-1.103%2B-007ACC.svg">
  <img alt="PHP" src="https://img.shields.io/badge/PHP-PDO%20%7C%20MySQLi%20%7C%20WordPress%20%7C%20Laravel%20%7C%20Doctrine%20%7C%20ezSQL-777BB4.svg">
  <img alt="Die Analyse läuft lokal" src="https://img.shields.io/badge/analysis-100%25%20local-2ea44f.svg">
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <a href="README.tr.md">Türkçe</a> ·
  <a href="README.es.md">Español</a> ·
  <b>Deutsch</b> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center"><i>Dies ist eine Übersetzung. Bei Abweichungen ist das <a href="../../README.md">englische README</a> maßgeblich.</i></p>

<p align="center">
  <img src="../images/editor-overview.png" alt="SQLens im Editor: CodeLens-Aktionen über jeder Abfrage und Wellenlinien unter riskanten Abfragen" width="900">
</p>

SQLens parst Ihre PHP-Dateien, findet das SQL, das an eine Datenbank-API übergeben wird, und prüft es mit 52 Regeln, von
SQL-Injection bis `UPDATE` ohne `WHERE`. Alles läuft lokal in VS Code. Eine Datenbankverbindung ist optional und wird nur
genutzt, wenn Sie eine Live-Vorschau oder ein `EXPLAIN` anfordern.

<a id="contents"></a>
## Inhalt

- [Highlights](#highlights)
- [Schnellstart](#quick-start)
- [Unterstützte PHP-Datenbank-APIs](#supported-php-database-apis)
- [Funktionen](#features)
- [Wie SQLens entscheidet, ob eine Abfrage sicher ist](#how-sqlens-decides-whether-a-query-is-safe)
- [Befunde unterdrücken](#silencing-findings)
- [Regelreferenz](#rule-reference)
- [Einstellungen](#settings)
- [Live-Datenbank (optional)](#live-database-optional)
- [Befehle](#commands)
- [Beispiele nach Framework](#examples-by-framework)
- [FAQ und Fehlerbehebung](#faq-and-troubleshooting)
- [Bekannte Einschränkungen](#known-limitations)
- [Entwicklung](#development)
- [Mitwirken](#contributing)
- [Lizenz](#license)

<a id="highlights"></a>
## Highlights

- **Liest PHP, nicht nur Strings.** SQL, das aus Teilen zusammengesetzt wird, wird durch Variablen, `.=`,
  Interpolation, Heredoc, `sprintf()`, Arrays, Schleifen und Verzweigungen verfolgt, ebenso durch die Funktionen,
  Methoden und Objekte derselben Datei.
- **SQL-Injection mit wenigen Fehlalarmen.** Eingaben werden vom Request bis in den SQL-Text verfolgt. Ein Cast, eine
  Escape-Funktion oder eine `in_array()`-Prüfung zählt nur für den Wert, den sie schützt, und nur dort, wo sie ihn
  schützt.
- **52 Regeln** in fünf Kategorien: Sicherheit, Datensicherheit, Korrektheit, Performance und Best Practice.
- **Befunde, mit denen Sie etwas anfangen können.** Schnelle Problembehebungen schreiben das SQL um, ein Kommentar
  unterdrückt die Befunde einer Abfrage, eine Einstellung schaltet eine Regel ab.
- **Optionale Live-Datenbank.** Sehen Sie sich die ersten Zeilen eines `SELECT` als Vorschau an oder seinen
  `EXPLAIN`-Plan aus MySQL, MariaDB oder PostgreSQL, immer in einer Transaktion, die zurückgerollt wird.

<a id="quick-start"></a>
## Schnellstart

1. Installieren Sie **SQLens** und öffnen Sie einen Ordner mit PHP-Dateien.
2. Öffnen Sie eine `.php`-Datei. Über den Abfragen erscheinen CodeLens-Aktionen, die Befunde stehen im Bereich
   **Probleme**.
3. Bewegen Sie den Mauszeiger über eine Abfrage, um ihre Analyse zu sehen. Drücken Sie auf einem Befund
   <kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+<kbd>.</kbd>, um die schnellen Problembehebungen zu öffnen.
4. Optional: Verbinden Sie eine [Datenbank](#live-database-optional), um Live-Ergebnisse zu erhalten.

<a id="supported-php-database-apis"></a>
## Unterstützte PHP-Datenbank-APIs

| API | Id | Erkannte Aufrufe |
| --- | --- | --- |
| PDO | `pdo` | `->query()`, `->prepare()`, `->exec()` |
| MySQLi | `mysqli` | `->query()`, `->prepare()`, `->real_query()`, `->multi_query()`, `->execute_query()` und die `mysqli_*`-Funktionen |
| WordPress | `wordpress` | `$wpdb->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()`, `->prepare()` |
| Laravel | `laravel-db` | `DB::select()`, `insert()`, `update()`, `delete()`, `statement()`, `unprepared()`, auch nach `DB::connection()`; `DB::raw()`, `whereRaw()`, `selectRaw()`, `orderByRaw()`, `groupByRaw()`, `havingRaw()`, `fromRaw()` |
| Doctrine | `doctrine` | `executeQuery()`, `executeStatement()`, `fetchAllAssociative()`, `fetchAssociative()`, `fetchOne()`, ..., `createQuery()`, `createNativeQuery()` |
| ezSQL | `ezsql` | `$db->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()` |
| PostgreSQL | `pgsql` | `pg_query()`, `pg_query_params()`, `pg_prepare()` und deren `pg_send_*`-Varianten |
| SQL Server | `sqlsrv` | `sqlsrv_query()`, `sqlsrv_prepare()`, `mssql_query()` |
| Oracle | `oci8` | `oci_parse()` |
| ODBC | `odbc` | `odbc_exec()`, `odbc_prepare()` |
| IBM Db2 | `db2` | `db2_exec()`, `db2_prepare()` |
| Alte Erweiterung `mysql` | `mysql` | `mysql_query()`, `mysql_unbuffered_query()`, `mysql_db_query()` (in PHP 7 entfernt) |

Die Einstellung `sqlens.frameworks` nimmt diese Ids entgegen und schaltet die APIs ab, die Sie nicht verwenden.

Abfragen von CodeIgniter, Yii, CakePHP, Joomla, Drupal, Moodle, phpBB, PrestaShop, Magento, Laminas, ADOdb, RedBean,
MeekroDB und SQLite3 werden ebenfalls gefunden, ebenso Aufrufe von Funktionen mit Namen wie `db_query()` oder
`run_query()`. Sie haben keine Id und werden immer analysiert.

Auch eine Funktion oder Methode derselben Datei, die das ihr übergebene SQL ausführt, wird erkannt: SQLens prüft jeden
ihrer Aufrufe, zum Beispiel `$this->fetchAll("SELECT ...")` oder `run($conn, "SELECT ...")`.

<a id="features"></a>
## Funktionen

<a id="problems"></a>
### Probleme

Jeder Befund ist ein normales Problem in VS Code mit dem Regelnamen als Code, sodass Sie die Befunde wie Compilerfehler
filtern, sortieren und durchgehen können.

<p align="center"><img src="../images/problems-panel.png" alt="SQLens-Befunde im Bereich Probleme" width="900"></p>

<a id="hover"></a>
### Hover

Bewegen Sie den Mauszeiger über eine Abfrage, um ihren Typ, ihre Tabellen und Spalten, das Wissen über die PHP-Werte
darin und jeden Befund mit Regelnamen und Vorschlag zu sehen.

<p align="center"><img src="../images/hover.png" alt="Hover mit der Analyse einer Abfrage und ihren Befunden" width="640"></p>

<a id="codelens"></a>
### CodeLens

Über jeder Abfrage: **Preview** (bei `SELECT`), **Explain**, **Copy** und ihr Status: **Safe**, **Warning**, **Error**
oder **Ignored**. Der Status öffnet den vollständigen Sicherheitsbericht. `sqlens.codeLens.actions` legt fest, welche
davon angezeigt werden.

<a id="quick-fixes"></a>
### Schnelle Problembehebungen

<p align="center"><img src="../images/quick-fix.png" alt="Menü der schnellen Problembehebung mit einer Umschreibung, zwei Aktionen zum Ignorieren und einer Aktion, die die Regel abschaltet" width="760"></p>

- **Umschreibungen**: `= NULL` zu `IS NULL`, Entfernen eines überflüssigen `DISTINCT`, `UNION` zu `UNION ALL`,
  `COUNT(*)` zu `EXISTS`. Sie werden angeboten, wenn das SQL ein einzelner einfacher String ist, sodass die Änderung
  exakt ist.
- **Die Regel für diese Abfrage** oder **in dieser Datei ignorieren**: schreibt den [Kommentar](#silencing-findings)
  für Sie.
- **Die Regel in diesem Arbeitsbereich deaktivieren**: trägt sie in `sqlens.disabledRules` ein. Die Meldung, die
  danach erscheint, kann das rückgängig machen.

<a id="safety-report"></a>
### Sicherheitsbericht

Klicken Sie auf den Status über einer Abfrage, um einen Bericht mit allem zu erhalten, was SQLens über sie weiß.

<p align="center"><img src="../images/safety-report.png" alt="Sicherheitsbericht im Ausgabebereich" width="820"></p>

<a id="sql-queries-and-sql-explain-plan"></a>
### SQL Queries und SQL Explain Plan

Zwei Ansichten im Explorer. **SQL Queries** listet die Abfragen des Arbeitsbereichs nach Dateien auf, ohne `vendor/`,
`node_modules/`, Caches und das, was `files.exclude` ausblendet. **SQL Explain Plan** zeigt das Ergebnis von *Explain*:
den Plan aus Ihrer Datenbank oder, wenn keine Datenbank verbunden ist, das, was sich aus dem SQL ablesen lässt.

<p align="center"><img src="../images/sidebar-views.png" alt="Die Ansichten SQL Queries und SQL Explain Plan im Explorer" width="560"></p>

<a id="how-sqlens-decides-whether-a-query-is-safe"></a>
## Wie SQLens entscheidet, ob eine Abfrage sicher ist

Eine Abfrage ohne PHP-Werte ist nie eine Injection. Bei jedem PHP-Wert im SQL-Text prüft SQLens, woher er kommt und was
unterwegs mit ihm geschehen ist:

| PHP-Wert | Behandelt als |
| --- | --- |
| Literale, Konstanten, Enum-Cases, `$wpdb->prefix`, `$wpdb->posts`, Tabellennamen in Eigenschaften wie `$this->table` | Teil des Codes |
| `(int)` und `(float)`, `intval()`, `absint()`, `count()`, Arithmetik, `sprintf()` mit `%d`, Parameter vom Typ `int`, `float` oder `bool` | Eine Zahl: sicher |
| Geprüft mit `ctype_digit()`, `is_numeric()`, `in_array()` oder `isset()` gegen eine feste Liste, `match`, `switch`, ein verankertes `preg_match()`, `filter_var()` mit `FILTER_VALIDATE_INT` | Sicher dort, wo die Prüfung bestanden ist, zum Beispiel nach `if (!ctype_digit($id)) { exit; }` |
| `implode(',', array_map('intval', $ids))` oder eine Liste von `?` für `IN (...)` | Sicher |
| `md5()`, `hash()`, `uniqid()`, `date()` | Buchstaben und Ziffern: sicher |
| `PDO::quote()`, `pg_escape_literal()` | Sicher: Sie setzen die Anführungszeichen selbst |
| `real_escape_string()`, `esc_sql()`, `$db->escape()`, `addslashes()` | Sicher nur zwischen SQL-Anführungszeichen und nur in den Datenbanken, für die sie gedacht sind: In PostgreSQL und SQLite maskiert ein Backslash kein Anführungszeichen |
| `$_GET`, `$_POST`, `$_REQUEST`, `$_COOKIE`, `$_FILES` und der Inhalt hochgeladener Dateien, `php://input`, `$argv`, URL und Header in `$_SERVER`; Request-Objekte von Laravel, Symfony, PSR-7, WordPress, CodeIgniter, CakePHP, Yii, Joomla, Drupal und phpBB; Routenparameter; Parameter der Aktionen in Controllern von Yii, Zend, CakePHP und CodeIgniter 3; öffentliche Eigenschaften von Livewire-Komponenten | Benutzereingabe: **error** |
| Der Rest von `$_SERVER`, `$_ENV`, `getenv()`; Argumente von Konsolenbefehlen; Textparameter der Methoden anderer Controller | Umgebung oder mögliche Eingabe: **warning** |
| `$_SESSION` | Session: **info** |
| Alles andere, etwa ein Wert aus einer anderen Datei | Unbekannt: Es wird keine Injection gemeldet, aber `WPDB_NO_PREPARE`, `LARAVEL_RAW_NO_BINDING` und ähnliche Regeln verlangen ein Binding |

```php
// ✅ keine PHP-Werte
$pdo->query("SELECT id, name FROM settings WHERE active = 1");

// ✅ eine Zahl
$pdo->query("SELECT name FROM users WHERE id = " . (int) $_GET['id']);

// ✅ einer von zwei bekannten Werten
$order = $_GET['order'] === 'name' ? 'name' : 'id';
$pdo->query("SELECT id, name FROM users ORDER BY $order");

// ✅ escaped, zwischen Anführungszeichen
$name = $mysqli->real_escape_string($_POST['name']);
$mysqli->query("SELECT id FROM users WHERE name = '$name'");

// ❌ SQL_INJECTION: Escaping hilft ohne Anführungszeichen nicht (1 OR 1=1)
$id = $mysqli->real_escape_string($_GET['id']);
$mysqli->query("SELECT name FROM users WHERE id = $id");

// ❌ SQL_INJECTION: prepare() hilft nicht, wenn der Wert schon im Text steht
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = " . $_GET['id']);

// ❌ SQL_INJECTION: Die Eingabe kommt über eine Funktion herein
function searchTerm(): string {
    return trim($_GET['q']);
}
$pdo->query("SELECT id FROM products WHERE name LIKE '%" . searchTerm() . "%'");
```

Die Markierungen beziehen sich nur auf Injection. Andere Regeln können zur selben Zeile trotzdem etwas melden.

<a id="silencing-findings"></a>
## Befunde unterdrücken

Jeder Befund zeigt seinen Regelnamen: im Hover, im Bereich Probleme und im Sicherheitsbericht. Die schnellen
Problembehebungen schreiben diese Kommentare für Sie.

```php
// sqlens-ignore-next-line SELECT_STAR
$rows = $pdo->query("SELECT * FROM settings");

// sqlens-ignore-next-line SELECT_STAR, LIMIT_NO_ORDER_BY -- zehn beliebige Zeilen reichen
$sample = $pdo->query("SELECT * FROM logs LIMIT 10");

$pdo->query("SELECT * FROM cache"); // sqlens-ignore-line SELECT_STAR

/* sqlens-ignore-file N_PLUS_ONE */
```

- `sqlens-ignore-next-line` gilt für die Abfrage, die in der nächsten Codezeile beginnt, `sqlens-ignore-line` für die
  Abfrage in derselben Zeile, `sqlens-ignore-file` für die ganze Datei.
- Sie funktionieren in `//`-, `#`- und `/* */`-Kommentaren, am Anfang des Kommentars.
- Regelnamen werden durch Kommas oder Leerzeichen getrennt. Ohne Namen werden alle Regeln unterdrückt.
- Eine Begründung steht nach ` -- `. Anderer Text wird als Regelname gelesen, daher unterdrückt ein Tippfehler nichts.
- Über einer Abfrage mit unterdrückten error- oder warning-Befunden steht **Ignored**, nicht **Safe**.

Um eine Regel überall abzuschalten, tragen Sie sie in `sqlens.disabledRules` ein. **SQLens: Enable All Rules** leert
diese Liste.

```jsonc
{
  "sqlens.disabledRules": ["SELECT_STAR", "SUGGEST_PREPARED_STMT"],
  "sqlens.frameworks": ["pdo", "mysqli"]
}
```

Einstellungen wirken sofort, ohne Neuladen.

<a id="rule-reference"></a>
## Regelreferenz

Als Schweregrad ist der höchste angegeben, den eine Regel meldet.

<a id="security"></a>
### Sicherheit

| Regel | Schweregrad | Was sie findet |
| --- | --- | --- |
| `SQL_INJECTION` | error | Benutzereingaben im SQL-Text: error bei Request-Daten, warning bei Umgebungswerten, info bei Session-Daten |
| `SPRINTF_TAINT` | warning | `sprintf()` setzt mit `%s` einen Wert unbekannter Herkunft in das SQL ein |
| `WPDB_NO_PREPARE` | warning | Eine `$wpdb`-Abfrage mit Werten unbekannter Herkunft, ohne `$wpdb->prepare()` |
| `LARAVEL_RAW_NO_BINDING` | warning | Ein Raw-Ausdruck mit Werten unbekannter Herkunft, ohne Bindings |
| `EZSQL_NO_ESCAPE` | warning | Eine ezSQL-Abfrage mit Werten unbekannter Herkunft, ohne `$db->escape()` |
| `DEPRECATED_MYSQL` | error | `mysql_*`-Funktionen, in PHP 7 entfernt |
| `STACKED_QUERIES` | error | Mehrere Anweisungen in einem String |
| `FILE_OPERATION` | error | `LOAD_FILE()`, `INTO OUTFILE`, `INTO DUMPFILE` |
| `DDL_IN_APP` | error | `GRANT` oder `REVOKE` im Anwendungscode |
| `TIMING_ATTACK` | error | `SLEEP()` oder `BENCHMARK()` |
| `HARDCODED_CREDENTIALS` | error | Ein Passwort, Token oder API-Schlüssel, der direkt im SQL steht |
| `PLAINTEXT_PASSWORD` | warning | Ein Passwort, das in SQL statt mit `password_verify()` verglichen wird |
| `INFO_SCHEMA_ACCESS` | warning | Abfragen auf `information_schema` |

<a id="data-safety"></a>
### Datensicherheit

| Regel | Schweregrad | Was sie findet |
| --- | --- | --- |
| `UPDATE_NO_WHERE` | error | `UPDATE` ohne `WHERE`; warning, wenn die Bedingung immer wahr ist oder aus PHP kommt |
| `DELETE_NO_WHERE` | error | `DELETE` ohne `WHERE`, mit denselben Ausnahmen |
| `DESTRUCTIVE_DDL` | error | `DROP TABLE`, `DROP DATABASE`, `TRUNCATE` |
| `ALTER_DROP_COLUMN` | error | `ALTER TABLE ... DROP COLUMN` |
| `RENAME_TABLE` | warning | `RENAME TABLE`, `ALTER TABLE ... RENAME TO` |
| `INSERT_NO_COLUMNS` | warning | `INSERT INTO t VALUES (...)` ohne Spaltenliste |
| `REPLACE_STATEMENT` | warning | `REPLACE INTO`, das Zeilen löscht, bevor es einfügt |
| `ERROR_DISCLOSURE` | warning | Ein Datenbankfehler, der dem Besucher angezeigt wird, wie bei `die(mysqli_error($db))` |

<a id="correctness"></a>
### Korrektheit

| Regel | Schweregrad | Was sie findet |
| --- | --- | --- |
| `NULL_COMPARISON` | error | `= NULL`, `!= NULL`, `<> NULL`, die nie wahr sind |
| `GROUP_BY_NON_AGGREGATED` | warning | Ausgewählte Spalten, die weder gruppiert noch aggregiert noch durch einen gruppierten Schlüssel festgelegt sind |
| `HAVING_NO_GROUP_BY` | warning | `HAVING` ohne `GROUP BY` oder Aggregat |
| `MIXED_AND_OR_PRECEDENCE` | warning | `AND` und `OR` ohne Klammern gemischt |
| `AMBIGUOUS_COLUMN` | info | `id`, `name`, `status`, ... ohne Tabellennamen in einem Join |
| `BETWEEN_DATETIME` | info | `BETWEEN '2026-01-01' AND '2026-01-31'`, das den größten Teil des letzten Tages verfehlt |
| `CASE_NO_ELSE` | info | `CASE` ohne `ELSE`, das `NULL` ergibt |
| `COUNT_COLUMN_SEMANTICS` | info | `COUNT(column)`, das `NULL` überspringt |
| `LIMIT_NO_ORDER_BY` | info | `LIMIT` ohne `ORDER BY`, außer wenn die Bedingung ohnehin nur eine Zeile findet |
| `NOT_IN_NULLABLE` | info | `NOT IN (SELECT ...)`, das nichts findet, sobald die Liste ein `NULL` enthält |
| `REDUNDANT_DISTINCT` | info | `DISTINCT` auf Zeilen, die `GROUP BY` schon eindeutig macht |

<a id="performance"></a>
### Performance

| Regel | Schweregrad | Was sie findet |
| --- | --- | --- |
| `SELECT_STAR` | warning | `SELECT *` |
| `N_PLUS_ONE` | warning | Eine Abfrage in einer Schleife |
| `ORDER_BY_RAND` | warning | `ORDER BY RAND()` |
| `LEADING_WILDCARD` | warning | `LIKE '%...'`, das keinen Index nutzen kann |
| `FUNCTION_ON_COLUMN` | warning | `WHERE DATE(col) = ...`, das keinen Index nutzen kann |
| `LARGE_OFFSET` | warning | `OFFSET` von 1000 oder mehr |
| `CARTESIAN_JOIN` | warning | `FROM a, b` ohne `WHERE` |
| `CORRELATED_SUBQUERY` | warning | Eine Unterabfrage, die für jede Zeile der äußeren Abfrage erneut läuft |
| `OR_EXPLOSION` | warning | Drei oder mehr `OR` |
| `EZSQL_CACHE_BYPASS` | warning | `RAND()` oder `NOW()` mit ezSQL, dessen Cache immer wieder das erste Ergebnis liefert |
| `COUNT_FOR_EXISTS` | info | `COUNT(*)`, das nur mit 0 verglichen wird |
| `OLD_STYLE_JOIN` | info | `FROM a, b` mit der Join-Bedingung im `WHERE` |
| `UNION_VS_UNION_ALL` | info | `UNION`, wo `UNION ALL` ausreichen kann |

<a id="best-practice"></a>
### Best Practice

| Regel | Schweregrad | Was sie findet |
| --- | --- | --- |
| `SELECT_FOR_UPDATE_NO_TX` | warning | `FOR UPDATE` oder `LOCK IN SHARE MODE` ohne umschließende Transaktion |
| `EZSQL_ERROR_SUPPRESSION` | warning | `$db->hide_errors()` |
| `EZSQL_DEPRECATED_METHOD` | warning | `$db->debug()` oder `$db->vardump()`, die im Code stehen geblieben sind |
| `SUGGEST_PREPARED_STMT` | info | PHP-Werte im SQL-Text ohne Binding, wenn keine Sicherheitsregel sie meldet |
| `SUGGEST_EXPLICIT_COLUMNS` | info | `SELECT *` in einer Unterabfrage |
| `SUGGEST_KEYSET_PAGINATION` | info | `OFFSET` zwischen 100 und 999 |
| `SUGGEST_CTE` | info | Unterabfragen, die zwei oder mehr Ebenen tief verschachtelt sind |

<a id="settings"></a>
## Einstellungen

| Einstellung | Standard | Beschreibung |
| --- | --- | --- |
| `sqlens.enable` | `true` | Schaltet SQLens ein oder aus |
| `sqlens.disabledRules` | `[]` | Regeln, die nie gemeldet werden |
| `sqlens.frameworks` | alle | [APIs](#supported-php-database-apis), die analysiert werden |
| `sqlens.codeLens.enabled` | `true` | Zeigt die Aktionen über den Abfragen an |
| `sqlens.codeLens.actions` | alle vier | Welche davon: `preview`, `explain`, `copy`, `safety` |
| `sqlens.workspaceScan.exclude` | `vendor`, `node_modules`, `storage`, `cache` | Ordner, die *SQL Queries* überspringt (Glob-Muster) |
| `sqlens.workspaceScan.maxFiles` | `2000` | Höchstzahl der PHP-Dateien, die *SQL Queries* liest |
| `sqlens.preview.enabled` | `false` | Erlaubt *Preview* und *Explain*, die Datenbank zu verwenden |
| `sqlens.preview.rowLimit` | `5` | Zeilen einer Vorschau (1 bis 100) |
| `sqlens.preview.timeoutMs` | `2000` | Zeitlimit für eine Abfrage in Millisekunden (500 bis 10000) |
| `sqlens.preview.allowNonSelect` | `false` | Erlaubt `EXPLAIN` für `INSERT`, `UPDATE` und `DELETE`; sie werden nicht ausgeführt |
| `sqlens.schema.driver` | `mysql` | `mysql` (auch für MariaDB) oder `postgresql` |
| `sqlens.schema.host` | `127.0.0.1` | Server |
| `sqlens.schema.port` | 3306 oder 5432 | Port; der Standard richtet sich nach dem Treiber |
| `sqlens.schema.database` | `app_db` | Datenbank |
| `sqlens.schema.user` | `readonly` | Benutzer; sollte nur Leserechte haben |
| `sqlens.schema.password` | `""` | Passwort im Klartext. Besser: **SQLens: Set Database Password** |
| `sqlens.schema.ssl` | `disable` | `disable`, `require` (verschlüsselt) oder `verify` (verschlüsselt, und das Zertifikat muss für den Server gültig sein) |
| `sqlens.schema.sslCaFile` | `""` | PEM-Datei mit dem CA-Zertifikat für `verify` |

<a id="live-database-optional"></a>
## Live-Datenbank (optional)

SQLens verbindet sich mit nichts, solange Sie es nicht verlangen:

1. Füllen Sie `sqlens.schema.*` aus und setzen Sie `sqlens.preview.enabled` auf `true`.
2. Führen Sie **SQLens: Set Database Password** aus. Das Passwort wird im geheimen Speicher von VS Code (dem
   Schlüsselbund Ihres Systems) abgelegt, getrennt für jeden Server und Benutzer, nicht in `settings.json`.
3. Klicken Sie über einer Abfrage auf **Preview** oder **Explain**. Für Platzhalter und PHP-Variablen fragt SQLens nach
   einem Wert.

Was Ihre Daten schützt:

- **Nur Lesen.** Preview führt ein einzelnes `SELECT` aus. Anweisungen, die schreiben, Zeilen sperren, Dateien schreiben
  oder Funktionen mit Nebenwirkungen aufrufen, werden abgelehnt, ebenso mehrere Anweisungen in einem String.
- **`EXPLAIN` ohne `ANALYZE`**, das eine Anweisung plant, aber nie ausführt.
- **Immer zurückgerollt.** Beide laufen in einer Transaktion, die zurückgerollt wird; bei `SELECT` ist sie außerdem
  schreibgeschützt.
- **Werte werden gebunden** und nie in den SQL-Text geschrieben. Tabellen- oder Spaltennamen, die aus PHP kommen, lassen
  sich nicht binden, daher werden solche Abfragen abgelehnt.
- **Grenzen.** Höchstens `rowLimit` Zeilen, ein Zeitlimit, das die Abfrage auch auf dem Server beendet, und nicht mehr
  als 32 MB an Ergebnissen.
- **Projekte können sich nicht selbst verbinden.** Im eingeschränkten Modus gibt es keinen Live-Zugriff. In einem
  vertrauenswürdigen Arbeitsbereich fragt SQLens vor dem Verbinden nach, wenn die Einstellungen des Projekts den
  Live-Zugriff eingeschaltet oder den Server für Ihr Passwort gewählt haben.

Verwenden Sie trotzdem einen Datenbankbenutzer, der nur Leserechte hat. Die Prüfungen kommen zu den Berechtigungen Ihrer
Datenbank hinzu, sie ersetzen sie nicht: Eine Funktion, die jemand in Ihrer Datenbank definiert hat, kann alles tun, was
ihr Eigentümer darf.

<a id="commands"></a>
## Befehle

| Befehl | Funktion |
| --- | --- |
| `SQLens: Refresh Queries` | Analysiert die geöffneten Dateien neu und liest den Arbeitsbereich neu ein |
| `SQLens: Enable All Rules` | Leert `sqlens.disabledRules` |
| `SQLens: Set Database Password` | Speichert das Passwort für den aktuellen Server und Benutzer |
| `SQLens: Clear Database Password` | Entfernt es und bietet an, auch die Passwörter anderer Server zu entfernen |

*Preview*, *Explain*, *Copy* und den Sicherheitsbericht starten Sie über die CodeLens oder den Hover einer Abfrage.

<a id="examples-by-framework"></a>
## Beispiele nach Framework

<details>
<summary><b>PDO</b></summary>

```php
// ✅ Prepared Statement
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = ?");
$stmt->execute([$_GET['id']]);

// ✅ quotiert
$pdo->query("SELECT id FROM users WHERE email = " . $pdo->quote($_POST['email']));

// ❌ SQL_INJECTION
$pdo->query("SELECT id FROM users WHERE name = '" . $_POST['name'] . "'");
```
</details>

<details>
<summary><b>MySQLi</b></summary>

```php
// ✅ Prepared Statement
$stmt = $mysqli->prepare("SELECT name FROM users WHERE id = ?");
$stmt->bind_param("i", $_GET['id']);

// ✅ eine Liste von Zahlen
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
// ✅ Prepared Statement
$wpdb->get_results($wpdb->prepare(
    "SELECT ID FROM {$wpdb->posts} WHERE post_status = %s AND post_author = %d",
    $_GET['status'],
    $_GET['author']
));

// ✅ außer dem Tabellennamen keine PHP-Werte: prepare() ist nicht nötig
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = 'publish'");

// ❌ SQL_INJECTION
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '" . $_GET['status'] . "'");

// ❌ WPDB_NO_PREPARE: niemand weiß, woher $status kommt
function by_status($wpdb, $status) {
    return $wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '$status'");
}
```
</details>

<details>
<summary><b>Laravel</b></summary>

```php
// ✅ Bindings
DB::select('SELECT id, name FROM users WHERE email = ?', [$request->input('email')]);
Product::whereRaw('price > ?', [$request->input('price')])->get();

// ✅ ein Raw-Ausdruck ohne PHP-Werte
DB::table('orders')->select(DB::raw('COUNT(*) AS total'));

// ❌ SQL_INJECTION
Product::orderByRaw($request->input('sort'))->get();
```
</details>

<details>
<summary><b>Doctrine</b></summary>

```php
// ✅ Parameter
$conn->executeQuery('SELECT id, email FROM users WHERE id = ?', [$_GET['id']]);
$em->createQuery('SELECT u FROM App\Entity\User u WHERE u.id = :id')->setParameter('id', $_GET['id']);

// ❌ SQL_INJECTION
$conn->fetchAllAssociative("SELECT id FROM users WHERE email = '" . $_GET['email'] . "'");
```
</details>

<details>
<summary><b>ezSQL</b></summary>

```php
// ✅ escaped, zwischen Anführungszeichen
$search = $db->escape($_GET['search']);
$db->get_results("SELECT id, name FROM users WHERE name = '$search'");

// ❌ SQL_INJECTION
$db->get_results("SELECT id, name FROM users WHERE email = '" . $_POST['email'] . "'");

// ❌ EZSQL_ERROR_SUPPRESSION
$db->hide_errors();
```
</details>

<a id="faq-and-troubleshooting"></a>
## FAQ und Fehlerbehebung

**Eine Abfrage wird gemeldet, aber ich weiß, dass sie sicher ist.**
Der Hover zeigt die Regel und den Wert. Steht die Prüfung in einer anderen Datei, kann SQLens sie nicht sehen: Setzen Sie
`// sqlens-ignore-next-line RULE_NAME -- der Grund` über die Abfrage oder verwenden Sie die schnelle Problembehebung.
Steht die Prüfung in derselben Datei, öffnen Sie bitte ein Issue mit einem kurzen Beispiel.

**In einem alten Projekt gibt es zu viele Befunde.**
Beginnen Sie mit den Befunden der Stufe error. Tragen Sie die Regeln, die Sie nicht interessieren, in
`sqlens.disabledRules` ein und setzen Sie `/* sqlens-ignore-file RULE_NAME */` an den Anfang generierter Dateien.

**Preview lehnt meine Abfrage ab.**
Die Meldung nennt den Grund. Die üblichen Gründe sind ein Tabellen- oder Spaltenname, der aus PHP kommt
(`ORDER BY $column`), und ein PHP-Wert innerhalb eines längeren Textes (`'%$term%'`): Beides lässt sich nicht als
Parameter senden. Kopieren Sie die Abfrage, setzen Sie den Wert ein und führen Sie sie in Ihrem Datenbank-Client aus.

**Die Ansicht SQL Queries zeigt eine Datei nicht an.**
Sie liest `.php`-, `.phtml`- und `.inc`-Dateien, bis zu `sqlens.workspaceScan.maxFiles`, ohne die Ordner in
`sqlens.workspaceScan.exclude` und das, was `files.exclude` ausblendet. Die übrigen Funktionen arbeiten in jeder
PHP-Datei, die Sie öffnen.

**Sendet SQLens meinen Code irgendwohin?**
Nein. Es gibt keine Telemetrie, und die Analyse läuft auf Ihrem Computer. Die einzige Verbindung ist die zu der
Datenbank, die Sie konfigurieren.

<a id="known-limitations"></a>
## Bekannte Einschränkungen

- SQLens betrachtet immer nur eine Datei. Was eine Funktion, eine Klasse oder eine eingebundene Datei zurückgibt, ist
  unbekannt, wenn sie anderswo definiert ist.
- Query-Builder (`where()` in Eloquent, der QueryBuilder von Doctrine) werden nicht analysiert, mit Ausnahme ihrer
  Raw-Ausdrücke.
- Die Regeln lesen den SQL-Text. Sie wissen nichts über Ihre Tabellen, daher sind Hinweise zu Indizes eine Vermutung,
  die `EXPLAIN` bestätigen kann.
- Die Regeln kennen die Syntax von MySQL am besten, danach die von PostgreSQL. Besondere Syntax anderer Datenbanken wird
  möglicherweise nicht erkannt.

<a id="development"></a>
## Entwicklung

Sie brauchen Node.js 24 (22.22 oder neuer funktioniert auch) und VS Code 1.103 oder neuer.

```bash
git clone https://github.com/aliyilmazco/sqlens.git
cd sqlens
npm install
npm run compile      # Typen, Lint, Bundle
npm run watch        # nach jeder Änderung neu bauen
npm test             # alle Tests, in VS Code
```

Drücken Sie in VS Code <kbd>F5</kbd>, um Ihre Änderungen in einem zweiten Fenster auszuprobieren. `test-project/`
enthält PHP-Dateien mit sicheren und unsicheren Abfragen.

```text
src/
├── extension.ts           Aktivierung, Befehle, Einstellungen, Events
├── analysis/
│   ├── phpParse.ts        parst PHP, das gerade bearbeitet wird
│   ├── phpAst.ts          findet die Aufrufe, die SQL ausführen
│   ├── core*.ts           Datenfluss: welche Werte den SQL-Text erreichen
│   ├── suppression.ts     sqlens-ignore-Kommentare
│   └── rules/             die Regeln, nach Kategorie
├── providers/             Probleme, Hover, CodeLens, schnelle Problembehebungen, SQL Queries
├── ui/                    SQL Explain Plan
└── db/                    Live-Datenbank: Prüfungen, Parameter, TLS, Treiber
```

<a id="contributing"></a>
## Mitwirken

Beiträge sind willkommen, siehe [CONTRIBUTING.md](../../CONTRIBUTING.md). Am meisten helfen Berichte über Fehlalarme und
übersehene Injections: Ein paar Zeilen PHP genügen.

<a id="license"></a>
## Lizenz

[MIT](../../LICENSE)

SQLens verwendet [php-parser](https://github.com/glayzzle/php-parser), um PHP zu lesen, sowie
[mysql2](https://github.com/sidorares/node-mysql2) und [node-postgres](https://github.com/brianc/node-postgres) für die
Kommunikation mit Datenbanken.
