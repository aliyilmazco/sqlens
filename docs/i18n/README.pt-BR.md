<p align="center">
  <img src="../../images/icon.png" alt="Logotipo do SQLens" width="96" height="96">
</p>

<h1 align="center">SQLens</h1>

<p align="center">
  <b>Encontre problemas de injeção de SQL, perda de dados e desempenho no SQL do seu código PHP enquanto você digita.</b>
</p>

<p align="center">
  <a href="../../LICENSE"><img alt="Licença: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="VS Code 1.103+" src="https://img.shields.io/badge/VS%20Code-1.103%2B-007ACC.svg">
  <img alt="PHP" src="https://img.shields.io/badge/PHP-PDO%20%7C%20MySQLi%20%7C%20WordPress%20%7C%20Laravel%20%7C%20Doctrine%20%7C%20ezSQL-777BB4.svg">
  <img alt="A análise roda localmente" src="https://img.shields.io/badge/analysis-100%25%20local-2ea44f.svg">
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <a href="README.tr.md">Türkçe</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.fr.md">Français</a> ·
  <b>Português (Brasil)</b> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center"><i>Esta é uma tradução. Em caso de divergência, a referência é o <a href="../../README.md">README em inglês</a>.</i></p>

<p align="center">
  <img src="../images/editor-overview.png" alt="SQLens no editor: ações de CodeLens acima de cada consulta e sublinhados ondulados sob as arriscadas" width="900">
</p>

O SQLens analisa seus arquivos PHP, encontra o SQL que é passado para uma API de banco de dados e o verifica com 52
regras, de injeção de SQL a `UPDATE` sem `WHERE`. Tudo roda localmente dentro do VS Code. A conexão com um banco de
dados é opcional e só é usada quando você pede uma prévia ao vivo ou um `EXPLAIN`.

<a id="contents"></a>
## Sumário

- [Destaques](#highlights)
- [Início rápido](#quick-start)
- [APIs de banco de dados PHP suportadas](#supported-php-database-apis)
- [Recursos](#features)
- [Como o SQLens decide se uma consulta é segura](#how-sqlens-decides-whether-a-query-is-safe)
- [Silenciando achados](#silencing-findings)
- [Referência de regras](#rule-reference)
- [Configurações](#settings)
- [Banco de dados ao vivo (opcional)](#live-database-optional)
- [Comandos](#commands)
- [Exemplos por framework](#examples-by-framework)
- [Perguntas frequentes e solução de problemas](#faq-and-troubleshooting)
- [Limitações conhecidas](#known-limitations)
- [Desenvolvimento](#development)
- [Contribuindo](#contributing)
- [Licença](#license)

<a id="highlights"></a>
## Destaques

- **Lê PHP, não apenas strings.** O SQL montado em pedaços é acompanhado através de variáveis, `.=`, interpolação,
  heredoc, `sprintf()`, arrays, loops e ramificações, e através das funções, métodos e objetos do mesmo arquivo.
- **Injeção de SQL com poucos alarmes falsos.** A entrada é rastreada da requisição até o texto SQL. Um cast, uma função
  de escape ou uma verificação com `in_array()` conta apenas para o valor que protege, e somente onde o protege.
- **52 regras** em cinco categorias: segurança, integridade dos dados, corretude, desempenho e boas práticas.
- **Achados que levam à ação.** Correções rápidas reescrevem o SQL, um comentário silencia uma consulta e
  uma configuração desativa uma regra.
- **Banco de dados ao vivo opcional.** Veja uma prévia das primeiras linhas de um `SELECT` ou o plano `EXPLAIN` dele no
  MySQL, MariaDB ou PostgreSQL, sempre em uma transação que é revertida (rollback).

<a id="quick-start"></a>
## Início rápido

1. Instale o **SQLens** e abra uma pasta com arquivos PHP.
2. Abra um arquivo `.php`. As consultas ganham ações de CodeLens, e os achados aparecem no painel **Problemas**.
3. Passe o mouse sobre uma consulta para ver a análise dela. Pressione <kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+<kbd>.</kbd> em um
   achado para ver as correções rápidas.
4. Opcional: conecte um [banco de dados](#live-database-optional) para ter resultados ao vivo.

<a id="supported-php-database-apis"></a>
## APIs de banco de dados PHP suportadas

| API | Id | Chamadas detectadas |
| --- | --- | --- |
| PDO | `pdo` | `->query()`, `->prepare()`, `->exec()` |
| MySQLi | `mysqli` | `->query()`, `->prepare()`, `->real_query()`, `->multi_query()`, `->execute_query()` e as funções `mysqli_*` |
| WordPress | `wordpress` | `$wpdb->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()`, `->prepare()` |
| Laravel | `laravel-db` | `DB::select()`, `insert()`, `update()`, `delete()`, `statement()`, `unprepared()`, também depois de `DB::connection()`; `DB::raw()`, `whereRaw()`, `selectRaw()`, `orderByRaw()`, `groupByRaw()`, `havingRaw()`, `fromRaw()` |
| Doctrine | `doctrine` | `executeQuery()`, `executeStatement()`, `fetchAllAssociative()`, `fetchAssociative()`, `fetchOne()`, ..., `createQuery()`, `createNativeQuery()` |
| ezSQL | `ezsql` | `$db->get_results()`, `->get_row()`, `->get_var()`, `->get_col()`, `->query()` |
| PostgreSQL | `pgsql` | `pg_query()`, `pg_query_params()`, `pg_prepare()` e suas formas `pg_send_*` |
| SQL Server | `sqlsrv` | `sqlsrv_query()`, `sqlsrv_prepare()`, `mssql_query()` |
| Oracle | `oci8` | `oci_parse()` |
| ODBC | `odbc` | `odbc_exec()`, `odbc_prepare()` |
| IBM Db2 | `db2` | `db2_exec()`, `db2_prepare()` |
| Extensão antiga `mysql` | `mysql` | `mysql_query()`, `mysql_unbuffered_query()`, `mysql_db_query()` (removidas no PHP 7) |

A configuração `sqlens.frameworks` aceita esses ids e desativa as APIs que você não usa.

Consultas de CodeIgniter, Yii, CakePHP, Joomla, Drupal, Moodle, phpBB, PrestaShop, Magento, Laminas, ADOdb, RedBean,
MeekroDB e SQLite3 também são encontradas, assim como chamadas de funções com nomes como `db_query()` ou `run_query()`.
Elas não têm id e são sempre analisadas.

Uma função ou um método do mesmo arquivo que executa o SQL recebido também conta: o SQLens verifica cada chamada, como
`$this->fetchAll("SELECT ...")` ou `run($conn, "SELECT ...")`.

<a id="features"></a>
## Recursos

<a id="problems"></a>
### Problemas

Cada achado é um problema normal do VS Code, com a regra como código, então você pode filtrá-los, ordená-los e navegar
por eles como se fossem erros de compilação.

<p align="center"><img src="../images/problems-panel.png" alt="Achados do SQLens no painel Problemas" width="900"></p>

<a id="hover"></a>
### Ao passar o mouse

Passe o mouse sobre uma consulta para ver o tipo, as tabelas e as colunas, o que se sabe sobre os valores PHP nela e
cada achado com o nome da regra e uma sugestão.

<p align="center"><img src="../images/hover.png" alt="Caixa exibida ao passar o mouse, com a análise de uma consulta e seus achados" width="640"></p>

<a id="codelens"></a>
### CodeLens

Acima de cada consulta: **Preview** (para `SELECT`), **Explain**, **Copy** e o status dela: **Safe**, **Warning**,
**Error** ou **Ignored**. O status abre o relatório de segurança completo. `sqlens.codeLens.actions` escolhe quais deles
são exibidos.

<a id="quick-fixes"></a>
### Correções rápidas

<p align="center"><img src="../images/quick-fix.png" alt="Menu de correção rápida com uma reescrita, duas ações para ignorar e uma ação que desativa a regra" width="760"></p>

- **Reescritas**: `= NULL` para `IS NULL`, remoção de um `DISTINCT` redundante, `UNION` para `UNION ALL`, `COUNT(*)` para
  `EXISTS`. Elas são oferecidas quando o SQL é uma única string simples, de modo que a edição é exata.
- **Ignorar a regra para esta consulta** ou **neste arquivo**: escreve o [comentário](#silencing-findings) para você.
- **Desativar a regra neste espaço de trabalho**: adiciona a regra a `sqlens.disabledRules`. A mensagem que aparece em
  seguida permite desfazer a ação.

<a id="safety-report"></a>
### Relatório de segurança

Clique no status acima de uma consulta para ver um relatório com tudo o que o SQLens sabe sobre ela.

<p align="center"><img src="../images/safety-report.png" alt="Relatório de segurança no painel de saída" width="820"></p>

<a id="sql-queries-and-sql-explain-plan"></a>
### SQL Queries e SQL Explain Plan

Duas visualizações no Explorador. **SQL Queries** lista as consultas do espaço de trabalho por arquivo, sem `vendor/`,
`node_modules/`, caches e o que `files.exclude` oculta. **SQL Explain Plan** mostra o resultado de *Explain*: o plano
vindo do seu banco de dados ou, quando nenhum banco está conectado, o que pode ser lido no próprio SQL.

<p align="center"><img src="../images/sidebar-views.png" alt="As visualizações SQL Queries e SQL Explain Plan no Explorador" width="560"></p>

<a id="how-sqlens-decides-whether-a-query-is-safe"></a>
## Como o SQLens decide se uma consulta é segura

Uma consulta sem valores PHP nunca é uma injeção. Para cada valor PHP no texto SQL, o SQLens verifica de onde ele vem e
o que aconteceu com ele pelo caminho:

| Valor PHP | Tratado como |
| --- | --- |
| Literais, constantes, casos de enum, `$wpdb->prefix`, `$wpdb->posts`, nomes de tabelas em propriedades como `$this->table` | Parte do código |
| `(int)` e `(float)`, `intval()`, `absint()`, `count()`, aritmética, `sprintf()` com `%d`, parâmetros tipados como `int`, `float` ou `bool` | Um número: seguro |
| Verificado com `ctype_digit()`, `is_numeric()`, `in_array()` ou `isset()` contra uma lista fixa, `match`, `switch`, um `preg_match()` ancorado, `filter_var()` com `FILTER_VALIDATE_INT` | Seguro onde a verificação foi aprovada, por exemplo depois de `if (!ctype_digit($id)) { exit; }` |
| `implode(',', array_map('intval', $ids))`, ou uma lista de `?` para `IN (...)` | Seguro |
| `md5()`, `hash()`, `uniqid()`, `date()` | Letras e dígitos: seguro |
| `PDO::quote()`, `pg_escape_literal()` | Seguro: eles mesmos adicionam as aspas |
| `real_escape_string()`, `esc_sql()`, `$db->escape()`, `addslashes()` | Seguro somente entre aspas SQL e somente nos bancos de dados para os quais foram feitas: no PostgreSQL e no SQLite, uma barra invertida não escapa aspas |
| `$_GET`, `$_POST`, `$_REQUEST`, `$_COOKIE`, `$_FILES` e o conteúdo dos arquivos enviados, `php://input`, `$argv`, URL e cabeçalhos em `$_SERVER`; objetos de requisição do Laravel, Symfony, PSR-7, WordPress, CodeIgniter, CakePHP, Yii, Joomla, Drupal e phpBB; parâmetros de rota; parâmetros das ações em controllers do Yii, Zend, CakePHP e CodeIgniter 3; propriedades públicas dos componentes Livewire | Entrada do usuário: **error** |
| O restante de `$_SERVER`, `$_ENV`, `getenv()`; argumentos de comandos de console; parâmetros de texto dos métodos de outros controllers | Ambiente ou possível entrada: **warning** |
| `$_SESSION` | Sessão: **info** |
| Qualquer outra coisa, como um valor de outro arquivo | Desconhecido: nenhuma injeção é reportada, mas `WPDB_NO_PREPARE`, `LARAVEL_RAW_NO_BINDING` e regras semelhantes pedem um binding |

```php
// ✅ sem valores PHP
$pdo->query("SELECT id, name FROM settings WHERE active = 1");

// ✅ um número
$pdo->query("SELECT name FROM users WHERE id = " . (int) $_GET['id']);

// ✅ um de dois valores conhecidos
$order = $_GET['order'] === 'name' ? 'name' : 'id';
$pdo->query("SELECT id, name FROM users ORDER BY $order");

// ✅ com escape, entre aspas
$name = $mysqli->real_escape_string($_POST['name']);
$mysqli->query("SELECT id FROM users WHERE name = '$name'");

// ❌ SQL_INJECTION: o escape não ajuda sem aspas (1 OR 1=1)
$id = $mysqli->real_escape_string($_GET['id']);
$mysqli->query("SELECT name FROM users WHERE id = $id");

// ❌ SQL_INJECTION: prepare() não ajuda quando o valor já está no texto
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = " . $_GET['id']);

// ❌ SQL_INJECTION: a entrada chega por meio de uma função
function searchTerm(): string {
    return trim($_GET['q']);
}
$pdo->query("SELECT id FROM products WHERE name LIKE '%" . searchTerm() . "%'");
```

As marcas se referem apenas a injeção. Outras regras ainda podem ter algo a dizer sobre a mesma linha.

<a id="silencing-findings"></a>
## Silenciando achados

Todo achado mostra o nome da regra: na caixa exibida ao passar o mouse, no painel Problemas e no relatório de segurança.
As correções rápidas escrevem estes comentários para você.

```php
// sqlens-ignore-next-line SELECT_STAR
$rows = $pdo->query("SELECT * FROM settings");

// sqlens-ignore-next-line SELECT_STAR, LIMIT_NO_ORDER_BY -- quaisquer dez linhas servem
$sample = $pdo->query("SELECT * FROM logs LIMIT 10");

$pdo->query("SELECT * FROM cache"); // sqlens-ignore-line SELECT_STAR

/* sqlens-ignore-file N_PLUS_ONE */
```

- `sqlens-ignore-next-line` vale para a consulta que começa na próxima linha de código, `sqlens-ignore-line` para a
  consulta na própria linha e `sqlens-ignore-file` para o arquivo inteiro.
- Eles funcionam em comentários `//`, `#` e `/* */`, no início do comentário.
- Os nomes das regras são separados por vírgulas ou espaços. Sem um nome, todas as regras são silenciadas.
- Um motivo vem depois de ` -- `. Qualquer outro texto é lido como nome de regra, então um erro de digitação não
  silencia nada.
- Uma consulta com achados error ou warning silenciados mostra **Ignored** acima dela, não **Safe**.

Para desativar uma regra em todos os lugares, adicione-a a `sqlens.disabledRules`. **SQLens: Enable All Rules** esvazia
essa lista.

```jsonc
{
  "sqlens.disabledRules": ["SELECT_STAR", "SUGGEST_PREPARED_STMT"],
  "sqlens.frameworks": ["pdo", "mysqli"]
}
```

As configurações valem imediatamente, sem recarregar.

<a id="rule-reference"></a>
## Referência de regras

A severidade indicada é a mais alta que a regra reporta.

<a id="security"></a>
### Segurança

| Regra | Severidade | O que encontra |
| --- | --- | --- |
| `SQL_INJECTION` | error | Entrada do usuário no texto SQL: error para dados da requisição, warning para valores de ambiente, info para dados de sessão |
| `SPRINTF_TAINT` | warning | `sprintf()` coloca no SQL um valor de origem desconhecida com `%s` |
| `WPDB_NO_PREPARE` | warning | Uma consulta `$wpdb` com valores de origem desconhecida, sem `$wpdb->prepare()` |
| `LARAVEL_RAW_NO_BINDING` | warning | Uma expressão raw com valores de origem desconhecida, sem bindings |
| `EZSQL_NO_ESCAPE` | warning | Uma consulta ezSQL com valores de origem desconhecida, sem `$db->escape()` |
| `DEPRECATED_MYSQL` | error | Funções `mysql_*`, removidas no PHP 7 |
| `STACKED_QUERIES` | error | Várias instruções em uma única string |
| `FILE_OPERATION` | error | `LOAD_FILE()`, `INTO OUTFILE`, `INTO DUMPFILE` |
| `DDL_IN_APP` | error | `GRANT` ou `REVOKE` no código da aplicação |
| `TIMING_ATTACK` | error | `SLEEP()` ou `BENCHMARK()` |
| `HARDCODED_CREDENTIALS` | error | Uma senha, um token ou uma chave de API escritos no SQL |
| `PLAINTEXT_PASSWORD` | warning | Uma senha comparada no SQL em vez de com `password_verify()` |
| `INFO_SCHEMA_ACCESS` | warning | Consultas em `information_schema` |

<a id="data-safety"></a>
### Integridade dos dados

| Regra | Severidade | O que encontra |
| --- | --- | --- |
| `UPDATE_NO_WHERE` | error | `UPDATE` sem `WHERE`; warning quando a condição é sempre verdadeira ou vem do PHP |
| `DELETE_NO_WHERE` | error | `DELETE` sem `WHERE`, com as mesmas exceções |
| `DESTRUCTIVE_DDL` | error | `DROP TABLE`, `DROP DATABASE`, `TRUNCATE` |
| `ALTER_DROP_COLUMN` | error | `ALTER TABLE ... DROP COLUMN` |
| `RENAME_TABLE` | warning | `RENAME TABLE`, `ALTER TABLE ... RENAME TO` |
| `INSERT_NO_COLUMNS` | warning | `INSERT INTO t VALUES (...)` sem lista de colunas |
| `REPLACE_STATEMENT` | warning | `REPLACE INTO`, que exclui linhas antes de inserir |
| `ERROR_DISCLOSURE` | warning | Um erro do banco de dados mostrado ao visitante, como em `die(mysqli_error($db))` |

<a id="correctness"></a>
### Corretude

| Regra | Severidade | O que encontra |
| --- | --- | --- |
| `NULL_COMPARISON` | error | `= NULL`, `!= NULL`, `<> NULL`, que nunca são verdadeiras |
| `GROUP_BY_NON_AGGREGATED` | warning | Colunas selecionadas que não são agrupadas nem agregadas, nem determinadas por uma chave agrupada |
| `HAVING_NO_GROUP_BY` | warning | `HAVING` sem `GROUP BY` ou uma agregação |
| `MIXED_AND_OR_PRECEDENCE` | warning | `AND` e `OR` misturados sem parênteses |
| `AMBIGUOUS_COLUMN` | info | `id`, `name`, `status`, ... sem nome de tabela em um join |
| `BETWEEN_DATETIME` | info | `BETWEEN '2026-01-01' AND '2026-01-31'`, que deixa de fora a maior parte do último dia |
| `CASE_NO_ELSE` | info | `CASE` sem `ELSE`, que resulta em `NULL` |
| `COUNT_COLUMN_SEMANTICS` | info | `COUNT(column)`, que ignora `NULL` |
| `LIMIT_NO_ORDER_BY` | info | `LIMIT` sem `ORDER BY`, a menos que a condição já encontre uma única linha |
| `NOT_IN_NULLABLE` | info | `NOT IN (SELECT ...)`, que não encontra nada quando a lista tem um `NULL` |
| `REDUNDANT_DISTINCT` | info | `DISTINCT` em linhas que o `GROUP BY` já torna únicas |

<a id="performance"></a>
### Desempenho

| Regra | Severidade | O que encontra |
| --- | --- | --- |
| `SELECT_STAR` | warning | `SELECT *` |
| `N_PLUS_ONE` | warning | Uma consulta dentro de um loop |
| `ORDER_BY_RAND` | warning | `ORDER BY RAND()` |
| `LEADING_WILDCARD` | warning | `LIKE '%...'`, que não consegue usar um índice |
| `FUNCTION_ON_COLUMN` | warning | `WHERE DATE(col) = ...`, que não consegue usar um índice |
| `LARGE_OFFSET` | warning | `OFFSET` de 1000 ou mais |
| `CARTESIAN_JOIN` | warning | `FROM a, b` sem `WHERE` |
| `CORRELATED_SUBQUERY` | warning | Uma subconsulta que é executada de novo para cada linha da consulta externa |
| `OR_EXPLOSION` | warning | Três ou mais `OR` |
| `EZSQL_CACHE_BYPASS` | warning | `RAND()` ou `NOW()` com ezSQL, cujo cache continua repetindo o primeiro resultado |
| `COUNT_FOR_EXISTS` | info | `COUNT(*)` que é apenas comparado com 0 |
| `OLD_STYLE_JOIN` | info | `FROM a, b` com a condição de join no `WHERE` |
| `UNION_VS_UNION_ALL` | info | `UNION` onde `UNION ALL` pode ser suficiente |

<a id="best-practice"></a>
### Boas práticas

| Regra | Severidade | O que encontra |
| --- | --- | --- |
| `SELECT_FOR_UPDATE_NO_TX` | warning | `FOR UPDATE` ou `LOCK IN SHARE MODE` sem uma transação em volta |
| `EZSQL_ERROR_SUPPRESSION` | warning | `$db->hide_errors()` |
| `EZSQL_DEPRECATED_METHOD` | warning | `$db->debug()` ou `$db->vardump()` deixados no código |
| `SUGGEST_PREPARED_STMT` | info | Valores PHP no texto SQL sem binding, quando nenhuma regra de segurança os reporta |
| `SUGGEST_EXPLICIT_COLUMNS` | info | `SELECT *` em uma subconsulta |
| `SUGGEST_KEYSET_PAGINATION` | info | `OFFSET` entre 100 e 999 |
| `SUGGEST_CTE` | info | Subconsultas aninhadas em dois ou mais níveis |

<a id="settings"></a>
## Configurações

| Configuração | Padrão | Descrição |
| --- | --- | --- |
| `sqlens.enable` | `true` | Liga ou desliga o SQLens |
| `sqlens.disabledRules` | `[]` | Regras que nunca são reportadas |
| `sqlens.frameworks` | todas | [APIs](#supported-php-database-apis) a analisar |
| `sqlens.codeLens.enabled` | `true` | Mostra as ações acima das consultas |
| `sqlens.codeLens.actions` | todas as quatro | Quais delas: `preview`, `explain`, `copy`, `safety` |
| `sqlens.workspaceScan.exclude` | `vendor`, `node_modules`, `storage`, `cache` | Pastas que *SQL Queries* ignora (padrões glob) |
| `sqlens.workspaceScan.maxFiles` | `2000` | Número máximo de arquivos PHP que *SQL Queries* lê |
| `sqlens.preview.enabled` | `false` | Permite que *Preview* e *Explain* usem o banco de dados |
| `sqlens.preview.rowLimit` | `5` | Linhas de uma prévia (1 a 100) |
| `sqlens.preview.timeoutMs` | `2000` | Tempo limite de uma consulta em milissegundos (500 a 10000) |
| `sqlens.preview.allowNonSelect` | `false` | Permite `EXPLAIN` para `INSERT`, `UPDATE` e `DELETE`; eles não são executados |
| `sqlens.schema.driver` | `mysql` | `mysql` (também para MariaDB) ou `postgresql` |
| `sqlens.schema.host` | `127.0.0.1` | Servidor |
| `sqlens.schema.port` | 3306 ou 5432 | Porta; o padrão depende do driver |
| `sqlens.schema.database` | `app_db` | Banco de dados |
| `sqlens.schema.user` | `readonly` | Usuário; deve ter apenas o direito de leitura |
| `sqlens.schema.password` | `""` | Senha em texto puro. Melhor: **SQLens: Set Database Password** |
| `sqlens.schema.ssl` | `disable` | `disable`, `require` (criptografado) ou `verify` (criptografado, e o certificado precisa ser válido para o servidor) |
| `sqlens.schema.sslCaFile` | `""` | Arquivo PEM com o certificado da CA para `verify` |

<a id="live-database-optional"></a>
## Banco de dados ao vivo (opcional)

O SQLens não se conecta a nada até que você peça:

1. Preencha `sqlens.schema.*` e defina `sqlens.preview.enabled` como `true`.
2. Execute **SQLens: Set Database Password**. A senha é guardada no armazenamento de segredos do VS Code (o chaveiro do
   seu sistema), separadamente para cada servidor e usuário, e não em `settings.json`.
3. Clique em **Preview** ou **Explain** acima de uma consulta. Para placeholders e variáveis PHP, o SQLens pede um valor.

O que protege os seus dados:

- **Apenas leitura.** O Preview executa um único `SELECT`. Instruções que gravam dados, bloqueiam linhas, gravam
  arquivos ou chamam funções com efeitos colaterais são recusadas, assim como várias instruções em uma única string.
- **`EXPLAIN` sem `ANALYZE`**, que planeja uma instrução, mas nunca a executa.
- **Sempre revertido.** Os dois rodam em uma transação que é revertida (rollback); para `SELECT`, ela também é somente
  leitura.
- **Os valores são vinculados** (binding), nunca escritos no texto SQL. Nomes de tabelas ou colunas que vêm do PHP não
  podem ser vinculados, então essas consultas são recusadas.
- **Limites.** No máximo `rowLimit` linhas, um tempo limite que também encerra a consulta no servidor e não mais que
  32 MB de resultados.
- **Projetos não podem se conectar por conta própria.** No Modo Restrito não há acesso ao vivo. Em um espaço de trabalho
  confiável, o SQLens pergunta antes de se conectar quando as configurações do projeto ativaram o acesso ao vivo ou
  escolheram o servidor para a sua senha.

Mesmo assim, use um usuário de banco de dados com direitos somente de leitura. As verificações se somam às permissões do
seu banco de dados, não as substituem: uma função que alguém definiu no seu banco pode fazer tudo o que o dono dela pode
fazer.

<a id="commands"></a>
## Comandos

| Comando | O que faz |
| --- | --- |
| `SQLens: Refresh Queries` | Analisa novamente os arquivos abertos e lê o espaço de trabalho de novo |
| `SQLens: Enable All Rules` | Esvazia `sqlens.disabledRules` |
| `SQLens: Set Database Password` | Armazena a senha do servidor e usuário atuais |
| `SQLens: Clear Database Password` | Remove essa senha e oferece remover as de outros servidores |

*Preview*, *Explain*, *Copy* e o relatório de segurança são iniciados pelo CodeLens ou pela caixa exibida ao passar o
mouse sobre uma consulta.

<a id="examples-by-framework"></a>
## Exemplos por framework

<details>
<summary><b>PDO</b></summary>

```php
// ✅ preparada
$stmt = $pdo->prepare("SELECT name FROM users WHERE id = ?");
$stmt->execute([$_GET['id']]);

// ✅ entre aspas
$pdo->query("SELECT id FROM users WHERE email = " . $pdo->quote($_POST['email']));

// ❌ SQL_INJECTION
$pdo->query("SELECT id FROM users WHERE name = '" . $_POST['name'] . "'");
```
</details>

<details>
<summary><b>MySQLi</b></summary>

```php
// ✅ preparada
$stmt = $mysqli->prepare("SELECT name FROM users WHERE id = ?");
$stmt->bind_param("i", $_GET['id']);

// ✅ uma lista de números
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
// ✅ preparada
$wpdb->get_results($wpdb->prepare(
    "SELECT ID FROM {$wpdb->posts} WHERE post_status = %s AND post_author = %d",
    $_GET['status'],
    $_GET['author']
));

// ✅ nenhum valor PHP além do nome da tabela: prepare() não é necessário
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = 'publish'");

// ❌ SQL_INJECTION
$wpdb->get_results("SELECT ID FROM {$wpdb->posts} WHERE post_status = '" . $_GET['status'] . "'");

// ❌ WPDB_NO_PREPARE: ninguém sabe de onde vem $status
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

// ✅ uma expressão raw sem valores PHP
DB::table('orders')->select(DB::raw('COUNT(*) AS total'));

// ❌ SQL_INJECTION
Product::orderByRaw($request->input('sort'))->get();
```
</details>

<details>
<summary><b>Doctrine</b></summary>

```php
// ✅ parâmetros
$conn->executeQuery('SELECT id, email FROM users WHERE id = ?', [$_GET['id']]);
$em->createQuery('SELECT u FROM App\Entity\User u WHERE u.id = :id')->setParameter('id', $_GET['id']);

// ❌ SQL_INJECTION
$conn->fetchAllAssociative("SELECT id FROM users WHERE email = '" . $_GET['email'] . "'");
```
</details>

<details>
<summary><b>ezSQL</b></summary>

```php
// ✅ com escape, entre aspas
$search = $db->escape($_GET['search']);
$db->get_results("SELECT id, name FROM users WHERE name = '$search'");

// ❌ SQL_INJECTION
$db->get_results("SELECT id, name FROM users WHERE email = '" . $_POST['email'] . "'");

// ❌ EZSQL_ERROR_SUPPRESSION
$db->hide_errors();
```
</details>

<a id="faq-and-troubleshooting"></a>
## Perguntas frequentes e solução de problemas

**Uma consulta é reportada, mas eu sei que ela é segura.**
A caixa exibida ao passar o mouse mostra a regra e o valor. Quando a verificação está em outro arquivo, o SQLens não
consegue vê-la: coloque `// sqlens-ignore-next-line RULE_NAME -- o motivo` acima da consulta ou use a correção rápida.
Quando a verificação está no mesmo arquivo, abra uma issue com um exemplo curto.

**Há achados demais em um projeto antigo.**
Comece pelos de severidade error. Coloque em `sqlens.disabledRules` as regras que não interessam a você, e
`/* sqlens-ignore-file RULE_NAME */` no topo dos arquivos gerados.

**O Preview recusa a minha consulta.**
A mensagem diz por quê. Os motivos mais comuns são um nome de tabela ou coluna que vem do PHP (`ORDER BY $column`) e um
valor PHP dentro de um texto maior (`'%$term%'`): nenhum dos dois pode ser enviado como parâmetro. Copie a consulta,
preencha o valor e execute-a no seu cliente de banco de dados.

**A visualização SQL Queries não mostra um arquivo.**
Ela lê arquivos `.php`, `.phtml` e `.inc`, até o limite de `sqlens.workspaceScan.maxFiles`, sem as pastas em
`sqlens.workspaceScan.exclude` e o que `files.exclude` oculta. Os outros recursos funcionam em qualquer arquivo PHP que
você abrir.

**O SQLens envia meu código para algum lugar?**
Não. Não há telemetria, e a análise roda no seu computador. A única conexão é com o banco de dados que você configura.

<a id="known-limitations"></a>
## Limitações conhecidas

- O SQLens examina um arquivo por vez. O que uma função, uma classe ou um arquivo incluído retorna é desconhecido quando
  está definido em outro lugar.
- Query builders (`where()` no Eloquent, o QueryBuilder do Doctrine) não são analisados, exceto suas expressões raw.
- As regras leem o texto SQL. Elas não sabem nada sobre as suas tabelas, então um conselho sobre índices é um palpite que
  o `EXPLAIN` pode confirmar.
- As regras conhecem melhor a sintaxe do MySQL, depois a do PostgreSQL. Sintaxes específicas de outros bancos de dados
  podem passar despercebidas.

<a id="development"></a>
## Desenvolvimento

Você precisa do Node.js 24 (22.22 ou posterior também funciona) e do VS Code 1.103 ou posterior.

```bash
git clone https://github.com/aliyilmazco/sqlens.git
cd sqlens
npm install
npm run compile      # tipos, lint, bundle
npm run watch        # recompila após cada alteração
npm test             # todos os testes, dentro do VS Code
```

Pressione <kbd>F5</kbd> no VS Code para testar suas alterações em uma segunda janela. `test-project/` tem arquivos PHP
com consultas seguras e inseguras.

```text
src/
├── extension.ts           ativação, comandos, configurações, eventos
├── analysis/
│   ├── phpParse.ts        faz o parsing de PHP que está sendo editado
│   ├── phpAst.ts          encontra as chamadas que executam SQL
│   ├── core*.ts           fluxo de dados: quais valores chegam ao texto SQL
│   ├── suppression.ts     comentários sqlens-ignore
│   └── rules/             as regras, por categoria
├── providers/             problemas, hover, CodeLens, correções rápidas, SQL Queries
├── ui/                    SQL Explain Plan
└── db/                    banco de dados ao vivo: verificações, parâmetros, TLS, drivers
```

<a id="contributing"></a>
## Contribuindo

Contribuições são bem-vindas, veja [CONTRIBUTING.md](../../CONTRIBUTING.md). Relatos de alarmes falsos e de injeções não
detectadas são os que mais ajudam: algumas linhas de PHP bastam.

<a id="license"></a>
## Licença

[MIT](../../LICENSE)

O SQLens usa [php-parser](https://github.com/glayzzle/php-parser) para ler PHP, e
[mysql2](https://github.com/sidorares/node-mysql2) e [node-postgres](https://github.com/brianc/node-postgres) para se
comunicar com bancos de dados.
