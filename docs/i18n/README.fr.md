<p align="center">
  <img src="../../images/icon.png" alt="Logo de SQLens" width="96" height="96">
</p>

<h1 align="center">SQLens</h1>

<p align="center">
  <b>Détectez les injections SQL, les risques de perte de données et les problèmes de performance dans le SQL de votre code PHP, pendant que vous tapez.</b>
</p>

<p align="center">
  <a href="../../LICENSE"><img alt="Licence : MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="VS Code 1.103+" src="https://img.shields.io/badge/VS%20Code-1.103%2B-007ACC.svg">
  <img alt="PHP" src="https://img.shields.io/badge/PHP-PDO%20%7C%20MySQLi%20%7C%20WordPress%20%7C%20Laravel%20%7C%20Doctrine%20%7C%20ezSQL-777BB4.svg">
  <img alt="L'analyse s'exécute en local" src="https://img.shields.io/badge/analysis-100%25%20local-2ea44f.svg">
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <a href="README.tr.md">Türkçe</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <b>Français</b> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center"><i>Ceci est une traduction. En cas de divergence, le <a href="../../README.md">README anglais</a> fait foi.</i></p>

<p align="center">
  <img src="../images/editor-overview.png" alt="SQLens dans l'éditeur : actions CodeLens au-dessus de chaque requête et soulignements ondulés sous les requêtes à risque" width="900">
</p>

SQLens analyse vos fichiers PHP, trouve le SQL transmis à une API de base de données et le vérifie avec 52 règles, de
l'injection SQL à l'`UPDATE` sans `WHERE`. Tout s'exécute localement dans VS Code. La connexion à une base de données est
facultative et ne sert que lorsque vous demandez un aperçu en direct ou un `EXPLAIN`.

<a id="contents"></a>
## Sommaire

- [Points forts](#highlights)
- [Démarrage rapide](#quick-start)
- [API de base de données PHP prises en charge](#supported-php-database-apis)
- [Fonctionnalités](#features)
- [Comment SQLens détermine si une requête est sûre](#how-sqlens-decides-whether-a-query-is-safe)
- [Masquer des signalements](#silencing-findings)
- [Référence des règles](#rule-reference)
- [Paramètres](#settings)
- [Base de données en direct (facultative)](#live-database-optional)
- [Commandes](#commands)
- [Exemples par framework](#examples-by-framework)
- [FAQ et dépannage](#faq-and-troubleshooting)
- [Limitations connues](#known-limitations)
- [Développement](#development)
- [Contribuer](#contributing)
- [Licence](#license)

<a id="highlights"></a>
## Points forts

- **Lit le PHP, pas seulement des chaînes.** Le SQL assemblé à partir de morceaux est suivi à travers les variables,
  `.=`, l'interpolation, le heredoc, `sprintf()`, les tableaux, les boucles et les branches, ainsi qu'à travers les
  fonctions, les méthodes et les objets du même fichier.
- **Détection des injections SQL avec peu de fausses alertes.** Les entrées sont suivies depuis la requête HTTP jusque
  dans le texte SQL. Un cast, une fonction d'échappement ou une vérification avec `in_array()` ne compte que pour la
  valeur protégée, et seulement là où elle la protège.
- **52 règles** réparties en cinq catégories : sécurité, sûreté des données, exactitude, performance et bonnes pratiques.
- **Des signalements exploitables.** Les corrections rapides réécrivent le SQL, un commentaire fait taire les
  signalements d'une requête, un paramètre désactive une règle.
- **Base de données en direct, en option.** Prévisualisez les premières lignes d'un `SELECT`, ou consultez son plan
  `EXPLAIN` fourni par MySQL, MariaDB ou PostgreSQL, toujours dans une transaction qui est annulée.

<a id="quick-start"></a>
## Démarrage rapide

1. Installez **SQLens** et ouvrez un dossier contenant des fichiers PHP.
2. Ouvrez un fichier `.php`. Des actions CodeLens apparaissent pour les requêtes, et les signalements s'affichent dans le
   panneau **Problèmes**.
3. Survolez une requête pour voir son analyse. Appuyez sur <kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+<kbd>.</kbd> sur un
   signalement pour afficher les corrections rapides.
4. Facultatif : connectez une [base de données](#live-database-optional) pour obtenir des résultats en direct.

<a id="supported-php-database-apis"></a>
## API de base de données PHP prises en charge

| API | Id | Appels détectés |
| --- | --- | --- |
| PDO | `pdo` | `->query()`, `->prepare()`, `->exec()` |
| MySQLi | `mysqli` | `->query()`, `->prepare()`, `->real_query()`, `->multi_query()`, `->execute_query()` et les fonctions `mysqli_*` |
| WordPress | `wordpress` | `$wpdb->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()`, `->prepare()` |
| Laravel | `laravel-db` | `DB::select()`, `insert()`, `update()`, `delete()`, `statement()`, `unprepared()`, aussi après `DB::connection()` ; `DB::raw()`, `whereRaw()`, `selectRaw()`, `orderByRaw()`, `groupByRaw()`, `havingRaw()`, `fromRaw()` |
| Doctrine | `doctrine` | `executeQuery()`, `executeStatement()`, `fetchAllAssociative()`, `fetchAssociative()`, `fetchOne()`, ..., `createQuery()`, `createNativeQuery()` |
| ezSQL | `ezsql` | `$db->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()` |
| PostgreSQL | `pgsql` | `pg_query()`, `pg_query_params()`, `pg_prepare()` et leurs variantes `pg_send_*` |
| SQL Server | `sqlsrv` | `sqlsrv_query()`, `sqlsrv_prepare()`, `mssql_query()` |
| Oracle | `oci8` | `oci_parse()` |
| ODBC | `odbc` | `odbc_exec()`, `odbc_prepare()` |
| IBM Db2 | `db2` | `db2_exec()`, `db2_prepare()` |
| Ancienne extension `mysql` | `mysql` | `mysql_query()`, `mysql_unbuffered_query()`, `mysql_db_query()` (supprimées en PHP 7) |

Le paramètre `sqlens.frameworks` accepte ces ids et désactive les API que vous n'utilisez pas.

Les requêtes de CodeIgniter, Yii, CakePHP, Joomla, Drupal, Moodle, phpBB, PrestaShop, Magento, Laminas, ADOdb, RedBean,
MeekroDB et SQLite3 sont également détectées, tout comme les appels de fonctions nommées à la manière de `db_query()` ou
`run_query()`. Elles n'ont pas d'id et sont toujours analysées.

Une fonction ou une méthode du même fichier qui exécute le SQL qu'on lui passe compte aussi : SQLens vérifie chacun de
ses appels, par exemple `$this->fetchAll("SELECT ...")` ou `run($conn, "SELECT ...")`.

<a id="features"></a>
## Fonctionnalités

<a id="problems"></a>
### Problèmes

Chaque signalement est un problème VS Code ordinaire dont le code est la règle : vous pouvez donc les filtrer, les trier
et les parcourir comme des erreurs de compilation.

<p align="center"><img src="../images/problems-panel.png" alt="Signalements de SQLens dans le panneau Problèmes" width="900"></p>

<a id="hover"></a>
### Survol

Survolez une requête pour voir son type, ses tables et ses colonnes, ce que l'on sait des valeurs PHP qu'elle contient,
et chaque signalement avec le nom de sa règle et une suggestion.

<p align="center"><img src="../images/hover.png" alt="Survol avec l'analyse d'une requête et ses signalements" width="640"></p>

<a id="codelens"></a>
### CodeLens

Au-dessus de chaque requête : **Preview** (pour `SELECT`), **Explain**, **Copy** et son état : **Safe**, **Warning**,
**Error** ou **Ignored**. L'état ouvre le rapport de sécurité complet. `sqlens.codeLens.actions` détermine lesquels sont
affichés.

<a id="quick-fixes"></a>
### Corrections rapides

<p align="center"><img src="../images/quick-fix.png" alt="Menu de correction rapide avec une réécriture, deux actions pour ignorer et une action qui désactive la règle" width="760"></p>

- **Réécritures** : `= NULL` en `IS NULL`, suppression d'un `DISTINCT` redondant, `UNION` en `UNION ALL`, `COUNT(*)` en
  `EXISTS`. Elles sont proposées lorsque le SQL est une seule chaîne simple, si bien que la modification est exacte.
- **Ignorer la règle pour cette requête** ou **dans ce fichier** : écrit le [commentaire](#silencing-findings) à votre
  place.
- **Désactiver la règle dans cet espace de travail** : l'ajoute à `sqlens.disabledRules`. Le message qui suit permet
  d'annuler.

<a id="safety-report"></a>
### Rapport de sécurité

Cliquez sur l'état au-dessus d'une requête pour obtenir un rapport de tout ce que SQLens sait d'elle.

<p align="center"><img src="../images/safety-report.png" alt="Rapport de sécurité dans le panneau de sortie" width="820"></p>

<a id="sql-queries-and-sql-explain-plan"></a>
### SQL Queries et SQL Explain Plan

Deux vues dans l'Explorateur. **SQL Queries** liste les requêtes de l'espace de travail par fichier, sans `vendor/`,
`node_modules/`, les caches ni ce que `files.exclude` masque. **SQL Explain Plan** affiche le résultat d'*Explain* : le
plan fourni par votre base de données, ou ce qui peut être déduit du SQL quand aucune base de données n'est connectée.

<p align="center"><img src="../images/sidebar-views.png" alt="Les vues SQL Queries et SQL Explain Plan dans l'Explorateur" width="560"></p>

<a id="how-sqlens-decides-whether-a-query-is-safe"></a>
## Comment SQLens détermine si une requête est sûre

Une requête sans valeur PHP n'est jamais une injection. Pour chaque valeur PHP présente dans le texte SQL, SQLens
examine d'où elle vient et ce qui lui est arrivé en chemin :

| Valeur PHP | Traitée comme |
| --- | --- |
| Littéraux, constantes, cas d'enum, `$wpdb->prefix`, `$wpdb->posts`, noms de tables dans des propriétés comme `$this->table` | Une partie du code |
| `(int)` et `(float)`, `intval()`, `absint()`, `count()`, arithmétique, `sprintf()` avec `%d`, paramètres typés `int`, `float` ou `bool` | Un nombre : sûre |
| Vérifiée avec `ctype_digit()`, `is_numeric()`, `in_array()` ou `isset()` par rapport à une liste fixe, `match`, `switch`, un `preg_match()` ancré, `filter_var()` avec `FILTER_VALIDATE_INT` | Sûre là où la vérification a réussi, par exemple après `if (!ctype_digit($id)) { exit; }` |
| `implode(',', array_map('intval', $ids))`, ou une liste de `?` pour `IN (...)` | Sûre |
| `md5()`, `hash()`, `uniqid()`, `date()` | Des lettres et des chiffres : sûre |
| `PDO::quote()`, `pg_escape_literal()` | Sûre : ils ajoutent eux-mêmes les guillemets |
| `real_escape_string()`, `esc_sql()`, `$db->escape()`, `addslashes()` | Sûre uniquement entre guillemets SQL, et seulement dans les bases de données auxquelles ces fonctions sont destinées : dans PostgreSQL et SQLite, une barre oblique inverse n'échappe pas un guillemet |
| `$_GET`, `$_POST`, `$_REQUEST`, `$_COOKIE`, `$_FILES` et le contenu des fichiers envoyés, `php://input`, `$argv`, URL et en-têtes dans `$_SERVER` ; objets requête de Laravel, Symfony, PSR-7, WordPress, CodeIgniter, CakePHP, Yii, Joomla, Drupal et phpBB ; paramètres de route ; paramètres des actions dans les contrôleurs de Yii, Zend, CakePHP et CodeIgniter 3 ; propriétés publiques des composants Livewire | Entrée utilisateur : **error** |
| Le reste de `$_SERVER`, `$_ENV`, `getenv()` ; arguments des commandes de console ; paramètres texte des méthodes des autres contrôleurs | Environnement ou entrée possible : **warning** |
| `$_SESSION` | Session : **info** |
| Tout le reste, par exemple une valeur venant d'un autre fichier | Inconnue : aucune injection n'est signalée, mais `WPDB_NO_PREPARE`, `LARAVEL_RAW_NO_BINDING` et des règles semblables demandent une liaison |

```php
// ✅ aucune valeur PHP
$pdo->query("SELECT id, name FROM settings WHERE active = 1");

// ✅ un nombre
$pdo->query("SELECT name FROM users WHERE id = " . (int) $_GET['id']);

// ✅ l'une de deux valeurs connues
$order = $_GET['order'] === 'name' ? 'name' : 'id';
$pdo->query("SELECT id, name FROM users ORDER BY $order");

// ✅ échappée, entre guillemets
$name = $mysqli->real_escape_string($_POST['name']);
$mysqli->query("SELECT id FROM users WHERE name = '$name'");

// ❌ SQL_INJECTION : l'échappement ne sert à rien sans guillemets (1 OR 1=1)
$id = $mysqli->real_escape_string($_GET['id']);
$mysqli->query("SELECT name FROM users WHERE id = $id");

// ❌ SQL_INJECTION : prepare() ne sert à rien quand la valeur est déjà dans le texte
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = " . $_GET['id']);

// ❌ SQL_INJECTION : l'entrée arrive par une fonction
function searchTerm(): string {
    return trim($_GET['q']);
}
$pdo->query("SELECT id FROM products WHERE name LIKE '%" . searchTerm() . "%'");
```

Les marques ne concernent que l'injection. D'autres règles peuvent tout de même signaler quelque chose sur la même ligne.

<a id="silencing-findings"></a>
## Masquer des signalements

Chaque signalement affiche le nom de sa règle : dans le survol, dans le panneau Problèmes et dans le rapport de sécurité.
Les corrections rapides écrivent ces commentaires à votre place.

```php
// sqlens-ignore-next-line SELECT_STAR
$rows = $pdo->query("SELECT * FROM settings");

// sqlens-ignore-next-line SELECT_STAR, LIMIT_NO_ORDER_BY -- dix lignes quelconques suffisent
$sample = $pdo->query("SELECT * FROM logs LIMIT 10");

$pdo->query("SELECT * FROM cache"); // sqlens-ignore-line SELECT_STAR

/* sqlens-ignore-file N_PLUS_ONE */
```

- `sqlens-ignore-next-line` vaut pour la requête qui commence à la ligne de code suivante, `sqlens-ignore-line` pour la
  requête située sur sa propre ligne, `sqlens-ignore-file` pour le fichier entier.
- Ils fonctionnent dans les commentaires `//`, `#` et `/* */`, au début du commentaire.
- Les noms de règles sont séparés par des virgules ou des espaces. Sans nom, toutes les règles sont masquées.
- Une justification se place après ` -- `. Tout autre texte est lu comme un nom de règle, si bien qu'une faute de frappe
  ne masque rien.
- Une requête dont des signalements error ou warning sont masqués affiche **Ignored** au-dessus d'elle, et non **Safe**.

Pour désactiver une règle partout, ajoutez-la à `sqlens.disabledRules`. **SQLens: Enable All Rules** vide cette liste.

```jsonc
{
  "sqlens.disabledRules": ["SELECT_STAR", "SUGGEST_PREPARED_STMT"],
  "sqlens.frameworks": ["pdo", "mysqli"]
}
```

Les paramètres s'appliquent immédiatement, sans rechargement.

<a id="rule-reference"></a>
## Référence des règles

La sévérité indiquée est la plus élevée qu'une règle signale.

<a id="security"></a>
### Sécurité

| Règle | Sévérité | Ce qu'elle détecte |
| --- | --- | --- |
| `SQL_INJECTION` | error | Une entrée utilisateur dans le texte SQL : error pour les données de la requête HTTP, warning pour les valeurs d'environnement, info pour les données de session |
| `SPRINTF_TAINT` | warning | `sprintf()` insère dans le SQL avec `%s` une valeur d'origine inconnue |
| `WPDB_NO_PREPARE` | warning | Une requête `$wpdb` avec des valeurs d'origine inconnue, sans `$wpdb->prepare()` |
| `LARAVEL_RAW_NO_BINDING` | warning | Une expression brute avec des valeurs d'origine inconnue, sans liaisons |
| `EZSQL_NO_ESCAPE` | warning | Une requête ezSQL avec des valeurs d'origine inconnue, sans `$db->escape()` |
| `DEPRECATED_MYSQL` | error | Fonctions `mysql_*`, supprimées en PHP 7 |
| `STACKED_QUERIES` | error | Plusieurs instructions dans une seule chaîne |
| `FILE_OPERATION` | error | `LOAD_FILE()`, `INTO OUTFILE`, `INTO DUMPFILE` |
| `DDL_IN_APP` | error | `GRANT` ou `REVOKE` dans le code applicatif |
| `TIMING_ATTACK` | error | `SLEEP()` ou `BENCHMARK()` |
| `HARDCODED_CREDENTIALS` | error | Un mot de passe, un jeton ou une clé d'API écrits dans le SQL |
| `PLAINTEXT_PASSWORD` | warning | Un mot de passe comparé en SQL au lieu d'utiliser `password_verify()` |
| `INFO_SCHEMA_ACCESS` | warning | Requêtes sur `information_schema` |

<a id="data-safety"></a>
### Sûreté des données

| Règle | Sévérité | Ce qu'elle détecte |
| --- | --- | --- |
| `UPDATE_NO_WHERE` | error | `UPDATE` sans `WHERE` ; warning quand la condition est toujours vraie ou vient de PHP |
| `DELETE_NO_WHERE` | error | `DELETE` sans `WHERE`, avec les mêmes exceptions |
| `DESTRUCTIVE_DDL` | error | `DROP TABLE`, `DROP DATABASE`, `TRUNCATE` |
| `ALTER_DROP_COLUMN` | error | `ALTER TABLE ... DROP COLUMN` |
| `RENAME_TABLE` | warning | `RENAME TABLE`, `ALTER TABLE ... RENAME TO` |
| `INSERT_NO_COLUMNS` | warning | `INSERT INTO t VALUES (...)` sans liste de colonnes |
| `REPLACE_STATEMENT` | warning | `REPLACE INTO`, qui supprime des lignes avant d'insérer |
| `ERROR_DISCLOSURE` | warning | Une erreur de base de données montrée au visiteur, comme dans `die(mysqli_error($db))` |

<a id="correctness"></a>
### Exactitude

| Règle | Sévérité | Ce qu'elle détecte |
| --- | --- | --- |
| `NULL_COMPARISON` | error | `= NULL`, `!= NULL`, `<> NULL`, qui ne sont jamais vrais |
| `GROUP_BY_NON_AGGREGATED` | warning | Des colonnes sélectionnées qui ne sont ni groupées ni agrégées, ni fixées par une clé groupée |
| `HAVING_NO_GROUP_BY` | warning | `HAVING` sans `GROUP BY` ni agrégat |
| `MIXED_AND_OR_PRECEDENCE` | warning | `AND` et `OR` mélangés sans parenthèses |
| `AMBIGUOUS_COLUMN` | info | `id`, `name`, `status`, ... sans nom de table dans une jointure |
| `BETWEEN_DATETIME` | info | `BETWEEN '2026-01-01' AND '2026-01-31'`, qui manque l'essentiel du dernier jour |
| `CASE_NO_ELSE` | info | `CASE` sans `ELSE`, qui donne `NULL` |
| `COUNT_COLUMN_SEMANTICS` | info | `COUNT(column)`, qui ignore les `NULL` |
| `LIMIT_NO_ORDER_BY` | info | `LIMIT` sans `ORDER BY`, sauf si la condition ne trouve de toute façon qu'une ligne |
| `NOT_IN_NULLABLE` | info | `NOT IN (SELECT ...)`, qui ne trouve rien dès que la liste contient un `NULL` |
| `REDUNDANT_DISTINCT` | info | `DISTINCT` sur des lignes que `GROUP BY` rend déjà uniques |

<a id="performance"></a>
### Performance

| Règle | Sévérité | Ce qu'elle détecte |
| --- | --- | --- |
| `SELECT_STAR` | warning | `SELECT *` |
| `N_PLUS_ONE` | warning | Une requête dans une boucle |
| `ORDER_BY_RAND` | warning | `ORDER BY RAND()` |
| `LEADING_WILDCARD` | warning | `LIKE '%...'`, qui ne peut pas utiliser d'index |
| `FUNCTION_ON_COLUMN` | warning | `WHERE DATE(col) = ...`, qui ne peut pas utiliser d'index |
| `LARGE_OFFSET` | warning | `OFFSET` de 1000 ou plus |
| `CARTESIAN_JOIN` | warning | `FROM a, b` sans `WHERE` |
| `CORRELATED_SUBQUERY` | warning | Une sous-requête réexécutée pour chaque ligne de la requête externe |
| `OR_EXPLOSION` | warning | Trois `OR` ou plus |
| `EZSQL_CACHE_BYPASS` | warning | `RAND()` ou `NOW()` avec ezSQL, dont le cache répète sans cesse le premier résultat |
| `COUNT_FOR_EXISTS` | info | `COUNT(*)` qui n'est comparé qu'à 0 |
| `OLD_STYLE_JOIN` | info | `FROM a, b` avec la condition de jointure dans le `WHERE` |
| `UNION_VS_UNION_ALL` | info | `UNION` là où `UNION ALL` peut suffire |

<a id="best-practice"></a>
### Bonnes pratiques

| Règle | Sévérité | Ce qu'elle détecte |
| --- | --- | --- |
| `SELECT_FOR_UPDATE_NO_TX` | warning | `FOR UPDATE` ou `LOCK IN SHARE MODE` sans transaction autour |
| `EZSQL_ERROR_SUPPRESSION` | warning | `$db->hide_errors()` |
| `EZSQL_DEPRECATED_METHOD` | warning | `$db->debug()` ou `$db->vardump()` laissés dans le code |
| `SUGGEST_PREPARED_STMT` | info | Des valeurs PHP dans le texte SQL sans liaison, quand aucune règle de sécurité ne les signale |
| `SUGGEST_EXPLICIT_COLUMNS` | info | `SELECT *` dans une sous-requête |
| `SUGGEST_KEYSET_PAGINATION` | info | `OFFSET` entre 100 et 999 |
| `SUGGEST_CTE` | info | Des sous-requêtes imbriquées sur deux niveaux ou plus |

<a id="settings"></a>
## Paramètres

| Paramètre | Valeur par défaut | Description |
| --- | --- | --- |
| `sqlens.enable` | `true` | Active ou désactive SQLens |
| `sqlens.disabledRules` | `[]` | Règles qui ne sont jamais signalées |
| `sqlens.frameworks` | toutes | [API](#supported-php-database-apis) à analyser |
| `sqlens.codeLens.enabled` | `true` | Affiche les actions au-dessus des requêtes |
| `sqlens.codeLens.actions` | les quatre | Lesquelles : `preview`, `explain`, `copy`, `safety` |
| `sqlens.workspaceScan.exclude` | `vendor`, `node_modules`, `storage`, `cache` | Dossiers que *SQL Queries* ignore (motifs glob) |
| `sqlens.workspaceScan.maxFiles` | `2000` | Nombre maximal de fichiers PHP que lit *SQL Queries* |
| `sqlens.preview.enabled` | `false` | Autorise *Preview* et *Explain* à utiliser la base de données |
| `sqlens.preview.rowLimit` | `5` | Nombre de lignes d'un aperçu (1 à 100) |
| `sqlens.preview.timeoutMs` | `2000` | Temps limite pour une requête en millisecondes (500 à 10000) |
| `sqlens.preview.allowNonSelect` | `false` | Autorise `EXPLAIN` pour `INSERT`, `UPDATE` et `DELETE` ; ils ne sont pas exécutés |
| `sqlens.schema.driver` | `mysql` | `mysql` (aussi pour MariaDB) ou `postgresql` |
| `sqlens.schema.host` | `127.0.0.1` | Serveur |
| `sqlens.schema.port` | 3306 ou 5432 | Port ; la valeur par défaut dépend du pilote |
| `sqlens.schema.database` | `app_db` | Base de données |
| `sqlens.schema.user` | `readonly` | Utilisateur ; il ne devrait avoir que le droit de lecture |
| `sqlens.schema.password` | `""` | Mot de passe en clair. Préférez : **SQLens: Set Database Password** |
| `sqlens.schema.ssl` | `disable` | `disable`, `require` (chiffré) ou `verify` (chiffré, et le certificat doit être valide pour le serveur) |
| `sqlens.schema.sslCaFile` | `""` | Fichier PEM contenant le certificat de l'autorité (CA) pour `verify` |

<a id="live-database-optional"></a>
## Base de données en direct (facultative)

SQLens ne se connecte à rien tant que vous ne le lui demandez pas :

1. Renseignez `sqlens.schema.*` et réglez `sqlens.preview.enabled` sur `true`.
2. Exécutez **SQLens: Set Database Password**. Le mot de passe est conservé dans le stockage de secrets de VS Code (le
   trousseau de votre système), séparément pour chaque serveur et utilisateur, et non dans `settings.json`.
3. Cliquez sur **Preview** ou **Explain** au-dessus d'une requête. Pour les placeholders et les variables PHP, SQLens
   vous demande une valeur.

Ce qui protège vos données :

- **Lecture seulement.** Preview exécute un seul `SELECT`. Les instructions qui écrivent, verrouillent des lignes,
  écrivent des fichiers ou appellent des fonctions à effets de bord sont refusées, tout comme plusieurs instructions dans
  une seule chaîne.
- **`EXPLAIN` sans `ANALYZE`**, qui planifie une instruction mais ne l'exécute jamais.
- **Toujours annulé.** Les deux s'exécutent dans une transaction qui est annulée ; pour `SELECT`, elle est aussi en
  lecture seule.
- **Les valeurs sont liées**, jamais écrites dans le texte SQL. Les noms de tables ou de colonnes qui viennent de PHP ne
  peuvent pas être liés : ces requêtes sont donc refusées.
- **Des limites.** Au plus `rowLimit` lignes, un temps limite qui met aussi fin à la requête sur le serveur, et pas plus
  de 32 Mo de résultats.
- **Les projets ne peuvent pas se connecter d'eux-mêmes.** En mode restreint, il n'y a aucun accès en direct. Dans un
  espace de travail approuvé, SQLens demande confirmation avant de se connecter quand les paramètres du projet ont activé
  l'accès en direct ou choisi le serveur auquel envoyer votre mot de passe.

Utilisez tout de même un utilisateur de base de données n'ayant que des droits de lecture. Les vérifications s'ajoutent
aux permissions de votre base de données, elles ne les remplacent pas : une fonction que quelqu'un a définie dans votre
base de données peut faire tout ce que son propriétaire a le droit de faire.

<a id="commands"></a>
## Commandes

| Commande | Ce qu'elle fait |
| --- | --- |
| `SQLens: Refresh Queries` | Analyse à nouveau les fichiers ouverts et relit l'espace de travail |
| `SQLens: Enable All Rules` | Vide `sqlens.disabledRules` |
| `SQLens: Set Database Password` | Enregistre le mot de passe pour le serveur et l'utilisateur actuels |
| `SQLens: Clear Database Password` | Le supprime, et propose de supprimer ceux des autres serveurs |

*Preview*, *Explain*, *Copy* et le rapport de sécurité se lancent depuis le CodeLens ou le survol d'une requête.

<a id="examples-by-framework"></a>
## Exemples par framework

<details>
<summary><b>PDO</b></summary>

```php
// ✅ requête préparée
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = ?");
$stmt->execute([$_GET['id']]);

// ✅ entre guillemets avec quote()
$pdo->query("SELECT id FROM users WHERE email = " . $pdo->quote($_POST['email']));

// ❌ SQL_INJECTION
$pdo->query("SELECT id FROM users WHERE name = '" . $_POST['name'] . "'");
```
</details>

<details>
<summary><b>MySQLi</b></summary>

```php
// ✅ requête préparée
$stmt = $mysqli->prepare("SELECT name FROM users WHERE id = ?");
$stmt->bind_param("i", $_GET['id']);

// ✅ une liste de nombres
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
// ✅ requête préparée
$wpdb->get_results($wpdb->prepare(
    "SELECT ID FROM {$wpdb->posts} WHERE post_status = %s AND post_author = %d",
    $_GET['status'],
    $_GET['author']
));

// ✅ aucune valeur PHP hormis le nom de table : prepare() n'est pas nécessaire
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = 'publish'");

// ❌ SQL_INJECTION
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '" . $_GET['status'] . "'");

// ❌ WPDB_NO_PREPARE : personne ne sait d'où vient $status
function by_status($wpdb, $status) {
    return $wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '$status'");
}
```
</details>

<details>
<summary><b>Laravel</b></summary>

```php
// ✅ liaisons
DB::select('SELECT id, name FROM users WHERE email = ?', [$request->input('email')]);
Product::whereRaw('price > ?', [$request->input('price')])->get();

// ✅ une expression brute sans valeur PHP
DB::table('orders')->select(DB::raw('COUNT(*) AS total'));

// ❌ SQL_INJECTION
Product::orderByRaw($request->input('sort'))->get();
```
</details>

<details>
<summary><b>Doctrine</b></summary>

```php
// ✅ paramètres
$conn->executeQuery('SELECT id, email FROM users WHERE id = ?', [$_GET['id']]);
$em->createQuery('SELECT u FROM App\Entity\User u WHERE u.id = :id')->setParameter('id', $_GET['id']);

// ❌ SQL_INJECTION
$conn->fetchAllAssociative("SELECT id FROM users WHERE email = '" . $_GET['email'] . "'");
```
</details>

<details>
<summary><b>ezSQL</b></summary>

```php
// ✅ échappée, entre guillemets
$search = $db->escape($_GET['search']);
$db->get_results("SELECT id, name FROM users WHERE name = '$search'");

// ❌ SQL_INJECTION
$db->get_results("SELECT id, name FROM users WHERE email = '" . $_POST['email'] . "'");

// ❌ EZSQL_ERROR_SUPPRESSION
$db->hide_errors();
```
</details>

<a id="faq-and-troubleshooting"></a>
## FAQ et dépannage

**Une requête est signalée, mais je sais qu'elle est sûre.**
Le survol montre la règle et la valeur. Quand la vérification se trouve dans un autre fichier, SQLens ne peut pas la
voir : placez `// sqlens-ignore-next-line RULE_NAME -- la raison` au-dessus de la requête, ou utilisez la correction
rapide. Quand la vérification se trouve dans le même fichier, veuillez ouvrir une issue avec un court exemple.

**Il y a trop de signalements dans un ancien projet.**
Commencez par les signalements error. Mettez les règles qui ne vous intéressent pas dans `sqlens.disabledRules`, et
`/* sqlens-ignore-file RULE_NAME */` en tête des fichiers générés.

**Preview refuse ma requête.**
Le message indique pourquoi. Les raisons habituelles sont un nom de table ou de colonne qui vient de PHP
(`ORDER BY $column`) et une valeur PHP à l'intérieur d'un texte plus long (`'%$term%'`) : ni l'un ni l'autre ne peut être
envoyé comme paramètre. Copiez la requête, renseignez la valeur et exécutez-la dans votre client de base de données.

**La vue SQL Queries n'affiche pas un fichier.**
Elle lit les fichiers `.php`, `.phtml` et `.inc`, dans la limite de `sqlens.workspaceScan.maxFiles`, sans les dossiers de
`sqlens.workspaceScan.exclude` ni ce que `files.exclude` masque. Les autres fonctionnalités marchent dans tous les
fichiers PHP que vous ouvrez.

**SQLens envoie-t-il mon code quelque part ?**
Non. Il n'y a pas de télémétrie, et l'analyse s'exécute sur votre ordinateur. La seule connexion est celle vers la base
de données que vous configurez.

<a id="known-limitations"></a>
## Limitations connues

- SQLens examine un seul fichier à la fois. Ce que renvoie une fonction, une classe ou un fichier inclus est inconnu
  quand il est défini ailleurs.
- Les query builders (`where()` dans Eloquent, le QueryBuilder de Doctrine) ne sont pas analysés, à l'exception de leurs
  expressions brutes.
- Les règles lisent le texte SQL. Elles ne savent rien de vos tables : un conseil sur les index est donc une supposition
  que `EXPLAIN` peut confirmer.
- Les règles connaissent surtout la syntaxe de MySQL, puis celle de PostgreSQL. Une syntaxe particulière à d'autres bases
  de données peut passer inaperçue.

<a id="development"></a>
## Développement

Il vous faut Node.js 24 (la version 22.22 ou ultérieure convient aussi) et VS Code 1.103 ou ultérieur.

```bash
git clone https://github.com/aliyilmazco/sqlens.git
cd sqlens
npm install
npm run compile      # types, lint, bundle
npm run watch        # recompile après chaque modification
npm test             # tous les tests, dans VS Code
```

Appuyez sur <kbd>F5</kbd> dans VS Code pour essayer vos changements dans une deuxième fenêtre. `test-project/` contient
des fichiers PHP avec des requêtes sûres et non sûres.

```text
src/
├── extension.ts           activation, commandes, paramètres, événements
├── analysis/
│   ├── phpParse.ts        analyse le PHP en cours de modification
│   ├── phpAst.ts          trouve les appels qui exécutent du SQL
│   ├── core*.ts           flux de données : quelles valeurs atteignent le texte SQL
│   ├── suppression.ts     commentaires sqlens-ignore
│   └── rules/             les règles, par catégorie
├── providers/             problèmes, survol, CodeLens, corrections rapides, SQL Queries
├── ui/                    SQL Explain Plan
└── db/                    base de données en direct : vérifications, paramètres, TLS, pilotes
```

<a id="contributing"></a>
## Contribuer

Les contributions sont les bienvenues, voir [CONTRIBUTING.md](../../CONTRIBUTING.md). Les signalements de fausses alertes
et d'injections non détectées sont les plus utiles : quelques lignes de PHP suffisent.

<a id="license"></a>
## Licence

[MIT](../../LICENSE)

SQLens utilise [php-parser](https://github.com/glayzzle/php-parser) pour lire le PHP, ainsi que
[mysql2](https://github.com/sidorares/node-mysql2) et [node-postgres](https://github.com/brianc/node-postgres) pour
communiquer avec les bases de données.
