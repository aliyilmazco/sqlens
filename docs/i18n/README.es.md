<p align="center">
  <img src="../../images/icon.png" alt="Logotipo de SQLens" width="96" height="96">
</p>

<h1 align="center">SQLens</h1>

<p align="center">
  <b>Encuentra problemas de inyección SQL, pérdida de datos y rendimiento en el SQL de tu código PHP mientras escribes.</b>
</p>

<p align="center">
  <a href="../../LICENSE"><img alt="Licencia: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="VS Code 1.103+" src="https://img.shields.io/badge/VS%20Code-1.103%2B-007ACC.svg">
  <img alt="PHP" src="https://img.shields.io/badge/PHP-PDO%20%7C%20MySQLi%20%7C%20WordPress%20%7C%20Laravel%20%7C%20Doctrine%20%7C%20ezSQL-777BB4.svg">
  <img alt="El análisis se ejecuta en local" src="https://img.shields.io/badge/analysis-100%25%20local-2ea44f.svg">
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <a href="README.tr.md">Türkçe</a> ·
  <b>Español</b> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center"><i>Esta es una traducción. Si hay diferencias, la referencia es el <a href="../../README.md">README en inglés</a>.</i></p>

<p align="center">
  <img src="../images/editor-overview.png" alt="SQLens en el editor: acciones de CodeLens encima de cada consulta y subrayados ondulados bajo las que tienen riesgo" width="900">
</p>

SQLens analiza tus archivos PHP, encuentra el SQL que se pasa a una API de base de datos y lo comprueba con 52 reglas,
desde la inyección SQL hasta un `UPDATE` sin `WHERE`. Todo se ejecuta localmente dentro de VS Code. La conexión a una
base de datos es opcional y solo se usa cuando pides una vista previa en vivo o un `EXPLAIN`.

<a id="contents"></a>
## Contenido

- [Lo más destacado](#highlights)
- [Inicio rápido](#quick-start)
- [API de base de datos de PHP compatibles](#supported-php-database-apis)
- [Funciones](#features)
- [Cómo decide SQLens si una consulta es segura](#how-sqlens-decides-whether-a-query-is-safe)
- [Silenciar hallazgos](#silencing-findings)
- [Referencia de reglas](#rule-reference)
- [Ajustes](#settings)
- [Base de datos en vivo (opcional)](#live-database-optional)
- [Comandos](#commands)
- [Ejemplos por framework](#examples-by-framework)
- [Preguntas frecuentes y solución de problemas](#faq-and-troubleshooting)
- [Limitaciones conocidas](#known-limitations)
- [Desarrollo](#development)
- [Contribuir](#contributing)
- [Licencia](#license)

<a id="highlights"></a>
## Lo más destacado

- **Lee PHP, no solo cadenas.** El SQL que se arma a partir de fragmentos se sigue a través de variables, `.=`,
  interpolación, heredoc, `sprintf()`, arrays, bucles y ramas, y a través de las funciones, los métodos y los objetos del
  mismo archivo.
- **Inyección SQL con pocas falsas alarmas.** La entrada se rastrea desde la petición hasta el texto SQL. Una conversión
  de tipo, una función de escape o una comprobación con `in_array()` solo cuenta para el valor que protege, y solo donde
  lo protege.
- **52 reglas** en cinco categorías: seguridad, protección de datos, corrección, rendimiento y buenas prácticas.
- **Hallazgos sobre los que puedes actuar.** Las correcciones rápidas reescriben el SQL, un comentario silencia una
  consulta, un ajuste desactiva una regla.
- **Base de datos en vivo opcional.** Obtén una vista previa de las primeras filas de un `SELECT`, o consulta su plan
  `EXPLAIN` de MySQL, MariaDB o PostgreSQL, siempre en una transacción que se revierte.

<a id="quick-start"></a>
## Inicio rápido

1. Instala **SQLens** y abre una carpeta con archivos PHP.
2. Abre un archivo `.php`. Las consultas muestran acciones de CodeLens y los hallazgos aparecen en el panel
   **Problemas**.
3. Pasa el cursor sobre una consulta para ver su análisis. Pulsa <kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+<kbd>.</kbd> sobre un
   hallazgo para ver las correcciones rápidas.
4. Opcional: conecta una [base de datos](#live-database-optional) para obtener resultados en vivo.

<a id="supported-php-database-apis"></a>
## API de base de datos de PHP compatibles

| API | Id | Llamadas detectadas |
| --- | --- | --- |
| PDO | `pdo` | `->query()`, `->prepare()`, `->exec()` |
| MySQLi | `mysqli` | `->query()`, `->prepare()`, `->real_query()`, `->multi_query()`, `->execute_query()` y las funciones `mysqli_*` |
| WordPress | `wordpress` | `$wpdb->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()`, `->prepare()` |
| Laravel | `laravel-db` | `DB::select()`, `insert()`, `update()`, `delete()`, `statement()`, `unprepared()`, también después de `DB::connection()`; `DB::raw()`, `whereRaw()`, `selectRaw()`, `orderByRaw()`, `groupByRaw()`, `havingRaw()`, `fromRaw()` |
| Doctrine | `doctrine` | `executeQuery()`, `executeStatement()`, `fetchAllAssociative()`, `fetchAssociative()`, `fetchOne()`, ..., `createQuery()`, `createNativeQuery()` |
| ezSQL | `ezsql` | `$db->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()` |
| PostgreSQL | `pgsql` | `pg_query()`, `pg_query_params()`, `pg_prepare()` y sus variantes `pg_send_*` |
| SQL Server | `sqlsrv` | `sqlsrv_query()`, `sqlsrv_prepare()`, `mssql_query()` |
| Oracle | `oci8` | `oci_parse()` |
| ODBC | `odbc` | `odbc_exec()`, `odbc_prepare()` |
| IBM Db2 | `db2` | `db2_exec()`, `db2_prepare()` |
| Antigua extensión `mysql` | `mysql` | `mysql_query()`, `mysql_unbuffered_query()`, `mysql_db_query()` (eliminadas en PHP 7) |

El ajuste `sqlens.frameworks` admite estos ids y desactiva las API que no usas.

También se encuentran las consultas de CodeIgniter, Yii, CakePHP, Joomla, Drupal, Moodle, phpBB, PrestaShop, Magento,
Laminas, ADOdb, RedBean, MeekroDB y SQLite3, así como las llamadas a funciones con nombres como `db_query()` o
`run_query()`. No tienen id y siempre se analizan.

También cuenta una función o un método del mismo archivo que ejecuta el SQL que recibe: SQLens comprueba cada una de sus
llamadas, por ejemplo `$this->fetchAll("SELECT ...")` o `run($conn, "SELECT ...")`.

<a id="features"></a>
## Funciones

<a id="problems"></a>
### Problemas

Cada hallazgo es un problema normal de VS Code que lleva la regla como código, así que puedes filtrarlos, ordenarlos y
recorrerlos como los errores de compilación.

<p align="center"><img src="../images/problems-panel.png" alt="Hallazgos de SQLens en el panel Problemas" width="900"></p>

<a id="hover"></a>
### Información al pasar el cursor

Pasa el cursor sobre una consulta para ver su tipo, sus tablas y columnas, lo que se sabe de los valores PHP que
contiene y cada hallazgo con el nombre de su regla y una sugerencia.

<p align="center"><img src="../images/hover.png" alt="Ventana emergente con el análisis de una consulta y sus hallazgos" width="640"></p>

<a id="codelens"></a>
### CodeLens

Encima de cada consulta: **Preview** (para `SELECT`), **Explain**, **Copy** y su estado: **Safe**, **Warning**,
**Error** o **Ignored**. El estado abre el informe de seguridad completo. `sqlens.codeLens.actions` elige cuáles se
muestran.

<a id="quick-fixes"></a>
### Correcciones rápidas

<p align="center"><img src="../images/quick-fix.png" alt="Menú de corrección rápida con una reescritura, dos acciones para ignorar y una acción que desactiva la regla" width="760"></p>

- **Reescrituras**: `= NULL` a `IS NULL`, eliminación de un `DISTINCT` redundante, `UNION` a `UNION ALL`, `COUNT(*)` a
  `EXISTS`. Se ofrecen cuando el SQL es una única cadena simple, de modo que la edición es exacta.
- **Ignorar la regla para esta consulta** o **en este archivo**: escribe el [comentario](#silencing-findings) por ti.
- **Desactivar la regla en esta área de trabajo**: la añade a `sqlens.disabledRules`. El mensaje que aparece después
  permite deshacerlo.

<a id="safety-report"></a>
### Informe de seguridad

Haz clic en el estado que aparece encima de una consulta para obtener un informe con todo lo que SQLens sabe de ella.

<p align="center"><img src="../images/safety-report.png" alt="Informe de seguridad en el panel de salida" width="820"></p>

<a id="sql-queries-and-sql-explain-plan"></a>
### SQL Queries y SQL Explain Plan

Dos vistas en el Explorador. **SQL Queries** enumera las consultas del área de trabajo por archivo, sin `vendor/`,
`node_modules/`, cachés ni lo que oculta `files.exclude`. **SQL Explain Plan** muestra el resultado de *Explain*: el plan
de tu base de datos o, si no hay ninguna conectada, lo que se puede deducir del SQL.

<p align="center"><img src="../images/sidebar-views.png" alt="Las vistas SQL Queries y SQL Explain Plan en el Explorador" width="560"></p>

<a id="how-sqlens-decides-whether-a-query-is-safe"></a>
## Cómo decide SQLens si una consulta es segura

Una consulta sin valores PHP nunca es una inyección. Para cada valor PHP que hay en el texto SQL, SQLens mira de dónde
viene y qué le ha pasado por el camino:

| Valor PHP | Se trata como |
| --- | --- |
| Literales, constantes, casos de enum, `$wpdb->prefix`, `$wpdb->posts`, nombres de tablas en propiedades como `$this->table` | Parte del código |
| `(int)` y `(float)`, `intval()`, `absint()`, `count()`, aritmética, `sprintf()` con `%d`, parámetros tipados como `int`, `float` o `bool` | Un número: seguro |
| Comprobado con `ctype_digit()`, `is_numeric()`, `in_array()` o `isset()` contra una lista fija, `match`, `switch`, un `preg_match()` anclado, `filter_var()` con `FILTER_VALIDATE_INT` | Seguro donde la comprobación se ha superado, por ejemplo después de `if (!ctype_digit($id)) { exit; }` |
| `implode(',', array_map('intval', $ids))`, o una lista de `?` para `IN (...)` | Seguro |
| `md5()`, `hash()`, `uniqid()`, `date()` | Letras y dígitos: seguro |
| `PDO::quote()`, `pg_escape_literal()` | Seguro: añaden las comillas ellos mismos |
| `real_escape_string()`, `esc_sql()`, `$db->escape()`, `addslashes()` | Seguro solo entre comillas SQL y solo en las bases de datos para las que están hechas: en PostgreSQL y SQLite una barra invertida no escapa una comilla |
| `$_GET`, `$_POST`, `$_REQUEST`, `$_COOKIE`, `$_FILES` y el contenido de los archivos subidos, `php://input`, `$argv`, la URL y las cabeceras en `$_SERVER`; los objetos de petición de Laravel, Symfony, PSR-7, WordPress, CodeIgniter, CakePHP, Yii, Joomla, Drupal y phpBB; los parámetros de ruta; los parámetros de las acciones en controladores de Yii, Zend, CakePHP y CodeIgniter 3; las propiedades públicas de los componentes de Livewire | Entrada del usuario: **error** |
| El resto de `$_SERVER`, `$_ENV`, `getenv()`; los argumentos de los comandos de consola; los parámetros de texto de los métodos de otros controladores | Entorno o posible entrada: **warning** |
| `$_SESSION` | Sesión: **info** |
| Cualquier otra cosa, como un valor de otro archivo | Desconocido: no se informa de ninguna inyección, pero `WPDB_NO_PREPARE`, `LARAVEL_RAW_NO_BINDING` y reglas similares piden enlazar el valor |

```php
// ✅ sin valores PHP
$pdo->query("SELECT id, name FROM settings WHERE active = 1");

// ✅ un número
$pdo->query("SELECT name FROM users WHERE id = " . (int) $_GET['id']);

// ✅ uno de dos valores conocidos
$order = $_GET['order'] === 'name' ? 'name' : 'id';
$pdo->query("SELECT id, name FROM users ORDER BY $order");

// ✅ escapado, entre comillas
$name = $mysqli->real_escape_string($_POST['name']);
$mysqli->query("SELECT id FROM users WHERE name = '$name'");

// ❌ SQL_INJECTION: escapar no sirve sin comillas (1 OR 1=1)
$id = $mysqli->real_escape_string($_GET['id']);
$mysqli->query("SELECT name FROM users WHERE id = $id");

// ❌ SQL_INJECTION: prepare() no sirve cuando el valor ya está en el texto
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = " . $_GET['id']);

// ❌ SQL_INJECTION: la entrada llega a través de una función
function searchTerm(): string {
    return trim($_GET['q']);
}
$pdo->query("SELECT id FROM products WHERE name LIKE '%" . searchTerm() . "%'");
```

Las marcas se refieren solo a la inyección. Otras reglas pueden tener algo que decir sobre la misma línea.

<a id="silencing-findings"></a>
## Silenciar hallazgos

Cada hallazgo muestra el nombre de su regla: en la ventana emergente, en el panel Problemas y en el informe de
seguridad. Las correcciones rápidas escriben estos comentarios por ti.

```php
// sqlens-ignore-next-line SELECT_STAR
$rows = $pdo->query("SELECT * FROM settings");

// sqlens-ignore-next-line SELECT_STAR, LIMIT_NO_ORDER_BY -- sirven diez filas cualesquiera
$sample = $pdo->query("SELECT * FROM logs LIMIT 10");

$pdo->query("SELECT * FROM cache"); // sqlens-ignore-line SELECT_STAR

/* sqlens-ignore-file N_PLUS_ONE */
```

- `sqlens-ignore-next-line` es para la consulta que empieza en la siguiente línea de código, `sqlens-ignore-line` para la
  consulta de su misma línea y `sqlens-ignore-file` para todo el archivo.
- Funcionan en comentarios `//`, `#` y `/* */`, al principio del comentario.
- Los nombres de reglas se separan con comas o espacios. Sin ningún nombre, se silencian todas las reglas.
- El motivo va después de ` -- `. Cualquier otro texto se lee como nombre de regla, así que una errata no silencia nada.
- Una consulta con errores (error) o advertencias (warning) silenciados muestra **Ignored** encima, no **Safe**.

Para desactivar una regla en todas partes, añádela a `sqlens.disabledRules`. **SQLens: Enable All Rules** vacía esa
lista.

```jsonc
{
  "sqlens.disabledRules": ["SELECT_STAR", "SUGGEST_PREPARED_STMT"],
  "sqlens.frameworks": ["pdo", "mysqli"]
}
```

Los ajustes se aplican al momento, sin recargar.

<a id="rule-reference"></a>
## Referencia de reglas

La severidad indicada es la más alta que notifica cada regla.

<a id="security"></a>
### Seguridad

| Regla | Severidad | Qué encuentra |
| --- | --- | --- |
| `SQL_INJECTION` | error | Entrada del usuario en el texto SQL: error para datos de la petición, warning para valores de entorno, info para datos de sesión |
| `SPRINTF_TAINT` | warning | `sprintf()` mete en el SQL con `%s` un valor de origen desconocido |
| `WPDB_NO_PREPARE` | warning | Una consulta de `$wpdb` con valores de origen desconocido, sin `$wpdb->prepare()` |
| `LARAVEL_RAW_NO_BINDING` | warning | Una expresión en crudo con valores de origen desconocido, sin parámetros enlazados |
| `EZSQL_NO_ESCAPE` | warning | Una consulta de ezSQL con valores de origen desconocido, sin `$db->escape()` |
| `DEPRECATED_MYSQL` | error | Funciones `mysql_*`, eliminadas en PHP 7 |
| `STACKED_QUERIES` | error | Varias sentencias en una sola cadena |
| `FILE_OPERATION` | error | `LOAD_FILE()`, `INTO OUTFILE`, `INTO DUMPFILE` |
| `DDL_IN_APP` | error | `GRANT` o `REVOKE` en el código de la aplicación |
| `TIMING_ATTACK` | error | `SLEEP()` o `BENCHMARK()` |
| `HARDCODED_CREDENTIALS` | error | Una contraseña, un token o una clave de API escritos en el SQL |
| `PLAINTEXT_PASSWORD` | warning | Una contraseña comparada en SQL en lugar de con `password_verify()` |
| `INFO_SCHEMA_ACCESS` | warning | Consultas sobre `information_schema` |

<a id="data-safety"></a>
### Protección de datos

| Regla | Severidad | Qué encuentra |
| --- | --- | --- |
| `UPDATE_NO_WHERE` | error | `UPDATE` sin `WHERE`; warning cuando la condición siempre es verdadera o viene de PHP |
| `DELETE_NO_WHERE` | error | `DELETE` sin `WHERE`, con las mismas excepciones |
| `DESTRUCTIVE_DDL` | error | `DROP TABLE`, `DROP DATABASE`, `TRUNCATE` |
| `ALTER_DROP_COLUMN` | error | `ALTER TABLE ... DROP COLUMN` |
| `RENAME_TABLE` | warning | `RENAME TABLE`, `ALTER TABLE ... RENAME TO` |
| `INSERT_NO_COLUMNS` | warning | `INSERT INTO t VALUES (...)` sin lista de columnas |
| `REPLACE_STATEMENT` | warning | `REPLACE INTO`, que borra filas antes de insertar |
| `ERROR_DISCLOSURE` | warning | Un error de la base de datos que se muestra al visitante, como en `die(mysqli_error($db))` |

<a id="correctness"></a>
### Corrección

| Regla | Severidad | Qué encuentra |
| --- | --- | --- |
| `NULL_COMPARISON` | error | `= NULL`, `!= NULL`, `<> NULL`, que nunca son verdaderos |
| `GROUP_BY_NON_AGGREGATED` | warning | Columnas seleccionadas que no están agrupadas ni agregadas, ni determinadas por una clave agrupada |
| `HAVING_NO_GROUP_BY` | warning | `HAVING` sin `GROUP BY` ni una función de agregación |
| `MIXED_AND_OR_PRECEDENCE` | warning | `AND` y `OR` mezclados sin paréntesis |
| `AMBIGUOUS_COLUMN` | info | `id`, `name`, `status`, ... sin nombre de tabla en un join |
| `BETWEEN_DATETIME` | info | `BETWEEN '2026-01-01' AND '2026-01-31'`, que se deja fuera casi todo el último día |
| `CASE_NO_ELSE` | info | `CASE` sin `ELSE`, que da `NULL` |
| `COUNT_COLUMN_SEMANTICS` | info | `COUNT(column)`, que omite los `NULL` |
| `LIMIT_NO_ORDER_BY` | info | `LIMIT` sin `ORDER BY`, salvo que la condición encuentre una sola fila de todos modos |
| `NOT_IN_NULLABLE` | info | `NOT IN (SELECT ...)`, que no encuentra nada en cuanto la lista tiene un `NULL` |
| `REDUNDANT_DISTINCT` | info | `DISTINCT` sobre filas que `GROUP BY` ya hace únicas |

<a id="performance"></a>
### Rendimiento

| Regla | Severidad | Qué encuentra |
| --- | --- | --- |
| `SELECT_STAR` | warning | `SELECT *` |
| `N_PLUS_ONE` | warning | Una consulta dentro de un bucle |
| `ORDER_BY_RAND` | warning | `ORDER BY RAND()` |
| `LEADING_WILDCARD` | warning | `LIKE '%...'`, que no puede usar un índice |
| `FUNCTION_ON_COLUMN` | warning | `WHERE DATE(col) = ...`, que no puede usar un índice |
| `LARGE_OFFSET` | warning | `OFFSET` de 1000 o más |
| `CARTESIAN_JOIN` | warning | `FROM a, b` sin `WHERE` |
| `CORRELATED_SUBQUERY` | warning | Una subconsulta que se vuelve a ejecutar para cada fila de la consulta externa |
| `OR_EXPLOSION` | warning | Tres o más `OR` |
| `EZSQL_CACHE_BYPASS` | warning | `RAND()` o `NOW()` con ezSQL, cuya caché sigue repitiendo el primer resultado |
| `COUNT_FOR_EXISTS` | info | `COUNT(*)` que solo se compara con 0 |
| `OLD_STYLE_JOIN` | info | `FROM a, b` con la condición del join en `WHERE` |
| `UNION_VS_UNION_ALL` | info | `UNION` donde `UNION ALL` puede bastar |

<a id="best-practice"></a>
### Buenas prácticas

| Regla | Severidad | Qué encuentra |
| --- | --- | --- |
| `SELECT_FOR_UPDATE_NO_TX` | warning | `FOR UPDATE` o `LOCK IN SHARE MODE` sin una transacción alrededor |
| `EZSQL_ERROR_SUPPRESSION` | warning | `$db->hide_errors()` |
| `EZSQL_DEPRECATED_METHOD` | warning | `$db->debug()` o `$db->vardump()` olvidados en el código |
| `SUGGEST_PREPARED_STMT` | info | Valores PHP en el texto SQL sin enlazar, cuando ninguna regla de seguridad los notifica |
| `SUGGEST_EXPLICIT_COLUMNS` | info | `SELECT *` en una subconsulta |
| `SUGGEST_KEYSET_PAGINATION` | info | `OFFSET` entre 100 y 999 |
| `SUGGEST_CTE` | info | Subconsultas anidadas a dos o más niveles de profundidad |

<a id="settings"></a>
## Ajustes

| Ajuste | Valor predeterminado | Descripción |
| --- | --- | --- |
| `sqlens.enable` | `true` | Activa o desactiva SQLens |
| `sqlens.disabledRules` | `[]` | Reglas que nunca se notifican |
| `sqlens.frameworks` | todas | [API](#supported-php-database-apis) que se analizan |
| `sqlens.codeLens.enabled` | `true` | Muestra las acciones encima de las consultas |
| `sqlens.codeLens.actions` | las cuatro | Cuáles: `preview`, `explain`, `copy`, `safety` |
| `sqlens.workspaceScan.exclude` | `vendor`, `node_modules`, `storage`, `cache` | Carpetas que *SQL Queries* omite (patrones glob) |
| `sqlens.workspaceScan.maxFiles` | `2000` | Máximo de archivos PHP que lee *SQL Queries* |
| `sqlens.preview.enabled` | `false` | Permite que *Preview* y *Explain* usen la base de datos |
| `sqlens.preview.rowLimit` | `5` | Filas de una vista previa (de 1 a 100) |
| `sqlens.preview.timeoutMs` | `2000` | Límite de tiempo para una consulta en milisegundos (de 500 a 10000) |
| `sqlens.preview.allowNonSelect` | `false` | Permite `EXPLAIN` para `INSERT`, `UPDATE` y `DELETE`; no se ejecutan |
| `sqlens.schema.driver` | `mysql` | `mysql` (también para MariaDB) o `postgresql` |
| `sqlens.schema.host` | `127.0.0.1` | Servidor |
| `sqlens.schema.port` | 3306 o 5432 | Puerto; el valor predeterminado depende del controlador |
| `sqlens.schema.database` | `app_db` | Base de datos |
| `sqlens.schema.user` | `readonly` | Usuario; solo debería tener permiso de lectura |
| `sqlens.schema.password` | `""` | Contraseña en texto plano. Mejor: **SQLens: Set Database Password** |
| `sqlens.schema.ssl` | `disable` | `disable`, `require` (cifrado) o `verify` (cifrado, y el certificado debe ser válido para el servidor) |
| `sqlens.schema.sslCaFile` | `""` | Archivo PEM con el certificado de la CA para `verify` |

<a id="live-database-optional"></a>
## Base de datos en vivo (opcional)

SQLens no se conecta a nada hasta que tú se lo pides:

1. Rellena `sqlens.schema.*` y pon `sqlens.preview.enabled` en `true`.
2. Ejecuta **SQLens: Set Database Password**. La contraseña se guarda en el almacenamiento secreto de VS Code (el llavero
   de tu sistema), por separado para cada servidor y usuario, y no en `settings.json`.
3. Haz clic en **Preview** o **Explain** encima de una consulta. Para los marcadores de posición y las variables PHP,
   SQLens pide un valor.

Qué protege tus datos:

- **Solo lectura.** Preview ejecuta un único `SELECT`. Se rechazan las sentencias que escriben, bloquean filas, escriben
  archivos o llaman a funciones con efectos secundarios, y también varias sentencias en una sola cadena.
- **`EXPLAIN` sin `ANALYZE`**, que planifica una sentencia pero nunca la ejecuta.
- **Siempre se revierte.** Ambos se ejecutan en una transacción que se revierte; para `SELECT` además es de solo lectura.
- **Los valores se enlazan**, nunca se escriben en el texto SQL. Los nombres de tablas o columnas que vienen de PHP no se
  pueden enlazar, así que esas consultas se rechazan.
- **Límites.** Como máximo `rowLimit` filas, un límite de tiempo que además termina la consulta en el servidor, y no más
  de 32 MB de resultados.
- **Los proyectos no pueden conectarse por su cuenta.** En el Modo restringido no hay acceso en vivo. En un área de
  trabajo de confianza, SQLens pregunta antes de conectarse cuando los ajustes del proyecto han activado el acceso en
  vivo o han elegido el servidor para tu contraseña.

Usa de todos modos un usuario de base de datos con permisos de solo lectura. Las comprobaciones se suman a los permisos
de tu base de datos, no los sustituyen: una función que alguien haya definido en tu base de datos puede hacer todo lo que
su propietario tenga permitido.

<a id="commands"></a>
## Comandos

| Comando | Qué hace |
| --- | --- |
| `SQLens: Refresh Queries` | Vuelve a analizar los archivos abiertos y a leer el área de trabajo |
| `SQLens: Enable All Rules` | Vacía `sqlens.disabledRules` |
| `SQLens: Set Database Password` | Guarda la contraseña para el servidor y el usuario actuales |
| `SQLens: Clear Database Password` | La elimina y ofrece eliminar las de otros servidores |

*Preview*, *Explain*, *Copy* y el informe de seguridad se inician desde el CodeLens o la ventana emergente de una
consulta.

<a id="examples-by-framework"></a>
## Ejemplos por framework

<details>
<summary><b>PDO</b></summary>

```php
// ✅ consulta preparada
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = ?");
$stmt->execute([$_GET['id']]);

// ✅ entrecomillado con quote()
$pdo->query("SELECT id FROM users WHERE email = " . $pdo->quote($_POST['email']));

// ❌ SQL_INJECTION
$pdo->query("SELECT id FROM users WHERE name = '" . $_POST['name'] . "'");
```
</details>

<details>
<summary><b>MySQLi</b></summary>

```php
// ✅ consulta preparada
$stmt = $mysqli->prepare("SELECT name FROM users WHERE id = ?");
$stmt->bind_param("i", $_GET['id']);

// ✅ una lista de números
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
// ✅ consulta preparada
$wpdb->get_results($wpdb->prepare(
    "SELECT ID FROM {$wpdb->posts} WHERE post_status = %s AND post_author = %d",
    $_GET['status'],
    $_GET['author']
));

// ✅ sin más valores PHP que el nombre de la tabla: prepare() no hace falta
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = 'publish'");

// ❌ SQL_INJECTION
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '" . $_GET['status'] . "'");

// ❌ WPDB_NO_PREPARE: nadie sabe de dónde viene $status
function by_status($wpdb, $status) {
    return $wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '$status'");
}
```
</details>

<details>
<summary><b>Laravel</b></summary>

```php
// ✅ parámetros enlazados
DB::select('SELECT id, name FROM users WHERE email = ?', [$request->input('email')]);
Product::whereRaw('price > ?', [$request->input('price')])->get();

// ✅ una expresión en crudo sin valores PHP
DB::table('orders')->select(DB::raw('COUNT(*) AS total'));

// ❌ SQL_INJECTION
Product::orderByRaw($request->input('sort'))->get();
```
</details>

<details>
<summary><b>Doctrine</b></summary>

```php
// ✅ parámetros
$conn->executeQuery('SELECT id, email FROM users WHERE id = ?', [$_GET['id']]);
$em->createQuery('SELECT u FROM App\Entity\User u WHERE u.id = :id')->setParameter('id', $_GET['id']);

// ❌ SQL_INJECTION
$conn->fetchAllAssociative("SELECT id FROM users WHERE email = '" . $_GET['email'] . "'");
```
</details>

<details>
<summary><b>ezSQL</b></summary>

```php
// ✅ escapado, entre comillas
$search = $db->escape($_GET['search']);
$db->get_results("SELECT id, name FROM users WHERE name = '$search'");

// ❌ SQL_INJECTION
$db->get_results("SELECT id, name FROM users WHERE email = '" . $_POST['email'] . "'");

// ❌ EZSQL_ERROR_SUPPRESSION
$db->hide_errors();
```
</details>

<a id="faq-and-troubleshooting"></a>
## Preguntas frecuentes y solución de problemas

**Se notifica una consulta, pero sé que es segura.**
La ventana emergente muestra la regla y el valor. Si la comprobación está en otro archivo, SQLens no puede verla: pon
`// sqlens-ignore-next-line RULE_NAME -- el motivo` encima de la consulta, o usa la corrección rápida. Si la
comprobación está en el mismo archivo, abre una incidencia (issue) con un ejemplo breve, por favor.

**Hay demasiados hallazgos en un proyecto antiguo.**
Empieza por los errores (error). Pon las reglas que no te importen en `sqlens.disabledRules`, y
`/* sqlens-ignore-file RULE_NAME */` al principio de los archivos generados.

**Preview rechaza mi consulta.**
El mensaje explica por qué. Los motivos habituales son un nombre de tabla o columna que viene de PHP
(`ORDER BY $column`) y un valor PHP dentro de un texto más largo (`'%$term%'`): ninguno de los dos se puede enviar como
parámetro. Copia la consulta, escribe el valor y ejecútala en tu cliente de base de datos.

**La vista SQL Queries no muestra un archivo.**
Lee archivos `.php`, `.phtml` y `.inc`, hasta `sqlens.workspaceScan.maxFiles`, sin las carpetas de
`sqlens.workspaceScan.exclude` ni lo que oculta `files.exclude`. Las demás funciones trabajan en cualquier archivo PHP
que abras.

**¿Envía SQLens mi código a algún sitio?**
No. No hay telemetría y el análisis se ejecuta en tu ordenador. La única conexión es la de la base de datos que tú
configures.

<a id="known-limitations"></a>
## Limitaciones conocidas

- SQLens mira un solo archivo cada vez. Lo que devuelve una función, una clase o un archivo incluido es desconocido
  cuando está definido en otro sitio.
- Los query builders (`where()` en Eloquent, el QueryBuilder de Doctrine) no se analizan, salvo sus expresiones en crudo.
- Las reglas leen el texto SQL. No saben nada de tus tablas, así que un consejo sobre índices es una suposición que
  `EXPLAIN` puede confirmar.
- Las reglas conocen sobre todo la sintaxis de MySQL y, después, la de PostgreSQL. La sintaxis especial de otras bases de
  datos puede pasarse por alto.

<a id="development"></a>
## Desarrollo

Necesitas Node.js 24 (también sirve 22.22 o posterior) y VS Code 1.103 o posterior.

```bash
git clone https://github.com/aliyilmazco/sqlens.git
cd sqlens
npm install
npm run compile      # tipos, lint, bundle
npm run watch        # vuelve a compilar tras cada cambio
npm test             # todas las pruebas, dentro de VS Code
```

Pulsa <kbd>F5</kbd> en VS Code para probar tus cambios en una segunda ventana. `test-project/` tiene archivos PHP con
consultas seguras e inseguras.

```text
src/
├── extension.ts           activación, comandos, ajustes, eventos
├── analysis/
│   ├── phpParse.ts        analiza PHP que se está editando
│   ├── phpAst.ts          encuentra las llamadas que ejecutan SQL
│   ├── core*.ts           flujo de datos: qué valores llegan al texto SQL
│   ├── suppression.ts     comentarios sqlens-ignore
│   └── rules/             las reglas, por categoría
├── providers/             problemas, ventana emergente, CodeLens, correcciones rápidas, SQL Queries
├── ui/                    SQL Explain Plan
└── db/                    base de datos en vivo: comprobaciones, parámetros, TLS, controladores
```

<a id="contributing"></a>
## Contribuir

Las contribuciones son bienvenidas, consulta [CONTRIBUTING.md](../../CONTRIBUTING.md). Lo que más ayuda son los avisos de
falsas alarmas y de inyecciones no detectadas: bastan unas pocas líneas de PHP.

<a id="license"></a>
## Licencia

[MIT](../../LICENSE)

SQLens usa [php-parser](https://github.com/glayzzle/php-parser) para leer PHP, y
[mysql2](https://github.com/sidorares/node-mysql2) y [node-postgres](https://github.com/brianc/node-postgres) para
comunicarse con las bases de datos.
