<p align="center">
  <img src="../../images/icon.png" alt="SQLens logosu" width="96" height="96">
</p>

<h1 align="center">SQLens</h1>

<p align="center">
  <b>PHP kodunuzdaki SQL sorgularında SQL enjeksiyonu, veri kaybı ve performans sorunlarını siz yazarken bulur.</b>
</p>

<p align="center">
  <a href="../../LICENSE"><img alt="Lisans: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="VS Code 1.103+" src="https://img.shields.io/badge/VS%20Code-1.103%2B-007ACC.svg">
  <img alt="PHP" src="https://img.shields.io/badge/PHP-PDO%20%7C%20MySQLi%20%7C%20WordPress%20%7C%20Laravel%20%7C%20Doctrine%20%7C%20ezSQL-777BB4.svg">
  <img alt="Analiz bilgisayarınızda çalışır" src="https://img.shields.io/badge/analysis-100%25%20local-2ea44f.svg">
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <b>Türkçe</b> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center"><i>Bu belge bir çeviridir; farklılık olması durumunda <a href="../../README.md">İngilizce README</a> esas alınır.</i></p>

<p align="center">
  <img src="../images/editor-overview.png" alt="Düzenleyicide SQLens: her sorgunun üstünde CodeLens eylemleri, riskli sorguların altında dalgalı çizgiler" width="900">
</p>

SQLens PHP dosyalarınızı ayrıştırır, bir veritabanı API'sine verilen SQL'i bulur ve SQL enjeksiyonundan `WHERE` içermeyen
`UPDATE` sorgularına kadar 52 kuralla denetler. Her şey VS Code içinde, bilgisayarınızda çalışır. Veritabanı bağlantısı isteğe
bağlıdır; yalnızca siz canlı önizleme ya da `EXPLAIN` istediğinizde kullanılır.

<a id="contents"></a>
## İçindekiler

- [Öne çıkanlar](#highlights)
- [Hızlı başlangıç](#quick-start)
- [Desteklenen PHP veritabanı API'leri](#supported-php-database-apis)
- [Özellikler](#features)
- [SQLens bir sorgunun güvenli olup olmadığına nasıl karar verir](#how-sqlens-decides-whether-a-query-is-safe)
- [Bulguları susturma](#silencing-findings)
- [Kural listesi](#rule-reference)
- [Ayarlar](#settings)
- [Canlı veritabanı (isteğe bağlı)](#live-database-optional)
- [Komutlar](#commands)
- [Framework'lere göre örnekler](#examples-by-framework)
- [Sık sorulan sorular ve sorun giderme](#faq-and-troubleshooting)
- [Bilinen sınırlar](#known-limitations)
- [Geliştirme](#development)
- [Katkıda bulunma](#contributing)
- [Lisans](#license)

<a id="highlights"></a>
## Öne çıkanlar

- **Yalnızca metinleri değil, PHP'yi okur.** Parça parça kurulan SQL'i değişkenler, `.=`, metin içine yazılan değişkenler,
  heredoc, `sprintf()`, diziler, döngüler ve dallanmalar boyunca izler; aynı dosyadaki fonksiyonların, metotların ve
  nesnelerin içinden de geçer.
- **Az yanlış alarmla SQL enjeksiyonu.** Girdiyi istekten SQL metnine kadar izler. Bir tür dönüşümü, kaçış fonksiyonu ya da
  `in_array()` denetimi yalnızca koruduğu değer için ve yalnızca koruduğu yerde geçerli sayılır.
- Beş kategoride **52 kural**: güvenlik, veri güvenliği, doğruluk, performans ve iyi uygulamalar.
- **Üzerinde işlem yapabileceğiniz bulgular.** Hızlı düzeltmeler SQL'i yeniden yazar, bir yorum tek bir sorguyu susturur, bir ayar
  kuralı kapatır.
- **İsteğe bağlı canlı veritabanı.** Bir `SELECT` sorgusunun ilk satırlarını önizleyin ya da MySQL, MariaDB veya PostgreSQL'den
  `EXPLAIN` planını görün; ikisi de her zaman geri alınan bir transaction içinde çalışır.

<a id="quick-start"></a>
## Hızlı başlangıç

1. **SQLens**'i kurun ve içinde PHP dosyaları olan bir klasör açın.
2. Bir `.php` dosyası açın. Sorguların üstünde CodeLens eylemleri, **Sorunlar** (Problems) panelinde bulgular görünür.
3. Analizini görmek için imleci bir sorgunun üzerine getirin. Hızlı düzeltmeler için bulgunun üzerindeyken
   <kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+<kbd>.</kbd> tuşlarına basın.
4. İsteğe bağlı: canlı sonuçlar için bir [veritabanı](#live-database-optional) bağlayın.

<a id="supported-php-database-apis"></a>
## Desteklenen PHP veritabanı API'leri

| API | Kimlik | Tanınan çağrılar |
| --- | --- | --- |
| PDO | `pdo` | `->query()`, `->prepare()`, `->exec()` |
| MySQLi | `mysqli` | `->query()`, `->prepare()`, `->real_query()`, `->multi_query()`, `->execute_query()` ve `mysqli_*` fonksiyonları |
| WordPress | `wordpress` | `$wpdb->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()`, `->prepare()` |
| Laravel | `laravel-db` | `DB::select()`, `insert()`, `update()`, `delete()`, `statement()`, `unprepared()`, `DB::connection()` sonrasında da; `DB::raw()`, `whereRaw()`, `selectRaw()`, `orderByRaw()`, `groupByRaw()`, `havingRaw()`, `fromRaw()` |
| Doctrine | `doctrine` | `executeQuery()`, `executeStatement()`, `fetchAllAssociative()`, `fetchAssociative()`, `fetchOne()`, ..., `createQuery()`, `createNativeQuery()` |
| ezSQL | `ezsql` | `$db->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()` |
| PostgreSQL | `pgsql` | `pg_query()`, `pg_query_params()`, `pg_prepare()` ve bunların `pg_send_*` biçimleri |
| SQL Server | `sqlsrv` | `sqlsrv_query()`, `sqlsrv_prepare()`, `mssql_query()` |
| Oracle | `oci8` | `oci_parse()` |
| ODBC | `odbc` | `odbc_exec()`, `odbc_prepare()` |
| IBM Db2 | `db2` | `db2_exec()`, `db2_prepare()` |
| Eski `mysql` eklentisi | `mysql` | `mysql_query()`, `mysql_unbuffered_query()`, `mysql_db_query()` (PHP 7'de kaldırıldı) |

`sqlens.frameworks` ayarı bu kimlikleri alır; kullanmadığınız API'leri onunla kapatırsınız.

CodeIgniter, Yii, CakePHP, Joomla, Drupal, Moodle, phpBB, PrestaShop, Magento, Laminas, ADOdb, RedBean, MeekroDB ve SQLite3
sorguları da bulunur; adı `db_query()` ya da `run_query()` gibi olan fonksiyonların çağrıları da. Bunların kimliği yoktur ve
her zaman analiz edilirler.

Aynı dosyada, kendisine verilen SQL'i çalıştıran fonksiyon ve metotlar da tanınır: SQLens bunların her çağrısını
denetler, örneğin `$this->fetchAll("SELECT ...")` ya da `run($conn, "SELECT ...")`.

<a id="features"></a>
## Özellikler

<a id="problems"></a>
### Sorunlar

Her bulgu, kodu kuralın adı olan sıradan bir VS Code sorunudur. Böylece bulguları derleyici hataları gibi süzebilir,
sıralayabilir ve aralarında gezinebilirsiniz.

<p align="center"><img src="../images/problems-panel.png" alt="Sorunlar panelinde SQLens bulguları" width="900"></p>

<a id="hover"></a>
### Hover

İmleci bir sorgunun üzerine getirin: türünü, tablolarını ve sütunlarını, içindeki PHP değerleri hakkında bilinenleri ve her
bulguyu kural adı ve önerisiyle birlikte görürsünüz.

<p align="center"><img src="../images/hover.png" alt="Bir sorgunun analizini ve bulgularını gösteren hover" width="640"></p>

<a id="codelens"></a>
### CodeLens

Her sorgunun üstünde **Preview** (`SELECT` için), **Explain**, **Copy** ve sorgunun durumu vardır: **Safe**, **Warning**, **Error**
ya da **Ignored**. Duruma tıklamak güvenlik raporunun tamamını açar. Hangilerinin görüneceğini `sqlens.codeLens.actions` belirler.

<a id="quick-fixes"></a>
### Hızlı düzeltmeler

<p align="center"><img src="../images/quick-fix.png" alt="Bir yeniden yazma, iki yok sayma eylemi ve kuralı kapatan bir eylem içeren hızlı düzeltme menüsü" width="760"></p>

- **Yeniden yazma**: `= NULL` yerine `IS NULL`, gereksiz `DISTINCT`'in silinmesi, `UNION` yerine `UNION ALL`, `COUNT(*)` yerine
  `EXISTS`. SQL tek ve düz bir metin olarak yazılmışsa sunulur; böylece değişiklik tam yerine oturur.
- **Kuralı bu sorguda** ya da **bu dosyada yok sayma**: [yorumu](#silencing-findings) sizin yerinize yazar.
- **Kuralı bu çalışma alanında kapatma**: kuralı `sqlens.disabledRules` ayarına ekler. Ardından gelen iletiden geri alınabilir.

<a id="safety-report"></a>
### Güvenlik raporu

SQLens'in bir sorgu hakkında bildiği her şeyi görmek için sorgunun üstündeki duruma tıklayın.

<p align="center"><img src="../images/safety-report.png" alt="Çıktı panelinde güvenlik raporu" width="820"></p>

<a id="sql-queries-and-sql-explain-plan"></a>
### SQL Queries ve SQL Explain Plan

Gezgin'de (Explorer) iki görünüm. **SQL Queries**, çalışma alanındaki sorguları dosya dosya listeler; `vendor/`, `node_modules/`,
önbellek klasörleri ve `files.exclude` ile gizlenenler dışarıda kalır. **SQL Explain Plan**, *Explain* sonucunu gösterir:
veritabanınızdan gelen planı ya da veritabanı bağlı değilse SQL'den okunabilenleri.

<p align="center"><img src="../images/sidebar-views.png" alt="Gezgin'de SQL Queries ve SQL Explain Plan görünümleri" width="560"></p>

<a id="how-sqlens-decides-whether-a-query-is-safe"></a>
## SQLens bir sorgunun güvenli olup olmadığına nasıl karar verir

PHP değeri içermeyen bir sorgu hiçbir zaman enjeksiyon değildir. SQL metnindeki her PHP değeri için SQLens değerin nereden
geldiğine ve yolda ona ne yapıldığına bakar:

| PHP değeri | Nasıl değerlendirilir |
| --- | --- |
| Sabit yazılmış değerler, sabitler, enum değerleri, `$wpdb->prefix`, `$wpdb->posts`, `$this->table` gibi özelliklerdeki tablo adları | Kodun parçası |
| `(int)` ve `(float)`, `intval()`, `absint()`, `count()`, aritmetik işlemler, `%d` ile `sprintf()`, `int`, `float` ya da `bool` tipli parametreler | Sayı: güvenli |
| `ctype_digit()`, `is_numeric()`, sabit bir listeyle `in_array()` ya da `isset()`, `match`, `switch`, başı ve sonu sabitlenmiş `preg_match()`, `FILTER_VALIDATE_INT` ile `filter_var()` denetiminden geçmiş değer | Denetimin geçtiği yerde güvenli, örneğin `if (!ctype_digit($id)) { exit; }` sonrasında |
| `implode(',', array_map('intval', $ids))` ya da `IN (...)` için bir `?` listesi | Güvenli |
| `md5()`, `hash()`, `uniqid()`, `date()` | Harf ve rakam: güvenli |
| `PDO::quote()`, `pg_escape_literal()` | Güvenli: tırnakları kendileri ekler |
| `real_escape_string()`, `esc_sql()`, `$db->escape()`, `addslashes()` | Yalnızca SQL tırnakları arasında ve yalnızca yapıldıkları veritabanında güvenli: PostgreSQL ve SQLite'ta ters eğik çizgi, tırnağı etkisiz kılmaz |
| `$_GET`, `$_POST`, `$_REQUEST`, `$_COOKIE`, `$_FILES` ve yüklenen dosyaların içeriği, `php://input`, `$argv`, `$_SERVER` içindeki URL ve başlıklar; Laravel, Symfony, PSR-7, WordPress, CodeIgniter, CakePHP, Yii, Joomla, Drupal ve phpBB'nin istek nesneleri; rota parametreleri; Yii, Zend, CakePHP ve CodeIgniter 3 controller'larındaki action parametreleri; Livewire bileşenlerinin public özellikleri | Kullanıcı girdisi: **error** |
| `$_SERVER` içindeki diğer değerler, `$_ENV`, `getenv()`; konsol komutlarının argümanları; diğer controller'lardaki metotların metin parametreleri | Ortam ya da olası girdi: **warning** |
| `$_SESSION` | Oturum: **info** |
| Geri kalan her şey, örneğin başka bir dosyadan gelen değer | Bilinmiyor: enjeksiyon raporlanmaz, ama `WPDB_NO_PREPARE`, `LARAVEL_RAW_NO_BINDING` ve benzeri kurallar değerin bağlanmasını ister |

```php
// ✅ PHP değeri yok
$pdo->query("SELECT id, name FROM settings WHERE active = 1");

// ✅ bir sayı
$pdo->query("SELECT name FROM users WHERE id = " . (int) $_GET['id']);

// ✅ bilinen iki değerden biri
$order = $_GET['order'] === 'name' ? 'name' : 'id';
$pdo->query("SELECT id, name FROM users ORDER BY $order");

// ✅ kaçış uygulanmış ve tırnak içinde
$name = $mysqli->real_escape_string($_POST['name']);
$mysqli->query("SELECT id FROM users WHERE name = '$name'");

// ❌ SQL_INJECTION: tırnak yoksa kaçış işe yaramaz (1 OR 1=1)
$id = $mysqli->real_escape_string($_GET['id']);
$mysqli->query("SELECT name FROM users WHERE id = $id");

// ❌ SQL_INJECTION: değer zaten metnin içindeyse prepare() işe yaramaz
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = " . $_GET['id']);

// ❌ SQL_INJECTION: girdi bir fonksiyondan geçerek geliyor
function searchTerm(): string {
    return trim($_GET['q']);
}
$pdo->query("SELECT id FROM products WHERE name LIKE '%" . searchTerm() . "%'");
```

İşaretler yalnızca enjeksiyonla ilgilidir. Aynı satır için başka kuralların söyleyeceği bir şey olabilir.

<a id="silencing-findings"></a>
## Bulguları susturma

Her bulgu kuralının adını gösterir: hover'da, Sorunlar panelinde ve güvenlik raporunda. Hızlı düzeltmeler aşağıdaki yorumları
sizin yerinize yazar.

```php
// sqlens-ignore-next-line SELECT_STAR
$rows = $pdo->query("SELECT * FROM settings");

// sqlens-ignore-next-line SELECT_STAR, LIMIT_NO_ORDER_BY -- herhangi on satır yeterli
$sample = $pdo->query("SELECT * FROM logs LIMIT 10");

$pdo->query("SELECT * FROM cache"); // sqlens-ignore-line SELECT_STAR

/* sqlens-ignore-file N_PLUS_ONE */
```

- `sqlens-ignore-next-line` bir sonraki kod satırında başlayan sorgu, `sqlens-ignore-line` kendi satırındaki sorgu,
  `sqlens-ignore-file` dosyanın tamamı içindir.
- `//`, `#` ve `/* */` yorumlarında, yorumun başına yazıldıklarında çalışırlar.
- Kural adları virgül ya da boşlukla ayrılır. Ad yazılmazsa bütün kurallar susar.
- Gerekçe ` -- ` işaretinden sonra yazılır. Bunun dışındaki metin kural adı olarak okunur; yani yazım hatası hiçbir şeyi susturmaz.
- Hatası ya da uyarısı susturulmuş bir sorgunun üstünde **Safe** değil, **Ignored** yazar.

Bir kuralı her yerde kapatmak için `sqlens.disabledRules` ayarına ekleyin. **SQLens: Enable All Rules** komutu bu listeyi boşaltır.

```jsonc
{
  "sqlens.disabledRules": ["SELECT_STAR", "SUGGEST_PREPARED_STMT"],
  "sqlens.frameworks": ["pdo", "mysqli"]
}
```

Ayarlar yeniden yükleme gerekmeden hemen uygulanır.

<a id="rule-reference"></a>
## Kural listesi

Önem sütunu, kuralın raporladığı en yüksek düzeyi gösterir.

<a id="security"></a>
### Güvenlik

| Kural | Önem | Ne bulur |
| --- | --- | --- |
| `SQL_INJECTION` | error | SQL metninde kullanıcı girdisi: istek verileri için error, ortam değerleri için warning, oturum verileri için info |
| `SPRINTF_TAINT` | warning | `sprintf()` kaynağı bilinmeyen bir değeri `%s` ile SQL'e yerleştiriyor |
| `WPDB_NO_PREPARE` | warning | Kaynağı bilinmeyen değerler içeren ve `$wpdb->prepare()` kullanmayan `$wpdb` sorgusu |
| `LARAVEL_RAW_NO_BINDING` | warning | Kaynağı bilinmeyen değerler içeren, değerleri bağlanmamış ham ifade |
| `EZSQL_NO_ESCAPE` | warning | Kaynağı bilinmeyen değerler içeren ve `$db->escape()` kullanmayan ezSQL sorgusu |
| `DEPRECATED_MYSQL` | error | PHP 7'de kaldırılan `mysql_*` fonksiyonları |
| `STACKED_QUERIES` | error | Tek bir metinde birden çok ifade |
| `FILE_OPERATION` | error | `LOAD_FILE()`, `INTO OUTFILE`, `INTO DUMPFILE` |
| `DDL_IN_APP` | error | Uygulama kodunda `GRANT` ya da `REVOKE` |
| `TIMING_ATTACK` | error | `SLEEP()` ya da `BENCHMARK()` |
| `HARDCODED_CREDENTIALS` | error | SQL'in içine yazılmış parola, token ya da API anahtarı |
| `PLAINTEXT_PASSWORD` | warning | `password_verify()` yerine SQL içinde karşılaştırılan parola |
| `INFO_SCHEMA_ACCESS` | warning | `information_schema` sorguları |

<a id="data-safety"></a>
### Veri güvenliği

| Kural | Önem | Ne bulur |
| --- | --- | --- |
| `UPDATE_NO_WHERE` | error | `WHERE` içermeyen `UPDATE`; koşul her zaman doğruysa ya da PHP'den geliyorsa warning |
| `DELETE_NO_WHERE` | error | `WHERE` içermeyen `DELETE`, aynı istisnalarla |
| `DESTRUCTIVE_DDL` | error | `DROP TABLE`, `DROP DATABASE`, `TRUNCATE` |
| `ALTER_DROP_COLUMN` | error | `ALTER TABLE ... DROP COLUMN` |
| `RENAME_TABLE` | warning | `RENAME TABLE`, `ALTER TABLE ... RENAME TO` |
| `INSERT_NO_COLUMNS` | warning | Sütun listesi olmayan `INSERT INTO t VALUES (...)` |
| `REPLACE_STATEMENT` | warning | Eklemeden önce satır silen `REPLACE INTO` |
| `ERROR_DISCLOSURE` | warning | Ziyaretçiye gösterilen veritabanı hatası, örneğin `die(mysqli_error($db))` |

<a id="correctness"></a>
### Doğruluk

| Kural | Önem | Ne bulur |
| --- | --- | --- |
| `NULL_COMPARISON` | error | Hiçbir zaman doğru olmayan `= NULL`, `!= NULL`, `<> NULL` |
| `GROUP_BY_NON_AGGREGATED` | warning | Ne gruplanan ne toplanan ne de gruplanan bir anahtarın belirlediği seçili sütunlar |
| `HAVING_NO_GROUP_BY` | warning | `GROUP BY` ya da toplama fonksiyonu olmadan `HAVING` |
| `MIXED_AND_OR_PRECEDENCE` | warning | Parantezsiz karışan `AND` ve `OR` |
| `AMBIGUOUS_COLUMN` | info | Birleştirmede tablo adı olmadan yazılan `id`, `name`, `status`, ... |
| `BETWEEN_DATETIME` | info | Son günün büyük bölümünü kaçıran `BETWEEN '2026-01-01' AND '2026-01-31'` |
| `CASE_NO_ELSE` | info | `ELSE` içermeyen ve `NULL` döndüren `CASE` |
| `COUNT_COLUMN_SEMANTICS` | info | `NULL` değerleri atlayan `COUNT(column)` |
| `LIMIT_NO_ORDER_BY` | info | `ORDER BY` içermeyen `LIMIT`; koşul zaten tek satır buluyorsa raporlanmaz |
| `NOT_IN_NULLABLE` | info | Listede bir `NULL` olduğu anda hiçbir şey bulmayan `NOT IN (SELECT ...)` |
| `REDUNDANT_DISTINCT` | info | `GROUP BY` ile zaten tekil olan satırlarda `DISTINCT` |

<a id="performance"></a>
### Performans

| Kural | Önem | Ne bulur |
| --- | --- | --- |
| `SELECT_STAR` | warning | `SELECT *` |
| `N_PLUS_ONE` | warning | Döngü içindeki sorgu |
| `ORDER_BY_RAND` | warning | `ORDER BY RAND()` |
| `LEADING_WILDCARD` | warning | İndeks kullanamayan `LIKE '%...'` |
| `FUNCTION_ON_COLUMN` | warning | İndeks kullanamayan `WHERE DATE(col) = ...` |
| `LARGE_OFFSET` | warning | 1000 ya da daha büyük `OFFSET` |
| `CARTESIAN_JOIN` | warning | `WHERE` içermeyen `FROM a, b` |
| `CORRELATED_SUBQUERY` | warning | Dış sorgunun her satırı için yeniden çalışan alt sorgu |
| `OR_EXPLOSION` | warning | Üç ya da daha fazla `OR` |
| `EZSQL_CACHE_BYPASS` | warning | Önbelleği ilk sonucu tekrarlayıp duran ezSQL ile `RAND()` ya da `NOW()` |
| `COUNT_FOR_EXISTS` | info | Yalnızca 0 ile karşılaştırılan `COUNT(*)` |
| `OLD_STYLE_JOIN` | info | Birleştirme koşulu `WHERE` içinde olan `FROM a, b` |
| `UNION_VS_UNION_ALL` | info | `UNION ALL` yeterli olabilecekken `UNION` |

<a id="best-practice"></a>
### İyi uygulamalar

| Kural | Önem | Ne bulur |
| --- | --- | --- |
| `SELECT_FOR_UPDATE_NO_TX` | warning | Çevresinde transaction olmayan `FOR UPDATE` ya da `LOCK IN SHARE MODE` |
| `EZSQL_ERROR_SUPPRESSION` | warning | `$db->hide_errors()` |
| `EZSQL_DEPRECATED_METHOD` | warning | Kodda unutulmuş `$db->debug()` ya da `$db->vardump()` |
| `SUGGEST_PREPARED_STMT` | info | Hiçbir güvenlik kuralı raporlamadığında, SQL metninde bağlanmadan duran PHP değerleri |
| `SUGGEST_EXPLICIT_COLUMNS` | info | Alt sorguda `SELECT *` |
| `SUGGEST_KEYSET_PAGINATION` | info | 100 ile 999 arasında `OFFSET` |
| `SUGGEST_CTE` | info | İki ya da daha fazla düzeyde iç içe alt sorgular |

<a id="settings"></a>
## Ayarlar

| Ayar | Varsayılan | Açıklama |
| --- | --- | --- |
| `sqlens.enable` | `true` | SQLens'i açar ya da kapatır |
| `sqlens.disabledRules` | `[]` | Hiç raporlanmayacak kurallar |
| `sqlens.frameworks` | hepsi | Analiz edilecek [API'ler](#supported-php-database-apis) |
| `sqlens.codeLens.enabled` | `true` | Sorguların üstündeki eylemleri gösterir |
| `sqlens.codeLens.actions` | dördü de | Hangilerinin gösterileceği: `preview`, `explain`, `copy`, `safety` |
| `sqlens.workspaceScan.exclude` | `vendor`, `node_modules`, `storage`, `cache` | *SQL Queries* görünümünün atladığı klasörler (glob desenleri) |
| `sqlens.workspaceScan.maxFiles` | `2000` | *SQL Queries* görünümünün en çok kaç PHP dosyası okuyacağı |
| `sqlens.preview.enabled` | `false` | *Preview* ve *Explain* için veritabanının kullanılmasına izin verir |
| `sqlens.preview.rowLimit` | `5` | Önizlemedeki satır sayısı (1 ile 100 arası) |
| `sqlens.preview.timeoutMs` | `2000` | Bir sorgunun milisaniye cinsinden süre sınırı (500 ile 10000 arası) |
| `sqlens.preview.allowNonSelect` | `false` | `INSERT`, `UPDATE` ve `DELETE` için `EXPLAIN`'e izin verir; bunlar çalıştırılmaz |
| `sqlens.schema.driver` | `mysql` | `mysql` (MariaDB için de) ya da `postgresql` |
| `sqlens.schema.host` | `127.0.0.1` | Sunucu |
| `sqlens.schema.port` | 3306 ya da 5432 | Port; varsayılan değer sürücüye göre değişir |
| `sqlens.schema.database` | `app_db` | Veritabanı |
| `sqlens.schema.user` | `readonly` | Kullanıcı; yalnızca okuma yetkisi olmalı |
| `sqlens.schema.password` | `""` | Düz metin olarak parola. Daha iyisi: **SQLens: Set Database Password** |
| `sqlens.schema.ssl` | `disable` | `disable`, `require` (şifreli) ya da `verify` (şifreli, ayrıca sertifika sunucu için geçerli olmalı) |
| `sqlens.schema.sslCaFile` | `""` | `verify` için CA sertifikasını içeren PEM dosyası |

<a id="live-database-optional"></a>
## Canlı veritabanı (isteğe bağlı)

SQLens siz isteyene kadar hiçbir yere bağlanmaz:

1. `sqlens.schema.*` ayarlarını doldurun ve `sqlens.preview.enabled` ayarını `true` yapın.
2. **SQLens: Set Database Password** komutunu çalıştırın. Parola `settings.json` içinde değil, VS Code'un gizli deposunda
   (sisteminizin anahtar zincirinde), her sunucu ve kullanıcı için ayrı ayrı saklanır.
3. Bir sorgunun üstündeki **Preview** ya da **Explain** eylemine tıklayın. Yer tutucular ve PHP değişkenleri için SQLens sizden değer ister.

Verilerinizi koruyanlar:

- **Yalnızca okuma.** Preview tek bir `SELECT` çalıştırır. Yazan, satır kilitleyen, dosya yazan ya da yan etkisi olan fonksiyonları
  çağıran ifadeler reddedilir; tek metindeki birden çok ifade de.
- **`ANALYZE` olmadan `EXPLAIN`**: ifadeyi planlar ama hiçbir zaman çalıştırmaz.
- **Her zaman geri alınır.** İkisi de geri alınan bir transaction içinde çalışır; `SELECT` için transaction ayrıca salt okunurdur.
- **Değerler bağlanır**, SQL metnine hiçbir zaman yazılmaz. PHP'den gelen tablo ya da sütun adları bağlanamaz, bu yüzden böyle
  sorgular reddedilir.
- **Sınırlar.** En çok `rowLimit` kadar satır, sorguyu sunucuda da bitiren bir süre sınırı ve en çok 32 MB sonuç.
- **Projeler kendi başına bağlanamaz.** Kısıtlı Mod'da (Restricted Mode) canlı erişim yoktur. Güvenilen bir çalışma alanında, canlı
  erişimi projenin ayarları açtıysa ya da parolanızın gideceği sunucuyu proje seçtiyse SQLens bağlanmadan önce size sorar.

Yine de yalnızca okuma yetkisi olan bir veritabanı kullanıcısı kullanın. Bu denetimler veritabanınızın yetkilerine eklenir, onların
yerini tutmaz: birinin veritabanınızda tanımladığı bir fonksiyon, sahibinin yapabildiği her şeyi yapabilir.

<a id="commands"></a>
## Komutlar

| Komut | Ne yapar |
| --- | --- |
| `SQLens: Refresh Queries` | Açık dosyaları yeniden analiz eder ve çalışma alanını yeniden okur |
| `SQLens: Enable All Rules` | `sqlens.disabledRules` ayarını boşaltır |
| `SQLens: Set Database Password` | Geçerli sunucu ve kullanıcı için parolayı saklar |
| `SQLens: Clear Database Password` | Parolayı siler, diğer sunucularınkini de silmeyi önerir |

*Preview*, *Explain*, *Copy* ve güvenlik raporu bir sorgunun CodeLens'inden ya da hover'ından başlatılır.

<a id="examples-by-framework"></a>
## Framework'lere göre örnekler

<details>
<summary><b>PDO</b></summary>

```php
// ✅ hazırlanmış sorgu
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = ?");
$stmt->execute([$_GET['id']]);

// ✅ tırnaklanmış değer
$pdo->query("SELECT id FROM users WHERE email = " . $pdo->quote($_POST['email']));

// ❌ SQL_INJECTION
$pdo->query("SELECT id FROM users WHERE name = '" . $_POST['name'] . "'");
```
</details>

<details>
<summary><b>MySQLi</b></summary>

```php
// ✅ hazırlanmış sorgu
$stmt = $mysqli->prepare("SELECT name FROM users WHERE id = ?");
$stmt->bind_param("i", $_GET['id']);

// ✅ bir sayı listesi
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
// ✅ hazırlanmış sorgu
$wpdb->get_results($wpdb->prepare(
    "SELECT ID FROM {$wpdb->posts} WHERE post_status = %s AND post_author = %d",
    $_GET['status'],
    $_GET['author']
));

// ✅ tablo adından başka PHP değeri yok: prepare() gerekmez
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = 'publish'");

// ❌ SQL_INJECTION
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '" . $_GET['status'] . "'");

// ❌ WPDB_NO_PREPARE: $status değerinin nereden geldiği bilinmiyor
function by_status($wpdb, $status) {
    return $wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '$status'");
}
```
</details>

<details>
<summary><b>Laravel</b></summary>

```php
// ✅ bağlanmış değerler
DB::select('SELECT id, name FROM users WHERE email = ?', [$request->input('email')]);
Product::whereRaw('price > ?', [$request->input('price')])->get();

// ✅ PHP değeri içermeyen ham ifade
DB::table('orders')->select(DB::raw('COUNT(*) AS total'));

// ❌ SQL_INJECTION
Product::orderByRaw($request->input('sort'))->get();
```
</details>

<details>
<summary><b>Doctrine</b></summary>

```php
// ✅ parametreler
$conn->executeQuery('SELECT id, email FROM users WHERE id = ?', [$_GET['id']]);
$em->createQuery('SELECT u FROM App\Entity\User u WHERE u.id = :id')->setParameter('id', $_GET['id']);

// ❌ SQL_INJECTION
$conn->fetchAllAssociative("SELECT id FROM users WHERE email = '" . $_GET['email'] . "'");
```
</details>

<details>
<summary><b>ezSQL</b></summary>

```php
// ✅ kaçış uygulanmış ve tırnak içinde
$search = $db->escape($_GET['search']);
$db->get_results("SELECT id, name FROM users WHERE name = '$search'");

// ❌ SQL_INJECTION
$db->get_results("SELECT id, name FROM users WHERE email = '" . $_POST['email'] . "'");

// ❌ EZSQL_ERROR_SUPPRESSION
$db->hide_errors();
```
</details>

<a id="faq-and-troubleshooting"></a>
## Sık sorulan sorular ve sorun giderme

**Bir sorgu raporlanıyor, ama güvenli olduğunu biliyorum.**
Hover kuralı ve değeri gösterir. Denetim başka bir dosyadaysa SQLens onu göremez: sorgunun üstüne
`// sqlens-ignore-next-line RULE_NAME -- gerekçe` yazın ya da hızlı düzeltmeyi kullanın. Denetim aynı dosyadaysa lütfen kısa bir
örnekle issue açın.

**Eski bir projede çok fazla bulgu var.**
Önce hatalarla (error) başlayın. Önemsemediğiniz kuralları `sqlens.disabledRules` ayarına, üretilmiş dosyaların başına da
`/* sqlens-ignore-file RULE_NAME */` yorumunu ekleyin.

**Preview sorgumu reddediyor.**
Nedeni iletide yazar. Genellikle neden, PHP'den gelen bir tablo ya da sütun adı (`ORDER BY $column`) veya daha uzun bir metnin
içindeki PHP değeridir (`'%$term%'`): ikisi de parametre olarak gönderilemez. Sorguyu kopyalayın, değeri yazın ve kendi veritabanı
istemcinizde çalıştırın.

**SQL Queries görünümü bir dosyayı göstermiyor.**
Görünüm `.php`, `.phtml` ve `.inc` dosyalarını okur; en çok `sqlens.workspaceScan.maxFiles` kadar dosya okur ve
`sqlens.workspaceScan.exclude` içindeki klasörlerle `files.exclude` ile gizlenenleri atlar. Diğer özellikler açtığınız her PHP
dosyasında çalışır.

**SQLens kodumu bir yere gönderiyor mu?**
Hayır. Telemetri yoktur ve analiz bilgisayarınızda çalışır. Tek bağlantı, sizin ayarladığınız veritabanına yapılan bağlantıdır.

<a id="known-limitations"></a>
## Bilinen sınırlar

- SQLens her seferinde tek bir dosyaya bakar. Başka yerde tanımlanan bir fonksiyonun, sınıfın ya da dahil edilen dosyanın ne
  döndürdüğü bilinmez.
- Sorgu oluşturucular (Eloquent'te `where()`, Doctrine'in QueryBuilder'ı) analiz edilmez; yalnızca içlerindeki ham ifadeler edilir.
- Kurallar SQL metnini okur. Tablolarınız hakkında bir şey bilmezler; bu yüzden indekslerle ilgili öneriler, `EXPLAIN` ile
  doğrulanabilecek tahminlerdir.
- Kurallar en iyi MySQL'in, sonra PostgreSQL'in söz dizimini bilir. Diğer veritabanlarının özel söz dizimi gözden kaçabilir.

<a id="development"></a>
## Geliştirme

Node.js 24 (22.22 ve sonrası da olur) ve VS Code 1.103 ya da sonrası gerekir.

```bash
git clone https://github.com/aliyilmazco/sqlens.git
cd sqlens
npm install
npm run compile      # tipler, lint, paketleme
npm run watch        # her değişiklikten sonra yeniden derler
npm test             # bütün testler, VS Code içinde
```

Değişikliklerinizi ikinci bir pencerede denemek için VS Code'da <kbd>F5</kbd> tuşuna basın. `test-project/` klasöründe güvenli ve
güvensiz sorgular içeren PHP dosyaları vardır.

```text
src/
├── extension.ts           başlatma, komutlar, ayarlar, olaylar
├── analysis/
│   ├── phpParse.ts        düzenlenmekte olan PHP'yi ayrıştırır
│   ├── phpAst.ts          SQL çalıştıran çağrıları bulur
│   ├── core*.ts           veri akışı: hangi değerler SQL metnine ulaşıyor
│   ├── suppression.ts     sqlens-ignore yorumları
│   └── rules/             kategorilere göre kurallar
├── providers/             sorunlar, hover, CodeLens, hızlı düzeltmeler, SQL Queries
├── ui/                    SQL Explain Plan
└── db/                    canlı veritabanı: denetimler, parametreler, TLS, sürücüler
```

<a id="contributing"></a>
## Katkıda bulunma

Katkılarınızı bekliyoruz, bkz. [CONTRIBUTING.md](../../CONTRIBUTING.md). En çok yanlış alarm ve kaçırılan enjeksiyon bildirimleri
işe yarar: birkaç satır PHP yeterlidir.

<a id="license"></a>
## Lisans

[MIT](../../LICENSE)

SQLens, PHP okumak için [php-parser](https://github.com/glayzzle/php-parser), veritabanlarıyla konuşmak için
[mysql2](https://github.com/sidorares/node-mysql2) ve [node-postgres](https://github.com/brianc/node-postgres) kullanır.
