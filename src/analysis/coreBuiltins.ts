/**
 * What the PHP data-flow engine knows by name about PHP, WordPress and Laravel:
 * input sources, functions that make a value safe, and functions that pass their
 * input on. Functions that are not listed (and not defined in the same file)
 * return values of unknown origin.
 */

import { FlowRisk, TaintSourceKind } from "./coreValue";

/**
 * Table looked up by names from PHP code. Without a prototype: `$constructor` and
 * `toString()` must not find the members every JavaScript object has.
 */
function lookup<T>(entries: Record<string, T>): Record<string, T> {
  return Object.assign(Object.create(null), entries);
}

export const SUPERGLOBALS = lookup<TaintSourceKind>({
  _GET: "GET",
  _POST: "POST",
  _REQUEST: "REQUEST",
  _COOKIE: "COOKIE",
  _SERVER: "SERVER",
  _SESSION: "SESSION",
  _FILES: "FILES",
  _ENV: "ENV",
  // Their names in old versions of PHP, where functions have to declare them `global`.
  HTTP_GET_VARS: "GET",
  HTTP_POST_VARS: "POST",
  HTTP_COOKIE_VARS: "COOKIE",
  HTTP_SERVER_VARS: "SERVER",
  HTTP_SESSION_VARS: "SESSION",
  HTTP_POST_FILES: "FILES",
  HTTP_ENV_VARS: "ENV",
  HTTP_RAW_POST_DATA: "INPUT_STREAM",
});

/** $_SERVER keys whose value is controlled by the client. */
const CLIENT_SERVER_KEY_RE = /^(?:HTTP_|REQUEST_URI$|QUERY_STRING$|PHP_SELF$|PATH_INFO$|ORIG_PATH_INFO$|PATH_TRANSLATED$|argv$|CONTENT_TYPE$|PHP_AUTH_|REDIRECT_URL$|REDIRECT_QUERY_STRING$)/;

/** $_SERVER keys that PHP or the web server fills with a number. */
export const NUMERIC_SERVER_KEYS = new Set(["REQUEST_TIME", "REQUEST_TIME_FLOAT", "SERVER_PORT", "REMOTE_PORT", "argc"]);

/** Risk of a single input source. Cookies and client headers are fully user-controlled. */
export function riskForSource(type: TaintSourceKind, key: string | null): FlowRisk {
  switch (type) {
    case "GET":
    case "POST":
    case "REQUEST":
    case "COOKIE":
    case "INPUT_STREAM":
    case "ARGV":
      return "HIGH";
    case "FILES":
      return key === "tmp_name" ? "LOW" : "HIGH"; // PHP makes that name
    case "SERVER":
      return key !== null && CLIENT_SERVER_KEY_RE.test(key) ? "HIGH" : "MEDIUM";
    case "ENV":
    case "GETENV":
      return "MEDIUM";
    default:
      return "LOW";
  }
}

const RISK_RANK: Record<FlowRisk, number> = { LOW: 1, MEDIUM: 2, HIGH: 3 };

export function maxRisk(a: FlowRisk | null, b: FlowRisk): FlowRisk {
  return a === null || RISK_RANK[b] > RISK_RANK[a] ? b : a;
}

export const INPUT_CONSTANTS = lookup<TaintSourceKind>({
  INPUT_GET: "GET",
  INPUT_POST: "POST",
  INPUT_COOKIE: "COOKIE",
  INPUT_SERVER: "SERVER",
  INPUT_ENV: "ENV",
  INPUT_REQUEST: "REQUEST",
});

/** Numbers that PHP has for its filters. */
export const FILTER_IDS = lookup<number>({
  FILTER_VALIDATE_INT: 257, FILTER_VALIDATE_BOOLEAN: 258, FILTER_VALIDATE_BOOL: 258, FILTER_VALIDATE_FLOAT: 259,
  FILTER_VALIDATE_REGEXP: 272, FILTER_VALIDATE_URL: 273, FILTER_VALIDATE_EMAIL: 274, FILTER_VALIDATE_IP: 275,
  FILTER_VALIDATE_MAC: 276, FILTER_VALIDATE_DOMAIN: 277, FILTER_SANITIZE_STRING: 513, FILTER_SANITIZE_STRIPPED: 513,
  FILTER_SANITIZE_ENCODED: 514, FILTER_SANITIZE_SPECIAL_CHARS: 515, FILTER_DEFAULT: 516, FILTER_UNSAFE_RAW: 516,
  FILTER_SANITIZE_EMAIL: 517, FILTER_SANITIZE_URL: 518, FILTER_SANITIZE_NUMBER_INT: 519, FILTER_SANITIZE_NUMBER_FLOAT: 520,
  FILTER_SANITIZE_FULL_SPECIAL_CHARS: 522, FILTER_SANITIZE_ADD_SLASHES: 523,
});

/** The names by these numbers. */
export const FILTER_NAMES: ReadonlyMap<string, string> = new Map(Object.entries(FILTER_IDS).map(([name, id]) => [String(id), name]));

export const NUMERIC_FILTERS = new Set([
  "FILTER_VALIDATE_INT", "FILTER_VALIDATE_FLOAT", "FILTER_VALIDATE_BOOL", "FILTER_VALIDATE_BOOLEAN",
]);

/** Filters that remove all characters but digits, signs and separators: `5--` stays. */
export const SIGNED_FILTERS = new Set(["FILTER_SANITIZE_NUMBER_INT", "FILTER_SANITIZE_NUMBER_FLOAT"]);

export const CLEAN_FILTERS = new Set(["FILTER_VALIDATE_IP", "FILTER_VALIDATE_MAC"]);

export const ESCAPING_FILTERS = new Set(["FILTER_SANITIZE_ADD_SLASHES", "FILTER_SANITIZE_MAGIC_QUOTES"]);

/** Functions whose result is numeric or boolean whatever their input. */
export const NUMERIC_FUNCTIONS = new Set([
  "intval", "floatval", "doubleval", "boolval", "absint", "count", "sizeof", "strlen", "mb_strlen",
  "abs", "round", "floor", "ceil", "intdiv", "fmod", "pow", "sqrt", "array_sum", "array_product",
  "time", "mktime", "gmmktime", "idate", "strtotime", "ord", "rand", "mt_rand", "random_int", "crc32",
  "number_format", "in_array", "array_key_exists", "key_exists", "preg_match", "preg_match_all", "strpos",
  "stripos", "strrpos", "strripos", "mb_strpos", "mb_stripos", "mb_strrpos", "mb_strripos", "strspn", "strcspn",
  "strcmp", "strcasecmp", "strncmp", "strncasecmp", "strnatcmp", "strnatcasecmp", "substr_compare",
  "similar_text", "levenshtein", "mb_strwidth", "filesize", "filemtime", "checkdate", "password_verify",
  "version_compare", "str_contains", "str_starts_with", "str_ends_with", "substr_count", "mb_substr_count", "isset", "empty",
  "microtime", "hrtime", "ip2long", "hexdec", "bindec", "octdec", "wp_parse_id_list",
  "get_current_user_id", "get_the_id", "get_current_blog_id", "mysqli_insert_id", "mysqli_num_rows",
  "mysqli_affected_rows", "pg_num_rows", "pg_affected_rows",
]);

/** Functions whose output cannot carry SQL syntax from their input. */
export const CLEAN_FUNCTIONS = new Set([
  "md5", "sha1", "hash", "hash_hmac", "md5_file", "sha1_file", "hash_file", "password_hash", "bin2hex",
  "dechex", "decbin", "base_convert", "soundex", "metaphone", "long2ip", "uniqid",
  "gettype", "get_debug_type", "get_class", "session_id", "spl_object_hash",
  "date", "gmdate", "strftime", "gmstrftime", "date_format", "wp_date", "date_i18n", "current_time",
  "mysql2date", "get_gmt_from_date", "sanitize_sql_orderby", "sanitize_title", "sanitize_title_with_dashes",
  "sanitize_file_name", "wp_create_nonce", "wp_hash", "wp_hash_password",
  "wp_generate_uuid4",
]);

/** Classes whose `format()` works like date(): what is no letter of the format stays as it is. */
export const DATE_CLASSES = new Set(["datetime", "datetimeimmutable", "carbon", "carbonimmutable"]);

/** Calls that return an object of these classes. */
export const DATE_EXPRESSION_RE = /\b(?:DateTime|Carbon)(?:Immutable)?\b|\b(?:date_create(?:_immutable)?|now|today)\s*\(/;

/** Functions that leave only letters, digits, `_`, `.` and `-`. */
export const HYPHENATED_FUNCTIONS = new Set(["sanitize_key", "sanitize_html_class"]);

/** Encoders whose output has no quotes or backslashes, but operators (`+`, `/`, `=`, `--`). */
export const DELIMITED_FUNCTIONS = new Set(["base64_encode", "urlencode", "rawurlencode", "http_build_query"]);

/** Functions of CLEAN_FUNCTIONS whose first argument (a format, a prefix) shows up in the output. */
export const VISIBLE_ARGUMENT_FUNCTIONS = new Set([
  "uniqid",
  "date", "gmdate", "strftime", "gmstrftime", "wp_date", "date_i18n", "current_time", "mysql2date",
]);

/** Hash functions: position of the flag that asks for raw binary output. */
export const BINARY_FLAG = lookup<number>({ md5: 1, sha1: 1, hash: 2, hash_hmac: 3 });

/**
 * Functions that escape a value for use inside a quoted SQL string literal. HTML
 * escaping is not SQL escaping: depending on the flags it leaves quotes alone,
 * and it never touches backslashes.
 */
export const ESCAPE_FUNCTIONS = new Set([
  "addslashes", "mysql_real_escape_string", "mysqli_real_escape_string", "mysqli_escape_string",
  "mysql_escape_string", "pg_escape_string", "pg_escape_bytea", "sqlite_escape_string",
  "db2_escape_string", "esc_sql", "wp_slash", "escape", "escapestring",
  "wp_filter_kses", "wp_filter_post_kses", "wp_filter_nohtml_kses",
  // PrestaShop, osCommerce and its forks
  "psql", "tep_db_input", "zen_db_input", "xtc_db_input",
]);

/** Those that write a backslash before a quote, as it is done in MySQL. */
export const BACKSLASH_ESCAPES = new Set([
  "addslashes", "mysql_real_escape_string", "mysqli_real_escape_string", "mysqli_escape_string", "mysql_escape_string",
  "wp_slash", "real_escape_string", "escape_string",
]);

/** Those that leave double quotes as they are. */
export const SINGLE_QUOTE_ESCAPES = new Set(["pg_escape_string", "sqlite_escape_string"]);

/** Functions that return a complete, quoted SQL literal or identifier. */
export const QUOTE_FUNCTIONS = new Set(["pg_escape_literal", "pg_escape_identifier"]);

export const ESCAPE_METHODS = new Set([
  "escape", "escapestring", "escape_string", "real_escape_string", "_escape", "_real_escape",
  "esc_sql", "escapestr", "escape_str", "escape_like_str", "escapelikestring",
  // phpBB and TYPO3
  "sql_escape", "quotestr",
]);

export const QUOTE_METHODS = new Set([
  "quote", "quoteidentifier", "quotesingleidentifier", "quotestringliteral", "quotevalue",
  "quoteinto", "escapeliteral", "escapeidentifier", "fullquotestr",
]);

/** Functions that cut characters off the ends of a string: which ends. */
export const TRIM_FUNCTIONS = lookup<{ start: boolean; end: boolean }>({
  trim: { start: true, end: true },
  ltrim: { start: true, end: false },
  rtrim: { start: false, end: true },
  chop: { start: false, end: true },
  mb_trim: { start: true, end: true },
  mb_ltrim: { start: true, end: false },
  mb_rtrim: { start: false, end: true },
});

const upperFirst = (text: string, isStart: boolean): string => (isStart ? text.slice(0, 1).toUpperCase() + text.slice(1) : text);
const lowerFirst = (text: string, isStart: boolean): string => (isStart ? text.slice(0, 1).toLowerCase() + text.slice(1) : text);

/** Functions that only change letter case, for a piece of a text and whether it is the start of it. */
export const CASE_FUNCTIONS = lookup<(text: string, isStart: boolean) => string>({
  strtolower: (t) => t.toLowerCase(),
  mb_strtolower: (t) => t.toLowerCase(),
  strtoupper: (t) => t.toUpperCase(),
  mb_strtoupper: (t) => t.toUpperCase(),
  ucfirst: upperFirst,
  lcfirst: lowerFirst,
  ucwords: (t, isStart) => upperFirst(t, isStart).replace(/[ \t\r\n\f\v][a-z]/g, (pair) => pair.toUpperCase()),
  mb_ucfirst: upperFirst,
  mb_lcfirst: lowerFirst,
});

/** Functions that return the name of a type. */
export const TYPE_NAME_FUNCTIONS = new Set(["gettype", "get_debug_type"]);

/** Functions that neither remove SQL escaping nor add any. */
export const ESCAPING_NEUTRAL_FUNCTIONS = new Set(["nl2br", "htmlspecialchars", "htmlentities"]);

/** Names of the parameters of functions whose arguments mean something here, for calls with named arguments. */
export const PARAMETER_NAMES = lookup<readonly string[]>(Object.fromEntries(`
  array_column array column_key index_key
  array_combine keys values
  array_fill start_index count value
  array_fill_keys keys value
  array_filter array callback mode
  array_key_exists key array
  array_keys array filter_value strict
  array_map callback array
  array_pad array length value
  array_reduce array callback initial
  array_reverse array preserve_keys
  array_search needle haystack strict
  array_slice array offset length preserve_keys
  array_splice array offset length replacement
  array_walk array callback arg
  addcslashes string characters
  call_user_func_array callback args
  date format timestamp
  define constant_name value case_insensitive
  explode separator string limit
  extract array flags prefix
  filter_input type var_name filter options
  filter_input_array type options add_empty
  filter_var value filter options
  filter_var_array array options add_empty
  hash algo data binary options
  hash_hmac algo data key binary
  implode separator array
  in_array needle haystack strict
  join separator array
  ltrim string characters
  mb_substr string start length encoding
  md5 string binary
  mysqli_prepare mysql query
  mysqli_query mysql query result_mode
  mysqli_real_escape_string mysql string
  number_format num decimals decimal_separator thousands_separator
  parse_str string result
  preg_grep pattern array flags
  preg_match pattern subject matches flags offset
  preg_match_all pattern subject matches flags offset
  preg_replace pattern replacement subject limit count
  preg_replace_callback pattern callback subject limit count flags
  preg_split pattern subject limit flags
  rtrim string characters
  settype var type
  sha1 string binary
  sprintf format values
  sscanf string format vars
  str_ireplace search replace subject count
  str_pad string length pad_string pad_type
  str_replace search replace subject count
  strtr string from to
  substr string offset length
  trim string characters
  vsprintf format values
`.trim().split("\n").map((line) => line.trim().split(" ")).map(([name, ...parameters]) => [name, parameters])));

/** Functions whose result contains (parts of) their arguments and can undo escaping. */
export const PASS_THROUGH_FUNCTIONS = new Set([
  "strrev", "strstr", "stristr", "strchr", "strrchr", "strpbrk", "substr_replace", "str_rot13", "str_shuffle",
  "chr", "mb_chr", "mb_convert_case", "mb_strstr", "mb_stristr", "mb_strrchr", "mb_strrichr", "mb_strcut",
  "mb_convert_kana", "mb_ereg_replace", "mb_eregi_replace", "mb_ereg_replace_callback",
  "mb_convert_encoding", "mb_strimwidth", "mb_scrub", "mb_decode_mimeheader", "mb_decode_numericentity",
  "iconv", "iconv_substr", "iconv_mime_decode", "iconv_mime_encode", "mb_encode_mimeheader", "utf8_encode", "utf8_decode", "normalizer_normalize",
  "transliterator_transliterate", "grapheme_substr", "grapheme_strstr", "grapheme_stristr",
  "quoted_printable_encode", "quoted_printable_decode", "idn_to_ascii", "idn_to_utf8", "ereg_replace", "eregi_replace",
  "gettext", "_", "ngettext", "dgettext", "dngettext", "dcgettext", "dcngettext", "msgfmt_format_message", "hebrev",
  "locale_canonicalize", "locale_get_primary_language", "locale_get_display_name", "locale_get_display_language",
  "locale_lookup", "locale_minimize_subtags", "locale_add_likely_subtags", "tidy_repair_string",
  "html_entity_decode", "htmlspecialchars_decode", "strip_tags", "stripslashes", "stripcslashes",
  "quotemeta", "preg_quote", "urldecode", "rawurldecode", "base64_decode", "hex2bin",
  "convert_uudecode", "sodium_hex2bin", "sodium_base642bin", "pack", "gzuncompress", "gzinflate", "gzdecode", "json_encode", "json_decode", "serialize",
  "unserialize", "var_export", "print_r", "wordwrap", "chunk_split", "basename",
  "dirname", "pathinfo", "parse_url",
  "preg_replace_callback", "preg_replace_callback_array", "sscanf", "strtok",
  "escapeshellarg", "escapeshellcmd", "simplexml_load_string", "yaml_parse", "parse_ini_string",
  "range",
  // WordPress
  "sanitize_text_field", "sanitize_textarea_field", "sanitize_email", "sanitize_user", "sanitize_url",
  "esc_html", "esc_attr", "esc_url", "esc_url_raw", "esc_textarea", "esc_js", "wp_unslash",
  "stripslashes_deep", "wp_kses", "wp_kses_post", "wp_kses_data", "wp_strip_all_tags", "wp_specialchars_decode",
  "apply_filters", "wp_parse_list", "wp_parse_url", "untrailingslashit", "trailingslashit", "wp_basename",
  "wp_normalize_path", "wp_html_excerpt", "wp_trim_words", "sanitize_option", "sanitize_meta", "sanitize_term_field",
  "sanitize_mime_type", "wp_json_encode", "wpautop", "force_balance_tags", "balancetags", "remove_accents", "esc_xml",
  // Laravel
  "e", "optional", "value", "collect", "data_get", "array_get", "head", "last",
]);

/**
 * Methods of a collection, as `collect($ids)` returns it, that do the same as a
 * function of PHP: its name, and which of its arguments the collection is.
 */
export const COLLECTION_METHODS = lookup<readonly [string, number]>({
  map: ["array_map", 1], filter: ["array_filter", 0], implode: ["implode", 1], join: ["implode", 1],
  values: ["array_values", 0], unique: ["array_unique", 0], merge: ["array_merge", 0], concat: ["array_merge", 0], keys: ["array_keys", 0],
  flip: ["array_flip", 0], reverse: ["array_reverse", 0], intersect: ["array_intersect", 0], first: ["reset", 0], last: ["end", 0],
});

/** Functions among them that only leave out parts of their first argument: the others do not get into the result. */
export const CUTTING_FUNCTIONS = new Set([
  "strstr", "stristr", "strchr", "strrchr", "strpbrk", "mb_strstr", "mb_stristr", "mb_strrchr", "mb_strrichr", "mb_strcut",
  "grapheme_strstr", "grapheme_stristr", "grapheme_substr", "iconv_substr", "strtok", "strip_tags",
  "basename", "wp_basename", "dirname", "pathinfo", "parse_url", "wp_parse_url",
]);

/** Functions that cut their first argument into a list. */
export const SPLITTING_FUNCTIONS = new Set([
  "str_split", "mb_str_split", "grapheme_str_split", "array_chunk", "str_getcsv",
]);

/** Functions among PASS_THROUGH_FUNCTIONS that write the keys of an array into their result, too. */
export const KEY_WRITING_FUNCTIONS = new Set(["json_encode", "wp_json_encode", "serialize", "var_export", "print_r"]);

/** Functions that do the same to each element of an array as to one text: which of their arguments that is. */
export const ELEMENTWISE_FUNCTIONS = lookup<number>({
  str_replace: 2, str_ireplace: 2, preg_replace: 2, preg_filter: 2, preg_replace_callback: 2, substr_replace: 0, mb_convert_encoding: 0,
});

/** Functions that compare two texts and return 0 when they are the same, apart from the case of the letters. */
export const SAME_TEXT_FUNCTIONS = new Set(["strcmp", "strcasecmp"]);

/** Functions that always return false since PHP 5.4. */
export const MAGIC_QUOTES_FUNCTIONS = new Set(["get_magic_quotes_gpc", "get_magic_quotes_runtime"]);

/** Functions among them whose result can have any character, even when their argument has only digits and letters. */
export const DECODING_FUNCTIONS = new Set([
  "chr", "mb_chr", "hex2bin", "base64_decode", "urldecode", "rawurldecode", "html_entity_decode",
  "htmlspecialchars_decode", "mb_decode_numericentity", "quoted_printable_decode", "convert_uudecode",
  "sodium_hex2bin", "sodium_base642bin", "pack",
]);

/** Functions among those that need no `%`, `&` or `=` for it: a number is enough. */
export const NUMBER_DECODING_FUNCTIONS = new Set([
  "chr", "mb_chr", "hex2bin", "base64_decode", "convert_uudecode", "sodium_hex2bin", "sodium_base642bin", "pack",
]);

/** Functions among them that can write quotes or backslashes of their own, or return anything a callback does. */
export const REWRITING_FUNCTIONS = new Set([
  "json_encode", "serialize", "var_export", "escapeshellarg", "escapeshellcmd", "preg_quote", "quotemeta", "esc_js",
  "iconv", "mb_convert_encoding", "transliterator_transliterate", "normalizer_normalize", "idn_to_ascii",
  "idn_to_utf8", "iconv_mime_decode", "mb_decode_mimeheader", "wp_specialchars_decode", "unserialize",
  "gzuncompress", "gzinflate", "gzdecode", "preg_replace_callback", "preg_replace_callback_array",
  "mb_ereg_replace_callback", "wp_kses", "wp_kses_post", "wp_kses_data", "apply_filters", "value", "wp_json_encode",
  "wpautop", "force_balance_tags", "balancetags", "yaml_parse", "parse_ini_string", "simplexml_load_string",
]);

/** Functions that sort the array given to them: which of its keys an element keeps. */
export const SORT_FUNCTIONS = lookup<"all" | "unnamed" | "none">({
  sort: "all", rsort: "all", usort: "all", shuffle: "all", array_multisort: "unnamed", asort: "none", arsort: "none",
  uasort: "none", ksort: "none", krsort: "none", uksort: "none", natsort: "none", natcasesort: "none",
});

/** Functions that return an array with some of the elements of their first argument, under the same keys. */
export const SOME_ELEMENTS_FUNCTIONS = new Set([
  "array_diff", "array_diff_key", "array_diff_assoc", "array_diff_ukey", "array_diff_uassoc", "array_udiff", "array_udiff_assoc",
  "array_udiff_uassoc", "array_intersect_uassoc", "array_intersect_ukey", "array_uintersect_assoc", "array_uintersect_uassoc",
  "iterator_to_array",
]);

/** Functions that return one element of an array. */
export const ELEMENT_FUNCTIONS = new Set([
  "current", "pos", "next", "prev", "array_find",
]);

/** Functions that return the first or the last element of an array. */
export const END_FUNCTIONS = lookup<"first" | "last">({
  reset: "first", array_first: "first", array_shift: "first", end: "last", array_last: "last", array_pop: "last",
});

/** Functions that return one key of an array, and the position of that array. */
export const KEY_FUNCTIONS = lookup<number>({
  key: 0, array_key_first: 0, array_key_last: 0, array_rand: 0, array_find_key: 0, array_search: 1,
});

/** Calls that return the request object of a framework. */
export const REQUEST_FACTORY_METHODS = new Set([
  "getrequest", "getcurrentrequest", "getmainrequest", "getmasterrequest", "createfromglobals", "fromglobals",
]);

/** The same for static methods with a common name. */
export const REQUEST_FACTORIES = new Set([
  "request::capture", "request::instance", "request::getinstance", "services::request", "services::incomingrequest",
  "drupal::request", "flight::request",
]);

/** Methods with input in any object: `$this->_getParam('id')`, `$this->params()->fromQuery('id')` of Zend and Laminas. */
export const INPUT_METHODS = new Set([
  "_getparam", "_getallparams", "fromquery", "frompost", "fromroute", "fromheader", "fromfiles",
]);

/** Methods that return what was typed after a console command: `$this->argument('id')` of Laravel, `$input->getOption('id')` of Symfony. */
export const CONSOLE_METHODS = new Set([
  "argument", "arguments", "option", "options", "ask", "anticipate", "secret", "getargument", "getarguments", "getoption", "getoptions",
]);

/** `$this->params['url']` in controllers of CakePHP 1 and 2. */
export const REQUEST_PARAMS = new Set(["url", "named", "pass", "form", "data"]);

/** The same for `$this->uri` of CodeIgniter 3. */
export const URI_METHODS = new Set(["segment", "rsegment", "slash_segment", "segment_array", "rsegment_array", "uri_string", "uri_to_assoc"]);

/** Functions that return what an open file holds next. */
export const STREAM_FUNCTIONS = new Set([
  "fgets", "fgetss", "fgetc", "fread", "fgetcsv", "fscanf", "stream_get_contents", "stream_get_line",
]);

/** Functions that return what is in the file they get the path of. */
export const FILE_FUNCTIONS = new Set([
  "file_get_contents", "file", "fopen", "gzopen", "gzfile", "simplexml_load_file", "parse_ini_file", "yaml_parse_file",
  "exif_read_data",
]);

/** The same for methods of libraries for spreadsheets and other formats (`IOFactory::load($path)`). */
export const FILE_READING_METHODS = new Set([
  "load", "loadfile", "parse", "parsefile", "createfrompath", "toarray", "tocollection",
]);

/** Methods that fill an object with what is in a file or text: `$dom->loadXML($xml)`, `$zip->open($path)`. */
export const LOADING_METHODS = new Set(["load", "loadxml", "loadhtml", "loadhtmlfile", "open", "xml"]);

/** Methods of an uploaded file that return what the client sent; the others tell its size, or where it is. */
export const UPLOAD_METHOD_RE = /client|original|content|stream|^get$/;

/** Classes whose objects hold what their constructor gets. */
export const HOLDER_CLASSES = new Set([
  "arrayobject", "arrayiterator", "recursivearrayiterator", "iteratoriterator", "limititerator", "simplexmlelement", "domxpath",
]);

/** Accessors of a request object (Laravel, Symfony, PSR-7, CodeIgniter, CakePHP, Yii). */
export const REQUEST_INPUT_METHODS = new Set([
  "input", "get", "query", "post", "all", "only", "except", "cookie", "header", "route", "json",
  "string", "str", "collect", "validated", "safe", "validate", "old", "getcontent", "content",
  "keys", "file", "files", "allfiles", "server", "path", "url", "fullurl", "fullurlwithquery",
  "getrequesturi", "getquerystring", "getpathinfo", "segment", "segments", "useragent",
  "bearertoken", "offsetget", "toarray", "getget", "getpost", "getvar", "getjson", "getrawinput",
  "getdata", "getquery", "getparam", "getqueryparams", "getparsedbody", "getcookieparams",
  "getheaderline", "getheader", "getheaders", "getserverparams", "getuploadedfiles", "getbody",
  "getattribute", "param", "params", "getpostget", "getgetpost", "getcookie", "get_post", "post_get",
  "input_stream", "user_agent", "request_headers", "get_request_header", "geturi", "getpayload", "array", "fluent",
  // Joomla
  "getstring", "getraw", "gethtml", "getusername", "getarray",
  // WordPress
  "get_param", "get_params", "get_json_params", "get_query_params", "get_body_params", "get_url_params", "get_body",
  "get_header", "get_headers", "get_file_params",
  // Yii and Zend
  "getqueryparam", "getbodyparam", "getbodyparams", "getrawbody", "getuseragent", "getreferrer", "getabsoluteurl", "geturl",
  "getparams", "getuserparam", "getuserparams",
  // CakePHP 2
  "data",
]);

/** Accessors that return a number, a condition, or text of letters and digits only. */
export const REQUEST_NUMERIC_METHODS = new Set([
  "integer", "float", "boolean", "has", "filled", "missing", "exists", "hasany", "anyfilled",
  "ismethod", "ajax", "pjax", "wantsjson", "expectsjson", "secure", "is", "routeis", "isjson",
  "getint", "getboolean", "getdigits", "is_ajax_request", "valid_ip",
  "getuint", "getfloat", "getbool", "getword", "getalnum",
]);

/** Filters for the third argument of `$input->get()` in Joomla that leave only such text. */
export const SAFE_INPUT_FILTERS = new Set(["int", "integer", "uint", "float", "double", "bool", "boolean", "word", "alnum"]);

/** Types for the parameters of a request in Moodle, whose values are such text. */
export const SAFE_PARAMETER_TYPE_RE = /^PARAM_(?:INT|INTEGER|FLOAT|NUMBER|BOOL|ALPHA|ALPHANUM)$/;

/** The ones that leave hyphens too. */
export const HYPHENATED_PARAMETER_TYPE_RE = /^PARAM_(?:ALPHAEXT|ALPHANUMEXT)$/;

/** Accessors that return an array, the others only when no name is given to them. */
export const REQUEST_LIST_METHODS = new Set([
  "all", "only", "except", "validated", "validate", "safe", "keys", "toarray", "allfiles", "segments", "getarray", "array", "getqueryparams",
  "getparsedbody", "getcookieparams", "getserverparams", "getuploadedfiles", "getheaders", "get_params", "get_json_params", "get_query_params",
  "get_body_params", "get_url_params", "get_file_params", "get_headers", "request_headers", "getbodyparams", "getparams", "getuserparams",
]);
export const REQUEST_ALL_METHODS = new Set([
  "input", "get", "query", "post", "cookie", "server", "json", "getget", "getpost", "getvar", "getjson", "getrawinput", "getdata", "getquery",
  "get_post", "post_get", "getpostget", "getgetpost", "getcookie", "param", "params", "input_stream", "file", "files",
]);

/** Functions that return an array. */
export const ARRAY_FUNCTION_RE = new RegExp(`^(?:${[
  "array_(?:change_key_case|chunk|column|combine|count_values|diff\\w*|fill\\w*|filter|flip|u?intersect\\w*|keys|map|merge\\w*|pad|replace\\w*|reverse|slice|splice|udiff\\w*|unique|values)",
  "apache_request_headers", "compact", "explode", "fgetcsv", "filter_(?:input|var)_array", "func_get_args", "get_object_vars", "getallheaders", "getopt",
  "iterator_to_array", "json_decode", "(?:mb_|preg_)split", "(?:mb_)?str_split", "preg_grep", "range", "str_getcsv", "wp_parse_args",
].join("|")})$`);

/** Functions whose array has the keys 0, 1, 2 and so on, whatever they were given. */
export const LIST_FUNCTIONS = new Set([
  "array_keys", "array_rand", "array_values", "explode", "fgetcsv", "file", "func_get_args", "glob", "mb_split", "mysqli_fetch_all", "pg_fetch_all",
  "preg_split", "range", "scandir", "split",
]);

/** Accessors whose array has only keys that the code lists. */
export const REQUEST_FIXED_KEYS_METHODS = new Set(["only", "validated", "validate"]);

const COOKIE_METHODS = new Set(["cookie", "getcookie", "getcookieparams"]);
const SERVER_METHODS = new Set([
  "header", "getheader", "getheaderline", "getheaders", "server", "getserverparams", "useragent",
  "bearertoken", "user_agent", "request_headers", "get_request_header", "get_header", "get_headers", "getuseragent", "getreferrer",
]);
const FILE_METHODS = new Set(["file", "files", "allfiles", "getuploadedfiles", "get_file_params"]);

/** Kind of input a request accessor returns. */
export function requestSourceKind(method: string): TaintSourceKind {
  if (COOKIE_METHODS.has(method)) {
    return "COOKIE";
  }
  if (SERVER_METHODS.has(method)) {
    return "SERVER";
  }
  return FILE_METHODS.has(method) ? "FILES" : "REQUEST";
}

/** Accessors on an input bag that strip everything but safe characters. */
export const BAG_SAFE_METHODS = new Set(["getint", "getdigits", "getalnum", "getalpha", "getboolean"]);

/** Methods of any object that return dates or generated ids. */
export const CLEAN_METHODS = new Set([
  "todatestring", "todatetimestring", "totimestring", "toisostring", "toiso8601string", "toatomstring",
  "torfc3339string", "gettimestamp", "lastinsertid", "count", "rowcount", "num_rows", "get_charset_collate",
  "get_blog_prefix",
]);

/** Laravel string / array helpers (`Str::lower($x)`): results contain their arguments. */
export const HELPER_CLASSES = new Set(["str", "arr"]);

/** Class properties that hold table names or prefixes (`->table`, `->tableName`, `->prefix`). */
export const TABLE_PROPERTY_RE = /^->(?:\w*_)?(?:table|tbl|prefix)(?:_?[Nn]ame|s)?$|^->\w*(?:Table|TableName|Prefix)$/;

/** Functions and methods that return one (`getTable()`, `get_table_name()`, `getTablePrefix()`). */
export const TABLE_FUNCTION_RE = /^(?:\w*_)?(?:table|tbl|prefix)(?:_?[Nn]ame)?$|[a-z](?:Table|TableName|Prefix)$/;

/** Validation helpers whose argument, when they return true, has no quotes or spaces. */
export const CLEAN_CHECKS = new Set([
  "ctype_alnum", "ctype_alpha", "ctype_xdigit", "ctype_lower", "ctype_upper",
  "wp_is_uuid", "isuuid", "isulid", "is_uuid",
]);

export const NUMERIC_CHECKS = new Set([
  "is_numeric", "ctype_digit", "is_int", "is_integer", "is_long", "is_float", "is_double", "is_bool",
]);

/** Functions that end the request. */
export const EXIT_FUNCTIONS = new Set([
  "abort", "dd", "wp_die", "wp_send_json", "wp_send_json_error", "wp_send_json_success", "wp_send_jsonp",
  "show_404", "show_error",
]);

/**
 * Functions that end the request when their result is not used: `redirect($url);`
 * exits in CodeIgniter, `return redirect($url);` returns a response in Laravel.
 */
export const EXIT_STATEMENTS = new Set(["redirect"]);

/** Other functions that return true or false and say something about an argument, see `applyCallGuard` in coreFlow.ts. */
export const CHECK_FUNCTIONS = new Set([
  "in_array", "array_key_exists", "key_exists", "preg_match", "is_null", "is_array",
  "str_contains", "str_starts_with", "str_ends_with", "property_exists", "method_exists",
]);

/** Functions that tell whether, or where, their first argument has the second one in it. */
export const SEARCH_FUNCTIONS = new Set([
  "str_contains", "str_starts_with", "str_ends_with", "strpos", "stripos", "strrpos", "strripos", "mb_strpos", "mb_stripos", "strstr", "stristr",
]);

/** Functions that return the elements of a list for which something is true: which argument the list is. */
export const FILTERING_FUNCTIONS = lookup<number>({ array_filter: 0, array_intersect: 0, array_intersect_key: 0, preg_grep: 1 });

/** Methods of a Laravel collection that check something, and the functions that do the same with an array. */
export const COLLECTION_CHECKS = lookup<string>({
  contains: "in_array", containsstrict: "in_array", doesntcontain: "in_array", has: "array_key_exists",
});

/** Functions that end the request when their first argument has this truth value. */
export const CONDITIONAL_EXITS = lookup<boolean>({
  abort_if: true, throw_if: true, abort_unless: false, throw_unless: false,
});

const LANGUAGE_CONSTRUCTS = new Set([
  "if", "elseif", "while", "for", "foreach", "switch", "match", "catch", "isset", "empty", "unset", "array", "list",
  "echo", "print", "exit", "die", "return", "and", "or", "xor", "use", "fn", "function",
]);

/** A language construct or a function of PHP that throws no exceptions. */
export function isHarmless(name: string): boolean {
  return LANGUAGE_CONSTRUCTS.has(name) || CHECK_FUNCTIONS.has(name) || NUMERIC_FUNCTIONS.has(name) || CLEAN_FUNCTIONS.has(name)
    || PASS_THROUGH_FUNCTIONS.has(name) || DELIMITED_FUNCTIONS.has(name) || ESCAPING_NEUTRAL_FUNCTIONS.has(name)
    || SOME_ELEMENTS_FUNCTIONS.has(name) || ELEMENT_FUNCTIONS.has(name) || name in END_FUNCTIONS || name in SORT_FUNCTIONS
    || name in KEY_FUNCTIONS || name in TRIM_FUNCTIONS || name in CASE_FUNCTIONS
    || /^(?:is_|ctype_|array_|str_|preg_|mb_|filter_)|^(?:count|sizeof|isset|compact|define|defined|header|session_\w+|error_log|var_dump)$/.test(name);
}
