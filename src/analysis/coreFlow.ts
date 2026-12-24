/**
 * Scope-aware, flow-sensitive data-flow engine over the php-parser AST.
 *
 * It walks a PHP program in source order, keeping one variable state per
 * function / method / closure (plus the top-level script scope). Every
 * expression evaluates to a `Value` (see coreValue.ts) that records the user
 * input reaching it, how that input was made safe, and, for strings and arrays,
 * how they were composed.
 *
 * Loop bodies are walked twice, the first time silently, so that a value assigned
 * late in one round is seen early in the next. Calls of functions defined in the
 * same file are evaluated with their actual arguments, within a budget.
 *
 * A condition is a value, too: true or false, with what either says about the
 * variables it looks at (`cases`, see coreValue.ts). So it makes no difference
 * whether it is tested where it is written, stored in `$ok` first, or returned by
 * a function of the file.
 *
 * The engine knows nothing about SQL APIs; callers get a hook for every call
 * node (in source order, with the state current at that point) and use
 * `evaluate()` to inspect the arguments.
 */

import {
  addArrays, ArrayItem, arrayOf, assignPath, combined, converted, elementUnder, inAnyOrder, keyedBy, keyList, listed, mapped, maybeChanged, mergeArrays, padded,
  PathStep, pushed, Range, renumbered, reversed, sliceOf, spliced, spread, takeEnd, thinned,
} from "./coreArray";
import {
  callArguments, CalleeInfo, chainKind, Changers, changersIn, chainTerms, className, describeCallee, foreignWrites, isCallableSyntax, isConstantLookup, isEverywhere, isLeaf, isLiteral,
  isLookup, isNumericType, isPropertyLookup, isPublic, joinedOperands, lastSegment, NUMERIC_TYPES, operandsOf, parameterName, propertyWrites, roundsWaited, SKIP_KEYS, typeNames, variablesByReference,
} from "./coreAst";
import {
  CallSites, callSites, closuresIn, HeldClass, heldClasses, mayReadInput, MovingCalls, namesReaching, usedMembers, writesAnyProperty, writesProperties,
} from "./coreClasses";
import {
  ARRAY_FUNCTION_RE, BACKSLASH_ESCAPES, BAG_SAFE_METHODS, BINARY_FLAG, CASE_FUNCTIONS, CHECK_FUNCTIONS, CLEAN_CHECKS, CLEAN_FILTERS, CLEAN_FUNCTIONS,
  CLEAN_METHODS, COLLECTION_CHECKS, COLLECTION_METHODS, CONDITIONAL_EXITS, CONSOLE_METHODS, CUTTING_FUNCTIONS, DATE_CLASSES, DATE_EXPRESSION_RE, DECODING_FUNCTIONS, DELIMITED_FUNCTIONS,
  ELEMENT_FUNCTIONS, ELEMENTWISE_FUNCTIONS, END_FUNCTIONS, ESCAPE_FUNCTIONS,
  ESCAPE_METHODS, ESCAPING_FILTERS, ESCAPING_NEUTRAL_FUNCTIONS, EXIT_FUNCTIONS, EXIT_STATEMENTS, FILTER_IDS, FILTER_NAMES, HELPER_CLASSES,
  FILE_FUNCTIONS, FILE_READING_METHODS, FILTERING_FUNCTIONS, HOLDER_CLASSES, HYPHENATED_FUNCTIONS, HYPHENATED_PARAMETER_TYPE_RE,
  INPUT_CONSTANTS, INPUT_METHODS, isHarmless, LOADING_METHODS, REQUEST_FACTORIES, REQUEST_FACTORY_METHODS, UPLOAD_METHOD_RE, URI_METHODS, KEY_FUNCTIONS, KEY_WRITING_FUNCTIONS, LIST_FUNCTIONS,
  MAGIC_QUOTES_FUNCTIONS, NUMBER_DECODING_FUNCTIONS, NUMERIC_CHECKS, NUMERIC_FILTERS, NUMERIC_FUNCTIONS, NUMERIC_SERVER_KEYS,
  PASS_THROUGH_FUNCTIONS, QUOTE_FUNCTIONS, QUOTE_METHODS, REQUEST_ALL_METHODS, REQUEST_FIXED_KEYS_METHODS, REQUEST_INPUT_METHODS,
  REQUEST_LIST_METHODS, REQUEST_NUMERIC_METHODS, REQUEST_PARAMS, requestSourceKind, REWRITING_FUNCTIONS, riskForSource, SAFE_INPUT_FILTERS,
  SAFE_PARAMETER_TYPE_RE, SAME_TEXT_FUNCTIONS, SEARCH_FUNCTIONS, SPLITTING_FUNCTIONS, STREAM_FUNCTIONS, SIGNED_FILTERS, SINGLE_QUOTE_ESCAPES, SOME_ELEMENTS_FUNCTIONS, SORT_FUNCTIONS, SUPERGLOBALS, TABLE_FUNCTION_RE,
  TABLE_PROPERTY_RE, TRIM_FUNCTIONS, TYPE_NAME_FUNCTIONS, VISIBLE_ARGUMENT_FUNCTIONS,
} from "./coreBuiltins";
import {
  capturedTextSafety, keepsEscaping, keepsEscapingOf, literalTextSafety, matchedTextSafety, needsCharacter, TextSafety, unmatchedTextSafety, weakerSafety,
} from "./coreRegex";
import {
  actionRisk, constraintsOf, hasAttribute, isController, isLaravelRoute, queryAttribute, routeOfAttributes, routeOfCall, RouteParts, takesText,
} from "./coreRoutes";
import { Clock, commonKnowledge, fewerCases, FlowState, joinChoices, Place } from "./coreState";
import { cutParts, listsCharacter, replaceInParts, trimParts } from "./coreStrings";
import { validatedBy } from "./coreValidation";
import {
  addsInput, anyInput, asCondition, asKey, asNumber, asString, bothHold, bringsBreakers, canBeSame, Case, changeAt, CLEAN, compares,
  BOOLEAN, CONSTANT, constantsOf, decoded, DELIMITED, doubted, DynPart, elementAt, elementOf, elementsOf, EMPTY_ARRAY, equals, escapedValue,
  FALSE, FALSY, fieldOf, fixedText, flat, FlowSource, FunctionValue, gainsInput, gapless, Handle, hasInput, holdsInput, instancesOf, isArray, isCollection, isEmptyText, holdsObjects, isGapless, isIndex, isNothing, isSafeAnywhere, isSafeThroughout, isSameSummary, lowestIndex, isSet, isStatement, isTrue, joinFlat,
  keysOf, Knowledge, Known, lasting, likeList, listOf, literal, loosened, manyOf, MAYBE_QUOTED, mayBeObject, mergeAlternatives, mergeLoopEntry,
  mergeValues, negated, NEVER, NOT_IN_DOUBLE_QUOTES, NOT_IN_MYSQL, NOT_IN_STANDARD_SQL, NULL, NUMERIC, OBJECT, Part, PLAIN, pushPart, quotedValue, rearranged, REMOVED,
  REQUEST_OBJECT, restricted, SIGNED, sizeOf, storedAt, stringValue, summary, tainted, TaintSourceKind, Test, transformed, TRUE, TRUSTED,
  unionTaint, UNKNOWN, unsafeInput, Value, withElements, withInputOf, withoutQuotes, withPath,
} from "./coreValue";

const NUMERIC_SPRINTF_CONVERSIONS = new Set(["b", "d", "e", "E", "f", "F", "g", "G", "h", "H", "o", "u", "x", "X"]);
const SPRINTF_PLACEHOLDER_RE = /%(?:(\d+)\$)?(?:[-+ 0]|'.){0,8}\d{0,9}(?:\.\d{1,9})?([bcdeEfFgGhHosuxX%])/g;

/** Placeholders of $wpdb->prepare(). */
const PREPARE_PLACEHOLDER_RE = /%(?:%|(?:(\d{1,3})\$)?[-+ 0]{0,4}(?:'.)?\d{0,9}(?:\.\d{1,9})?([dfFsi]))/g;

/** Calls of same-file functions followed inside each other. */
const MAX_CALL_DEPTH = 6;
/** AST nodes visited for one call, with all the calls inside of it, as long as that many were visited for the ones before it. */
const CALL_STEPS: ReadonlyArray<{ before: number; steps: number }> = [
  { before: 200_000, steps: 6_000 }, { before: 400_000, steps: 2_000 }, { before: 700_000, steps: 500 },
];
/** Loops inside each other that are walked twice; the ones further inside once. */
const MAX_REPEATED_LOOPS = 24;
/** Types of properties that Livewire fills from the browser as they come. */
const CLIENT_TYPES = new Set(["string", "array", "mixed", "iterable", "null"]);
const isFromClient = (type: any): boolean => typeNames(type).every((name) => CLIENT_TYPES.has(name));
/** Public methods of a Livewire component that only Livewire itself calls, or whose arguments do not come from the browser. */
const LIVEWIRE_HOOK_RE = /^(?:__|mount|boot|render|(?:de)?hydrate|placeholder$|rules$|messages$|exception$)/i;
const COUNT_FUNCTIONS = new Set(["count", "sizeof"]);
const SIZE_FUNCTIONS = new Set([...COUNT_FUNCTIONS, "strlen"]);
/** `while (list($key, $value) = each($array))`, the `foreach` of old code. */
const EACH_FUNCTIONS = new Set(["each"]);
/** Functions that add elements to an array or tell something about it, but do not give one of them back. */
const COUNTING_FUNCTIONS = new Set([...COUNT_FUNCTIONS, "array_push", "array_key_exists", "key_exists", "in_array"]);
/** Functions that turn a value into another one, always in the same way: what is known of the one says what the other is. */
const CONVERTING_FUNCTIONS = new Set([
  ...Object.keys(TRIM_FUNCTIONS), ...Object.keys(CASE_FUNCTIONS), ...SIZE_FUNCTIONS, "mb_strlen", "strval", "intval", "floatval",
]);
/** Functions that give false for null and for an empty text, see `checkOfNothing()`. */
const FINDING_FUNCTIONS = new Set(["filter_var", "array_search"]);
/** Name of a variable that is not in the code. */
const UNUSED = "=unused";
/** Position of the callback among the arguments of functions of PHP that call it for elements. */
const CALLBACK_ARGUMENT: Readonly<Record<string, number>> = {
  array_map: 0, array_filter: 1, array_reduce: 1, array_walk: 1, array_walk_recursive: 1, usort: 1, uasort: 1, uksort: 1, preg_replace_callback: 1,
};
/** Words of SQL in the code of a class: it is worth the time to learn about its properties. */
const SQL_WORD_RE = /raw\s{0,9}\(|["'\s](?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO|FROM|WHERE|ORDER\s+BY|TRUNCATE)\s/i;
/** AST nodes visited in all for that, and rounds until nothing new is found. */
const MAX_PROPERTY_STEPS = 60_000;
const MAX_PROPERTY_ROUNDS = 6;
/** Functions with static variables that are followed to learn about others. */
const MAX_EXPLORING = 4;
/** Calls of a private method whose arguments are put together. */
const MAX_PRIVATE_CALLS = 64;
/** `DB` is the facade of Laravel, whose `escape()` puts quotes around the text. */
const LARAVEL_DB_RE = /\bIlluminate\\|\bDB::(?:select|statement|unprepared|raw|table|connection|transaction)\s*\(/;
/** Parameters without a type that are a request object. */
const REQUEST_NAME_RE = /^(?:request|req)$/i;
const COMPARISON_RE = /^(?:[<>]=?|!==?)$/;
/** Variables of a loop, each of which takes over the value of the next, that are followed through as many rounds. */
const MAX_DELAYED_COPIES = 3;
/** Functions that return an empty array when each element (or key) of the first one is in the others. */
const DIFFERENCE_FUNCTIONS = new Set(["array_diff", "array_diff_key"]);
const KEY_LIST_FUNCTIONS = new Set(["array_keys"]);
/** Functions that count the characters at the start of a text that are in a list, or not in it. */
const SPAN_FUNCTIONS = new Set(["strspn", "strcspn"]);
const LENGTH_FUNCTIONS = new Set(["strlen"]);
const CLASS_NAME_FUNCTIONS = new Set(["get_class", "get_called_class", "get_parent_class"]);
/** Methods that a call with an unknown name is followed to. */
const MAX_DISPATCHED = 16;
/** Characters after `static $x;` in which the function may assign an object to it. */
const MAX_STATIC_DISTANCE = 2_000;
/** Longest expression that is remembered by its source text. */
const MAX_REMEMBERED_TEXT = 300;
/** Expressions evaluated per document; everything after that is of unknown origin. */
const MAX_EVALUATIONS = 3_000_000;
/** Constants a variable is remembered not to be equal to. */
const MAX_EXCLUDED = 8;
/** Points of a try block from which an exception may be caught. */
const MAX_INTERRUPTIONS = 8;

/** Longest text that `explode()` is worked out for, in parts. */
const MAX_EXPLODED = 64;

/** Longest list whose elements are names of variables (`foreach ([...] as $name) $$name = ...`) that is walked one by one. */
const MAX_NAMED_ROUNDS = 32;

/** Loops in each other up to which a round is walked for what the body writes to the array, and expressions evaluated in these. */
const MAX_SWEPT_LOOPS = 4;
const MAX_WRITE_EVALUATIONS = 100_000;

/** Arguments that a list of unknown length is taken for (`f(...$list)`), at least. */
const MAX_SPREAD = 4;

/** Holds the arguments of the function being followed, for func_get_args(). */
const ARGUMENTS = "$#";
/** The text that strtok() takes the next piece from. */
const TOKENS = "tokens::";
/** Changes each time that the code moves on in an array or an iterator: what `current($a)` gives is another element then. */
const POSITION = "position::";
const MOVING_FUNCTIONS = new Set(["next", "prev", "reset", "end", "each"]);
const MOVING_METHODS = new Set(["next", "prev", "previous", "rewind", "seek", "shift", "pop", "dequeue", "extract", "advance"]);
/** The current element of a loop is still in the array: `foreach ($a as $k => $v) { if (...) { unset($a[$k]); } }`. */
const KEPT = "$kept ";

/** Stands among the names of variables for one that is only known at run time (`$$name`). */
const ANY_VARIABLE = "$$";

/** Expressions whose operands are evaluated again whenever they are; see `valueCache`. */
const COMPOSED_KINDS = new Set([
  "call", "new", "bin", "encapsed", "retif", "match", "array", "assign", "unary", "isset", "empty", "cast",
]);

const CHANGING_KINDS = new Set(["assign", "assignref", "pre", "post", "yield", "yieldfrom"]);

/** Names under which a state holds what a function returns, or an exception. */
const RETURNED = "return";
const THROWN = "throw";

/** Functions of PHP that change the array or variable given at this position. */
const CHANGED_ARGUMENT: Record<string, number> = Object.assign(Object.create(null), {
  array_push: 0, array_unshift: 0, array_pop: 0, array_shift: 0, array_splice: 0, settype: 0, preg_match: 2, preg_match_all: 2,
  ...Object.fromEntries(Object.keys(SORT_FUNCTIONS).map((name) => [name, 0])),
});

/** Exceptions of PHP: only a `catch` with their own type or a general one catches them. */
const PHP_EXCEPTIONS = new Set([
  "badfunctioncallexception", "badmethodcallexception", "domainexception", "errorexception", "exception",
  "invalidargumentexception", "jsonexception", "lengthexception", "logicexception", "mysqli_sql_exception",
  "outofboundsexception", "outofrangeexception", "overflowexception", "pdoexception", "rangeexception",
  "runtimeexception", "underflowexception", "unexpectedvalueexception",
]);
const GENERAL_EXCEPTIONS = new Set(["throwable", "exception", "runtimeexception", "logicexception"]);

/** Names of the classes in `catch (A | B $e)`, in lower case. */
const caughtBy = (clause: any): string[] => (clause?.what ?? []).map((type: any) => lastSegment(String(type?.name ?? "")).toLowerCase());

const BLOCK_KINDS = new Set(["if", "foreach", "for", "while", "do", "switch", "try", "closure", "arrowfunc"]);
/** Blocks in blocks whose paths are told apart. Deeper ones do not occur in real code, but would take very long. */
const MAX_BLOCKS = 48;

/** Name of the label that a `goto` jumps to or that stands here. */
const labelName = (node: any): string => String(node.kind === "goto" ? node.label?.name ?? node.label : node.name?.name ?? node.name);
/** Lists of statements with labels in each other for which `goto` is followed. */
const MAX_LABELLED = 4;
/** States kept for one label. */
const MAX_ARRIVALS = 32;

const STATEMENT_KINDS = new Set([
  "expressionstatement", "return", "echo", "if", "foreach", "for", "while", "do", "switch", "try", "throw", "unset",
  "static", "declare",
]);

/** Gets every function and method call, and every `new`, where it stands and wherever a followed call leads to it. */
export interface CallHook {
  (node: any, engine: FlowEngine): void;
}

/** Synthetic node that evaluates to a given value. */
function valueNode(value: Value): any {
  return { kind: "value", value };
}

function safeText(safety: TextSafety): Value | null {
  switch (safety) {
    case "anywhere":
      return CLEAN;
    case "hyphenated":
      return SIGNED;
    case "delimited":
      return DELIMITED;
    case "quoted":
      return PLAIN;
    default:
      return null;
  }
}

/** A loop or switch that `break` / `continue` can leave. */
interface JumpTarget {
  loop: string | null;
  base: FlowState;
  breaks: FlowState[];
  continues: FlowState[];
}

/** Statements among which labels stand that `goto` can jump to. */
interface LabelledCode {
  code: readonly any[];
  base: FlowState;
  /** The states with which `goto` has left for each of the labels. */
  arrivals: ReadonlyMap<string, FlowState[]>;
}

/** One round of a loop. */
interface Round extends JumpTarget {
  /** State after the body, before the increments of a `for`. */
  end: FlowState;
  /** Versions of the loop variables of a foreach at its start. */
  item: number;
  key: number;
  passages: readonly Passage[];
}

/** A loop that is being walked. */
interface Loop {
  node: any;
  /** The state before it. */
  before: FlowState;
  /** The array it goes through; when that is the element of another one as well (`$row` is `$rows[$i]`), by both names. */
  arrays: readonly any[];
  /** The variable with the key of the current element. */
  index: any;
  counting: Counting | null;
  /** What a foreach goes through when that is no variable: PHP evaluates it once, before the first round. */
  list: Value | null;
}

/** What the variables of a foreach get in a round. */
interface Given {
  key: Value;
  item: Value;
  /** The round is about this element only: there is one for each. */
  isOnly?: boolean;
}

/** An array that a loop goes through, as a round finds it. */
interface Passage {
  array: any;
  /** `$a[$k]`, when the loop has a variable for the key. */
  element: any;
  versions: ReadonlyMap<string, number>;
}

/** See `afterWrites()`. */
interface OwnElement {
  /** `$a[$k]` as the key of what is known about it. */
  key: string;
  /** What it is before the round does anything. */
  value: Value;
  depth: number;
  /** What the round has written there (REMOVED: it took the element out), when nothing else reads it from the array; null when it may. */
  written: Value[] | null;
}

/** What an array is after a loop that has gone to each of its elements. */
interface Sweep {
  array: any;
  value: Value;
  element: Value | null;
  /** The loop has changed the elements by reference. */
  isAssigned: boolean;
}

/** A loop that goes through an array by number: `for ($i = 0; $i < count($a); $i++)`. */
interface Counting {
  array: any;
  /** The variable with the number. */
  index: any;
  /** `$a[$i]`, as `factKey()` gives it. */
  element: string;
  /** The number of elements is asked for in every round: the loop goes on when the array has grown. */
  isMeasured: boolean;
  isList: boolean;
  /** The end of a round for a number that is not a key of the array. */
  without: FlowState | null;
}

/** `count($a)`, or `count($a) - 1`: the number of the last element. */
interface Size {
  array: any;
  isLast: boolean;
  /** Versions of the variables that the array is in, when it was counted. */
  versions: ReadonlyMap<string, number>;
}

/** A variable or element that a loop may change, with its value before the loop and the one standing for it inside. */
interface Mark {
  readonly place: Place;
  readonly before: Value;
  readonly inside: Value;
}

/** Code that exceptions do not leave: a try block, or a function that is being followed. */
interface Handler {
  /** State at its start. */
  readonly base: FlowState;
  /** States with an exception under THROWN. */
  readonly thrown: FlowState[];
}

/** A call that is being followed. */
interface Frame extends Handler {
  /** States at each `return`, with the value under RETURNED. */
  readonly exits: FlowState[];
  /** What a generator yields. */
  readonly yields: Value[];
  /** The scope of the script, as far as it is known here. */
  readonly globals: FlowState | null;
}

interface ClassInfo {
  node: any;
  name: string;
  methods: Map<string, any>;
  /** `$this` as every method finds it: properties whose value is known class-wide, or that other methods fill with user input. */
  self: Value;
  /** The same for an object that has just been made. */
  fresh: Value;
  /** Static properties, by the name their value is stored under. */
  statics: Map<string, Value>;
  /** Properties declared as numbers (`->id`, `self::$id`): PHP converts what is assigned to them. */
  numeric: Set<string>;
}

/** A function whose code is known, with what it needs to run. */
interface Target {
  node: any;
  /** Variables captured by a closure. */
  scope: FlowState | null;
  /** Where the ones it captured by reference are (see `FunctionValue`). */
  home?: FlowState;
  /** Class of a method. */
  owner: ClassInfo | null;
  /** Expression for the object a method is called on, unless that is `$this`. */
  receiver?: any;
  /** The first argument is that object (`$closure->call($object, ...)`). */
  isBound?: boolean;
}

interface Parameter {
  /** Version of the variable. */
  version: number;
  /** The object it holds. */
  handle: Handle | null;
}

/** What a call of a same-file function returns and changes. */
interface Outcome {
  value: Value;
  /** The function always ends the request or throws. */
  never: boolean;
  /** Its variables at the end; null when the code was not followed. */
  scope: FlowState | null;
  /** Its parameters at the start. */
  parameters: ReadonlyMap<string, Parameter>;
  /** Its variables wherever an exception leaves it. */
  thrown: readonly FlowState[];
}

interface Replacement {
  search: string;
  value: Value;
  /** Expression the value comes from. */
  node: any;
}

/**
 * Escaping for a quoted literal written by hand: the backslash and the quotes,
 * control characters at will. No quote may get its backslash before the
 * backslashes are doubled, unless everything is replaced at once. Quotes that are
 * doubled while backslashes stay are escaped in standard SQL. Returns the literals
 * in which the result is not safe (see `NOT_IN_DOUBLE_QUOTES`), or null when it never is.
 */
function escapingBy(replacements: readonly Replacement[], isAtOnce: boolean): number | null {
  const texts = replacements.map(({ search, value }) => [search, fixedText(value) ?? "'"]);
  const replaces = (text: string): boolean => texts.some(([search]) => search === text);
  const doubling = texts.findIndex(([search]) => search === "\\");
  const isSound = replaces("'") && texts.every(([search, text], i) => {
    if (/^['"\\]$/.test(search)) {
      const isBackslashed = text === "\\" + search && doubling >= 0 && (isAtOnce || i >= doubling);
      return isBackslashed || text === (search === "\\" ? "" : search + search);
    }
    return /^[\0-\x1f]$/.test(search) && /^(?:[^'"\\]|\\[^'"\\])*$/.test(text);
  });
  if (!isSound) {
    return null;
  }
  const usesBackslash = texts.some(([search, text]) => /^['"]$/.test(search) && text !== search + search);
  return (replaces("\"") ? 0 : NOT_IN_DOUBLE_QUOTES) | (doubling < 0 ? NOT_IN_MYSQL : 0) | (usesBackslash ? NOT_IN_STANDARD_SQL : 0);
}

/** Input about an uploaded file in the path or object: it leads to what the client sent. */
function uploadsIn(value: Value): readonly FlowSource[] {
  const v = flat(value);
  return [...anyInput(v), ...v.filteredTaint, ...value.filteredTaint].filter(({ type }) => type === "FILES");
}

/** `$object->$name()`, but not `($object->callback)()`. */
function isDispatch({ kind, what }: any): boolean {
  return kind === "call" && isPropertyLookup(what) && !what.parenthesizedExpression && what.offset && what.offset.kind !== "identifier";
}

/** The expression for the name in `$object->$name()` and `$object->{'get' . $name}()`. */
function methodExpression({ what: { offset } }: any): any {
  return offset.kind === "encapsedpart" ? offset.expression : offset;
}

/** The code itself says what is called: `'trim'`, `[$object, 'name']`, `trim(...)`. */
function isNamedCallable(node: any): boolean {
  return node.kind === "string" || node.kind === "array" || isCallableSyntax(node);
}

/** The functions that a value can be the name of. */
function functionNames(value: Value): string[] {
  return (constantsOf(value) ?? []).filter((constant) => constant.length > 1 && constant.startsWith("=")).map((constant) => constant.slice(1));
}

/** The arguments that call_user_func_array() passes. */
function listedArguments(list: any): any[] {
  if (list?.kind !== "array") {
    return list ? [{ kind: "variadic", what: list }] : [];
  }
  return (list.items ?? []).map((item: any) => (item?.kind !== "entry" ? item
    : item.key?.kind === "string" ? { kind: "namedargument", name: String(item.key.value), value: item.value } : item.value));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Nothing is known about the object. */
function isOpaque(value: Value): boolean {
  return !value.object && !value.fields && !value.request && !hasInput(flat(value));
}

/** The text starts with what the client chose: a path or an address made that way leads anywhere. */
function isChosenByClient(value: Value): boolean {
  const start = value.str?.[0] ?? null;
  const { taint } = typeof start === "string" ? CONSTANT : start?.value ?? flat(value);
  return taint.some(({ type, risk }) => risk === "HIGH" && type !== "ARGV");
}

/** Text of which some pieces were replaced by `added`, which has no quotes. */
function withAdded(v: Value, added: string): Value {
  const isWord = ["anywhere", "hyphenated"].includes(literalTextSafety(added) ?? "");
  return isWord || (!v.signed && !added.includes("`")) ? v : { ...v, identifier: v.identifier && !added.includes("`"), signed: false };
}

/** The value is a string that is written in the code. */
function isFixedText({ str }: Value): boolean {
  return str !== null && str.every((p) => typeof p === "string");
}

/** The value is a number or a condition, not text or an array. */
function isLogical(value: Value | undefined): boolean {
  return value !== undefined && !value.fields && flat(value).numeric;
}

interface CallOutcome extends Outcome {
  /** The expression for each of the parameters, as far as the call shows it. */
  passed: readonly any[];
}

interface CachedCall {
  outcome: CallOutcome;
  /** What it depends on (see `inputsOf`): before the call and, during the `step` that it is a part of, once its effects are applied. */
  inputs: Array<{ known: readonly unknown[]; step: number | null }>;
}

function isSameList(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

export class FlowEngine {
  private readonly clock: Clock = { time: 0, shared: (name) => this.sharedValue(name) };
  private state: FlowState = new FlowState(null, this.clock, true);
  private jumps: JumpTarget[] = [];
  private labelled: LabelledCode[] = [];
  private blocks = 0;
  /** Enclosing try blocks of the current function, innermost last. */
  private handlers: Handler[] = [];
  /** The call being followed, null in code that is walked where it stands. */
  private frame: Frame | null = null;
  /** The variables of the script at its end, when functions use them. */
  private scriptEnd: FlowState | null = null;
  /** Some function asks for the list of its arguments. */
  private readonly usesArgumentList: boolean;
  /**
   * Source offsets of the enclosing function/method/closure/arrow bodies
   * (innermost last). `callStart` is the start of the call a closure is passed to.
   */
  private functionSpans: Array<{ start: number; end: number; callStart?: number }> = [];
  /** Closures passed to a call, with the start offset of that call. */
  private readonly closureCallStarts = new WeakMap<object, number>();
  /** Closures passed to array_map() and the like, with the values they are called with. */
  private readonly closureArguments = new WeakMap<object, Value[]>();
  /** Patterns that the calls after a route set for its parameters. */
  private readonly routeConstraints = new WeakMap<object, Array<[string, string]>>();

  /** Innermost statement being walked. */
  private statement: any = null;
  /** Greater than 0 while code is walked only for its effect on the variables. */
  private silent = 0;
  private readonly functions = new Map<string, any>();
  private readonly classes = new Map<string, any>();
  private readonly interfaces = new Map<string, any>();
  /** Constants of the file, of classes as `class::name`. */
  private readonly constants = new Map<string, any>();
  private readonly constantValues = new Map<any, Value>();
  private readonly classInfos = new WeakMap<object, ClassInfo>();
  private readers: ReadonlySet<string> | null = null;
  private moving: MovingCalls | null = null;
  private usedGlobals: readonly string[] | null = null;
  private hasAnswers: boolean | null = null;
  private magicCalls: boolean | null = null;
  /** Terms of `a && b` that say nothing about the variables any more: a later one has changed those. */
  private readonly outdated = new WeakSet<object>();
  private readonly repeatable = new Map<string, boolean>();
  private program: any = null;
  /** Number of the statement, round or call that is being carried out, and of all so far: a call in it that is evaluated again is the same one. */
  private step = 0;
  private steps = 0;
  private currentClass: ClassInfo | null = null;
  /** Same-file functions being evaluated, innermost last. */
  private activeCalls: any[] = [];
  /** The function whose body is being walked. */
  private current: { node: any; owner: ClassInfo | null } | null = null;
  /** What earlier calls of a function may have left in its static variables. */
  private readonly keptValues = new WeakMap<object, { values: Map<string, Value>; time: number }>();
  /** Goes up whenever something else is known of the properties of a class. */
  private propertyTime = 0;
  /** The calls of those functions; null for one that array_map() or the like makes. */
  private followed: any[] = [];
  /** Steps of the outermost call being evaluated, and of all of them. */
  private callSteps = 0;
  private documentSteps = 0;
  /** Greater than 0 while methods run only to learn about their class; nobody calls them that way. */
  private exploring = 0;
  /** Greater than 0 in the first of the two rounds of a loop. */
  private trials = 0;
  /** Loops around the code being walked, those around the calls that lead to it as well. */
  private loops = 0;
  /** Rounds that loops over lists of the code have together, when each round is walked on its own. */
  private namedRounds = 1;
  /** The rounds of loops are walked as often as when their findings are reported. */
  private isExact = false;
  /** The current element of a loop whose array is taken for one that the loop is done with. */
  private unread: OwnElement | null = null;
  /** `$a[$k]` by its text, see `elementNode()`. */
  private readonly elementNodes = new Map<string, any>();
  private readonly callCache = new WeakMap<object, CachedCall>();
  private readonly callsInside = new WeakMap<object, readonly any[]>();
  private readonly variantCalls = new WeakMap<object, Map<string, any>>();
  /** Members that the code of the file uses of its own classes. */
  private calledMembers: ReadonlySet<string> | null = null;
  /** Functions that change arguments. */
  private readonly changers: Changers;
  /** Properties that code writes to other objects than its own. */
  private writtenOutside: ReadonlySet<string> | null = null;
  /** Where the code first reads each superglobal. */
  private readonly superglobals = new Map<string, any>();
  /** AST nodes visited to learn about properties. */
  private propertySteps = 0;
  /** Arguments of the calls of private methods, by the call. */
  private readonly privateCalls = new WeakMap<object, Map<any, readonly Value[]>>();
  private readonly callSites = new WeakMap<object, CallSites>();
  /** Private methods of the class being walked, which come last: then the calls of them are known. */
  private deferred: any[] | null = null;
  private readonly hasClasses: boolean;
  private readonly usesGoto: boolean;
  private evaluations = 0;
  /** Those of the rounds for `afterWrites()`, which do not count for the others. */
  private writeEvaluations = 0;
  /** Last value of each composed expression, valid until the state changes. */
  private readonly valueCache = new WeakMap<object, { state: FlowState; time: number; value: Value }>();
  /** What parts of the current statement have given before a later part changed something, with the variables that this holds for. */
  private settled: Map<any, { value: Value; versions: ReadonlyMap<string, number> | null }> | null = null;
  /** Expressions that can change variables when they run. */
  private readonly changing = new WeakMap<object, boolean>();
  private methodNames: ReadonlySet<string> | null = null;
  private readonly keys = new WeakMap<object, string>();
  private readonly mentioned = new WeakMap<object, ReadonlySet<string>>();
  private readonly assignedPlaces = new WeakMap<object, readonly Place[]>();
  /** Values that stand for unchanged ones inside of a loop. */
  private readonly standIns = new WeakSet<Value>();
  /** What was counted for a variable (`$n = count($a);`), by the version it has since. */
  private readonly sizes = new Map<number, Size>();
  /** The text whose pieces a variable holds (`$ids = explode(',', $list);`), by the version it has since. */
  private readonly splits = new Map<number, { text: any; versions: ReadonlyMap<string, number> }>();
  /** Loops that are written in another way than they are walked, see `asPlainLoop()`. */
  private readonly plainLoops = new WeakMap<object, any>();
  /** The element of an array that a round is walked without, as `factKey()` gives it. */
  private absent: string | null = null;

  /** The file names a library whose escape() adds the quotes (true) or does not (false). */
  private readonly escapeAddsQuotes: boolean | null;
  /** The file changes properties: it matters which variables hold the same object. */
  private readonly changesObjects: boolean;

  constructor(private readonly source: string, private readonly hook: CallHook) {
    const isCodeIgniter = /\bdb_connect\s{0,20}\(|\bDatabase::connect\s{0,20}\(|\bCI_(?:Model|Controller)\b|\bCodeIgniter\\/;
    this.escapeAddsQuotes = /ezsql/i.test(source) ? false : isCodeIgniter.test(source) || null;
    this.changers = changersIn(source);
    this.changesObjects = propertyWrites(source, this.changers).size > 0;
    this.usesArgumentList = /\bfunc_get_args?\b/i.test(source);
    this.usesGoto = /\bgoto\s+\w/i.test(source);
    this.hasClasses = /\b(?:class|trait|enum)\b/i.test(source);
  }

  run(ast: any): void {
    this.program = ast;
    this.collectDeclarations(ast?.children);
    if (/\bglobal\s+\$|\$GLOBALS\b|\bdefine\s*\(|\$_(?:GET|POST|REQUEST|COOKIE)\s*(?:\[[^\]]{0,99}\]\s*)?=(?!=)|\w::\$\w+\s*=(?!=)/.test(this.source)) {
      // What functions find there that are not called in this file.
      const script = this.state.fork();
      this.silently(() => this.inState(script, () => this.walk(this.withoutDeclarations(ast))));
      this.scriptEnd = script;
    }
    this.walk(ast);
  }

  /** The code of the script that runs on its own. */
  private withoutDeclarations(node: any): any {
    if (!Array.isArray(node?.children)) {
      return node;
    }
    const children = node.children.filter((child: any) => !["function", "class", "trait", "enum"].includes(child?.kind));
    return { ...node, children: children.map((child: any) => this.withoutDeclarations(child)) };
  }

  /**
   * PHP source of the innermost enclosing function, method or closure, or the
   * whole file for top-level code. Rules use it to look for a transaction start
   * in the same function (SELECT ... FOR UPDATE).
   */
  get enclosingFunctionCode(): string {
    const span = this.functionSpans[this.functionSpans.length - 1];
    return span ? this.source.slice(span.start, span.end) : this.source;
  }

  /** PHP source of every enclosing function, innermost first; see SQLCall.enclosingFunctions. */
  get enclosingFunctions(): string[] {
    return this.functionSpans
      .map((span) => this.source.slice(span.callStart ?? span.start, span.end))
      .reverse();
  }

  /** Offset of the outermost enclosing function: the same for all code in it. */
  get outermostFunction(): number | undefined {
    return this.functionSpans[0]?.start;
  }

  /** First line of the innermost statement. */
  get statementLine(): number | undefined {
    return this.statement?.loc?.start?.line;
  }

  /** The code runs as part of a call from elsewhere in the file, with the arguments of that call. */
  get isInFollowedCall(): boolean {
    return this.activeCalls.length > 0;
  }

  /** The calls that lead to the code being walked, outermost first. */
  get followedCalls(): readonly any[] {
    return this.followed;
  }

  /** The call runs code of this file. */
  isFollowed(node: any): boolean {
    return node.kind === "new" ? this.constructorOf(node) !== null : this.variants(node).some((call) => this.resolveCall(call) !== null);
  }

  get inLoop(): boolean {
    return this.loopType !== null;
  }

  get loopType(): string | null {
    for (let i = this.jumps.length - 1; i >= 0; i--) {
      if (this.jumps[i].loop) {
        return this.jumps[i].loop;
      }
    }
    return null;
  }

  /** PHP source text of a node. */
  text(node: any): string {
    const start = node?.loc?.start?.offset;
    const end = node?.loc?.end?.offset;
    if (typeof start === "number" && typeof end === "number" && end >= start) {
      return this.source.slice(start, end);
    }
    return "";
  }

  // ---------------------------------------------------------------------
  // Declarations
  // ---------------------------------------------------------------------

  /** Functions and classes of the file, wherever they are used. */
  private collectDeclarations(nodes: any): void {
    for (const node of Array.isArray(nodes) ? nodes : []) {
      switch (node?.kind) {
        case "function":
          this.functions.set(String(node.name?.name ?? node.name).toLowerCase(), node);
          break;
        case "class":
        case "trait":
        case "enum": {
          const name = className(node);
          this.classes.set(name, node);
          for (const member of node.body ?? []) {
            this.collectConstants(member, name + "::");
          }
          break;
        }
        case "interface": {
          const name = className(node);
          this.interfaces.set(name, node);
          for (const member of node.body ?? []) {
            this.collectConstants(member, name + "::");
          }
          break;
        }
        case "constantstatement":
          this.collectConstants(node, "");
          break;
        case "namespace":
        case "block":
          this.collectDeclarations(node.children);
          break;
        case "if":
          this.collectDeclarations([node.body, node.alternate]);
          break;
        default:
          break;
      }
    }
  }

  private collectConstants(node: any, prefix: string): void {
    if (node?.kind === "enumcase") {
      this.constants.set(prefix + String(node.name?.name ?? node.name), node);
    }
    for (const constant of node?.kind === "constantstatement" || node?.kind === "classconstant" ? node.constants ?? [] : []) {
      this.constants.set(prefix + String(constant?.name?.name ?? constant?.name), constant?.value);
    }
  }

  private classInfo(node: any): ClassInfo {
    let info = this.classInfos.get(node);
    if (!info) {
      const methods = new Map<string, any>();
      for (const member of node.body ?? []) {
        if (member?.kind === "method" && member.body) {
          methods.set(String(member.name?.name ?? member.name).toLowerCase(), member);
        }
      }
      const self = { ...OBJECT, object: node };
      info = { node, name: className(node), methods, self, fresh: self, statics: new Map(), numeric: new Set() };
      this.classInfos.set(node, info);
      this.describeProperties(info);
    }
    return info;
  }

  /** A class with the traits and parents whose members it has, as far as they are in this file, in the order in which PHP looks for members. */
  private lineage(node: any): any[] {
    const found: any[] = [];
    this.findMember(node, (declared) => {
      found.push(declared);
      return null;
    });
    return found;
  }

  /** Values that properties have in every method: typed numbers, defaults that are never overwritten, and objects. */
  private describeProperties(info: ClassInfo): void {
    const lineage = this.lineage(info.node);
    const members = lineage.flatMap((node) => node.body ?? []);
    const methods = new Map<string, any>();
    for (const [name, method] of lineage.flatMap((node) => [...(node === info.node ? info : this.classInfo(node)).methods])) {
      methods.set(name, methods.get(name) ?? method);
    }
    const code = lineage.map((node) => this.text(node)).join("\n");
    const assigned = propertyWrites(code, this.changers);
    const isAnyAssigned = writesAnyProperty(code);
    const outside = new Set([...this.outsideWrites, ...this.heirsOf(info).flatMap((node) => [...propertyWrites(this.text(node), this.changers).keys()])]);
    const held = heldClasses(methods.values());
    const described = new Set<string>();
    const isComponent = this.isLivewire(info.node);
    const describe = (place: string, type: any, initial: any, isSent = false, isPrivate = false): void => {
      if (described.has(place)) {
        return;
      }
      described.add(place);
      let value: Value | null;
      if (isSent && isFromClient(type)) {
        value = this.sourceValue("REQUEST", initial, null, "$this" + place);
      } else if (isNumericType(type)) {
        value = NUMERIC;
        info.numeric.add(place);
      } else if (initial && !assigned.has(place.replace(/^\W+|^self::\$/, ""))) {
        const written = this.evaluate(initial);
        const isFixed = !isAnyAssigned && (isPrivate || !outside.has(place.replace(/^\W+|^self::\$/, "")));
        // The SQL text keeps showing the property, unless it holds the whole statement.
        value = isStatement(written) ? written : isFixed ? written.str ? flat(written) : written : null;
      } else {
        value = this.classOfType(type)?.self ?? this.heldObject(held.get(place), info);
      }
      if (value && place.startsWith("->")) {
        info.self = assignPath(info.self, [{ key: place }], value);
      } else if (value) {
        info.statics.set(place, value);
      }
    };
    for (const member of members) {
      if (member?.kind === "propertystatement") {
        for (const property of member.properties ?? []) {
          // The browser sends the public properties of a Livewire component, unless they are locked.
          const isSent = isComponent && !member.isStatic && isPublic(member) && !hasAttribute(property, "Locked");
          describe((member.isStatic ? "self::$" : "->") + String(property.name?.name ?? property.name), property.type, property.value, isSent, member.visibility === "private");
        }
      } else if (member?.kind === "method") {
        for (const param of member.arguments ?? []) {
          if (param?.flags > 0) {
            describe("->" + (parameterName(param)?.slice(1) ?? ""), param.type, null);
          }
        }
      }
    }
    [...held.keys()].forEach((place) => describe(place, null, null));
    info.fresh = info.self;
    if (info.node.kind === "class" && SQL_WORD_RE.test(code) && !isAnyAssigned && this.propertySteps <= MAX_PROPERTY_STEPS) {
      this.describeOwnProperties(info, lineage, methods, outside);
    }
    const writing = namesReaching([...methods].map(([name, node]) => [name, this.text(node)] as const), (text) => writesProperties(text, this.changers));
    const sources = [...methods].filter(([name]) => writing.has(name) && this.inputReaders.has(name)).map(([, node]) => node);
    if (sources.length > 0) {
      const { currentClass } = this;
      this.currentClass = info;
      this.exploring++;
      try {
        this.describeSharedInput(info, sources, [...methods.values()]);
      } finally {
        this.exploring--;
        this.currentClass = currentClass;
      }
    }
  }

  /**
   * Private and protected properties that only get harmless values, whatever the arguments of the methods are and in
   * whatever order they run: each method that writes one is followed, starting from all values found so far.
   */
  private describeOwnProperties(info: ClassInfo, lineage: readonly any[], methods: ReadonlyMap<string, any>, outside: ReadonlySet<string>): void {
    const initial = this.ownProperties(info, lineage, outside);
    const writesOf = (node: any): string[] => [...propertyWrites(this.text(node), this.changers).keys()];
    const writers = [...methods.values()].filter((node) => writesOf(node).some((name) => initial.has("->" + name) || initial.has("self::$" + name)));
    for (const name of closuresIn(writers.map(({ body }) => body)).flatMap(writesOf)) {
      initial.delete("->" + name);
      initial.delete("self::$" + name);
    }
    for (const [place, value] of initial) {
      if (place.startsWith("->")) {
        info.fresh = assignPath(info.fresh, [{ key: place }], value);
      }
    }
    this.explore(info, () => {
      let values: ReadonlyMap<string, Value> | null = new Map([...initial].map(([place, value]) => [place, summary(value)]));
      for (let round = 0; values && values.size > 0; round++) {
        const found: ReadonlyMap<string, Value> | null = round < MAX_PROPERTY_ROUNDS ? this.valuesAfter(info, writers, values) : null;
        this.propertyTime++;
        if (found?.size === values.size && [...found].every(([place, value]) => isSameSummary(value, values!.get(place)!))) {
          break;
        }
        values = found;
      }
      for (const [place, value] of values ?? []) {
        if (place.startsWith("->")) {
          info.self = assignPath(info.self, [{ key: place }], value);
        } else {
          info.statics.set(place, value);
        }
      }
    });
  }

  /** Classes of this file that extend a class. */
  private heirsOf(info: ClassInfo): any[] {
    return [...this.classes.values()].filter((node) => node !== info.node && node.extends && this.lineage(node).includes(info.node));
  }

  private get outsideWrites(): ReadonlySet<string> {
    this.writtenOutside ??= foreignWrites(this.source, this.changers);
    return this.writtenOutside;
  }

  /** The properties that no code outside of the class writes, with the values that a new object has. */
  private ownProperties(info: ClassInfo, lineage: readonly any[], outside: ReadonlySet<string>): Map<string, Value> {
    const isAlone = !info.node.isAbstract && lineage.every((node) => !node.extends || this.declaredClass(node.extends));
    const found = new Map<string, Value>();
    for (const member of lineage.flatMap((node) => node.body ?? [])) {
      if (member?.kind !== "propertystatement" || !(member.visibility === "private" || (member.visibility === "protected" && isAlone))) {
        continue;
      }
      for (const property of member.properties ?? []) {
        const name = String(property.name?.name ?? property.name);
        const place = (member.isStatic ? "self::$" : "->") + name;
        if (!info.numeric.has(place) && !outside.has(name) && !found.has(place) && !(info.self.fields?.has(place) || info.statics.has(place))) {
          found.set(place, property.value ? this.evaluate(property.value) : NULL);
        }
      }
    }
    return found;
  }

  /** What properties are after any of the methods has run, or null when one of them could not be followed; only harmless values. */
  private valuesAfter(info: ClassInfo, methods: readonly any[], before: ReadonlyMap<string, Value>): Map<string, Value> | null {
    const start = this.state.fork();
    const found = new Map(before);
    let self = info.self;
    for (const [place, value] of before) {
      if (place.startsWith("->")) {
        self = assignPath(self, [{ key: place }], value);
      } else {
        start.set(place, value);
      }
    }
    for (const node of methods) {
      const target = { node, scope: null, owner: info, receiver: valueNode(self) };
      const { scope, never, thrown } = this.inState(start.fork(), () => this.invoke(target, this.unknownArguments(node), self));
      if (!scope && !never) {
        return null;
      }
      for (const end of scope ? [scope, ...thrown] : thrown) {
        const object = end.get("$this");
        for (const [place, value] of found) {
          const now = place.startsWith("->") ? object && fieldOf(object, place) : end.get(place);
          if (now && now !== REMOVED) {
            found.set(place, summary(mergeValues(value, summary(now))!));
          }
        }
      }
    }
    return new Map([...found].filter(([, value]) => isSafeThroughout(value)));
  }

  /** The object, if any, that a property holds, going by what methods assign to it. */
  private heldObject(held: HeldClass | undefined, owner: ClassInfo): Value | null {
    const { kind, name } = held?.reference ?? {};
    const declared = typeof name === "string" ? this.classes.get(lastSegment(name).toLowerCase()) : null;
    const info = /^(?:self|static)reference$/.test(kind) || /^(?:self|static)$/i.test(name) ? owner : declared && this.classInfo(declared);
    const object = info ? mergeValues(NULL, info.self)! : null;
    return object && held!.isElement ? listOf(object) : object;
  }

  /**
   * The code gets the same value from an expression each time while its variables keep theirs, so that a check of it holds
   * for the next time: not so for `array_shift($a)`, `fgets($f)` or `$a[$i++]`.
   */
  private isRepeatable(node: any): boolean {
    const key = this.factKey(node);
    let known = this.repeatable.get(key);
    if (known === undefined) {
      this.moving ??= new MovingCalls([
        ...[...this.functions], ...[...this.classes.values()].flatMap((owner) => [...this.classInfo(owner).methods]),
        ...closuresIn(this.program).map((closure) => ["$", closure] as const),
      ].map(([name, { loc, body }]) => {
        const start = body?.loc?.start?.offset ?? loc?.end?.offset ?? 0;
        return { name, head: this.source.slice(loc?.start?.offset ?? start, start), body: this.text(body) };
      }));
      known = !this.moving.isIn(key);
      this.repeatable.set(key, known);
    }
    return known;
  }

  /** Carry out a statement, a round of a loop or a call. */
  private inNewStep<T>(action: () => T): T {
    const { step, settled } = this;
    Object.assign(this, { step: ++this.steps, settled: null });
    try {
      return action();
    } finally {
      Object.assign(this, { step, settled });
    }
  }

  /** Names of the functions and methods of the file that may bring in user input. */
  private get inputReaders(): ReadonlySet<string> {
    this.readers ??= namesReaching([
      ...[...this.functions].map(([name, node]) => [name, this.text(node)] as const),
      ...[...this.classes.values()].flatMap((node) => [...this.classInfo(node).methods].map(([name, method]) => [name, this.text(method)] as const)),
    ], mayReadInput);
    return this.readers;
  }

  /**
   * Properties that one method (`sources`) fills with user input for the others. The order in which methods
   * run is not known: when another one checks or converts such a property, the input is a lower risk.
   */
  private describeSharedInput(info: ClassInfo, sources: readonly any[], methods: readonly any[]): void {
    const run = (node: any, self: Value): FlowState | null =>
      this.invoke({ node, scope: null, owner: info, receiver: valueNode(self) }, this.unknownArguments(node), self).scope;
    const filled = new Map<string, Value>();
    const fill = (name: string, value: Value | null | undefined): void => {
      if (value && !info.numeric.has(name) && holdsInput(value)) {
        filled.set(name, mergeValues(filled.get(name), value)!);
      }
    };
    for (const node of sources) {
      const end = run(node, info.self);
      // Another object of the class can be made there: `$order = new self(); $order->id = $id; return $order;`
      for (const object of end?.objectsOf(info.node) ?? []) {
        object.fields?.forEach((value, key) => key.startsWith("->") && fill(key, value));
        fill("->", object.rest);
      }
      end?.sharedNames.forEach((name) => name.startsWith("self::") && fill(name, end.get(name)));
    }
    if (filled.size === 0) {
      return;
    }
    const withInput = (): Value => {
      const any = filled.get("->");
      const fields = new Map(info.self.fields);
      for (const [key, value] of any ? fields : []) {
        if (!value.object && !info.numeric.has(key)) {
          fields.set(key, mergeValues(value, any)!);
        }
      }
      filled.forEach((value, name) => name.length > 2 && name.startsWith("->") && fields.set(name, value));
      return { ...info.self, fields, rest: any ? mergeValues(info.self.rest ?? undefined, any)! : info.self.rest };
    };
    const everything = withInput();
    for (const node of methods) {
      const code = this.text(node);
      const writes = propertyWrites(code, this.changers);
      const written = [...filled.keys()].filter((key) => writes.has(key.slice(2)));
      const after = written.length > 0 ? run(node, everything)?.get("$this") : undefined;
      for (const key of after ? written : []) {
        const [name, before, left] = [key.slice(2), filled.get(key)!, fieldOf(after!, key)];
        if (holdsInput(left) || !left) {
          filled.set(key, mergeValues(before, left)!);
        } else if (code.split(new RegExp(`\\$this->${name}\\b`)).length - 1 > writes.get(name)!) {
          filled.set(key, mergeValues(doubted(before), left)!);
        } else if (before.fields || left.fields) {
          filled.set(key, mergeValues(before, left)!);
        }
      }
    }
    info.self = withInput();
    filled.forEach((value, name) => name.startsWith("self::") && info.statics.set(name, mergeValues(info.statics.get(name), value)!));
  }

  // ---------------------------------------------------------------------
  // Statement walking
  // ---------------------------------------------------------------------

  private walk(node: any): void {
    if (!node || typeof node !== "object") {
      return;
    }
    if (Array.isArray(node)) {
      const labels = this.usesGoto ? node.filter((child) => child?.kind === "label").map(labelName) : [];
      if (labels.length > 0 && this.labelled.length < MAX_LABELLED && this.labelled[this.labelled.length - 1]?.code !== node) {
        this.walkLabelled(node, labels);
        return;
      }
      for (const child of node) {
        if (isLeaf(child)) {
          continue;
        }
        // Isolate statements: an unexpected AST shape must not stop the walk.
        try {
          this.walk(child);
        } catch {
          continue;
        }
      }
      return;
    }
    if (STATEMENT_KINDS.has(node.kind) && this.statement !== node) {
      const outer = this.statement;
      this.statement = node;
      try {
        this.inNewStep(() => this.walk(node));
      } finally {
        this.statement = outer;
      }
      return;
    }
    if (BLOCK_KINDS.has(node.kind)) {
      this.walkBlock(node);
      return;
    }
    if (this.activeCalls.length > 0) {
      this.callSteps++;
      this.documentSteps++;
    }

    switch (node.kind) {
      case "class":
      case "trait":
      case "enum":
        this.walkClass(node);
        return;
      case "function":
      case "method":
        this.walkFunction(node);
        return;
      case "retif": {
        this.walk(node.test);
        if (!this.isChanging(node.trueExpr) && !this.isChanging(node.falseExpr)) {
          this.branch(node.test, () => this.walk(node.trueExpr), () => this.walk(node.falseExpr));
          return;
        }
        const choices: Array<{ value: Value; path: FlowState }> = [];
        this.branch(
          node.test, () => this.walkChoice(node.trueExpr, node.trueExpr ?? node.test, choices), () => this.walkChoice(node.falseExpr, node.falseExpr, choices)
        );
        this.settleChoice(node, choices);
        return;
      }
      case "bin":
        this.walkBin(node);
        return;
      case "match":
        this.walkMatch(node);
        return;
      case "break":
      case "continue":
        this.walkJump(node);
        return;
      case "goto":
        this.walkGoto(node);
        return;
      case "label":
        this.arriveAt(node);
        return;
      case "return":
        this.walkChildren(node);
        if (this.frame) {
          this.leave(this.frame.base, this.frame.exits, RETURNED, node.expr ? this.evaluate(node.expr) : NULL);
        }
        this.state.dead = true;
        return;
      case "yield":
        this.walkChildren(node);
        this.frame?.yields.push(listOf(this.evaluate(node.value), node.key ? this.evaluate(node.key) : undefined));
        return;
      case "yieldfrom":
        this.walkChildren(node);
        this.frame?.yields.push(this.iterated(node.value));
        return;
      case "throw":
        this.walkChildren(node);
        this.raise(this.evaluate(node.what));
        return;
      case "exit":
        this.walkChildren(node);
        this.state.dead = true;
        return;
      case "assign":
        if (node.operator === "??=" && this.isChanging(node.right)) {
          // What is on the right runs only when there is no value yet.
          this.walkTargetChildren(node.left);
          this.branch(null, () => this.applyTest(node.left, isSet, true), () => {
            this.applyTest(node.left, isSet, false);
            this.walk(node.right);
            this.assignTo(node.left, this.evaluate(node.right));
          });
          return;
        }
        this.walk(node.right);
        this.walkTargetChildren(node.left);
        this.assignTo(node.left, this.assignedObject(node));
        this.rememberSource(node);
        if (node.right?.kind === "array") {
          this.shareElements(node.left, node.right);
        }
        return;
      case "assignref":
        this.walk(node.right);
        this.assignReference(node.left, node.right);
        return;
      case "new": {
        this.visit(node);
        this.walkOperands(node);
        const target = this.constructorOf(node);
        if (target) {
          this.applyCallEffects(node, target);
        }
        return;
      }
      case "call":
        if (isCallableSyntax(node)) {
          this.walkChildren(node);
          return;
        }
        this.noteClosureArguments(node);
        if (this.isChanging(node.arguments)) {
          // `query("..." . ($id = $_GET['id']))`: the call gets what its arguments have become.
          const before = this.state.fork();
          this.walkOperands(node);
          this.inState(this.state.dead ? before : this.state, () => this.visit(node));
        } else {
          this.visit(node);
          this.walkChildren(node);
        }
        this.afterCall(node);
        return;
      case "expressionstatement":
        this.walkChildren(node);
        if (node.expression?.kind === "call" && node.expression.arguments?.length > 0) {
          const { kind, lower } = describeCallee(node.expression);
          if (kind === "function" && EXIT_STATEMENTS.has(lower) && !this.functions.has(lower)) {
            this.state.dead = true;
          }
        }
        return;
      case "global":
        for (const item of node.items ?? []) {
          if (item?.kind === "variable" && typeof item.name === "string" && !this.state.isGlobal) {
            this.state.refer("$" + item.name, { name: this.globalName(item.name), keys: [] });
          }
        }
        return;
      case "static":
        for (const sv of node.variables ?? []) {
          const variable = sv?.variable ?? sv; // `static $x;` without a value is just a variable
          if (variable?.kind === "variable" && typeof variable.name === "string") {
            this.walk(sv.defaultValue);
            const name = "$" + variable.name;
            const kept = this.state.isGlobal ? name : `static ${node.loc?.start?.offset}::${name}`;
            if (kept === name || this.state.version(kept) === 0) {
              const initial = sv.defaultValue && this.evaluate(sv.defaultValue);
              const object = !initial || initial.constant === "null" ? this.keptObject(node, variable.name) : null;
              const earlier = kept === name ? undefined : this.keptValue(kept);
              const first = object ?? (initial ? loosened(initial) : NULL);
              this.state.set(kept, earlier ? mergeValues(first, earlier) : first);
            }
            this.state.refer(name, { name: kept, keys: [] });
          }
        }
        return;
      case "unset":
        for (const target of node.variables ?? []) {
          this.assignTo(target, undefined);
          if (this.state.get(KEPT + this.factKey(target))) {
            this.state.set(KEPT + this.factKey(target), FALSE);
          }
        }
        return;
      case "pre":
      case "post":
        this.assignTo(node.what, this.countedValue(node));
        return;
      case "array":
      case "encapsed":
        this.walkOperands(node);
        return;
      default:
        this.walkChildren(node);
    }
  }

  /** An expression can change variables: it assigns, counts, or calls something that may do so. */
  private isChanging(node: any): boolean {
    if (!node || typeof node !== "object") {
      return false;
    }
    if (Array.isArray(node)) {
      return node.some((part) => this.isChanging(part));
    }
    if (isLeaf(node) || node.kind === "closure" || node.kind === "arrowfunc") {
      return false;
    }
    let known = this.changing.get(node);
    if (known === undefined) {
      known = CHANGING_KINDS.has(node.kind) || (node.kind === "call" && this.isChangingCall(describeCallee(node)))
        || Object.keys(node).some((key) => !SKIP_KEYS.has(key) && this.isChanging(node[key]));
      this.changing.set(node, known);
    }
    return known;
  }

  private isChangingCall({ kind, lower }: CalleeInfo): boolean {
    this.methodNames ??= new Set([...this.classes.values()].flatMap((owner) => [...this.classInfo(owner).methods.keys()]));
    return kind === "dynamic" || this.changers.positions.has(lower)
      || (kind === "function" ? this.functions.has(lower) || MOVING_FUNCTIONS.has(lower) || lower === "strtok" || lower === "extract"
        : this.methodNames.has(lower) || MOVING_METHODS.has(lower));
  }

  /** Remember what an expression has given, for when a later part of the statement changes its variables. */
  private settle(node: any): void {
    if (!node || (isLeaf(node) && node.kind !== "variable")) {
      return;
    }
    const value = this.evaluate(node);
    if (value.handle || holdsObjects(value)) {
      return; // the object itself changes
    }
    const versions = this.isChanging(node) ? null : new Map([...this.variablesIn(node)].map((name) => [name, this.state.version(name)]));
    (this.settled ??= new Map()).set(node, { value, versions });
  }

  /** The value that `settle()` has kept, when the expression would give another one now. */
  private settledValue(node: any): Value | undefined {
    const known = this.settled?.get(node);
    const isOver = known && (!known.versions || [...known.versions].some(([name, version]) => this.state.version(name) !== version));
    return isOver ? known.value : undefined;
  }

  /** Walk the parts of an expression one after the other: what the first ones have given is not changed by the later ones. */
  private walkOperands(node: any): void {
    const operands = this.isChanging(node) ? operandsOf(node) : [];
    let last = operands.length - 1;
    while (last > 0 && !this.isChanging(operands[last])) {
      last--;
    }
    if (last <= 0) {
      this.walkChildren(node);
      return;
    }
    const isCall = node.kind === "call" || node.kind === "new";
    const [from, to] = (isCall && this.changers.positions.get(describeCallee(node).lower)) || [Infinity, 0];
    // PHP reads the variable in `$a . f()` after the call, like the one in `$a + f()`.
    const isLate = node.kind === "bin" && operands[0]?.kind === "variable";
    operands.forEach((operand, i) => {
      this.walk(operand);
      const isPlace = isCall && (i === 0 || (i > from && i <= to)); // what is called, and arguments by reference
      if (isLate && i === 1 && last > 1) {
        this.settle(operands[0]);
      }
      if (i < last && !isPlace && !(isLate && i === 0)) {
        this.settle(operand);
      }
    });
  }

  /** Walk one of the ways an expression can go, and add what it gives then to `choices`. */
  private walkChoice(node: any, result: any, choices: Array<{ value: Value; path: FlowState }>): void {
    const isOpen = !this.state.dead;
    this.walk(node);
    if (isOpen && !this.state.dead) {
      choices.push({ value: this.evaluate(result), path: this.state });
    }
  }

  /** The value of an expression that has gone one of several ways, of which some have changed variables. */
  private settleChoice(node: any, choices: ReadonlyArray<{ value: Value; path: FlowState }>): void {
    if (choices.length > 0 && !choices.some(({ value }) => value.handle || holdsObjects(value))) {
      (this.settled ??= new Map()).set(node, { value: joinChoices(choices), versions: null });
    }
  }

  private walkChildren(node: any): void {
    for (const key in node) {
      if (SKIP_KEYS.has(key)) {
        continue;
      }
      const value = node[key];
      if (value && typeof value === "object" && !isLeaf(value)) {
        this.walk(value);
      }
    }
  }

  /** Run `work` to learn what code of a class does, whatever calls have led here and however much time they took. */
  private explore<T>(owner: ClassInfo | null, work: () => T): T {
    const { currentClass, activeCalls, followed, documentSteps, callSteps } = this;
    Object.assign(this, { currentClass: owner, activeCalls: [], followed: [] });
    this.exploring++;
    try {
      return work();
    } finally {
      this.exploring--;
      this.propertySteps += this.documentSteps - documentSteps;
      Object.assign(this, { currentClass, activeCalls, followed, documentSteps, callSteps });
    }
  }

  /** What a function can get as arguments when nothing is known about its calls. */
  private unknownArguments(node: any): Value[] {
    return (node.arguments ?? []).map((param: any) => this.parameterValue(param, parameterName(param) ?? ""));
  }

  /** What earlier calls of the function being walked may have left in one of its static variables. */
  private keptValue(name: string): Value | undefined {
    if (!this.current) {
      return undefined;
    }
    const { node, owner } = this.current;
    const known = this.keptValues.get(node);
    if (known && known.time >= this.propertyTime) {
      return known.values.get(name);
    }
    if (node.kind === "closure" || this.exploring > MAX_EXPLORING || this.propertySteps > MAX_PROPERTY_STEPS) {
      return UNKNOWN;
    }
    const values = new Map<string, Value>();
    const { propertyTime } = this;
    this.keptValues.set(node, { values, time: Infinity });
    const isOwn = (kept: string): boolean => {
      const start = Number(/^static (\d+)::/.exec(kept)?.[1] ?? -1);
      return start >= node.loc?.start?.offset && start < node.loc?.end?.offset;
    };
    this.explore(owner, () => {
      for (let round = 0, isStable = false; !isStable; round++) {
        const start = this.state.fork();
        values.forEach((value, kept) => start.set(kept, value));
        const target = { node, scope: null, owner, ...(owner && { receiver: valueNode(owner.self) }) };
        const { scope, never, thrown } = this.inState(start, () => this.invoke(target, this.unknownArguments(node), owner?.self));
        isStable = true;
        for (const end of scope ? [scope, ...thrown] : thrown) {
          for (const kept of end.sharedNames.filter(isOwn)) {
            const before = values.get(kept);
            const after = mergeValues(before, lasting(end.get(kept) ?? NULL))!;
            isStable = isStable && before !== undefined && isSameSummary(before, after);
            values.set(kept, round < MAX_PROPERTY_ROUNDS ? after : mergeValues(after, UNKNOWN)!);
          }
        }
        if ((!scope && !never) || round >= MAX_PROPERTY_ROUNDS) {
          values.set(name, mergeValues(values.get(name), UNKNOWN)!);
          isStable = true;
        }
      }
    });
    this.keptValues.set(node, { values, time: propertyTime });
    return values.get(name);
  }

  /** Run `work` with another state current. */
  private inState<T>(state: FlowState, work: () => T): T {
    const saved = this.state;
    this.state = state;
    try {
      return work();
    } finally {
      this.state = saved;
    }
  }

  private silently<T>(work: () => T): T {
    this.silent++;
    try {
      return work();
    } finally {
      this.silent--;
    }
  }

  /** Continue after alternative paths: only those that reach this point count. */
  private joinPaths(paths: readonly FlowState[]): void {
    const live = paths.filter((p) => !p.dead);
    if (live.length === 1) {
      this.state.absorb(live[0]);
    } else {
      this.state.mergeFrom(live.length > 0 ? live : paths, false);
      this.state.dead = this.state.dead || live.length === 0;
    }
  }

  /** Walk both outcomes of a condition, each with what the condition says about the variables. */
  private branch(test: any, whenTrue: () => void, whenFalse: () => void): void {
    const pre = this.state;
    const paths = [true, false].map((outcome) => {
      const path = pre.fork();
      this.inState(path, () => {
        this.applyGuards(test, outcome);
        // Code that is not reached with the arguments of a call says nothing about this call.
        if (!path.dead || !this.isInFollowedCall) {
          (outcome ? whenTrue : whenFalse)();
        }
      });
      return path;
    });
    this.joinPaths(paths);
  }

  /** The path ends here; other code goes on with its state, and with `value` under `name`. */
  private leave(base: FlowState, paths: FlowState[], name: string, value: Value): void {
    if (!this.state.dead) {
      const path = this.state.relativeTo(base);
      path.set(name, value);
      paths.push(path);
    }
    this.state.dead = true;
  }

  /** An exception is thrown. */
  private raise(exception: Value): void {
    const handler = this.handlers[this.handlers.length - 1] ?? this.frame;
    if (handler) {
      this.leave(handler.base, handler.thrown, THROWN, exception);
    }
    this.state.dead = true;
  }

  private walkBin(node: any): void {
    const isAnd = chainKind(node);
    if (isAnd !== null) {
      this.walkChain(chainTerms(node, isAnd), isAnd);
      return;
    }
    if (node.type !== "??") {
      this.walkOperands(node);
      return;
    }
    this.walk(node.left);
    const choices: Array<{ value: Value; path: FlowState }> = [];
    const isChanging = this.isChanging(node.right);
    this.branch(null, () => {
      if (isChanging) {
        this.applyTest(node.left, isSet, true);
        this.walkChoice(null, node.left, choices);
      }
    }, () => {
      if (isChanging) {
        this.applyTest(node.left, isSet, false);
        this.walkChoice(node.right, node.right, choices);
      } else {
        this.walk(node.right);
      }
    });
    this.settleChoice(node, choices);
  }

  /** `a && b && c`: each term runs only when all before it were true (`||`: false). */
  private walkChain(terms: readonly any[], isAnd: boolean): void {
    this.walk(terms[0]);
    const pre = this.state;
    const going = pre.fork();
    const stopped: FlowState[] = [];
    // `$ok || exit;`: only then it matters what is known where the chain stopped.
    const canEnd = terms.some((term) => this.canEndRequest(term));
    let hasChanged = false;
    // The state before the first of the terms since the last one that changed something.
    let start: FlowState | null = null;
    const checked: Array<{ term: any; versions: ReadonlyMap<string, number> }> = [];
    terms.slice(0, -1).forEach((term, i) => {
      if (going.dead) {
        return;
      }
      if (start && !canEnd) {
        // Stopping at one or another of these terms makes no difference for the values.
        stopped[stopped.length - 1] = start;
      } else {
        start = going.relativeTo(pre);
        const stop = start.relativeTo(pre);
        this.inState(stop, () => this.applyGuards(term, !isAnd));
        stopped.push(stop);
      }
      this.inState(going, () => this.applyGuards(term, isAnd));
      checked.push({ term, versions: new Map([...this.variablesIn(term)].map((name) => [name, going.version(name)])) });
      const { time } = this.clock;
      this.inState(going, () => this.walk(terms[i + 1]));
      if (this.clock.time !== time) {
        hasChanged = true;
        start = null;
      }
    });
    for (const { term, versions } of checked) {
      const isOver = hasChanged && [...versions].some(([name, version]) => going.version(name) !== version && going.hasChanged(name, version, this.factKey(term)));
      this.outdated[isOver ? "add" : "delete"](term);
    }
    if (canEnd || hasChanged) {
      this.joinPaths([...stopped, going]);
    }
  }

  private canEndRequest(node: any): boolean {
    if (node?.kind !== "call") {
      return node?.kind === "exit" || node?.kind === "throw";
    }
    const { lower } = describeCallee(node);
    return EXIT_FUNCTIONS.has(lower) || CONDITIONAL_EXITS[lower] !== undefined || this.resolveCall(node) !== null;
  }

  private walkMatch(node: any): void {
    this.walk(node.cond);
    const paths: FlowState[] = [];
    const choices: Array<{ value: Value; path: FlowState }> = [];
    const isChanging = this.isChanging(node.arms);
    const pre = this.state;
    this.forEachMatchArm(node, (arm, path) => {
      if (isChanging) {
        this.walkChoice(arm.body, arm.body, choices);
      } else {
        this.walk(arm.body);
      }
      paths.push(path.dead ? path : path.relativeTo(pre));
    }, true);
    if (paths.length > 0) {
      this.joinPaths(paths);
    }
    this.settleChoice(node, choices);
  }

  /** Visit the arms of a match, each in a state that knows what selecting it means. */
  private forEachMatchArm(node: any, visit: (arm: any, path: FlowState) => void, isWalk = false): void {
    // What holds when none of the arms so far is chosen; `default` comes last, wherever it stands.
    const others = this.state.fork();
    const arms: any[] = node.arms ?? [];
    for (const arm of [...arms.filter(({ conds }) => conds), ...arms.filter(({ conds }) => !conds)]) {
      const conds: any[] | null = arm.conds ?? null;
      if (isWalk) {
        this.inState(others, () => this.walk(conds));
      }
      const path = others.fork();
      path.dead = others.dead;
      this.inState(path, () => {
        this.applyAny((conds ?? []).map((cond) => () => this.applyEquality(node.cond, cond, true, true)));
        if (path.dead && this.isInFollowedCall) {
          return;
        }
        visit(arm, path);
      });
      this.inState(others, () => (conds ?? []).forEach((cond) => this.applyEquality(node.cond, cond, true, false)));
    }
  }

  // ---------------------------------------------------------------------
  // Functions
  // ---------------------------------------------------------------------

  private visit(node: any): void {
    if (this.isReported) {
      this.hook(node, this);
    }
  }

  /** The code runs like this in the program, as far as that is known: it is not walked only to learn something. */
  private get isReported(): boolean {
    return this.silent === 0 || (this.isInFollowedCall && this.exploring === 0);
  }

  private notePrivateCall(method: any, call: any, args: readonly Value[]): void {
    const calls = this.privateCalls.get(method) ?? new Map<any, readonly Value[]>();
    const known = calls.get(call);
    calls.set(call, known ? Array.from({ length: Math.max(known.length, args.length) }, (_, i) => mergeValues(known[i], args[i])!) : args);
    this.privateCalls.set(method, calls);
  }

  /**
   * Methods from traits and parents that use what this class has of its own (`$this->where()`, a property it fills)
   * run once more as methods of this class.
   */
  private walkInherited(info: ClassInfo): void {
    const [own, ...others] = this.lineage(info.node);
    const written = propertyWrites(this.text(own), this.changers);
    const seen = new Set(info.methods.keys());
    for (const [name, method] of others.flatMap((node) => [...this.classInfo(node).methods])) {
      const isUsing = !seen.has(name) && [...usedMembers(this.text(method))]
        .some((member) => (member.endsWith("()") ? info.methods.has(member.slice(0, -2)) : written.has(member)));
      seen.add(name);
      if (isUsing) {
        this.invoke({ node: method, scope: null, owner: info, receiver: valueNode(info.self) }, [], info.self);
      }
    }
  }

  private walkClass(node: any): void {
    const { currentClass, deferred } = this;
    const info = this.classInfo(node);
    const waiting: any[] = [];
    this.currentClass = info;
    this.deferred = node.kind === "class" ? waiting : null;
    try {
      this.walkChildren(node);
      this.deferred = null;
      while (waiting.length > 0) {
        const next = waiting.findIndex((method) => this.passedArguments(method, info) !== null);
        this.walk(waiting.splice(Math.max(0, next), 1)[0]);
      }
      this.walkInherited(info);
    } finally {
      Object.assign(this, { currentClass, deferred });
    }
  }

  /** What the calls of a private method pass to it, or null when it can be called in ways that are not known. */
  private passedArguments(method: any, owner: ClassInfo): Value[] | null {
    const calls = this.privateCalls.get(method);
    const parameters: any[] = method.arguments ?? [];
    if (!calls || calls.size > MAX_PRIVATE_CALLS || parameters.some((param) => param?.variadic)) {
      return null;
    }
    let sites = this.callSites.get(owner.node);
    if (!sites) {
      sites = callSites(this.text(owner.node));
      this.callSites.set(owner.node, sites);
    }
    const name = className(method);
    if (sites.isDynamic || sites.quoted.has(name) || sites.counts.get(name) !== calls.size) {
      return null;
    }
    return parameters.map((param, i) => [...calls.values()]
      .map((args) => args[i] ?? (param.value ? this.evaluate(param.value) : UNKNOWN))
      .map(loosened).reduce((a, b) => mergeValues(a, b)!));
  }

  private parameterValue(param: any, name: string): Value {
    const names = typeNames(param?.type);
    if (names.length > 0) {
      if (isNumericType(param.type)) {
        return NUMERIC;
      }
      const query = queryAttribute(param);
      if (query && names.every((type) => ["string", "array", "mixed", "null"].includes(type))) {
        const source = this.sourceValue("REQUEST", { kind: "variable", name: name.slice(1), loc: { start: param.loc?.start } }, null);
        return this.filterResult([null, query.filter, query.options], source);
      }
      if (names.some((t) => t.endsWith("request") || t === "serverrequestinterface")) {
        return REQUEST_OBJECT;
      }
      return this.classOfType(param.type)?.self ?? (names.every((t) => t === "array" || t === "null") ? manyOf(UNKNOWN) : UNKNOWN);
    }
    return REQUEST_NAME_RE.test(name.slice(1)) ? REQUEST_OBJECT : UNKNOWN;
  }

  /** The class of this file that a type names. */
  private classOfType(type: any): ClassInfo | null {
    const names = typeNames(type).filter((name) => name !== "null");
    const declared = names.length === 1 ? names[0] === "self" ? this.currentClass?.node : this.classes.get(names[0]) : null;
    return declared ? this.classInfo(declared) : null;
  }

  /** Set the parameters of a function: `args` where known, otherwise what the types say. */
  private bindParameters(node: any, scope: FlowState, args: readonly Value[], isCall: boolean, isDeciding = isCall): Map<string, Parameter> {
    const parameters = new Map<string, Parameter>();
    if (isCall && this.usesArgumentList) {
      scope.set(ARGUMENTS, arrayOf(Array.from(args, (value) => ({ key: null, value: value ?? UNKNOWN }))));
    }
    (node.arguments ?? []).forEach((param: any, i: number) => {
      const name = parameterName(param);
      if (!name) {
        return;
      }
      const declared = this.parameterValue(param, name);
      const given = args[i] ?? (isCall && param.value ? this.evaluate(param.value) : null);
      let value = declared;
      if (param.variadic) {
        const rest = args.slice(i);
        value = isCall || rest.length > 0
          ? rest.reduce((list, arg) => assignPath(list, [{ key: null }], arg), EMPTY_ARRAY)
          : listOf(declared);
      } else if (given) {
        value = declared === NUMERIC ? asNumber(given) : given;
        if (this.changesObjects && !value.handle && mayBeObject(value)) {
          value = { ...value, handle: this.newHandle(false) };
        }
      }
      if (isDeciding) {
        scope.bind(name, value);
      } else {
        scope.set(name, value);
      }
      if (param.flags > 0) {
        // A promoted parameter of a constructor.
        scope.set("$this", assignPath(scope.get("$this"), [{ key: "->" + name.slice(1) }], value));
      }
      parameters.set(name, { version: scope.version(name), handle: value.handle });
    });
    return parameters;
  }

  /** Identity for an object that is made, or first seen, at this point. */
  private newHandle(isUnique = this.loops === 0 && this.activeCalls.length === 0): Handle {
    return { isUnique };
  }

  /** Scope of a method or function: only `$this` and what is known everywhere exists there. */
  private functionScope(owner: ClassInfo | null): FlowState {
    const scope = new FlowState(null, this.clock);
    if (owner) {
      scope.set("$this", owner.self);
      for (const [name, value] of owner.statics) {
        scope.set(name, value);
      }
    }
    return scope;
  }

  /** Name under which functions store a variable of the script. */
  private globalName(name: string): string {
    if (SUPERGLOBALS[name] || this.state.isGlobal) {
      return "$" + name;
    }
    const shared = "global::$" + name;
    if (this.globals && this.state.version(shared) === 0) {
      this.state.adopt(shared, this.globals, "$" + name);
    }
    return shared;
  }

  /** The scope of the script, as functions called from here find it. */
  private get globals(): FlowState | null {
    if (this.state.isGlobal) {
      return this.state;
    }
    return this.frame ? this.frame.globals : this.scriptEnd;
  }

  /** Scope of a closure, with the variables it captures now. */
  private closureScope(node: any): FlowState {
    if (node.kind === "arrowfunc") {
      return this.state.fork();
    }
    const scope = new FlowState(null, this.clock);
    for (const name of ["$this", ...this.state.sharedNames]) {
      scope.adopt(name, this.state);
    }
    for (const use of node.uses ?? []) {
      if (use?.kind === "variable" && typeof use.name === "string") {
        scope.adopt("$" + use.name, this.state);
      }
    }
    return scope;
  }

  /** Run `work` as code of another function: loops, try blocks and the class around are not its own. */
  private inFunction<T>(node: any, frame: Frame | null, owner: ClassInfo | null, jumps: JumpTarget[], work: () => T): T {
    const { jumps: outerJumps, labelled, handlers, frame: outerFrame, currentClass, current } = this;
    Object.assign(this, { jumps, labelled: [], handlers: [], frame, currentClass: owner, current: node && { node, owner } });
    try {
      return work();
    } finally {
      Object.assign(this, { jumps: outerJumps, labelled, handlers, frame: outerFrame, currentClass, current });
    }
  }

  /** Walk a function body in its own scope, outside of any evaluated call. */
  private walkBody(node: any, scope: FlowState, args: readonly Value[], jumps: JumpTarget[]): void {
    this.bindParameters(node, scope, args, false);
    const start = node.loc?.start?.offset;
    const end = node.loc?.end?.offset;
    const tracked = typeof start === "number" && typeof end === "number" && end > start;
    if (tracked) {
      this.functionSpans.push({ start, end, callStart: this.closureCallStarts.get(node) });
    }
    try {
      this.inFunction(node, null, this.currentClass, jumps, () => this.inState(scope, () => this.walk(node.body)));
    } finally {
      if (tracked) {
        this.functionSpans.pop();
      }
    }
  }

  private walkFunction(node: any): void {
    const owner = node.kind === "method" ? this.currentClass : null;
    if (owner && this.deferred && node.visibility === "private") {
      this.deferred.push(node);
      return;
    }
    const args = owner && node.visibility === "private" ? this.passedArguments(node, owner) ?? [] : this.isLivewireAction(node, owner) ? this.actionArguments(node)
      : hasAttribute(node, "Route") ? this.routeArguments(node, routeOfAttributes(owner?.node, node))
        : owner && isController(owner.node) ? this.controllerArguments(node, owner.node) : [];
    const scope = this.functionScope(owner);
    if (this.scriptEnd) {
      this.share(this.scriptEnd, null, scope, owner);
    }
    this.walkBody(node, scope, args, []);
  }

  /** The file has a function with this name (in lower case). */
  declares(name: string): boolean {
    return this.functions.has(name);
  }

  /**
   * The call with the name and the arguments it has at run time, for
   * `$db->$method(...)` and `call_user_func([$db, 'query'], ...)`.
   */
  plainCall(node: any): any {
    const { kind, lower } = describeCallee(node);
    if (kind === "function" && (lower === "call_user_func" || lower === "call_user_func_array")) {
      const args = callArguments(node);
      const call = this.callOfCallable(args[0], []) ?? (args[0] && { kind: "call", what: args[0] });
      return call ? this.variant(node, "", () => ({ ...call, arguments: lower === "call_user_func" ? args.slice(1) : listedArguments(args[1]) })) : node;
    }
    if (isDispatch(node)) {
      const name = this.literalText(methodExpression(node));
      return name ? this.calledBy(node, name) : node;
    }
    return node;
  }

  /** The arguments of a call. Those in a list (`...$args`) take their places as far as it is known what they are. */
  argumentsIn(call: any): any[] {
    const given: any[] = call.arguments ?? [];
    const lists = given.filter((arg) => arg?.kind === "variadic").map(({ what }) => ({ ...spread(this.evaluate(what)), loc: what.loc }));
    if (lists.length === 0) {
      return callArguments(call);
    }
    const passed = (value: Value, loc: any): any => ({ ...valueNode(value), loc });
    const open = lists.findIndex(({ others }) => others);
    const args = (open < 0 ? lists : lists.slice(0, open + 1)).flatMap(({ known, loc }) => known.map((value) => passed(value, loc)));
    if (open >= 0) {
      const { others, loc } = lists[open];
      const any = lists.slice(open + 1).flatMap((list) => [...list.known, ...(list.others ? [list.others] : [])]).reduce(mergeAlternatives, others!);
      // Any number of arguments can come from a list that is not known, also none.
      args.push(...Array(MAX_SPREAD).fill(passed(thinned(any, () => false), loc)));
    }
    const isNamed = (arg: any): boolean => arg?.kind === "namedargument";
    return callArguments({
      ...call, arguments: [...given.filter((arg) => !isNamed(arg) && arg?.kind !== "variadic"), ...args, ...given.filter(isNamed)],
    });
  }

  /** `$object->$method(...)` with the name the method has. */
  private calledBy(node: any, name: string): any {
    const { what } = node;
    return this.variant(node, name, () => ({ ...node, what: { ...what, offset: { kind: "identifier", name, loc: what.offset.loc } } }));
  }

  /** Another form of a call, the same object each time. */
  private variant(node: any, name: string, make: () => any): any {
    const known = this.variantCalls.get(node) ?? new Map<string, any>();
    this.variantCalls.set(node, known);
    const call = known.get(name) ?? { ...make(), loc: node.loc, origin: node };
    known.set(name, call);
    return call;
  }

  /**
   * The calls that one stands for: itself, the one `call_user_func()` makes, or, when the name of a method is not
   * known (`$this->$action()`, `$this->{'set' . $name}($value)`), one for each method of the class that can have it,
   * and one for each function that a variable or an element can hold (`$handlers[$type]($value)`).
   */
  private variants(node: any): any[] {
    const { what } = node;
    if (node.kind === "call" && (what?.kind === "variable" || (isLookup(what) && !isDispatch(node) && what.kind !== "staticlookup"))) {
      const callable = what.kind === "variable" || what.kind === "offsetlookup" || what.parenthesizedExpression ? this.evaluate(what) : UNKNOWN;
      const { fns } = callable;
      const names = functionNames(callable);
      return fns.length > 1
        ? fns.map((fn, i) => this.variant(node, `function ${i} ${fn.node.loc?.start?.offset}`, () => ({ ...node, what: valueNode({ ...UNKNOWN, fns: [fn] }) })))
        : names.length > 1 ? names.map((name) => this.variant(node, `name ${name}`, () => ({ ...this.namedCall(name), arguments: node.arguments })))
          : this.instanceCalls(node);
    }
    if (!isDispatch(node) && !describeCallee(node).lower.startsWith("call_user_func")) {
      return this.instanceCalls(node);
    }
    const plain = this.plainCall(node);
    if (plain !== node && !isDispatch(node)) {
      return this.variants(plain);
    }
    const { object } = plain === node ? this.evaluate(node.what.what) : UNKNOWN;
    if (!object) {
      return this.instanceCalls(plain);
    }
    const name = this.evaluate(methodExpression(node));
    const known = constantsOf(name)?.map((constant) => constant.slice(1).toLowerCase());
    const shape = new RegExp(`^${(name.str ?? [null]).map((p) => (typeof p === "string" ? escapeRegExp(p) : ".*")).join("")}$`, "i");
    const methods = [...new Set(this.lineage(object).flatMap((declared) => [...this.classInfo(declared).methods.keys()]))]
      .filter((method) => (known ? known.includes(method) : shape.test(method) && !method.startsWith("__")));
    return methods.length > 0 && methods.length <= MAX_DISPATCHED ? methods.map((method) => this.calledBy(node, method)) : [node];
  }

  /** The call of a method on an object that can be of several classes: one for each of them. */
  private instanceCalls(call: any): any[] {
    const { kind, receiver } = describeCallee(call);
    const { kinds } = kind === "method" && this.hasClasses ? this.evaluate(receiver) : UNKNOWN;
    const calls = kinds.length === 0 ? [call] : kinds.map((declared) => this.variant(call, `class ${declared?.loc?.start?.offset}`, () => (
      { ...call, what: { ...call.what, what: { kind: "instance", what: receiver, classOf: () => declared, loc: receiver.loc } } }
    )));
    return this.hasMagicCalls ? calls.map((each) => this.magicCall(each)) : calls;
  }

  private get hasMagicCalls(): boolean {
    this.magicCalls ??= /\bfunction\s{1,9}&?\s{0,9}__call(?:static)?\b/i.test(this.source);
    return this.magicCalls;
  }

  /** `$model->findByEmail($email)` as `$model->__call('findByEmail', [$email])` when the class has no such method. */
  private magicCall(call: any): any {
    const callee = describeCallee(call);
    const magic = callee.kind === "static" ? "__callStatic" : "__call";
    if ((callee.kind !== "method" && callee.kind !== "static") || callee.lower.startsWith("__") || this.resolveCall(call, callee)) {
      return call;
    }
    const answer = this.variant(call, magic, () => ({
      ...call,
      what: { ...call.what, offset: { kind: "identifier", name: magic, loc: call.what.offset?.loc } },
      arguments: [
        { kind: "string", value: callee.name, isDoubleQuote: false, loc: call.loc },
        { kind: "array", items: call.arguments.map((value: any) => ({ kind: "entry", key: null, value, byRef: false, unpack: false })), loc: call.loc },
      ],
    }));
    return this.resolveCall(answer) ? answer : call;
  }

  private walkClosure(node: any): void {
    const scope = this.closureScope(node);
    this.walkBody(node, scope, this.closureArguments.get(node) ?? [], this.jumps);
    const captured: string[] = (node.uses ?? []).map((use: any) => "$" + use?.name);
    this.mayHaveRun(scope, captured, variablesByReference(node));
  }

  private walkArrow(node: any): void {
    const scope = this.closureScope(node);
    this.walkBody(node, scope, this.closureArguments.get(node) ?? [], this.jumps);
    this.mayHaveRun(scope, scope.changedNames(this.state), []);
  }

  /** A closure may have run when what it shares with the code around it (objects, variables by reference) is read again. */
  private mayHaveRun(end: FlowState, captured: readonly string[], byReference: readonly string[]): void {
    const changed = [...new Set([...end.sharedNames, "$this", ...captured])].filter((name) => end.version(name) !== this.state.version(name));
    if (changed.length === 0) {
      return;
    }
    const path = this.state.fork();
    this.share(end, this.currentClass, path, this.currentClass);
    this.inState(path, () => {
      for (const name of changed) {
        if (name === "$this" || byReference.includes(name)) {
          path.adopt(name, end);
        }
        this.updateObject(end.get(name) ?? UNKNOWN);
      }
    });
    this.joinPaths([path, this.state.fork()]);
  }

  /** Remember what is passed to the closures among the arguments of a call. */
  private noteClosureArguments(call: any): void {
    const args = callArguments(call);
    const callee = describeCallee(call);
    if (callee.lower.startsWith("where") && callee.receiver?.kind === "call") {
      this.noteRouteConstraints(callee, args);
    }
    const closures = args.filter((arg) => arg?.kind === "closure" || arg?.kind === "arrowfunc");
    if (closures.length === 0) {
      return;
    }
    const start = call.loc?.start?.offset;
    const route = routeOfCall(callee, args);
    let values: Value[] = [];
    if (route) {
      const constraints = this.routeConstraints.get(call) ?? [];
      closures.forEach((closure) => {
        this.closureArguments.set(closure, this.routeArguments(closure, new Map([...route, ...constraints]), isLaravelRoute(callee)));
      });
    } else if (callee.kind === "function") {
      values = this.callbackArguments(callee.lower, args);
    } else if (callee.kind === "method" && /^(?:each|map|filter|transform|flatmap|reject)$/.test(callee.lower)) {
      const items = this.evaluate(callee.receiver);
      values = items.request || !hasInput(flat(items)) ? [] : [elementOf(items)];
    } else if (callee.kind === "method" && /^(?:when|unless)$/.test(callee.lower)) {
      // Laravel: `$query->when($request->sort, function ($query, $sort) { ... })`
      values[1] = this.evaluate(args[0]);
    } else if (callee.kind === "method" && /^when(?:filled|has)$/.test(callee.lower) && this.evaluate(callee.receiver).request) {
      const name = `${this.text(callee.receiver).replace(/^\$/, "")}->input(${this.text(args[0])})`;
      values = [this.sourceValue("REQUEST", { kind: "variable", name, loc: { start: call.loc?.start } }, null)];
    }
    for (const closure of closures) {
      if (typeof start === "number") {
        this.closureCallStarts.set(closure, start);
      }
      if (!route) {
        this.closureArguments.set(closure, values);
      }
    }
  }

  /** What a function of PHP passes to the callback among its arguments. */
  private callbackArguments(name: string, args: readonly any[]): Value[] {
    const list = (): Value => this.evaluate(args[0]);
    switch (name) {
      case "array_map":
        return args.slice(1).map((arg) => elementOf(this.evaluate(arg)));
      case "array_walk":
      case "array_walk_recursive":
        return [name === "array_walk" ? elementOf(list()) : flat(list()), keysOf(list()), ...args.slice(2).map((arg) => this.evaluate(arg))];
      case "array_filter": {
        const modes = this.constantNames(args[2]);
        return modes.includes("ARRAY_FILTER_USE_KEY") ? [keysOf(list())]
          : modes.includes("ARRAY_FILTER_USE_BOTH") ? [elementOf(list()), keysOf(list())] : [elementOf(list())];
      }
      case "usort":
      case "uasort":
        return [elementOf(list()), elementOf(list())];
      case "uksort":
        return [keysOf(list()), keysOf(list())];
      default:
        return [];
    }
  }

  /** `Route::get(...)->where('id', '\d+')`: the route is further inside, and walked later. */
  private noteRouteConstraints(callee: CalleeInfo, args: readonly any[]): void {
    let route = callee.receiver;
    while (route?.kind === "call" && describeCallee(route).receiver?.kind === "call" && !routeOfCall(describeCallee(route), callArguments(route))) {
      route = describeCallee(route).receiver;
    }
    this.routeConstraints.set(route, [...(this.routeConstraints.get(route) ?? []), ...constraintsOf(callee, args)]);
  }

  /** The class is a Livewire component: the browser sends its public properties and calls its public methods. */
  private isLivewire(node: any): boolean {
    return /\bLivewire\\(?:\w+\\)*Component\b/.test(this.source)
      && this.lineage(node).some((parent) => lastSegment(String(parent.extends?.name ?? "")) === "Component");
  }

  private isLivewireAction(method: any, owner: ClassInfo | null): boolean {
    return owner !== null && isPublic(method) && !method.isStatic && !LIVEWIRE_HOOK_RE.test(className(method)) && this.isLivewire(owner.node);
  }

  /** What the router passes to a method of a controller, unless the class calls the method itself. */
  private controllerArguments(method: any, owner: any): Value[] {
    this.calledMembers ??= usedMembers(this.source);
    if (this.calledMembers.has(`${className(method)}()`)) {
      return [];
    }
    const values: Value[] = [];
    (method.arguments ?? []).forEach((param: any, i: number) => {
      const name = parameterName(param)?.slice(1) ?? "";
      const risk = actionRisk(method, owner, name);
      const isObject = REQUEST_NAME_RE.test(name) || this.text(method.body).includes(`$${name}->`);
      if (risk && takesText(param) && !param.variadic && !isObject) {
        values[i] = this.sourceValue("REQUEST", { kind: "variable", name, loc: { start: param.loc?.start } }, null, undefined, risk);
      }
    });
    return values;
  }

  /** What the browser passes to a method of a Livewire component. */
  private actionArguments(method: any): Value[] {
    const values: Value[] = [];
    (method.arguments ?? []).forEach((param: any, i: number) => {
      if (isFromClient(param.type)) {
        const name = parameterName(param)?.slice(1);
        values[i] = this.sourceValue("REQUEST", { kind: "variable", name, loc: { start: param.loc?.start } }, null);
      }
    });
    return values;
  }

  /** What a framework passes to the handler of a route; `isEvery`: the pattern need not name a parameter. */
  private routeArguments(handler: any, parts: RouteParts, isEvery = false): Value[] {
    const input = (name: string, node: any): Value => {
      const pattern = parts.get(name);
      const known = pattern ? safeText(matchedTextSafety(`#^(?:${pattern})$#D`)) : null;
      const source = this.sourceValue("REQUEST", { kind: "variable", name, loc: { start: node.loc?.start } }, null);
      return known ? restricted(source, known) : source;
    };
    const values: Value[] = [];
    (handler.arguments ?? []).forEach((param: any, i: number) => {
      const name = parameterName(param)?.slice(1) ?? "";
      if (takesText(param) && (isEvery || parts.has(name))) {
        values[i] = input(name, param);
      } else if (i === 2 && parts.size > 0 && handler.kind !== "method" && typeNames(param.type).every((type) => type === "array")) {
        // Slim: function ($request, $response, array $args)
        values[i] = arrayOf([...parts.keys()].map((part) => ({ key: part, value: input(part, param) })));
      }
    });
    return values;
  }

  // ---------------------------------------------------------------------
  // Loops, switch, try
  // ---------------------------------------------------------------------

  private walkJump(node: any): void {
    const level = node.level?.kind === "number" ? Number(node.level.value) : 1;
    const target = this.jumps[this.jumps.length - level];
    if (target && !this.state.dead) {
      const leaves = node.kind === "break" || !target.loop;
      (leaves ? target.breaks : target.continues).push(this.state.relativeTo(target.base));
    }
    this.state.dead = true;
  }

  private withJumpTarget(loop: string | null, base: FlowState, work: (target: JumpTarget) => void): JumpTarget {
    const target: JumpTarget = { loop, base, breaks: [], continues: [] };
    this.jumps.push(target);
    try {
      work(target);
    } finally {
      this.jumps.pop();
    }
    return target;
  }

  /** Code with paths or a scope of its own. */
  private walkBlock(node: any): void {
    if (this.blocks >= MAX_BLOCKS) {
      this.walkChildren(node);
      return;
    }
    this.blocks++;
    try {
      switch (node.kind) {
        case "closure":
          this.walkClosure(node);
          break;
        case "arrowfunc":
          this.walkArrow(node);
          break;
        case "if":
          this.walkIf(node);
          break;
        case "switch":
          this.walkSwitch(node);
          break;
        case "try":
          this.walkTry(node);
          break;
        default:
          this.walkLoop(node);
      }
    } finally {
      this.blocks--;
    }
  }

  private walkIf(node: any): void {
    // The branches of `elseif` do not stand in each other.
    const depth = node.alternate?.kind === "if" ? 1 : 0;
    this.walk(node.test);
    this.branch(node.test, () => this.walk(node.body), () => {
      this.blocks -= depth;
      this.walk(node.alternate);
      this.blocks += depth;
    });
  }

  /** Walk statements twice: only then all the states are known with which `goto` arrives at the labels. */
  private walkLabelled(code: readonly any[], labels: readonly string[]): void {
    const base = this.state;
    this.labelled.push({ code, base, arrivals: new Map(labels.map((label) => [label, []])) });
    try {
      if (this.trials === 0) {
        this.trials++;
        this.silently(() => this.inState(base.fork(), () => this.walk(code)));
        this.trials--;
      }
      const state = base.fork();
      this.inState(state, () => this.walk(code));
      base.absorb(state);
      base.dead = state.dead;
    } finally {
      this.labelled.pop();
    }
  }

  private walkGoto(node: any): void {
    const label = labelName(node);
    const target = [...this.labelled].reverse().find(({ arrivals }) => arrivals.has(label));
    if (target && !this.state.dead) {
      const arrivals = target.arrivals.get(label)!;
      if (arrivals.length < MAX_ARRIVALS) {
        arrivals.push(this.state.relativeTo(target.base));
      }
      this.state.dead = true;
    }
  }

  private arriveAt(node: any): void {
    const { base, arrivals } = this.labelled[this.labelled.length - 1] ?? {};
    const paths = arrivals?.get(labelName(node)) ?? [];
    if (base && paths.length > 0) {
      const next = base.fork();
      next.mergeFrom(this.state.dead ? paths : [this.state.relativeTo(base), ...paths], false);
      this.state.replaceBy(next, base);
    }
  }

  private walkLoop(node: any): void {
    this.loops++;
    try {
      this.joinPaths(this.walkRounds(node));
    } finally {
      this.loops--;
    }
  }

  /** Walk a loop; returns the paths on which it ends. */
  private walkRounds(statement: any): FlowState[] {
    const pre = this.state;
    const node = this.asPlainLoop(statement);
    if (node.kind === "foreach") {
      this.walk(node.source);
    } else if (node.kind === "for") {
      this.walk(node.init);
    }
    const counting = node.kind === "for" ? this.countingOf(node) : null;
    const loop: Loop = {
      node, before: pre, counting, list: node.kind === "foreach" && !this.isStorage(node.source) ? this.iterated(node.source) : null,
      arrays: counting ? [counting.array] : node.kind === "foreach" ? this.namesOf(node.source) : [],
      index: counting ? counting.index : node.kind === "foreach" ? node.key : null,
    };

    let entry = pre.fork();
    const isTried = this.trials > 0; // one round of the outer loop: only values that wait for the next round of this one need more
    if (this.loops <= (isTried ? MAX_SWEPT_LOOPS : MAX_REPEATED_LOOPS) && (this.silent === 0 || this.isInFollowedCall || this.isExact || isTried)) {
      let rounds = this.roundsUntilStable(node) - (isTried ? 1 : 0);
      for (let i = 1; i <= rounds; i++) {
        const known = entry;
        const trial = entry.fork();
        this.placeStandIns(node, trial, pre);
        this.trials++;
        this.silently(() => this.inState(trial, () => this.walkRound(loop)));
        this.trials--;
        if (trial.dead) {
          break;
        }
        const path = trial.relativeTo(pre);
        entry = pre.fork();
        entry.mergeFrom([path], true, mergeLoopEntry);
        // What a function keeps in a static variable or a property may have to wait there for the next round.
        const isWaiting = i === rounds && i <= MAX_DELAYED_COPIES && entry.changedNames(known)
          .some((name) => (name === "$this" || name.includes("::") || entry.get(name)?.handle) && gainsInput(known.get(name), entry.get(name) ?? UNKNOWN));
        rounds += isWaiting ? 1 : 0;
      }
    }
    const marks = this.placeStandIns(node, entry, pre);
    const last = entry.fork();
    const round = this.inState(last, () => this.walkRound(loop));
    if (counting && !counting.isList && this.absent === null && (marks.length > 0 || round.end.fact(counting.element))) {
      counting.without = this.roundWithout(loop, counting, entry.fork());
    }

    const isEndless = (node.kind === "while" && node.test?.kind === "boolean" && node.test.value === true)
      || (node.kind === "for" && (node.test ?? []).length === 0);
    const isFixedList = node.source?.kind === "array" && node.source.items?.length > 0;
    const after = pre.fork();
    after.mergeFrom(last.dead ? [] : [last.relativeTo(pre)], node.kind !== "do" && !isEndless && !isFixedList);
    after.dead = isEndless || (last.dead && (node.kind === "do" || isFixedList));
    if (!after.dead) {
      this.inState(after, () => this.finishLoop(loop, entry, round, marks, last.dead));
    }
    const [ended, ...others] = this.walkNamedRounds(loop) ?? [after, ...round.breaks];
    if (statement.kind === "while" && node.kind === "foreach") {
      // `list($key, $value) = each($array)` has got false for its last round.
      this.inState(ended, () => [node.key, node.value].forEach((variable) => variable && this.assignTo(variable, NULL)));
    }
    return [ended, ...others];
  }

  /**
   * Rounds after which a value can have arrived everywhere: one, and one more for each time that it waits
   * in a variable for the next round (`$oldest = $older; $older = trim($last); $last = $row;`,
   * `[$a, $b, $c] = [$b, $c, $a];`).
   */
  private roundsUntilStable(loop: any): number {
    const code = this.text(loop.body);
    let delayed = roundsWaited(code, MAX_DELAYED_COPIES);
    for (const [, left, right] of code.matchAll(/(?:\[|\blist\s*\()([\s$\w,]+)[\])]\s*=\s*(?:\[|\barray\s*\()([\s$\w,]+)[\])]/g)) {
      const [targets, sources] = [left, right].map((names) => names.split(",").map((name) => name.trim()));
      delayed += sources.filter((source, i) => source !== targets[i] && targets.includes(source)).length;
    }
    return 1 + Math.min(delayed, MAX_DELAYED_COPIES);
  }

  /**
   * `foreach (['id', 'page'] as $name) { $$name = $_GET[$name]; }`: each round
   * assigns another variable, or checks or changes another element (`$_GET[$name]`),
   * or calls another function, so each one is walked on its own.
   */
  private walkNamedRounds(loop: Loop): FlowState[] | null {
    const { node, before } = loop;
    const names = [node.key, node.value].map((variable) => variable?.kind === "variable" && !variable.byref && variable.name)
      .filter((name) => typeof name === "string").join("|");
    const isWritten = `\\$\\$(?:${names})(?![\\w\\x80-\\uffff])|(?:\\$\\{|\\$GLOBALS\\s*\\[)[^\\]}]*\\$(?:${names})(?!\\s*\\[|[\\w\\x80-\\uffff])`;
    const isKey = `(?<=[\\w\\x80-\\uffff\\])}])\\[[^[\\]]*\\$(?:${names})(?![\\w\\x80-\\uffff])|\\$(?:${names})\\s*\\(|\\b(?:call_user_func(?:_array)?|array_map)\\s*\\(\\s*\\$(?:${names})\\s*,`;
    const usesName = new RegExp(node.value?.byref ? isWritten : `${isWritten}|${isKey}`);
    const elements = node.kind === "foreach" && names && usesName.test(this.text(node.body)) ? listed(loop.list ?? this.evaluate(node.source)) : null;
    const { namedRounds, isExact } = this;
    if (!elements || elements.length === 0 || elements.length * namedRounds > MAX_NAMED_ROUNDS) {
      return null;
    }
    const state = before.fork();
    const breaks: FlowState[] = [];
    this.namedRounds *= elements.length;
    this.isExact = true;
    this.silently(() => this.inState(state, () => {
      for (const [key, item] of elements) {
        if (!state.dead) {
          const current = node.value?.byref ? fieldOf(this.evaluate(node.source), key) : item;
          breaks.push(...this.walkRound(loop, { key: literal(key, isIndex(key)), item: current, isOnly: true }).breaks);
        }
      }
    }));
    this.namedRounds = namedRounds;
    this.isExact = isExact;
    return [state, ...breaks];
  }

  /**
   * Let other values stand for those of the variables that a loop assigns: what
   * they were before the loop does not decide anything inside.
   */
  private placeStandIns(loop: any, state: FlowState, before = state): Mark[] {
    const marks: Mark[] = [];
    for (const place of this.assignedIn(loop)) {
      const [root, original] = [state, before].map((st) => st.get(place.name));
      const value = original && place.keys.reduce(elementAt, original);
      if (!root || !value || value === REMOVED || (value.truth === null && !value.cases && value !== CONSTANT && value !== BOOLEAN && !this.standIns.has(value))) {
        continue;
      }
      const inside = loosened(place.keys.reduce(elementAt, root));
      this.standIns.add(inside);
      state.refine(place.name, changeAt(root, place.keys, () => inside));
      marks.push({ place, before: value, inside });
    }
    return marks;
  }

  /** Variables and elements with a fixed key that a piece of code assigns. */
  private assignedIn(code: any): readonly Place[] {
    const known = this.assignedPlaces.get(code);
    if (known) {
      return known;
    }
    const places = new Map<string, Place>();
    const assign = (target: any): void => {
      if (target?.kind === "list" || target?.kind === "array") {
        (target.items ?? []).forEach((item: any) => assign(item?.kind === "entry" ? item.value : item));
        return;
      }
      const keys: Array<string | null> = [];
      let root = target;
      for (; isLookup(root); root = root.what) {
        keys.unshift(this.lookupKey(root));
      }
      const name = this.storageName(root);
      if (name) {
        const fixed = keys.slice(0, keys.includes(null) ? keys.indexOf(null) : undefined) as string[];
        places.set([name, ...fixed].join(" "), { name, keys: fixed.slice(0, 2) });
      }
    };
    const search = (node: any): void => {
      switch (node.kind) {
        case "function":
        case "class":
          return;
        case "assign":
        case "assignref":
          assign(node.left);
          break;
        case "pre":
        case "post":
          assign(node.what);
          break;
        case "foreach":
          assign(node.key);
          assign(node.value);
          break;
        case "unset":
          node.variables?.forEach(assign);
          break;
        case "call": {
          const args = callArguments(node);
          const callee = describeCallee(node);
          const target = this.resolveCall(node, callee);
          if (callee.kind === "function") {
            assign(args[CHANGED_ARGUMENT[callee.lower]]);
          }
          target?.node.arguments?.forEach((param: any, i: number) => param?.byref && assign(this.argumentsOf(target, node).nodes[i]));
          if (target) {
            this.variablesByReference(target).forEach((name) => places.set(name, { name, keys: [] }));
          }
          if (target?.owner && target.owner === this.currentClass) {
            propertyWrites(this.text(target.node), this.changers).forEach((_, name) => places.set("$this " + name, { name: "$this", keys: ["->" + name] }));
          }
          break;
        }
        default:
          break;
      }
      for (const key in node) {
        const child = SKIP_KEYS.has(key) ? null : node[key];
        for (const item of Array.isArray(child) ? child : [child]) {
          if (item && typeof item === "object" && !isLeaf(item)) {
            search(item);
          }
        }
      }
    };
    search(code);
    const found = [...places.values()];
    this.assignedPlaces.set(code, found);
    return found;
  }

  /**
   * One round of a loop in the current state, a descendant of the state before the loop; `given`: what the variables
   * of a foreach get.
   */
  private walkRound(loop: Loop, given: Given | null = null): Round {
    return this.inNewStep(() => this.goRound(loop, given));
  }

  private goRound(loop: Loop, given: Given | null): Round {
    const { node, before } = loop;
    const state = this.state;
    const versionOf = (variable: any): number => state.version(this.storageName(variable) ?? "");
    let item = 0;
    let key = 0;
    let end = state;
    let passages: readonly Passage[] = [];
    if (node.kind === "while") {
      this.walk(node.test);
      this.applyGuards(node.test, true);
    }
    const target = this.withJumpTarget(node.kind, before, ({ continues }) => {
      if (node.kind === "foreach") {
        const { key: name, item: element } = given ?? this.nextOf(loop);
        if (node.key) {
          this.assignTo(node.key, name);
        }
        this.assignTo(node.value, element);
        if (given?.isOnly) {
          [node.key, node.value].map((variable) => this.storageName(variable))
            .forEach((variable) => variable && state.originOf(variable) === variable && state.bind(variable, state.get(variable)!));
        }
        [item, key] = [node.value, node.key].map(versionOf);
      } else if (node.kind === "for") {
        this.walk(node.test);
        (node.test ?? []).slice(-1).forEach((test: any) => this.applyGuards(test, true));
      }
      passages = loop.arrays.map((array) => this.startPassage(loop, array, given?.item ?? null));
      this.walk(node.body);
      if (continues.length > 0) {
        const next = before.fork();
        next.mergeFrom(state.dead ? continues : [state.relativeTo(before), ...continues], false);
        state.replaceBy(next, before);
      }
      if (node.kind === "for") {
        end = state.relativeTo(before);
        this.walk(node.increment);
      } else if (node.kind === "do") {
        this.walk(node.test);
      }
    });
    return { ...target, end, item, key, passages };
  }

  /** Key and value that a foreach gives its variables. */
  private nextOf({ node, list }: Loop): { key: Value; item: Value } {
    const array = list ?? this.iterated(node.source);
    return { key: keysOf(array), item: elementOf(array) };
  }

  /** An array, and the element of another one that it was taken from: `$row` in `foreach ($rows as $i => $row)` is `$rows[$i]`. */
  private namesOf(array: any): any[] {
    const name = this.storageName(array);
    return [array, ...(name ? this.state.sameAs(name) : []).flatMap((key) => this.elementNodes.get(key) ?? [])];
  }

  /** A round has got its element: that is in the array, and in the variable of a foreach. `given`: the element, when the round is about one. */
  private startPassage({ node, index, before }: Loop, array: any, given: Value | null): Passage {
    const versions = new Map([...this.variablesIn(array)].map((name) => [name, this.state.version(name)]));
    if (index?.kind !== "variable" || !this.isStorage(array)) {
      return { array, element: null, versions };
    }
    const element = this.elementNode(array, index);
    const item = node.kind === "foreach" ? this.storageName(node.value) : null;
    const variables = this.variablesIn(element);
    // An earlier round may have written to this element or moved it, which `$v` does not show.
    const isWritten = item !== null && !node.value.byref && [...versions].some(([name, version]) => version !== before.version(name))
      && (given ? this.evaluate(element) !== given : this.usesElsewhere(node.body, array, element));
    if (item && !isWritten) {
      this.state.setFact(this.factKey(element), this.evaluate(node.value), node.value.byref ? variables : [...variables, item], item);
    }
    if (/\bunset\s*\(/i.test(this.text(node.body))) {
      this.state.set(KEPT + this.factKey(element), TRUE);
    }
    return { array, element, versions };
  }

  /** `$a[$k]`, the same node each time. */
  private elementNode(array: any, index: any): any {
    const key = `${this.factKey(array)}[${this.factKey(index)}]`;
    let node = this.elementNodes.get(key);
    if (!node) {
      node = { kind: "offsetlookup", what: array, offset: index, loc: array.loc };
      this.keys.set(node, key);
      this.mentioned.set(node, new Set([...this.variablesIn(array), ...this.variablesIn(index)]));
      this.elementNodes.set(key, node);
    }
    return node;
  }

  /** How a round ends when the array has no element with the number. */
  private roundWithout(loop: Loop, { array, index, element }: Counting, state: FlowState): FlowState {
    this.absent = element;
    try {
      state.setFact(element, NULL, this.variablesIn(this.elementNode(array, index)));
      const { end } = this.silently(() => this.inState(state, () => this.walkRound(loop)));
      end.dead = state.dead;
      return end;
    } finally {
      this.absent = null;
    }
  }

  /** What holds when a loop has come to its end without a `break`, in the current state; `entry`: the one its last round starts in. */
  private finishLoop(loop: Loop, entry: FlowState, round: Round, marks: readonly Mark[], hasNoEnd: boolean): void {
    const { node } = loop;
    if (!hasNoEnd) {
      const isSameKey = node.kind !== "foreach" || round.end.version(this.storageName(node.key) ?? "") === round.key;
      const sweeps = round.passages.flatMap((passage) => {
        const kept = isSameKey && passage.element && round.end.get(KEPT + this.factKey(passage.element));
        const known = kept?.cases?.find(({ value }: Case) => value.truth === true)?.known ?? null;
        return this.sweep(loop, entry, round, passage, known, true, () => true) ?? [];
      });
      this.settleMarks(loop, entry, round, marks);
      sweeps.forEach((sweep) => this.applySweep(sweep));
    }
    if (node.kind === "for") {
      (node.test ?? []).slice(-1).forEach((test: any) => this.applyGuards(test, false));
    } else if (node.kind !== "foreach") {
      this.inNewStep(() => {
        this.silently(() => this.walk(node.test));
        this.applyGuards(node.test, false);
      });
    }
  }

  /**
   * A variable that one round left alone in some cases (`$ok`, `$errors`) has its
   * value from before the loop when every round was such a case. Then what this case
   * says about an element holds for all of them. The same is true of a flag that is
   * only true after a round when it was before (`$ok = $ok && is_numeric($id);`).
   */
  private settleMarks(loop: Loop, entry: FlowState, round: Round, marks: readonly Mark[]): void {
    const { node } = loop;
    const state = this.state;
    // `round.end` is the state before these.
    const counted = node.kind === "for" ? this.assignedIn(node.increment ?? []).map((place) => place.name) : [];
    for (const { place: { name, keys }, before, inside } of marks) {
      const root = state.get(name);
      const last = round.end.get(name);
      if (!root || !last || counted.includes(name)) {
        continue;
      }
      const ended = keys.reduce(elementAt, last);
      const [unchanged, ...more] = ended.cases?.filter((c) => {
        const earlier = c.known.get(name);
        const wasSame = c.value.truth !== null && earlier?.versions.get(name) === entry.version(name) && keys.reduce(elementAt, earlier.value) === c.value;
        return c.value === inside || wasSame;
      }) ?? [];
      let value = before;
      if (ended !== inside) {
        if (!unchanged || more.length > 0) {
          continue;
        }
        const path = state.fork();
        const { truth } = unchanged.value;
        // What is assigned in a loop to tell something is true or false, and `inside` is neither.
        const isLeftAlone = (end: FlowState): boolean => {
          const other = keys.reduce(elementAt, end.get(name) ?? UNKNOWN);
          return (other.cases?.map((c) => c.value) ?? [other]).some((v) => v.truth === null || v.truth === truth);
        };
        this.inState(path, () => {
          for (const passage of round.passages) {
            const sweep = this.sweep(loop, entry, round, passage, unchanged.known, false, isLeftAlone);
            if (sweep && !sweep.isAssigned) {
              this.applySweep(sweep);
            }
          }
        });
        const swept = path.changes();
        const cases = [
          ...(before.cases ?? [{ value: before, known: new Map() }]).flatMap((c): Case[] => {
            const kept = { value: truth !== null && c.value.truth === null ? unchanged.value : c.value, known: new Map([...c.known, ...swept]) };
            return truth === null || c.value.truth === truth ? [kept] : c.value.truth === null ? [kept, c] : [c];
          }),
          ...ended.cases!.filter((c) => c !== unchanged),
        ];
        value = { ...keys.reduce(elementAt, root), cases: fewerCases(cases) };
      }
      state.refine(name, changeAt(state.get(name)!, keys, () => value));
    }
  }

  /**
   * What an array is after a loop that has gone to all of its elements: what a round has found out about one,
   * or made of it, holds for each. `known`: what is known in the case that is asked about, null for all of them.
   * `isAll`: this is about every round, also those that have taken their element out of the array.
   * `isPossible`: whether a round can be such a case, by the state at its end.
   */
  private sweep(
    loop: Loop, entry: FlowState, round: Round, passage: Passage, known: Knowledge | null, isAll: boolean, isPossible: (end: FlowState) => boolean
  ): Sweep | null {
    const { node, counting } = loop;
    const { array, element, versions } = passage;
    const { end } = round;
    const root = this.isStorage(array) ? this.storagePath(array).name : null;
    if ([...versions].some(([name, version]) => name !== root && end.version(name) !== version)) {
      return null; // it goes by another name now
    }
    const [itemName, keyName] = node.kind === "foreach" ? [node.value, node.key].map((variable) => this.storageName(variable)) : [null, null];
    const isSameItem = itemName !== null && end.version(itemName) === round.item;
    const isSameKey = node.kind === "for" || (keyName !== null && end.version(keyName) === round.key);
    const isReference = node.value?.byref === true && itemName !== null && !isSameItem;
    const valueOf = (key: string): Value | undefined => (known && end.valueIn(known, key)) ?? (key.includes("[") ? end.fact(key) : end.get(key));

    const isWritten = root !== null && end.hasChanged(root, versions.get(root) ?? 0, this.factKey(array));
    const isFree = !isWritten || !this.usesElsewhere(node.body, array, element);
    const stored = element && isSameKey && isFree ? valueOf(this.factKey(element)) : undefined;
    if (node.kind === "for" && !(stored && counting && this.reachesAll(node, counting, isPossible))) {
      return null;
    }
    const given = isSameItem || isReference ? valueOf(itemName!) : undefined;
    const isSamePlace = element !== null && end.twinOf(this.factKey(element)) === itemName;
    const found = given && stored && isSamePlace ? bothHold(given, stored) : stored ?? given ?? null;
    if (isReference) {
      const sweptBy = (): Value => likeList(this.evaluate(array), listOf(found!, keysOf(this.evaluate(array))));
      const start = this.inState(isWritten ? entry : this.state, sweptBy);
      const value = isWritten ? this.afterWrites(loop, entry, passage, start, isFree, stored !== undefined) : start;
      const isComplete = value && isFree && !addsInput(value, start);
      return { array, element: found, isAssigned: true, value: isComplete ? value : [this.evaluate(array), start, value ?? start].reduce(mergeAlternatives) };
    }
    const keys = keyName && isSameKey ? valueOf(keyName) ?? null : null;
    const isLive = node.kind === "for" || node.value?.byref === true || itemName === "$" + UNUSED || (isAll && known !== null);
    if ((!found && !keys) || (isLive && !isFree)) {
      return null;
    }
    /** The array when each element is as the round leaves it (`isLeft`), or as it finds it and the round then writes to some. */
    const describeAll = (item: Value | null, isLeft: boolean): Value | null => {
      const start = this.inState(isWritten ? entry : this.state, () => {
        const current = this.evaluate(array);
        const all = isWritten && isLeft ? likeList(current, listOf(item!, keys ?? keysOf(current))) : withElements(current, item, keys);
        return counting?.isList && !this.isCut(array, node.body) ? gapless(all) : all;
      });
      const value = isWritten ? this.afterWrites(loop, entry, passage, start, isFree, isLeft) : start;
      return value && !(isWritten && addsInput(value, start)) ? value : null;
    };
    let value = describeAll(found, stored !== undefined);
    if (given && stored && !isSamePlace && (!value || holdsInput(value))) {
      const other = describeAll(given, false);
      value = value && other ? bothHold(value, other) : value ?? other;
    }
    return value && { array, element: isWritten ? null : found, isAssigned: false, value };
  }

  /**
   * An array after one more round that starts when all of its elements are as the loop leaves them (`start`):
   * whatever else the body writes to it has been added then. Null when that would take too long.
   * `isFree`: the body does not use the array but by its current element, see `usesElsewhere()`; `isKnown`: `start` has what
   * the round leaves there.
   */
  private afterWrites(
    loop: Loop, entry: FlowState, { array, element }: Passage, start: Value, isFree: boolean, isKnown: boolean
  ): Value | null {
    if (this.loops > MAX_SWEPT_LOOPS || this.writeEvaluations > MAX_WRITE_EVALUATIONS) {
      return null;
    }
    const { unread, isExact, evaluations } = this;
    const { node } = loop;
    const state = entry.fork();
    try {
      return this.silently(() => this.inState(state, () => {
        const next = node.kind === "foreach" ? this.nextOf(loop) : null;
        const value = next?.item ?? this.evaluate(element);
        this.assignTo(array, start);
        const own = element && { key: this.factKey(element), value, depth: this.activeCalls.length, written: isFree ? [] : null };
        this.unread = own;
        this.isExact = true;
        const { end } = this.walkRound(loop, next);
        if (state.dead) {
          return start;
        }
        const written: readonly Value[] = isKnown ? [] : own?.written ?? [];
        return written.reduce(maybeChanged, this.inState(end, () => this.evaluate(array)));
      }));
    } finally {
      this.writeEvaluations += this.evaluations - evaluations;
      Object.assign(this, { unread, isExact, evaluations });
    }
  }

  /**
   * The code does more with an array than to use its current element, to write to others, to add some or to count them:
   * it may move one that the loop has not come to yet.
   */
  private usesElsewhere(code: any, array: any, element: any): boolean {
    const [list, current] = [array, element].map((node) => node && this.factKey(node));
    const isAt = (node: any, key: string | null): boolean => (isLookup(node) || node?.kind === "variable" || node?.kind === "staticlookup") && this.factKey(node) === key;
    /** Only the keys of `$a[...]` are read. */
    const isMoved = (target: any): boolean => {
      if (target?.kind === "list" || target?.kind === "array") {
        return (target.items ?? []).some((item: any) => isMoved(item?.kind === "entry" ? item.value : item));
      }
      let part = target;
      for (; isLookup(part) && !isAt(part, list); part = part.what) {
        if (search(part.offset)) {
          return true;
        }
      }
      return isAt(part, list) ? part === target : search(part);
    };
    const search = (node: any): boolean => {
      if (!node || typeof node !== "object") {
        return false;
      }
      if (Array.isArray(node)) {
        return node.some(search);
      }
      if (isAt(node, current)) {
        return false;
      }
      if (isAt(node, list)) {
        return true;
      }
      switch (node.kind) {
        case "assign":
          if (node.operator === "=") {
            return search(node.right) || isMoved(node.left);
          }
          break;
        case "isset":
        case "unset":
          return (node.variables ?? []).some(isMoved);
        case "empty":
          return isMoved(node.expression);
        case "call":
          if (this.isCallOf(node, COUNTING_FUNCTIONS)) {
            return callArguments(node).some((argument) => !isAt(argument, list) && search(argument));
          }
          break;
        default:
          break;
      }
      return Object.keys(node).some((key) => !SKIP_KEYS.has(key) && search(node[key]));
    };
    return search(code);
  }

  private applySweep({ array, value, element, isAssigned }: Sweep): void {
    if (isAssigned) {
      this.assignTo(array, value);
      return;
    }
    const current = this.evaluate(array);
    const known = bothHold(current, value);
    if (known !== current) {
      this.describe(array, known);
    }
    const text = this.splitText(array);
    if (text && element && isSafeAnywhere(flat(element))) {
      this.narrow(text, CLEAN);
    }
  }

  /** The variable that an expression adds `amount` to (1 or -1), or null. */
  private countedOn(step: any, amount: number): string | null {
    const [sign, one] = [amount > 0 ? "+" : "-", (node: any) => Number(node?.value) === 1];
    if (step?.kind === "pre" || step?.kind === "post") {
      return step.type === sign ? this.storageName(step.what) : null;
    }
    const name = step?.kind === "assign" ? this.storageName(step.left) : null;
    const { operator, right } = step ?? {};
    const isStep = (operator === `${sign}=` && one(right))
      || (operator === "=" && right.kind === "bin" && right.type === sign && one(right.right) && this.storageName(right.left) === name);
    return isStep ? name : null;
  }

  /**
   * `while ($i < count($a)) { ...; $i++; }` as the loop with `for` that it is, and
   * `foreach (array_keys($a) as $k)` and `while (list($k, $v) = each($a))` as `foreach ($a as $k => $v)`.
   * Others stay as they are.
   */
  private asPlainLoop(node: any): any {
    let loop = this.plainLoops.get(node);
    if (!loop) {
      loop = node;
      const statements: any[] = node.kind === "while" && node.body?.kind === "block" ? node.body.children : [];
      const step = statements[statements.length - 1]?.expression;
      const { left, right } = node.kind === "while" && node.test?.kind === "assign" ? node.test : { left: null, right: null };
      const [key, value, ...others] = left?.kind === "list" || left?.kind === "array" ? left.items ?? [] : [];
      if (this.isCallOf(right, EACH_FUNCTIONS) && callArguments(right).length === 1 && others.length === 0 && (key?.value ?? value?.value)) {
        const variable = value?.value ?? { kind: "variable", name: UNUSED, loc: left.loc };
        loop = { ...node, kind: "foreach", source: callArguments(right)[0], key: key?.value ?? null, value: variable };
      } else if (node.kind === "foreach" && !node.key && this.isCallOf(node.source, KEY_LIST_FUNCTIONS) && callArguments(node.source).length === 1) {
        loop = { ...node, source: callArguments(node.source)[0], key: node.value, value: { kind: "variable", name: UNUSED } };
      } else if (
        statements.length > 1 && node.test?.kind === "bin" && COMPARISON_RE.test(node.test.type)
        && (this.countedOn(step, 1) ?? this.countedOn(step, -1)) !== null && !/\bcontinue\b/.test(this.text(node.body))
      ) {
        loop = { ...node, kind: "for", init: [], test: [node.test], increment: [step], body: { ...node.body, children: statements.slice(0, -1) } };
      }
      this.plainLoops.set(node, loop);
    }
    return loop;
  }

  /** `$n = count($a);` and `$ids = explode(',', $list);` */
  private rememberSource({ operator, left, right }: any): void {
    const name = operator === "=" && left?.kind === "variable" ? this.storageName(left) : null;
    const size = name && this.sizeIn(right);
    if (size) {
      this.sizes.set(this.state.version(name), size);
    }
    const text = name && this.splitText(right);
    if (text) {
      this.splits.set(this.state.version(name), { text, versions: this.versionsIn(text) });
    }
  }

  private versionsIn(node: any): Map<string, number> {
    return new Map([...this.variablesIn(node)].map((name) => [name, this.state.version(name)]));
  }

  private isUnchanged(versions: ReadonlyMap<string, number>): boolean {
    return [...versions].every(([name, version]) => this.state.version(name) === version);
  }

  /** What an expression counts, or what was counted for the variable. */
  private sizeIn(node: any): Size | null {
    const isLast = node?.kind === "bin" && node.type === "-" && Number(node.right?.value) === 1;
    const size = isLast ? node.left : node;
    if (this.isCallOf(size, SIZE_FUNCTIONS) && callArguments(size).length === 1) {
      const [array] = callArguments(size);
      return { array, isLast, versions: this.versionsIn(array) };
    }
    const name = size?.kind === "variable" ? this.storageName(size) : null;
    const stored = name && this.sizes.get(this.state.version(name));
    return stored && !(isLast && stored.isLast) && this.isUnchanged(stored.versions) ? { ...stored, isLast: isLast || stored.isLast } : null;
  }

  /**
   * The array that a loop goes through by number, from its first element to the last or back.
   * The current state is the one before the loop, after `init`.
   */
  private countingOf({ test, increment, body }: any): Counting | null {
    const [condition] = test ?? [];
    if (test?.length !== 1 || increment?.length !== 1 || condition?.kind !== "bin" || !COMPARISON_RE.test(condition.type)) {
      return null;
    }
    const isMirrored = condition.type.startsWith(">") === (this.countedOn(increment[0], 1) !== null);
    const [index, limit] = isMirrored ? [condition.right, condition.left] : [condition.left, condition.right];
    const name = index?.kind === "variable" ? this.storageName(index) : null;
    const changed = this.assignedIn(body);
    if (name === null || changed.some((place) => place.name === name)) {
      return null;
    }
    const isUpTo = /^[<>]=$/.test(condition.type);
    let size: Size | null = null;
    if (this.countedOn(increment[0], 1) === name) {
      size = fixedText(this.state.get(name) ?? UNKNOWN) === "0" ? this.sizeIn(limit) : null;
      size = size && (isUpTo || !size.isLast) ? size : null;
    } else if (this.countedOn(increment[0], -1) === name) {
      size = this.fixedNumber(limit) === (isUpTo ? 0 : -1) ? this.sizeIn(index) : null;
    }
    const counter = limit?.kind === "variable" ? this.storageName(limit) : null;
    if (!size || (counter && changed.some((place) => place.name === counter))) {
      return null;
    }
    const { array } = size;
    const value = this.evaluate(array);
    return {
      array, index, element: `${this.factKey(array)}[${this.factKey(index)}]`,
      isMeasured: this.text(condition).includes("("),
      // An array of which nothing is known is taken for the list that the loop goes through, unless the client can choose its keys.
      isList: value.fields ? isGapless(value) : !hasInput(flat(keysOf(value))),
      without: null,
    };
  }

  /** The body of a loop takes elements out of the array. */
  private isCut(array: any, body: any): boolean {
    const list = escapeRegExp(this.text(array));
    return new RegExp(`\\bunset\\s*\\([^;]*${list}\\s*(?:\\[[^[\\]]*\\]\\s*)?[,)]|\\barray_(?:pop|shift|splice)\\s*\\(\\s*${list}\\s*[,)]`, "i").test(this.text(body));
  }

  /**
   * The loop has gone to every element of the array. The keys of an array from outside can be any:
   * with `$a['x']`, one of the numbers up to its size is not among them. Then a round for this number
   * must not come to its end, or make an element of it, so that the loop goes on.
   */
  private reachesAll(
    { body }: any, { array, element, isMeasured, isList, without }: Counting, isPossible: (end: FlowState) => boolean
  ): boolean {
    if (isMeasured && this.isCut(array, body)) {
      return false;
    }
    if (isList || without === null || without.dead || !isPossible(without)) {
      return isList || without !== null;
    }
    const statements: any[] = body?.kind === "block" ? body.children : [body];
    const isWritten = !/\bcontinue\b/.test(this.text(body))
      && statements.some((node) => node?.expression?.kind === "assign" && this.factKey(node.expression.left) === element);
    return isMeasured && (isWritten || isSet(without.fact(element) ?? NULL) === true);
  }

  /** `$text` for `explode(',', $text)`, or for a variable that holds this: nothing but separators is lost with the pieces. */
  private splitText(node: any): any {
    if (node?.kind === "variable") {
      const split = this.splits.get(this.state.version(this.storageName(node) ?? ""));
      return split && this.isUnchanged(split.versions) ? split.text : null;
    }
    if (node?.kind !== "call" || describeCallee(node).lower !== "explode" || node.arguments.length !== 2) {
      return null;
    }
    const [separator, text] = callArguments(node);
    return /^[ ,;:|]+$/.test(this.literalText(separator) ?? "") ? text : null;
  }

  private walkSwitch(node: any): void {
    this.walk(node.test);
    const pre = this.state;
    const cases: any[] = (node.body?.children ?? []).filter((c: any) => c?.kind === "case");
    // What holds when none of the cases so far is chosen; `default` comes last, wherever it stands.
    const others = pre.fork();
    const chosen = new Map<any, FlowState>();
    for (const c of cases.filter(({ test }) => test)) {
      this.inState(others, () => this.walk(c.test));
      const path = others.fork();
      path.dead = others.dead;
      this.inState(path, () => this.applyEquality(node.test, c.test, false, true));
      // On its own: `others` goes on to learn that this case was not chosen.
      chosen.set(c, path.dead ? path : path.relativeTo(pre));
      this.inState(others, () => this.applyEquality(node.test, c.test, false, false));
    }
    let previous: FlowState | null = null;
    const { breaks } = this.withJumpTarget(null, pre, () => {
      for (const c of cases) {
        const path = pre.fork();
        const entries = [chosen.get(c) ?? others, previous].filter((p): p is FlowState => p !== null && !p.dead);
        path.mergeFrom(entries.map((p) => p.relativeTo(pre)), false);
        path.dead = entries.length === 0;
        if (!path.dead || !this.isInFollowedCall) {
          this.inState(path, () => this.walk(c.body));
        }
        previous = path;
      }
    });
    const paths = previous ? [...breaks, previous] : breaks;
    if (!others.dead && cases.every(({ test }) => test)) {
      paths.push(others.relativeTo(pre));
    }
    this.joinPaths(paths);
  }

  private walkTry(node: any): void {
    const pre = this.state;
    const catches: any[] = node.catches ?? [];
    const handler: Handler = { base: pre, thrown: [] };
    const interrupted: FlowState[] = [];
    const body = pre.fork();
    this.handlers.push(handler);
    try {
      this.inState(body, () => {
        for (const statement of node.body?.children ?? []) {
          if (!body.dead && interrupted.length < MAX_INTERRUPTIONS && this.mayThrow(statement)) {
            interrupted.push(body.relativeTo(pre));
          }
          this.walk([statement]);
        }
      });
    } finally {
      this.handlers.pop();
    }
    const paths = [body];
    if (!body.dead) {
      interrupted.push(body.relativeTo(pre));
    }
    const missed = new Set(handler.thrown);
    for (const c of catches) {
      const caught = handler.thrown.filter((path) => this.isCaught(path.get(THROWN), c));
      caught.forEach((path) => missed.delete(path));
      const path = pre.fork();
      path.mergeFrom([...interrupted, ...caught], false);
      this.inState(path, () => {
        const name = this.storageName(c?.variable);
        if (name) {
          path.set(name, caught.map((p) => p.get(THROWN)).reduce(mergeValues, undefined) ?? OBJECT);
        }
        this.walk(c.body);
      });
      paths.push(path);
    }
    for (const path of missed) {
      this.inState(path, () => this.raise(path.get(THROWN) ?? OBJECT));
    }
    const isEverythingCaught = catches.some((clause) => caughtBy(clause).some((name) => name === "throwable" || name === "exception"));
    const escaping = node.always ? [...(isEverythingCaught ? [] : interrupted), ...missed] : [];
    if (escaping.length === 0) {
      this.joinPaths(paths);
      this.walk(node.always);
      return;
    }
    // The block also runs when an exception leaves the code above, with what the variables have at that point.
    const any = pre.fork();
    any.mergeFrom([...paths.filter(({ dead }) => !dead), ...escaping], false);
    this.inState(any, () => this.walk(node.always));
    this.joinPaths(paths);
    this.silently(() => this.walk(node.always));
  }

  /** The statement calls something other than functions of PHP that are known not to throw. */
  private mayThrow(statement: any): boolean {
    const code = this.text(statement);
    return /(?:->|::)\s*\w+\s*\(|\bnew\b/.test(code)
      || [...code.matchAll(/(?<![$\w])(\w+)\s*\(/g)].some(([, name]) => !isHarmless(name.toLowerCase()));
  }

  /** The exception can be one that `clause` catches. */
  private isCaught(exception: Value | undefined, clause: any): boolean {
    const thrown = exception && fixedText(fieldOf(exception, "->class"));
    return !thrown || !PHP_EXCEPTIONS.has(thrown) || caughtBy(clause).some((name) => name === thrown || GENERAL_EXCEPTIONS.has(name));
  }

  // ---------------------------------------------------------------------
  // Assignments and calls with effects
  // ---------------------------------------------------------------------

  /** Value an assignment expression stores (and evaluates to). */
  private assignedValue(node: any): Value {
    const right = this.evaluate(node.right);
    switch (node.operator) {
      case "=":
        return right;
      case ".=": {
        const current = this.evaluateStored(node.left);
        const isEmpty = !current || current === CONSTANT || current === BOOLEAN || current.constant === "null" || current.constant === "false";
        const parts: Part[] = isEmpty ? [] : [...(current.str ?? [this.dynPart(node.left, current, true)])];
        for (const p of this.partsOf(node.right, right)) {
          pushPart(parts, p);
        }
        return stringValue(parts);
      }
      case "??=":
        return mergeValues(this.evaluateStored(node.left), right) ?? UNKNOWN;
      case "+=": {
        const sum = this.addition(node.left, node.right);
        return sum === NUMERIC && Number(fixedText(right)) > 0 ? { ...NUMERIC, truth: true } : sum;
      }
      case "&=":
      case "|=":
        return isLogical(this.evaluateStored(node.left)) && isLogical(right)
          ? this.conditionValue({ ...node, kind: "bin", type: node.operator === "&=" ? "&&" : "||" })
          : this.bitwise([node.left, node.right]);
      case "^=":
        return this.bitwise([node.left, node.right]);
      default:
        return NUMERIC;
    }
  }

  /** The value to assign. When it can be an object, the variable it comes from now shares it with another one. */
  private assignedObject(node: any): Value {
    const value = this.assignedValue(node);
    if (!this.changesObjects || node.operator !== "=" || value.handle || !this.isStorage(node.right) || !mayBeObject(value)) {
      return value;
    }
    const { name, root, steps } = this.storagePath(node.right);
    const keys = steps.map(({ key }) => key);
    if (!name || keys.includes(null) || this.isAnswered(node.right)) {
      return value;
    }
    const handle = this.newHandle();
    this.state.seed(name, this.evaluateRoot(root, name));
    this.state.identify({ name, keys: keys as string[] }, handle);
    return { ...value, handle };
  }

  /** What was changed in an object, all variables that hold it have in common. */
  private updateObject(object: Value, key: string | null = null): void {
    if (object.handle) {
      this.state.updateObject(object, key);
    }
  }

  /** `$a = &$b['x'];`: from now on both names stand for the same variable. */
  private assignReference(target: any, source: any): void {
    const value = this.evaluate(source);
    const name = isLookup(target) ? null : this.storageName(target);
    const { root, name: origin, steps } = this.storagePath(source);
    const keys = steps.map(({ key }) => key);
    if (!name || !origin || (origin === "$this" && keys.length === 0) || keys.includes(null)) {
      this.assignTo(target, value);
      return;
    }
    if (keys.length > 0) {
      this.state.set(origin, assignPath(this.storedRoot(root, origin), steps, value), keys[0]);
    } else if (this.state.get(origin) === undefined) {
      this.state.set(origin, value);
    }
    this.state.refer(name, { name: origin, keys: keys as string[] });
  }

  /** `$values = ['id' => &$id, &$name];`: from now on the variables are other names of these elements. */
  private shareElements(target: any, array: any): void {
    const name = target?.kind === "variable" ? this.storageName(target) : null;
    (array.items ?? []).forEach((item: any, index: number) => {
      const variable = item?.byRef && item.value?.kind === "variable" ? this.storageName(item.value) : null;
      const key = item?.key ? this.literalText(item.key) : array.items.some((other: any) => other?.key || other?.unpack) ? null : String(index);
      if (name && variable && variable !== name && variable !== "$this" && key !== null) {
        this.state.refer(variable, { name, keys: [key] });
      }
    });
  }

  /** Walk calls hidden in assignment targets (`$a[f()] = ...`, closures in list keys). */
  private walkTargetChildren(target: any): void {
    if (target?.kind === "offsetlookup") {
      this.walkTargetChildren(target.what);
      if (target.offset && typeof target.offset === "object") {
        this.walk(target.offset);
      }
    } else if (isPropertyLookup(target)) {
      this.walkTargetChildren(target.what);
    } else if (target?.kind === "call") {
      this.walk(target);
    }
  }

  /** Effects of a call on the variables of the caller. */
  private afterCall(call: any): void {
    const [node, ...others] = this.variants(call);
    if (others.length > 0) {
      const paths = [node, ...others].map((variant) => {
        const path = this.state.fork();
        this.inState(path, () => this.afterCall(variant));
        return path;
      });
      this.joinPaths([...paths, this.state.fork()]);
      return;
    }
    const callee = describeCallee(node);
    const args = callArguments(node);
    const target = this.resolveCall(node, callee);
    if (target) {
      this.applyCallEffects(node, target);
      return;
    }
    if (callee.receiver?.kind === "parentreference" && callee.lower === "__construct" && this.isThrowable(this.currentClass?.name ?? "")) {
      const message = args[0] ? this.evaluate(args[0]) : literal("");
      this.state.set("$this", assignPath(this.state.get("$this") ?? OBJECT, [{ key: "->message" }], message), "->message");
    }
    if (callee.kind === "method") {
      this.afterMethodCall(node, callee, args);
    }
    if (callee.kind !== "function") {
      return;
    }
    if (EXIT_FUNCTIONS.has(callee.lower)) {
      this.state.dead = true;
      return;
    }
    if (MOVING_FUNCTIONS.has(callee.lower)) {
      this.state.set(POSITION, CONSTANT);
    }
    if (CONDITIONAL_EXITS[callee.lower] !== undefined) {
      this.applyGuards(args[0], !CONDITIONAL_EXITS[callee.lower]);
      return;
    }
    const callback = args[CALLBACK_ARGUMENT[callee.lower]];
    if (callback && this.isDeclaredCallable(callback)) {
      this.runCallback(callback, this.callbackArguments(callee.lower, args));
    }
    switch (callee.lower) {
      case "extract":
        this.extractVariables(this.evaluate(args[0]));
        break;
      case "strtok":
        if (args.length > 1) {
          this.state.set(TOKENS, transformed(this.evaluate(args[0])));
        }
        break;
      case "parse_str":
      case "mb_parse_str": {
        const input = transformed(this.evaluate(args[0]));
        if (args[1]) {
          this.assignTo(args[1], input);
        } else if (hasInput(input)) {
          this.state.taintAll(input);
        }
        break;
      }
      case "move_uploaded_file":
      case "copy":
      case "rename": {
        // What the client sent is in the other file now.
        const uploads = uploadsIn(this.evaluate(args[0]));
        if (uploads.length > 0 && args[1]) {
          const path = this.evaluate(args[1]);
          this.describe(args[1], { ...path, filteredTaint: unionTaint(path.filteredTaint, uploads) });
        }
        break;
      }
      case "define": {
        const name = this.literalText(args[0]);
        if (name && args[1]) {
          this.state.set("constant::" + name, this.evaluate(args[1]));
        }
        break;
      }
      case "preg_match":
      case "preg_match_all":
        if (args[2]) {
          this.assignTo(args[2], this.capturedGroups(args, callee.lower === "preg_match_all"));
        }
        break;
      case "mysqli_stmt_bind_result":
        args.slice(1).forEach((arg) => this.assignTo(arg, UNKNOWN));
        break;
      case "sscanf":
        this.scannedValues(args).slice(0, Math.max(0, args.length - 2)).forEach((value, i) => this.assignTo(args[i + 2], value));
        break;
      case "settype": {
        const type = this.literalText(args[1])?.toLowerCase();
        if (type && NUMERIC_TYPES.has(type)) {
          this.assignTo(args[0], asNumber(this.evaluate(args[0])));
        }
        break;
      }
      case "array_push":
      case "array_unshift":
        if (args[0]) {
          const list = this.evaluateStored(args[0]) ?? EMPTY_ARRAY;
          const added = this.evaluateArray({ items: node.arguments.slice(1) });
          this.assignTo(args[0], callee.lower === "array_push" ? pushed(list, added) : mergeArrays(added, list));
        }
        break;
      case "array_shift":
      case "array_pop": {
        // The call has the value it had before the element was gone.
        const value = this.evaluate(node);
        this.assignTo(args[0], takeEnd(this.evaluate(args[0]), callee.lower === "array_shift").left);
        this.remember(node, value);
        break;
      }
      case "array_splice": {
        const value = this.evaluate(node);
        const added = args[3] ? this.evaluate(args[3]) : EMPTY_ARRAY;
        const isText = !added.fields && (added.str !== null || added.constant !== null || added.numeric);
        this.assignTo(args[0], spliced(this.evaluate(args[0]), this.rangeOf(args), isText ? arrayOf([{ key: null, value: added }]) : added));
        this.remember(node, value);
        break;
      }
      case "array_walk":
      case "array_walk_recursive": {
        const callback = this.callableTarget(args[1]);
        const item = parameterName(callback?.node.arguments?.[0]);
        if (callback) {
          const list = this.evaluate(args[0]);
          const change = (value: Value): Value => {
            const passed = [value, keysOf(list), ...args.slice(2).map((arg) => this.evaluate(arg))];
            const { scope } = this.invoke(callback, passed, callback.receiver ? this.evaluate(callback.receiver) : this.state.get("$this"));
            return (item && scope?.get(item)) || UNKNOWN;
          };
          const isDeep = callee.lower === "array_walk_recursive";
          const changed = (isDeep ? null : mapped(list, change)) ?? listOf(change(isDeep ? flat(list) : elementOf(list)), keysOf(list));
          if (callback.node.arguments?.[0]?.byref) {
            this.assignTo(args[0], changed);
          }
        }
        break;
      }
      case "array_map":
      case "array_filter":
      case "array_reduce":
      case "preg_replace_callback":
        if (args.some((arg) => this.isDeclaredCallable(arg))) {
          this.evaluate(node); // to follow what it calls
        }
        break;
      default:
        if (callee.lower in SORT_FUNCTIONS) {
          // array_multisort() puts further arrays into the order of the first.
          for (const arg of args.filter((a, i) => i === 0 || (callee.lower === "array_multisort" && this.isStorage(a)))) {
            this.assignTo(arg, inAnyOrder(this.evaluate(arg), SORT_FUNCTIONS[callee.lower]));
          }
        }
        break;
    }
  }

  /** The call that a function of PHP makes with a callback. */
  private callbackCall(callback: any, args: readonly Value[]): any {
    return this.callOfCallable(callback, args) ?? { kind: "call", what: callback, arguments: args.map(valueNode) };
  }

  /** What a function changes, besides its arguments, that PHP calls for elements of an array, maybe several times or not at all. */
  private runCallback(callback: any, args: readonly Value[]): void {
    const call = this.callbackCall(callback, args);
    for (let round = 0; round < 2; round++) {
      const path = this.state.fork();
      this.inState(path, () => this.afterCall(call));
      this.joinPaths([path, this.state.fork()]);
    }
  }

  /** The name of a function or method of this file, or a variable holding a function. Those written in place are walked where they are. */
  private isDeclaredCallable(node: any): boolean {
    return node?.kind !== "closure" && node?.kind !== "arrowfunc" && this.variants(this.callbackCall(node, [])).some((call) => this.resolveCall(call) !== null);
  }

  /** Effects of a method that is not in this file. */
  private afterMethodCall(node: any, callee: CalleeInfo, args: any[]): void {
    const { receiver, lower } = callee;
    if (MOVING_METHODS.has(lower)) {
      this.state.set(POSITION, CONSTANT);
    }
    if (lower === "validate") {
      // `$request->validate([...])`, `$this->validate($request, [...])`
      const request = args.length > 1 ? args[0] : receiver;
      const passed = args.length > 0 && this.evaluate(request).request ? this.validatedFields(args.length > 1 ? args[1] : args[0], REQUEST_OBJECT) : null;
      if (passed) {
        const fields = [...passed.fields!].flatMap(([key, value]): Array<[string, Value]> => [[key, value], ["->" + key, value]]);
        this.describe(request, { ...REQUEST_OBJECT, fields: new Map(fields) });
      }
    } else if (lower === "bind_result" || lower === "bindcolumn") {
      // fetch() writes columns of the result to these variables.
      args.slice(lower === "bind_result" ? 0 : 1, lower === "bind_result" ? undefined : 2).forEach((arg) => this.assignTo(arg, UNKNOWN));
    } else if (["merge", "replace"].includes(lower) && this.evaluate(receiver).fields && this.evaluate(receiver).request) {
      this.describe(receiver, REQUEST_OBJECT);
    } else if (LOADING_METHODS.has(lower) && args[0] && this.isStorage(receiver) && isOpaque(this.evaluate(receiver))) {
      const content = /^(?:load(?:xml|html)|xml)$/.test(lower) ? transformed(this.evaluate(args[0])) : this.contentOf(node, args[0]);
      if (hasInput(content)) {
        this.assignTo(receiver, content);
      }
    } else if (this.isStorage(receiver) && isCollection(this.evaluate(receiver))) {
      const extended = this.extended(node, lower, args, this.evaluate(receiver));
      if (extended) {
        this.assignTo(receiver, extended);
        this.remember(node, extended);
      }
    }
  }

  /** What sscanf() reads for each conversion of its format. */
  private scannedValues(args: any[]): Value[] {
    const format = this.literalText(args[1]);
    const text = rearranged(this.evaluate(args[0]));
    if (format === null) {
      return args.slice(1).map(() => text);
    }
    return [...format.replace(/%%/g, "").matchAll(/%(\*)?\d*(?:h|l|L)?(\[|[a-zA-Z])/g)]
      .filter(([, isSkipped]) => !isSkipped)
      .map(([, , conversion]) => (/[diuoxXeEfgGn]/.test(conversion) ? NUMERIC : text));
  }

  /** The array preg_match() fills: what each group of the pattern can capture. */
  private capturedGroups(args: any[], isAll: boolean): Value {
    const subject = this.evaluate(args[1]);
    const pattern = this.patternText(args[0]);
    const groups = pattern === null ? null : capturedTextSafety(pattern);
    if (!groups) {
      return rearranged(subject);
    }
    const items = groups.map(([key, safety]) => {
      const known = safeText(safety);
      return { key, value: known ? restricted(subject, known) : rearranged(subject) };
    });
    if (!isAll) {
      return arrayOf(items);
    }
    // With PREG_SET_ORDER the group is the inner key.
    return args[3]
      ? listOf(listOf(items.map((item) => flat(item.value)).reduce(joinFlat)))
      : arrayOf(items.map(({ key, value }) => ({ key, value: listOf(value) })));
  }

  private extractVariables(values: Value): void {
    for (const [name, value] of values.fields ?? []) {
      if (/^[A-Za-z_]\w*$/.test(name) && value !== REMOVED) {
        const isCertain = !values.layout.maybe.has(name);
        this.state.set("$" + name, isCertain ? value : mergeValues(this.state.get("$" + name), value));
      }
    }
    const input = flat(values.fields ? values.rest ?? CONSTANT : values);
    if (hasInput(input)) {
      this.state.taintAll(input);
    }
  }

  /** What a same-file function did to the variables of the caller, and found out about its arguments. */
  private applyCallEffects(node: any, target: Target): void {
    const outcome = this.callOutcome(node, target);
    const { scope, passed } = outcome;
    for (const thrown of outcome.thrown) {
      const path = this.state.fork();
      this.inState(path, () => {
        this.adoptEffects(target, outcome, thrown);
        this.raise(thrown.get(THROWN) ?? OBJECT);
      });
    }
    if (outcome.never) {
      this.state.dead = true;
      return;
    }
    if (scope) {
      this.adoptEffects(target, outcome, scope);
    } else {
      const input = this.opaqueResult(callArguments(node).map((arg) => this.evaluate(arg)));
      (target.node.arguments ?? []).forEach((param: any, i: number) => {
        if (param?.byref && passed[i] && hasInput(input)) {
          this.assignTo(passed[i], mergeValues(this.evaluateStored(passed[i]), input));
        }
      });
    }
    // The value of this very call is the one it had before its effects.
    this.callCache.get(node)?.inputs.push({ known: this.inputsOf(node, target), step: this.step });
  }

  /** Take over what a followed function left at one of the points where it ends. */
  private adoptEffects(target: Target, { parameters, passed }: CallOutcome, end: FlowState): void {
    const { node, owner, receiver } = target;
    this.share(end, owner, this.state, this.currentClass);
    for (const name of [...end.sharedNames, ...(target.scope ? node.uses ?? [] : []).map((use: any) => "$" + use.name)]) {
      this.updateObject(end.get(name) ?? UNKNOWN);
    }
    for (const name of this.variablesByReference(target)) {
      if (end.version(name) !== this.state.version(name)) {
        this.state.set(name, end.get(name));
      }
    }
    const object = end.get("$this");
    const hasChanged = end.version("$this") !== parameters.get("$this")?.version;
    if (object && receiver) {
      if (hasChanged) {
        this.assignTo(receiver, object);
        this.updateObject(object);
      } else {
        this.narrowTo(receiver, object);
      }
    } else if (object && owner && owner === this.currentClass) {
      if (hasChanged) {
        this.state.adopt("$this", end);
        this.updateObject(object);
      } else {
        this.state.learn(new Map([["$this", { value: object, versions: new Map([["$this", end.version("$this")]]) }]]));
      }
    }
    (node.arguments ?? []).forEach((param: any, i: number) => {
      const name = parameterName(param);
      const value = name && end.get(name);
      if (!name || !value || !passed[i] || param.variadic) {
        return;
      }
      const { version, handle } = parameters.get(name)!;
      if (end.version(name) === version) {
        this.narrowTo(passed[i], value);
      } else if (param.byref || (handle && value.handle === handle)) {
        this.assignTo(passed[i], value);
        this.updateObject(value);
      } else if (canBeSame(value.handle, handle)) {
        this.assignTo(passed[i], { ...mergeValues(this.evaluateStored(passed[i]), value)!, handle });
        this.updateObject(value);
      }
    });
  }

  /** Carry superglobals, static properties and variables of the script over into another scope. */
  private share(from: FlowState, owner: ClassInfo | null, to: FlowState, newOwner: ClassInfo | null): void {
    for (const name of from.sharedNames) {
      const [className, variable] = name.split("::");
      let target = name;
      if (className === "global") {
        target = to.isGlobal ? variable : name;
      } else if (variable && className !== "constant") {
        const fullName = className === "self" ? owner?.name : className;
        target = `${fullName === newOwner?.name ? "self" : fullName}::${variable}`;
      }
      if (to.version(target) !== from.version(name)) {
        to.adopt(target, from, name);
      }
    }
  }

  // ---------------------------------------------------------------------
  // Functions defined in the same file
  // ---------------------------------------------------------------------

  /** Code behind a call, when it is in this file. */
  private resolveCall(node: any, callee: CalleeInfo = describeCallee(node)): Target | null {
    if (callee.kind === "function") {
      const declared = this.functions.get(callee.lower);
      return declared ? { node: declared, scope: null, owner: null } : null;
    }
    if (callee.kind === "method") {
      const { receiver } = callee;
      if (receiver?.kind === "variable" && receiver.name === "this") {
        return this.findMethod(this.currentClass, callee.lower);
      }
      if (callee.lower === "call") {
        const closure = this.evaluate(receiver);
        const [self] = callArguments(node);
        const { object } = self ? this.evaluate(self) : UNKNOWN;
        const target = closure.fns.length > 0 && self && this.heldTarget(closure, receiver);
        return target ? { ...target, owner: object ? this.classInfo(object) : target.owner, receiver: self, isBound: true } : null;
      }
      const { object } = this.hasClasses ? this.evaluate(receiver) : UNKNOWN;
      const target = object && this.findMethod(this.classInfo(object), callee.lower);
      return target ? { ...target, receiver } : null;
    }
    if (callee.kind === "static") {
      const kind = callee.receiver?.kind;
      if (kind === "selfreference" || kind === "staticreference") {
        return this.findMethod(this.currentClass, callee.lower);
      }
      if (kind === "parentreference") {
        return this.findMethod(this.currentClass, callee.lower, true);
      }
      const declared = this.classes.get(callee.className.toLowerCase());
      return declared ? this.findMethod(this.classInfo(declared), callee.lower) : null;
    }
    return this.callableTarget(node.what);
  }

  /** Method of a class, of the traits it uses or of its parents, as far as they are in this file. */
  private findMethod(owner: ClassInfo | null, name: string, isInherited = false): Target | null {
    const method = this.findMember(owner?.node, (node) => this.classInfo(node).methods.get(name), isInherited);
    return method ? { node: method, scope: null, owner } : null;
  }

  /** Look in a class, in the traits it uses, and in what it extends and implements, as far as the file declares them. */
  private findMember<T>(start: any, find: (node: any) => T | null | undefined, skipsOwn = false): T | null {
    const seen = new Set<any>();
    const search = (node: any, skips: boolean): T | null => {
      if (!node || seen.has(node)) {
        return null;
      }
      seen.add(node);
      const traits = (node.body ?? []).flatMap((member: any) => (member?.kind === "traituse" ? member.traits : []));
      const others = [...(skips ? [] : traits), node.extends, node.implements].flat();
      return (!skips && find(node)) || others.reduce((found: T | null, other: any) => found ?? search(this.declaredClass(other), false), null);
    };
    return search(start, skipsOwn);
  }

  private declaredClass(reference: any): any {
    const name = typeof reference?.name === "string" ? lastSegment(reference.name).toLowerCase() : "";
    return this.classes.get(name) ?? this.interfaces.get(name);
  }

  /** The class whose object `new X(...)` makes, when it is in this file. */
  private classOf(node: any): ClassInfo | null {
    switch (node.what?.kind) {
      case "selfreference":
      case "staticreference":
        return this.currentClass;
      case "class":
        return this.classInfo(node.what);
      default: {
        const name = node.what?.kind === "name" ? String(node.what.name) : this.literalText(node.what);
        const declared = name && this.classes.get(lastSegment(name).toLowerCase());
        return declared ? this.classInfo(declared) : null;
      }
    }
  }

  private constructorOf(node: any): Target | null {
    const info = this.classOf(node);
    const target = this.findMethod(info, "__construct");
    return target && { ...target, receiver: valueNode(this.newObject(info!.fresh)) };
  }

  /** The object that a function keeps in a static variable: `static $db; if (!$db) { $db = new Db(); }`. */
  private keptObject(node: any, name: string): Value | null {
    const start = node.loc?.start?.offset ?? 0;
    const made = new RegExp(`\\$${name}\\s*(?:\\?\\?)?=\\s*new\\s+\\\\?([\\w\\\\]+)`).exec(this.source.slice(start, start + MAX_STATIC_DISTANCE));
    const kind = made && /^(?:self|static)$/i.test(made[1]) ? "selfreference" : "name";
    const info = made && this.classOf({ what: { kind, name: made[1] } });
    return info ? mergeValues(NULL, info.self)! : null;
  }

  /** What a magic method of an object returns, or null when its class has none in this file. */
  private magicResult(self: Value, method: string, args: readonly Value[]): Value | null {
    const target = self.object && this.findMethod(this.classInfo(self.object), method);
    return target ? this.invoke({ ...target, receiver: valueNode(self) }, args, self).value : null;
  }

  /** What a property that its class does not declare, or that was unset, or an element, of an object is. */
  private magicMember(self: Value, step: PathStep): Value | null {
    if (self.kinds.length > 0) {
      const members = instancesOf(self).map((instance) => this.magicMember(instance, step));
      return members.some((member) => member) ? members.map((member) => member ?? elementUnder(self, step)).reduce(mergeAlternatives) : null;
    }
    const { key, keyValue, isProperty } = step;
    const name = key?.startsWith("->") ? key.slice(2) : null;
    const isUnset = name !== null && (self.fields?.get(key!) === REMOVED || self.layout.maybe.has(key!));
    if (!self.object || (name && !isUnset && this.declaresProperty(self.object, name))) {
      return null;
    }
    const isOffset = name === null && !isProperty;
    const result = this.magicResult(self, isOffset ? "offsetget" : "__get", [keyValue ?? literal(name ?? key ?? "", !name && isIndex(key ?? ""))]);
    return result && self.layout.maybe.has(key ?? "") ? mergeAlternatives(result, elementUnder(self, step)) : result;
  }

  private declaresProperty(node: any, name: string): boolean {
    return this.findMember(node, (declared) => (declared.body ?? []).some((member: any) => (
      (member?.properties ?? []).some((property: any) => String(property?.name?.name ?? property?.name) === name)
      || (member?.kind === "method" && (member.arguments ?? []).some((param: any) => param?.flags > 0 && parameterName(param) === "$" + name))
    )) || null) !== null;
  }

  /** An object where text is needed is what its __toString() returns. */
  private asText(value: Value): Value {
    return value.kinds.length > 0 ? instancesOf(value).map((instance) => this.asText(instance)).reduce(mergeAlternatives)
      : (value.object && this.magicResult(value, "__tostring", [])) || asString(value);
  }

  /** What a loop goes through: an array, or what an iterator of this file gives. */
  private iterated(node: any): Value {
    return instancesOf(this.evaluate(node)).map((value) => {
      const inner = value.object ? this.magicResult(value, "getiterator", []) ?? value : value;
      const current = inner.object ? this.magicResult(inner, "current", []) : null;
      return current ? listOf(current) : inner;
    }).reduce(mergeAlternatives);
  }

  private newObject(value: Value): Value {
    return this.changesObjects ? { ...value, handle: this.newHandle() } : value;
  }

  /** The class is an exception, by its name or that of a class it extends. */
  private isThrowable(name: string): boolean {
    const isError = (text: unknown): boolean => /(?:exception|error)$/i.test(String(text));
    return isError(name) || !!this.findMember(this.classes.get(name), (node) => isError(node.extends?.name));
  }

  /** `new X(...)`: an object whose constructor has run, as far as its class is known. */
  private evaluateNew(node: any): Value {
    const info = this.classOf(node);
    const target = this.constructorOf(node);
    const args = callArguments(node);
    const outcome = target && this.callOutcome(node, target);
    if (outcome?.never) {
      return NEVER;
    }
    const name = lastSegment(String(node.what?.name ?? "")).toLowerCase();
    if (!info && args[0] && name === "splfileobject") {
      return this.contentOf(node, args[0]);
    }
    if (!info && args[0] && HOLDER_CLASSES.has(name)) {
      const held = this.evaluate(args[0]);
      return name === "simplexmlelement" ? transformed(held) : held;
    }
    const object = outcome?.scope?.get("$this")
      ?? this.newObject(info?.fresh ?? (name === "stdclass" ? { ...OBJECT, rest: null } : UNKNOWN));
    if (DATE_CLASSES.has(name) && !info) {
      return assignPath(OBJECT, [{ key: "->class" }], literal(name));
    }
    if (!this.isThrowable(name) || object.fields?.has("->message")) {
      return object;
    }
    const message = args[0] && !outcome?.scope ? this.evaluate(args[0]) : literal("");
    return [["->class", literal(name)], ["->message", message]].reduce(
      (exception, [key, value]) => assignPath(exception, [{ key: key as string }], value as Value), object.fields ? object : OBJECT
    );
  }

  /** Code of a callable expression: a closure, `f(...)`, `'name'`, `[$this, 'name']`, or anything that gives one. */
  private callableTarget(node: any): Target | null {
    if (node?.kind === "closure" || node?.kind === "arrowfunc") {
      return { node, scope: this.closureScope(node), home: this.state.root, owner: this.currentClass };
    }
    if (node && !isNamedCallable(node)) {
      return this.heldTarget(this.evaluate(node), node);
    }
    const call = this.callOfCallable(node, []);
    return call && call.what ? this.resolveCall(call) : null;
  }

  /** Code of a value that can be called: a function, the name of one, `[$object, 'name']`, or an object with __invoke(). */
  private heldTarget(value: Value, node: any): Target | null {
    const { fns: [fn], object, fields } = value;
    if (fn) {
      return { node: fn.node, scope: fn.scope, home: fn.home, owner: fn.owner, ...(fn.self && { receiver: valueNode(fn.self) }) };
    }
    if (object) {
      const target = this.findMethod(this.classInfo(object), "__invoke");
      return target && { ...target, receiver: node };
    }
    const name = fixedText(value);
    if (name) {
      return this.resolveCall(this.namedCall(name));
    }
    const [owner, method] = fields?.size === 2 ? [fields.get("0"), fields.get("1")] : [];
    const text = method && fixedText(method);
    const target = owner?.object && text ? this.findMethod(this.classInfo(owner.object), text.toLowerCase()) : null;
    return target && { ...target, receiver: valueNode(owner!) };
  }

  /** The function that `name(...)` makes of a name. */
  private callableValue(node: any): Value {
    const callee = describeCallee(node);
    const fns = this.instanceCalls(node).flatMap((call): FunctionValue[] => {
      const target = this.resolveCall(call);
      const self = target?.receiver ? this.evaluate(target.receiver) : target?.owner ? this.state.get("$this") ?? null : null;
      return target ? [{ node: target.node, scope: target.scope, home: target.home, owner: target.owner, self }] : [];
    });
    return fns.length > 0 ? { ...UNKNOWN, fns } : callee.kind === "function" ? literal(callee.lower) : UNKNOWN;
  }

  /** The call of `name` or `Class::name`. */
  private namedCall(name: string): any {
    const [first, method] = name.split("::");
    return { kind: "call", arguments: [], what: method
      ? { kind: "staticlookup", what: { kind: "name", name: first }, offset: { kind: "identifier", name: method } }
      : { kind: "name", name: first } };
  }

  /** The call that invoking a callable expression with `args` makes, or null when its name is not known. */
  private callOfCallable(node: any, args: readonly Value[]): any {
    const call = (what: any): any => ({ kind: "call", what, arguments: args.map(valueNode) });
    if (isCallableSyntax(node)) {
      return call(node.what);
    }
    if (node?.kind === "string") {
      return call(this.namedCall(String(node.value)).what);
    }
    if (node?.kind === "array" && node.items?.length === 2) {
      const [object, method] = node.items.map((item: any) => (item?.kind === "entry" ? item.value : item));
      const isClass = object?.kind === "string" || (object?.kind === "staticlookup" && object.offset?.name === "class");
      const offset = method?.kind === "string" ? { kind: "identifier", name: String(method.value) } : method;
      if (isClass) {
        const what = object.kind === "string" ? { kind: "name", name: String(object.value) } : object.what;
        return offset === method ? null : call({ kind: "staticlookup", what, offset });
      }
      return offset && call({ kind: "propertylookup", what: object, offset });
    }
    return null;
  }

  /** Result of invoking a callable expression. */
  private callCallable(node: any, args: readonly Value[]): Value {
    let callable = node;
    if (node && !isNamedCallable(node)) {
      const value = this.evaluate(node);
      const names = functionNames(value);
      const several = value.fns.length > 1 ? value.fns.map((fn) => ({ ...UNKNOWN, fns: [fn] })) : names.length > 1 ? names.map((name) => literal(name)) : [];
      if (several.length > 0) {
        return several.map((one) => this.callCallable(valueNode(one), args)).reduce(mergeAlternatives);
      }
      const target = this.callableTarget(node);
      if (target) {
        return this.invoke(target, args, target.receiver ? this.evaluate(target.receiver) : this.state.get("$this")).value;
      }
      callable = { kind: "string", value: names[0] ?? "" };
    }
    const call = this.callOfCallable(callable, args);
    return call ? this.evaluate(call) : UNKNOWN;
  }

  private callOutcome(node: any, target: Target): CallOutcome {
    const inputs = this.inputsOf(node, target);
    const cached = this.callCache.get(node);
    if (cached?.inputs.some(({ known, step }) => (step === null || step === this.step) && isSameList(known, inputs))) {
      return cached.outcome;
    }
    const { nodes, values } = this.argumentsOf(target, node);
    const self = target.receiver ? this.evaluate(target.receiver) : this.state.get("$this");
    const known = this.inputsOf(node, target);
    const outcome = this.invoke(target, values, self, node);
    const result = { ...outcome, value: this.inCallersTerms(outcome, target, nodes), passed: nodes };
    this.callCache.set(node, { outcome: result, inputs: [{ known, step: null }] });
    return result;
  }

  /** The variables of the script that functions use: `global $x`, `$GLOBALS['x']`. */
  private get globalsInFunctions(): readonly string[] {
    if (!this.usedGlobals) {
      const listed = [...this.source.matchAll(/\bglobal\s{1,99}(\$[^;]{1,2000});/gi)].flatMap(([, names]) => names.match(/\$\w+/g) ?? []);
      const named = [...this.source.matchAll(/\$GLOBALS\s{0,9}\[\s{0,9}['"](\w+)['"]\s{0,9}\]/g)].map(([, name]) => "$" + name);
      const isAny = /\bglobal\s{1,9}\$[${]|\$GLOBALS\b(?!\s{0,9}\[\s{0,9}['"])/i.test(this.source);
      this.usedGlobals = [...new Set([...listed, ...named, ...(isAny ? [ANY_VARIABLE] : [])])];
    }
    return this.usedGlobals;
  }

  /** Everything the outcome of a call depends on. */
  private inputsOf(node: any, target: Target): readonly unknown[] {
    const { state } = this;
    const names = new Set([
      ...this.variablesIn(node), ...this.variablesByReference(target), ...state.sharedNames, "$this", ...(state.isGlobal ? this.globalsInFunctions : []),
    ]);
    return [
      this.activeCalls.length, this.exploring > 0, this.currentClass, state.knownExpressions, ...[...names].map((name) => state.get(name)),
      names.has(ANY_VARIABLE) ? this.clock.time : 0,
      // What these have returned can differ from what they would return now.
      ...this.innerCalls(node).map((call) => this.callCache.get(call)?.outcome),
    ];
  }

  /** The calls whose results a call uses as its arguments or its object. */
  private innerCalls(node: any): readonly any[] {
    const known = this.callsInside.get(node);
    if (known) {
      return known;
    }
    const search = (part: any): any[] => {
      if (!part || typeof part !== "object" || part.kind === "closure" || part.kind === "arrowfunc") {
        return [];
      }
      if (Array.isArray(part)) {
        return part.flatMap(search);
      }
      return part.kind === "call" || part.kind === "new" ? [part] : Object.keys(part).flatMap((key) => (SKIP_KEYS.has(key) ? [] : search(part[key])));
    };
    const found = [node.what, node.arguments].flatMap(search);
    this.callsInside.set(node, found);
    return found;
  }

  /** What the value of a call tells about the parameters is also true of the arguments. */
  private inCallersTerms({ value, scope, parameters }: Outcome, target: Target, passed: readonly any[]): Value {
    const params: any[] = scope ? target.node.arguments ?? [] : [];
    const translate = (v: Value, depth: number): Value => {
      const cases = v.cases?.map((c): Case => {
        const path = this.state.fork();
        this.inState(path, () => params.forEach((param, i) => {
          const name = parameterName(param) ?? "";
          const known = scope!.valueIn(c.known, name);
          if (known && passed[i] && !param.variadic && scope!.version(name) === parameters.get(name)?.version) {
            this.narrowTo(passed[i], known);
          }
        }));
        return { value: c.value, known: new Map([...c.known, ...path.changes()]) };
      }) ?? null;
      const fields = v.fields && depth > 0 && !v.object
        ? new Map([...v.fields].map(([key, field]) => [key, translate(field, depth - 1)]))
        : v.fields;
      return cases || fields !== v.fields ? { ...v, cases, fields } : v;
    };
    return scope && params.length > 0 ? translate(value, 1) : value;
  }

  /** What a call passes for each parameter: its value, and the expression where there is one of its own. */
  private argumentsOf({ node: { arguments: params }, isBound }: Target, call: any): { nodes: any[]; values: Value[] } {
    const nodes: any[] = [];
    const values: Value[] = [];
    let next = 0;
    const pass = (value: Value, node: any, name: string | null): void => {
      const index = name === null ? next++ : (params ?? []).findIndex((param: any) => parameterName(param) === "$" + name);
      if (index !== -1) {
        values[index] = value;
        nodes[index] = node;
      }
    };
    for (const arg of (call.arguments ?? []).slice(isBound ? 1 : 0)) {
      if (arg?.kind === "namedargument") {
        pass(this.evaluate(arg.value), arg.value, String(arg.name?.name ?? arg.name));
      } else if (arg?.kind !== "variadic") {
        pass(this.evaluate(arg), arg, null);
      } else {
        const list = this.evaluate(arg.what);
        const elements = listed(list);
        const { known, others } = elements ? { known: [], others: null } : spread(list);
        elements?.forEach(([key, value]) => pass(value, null, lowestIndex(key) === null ? key : null));
        known.forEach((value) => pass(value, null, null));
        for (const last = Math.max(params?.length ?? 0, next + MAX_SPREAD); others && next < last;) {
          pass(others, null, null);
        }
      }
    }
    return { nodes, values };
  }

  /** What a call returns whose code is not followed: input that goes in may come out. */
  private opaqueResult(args: readonly Value[]): Value {
    const input = args.map(transformed).reduce(joinFlat, UNKNOWN);
    return hasInput(input) ? tainted(input.taint) : UNKNOWN;
  }

  /** Outcome of a call that is too deep or too expensive to follow, by what its declaration says. */
  private unfollowedCall(node: any, args: readonly Value[]): Outcome {
    const name = String(node.name?.name ?? node.name ?? "").toLowerCase();
    let value = this.opaqueResult(args);
    if (isNumericType(node.type)) {
      value = NUMERIC;
    } else if (ESCAPE_FUNCTIONS.has(name) || ESCAPE_METHODS.has(name)) {
      value = escapedValue(value);
    }
    return { value, never: false, scope: null, parameters: new Map(), thrown: [] };
  }

  /** Variables of the function being walked that a closure made in it shares with it (`use (&$list)`). */
  private variablesByReference({ node, scope, home }: Target): string[] {
    return scope && home === this.state.root ? variablesByReference(node) : [];
  }

  /** Evaluate a function with the given arguments, as far as depth and budget allow. */
  private invoke(target: Target, args: readonly Value[], self: Value | undefined, call: any = null): Outcome {
    const { node, owner } = target;
    if (call && node.visibility === "private" && this.isReported) {
      this.notePrivateCall(node, call.origin ?? call, args);
    }
    const depth = this.activeCalls.filter((active) => active === node).length;
    if (depth > 1) {
      // The other returned values say what the recursion ends with.
      return { value: NEVER, never: false, scope: null, parameters: new Map(), thrown: [] };
    }
    if (this.activeCalls.length === 0) {
      this.callSteps = 0;
    }
    const steps = CALL_STEPS.find(({ before }) => this.documentSteps < before)?.steps ?? 0;
    if (!node.body || this.activeCalls.length >= MAX_CALL_DEPTH || this.callSteps >= steps) {
      return this.unfollowedCall(node, args);
    }
    const caller = this.state;
    const scope = target.scope?.fork() ?? this.functionScope(owner);
    this.share(caller, this.currentClass, scope, owner);
    if (!target.scope) {
      if (target.receiver && self) {
        scope.set("$this", self);
      } else if (owner && owner === this.currentClass) {
        scope.adopt("$this", caller);
      }
    } else {
      if (target.receiver && self) {
        scope.set("$this", self);
      }
      this.variablesByReference(target).forEach((name) => scope.adopt(name, caller));
    }
    const frame: Frame = { base: scope, exits: [], thrown: [], yields: [], globals: this.globals };
    const ownObject = { version: scope.version("$this"), handle: scope.get("$this")?.handle ?? null };
    // Arguments decide which branches run, but not the one that ends a recursion.
    const parameters = this.inState(scope, () => this.bindParameters(node, scope, args, true, depth === 0));
    parameters.set("$this", ownObject);
    const body = scope.fork();
    this.activeCalls.push(node);
    this.followed.push(call?.origin ?? call);
    try {
      this.inNewStep(() => this.inFunction(node, frame, owner, [], () => this.silently(() => this.inState(body, () => {
        if (node.kind === "arrowfunc") {
          this.walk(node.body);
          this.leave(scope, frame.exits, RETURNED, this.evaluate(node.body));
        } else {
          this.walk(node.body);
          this.leave(scope, frame.exits, RETURNED, NULL);
        }
      }))));
    } finally {
      this.activeCalls.pop();
      this.followed.pop();
    }
    const { exits, thrown, yields } = frame;
    if (exits.length === 0) {
      return { value: NEVER, never: true, scope: null, parameters, thrown };
    }
    scope.mergeFrom(exits, false);
    const returned = exits.map((exit) => exit.get(RETURNED)!);
    const joined = scope.get(RETURNED)!;
    let value = joined.fields ? joined : { ...returned.reduce(mergeAlternatives), cases: joined.cases };
    if (yields.length > 0) {
      value = yields.reduce(mergeAlternatives);
    } else if (isNumericType(node.type)) {
      value = typeNames(node.type).every((type) => type === "bool" || type === "boolean") ? asCondition(value) : asNumber(value);
    }
    return { value: this.asResult(value), never: false, scope, parameters, thrown };
  }

  /** A returned string as the caller sees it: its parts are not written at the call. */
  private asResult(value: Value): Value {
    const cases = value.cases?.map((c) => ({ ...c, value: this.asResult(c.value) })) ?? null;
    return value.str
      ? { ...value, str: value.str.map((p) => (typeof p === "string" ? p : { ...p, direct: false })), cases }
      : cases ? { ...value, cases } : value;
  }

  // ---------------------------------------------------------------------
  // Guards
  // ---------------------------------------------------------------------

  /** Record what `test` being true (`outcome`) or false says about the variables. */
  private applyGuards(test: any, outcome: boolean): void {
    if (!test || this.state.dead) {
      return;
    }
    switch (test.kind) {
      case "unary":
        if (test.type === "!") {
          this.applyGuards(test.what, !outcome);
          return;
        }
        break;
      case "silent":
        this.applyGuards(test.expr, outcome);
        return;
      case "cast":
        if (/^bool/.test(test.type)) {
          this.applyGuards(test.expr, outcome);
          return;
        }
        break;
      case "assign":
        if (test.operator === "=" && !this.variablesIn(test.right).has(this.storageName(test.left) ?? "")) {
          this.applyGuards(test.right, outcome);
        }
        this.applyGuards(test.left, outcome);
        return;
      case "bin":
        if (this.isCondition(test)) {
          this.applyBinGuard(test, outcome);
          return;
        }
        if (test.type === "??" && outcome && this.evaluate(test.right).truth === false) {
          this.applyGuards(test.left, true);
        }
        break;
      case "isset":
        this.applyExistence(test.variables ?? [], outcome);
        return;
      case "empty":
        this.applyKeyGuard(test.expression, !outcome);
        this.applyTest(test.expression, isTrue, !outcome);
        return;
      case "call":
        if (this.isCondition(test)) {
          this.applyCallGuard(test, outcome);
          return;
        }
        if (this.isCallOf(test, SAME_TEXT_FUNCTIONS)) {
          this.applySameText(test, !outcome);
          return;
        }
        if (this.isCallOf(test, MAGIC_QUOTES_FUNCTIONS)) {
          this.state.dead = this.state.dead || outcome;
          return;
        }
        if (outcome && this.isCallOf(test, SEARCH_FUNCTIONS)) {
          this.applyOccurrence(test);
        }
        break;
      default:
        break;
    }
    this.applyTest(test, isTrue, outcome);
  }

  /** The call is one of these functions of PHP. */
  private isCallOf(node: any, names: ReadonlySet<string>): boolean {
    const { kind, lower } = node?.kind === "call" ? describeCallee(node) : { kind: "", lower: "" };
    return kind === "function" && names.has(lower) && !this.functions.has(lower);
  }

  /** The call that compares two texts says that they are the same (`outcome`), or that they are not. */
  private applySameText(call: any, outcome: boolean): void {
    const [a, b] = callArguments(call);
    if (outcome && a && b) {
      const [left, right] = [a, b].map((node) => flat(this.evaluate(node)));
      const known = (origin: Value): Value => (origin.trusted ? TRUSTED : isSafeAnywhere(origin) ? CLEAN : origin);
      this.narrowToOrigin(a, known(right));
      this.narrowToOrigin(b, known(left));
    }
  }

  /**
   * The expression is true or false, or 1 or 0: its value is made from what
   * `applyGuards()` finds out for each of the two (see `conditionValue`).
   */
  private isCondition(node: any): boolean {
    switch (node?.kind) {
      case "isset":
      case "empty":
        return true;
      case "unary":
        return node.type === "!";
      case "bin":
        return chainKind(node) !== null || /^(?:[=!]==?|[<>]=?)$/.test(node.type);
      case "call": {
        const { kind, lower, className } = describeCallee(node);
        const isCheck = CLEAN_CHECKS.has(lower) || (lower === "isvalid" && /uuid|ulid/i.test(className));
        return (isCheck || (kind === "function" && (NUMERIC_CHECKS.has(lower) || CHECK_FUNCTIONS.has(lower))))
          && this.resolveCall(node) === null;
      }
      default:
        return false;
    }
  }

  /** Value of a condition: true or false, with what is known about the variables in either case. */
  private conditionValue(test: any): Value {
    const isNumber = test.kind === "call" && describeCallee(test).lower === "preg_match";
    const [unknown, ...outcomes] = isNumber ? [CONSTANT, literal("1", true), literal("0", true)] : [BOOLEAN, TRUE, FALSE];
    const cases = outcomes.flatMap((value): Case[] => {
      const path = this.state.fork();
      this.inState(path, () => this.applyGuards(test, value.truth === true));
      return path.dead ? [] : [{ value, known: new Map([...path.changes(), ...this.impliedFlags(test, value)]) }];
    });
    if (cases.length === 1) {
      return cases[0].value;
    }
    return cases.some(({ known }) => known.size > 0) ? { ...unknown, cases } : unknown;
  }

  /** `$ok` was true when `$ok && ...` is, whatever it stands for in the round of a loop; see `settleMarks()`. */
  private impliedFlags(test: any, outcome: Value): Array<[string, Known]> {
    const isAnd = chainKind(test);
    return (isAnd !== null && isAnd === outcome.truth ? chainTerms(test, isAnd) : []).flatMap((term): Array<[string, Known]> => {
      if (this.outdated.has(term)) {
        return [];
      }
      if (!this.isStorage(term) || !this.standIns.has(this.evaluate(term))) {
        return [];
      }
      const { name, steps } = this.storagePath(term);
      const keys = steps.map((step) => step.key);
      const root = name ? this.state.get(name) : undefined;
      return name && root && !keys.includes(null)
        ? [[name, { value: changeAt(root, keys as string[], () => outcome), versions: new Map([[name, this.state.version(name)]]) }]] : [];
    });
  }

  /**
   * `test` holds for the value of an expression (`outcome`), or it does not. That
   * decides which of its cases it can be, and so what else is known here.
   */
  private applyTest(node: any, test: Test, outcome: boolean): void {
    const holds = outcome ? test : negated(test);
    const value = this.evaluate(node);
    if (!value.cases) {
      // What was assigned here may have been changed by code that is not in this file.
      this.state.dead = this.state.dead || (holds(value) === false && this.isCertain(node));
    } else {
      const rest = value.cases.filter((c) => holds(c.value) !== false);
      if (rest.length === 0) {
        this.state.dead = true;
      } else if (rest.length < value.cases.length) {
        this.state.learn(commonKnowledge(rest));
        if (this.isStorage(node)) {
          const left = rest.map((c) => c.value).reduce((a, b) => mergeValues(a, b)!);
          this.describe(node, rest.length > 1 ? { ...left, cases: rest } : left);
        }
      }
    }
    if (test === isTrue && !outcome) {
      this.applyEmptiness(node);
    }
  }

  /**
   * The value of the expression is written there, or it is an argument of the call being followed,
   * or it is made from these. In a round without an element (see `roundWithout`) all values are.
   */
  private isCertain(node: any): boolean {
    if (this.isCondition(node)) {
      return true; // both outcomes are possible as long as one of its parts is not certain
    }
    switch (node?.kind) {
      case "cast":
      case "silent":
        return this.isCertain(node.expr);
      case "bin":
        return node.type === "??" && this.isCertain(node.left) && this.isCertain(node.right);
      case "call": {
        if (this.isCallOf(node, FINDING_FUNCTIONS)) {
          return this.evaluate(node) === FALSE;
        }
        const [value, ...options] = callArguments(node);
        return value && this.isCallOf(node, CONVERTING_FUNCTIONS) && this.isCertain(value)
          && options.every((option) => option.kind === "name" || this.isCertain(option));
      }
      default:
        break;
    }
    if (!this.isStorage(node)) {
      return isLiteral(node);
    }
    if (this.absent !== null) {
      return true;
    }
    const { name, steps } = this.storagePath(node);
    return name !== null && this.state.isGiven(name) && steps.every(({ key }) => key !== null);
  }

  /** The value is empty, null, false or 0: it can do no harm. */
  private applyEmptiness(checked: any): void {
    if (this.isCallOf(checked, COUNT_FUNCTIONS)) {
      this.applyEmptiness(callArguments(checked)[0]);
    } else if (this.isCallOf(checked, DIFFERENCE_FUNCTIONS)) {
      this.applyNoDifference(checked);
    }
    for (const node of this.checkedExpressions(checked)) {
      const value = this.evaluate(node);
      if (this.isStorage(node) && value.truth !== false && !value.request) {
        this.describe(node, node === checked ? FALSY : CONSTANT);
      }
    }
  }

  /** array_diff() or array_diff_key() has returned an empty array. */
  private applyNoDifference(call: any): void {
    const [list, ...others] = callArguments(call);
    if (others.length > 0) {
      const isOfKeys = describeCallee(call).lower === "array_diff_key";
      this.applyInclusion(list, others.map((other) => (isOfKeys ? keysOf : elementOf)(this.evaluate(other))).reduce(mergeAlternatives), isOfKeys);
    }
  }

  /** Each element of the list (or each of its keys) is one of the values that `origin` describes. */
  private applyInclusion(list: any, origin: Value, isOfKeys: boolean): void {
    const allowed = flat(origin);
    if (hasInput(allowed)) {
      return;
    }
    if (this.isCallOf(list, KEY_LIST_FUNCTIONS) && callArguments(list).length === 1) {
      this.applyInclusion(callArguments(list)[0], origin, true);
    }
    const value = this.evaluate(list);
    const known = restricted(flat((isOfKeys ? keysOf : elementOf)(value)), isSafeAnywhere(allowed) ? allowed : UNKNOWN);
    const element = isOfKeys ? null : known;
    this.applySweep({ array: list, value: withElements(value, element, isOfKeys ? known : null), element, isAssigned: false });
  }

  /** isset() with these arguments is true (`outcome`) or false. */
  private applyExistence(nodes: readonly any[], outcome: boolean): void {
    if (outcome) {
      for (const node of nodes) {
        this.applyKeyGuard(node, true);
        this.applyTest(node, isSet, true);
        this.exclude(node, "null");
      }
      return;
    }
    this.applyAny(nodes.map((node) => () => {
      this.applyTest(node, isSet, false);
      if (this.isStorage(node) && !this.state.dead) {
        this.describe(node, NULL);
      }
    }));
  }

  /** One of these is the case, but not known which one. */
  private applyAny(guards: ReadonlyArray<() => void>): void {
    if (guards.length < 2) {
      guards[0]?.();
      return;
    }
    this.joinPaths(guards.map((guard) => {
      const path = this.state.fork();
      this.inState(path, guard);
      return path;
    }));
  }

  private applyBinGuard(test: any, outcome: boolean): void {
    const { type, left, right } = test;
    const isAnd = chainKind(test);
    if (isAnd !== null) {
      const terms = chainTerms(test, isAnd);
      if (isAnd === outcome) {
        terms.filter((term) => !this.outdated.has(term)).forEach((term) => this.applyGuards(term, outcome));
      } else {
        this.applyAny(terms.map((term) => () => this.applyGuards(term, outcome)));
      }
      return;
    }
    if (/^[=!]/.test(type)) {
      this.applyEquality(left, right, type.length === 3, type.startsWith("=") === outcome);
      return;
    }
    const mirrored = type.startsWith("<") ? type.replace("<", ">") : type.replace(">", "<");
    for (const [subject, operator, limit] of [[left, type, right], [right, mirrored, left]]) {
      const number = this.fixedNumber(limit);
      if (number !== null) {
        this.applyTest(subject, compares(operator, number), outcome);
        const isEmpty = (operator === ">" && number === 0 && !outcome) || (operator === ">=" && number === 1 && !outcome) || (operator === "<" && number === 1 && outcome);
        if (isEmpty && this.isCallOf(subject, COUNT_FUNCTIONS) && !this.state.dead) {
          this.applyEmptiness(subject);
        }
      }
    }
  }

  /** Number written in the code, or null. */
  private fixedNumber(node: any): number | null {
    if (node?.kind === "unary" && node.type === "-") {
      const number = this.fixedNumber(node.what);
      return number === null ? null : -number;
    }
    return node?.kind === "number" ? Number(node.value) : null;
  }

  /** Value of an expression that is written in the code: a literal, or a constant of this file. */
  private fixedValue(node: any): Value | null {
    const written = this.constantValue(node) ?? node;
    const isFixed = isLiteral(written) || (written?.kind === "array" && written.items?.length === 0);
    return isFixed ? this.evaluate(written) : null;
  }

  /** `left` equals `right` (`outcome`), or it does not. */
  private applyEquality(left: any, right: any, isStrict: boolean, outcome: boolean): void {
    this.applyComparison(left, right, isStrict, outcome);
    this.applyComparison(right, left, isStrict, outcome);
  }

  /**
   * What a comparison with `other` says about `subject`. A loose one with a number
   * or with `true` says nothing about input: `"1 OR 1=1" == 1`.
   */
  private applyComparison(subject: any, other: any, isStrict: boolean, outcome: boolean): void {
    if (this.state.dead || this.fixedValue(subject)) {
      return;
    }
    const fixed = this.fixedValue(other);
    if (outcome && !fixed) {
      this.applyCompleteness(subject, other);
    }
    if (this.isCallOf(subject, SAME_TEXT_FUNCTIONS)) {
      if (fixed?.constant === "=0") {
        this.applySameText(subject, outcome);
      }
      return;
    }
    if (!fixed) {
      if (outcome && (isStrict || this.isText(other))) {
        this.narrowToOrigin(subject, flat(this.evaluate(other)));
      }
      return;
    }
    const constant = fixed.constant!;
    const isText = other.kind !== "number" && constant.startsWith("=");
    this.applyTest(subject, equals(fixed, isStrict), outcome);
    if (this.state.dead) {
      return;
    }
    if (outcome && subject.kind === "call" && TYPE_NAME_FUNCTIONS.has(describeCallee(subject).lower) && NUMERIC_TYPES.has(constant.slice(1).toLowerCase())) {
      this.narrow(callArguments(subject)[0], NUMERIC);
    }
    if (!outcome && constant === "false" && this.isCallOf(subject, SEARCH_FUNCTIONS)) {
      this.applyOccurrence(subject);
    }
    if (!outcome) {
      if (!isStrict || !/^=-?\d/.test(constant)) {
        this.exclude(subject, constant);
      }
    } else if (fixed.truth === false && constant !== "=0") {
      this.applyEmptiness(subject);
    } else if (isStrict || isText) {
      this.narrow(subject, TRUSTED);
    }
  }

  /**
   * `part` is as large as `whole`: `strspn($x, '0123456789') === strlen($x)`, `count(array_filter($a, 'is_numeric')) === count($a)`,
   * `preg_grep('/^\\d+$/', $a) === $a`. So what is true of the one is true of the other.
   */
  private applyCompleteness(part: any, whole: any): void {
    if (this.isCallOf(part, SPAN_FUNCTIONS) && this.isCallOf(whole, LENGTH_FUNCTIONS)) {
      const [text, list, ...others] = callArguments(part);
      const characters = list && others.length === 0 && this.isSame(text, callArguments(whole)[0]) ? this.literalText(list) : null;
      if (characters) {
        const isInside = describeCallee(part).lower === "strspn";
        const known = safeText(matchedTextSafety(`/^[${isInside ? "" : "^"}${characters.replace(/[^\w\s\u0080-\uffff]/g, "\\$&")}]*$/D`));
        if (known) {
          this.narrow(text, known);
        }
      }
      return;
    }
    const isCounted = this.isCallOf(part, COUNT_FUNCTIONS) && this.isCallOf(whole, COUNT_FUNCTIONS);
    const [filtered, all] = isCounted ? [callArguments(part)[0], callArguments(whole)[0]] : [part, whole];
    const position = filtered?.kind === "call" && describeCallee(filtered).kind === "function" ? FILTERING_FUNCTIONS[describeCallee(filtered).lower] : undefined;
    if (position !== undefined && this.isSame(callArguments(filtered)[position], all)) {
      this.narrowTo(all, this.evaluate(filtered));
    }
  }

  /** Both are the same variable, or the same element. */
  private isSame(a: any, b: any): boolean {
    return this.isStorage(a) && this.isStorage(b) && this.factKey(a) === this.factKey(b);
  }

  /** `strpos(',id,name,', ",$x,") !== false`: a text of the program has `$x` in it. */
  private applyOccurrence(call: any): void {
    const [text, searched] = callArguments(call);
    const search = (node: any): void => {
      if (node?.kind === "encapsed") {
        node.value.forEach((part: any) => search(part?.kind === "encapsedpart" ? part.expression : part));
      } else if (node?.kind === "bin" && node.type === ".") {
        [node.left, node.right].forEach(search);
      } else if (node) {
        this.narrow(node, TRUSTED);
      }
    };
    if (this.literalText(text) !== null) {
      search(searched);
    }
  }

  /**
   * The expression gives text. Input is text as well, and two texts are equal, even
   * for `==`, only when they are the same or the same number.
   */
  private isText(node: any): boolean {
    switch (node?.kind) {
      case "encapsed":
        return true;
      case "cast":
        return node.type === "string";
      case "bin":
        return node.type === ".";
      case "call":
        return this.isCallOf(node, CLEAN_FUNCTIONS) || (describeCallee(node).kind === "method" && describeCallee(node).lower === "format");
      default:
        return false;
    }
  }

  /** The value of `node` is not equal to a constant. */
  private exclude(node: any, constant: string): void {
    if (!this.isStorage(node) || this.state.dead) {
      return;
    }
    const value = this.evaluate(node);
    if (value.truth === null && value.not.length < MAX_EXCLUDED && !value.not.includes(constant) && !value.request) {
      this.describe(node, { ...value, not: [...value.not, constant] });
    }
  }

  /** `subject` is one of the values described by `origin`: it cannot be worse than those. */
  private narrowToOrigin(subject: any, origin: Value): void {
    if (!hasInput(origin)) {
      this.narrow(subject, isSafeAnywhere(origin) ? origin : UNKNOWN);
    }
  }

  /** `$map[$key]` exists: `$key` is one of the keys of `$map`. */
  private applyKeyGuard(node: any, exists: boolean): void {
    if (exists && node?.kind === "offsetlookup" && node.offset) {
      this.narrowToOrigin(node.offset, keysOf(this.evaluate(node.what)));
    }
  }

  /** `self::class`, `'User'`, `get_class($user)`, or `$this` */
  private namesClass(node: any): boolean {
    return (node?.kind === "staticlookup" && node.offset?.name === "class") || node?.kind === "string"
      || (node?.kind === "variable" && node.name === "this") || this.isCallOf(node, CLASS_NAME_FUNCTIONS);
  }

  /** What a method of a Laravel collection returns, or null for one that is not known here or in `COLLECTION_METHODS`. */
  private collectionResult(node: any, { lower, receiver }: CalleeInfo, args: any[], collection: Value): Value | null {
    const check = args.length === 1 ? COLLECTION_CHECKS[lower] : undefined;
    if (check && args[0].kind !== "closure" && args[0].kind !== "arrowfunc") {
      const test = this.variant(node, check, () => ({ kind: "call", what: { kind: "name", name: check }, arguments: [args[0], receiver] }));
      return this.evaluate(lower === "doesntcontain" ? this.variant(node, lower, () => ({ kind: "unary", type: "!", what: test })) : test);
    }
    switch (lower) {
      case "all":
      case "toarray":
        return args.length === 0 ? collection : null;
      case "get":
      case "pull":
        return args[0] ? mergeAlternatives(elementUnder(collection, { key: this.literalText(args[0]), keyValue: this.evaluate(args[0]) }),
          args[1] ? this.evaluate(args[1]) : NULL) : null;
      default:
        return this.extended(node, lower, args, collection);
    }
  }

  /** The collection with what `->push($x)`, `->put('key', $x)` and the like add to it. */
  private extended(node: any, method: string, args: any[], collection: Value): Value | null {
    switch (method) {
      case "push":
      case "add":
        return pushed(collection, this.evaluateArray({ items: node.arguments }));
      case "prepend":
        return mergeArrays(this.evaluateArray({ items: node.arguments.slice(0, 1) }), collection);
      case "put":
        return args[1] ? assignPath(collection, [{ key: this.literalText(args[0]), keyValue: this.evaluate(args[0]) }], this.evaluate(args[1])) : null;
      default:
        return null;
    }
  }

  /** What a check of PHP or of a library (see `isCondition`) says about its arguments. */
  private applyCallGuard(test: any, outcome: boolean): void {
    const { lower } = describeCallee(test);
    const args = callArguments(test);
    const known = this.checkOfNothing(lower, args);
    if (known !== null) {
      this.state.dead = this.state.dead || known !== outcome;
    } else if (lower === "preg_match") {
      const pattern = this.patternText(args[0]);
      const known = pattern === null ? null : safeText((outcome ? matchedTextSafety : unmatchedTextSafety)(pattern));
      if (known) {
        this.narrow(args[1], known);
      }
    } else if (lower === "is_null") {
      this.applyExistence(args.slice(0, 1), !outcome);
    } else if (!outcome) {
      return;
    } else if (NUMERIC_CHECKS.has(lower)) {
      this.narrow(args[0], NUMERIC);
    } else if (lower === "in_array") {
      this.applyListGuard(args);
    } else if (lower === "is_array") {
      const value = this.evaluate(args[0]);
      if (hasInput(flat(value)) && !isArray(value)) {
        this.describe(args[0], manyOf(value));
      }
    } else if (lower === "array_key_exists" || lower === "key_exists") {
      this.narrowToOrigin(args[0], keysOf(this.evaluate(args[1])));
    } else if (SEARCH_FUNCTIONS.has(lower)) {
      this.applyOccurrence(test);
    } else if (lower === "method_exists" || lower === "property_exists") {
      // An object can have properties that its class does not declare, with any name.
      if (lower === "method_exists" || this.namesClass(args[0])) {
        this.narrow(args[1], CLEAN);
      }
    } else {
      this.narrow(args[0], CLEAN);
    }
  }

  /** What a check says of null or of an empty text, or null when that is not known. */
  private checkOfNothing(lower: string, args: any[]): boolean | null {
    const subject = args[lower === "preg_match" ? 1 : 0];
    if (!subject || lower === "is_null" || !isNothing(this.evaluate(subject)) || !this.isCertain(subject)) {
      return null;
    }
    switch (lower) {
      case "preg_match": {
        const pattern = this.patternText(args[0]);
        return pattern !== null && needsCharacter(pattern) ? false : null;
      }
      case "in_array":
        // It equals 0, false and `""`, and nothing that PHP takes for true.
        return elementsOf(this.evaluate(args[1])).every(({ truth }) => truth === true) ? false : null;
      case "array_key_exists":
      case "key_exists":
        return isSet(elementAt(this.evaluate(args[1]), "")) === false ? false : null;
      case "str_contains":
      case "str_starts_with":
      case "str_ends_with":
        return null;
      default:
        return false; // is_numeric(), ctype_alpha() and the like
    }
  }

  /** `in_array($subject, $list, $strict)` holds. */
  private applyListGuard([subject, list, strict]: any[]): void {
    const isStrict = strict?.kind === "boolean" && strict.value === true;
    const matchesAnything = list?.kind === "array" && (list.items ?? []).some((item: any) => {
      const value = item?.kind === "entry" ? item.value : item;
      return value?.kind === "boolean" && value.value === true;
    });
    if (list && (isStrict || !matchesAnything)) {
      this.narrowToOrigin(subject, asKey(elementOf(this.evaluate(list))));
    }
  }

  /** Expressions that hold the value `node` checks: `trim($x)`, `$x ?? ''`, `(string) $x`, `$y = $x`. */
  private checkedExpressions(node: any): any[] {
    switch (node?.kind) {
      case "bin":
        return node.type === "??" ? this.checkedExpressions(node.left) : [];
      case "cast":
        return node.type === "string" ? this.checkedExpressions(node.expr) : [];
      case "silent":
        return this.checkedExpressions(node.expr);
      case "assign":
        return node.operator === "=" ? [node.left, ...this.checkedExpressions(node.right)] : [];
      case "call": {
        const callee = describeCallee(node);
        const args = callArguments(node);
        const sameText = callee.kind === "function" && args.length === 1
          && (callee.lower in CASE_FUNCTIONS || callee.lower in TRIM_FUNCTIONS || callee.lower === "strval");
        return sameText ? this.checkedExpressions(args[0]) : [node];
      }
      case "instance":
        return this.checkedExpressions(node.what);
      default:
        return this.isStorage(node) ? [node] : [];
    }
  }

  /** What `checked` stands for is `known` on this path. */
  private narrow(checked: any, known: Value): void {
    for (const node of this.checkedExpressions(checked)) {
      const value = this.evaluate(node);
      const current = flat(value);
      if (!isSafeAnywhere(current) && (known !== UNKNOWN || hasInput(current))) {
        this.describe(node, { ...restricted(current, known), truth: value.truth, not: value.not });
      } else if (known.oneOf && !constantsOf(value) && !value.fields) {
        this.describe(node, { ...value, oneOf: known.oneOf });
      }
    }
    const [text, safety] = this.textBeforeRemoval(checked) ?? [];
    const before = weakerSafety(isSafeAnywhere(known) ? "anywhere" : known.identifier ? "delimited" : known.plain ? "quoted" : null, safety ?? null);
    if (before) {
      this.narrow(text, safeText(before)!);
    }
  }

  /** `$x` in `str_replace([',', ' '], '', $x)`, with the safety of what was taken out of it. */
  private textBeforeRemoval(node: any): [any, TextSafety] | null {
    if (node?.kind !== "call" || !/^str_i?replace$/.test(describeCallee(node).lower)) {
      return null;
    }
    const [search, replacement, text] = callArguments(node);
    const removed = this.literalText(replacement) === "" ? this.fixedTexts(search) : null;
    return removed && [text, removed.map((piece) => literalTextSafety(piece + piece)).reduce(weakerSafety, "anywhere")];
  }

  /** The value of `checked` is described by `known` as well. */
  private narrowTo(checked: any, known: Value): void {
    for (const node of this.checkedExpressions(checked)) {
      const current = this.evaluate(node);
      const value = bothHold(current, known);
      if (value !== current) {
        this.describe(node, value);
      }
    }
  }

  /** Record what is known about the value of an expression on this path. */
  private describe(node: any, value: Value): void {
    const { name, root, steps } = this.storagePath(node);
    const keys = steps.map(({ key }) => key);
    if (name && !keys.includes(null) && !this.isAnswered(node)) {
      const base = this.evaluateRoot(root, name);
      if (!base.request || steps.length === 0) {
        // On other paths the variable keeps the value it has now.
        this.state.seed(name, base);
        this.state.refine(name, changeAt(base, keys as string[], () => value));
        return;
      }
    }
    const [{ part, left } = { part: node, left: 0 }] = this.keyedParts(node);
    const rest = keys.slice(keys.length - left);
    const [target, known] = left > 0 && !rest.includes(null)
      ? [part, changeAt(this.evaluate(part), rest as string[], () => value)] : [node, value];
    const twin = this.state.twinOf(this.factKey(target));
    if (twin) {
      this.state.refine(twin, known);
    } else if (this.isShort(target) && this.isRepeatable(target)) {
      this.state.setFact(this.factKey(target), known, this.variablesIn(target));
    }
  }

  /** `__get()` or `offsetGet()` gives this property or element: something else, maybe, once the object has changed. */
  private isAnswered(node: any): boolean {
    this.hasAnswers ??= /\bfunction\s{1,9}&?\s{0,9}(?:__get|offsetGet)\b/i.test(this.source);
    if (!this.hasAnswers || !isLookup(node)) {
      return false;
    }
    const { root, name, steps } = this.storagePath(node);
    let current = name ? this.evaluateRoot(root, name) : this.evaluate(root);
    return steps.some((step) => {
      const field = step.key === null ? undefined : current.fields?.get(step.key);
      if (!field || (current.object && field === REMOVED)) {
        if (this.magicMember(current, step)) {
          return true;
        }
        current = elementUnder(current, step);
      } else {
        current = fieldOf(current, step.key!);
      }
      return false;
    });
  }

  /** The parts of a path that end with a key in a variable (`$a[$i]` of `$a[$i]['x']`), longest first, with the number of steps after each. */
  private keyedParts(node: any): Array<{ part: any; left: number }> {
    const parts: Array<{ part: any; left: number }> = [];
    for (let part = node, left = 0; isLookup(part); part = part.what, left++) {
      if (this.isVariableKey(part) && this.isShort(part) && this.hasVariableKeys(part)) {
        parts.push({ part, left });
      }
    }
    return parts;
  }

  /** The source text of the node is short enough to work with. */
  private isShort(node: any): boolean {
    const { start, end } = node?.loc ?? {};
    return end?.offset - start?.offset <= MAX_REMEMBERED_TEXT;
  }

  private factKey(node: any): string {
    let key = this.keys.get(node);
    if (key === undefined) {
      key = this.text(node).replace(/\s+/g, "").replace(/"/g, "'");
      this.keys.set(node, key);
    }
    return key;
  }

  /** Names of the variables an expression mentions, as they are stored. */
  private variablesIn(node: any): ReadonlySet<string> {
    let names = this.mentioned.get(node);
    if (!names) {
      const text = this.text(node);
      const mentioned = [...text.matchAll(/(?:\b(\w+)::)?\$(\w+)/g)].map(([, owner, name]) => (
        owner ? this.staticName(owner, name) : "$" + name
      ));
      const globals = [...text.matchAll(/\$GLOBALS\s*\[\s*['"](\w+)['"]\s*\]/g)].map(([, name]) => this.globalName(name));
      names = new Set([
        ...mentioned, ...globals, ...(/\$[${]/.test(text) ? [ANY_VARIABLE] : []), ...(/\bfunc_get_args?\s*\(/i.test(text) ? [ARGUMENTS] : []),
        ...(/\bstrtok\s*\(/i.test(text) ? [TOKENS] : []),
        ...(/(?:\b(?:current|key|pos)|->\s*(?:valid|peek|top|bottom|get\w*current\w*))\s*\(/i.test(text) ? [POSITION] : []),
      ]);
      this.mentioned.set(node, names);
    }
    return names;
  }

  // ---------------------------------------------------------------------
  // Variables and assignment targets
  // ---------------------------------------------------------------------

  /** Name a variable or static property is stored under, or null. */
  private storageName(node: any): string | null {
    if (node?.kind === "variable") {
      const names = this.variableNames(node);
      return names?.length === 1 ? names[0] : null;
    }
    if (node?.kind === "staticlookup" && node.offset?.kind === "variable" && typeof node.offset.name === "string") {
      return this.staticName(node.what?.kind === "name" ? lastSegment(String(node.what.name)) : "self", node.offset.name);
    }
    return null;
  }

  /** The variables that `$name`, or `$$name` with a name from a known list, can be. */
  private variableNames({ name }: any): string[] | null {
    if (typeof name === "string") {
      return ["$" + name];
    }
    const names = constantsOf(this.evaluate(name))?.map((constant) => constant.slice(1)) ?? [];
    return names.length > 0 && names.every((text) => /^[A-Za-z_]\w*$/.test(text)) ? names.map((text) => "$" + text) : null;
  }

  private staticName(owner: string, name: string): string {
    const className = owner.toLowerCase();
    const isOwn = className === "self" || className === "static" || className === this.currentClass?.name;
    return `${isOwn ? "self" : className}::$${name}`;
  }

  /** Root and lookup steps of `$a['x']->y`. */
  private storagePath(node: any): { root: any; name: string | null; steps: PathStep[] } {
    const steps: PathStep[] = [];
    let root = node?.kind === "instance" ? node.what : node;
    while (isLookup(root)) {
      const key = this.lookupKey(root);
      if (key === null && root.offset) {
        const isProperty = isPropertyLookup(root);
        const keyValue = this.evaluate(root.offset);
        const known = keyValue.constant === "null" ? "" : fixedText(keyValue);
        steps.unshift(known === null
          ? { key, keyValue, isNamed: this.isForeignConstant(root.offset), isProperty }
          : { key: (isProperty ? "->" : "") + known });
      } else {
        steps.unshift({ key });
      }
      root = root.what;
    }
    const name = this.storageName(root);
    const variable = name === "$GLOBALS" && steps.length > 0 ? steps[0].key ?? fixedText(steps[0].keyValue!) : null;
    if (variable) {
      return { root, name: this.globalName(variable), steps: steps.slice(1) };
    }
    return { root, name, steps };
  }

  /** Key of one lookup step: `id` for `['id']`, `->name` for properties, null when dynamic. */
  private lookupKey(node: any): string | null {
    const off = node.offset;
    if (node.kind !== "offsetlookup") {
      return off?.kind === "identifier" && typeof off.name === "string" ? "->" + off.name : null;
    }
    if (off?.kind === "string" || off?.kind === "number") {
      return String(off.value);
    }
    return off?.kind === "identifier" && typeof off.name === "string" ? off.name : null;
  }

  /** Assign to a variable, element, property or list; `undefined` unsets the target. */
  private assignTo(target: any, value: Value | undefined): void {
    switch (target?.kind) {
      case "instance":
        this.assignTo(target.what, value);
        return;
      case "variable":
      case "staticlookup":
      case "offsetlookup":
      case "propertylookup":
      case "nullsafepropertylookup": {
        const { root, name, steps } = this.storagePath(target);
        if (!name) {
          if (root?.kind === "variable" && value) {
            this.assignByName(root, steps, value);
          }
          return;
        }
        const property = name === "$this" && steps.length === 1 ? steps[0].key : steps.length === 0 ? name : null;
        if (value && ((property && this.currentClass?.numeric.has(property)) || this.isNumberProperty(name, steps))) {
          value = asNumber(value);
        }
        if (steps.length === 0) {
          if (value) {
            this.state.set(name, withPath(value, name));
          } else {
            this.state.unset(name);
          }
          return;
        }
        const label = this.text(target) || name;
        const stored = value ? withPath(value, steps.every((s) => s.key !== null) ? label : name) : REMOVED;
        // `$a[$k]` is this value until one of the variables changes, whatever else `$a` holds.
        const known = this.keyedParts(target).map(({ part, left }) => ({
          part, value: left > 0 ? assignPath(this.evaluate(part), steps.slice(steps.length - left), stored) : value ? stored : NULL,
        }));
        const own = this.unread?.written && this.unread.depth === this.activeCalls.length
          ? known.find(({ part }) => this.factKey(part) === this.unread!.key) : undefined;
        if (own) {
          this.unread!.written!.push(value || this.factKey(target) !== this.unread!.key ? own.value : REMOVED);
        }
        const references = known.map(({ part }) => (value ? this.state.referenceTo(this.factKey(part)) : undefined));
        if (!value && steps.every(({ key }) => key !== null)) {
          this.state.release({ name, keys: steps.map(({ key }) => key!) });
        }
        this.state.set(name, own ? this.storedRoot(root, name) : assignPath(this.storedRoot(root, name), steps, stored), steps[0].key);
        this.updateHolder(name, steps);
        known.forEach((fact, i) => {
          if (references[i]) {
            this.state.set(references[i], fact.value);
          }
          this.state.setFact(this.factKey(fact.part), fact.value, this.variablesIn(fact.part), references[i]);
        });
        return;
      }
      case "list":
      case "array":
        this.assignList(target, value ?? UNKNOWN);
        return;
      default:
        return;
    }
  }

  /** The last step leads to a property that its class, which is in this file, declares as a number. */
  private isNumberProperty(name: string, steps: readonly PathStep[]): boolean {
    const property = steps[steps.length - 1];
    if (!property?.key?.startsWith("->")) {
      return false;
    }
    const holder = steps.slice(0, -1).reduce((v: Value | undefined, { key }) => (v && key !== null ? fieldOf(v, key) : undefined), this.state.get(name));
    return holder?.object ? this.classInfo(holder.object).numeric.has(property.key!) : false;
  }

  /** `$$name = ...` with one of several names, or with a name from outside, which can be any. */
  private assignByName(root: any, steps: readonly PathStep[], value: Value): void {
    if (hasInput(flat(this.evaluate(root.name)))) {
      if (hasInput(flat(value))) {
        this.state.taintAll(flat(value));
      }
      return;
    }
    for (const name of this.variableNames(root) ?? []) {
      const current = this.state.get(name);
      this.state.set(name, mergeValues(current, steps.length > 0 ? assignPath(current, steps, value) : withPath(value, name)));
    }
  }

  /** After a property was assigned: the object it belongs to has changed for the other variables as well. */
  private updateHolder(name: string, steps: readonly PathStep[]): void {
    let object: Value | null = null;
    let changed: string | null = null;
    let value = this.state.get(name);
    for (const { key, isProperty } of steps) {
      if (value?.handle && (isProperty || key?.startsWith("->"))) {
        [object, changed] = [value, key];
      }
      value = key !== null && value?.fields ? storedAt(value, key) : undefined;
    }
    if (object) {
      this.updateObject(object, changed);
    }
  }

  /** `$a[$i]`, or `$a[NAME]` with a constant of another file. */
  private isVariableKey(node: any): boolean {
    return node.kind === "offsetlookup"
      && ((node.offset?.kind === "variable" && typeof node.offset.name === "string") || this.isForeignConstant(node.offset));
  }

  /** An element like `$a[$i]['x']`, with at least one variable or constant and no append (`[]`) or other expression as key. */
  private hasVariableKeys(node: any): boolean {
    let found = false;
    for (let step = node; isLookup(step); step = step.what) {
      const isVariable = this.isVariableKey(step);
      if (!isVariable && this.lookupKey(step) === null) {
        return false;
      }
      found = found || isVariable;
    }
    return found;
  }

  private assignList(target: any, source: Value): void {
    let index = 0;
    for (const item of target.items ?? []) {
      if (!item || item.kind === "noop") {
        index++;
        continue;
      }
      const isEntry = item.kind === "entry";
      const key = isEntry && item.key ? this.literalText(item.key) : String(index++);
      this.assignTo(isEntry ? item.value : item, key === null ? elementOf(source) : fieldOf(source, key));
    }
  }

  /** Current value of the variable an element is assigned to (undefined when there is none). */
  private storedRoot(root: any, name: string): Value | undefined {
    const stored = this.state.get(name);
    if (stored !== undefined) {
      return stored;
    }
    if (name === "$this") {
      return OBJECT;
    }
    const origin = this.state.originOf(name);
    return SUPERGLOBALS[name.slice(1)] ? this.evaluateRoot(root, name) : origin.includes("::") ? this.sharedValue(origin) : undefined;
  }

  /** Value of a variable or static property. */
  private evaluateRoot(node: any, name: string): Value {
    return this.state.get(name) ?? this.initialValue(node, name);
  }

  /** What a superglobal, a static property or a variable of the script holds that the code has not assigned so far. */
  private sharedValue(name: string): Value | undefined {
    const isInternal = name.startsWith("constant::") || name.startsWith("static ") || name === TOKENS || name === POSITION;
    return isInternal ? undefined : this.initialValue(this.superglobals.get(name) ?? { kind: "variable", name: name.slice(1) }, name);
  }

  /** Value of a variable or static property before the code assigns it. */
  private initialValue(node: any, name: string): Value {
    if (name === "$this") {
      return OBJECT;
    }
    const plain = name.replace("global::", "");
    if (plain.includes("::")) {
      const [owner, property] = plain.split("::");
      const declared = this.classes.get(owner);
      const known = declared && this.classInfo(declared).statics.get("self::" + property);
      return known ? known : TABLE_PROPERTY_RE.test("->" + name.slice(name.indexOf("$") + 1)) ? TRUSTED : UNKNOWN;
    }
    const kind = plain === "$argv" ? "ARGV" : SUPERGLOBALS[plain.slice(1)];
    if (kind) {
      this.superglobals.set(name, this.superglobals.get(name) ?? node);
      return manyOf(this.sourceValue(kind, node, null));
    }
    return /^\$(?:request|req)$/i.test(plain) ? REQUEST_OBJECT : this.state.unassigned;
  }

  // ---------------------------------------------------------------------
  // Expression evaluation
  // ---------------------------------------------------------------------

  /** Value currently stored for an assignable expression (undefined when never assigned). */
  private evaluateStored(node: any): Value | undefined {
    const name = this.storageName(node);
    return name ? this.storedRoot(node, name) : this.evaluate(node);
  }

  private sourceValue(type: TaintSourceKind, node: any, key: string | null, name = this.text(node), risk = riskForSource(type, key)): Value {
    const loc = node?.loc?.start;
    return tainted([{
      type,
      variable: name || (node?.kind === "variable" ? "$" + node.name : type),
      line: loc?.line ?? 0,
      column: loc?.column ?? 0,
      risk,
      path: [],
    }]);
  }

  /** Dynamic part for an expression. */
  private dynPart(node: any, value: Value, direct: boolean, text?: string, via: string | null = null): DynPart {
    return { text: text ?? this.text(node), value: flat(value), node, direct, via, placeholder: null };
  }

  /** Parts contributed by an operand of a string composition. */
  private partsOf(node: any, given: Value, text?: string): readonly Part[] {
    const value = this.asText(given);
    if (!value.str) {
      return [this.dynPart(node, value, true, text)];
    }
    if (!this.isStorage(node)) {
      return value.str;
    }
    const via = text ?? this.text(node);
    return value.str.map((p) => (typeof p === "string" ? p : { ...p, direct: false, via: p.via ?? via }));
  }

  /**
   * Composition of an expression passed as SQL text, or null when nothing is
   * known about it. Input that is the whole text is one dynamic part.
   */
  stringParts(node: any): readonly Part[] | null {
    const value = this.asText(this.evaluate(node));
    if (value.fields || value.request) {
      return null;
    }
    return value.str || hasInput(value) ? this.partsOf(node, value) : null;
  }

  /** Current value of a variable given by name (`$id`), without a source node. */
  evaluateVariableName(name: string): Value {
    return flat(this.evaluate({ kind: "variable", name: name.replace(/^\$/, "") }));
  }

  /** Expressions that read a stored value (their string content is inlined). */
  isStorage(node: any): boolean {
    return isLookup(node) || this.storageName(node) !== null;
  }

  /** Text of an expression when it is fixed in the code. */
  private literalText(node: any): string | null {
    return fixedText(this.evaluate(node));
  }

  /** Text of a regular expression, which is often kept in a constant. */
  private patternText(node: any): string | null {
    return this.literalText(this.constantValue(node) ?? node);
  }

  /** Expression a constant of this file is defined with, or null. */
  private constantValue(node: any): any {
    return this.findConstant(node)?.value ?? null;
  }

  /** Declaration of a constant, and the class it is in, when they are in this file. */
  private findConstant(node: any): { value: any; owner: any } | null {
    if (node?.kind === "name" && typeof node.name === "string") {
      const value = this.constants.get(lastSegment(node.name));
      return value ? { value, owner: null } : null;
    }
    if (!isConstantLookup(node)) {
      return null;
    }
    const { what } = node;
    const isOwn = what?.kind !== "name" && (what?.kind !== "variable" || what.name === "this");
    return this.findMember(isOwn ? this.currentClass?.node : this.declaredClass(what), (owner) => {
      const value = this.constants.get(`${className(owner)}::${node.offset.name}`);
      return value && { value, owner };
    }, what?.kind === "parentreference");
  }

  /** Value of a constant of this file. It never changes, so it is worked out once. */
  private declaredConstant(node: any): Value | null {
    const constant = this.findConstant(node);
    if (!constant) {
      return null;
    }
    const known = this.constantValues.get(constant.value);
    if (known) {
      return known;
    }
    this.constantValues.set(constant.value, TRUSTED); // what one sees that refers to itself
    const owner = constant.owner && this.classInfo(constant.owner);
    const value = this.inFunction(null, null, owner, [], () => this.inState(new FlowState(null, this.clock), () => (
      constant.value.kind === "enumcase" ? this.enumCase(constant.value) : this.evaluate(constant.value)
    )));
    this.constantValues.set(constant.value, value);
    return value;
  }

  /** `FILTER_VALIDATE_INT` and the like, as the number PHP gives them: functions of the file pass it on. */
  private filterConstant(node: any): Value | null {
    const id = FILTER_IDS[lastSegment(String(node.name))];
    return id === undefined ? null : literal(String(id), true);
  }

  private isForeignConstant(node: any): boolean {
    return node?.kind === "name"
      ? !this.findConstant(node) && !this.state.get("constant::" + lastSegment(String(node.name)))
      : node?.kind === "staticlookup" && node.offset?.kind === "identifier" && !this.findConstant(node);
  }

  evaluate(node: any): Value {
    if (!node || typeof node !== "object") {
      return UNKNOWN;
    }
    if (++this.evaluations > MAX_EVALUATIONS) {
      return UNKNOWN;
    }
    if (this.activeCalls.length > 0) {
      this.callSteps++;
      this.documentSteps++;
    }
    const settled = this.settledValue(node);
    if (settled) {
      return settled;
    }
    if (!COMPOSED_KINDS.has(node.kind)) {
      return this.computeValue(node);
    }
    const { origin } = this.state;
    const cached = this.valueCache.get(node);
    if (cached && cached.state === origin && cached.time === origin.changed) {
      return cached.value;
    }
    const value = this.computeValue(node);
    this.remember(node, value);
    return value;
  }

  /** The expression has this value until the state changes. */
  private remember(node: any, value: Value): void {
    const { origin } = this.state;
    this.valueCache.set(node, { state: origin, time: origin.changed, value });
  }

  /** What is known about an element or a call apart from what its variables hold. */
  private knownValue(node: any): Value | undefined {
    const { state, unread } = this;
    if ((!state.knownExpressions && !unread) || !this.isShort(node)) {
      return undefined;
    }
    const key = this.factKey(node);
    return state.fact(key) ?? (unread?.key === key && unread.depth === this.activeCalls.length ? unread.value : undefined);
  }

  private computeValue(node: any): Value {
    const known = isLookup(node) || node.kind === "call" ? this.knownValue(node) : undefined;
    if (known) {
      return known;
    }
    if (this.isCondition(node)) {
      return this.conditionValue(node);
    }
    switch (node.kind) {
      case "string":
      case "nowdoc":
      case "number":
        return literal(String(node.value), node.kind === "number");
      case "boolean":
        return node.value ? TRUE : FALSE;
      case "nullkeyword":
        return NULL;
      case "magic":
        return CONSTANT;
      case "encapsed":
        return node.type === "shell" ? UNKNOWN : this.evaluateEncapsed(node);
      case "bin":
        return this.evaluateBin(node);
      case "retif":
        return this.evaluateChoice([true, false].map((outcome) => () => {
          this.applyGuards(node.test, outcome);
          return outcome ? node.trueExpr ?? node.test : node.falseExpr;
        }));
      case "match": {
        const paths: Array<{ value: Value; path: FlowState }> = [];
        this.forEachMatchArm(node, (arm, path) => {
          if (!path.dead) {
            paths.push({ value: this.evaluate(arm.body), path });
          }
        });
        return joinChoices(paths);
      }
      case "cast":
        return this.evaluateCast(node);
      case "unary":
        return node.type === "~" ? this.bitwise([node.what]) : asNumber(node.type === "-" ? NUMERIC : this.evaluate(node.what));
      case "pre":
      case "post":
        return this.countedValue(node);
      case "variable":
        return this.variableNames(node)?.map((name) => this.evaluateRoot(node, name)).reduce(mergeAlternatives) ?? UNKNOWN;
      case "offsetlookup":
      case "propertylookup":
      case "nullsafepropertylookup":
        return this.evaluateLookup(node);
      case "staticlookup": {
        const name = this.storageName(node);
        if (name || node.offset?.kind !== "identifier") {
          return name ? this.evaluateRoot(node, name) : UNKNOWN;
        }
        const isClass = node.offset.name === "class" && node.what?.kind === "name";
        return isClass ? { ...TRUSTED, constant: "=" + String(node.what.name) } : this.declaredConstant(node) ?? TRUSTED;
      }
      case "name":
        return this.state.get("constant::" + lastSegment(String(node.name))) ?? this.declaredConstant(node) ?? this.filterConstant(node) ?? TRUSTED;
      case "call":
        return isCallableSyntax(node) ? this.callableValue(node) : this.evaluateCall(node);
      case "new":
        return this.evaluateNew(node);
      case "array":
        return this.evaluateArray(node);
      case "assign":
        return this.assignedValue(node);
      case "silent":
        return this.evaluate(node.expr);
      case "clone":
        return this.evaluateClone(node.what);
      case "instance":
        return { ...this.evaluate(node.what), object: node.classOf(), kinds: UNKNOWN.kinds };
      case "closure":
      case "arrowfunc":
        return { ...UNKNOWN, fns: [{ node, scope: this.closureScope(node), home: this.state.root, owner: this.currentClass, self: null }] };
      case "throw":
      case "exit":
        return NEVER;
      case "value":
        return node.value;
      default:
        return UNKNOWN;
    }
  }

  /** `clone $object`, or, since PHP 8.5, `clone($object, ['id' => 5])`. */
  private evaluateClone(what: any): Value {
    const [object, properties] = what?.kind === "call" && !what.what ? callArguments(what) : [what];
    const original = this.evaluate(object);
    const copy = original.handle ? this.newObject(original) : original;
    if (!properties) {
      return copy;
    }
    const values = this.evaluate(properties);
    return (listed(values) ?? [[null, elementOf(values)] as const]).reduce(
      (changed, [key, value]) => assignPath(changed, [{ key: key === null ? null : "->" + key, isProperty: true }], value), copy
    );
  }

  /** Value of an expression that is one of several; each function guards its path and returns the expression. */
  private evaluateChoice(choices: ReadonlyArray<() => any>): Value {
    const paths = choices.flatMap((choose) => {
      const path = this.state.fork();
      return this.inState(path, () => {
        const node = choose();
        return path.dead ? [] : [{ value: this.evaluate(node), path }];
      });
    });
    return joinChoices(paths);
  }

  /** Value after `++` or `--`, which leave text that is not a number (almost) as it is. */
  private countedValue({ type, what }: any): Value {
    const v = this.evaluate(what);
    if (anyInput(flat(v)).length > 0) {
      return flat(v);
    }
    // A counter that has been counted up is not 0. False stays false.
    const counted = type === "+" ? { ...NUMERIC, truth: true } : NUMERIC;
    return v.isBoolean ? mergeAlternatives(v, counted) : counted;
  }

  private evaluateCast(node: any): Value {
    const type = String(node.type ?? "").toLowerCase();
    const operand = node.expr ?? node.what;
    if (type.startsWith("bool")) {
      return this.conditionValue(operand);
    }
    if (type === "object" || type === "array") {
      const value = this.evaluate(operand);
      const isScalar = !value.fields && value.constant !== null;
      return type === "object" ? converted(value, true)
        : isScalar ? arrayOf(value.constant === "null" ? [] : [{ key: null, value }]) : manyOf(converted(value, false));
    }
    if (NUMERIC_TYPES.has(type) || type === "real") {
      return asNumber(this.evaluate(operand));
    }
    return this.asText(this.evaluate(operand));
  }

  private evaluateEncapsed(node: any): Value {
    const parts: Part[] = [];
    for (const piece of node.value ?? []) {
      const expr = piece?.kind === "encapsedpart" ? piece.expression : piece;
      if (expr?.kind === "string") {
        pushPart(parts, String(expr.value));
      } else if (expr) {
        const text = this.text(piece?.kind === "encapsedpart" ? piece : expr);
        for (const p of this.partsOf(expr, this.evaluate(expr), text)) {
          pushPart(parts, p);
        }
      }
    }
    return stringValue(parts);
  }

  private evaluateBin(node: any): Value {
    switch (node.type) {
      case ".": {
        const parts: Part[] = [];
        for (const operand of joinedOperands(node)) {
          for (const p of this.partsOf(operand, this.evaluate(operand))) {
            pushPart(parts, p);
          }
        }
        return stringValue(parts);
      }
      case "??":
        return this.evaluateChoice([
          () => {
            this.applyTest(node.left, isSet, true);
            return node.left;
          },
          () => {
            this.applyTest(node.left, isSet, false);
            return node.right;
          },
        ]);
      case "+":
        return this.addition(node.left, node.right);
      case "|>":
        return this.callCallable(node.right, [this.evaluate(node.left)]);
      case "-":
      case "*":
      case "/":
      case "%":
      case "**":
      case "<<":
      case ">>":
        return NUMERIC;
      case "&":
      case "|":
      case "^":
        return this.bitwise([node.left, node.right]);
      default:
        return CONSTANT;
    }
  }

  /** `&`, `|`, `^` and `~` combine numbers, but the characters of the operands when all of these are strings. */
  private bitwise(operands: readonly any[]): Value {
    const values = operands.map((operand) => this.evaluate(operand));
    const areStrings = values.every((v) => anyInput(flat(v)).length > 0 || (v.str !== null && !flat(v).numeric));
    return areStrings ? transformed(values.map(flat).reduce(joinFlat)) : NUMERIC;
  }

  /** `+` adds numbers, and joins arrays (the left one wins). PHP takes nothing but another array together with one. */
  private addition(left: any, right: any): Value {
    const [a, b] = [this.evaluate(left), this.evaluate(right)];
    return isArray(a) || isArray(b) ? addArrays(a, b) : NUMERIC;
  }

  private evaluateArray(node: any): Value {
    const items: ArrayItem[] = [];
    for (const item of node.items ?? []) {
      if (!item || item.kind === "noop") {
        continue;
      }
      const isEntry = item.kind === "entry";
      const value = this.evaluate(isEntry ? item.value : item.kind === "variadic" ? item.what : item);
      if (item.kind === "variadic" || (isEntry && item.unpack)) {
        items.push({ key: null, value, isSpread: true });
        continue;
      }
      const keyValue = isEntry && item.key ? this.evaluate(item.key) : null;
      const key = keyValue && fixedText(keyValue);
      items.push(keyValue && key === null ? { key: null, keyValue, isNamed: this.isForeignConstant(item.key), value } : { key, value });
    }
    return arrayOf(items);
  }

  private isWpdb(node: any): boolean {
    return (node?.kind === "variable" && node.name === "wpdb") || (isLookup(node) && /^(?:->)?wpdb$/.test(this.lookupKey(node) ?? ""));
  }

  private evaluateLookup(node: any): Value {
    // $wpdb->posts, $this->wpdb->prefix: table names and values WordPress sets.
    if (isPropertyLookup(node) && this.isWpdb(node.what)) {
      return TRUSTED;
    }
    const { root, name, steps } = this.storagePath(node);
    let current = name ? this.evaluateRoot(root, name) : this.evaluate(root);
    if (steps.length === 0) {
      return current;
    }
    let first = 0;
    for (let part = node.what, left = 1; first === 0 && isLookup(part) && left < steps.length; part = part.what, left++) {
      const known = this.knownValue(part);
      if (known) {
        [current, first] = [known, steps.length - left];
      }
    }
    for (const [i, step] of steps.entries()) {
      if (i < first) {
        continue;
      }
      const { key } = step;
      if (key !== null && current.fields?.has(key) && !(current.object && current.fields.get(key) === REMOVED)) {
        current = fieldOf(current, key);
      } else if (current.request) {
        // $request->name (magic input property), $request->query / ->cookies bags, $request['id'].
        const bag = key === "->cookies" ? "COOKIE" : key === "->headers" || key === "->server" ? "SERVER" : key === "->files" ? "FILES" : "REQUEST";
        return this.sourceValue(bag, node, bag === "SERVER" ? "HTTP_" : null);
      } else if (i === 0 && name === "$this" && key === "->params" && REQUEST_PARAMS.has(steps[1]?.key ?? "")
        && (!this.currentClass || isController(this.currentClass.node))) {
        return this.sourceValue("REQUEST", node, null); // $this->params['url'] of CakePHP 1 and 2
      } else if (key === "->request" || key === "->_request" || (key === "->input" && i === 0)) {
        // $this->request, $app->request; $this->input is the request of CodeIgniter 3.
        current = REQUEST_OBJECT;
      } else if (name === "$this" && steps.length === 1 && key !== null && TABLE_PROPERTY_RE.test(key)) {
        // $this->table, $this->tableName, $this->prefix: identifiers configured by the class.
        return TRUSTED;
      } else {
        current = this.magicMember(current, step) ?? elementUnder(current, step);
      }
    }
    const kind = name ? SUPERGLOBALS[name.slice(1)] : undefined;
    if (kind === "SERVER" && NUMERIC_SERVER_KEYS.has(steps[0].key ?? "") && this.isUntouchedInput(current)) {
      return NUMERIC;
    }
    const last = steps[steps.length - 1].key;
    const isUntouched = this.isUntouchedInput(current);
    if ((last === "size" || last === "error") && !current.fields && current.taint.some(({ variable }) => /^\$_FILES\b[^(]*$/.test(variable))) {
      return NUMERIC; // PHP counts the bytes itself
    }
    if (kind && isUntouched) {
      const { truth, constant, not, cases } = current;
      const isMadeByPhp = kind === "FILES" && steps.some(({ key }) => key === "tmp_name");
      return { ...this.sourceValue(kind, node, isMadeByPhp ? "tmp_name" : steps[0].key), truth, constant, not, cases };
    }
    // WordPress objects have integer ids in ->ID.
    return last === "->ID" && !hasInput(flat(current)) ? NUMERIC : current;
  }

  /** The element of a superglobal still holds what the client sent. */
  private isUntouchedInput({ fields, taint: [source] }: Value): boolean {
    return !fields && source !== undefined && source.path.length === 0 && /^\$(?:_\w+|GLOBALS|HTTP_\w+)(?:\[[^[\]]*\])*$/.test(source.variable);
  }

  // ---------------------------------------------------------------------
  // Calls
  // ---------------------------------------------------------------------

  private evaluateCall(call: any): Value {
    const [node, ...others] = this.variants(call);
    if (others.length > 0) {
      return [node, ...others].map((variant) => this.evaluateCall(variant)).reduce(mergeAlternatives);
    }
    const callee = describeCallee(node);
    const args = this.argumentsIn(node);
    if (callee.kind === "function" || callee.kind === "dynamic") {
      return this.evaluateFunctionCall(node, callee, args);
    }
    return this.evaluateMethodCall(node, callee, args);
  }

  /** Facts that hold for all arguments together. */
  private joinArguments(args: any[]): Value {
    return args.length > 0 ? args.map((arg) => flat(this.evaluate(arg))).reduce(joinFlat) : TRUSTED;
  }

  /** What a function returns that puts pieces of its arguments together. */
  private mixture(args: any[], keepsPlain = true): Value {
    const isPlain = keepsPlain && !args.some((arg) => bringsBreakers(this.evaluate(arg)));
    return (isPlain ? rearranged : transformed)(this.joinArguments(args));
  }

  private inputConstant(node: any): TaintSourceKind | null {
    return node?.kind === "name" && typeof node.name === "string" ? INPUT_CONSTANTS[lastSegment(node.name)] ?? null : null;
  }

  /** Names of the constants in `A | B`, or of the filter that a variable holds. */
  private constantNames(node: any): string[] {
    if (node?.kind === "name" && typeof node.name === "string") {
      return [lastSegment(node.name)];
    }
    if (node?.kind === "bin") {
      return [...this.constantNames(node.left), ...this.constantNames(node.right)];
    }
    const filter = node ? FILTER_NAMES.get(this.literalText(node) ?? "") : undefined;
    return filter ? [filter] : [];
  }

  /** Result of filter_var($value, $filter, $options); `other` when the filter proves nothing. */
  private filterResult(args: any[], other: Value): Value {
    const names = this.constantNames(args[1]);
    if (names.some((n) => NUMERIC_FILTERS.has(n))) {
      return NUMERIC;
    }
    const isHostname = names.includes("FILTER_VALIDATE_DOMAIN") && this.constantNames(args[2]).includes("FILTER_FLAG_HOSTNAME");
    if (isHostname || names.some((n) => CLEAN_FILTERS.has(n))) {
      return CLEAN;
    }
    if (names.some((n) => SIGNED_FILTERS.has(n))) {
      return restricted(other, SIGNED);
    }
    if (names.includes("FILTER_SANITIZE_ENCODED")) {
      return restricted(other, DELIMITED);
    }
    if (names.includes("FILTER_SANITIZE_EMAIL")) {
      // Takes backslashes out, but no single quotes.
      return transformed(other);
    }
    if (names.some((n) => ESCAPING_FILTERS.has(n))) {
      return escapedValue(args[0] ? this.evaluate(args[0]) : other);
    }
    if (names.includes("FILTER_VALIDATE_REGEXP") && args[2]) {
      const options = this.evaluate(args[2]);
      const pattern = fixedText(fieldOf(options, "regexp")) ?? fixedText(fieldOf(fieldOf(options, "options"), "regexp"));
      const known = pattern === null ? null : safeText(matchedTextSafety(pattern));
      return known ? restricted(other, known) : other;
    }
    return other;
  }

  /** The array that filter_input_array() makes of `source`: one filter for all of it, or one for each of the keys it keeps. */
  private filteredArray(definition: any, source: Value): Value {
    const filters = definition ? this.evaluate(definition) : UNKNOWN;
    if (!filters.fields) {
      return definition ? listOf(this.filterResult([null, definition], elementOf(source)), keysOf(source)) : source;
    }
    const entries = listed(filters);
    return !entries ? source : arrayOf(entries.map(([key, filter]) => {
      const options = valueNode(filter);
      const value = this.filterResult([null, filter.fields ? valueNode(fieldOf(filter, "filter")) : options, options], elementUnder(source, { key }));
      return { key, value };
    }));
  }

  /** The array with the fields of `source` that Laravel rules (`['id' => 'required|integer']`) name, or null when they are not known. */
  private validatedFields(rules: any, source: Value): Value | null {
    const entries = listed(this.evaluate(rules));
    if (!entries || entries.length === 0) {
      return null;
    }
    const input = source.request ? this.sourceValue("REQUEST", rules, null) : source;
    const passed = (rule: Value, value: Value): Value => {
      const texts = rule.fields ? elementsOf(rule).map(fixedText) : fixedText(rule)?.split("|") ?? [];
      const known = validatedBy(texts.filter((text): text is string => text !== null));
      const safe = known === "number" ? NUMERIC : safeText(known);
      return safe ? restricted(value, safe) : value;
    };
    const known = new Map(entries);
    return arrayOf(entries.filter(([name]) => /^[^.*]+$/.test(name)).map(([name, rule]) => {
      const { taint: [found] } = input;
      const value = found ? tainted([{ ...found, variable: source.request ? `input('${name}')` : found.variable }]) : elementUnder(input, { key: name });
      const element = known.get(name + ".*");
      return { key: name, value: element ? listOf(passed(element, value)) : passed(rule, value) };
    }));
  }

  /** Result of a function that returns `found`, or false when `check` does not hold for the arguments. */
  private foundOrFalse(found: Value, check: () => void): Value {
    const path = this.state.fork();
    this.inState(path, check);
    const known = path.changes();
    const value = { ...found, not: [...found.not, FALSE.constant!] };
    return known.size > 0 ? { ...found, cases: [{ value, known }, { value: FALSE, known: new Map() }] } : found;
  }

  /** Result of array_diff(): `rest`, or an empty array, which says something about the arguments. */
  private differenceOf(call: any, rest: Value): Value {
    const path = this.state.fork();
    this.inState(path, () => this.applyNoDifference(call));
    const known = path.changes();
    return known.size > 0 ? { ...rest, cases: [{ value: { ...rest, truth: true }, known: new Map() }, { value: EMPTY_ARRAY, known }] } : rest;
  }

  private evaluateFunctionCall(node: any, callee: CalleeInfo, args: any[]): Value {
    const name = callee.lower;
    const target = this.resolveCall(node, callee);
    if (ESCAPE_FUNCTIONS.has(name)) {
      const escaped = this.escapedByName(node, target, args);
      if (escaped) {
        return escaped;
      }
    }
    if (QUOTE_FUNCTIONS.has(name)) {
      return quotedValue(this.joinArguments(args));
    }
    if (target) {
      return this.callOutcome(node, target).value;
    }
    if (callee.kind === "dynamic") {
      return this.callCallable(node.what, args.map((arg) => this.evaluate(arg)));
    }
    if (name === "number_format" && hasInput(this.joinArguments(args.slice(2)))) {
      return transformed(this.joinArguments(args));
    }
    const subject = ELEMENTWISE_FUNCTIONS[name];
    const list = subject !== undefined && args[subject] ? this.evaluate(args[subject]) : UNKNOWN;
    if (list.fields && !list.object) {
      const change = (value: Value): Value => this.evaluateFunctionCall(node, callee, args.map((arg, i) => (i === subject ? valueNode(flat(value)) : arg)));
      return mapped(list, change) ?? likeList(list, listOf(change(elementOf(list)), keysOf(list)));
    }
    const first = args[0] ? this.evaluate(args[0]) : UNKNOWN;
    switch (name) {
      case "count":
      case "sizeof":
        return sizeOf(first, negated(isTrue));
      case "strlen":
      case "mb_strlen":
        return sizeOf(first, isEmptyText);
      case "boolval":
        return this.conditionValue(args[0]);
      case "intval":
      case "floatval":
      case "doubleval":
      case "absint":
        return asNumber(first);
      default:
        break;
    }
    if (NUMERIC_FUNCTIONS.has(name) || name.startsWith("is_") || name.startsWith("ctype_")) {
      return NUMERIC;
    }
    if (CLEAN_FUNCTIONS.has(name)) {
      if (BINARY_FLAG[name] !== undefined && this.evaluate(args[BINARY_FLAG[name]]).truth === true) {
        return decoded(this.joinArguments(args));
      }
      return VISIBLE_ARGUMENT_FUNCTIONS.has(name) && hasInput(flat(first)) ? transformed(this.joinArguments(args)) : CLEAN;
    }
    if (HYPHENATED_FUNCTIONS.has(name)) {
      return restricted(flat(first), SIGNED);
    }
    if (DELIMITED_FUNCTIONS.has(name)) {
      return restricted(this.joinArguments(args), DELIMITED);
    }
    if (name in TRIM_FUNCTIONS) {
      return this.evaluateTrim(asString(first), args[1], TRIM_FUNCTIONS[name]);
    }
    if (name in CASE_FUNCTIONS) {
      const text = asString(first);
      return text.str && !(name === "ucwords" && args[1])
        ? stringValue(text.str.map((p, i) => (typeof p === "string" ? CASE_FUNCTIONS[name](p, i === 0) : p)))
        : flat(text);
    }
    if (ESCAPING_NEUTRAL_FUNCTIONS.has(name)) {
      return flat(first);
    }
    if (SOME_ELEMENTS_FUNCTIONS.has(name)) {
      const rest = thinned(first, () => false);
      return DIFFERENCE_FUNCTIONS.has(name) ? this.differenceOf(node, rest) : rest;
    }
    if (name in END_FUNCTIONS) {
      return takeEnd(first, END_FUNCTIONS[name] === "first").taken;
    }
    if (ELEMENT_FUNCTIONS.has(name)) {
      return elementOf(first);
    }
    if (name === "collect" && args.length < 2) {
      const list = args[0] ? this.evaluate(args[0]) : EMPTY_ARRAY;
      if (list.fields) {
        return list;
      }
    }
    if (name === "array_search") {
      return this.checkOfNothing("in_array", args) === false ? FALSE
        : this.foundOrFalse(keysOf(this.evaluate(args[1])), () => this.applyListGuard(args));
    }
    if (KEY_FUNCTIONS[name] !== undefined) {
      return keysOf(this.evaluate(args[KEY_FUNCTIONS[name]]));
    }
    if (name === "preg_replace_callback") {
      const written = this.callCallable(args[1], [rearranged(this.evaluate(args[2]))]);
      if (isFixedText(written)) {
        return this.evaluatePregReplace([args[0], valueNode(written), args[2], args[3]]);
      }
    }
    if (name === "sscanf" && args.length === 2) {
      return arrayOf(this.scannedValues(args).map((value) => ({ key: null, value })));
    }
    if (first.fields && SPLITTING_FUNCTIONS.has(name)) {
      return gapless(listOf(name === "array_chunk" ? listOf(elementOf(first), args[2] ? keysOf(first) : undefined) : this.mixture(args.slice(0, 1))));
    }
    if (SPLITTING_FUNCTIONS.has(name)) {
      return gapless(listOf(this.mixture(args.slice(0, 1))));
    }
    if (KEY_WRITING_FUNCTIONS.has(name) && first.fields) {
      return transformed(joinFlat(flat(first), flat(keysOf(first))));
    }
    if (name === "strtok" && args.length === 1) {
      return this.state.get(TOKENS) ?? UNKNOWN;
    }
    if (PASS_THROUGH_FUNCTIONS.has(name)) {
      const isDecoding = DECODING_FUNCTIONS.has(name) && (!flat(first).numeric || NUMBER_DECODING_FUNCTIONS.has(name));
      const texts = CUTTING_FUNCTIONS.has(name) ? args.slice(0, 1) : args;
      const result = isDecoding ? decoded(this.joinArguments(args)) : this.mixture(texts, !REWRITING_FUNCTIONS.has(name));
      return isArray(first) && !first.fields ? manyOf(result) : result;
    }
    const result = this.evaluateArrayFunction(name, args, first)
      ?? this.evaluateStringFunction(name, args, first)
      ?? this.evaluateInputFunction(node, name, args)
      ?? (TABLE_FUNCTION_RE.test(callee.name) && !hasInput(this.joinArguments(args)) ? TRUSTED : UNKNOWN);
    return LIST_FUNCTIONS.has(name) ? gapless(manyOf(result)) : ARRAY_FUNCTION_RE.test(name) ? manyOf(result) : result;
  }

  /**
   * Result of a function named like an escaping function, or null when its code is
   * in this file and shows that it is something else. Code that cannot be judged is
   * taken at its name, unless it puts backslashes before quotes only: after `\` the
   * one it adds has no effect.
   */
  private escapedByName(node: any, target: Target | null, args: any[]): Value | null {
    if (target) {
      const code = this.text(target.node);
      const result = flat(this.callOutcome(node, target).value);
      if (!hasInput(result) || result.escaped || !/\b(?:str_i?replace|strtr|preg_replace\w*|addcslashes)\s*\(/i.test(code)) {
        return null;
      }
      if (!/\\{4}|addcslashes/.test(code)) {
        return null;
      }
    }
    const { kind, lower, className: owner } = describeCallee(node);
    const isSqlite = kind === "static" ? owner.toLowerCase() === "sqlite3" : lower === "escapestring" && /\bnew\s+\\?SQLite3\b/i.test(this.source);
    const limit = (BACKSLASH_ESCAPES.has(lower) ? NOT_IN_STANDARD_SQL : 0) | (isSqlite || SINGLE_QUOTE_ESCAPES.has(lower) ? NOT_IN_DOUBLE_QUOTES : 0);
    return escapedValue(this.joinArguments(args), target ? 0 : limit);
  }

  private evaluateInputFunction(node: any, name: string, args: any[]): Value | null {
    switch (name) {
      case "getenv":
        return this.sourceValue("GETENV", node, null);
      case "getallheaders":
      case "apache_request_headers":
        return this.sourceValue("SERVER", node, "HTTP_");
      case "readline":
      case "getopt":
        return this.sourceValue("ARGV", node, null);
      case "filter_input":
        return this.filterResult([null, args[2], args[3]],
          this.sourceValue(this.inputConstant(args[0]) ?? "REQUEST", node, this.literalText(args[1])));
      case "filter_input_array":
        return this.filteredArray(args[1], this.sourceValue(this.inputConstant(args[0]) ?? "REQUEST", node, null));
      case "filter_var_array":
        return this.filteredArray(args[1], this.evaluate(args[0]));
      case "request":
        return args.length === 0 ? REQUEST_OBJECT : this.sourceValue("REQUEST", node, null);
      case "service":
      case "single_service":
        return /^(?:incoming)?request$/i.test(this.literalText(args[0]) ?? "") ? REQUEST_OBJECT : null;
      case "get_query_var":
      case "uri_string":
        return this.sourceValue("REQUEST", node, null);
      case "request_var":
        return this.typedAsDefault(node, args[1]);
      case "required_param":
      case "optional_param": {
        // Moodle: the last argument names the filter.
        const filters = this.constantNames(args[args.length - 1]);
        const source = this.sourceValue("REQUEST", node, null);
        return filters.some((filter) => SAFE_PARAMETER_TYPE_RE.test(filter)) ? NUMERIC
          : filters.some((filter) => HYPHENATED_PARAMETER_TYPE_RE.test(filter)) ? restricted(source, SIGNED) : source;
      }
      case "func_get_args":
        return this.state.get(ARGUMENTS) ?? null;
      case "func_get_arg": {
        const position = this.wholeNumber(args[0]);
        const list = this.state.get(ARGUMENTS);
        return list && position !== null ? elementUnder(list, { key: String(position) }) : null;
      }
      default:
        break;
    }
    if (FILE_FUNCTIONS.has(name) && args[0]) {
      const content = this.contentOf(node, args[0]);
      return ["file", "gzfile"].includes(name) ? listOf(content) : content;
    }
    if (STREAM_FUNCTIONS.has(name) && args[0]) {
      const isTerminal = args[0].kind === "name" && lastSegment(String(args[0].name)) === "STDIN";
      const content = isTerminal ? this.sourceValue("ARGV", node, null) : transformed(this.evaluate(args[0]));
      return ["fgetcsv", "fscanf"].includes(name) ? listOf(content) : content;
    }
    return null;
  }

  /** What is in a file, as text: input when the client sent the file, or chose which one is read. */
  private contentOf(node: any, path: any): Value {
    const stream = this.literalText(path)?.toLowerCase();
    if (stream === "php://input" || stream === "php://stdin") {
      return this.sourceValue(stream === "php://input" ? "INPUT_STREAM" : "ARGV", node, null);
    }
    const value = this.evaluate(path);
    return uploadsIn(value).length > 0 || isChosenByClient(value) ? this.sourceValue("INPUT_STREAM", node, null) : UNKNOWN;
  }

  private evaluateArrayFunction(name: string, args: any[], first: Value): Value | null {
    switch (name) {
      case "array_map": {
        if (args[0]?.kind === "nullkeyword") {
          return transformed(this.joinArguments(args.slice(1)));
        }
        const lists = args.slice(1).map((arg) => this.evaluate(arg));
        const result = lists.length === 1 ? mapped(lists[0], (value) => this.callCallable(args[0], [value])) : null;
        const all = result ?? listOf(this.callCallable(args[0], lists.map(elementOf)), keysOf(lists[0] ?? UNKNOWN));
        return lists.length > 1 ? gapless(all) : likeList(lists[0] ?? UNKNOWN, all);
      }
      case "map_deep": {
        const change = (value: Value): Value => this.callCallable(args[1], [flat(value)]);
        return mapped(first, change) ?? change(first);
      }
      case "call_user_func":
        return this.callCallable(args[0], args.slice(1).map((arg) => this.evaluate(arg)));
      case "call_user_func_array":
        return this.callCallable(args[0], elementsOf(this.evaluate(args[1])));
      case "array_filter":
        return args[1] ? this.evaluateArrayFilter(args, first) : thinned(first, ({ truth }) => truth === true);
      case "preg_grep": {
        const pattern = this.patternText(args[0]);
        const isInverted = args[2] !== undefined && this.evaluate(args[2]).constant !== "=0";
        const known = pattern === null ? null : safeText((isInverted ? unmatchedTextSafety : matchedTextSafety)(pattern));
        const list = thinned(this.evaluate(args[1]), () => false);
        return known ? withElements(list, restricted(elementOf(list), known), null) : list;
      }
      case "preg_split": {
        const pattern = this.patternText(args[0]);
        const isWhole = isEverywhere(args[2]) || this.literalText(args[2]) === "0";
        const known = pattern === null || !isWhole ? null : safeText(unmatchedTextSafety(pattern));
        return listOf(known ? restricted(this.evaluate(args[1]), known) : this.mixture(args.slice(1)));
      }
      case "array_unique":
        return thinned(first, (_, position) => position === 0);
      case "each":
        // Gone in PHP 8, but `while (list($key, $value) = each($_POST))` is common in older code.
        return [["0", keysOf(first)], ["1", elementOf(first)], ["key", keysOf(first)], ["value", elementOf(first)]].reduce(
          (pair, [key, value]) => assignPath(pair, [{ key: key as string }], value as Value), EMPTY_ARRAY
        );
      case "array_count_values":
        return listOf(NUMERIC, asKey(elementOf(first)));
      case "str_word_count":
        return args[1] ? listOf(this.mixture(args.slice(0, 1))) : NUMERIC;
      case "array_merge_recursive":
      case "array_replace_recursive":
      case "array_change_key_case":
        return listOf(this.mixture(args), args.map((arg) => keysOf(this.evaluate(arg))).reduce((a, b) => mergeValues(a, b)!, TRUSTED));
      case "array_values":
        return renumbered(first, "all");
      case "array_reverse":
        return reversed(first, args[1] !== undefined && this.evaluate(args[1]).truth !== false);
      case "array_reduce":
        return this.callCallable(args[1], [this.evaluate(args[2]), elementOf(first)]);
      case "array_merge":
      case "array_replace": {
        const arrays = args.map((arg) => this.evaluate(arg));
        return name === "array_merge" ? arrays.reduce((a: Value, b) => mergeArrays(a, b), EMPTY_ARRAY) : arrays.reduce((a, b) => mergeArrays(a, b, "none"));
      }
      case "wp_parse_args":
        return mergeArrays(this.evaluate(args[1]), first);
      case "get_object_vars":
        return converted(first, false);
      case "array_slice":
      case "array_splice":
        return sliceOf(first, this.rangeOf(args), name === "array_slice" && args[3] !== undefined && this.evaluate(args[3]).truth !== false);
      case "array_column": {
        const row = elementOf(first);
        const column = (node: any): Value => {
          const key = this.literalText(node);
          return key === null ? flat(row) : fieldOf(row, mayBeObject(row) ? "->" + key : key);
        };
        return args[2] ? listOf(column(args[1]), asKey(column(args[2]))) : gapless(listOf(column(args[1])));
      }
      case "array_pad":
        return padded(first, this.wholeNumber(args[1]), this.evaluate(args[2])) ?? listOf(this.mixture(args, true), keysOf(first));
      case "array_keys":
        return (args.length === 1 ? keyList(first) : null) ?? listOf(keysOf(first));
      case "array_flip":
        return keyedBy(first, (_, key) => literal(key, isIndex(key))) ?? listOf(keysOf(first), asKey(elementOf(first)));
      case "array_combine":
        return combined(first, this.evaluate(args[1])) ?? listOf(elementOf(this.evaluate(args[1])), asKey(elementOf(first)));
      case "array_fill_keys": {
        const value = this.evaluate(args[1]);
        return keyedBy(first, () => value) ?? listOf(value, asKey(elementOf(first)));
      }
      case "array_fill":
        return listOf(this.evaluate(args[2]));
      case "array_intersect":
      case "array_intersect_assoc":
      case "array_uintersect": {
        const allowed = args.slice(1).map((arg) => flat(elementOf(this.evaluate(arg)))).find((v) => !hasInput(v));
        return allowed && !(allowed === UNKNOWN && isSafeAnywhere(flat(first))) ? listOf(allowed, keysOf(first)) : first;
      }
      case "array_intersect_key": {
        const allowed = args.slice(1).map((arg) => keysOf(this.evaluate(arg))).find((v) => !hasInput(v));
        return listOf(elementOf(first), allowed ?? keysOf(first));
      }
      case "compact":
        return args.reduce((array: Value, arg: any) => {
          const variable = this.literalText(arg);
          return variable === null ? array : assignPath(array, [{ key: variable }], this.state.get("$" + variable) ?? UNKNOWN);
        }, EMPTY_ARRAY);
      case "max":
      case "min":
        return args.length === 1 ? flat(elementOf(first)) : this.joinArguments(args);
      default:
        return null;
    }
  }

  private evaluateArrayFilter([, callback, mode]: any[], list: Value): Value {
    const modes = this.constantNames(mode);
    /** `value` when the callback, called with it at this position, returns true. */
    const check = (value: Value, position: number): Value => {
      const target = this.callableTarget(callback);
      if (target) {
        const { value: result, scope, parameters } = this.invoke(target, position === 0 ? [value] : [UNKNOWN, value], this.state.get("$this"));
        const name = parameterName(target.node.arguments?.[position]);
        if (!scope || !name || scope.version(name) !== parameters.get(name)?.version) {
          return value;
        }
        const passing = result.cases?.filter((c) => c.value.truth !== false) ?? [];
        const known = passing.length > 0 ? scope.valueIn(commonKnowledge(passing), name) : undefined;
        return bothHold(value, known ?? scope.get(name) ?? value);
      }
      const call = this.callOfCallable(callback, []);
      if (!call) {
        return value;
      }
      const scope = new FlowState(null, this.clock);
      scope.set("$item", value);
      this.inState(scope, () => this.applyGuards({ ...call, arguments: [{ kind: "variable", name: "item" }] }, true));
      return scope.get("$item") ?? value;
    };
    const known = modes.includes("ARRAY_FILTER_USE_KEY") ? mapped(list, (value) => value) : mapped(list, (value) => check(value, 0));
    if (known) {
      return thinned(known, () => false);
    }
    if (modes.includes("ARRAY_FILTER_USE_KEY")) {
      return listOf(elementOf(list), check(keysOf(list), 0));
    }
    const keys = modes.includes("ARRAY_FILTER_USE_BOTH") ? check(keysOf(list), 1) : keysOf(list);
    return listOf(check(elementOf(list), 0), keys);
  }

  private evaluateStringFunction(name: string, args: any[], first: Value): Value | null {
    switch (name) {
      case "strval":
        return this.asText(first);
      case "implode":
      case "join":
        return args.length >= 2
          ? this.evaluateImplode(first, args[1])
          : this.evaluateImplode(TRUSTED, args[0]);
      case "sprintf":
        return this.evaluateSprintf(args[0], this.sprintfArguments(args.slice(1), false));
      case "vsprintf":
        return this.evaluateSprintf(args[0], this.sprintfArguments([args[1]], true));
      case "substr":
      case "mb_substr":
        return this.evaluateSubstr(first, args);
      case "str_repeat":
        return flat(first);
      case "str_pad":
      case "mb_str_pad": {
        const pad = args[2] ? this.literalText(args[2]) : " ";
        return pad !== null && !/['"\\]/.test(pad) ? flat(first) : this.mixture(args);
      }
      case "addcslashes": {
        const list = this.literalText(args[1]);
        const isListed = list === null ? null : [..."'\"\\"].map((ch) => listsCharacter(list, ch));
        if (isListed?.every((listed) => listed)) {
          return escapedValue(first);
        }
        // `%` and `_` of a LIKE pattern: a backslash before them leaves the ones that are there alone.
        return isListed && !isListed.includes(true) ? { ...flat(first), plain: false } : transformed(this.joinArguments(args));
      }
      case "str_replace":
      case "str_ireplace":
        return this.evaluateReplace(this.evaluate(args[2]), this.replacements(args[0], args[1]), [args[2], args[1]]);
      case "strtr": {
        if (args.length === 3 && !isStatement(first)) {
          return this.evaluateReplace(flat(first), this.characterMap(args[1], args[2]), [args[0], args[2]], true);
        }
        const map = args.length === 2 ? this.evaluate(args[1]) : null;
        const known = map?.fields && !map.rest && map.layout.maybe.size === 0
          ? [...map.fields].map(([search, value]) => ({ search, value, node: this.itemNode(args[1], search) }))
          : null;
        return this.evaluateReplace(first, known, args, true);
      }
      case "preg_replace":
      case "preg_filter":
        return this.evaluatePregReplace(args);
      case "explode": {
        const separator = fixedText(first);
        const text = this.evaluate(args[1]);
        const parts = separator && args.length === 2 ? fixedText(text)?.split(separator) : null;
        if (parts && parts.length <= MAX_EXPLODED) {
          return arrayOf(parts.map((part) => ({ key: null, value: literal(part) })));
        }
        return listOf(separator !== null && /['"\\]/.test(separator) ? rearranged(text) : flat(text));
      }
      case "mb_split":
        return listOf(this.mixture(args.slice(1)));
      case "filter_var": {
        const result = this.filterResult(args, flat(first));
        const isCheck = this.constantNames(args[1]).some((n) => n.startsWith("FILTER_VALIDATE_"));
        if (isCheck && isNothing(first) && !args[2] && this.isCertain(args[0])) {
          return FALSE;
        }
        return isCheck && isSafeAnywhere(flat(result)) ? this.foundOrFalse(result, () => this.narrow(args[0], result)) : result;
      }
      default:
        return null;
    }
  }

  private evaluateTrim(value: Value, charsNode: any, ends: { start: boolean; end: boolean }): Value {
    const chars = charsNode ? this.literalText(charsNode) : " \t\n\r\0\x0B";
    if (value.str) {
      return stringValue(trimParts(value.str, ends, chars ?? ""));
    }
    const v = flat(value);
    const cuts = (characters: string): boolean => chars === null || [...characters].some((ch) => listsCharacter(chars, ch));
    // Escaping writes a zero byte as `\\0`, a line break as `\\n`: without the last character a backslash is left.
    if (v.plain || !(cuts("'\"\\") || (ends.end && v.escaped && cuts("0nrZ")))) {
      return v;
    }
    return v.quoted && !cuts("\\") ? withoutQuotes(v) : transformed(v);
  }

  /** A whole number that is written in the code, or null. */
  private wholeNumber(node: any): number | null {
    const isNegative = node?.kind === "unary" && node.type === "-";
    const text = fixedText(this.evaluate(isNegative ? node.what : node));
    return text !== null && /^\d+$/.test(text) ? Number(isNegative ? "-" + text : text) : null;
  }

  /** The elements that `array_slice($list, $offset, $length)` stands for. */
  private rangeOf([, offset, length]: any[]): Range {
    const isToEnd = !length || length.kind === "nullkeyword";
    return { start: this.wholeNumber(offset), length: isToEnd ? Infinity : this.wholeNumber(length) };
  }

  private evaluateSubstr(value: Value, args: any[]): Value {
    const [start, length] = [args[1], args[2]].map((arg) => this.wholeNumber(arg));
    if (value.str) {
      const cut = start === null || (args[2] && length === null) ? null : cutParts(value.str, start, length);
      if (cut) {
        return stringValue(cut);
      }
      if (isStatement(value)) {
        return value;
      }
    }
    return start === 1 && length === -1 && flat(value).quoted ? withoutQuotes(flat(value)) : rearranged(value);
  }

  /** The value written for a key of an array literal; other expressions stand for themselves. */
  private itemNode(array: any, key: string): any {
    const items = array?.kind === "array" ? array.items ?? [] : [];
    const item = items.find((i: any, index: number) => (i?.key ? this.literalText(i.key) : String(index)) === key);
    return item ? (item.kind === "entry" ? item.value : item) : array;
  }

  /** Fixed search texts of str_replace() with their replacements, or null when they are not known. */
  private replacements(searchNode: any, replaceNode: any): Replacement[] | null {
    const replace = this.evaluate(replaceNode);
    const isKnown = replace.layout.isOrdered && replace.layout.maybe.size === 0 && !replace.rest;
    return this.fixedTexts(searchNode)?.map((search, i) => (
      replace.fields
        ? { search, value: isKnown ? elementsOf(replace)[i] ?? literal("") : elementOf(replace), node: this.itemNode(replaceNode, String(i)) }
        : { search, value: replace, node: replaceNode }
    )) ?? null;
  }

  /** Replacements of `strtr($text, $from, $to)`, one for each byte. */
  private characterMap(fromNode: any, toNode: any): Replacement[] | null {
    const [from, to] = [fromNode, toNode].map((node) => {
      const text = this.literalText(node);
      return text === null ? null : Buffer.from(text, "utf8").toString("latin1");
    });
    return from === null || to === null
      ? null
      : [...from].slice(0, to.length).map((search, i) => ({ search, value: literal(to[i]), node: toNode }));
  }

  /** The text(s) of an argument that is a fixed string or a list of fixed strings. */
  private fixedTexts(node: any): string[] | null {
    const value = this.evaluate(node);
    const texts = (value.fields ? elementsOf(value) : [value]).map(fixedText);
    return texts.every((text) => text !== null) ? texts as string[] : null;
  }

  /** Result of a function that replaces texts; `args`: the arguments that get into it, not the texts it looks for. */
  private evaluateReplace(subject: Value, replacements: Replacement[] | null, args: any[], isAtOnce = false): Value {
    if (replacements && subject.str) {
      return stringValue(replaceInParts(subject.str, replacements.map(
        ({ search, value, node }) => [search, value.str ?? [this.dynPart(node, value, true)]]
      )));
    }
    if (isStatement(subject)) {
      return withInputOf(subject, args.map((arg) => this.evaluate(arg)));
    }
    const v = flat(subject);
    const isEscapingKept = replacements?.every(({ search, value }) => {
      const replacement = fixedText(value);
      if (replacement === null) {
        return false;
      }
      return v.plain ? /['"\\]/.test(search) || !/['"\\]/.test(replacement) : keepsEscapingOf(search, replacement);
    });
    if (replacements?.length === 1 && replacements[0].search === "`" && fixedText(replacements[0].value) === "``") {
      return { ...v, identifier: true };
    }
    if (v.signed && replacements?.some(({ search, value }) => search === "-" && literalTextSafety(fixedText(value) ?? "'") === "anywhere")) {
      return CLEAN;
    }
    if (isEscapingKept) {
      return withAdded(v, replacements!.map(({ value }) => fixedText(value)).join(""));
    }
    const removes = (ch: string): boolean => replacements!.some(({ search }) => search === ch);
    if (replacements?.every(({ value }) => !/['"\\]/.test(fixedText(value) ?? "'")) && [..."'\"\\"].every(removes)) {
      return restricted(v, PLAIN);
    }
    const limit = replacements && escapingBy(replacements, isAtOnce);
    return limit === null
      ? transformed(args.map((arg) => flat(this.evaluate(arg))).reduce(joinFlat, v))
      : escapedValue(v, limit);
  }

  private evaluatePregReplace(args: any[]): Value {
    const subject = this.evaluate(args[2]);
    if (isStatement(subject)) {
      return withInputOf(subject, [this.evaluate(args[1])]);
    }
    const constant = this.constantValue(args[0]);
    const patterns = this.fixedTexts(constant ?? args[0]);
    const replacement = this.literalText(args[1]);
    const v = flat(subject);
    if (patterns && replacement !== null && literalTextSafety(replacement) !== null) {
      const results = isEverywhere(args[3]) ? patterns.map((p) => unmatchedTextSafety(p, replacement)) : [];
      const best = (["anywhere", "hyphenated", "delimited", "quoted"] as const).find((safety) => results.includes(safety));
      if (best) {
        // Another pattern of the list can bring two hyphens together again.
        const safety = best === "anywhere" && patterns.length > 1 && replacement.includes("-") ? "hyphenated" : best;
        return restricted(v, safeText(safety)!);
      }
      if (patterns.every((p) => keepsEscaping(p, replacement))) {
        return withAdded(v, replacement);
      }
    }
    // `$1` and `\1` stand for pieces of the text.
    const added = replacement?.replace(/\$\{\d+\}|[$\\]\d+/g, "") ?? "'";
    if (v.plain && !/['"\\]/.test(added)) {
      return withAdded(v, added);
    }
    return transformed(joinFlat(v, flat(this.evaluate(args[1]))));
  }

  private evaluateImplode(glue: Value, piecesNode: any): Value {
    const pieces = this.evaluate(piecesNode);
    const separator = glue.str?.every((p) => typeof p === "string") ? glue.str.join("") : "";
    if (pieces.fields) {
      const parts: Part[] = [];
      elementsOf(pieces).forEach((piece, i) => {
        pushPart(parts, i > 0 ? separator : "");
        for (const p of piece.str ?? [this.dynPart(piecesNode, piece, true)]) {
          pushPart(parts, typeof p === "string" ? p : { ...p, direct: false });
        }
      });
      const joined = stringValue(parts);
      if (isStatement(joined)) {
        return joined;
      }
    }
    const v = flat(pieces);
    if (!flat(glue).trusted) {
      return rearranged(joinFlat(v, flat(glue)));
    }
    return v.plain && bringsBreakers(glue) ? { ...v, plain: false } : v;
  }

  /** Arguments of sprintf() by position; the array of vsprintf() has all of them. */
  private sprintfArguments(nodes: any[], isArray: boolean): (index: number) => { node: any; value: Value } {
    return (index) => {
      const node = nodes[index] ?? nodes[nodes.length - 1] ?? null;
      const value = this.evaluate(node);
      if (isArray) {
        // The keys do not matter, only the order.
        const { known, others } = spread(value);
        return { node, value: known[index] ?? others ?? UNKNOWN };
      }
      return { node, value: index >= nodes.length ? elementOf(value) : value };
    };
  }

  private evaluateSprintf(formatNode: any, argument: (index: number) => { node: any; value: Value }): Value {
    const format = this.evaluate(formatNode);
    if (!format.str) {
      return transformed(joinFlat(flat(format), flat(argument(0).value)));
    }
    const parts: Part[] = [];
    let next = 0;
    for (const piece of format.str) {
      if (typeof piece !== "string") {
        pushPart(parts, piece);
        continue;
      }
      let last = 0;
      // Arguments can contain sprintf() calls themselves, so the loop must not share its position.
      for (const match of piece.matchAll(SPRINTF_PLACEHOLDER_RE)) {
        pushPart(parts, piece.slice(last, match.index));
        last = match.index + match[0].length;
        const conversion = match[2];
        if (conversion === "%") {
          pushPart(parts, "%");
          continue;
        }
        const { node, value: whole } = argument(match[1] ? Number(match[1]) - 1 : next++);
        const value = conversion === "s" && match[0].includes(".") ? rearranged(whole) : whole;
        parts.push({
          text: match[0],
          value: NUMERIC_SPRINTF_CONVERSIONS.has(conversion) ? NUMERIC : conversion === "c" ? decoded(value) : flat(value),
          node,
          direct: true,
          via: null,
          placeholder: conversion,
        });
      }
      pushPart(parts, piece.slice(last));
    }
    return stringValue(parts);
  }

  private evaluateMethodCall(node: any, callee: CalleeInfo, args: any[]): Value {
    const name = callee.lower;
    const helper = callee.className.toLowerCase();
    const receiver = callee.kind === "static" ? UNKNOWN : this.evaluate(callee.receiver);
    if (receiver.request && receiver.fields && args.length > 0) {
      const passed = receiver.fields.get(this.literalText(args[0]) ?? "");
      if (passed && ["input", "get", "post", "query", "string", "str"].includes(name)) {
        return passed;
      }
    }
    if (this.isConsoleInput(callee) && !this.resolveCall(node, callee)) {
      const typed = this.sourceValue("ARGV", node, null, undefined, "MEDIUM");
      return /s$/.test(name) || args.length === 0 ? manyOf(typed) : typed;
    }
    if (REQUEST_FACTORY_METHODS.has(name) || (callee.kind === "static" && REQUEST_FACTORIES.has(`${helper}::${name}`))) {
      return REQUEST_OBJECT;
    }
    if (receiver.request || (callee.kind === "static" && ["request", "input"].includes(helper) && !this.classes.has(helper))) {
      return this.evaluateRequestCall(node, name, args);
    }
    if (callee.kind === "static" && helper === "tools" && name === "getvalue") {
      return this.sourceValue("REQUEST", node, null); // PrestaShop
    }
    if (callee.kind === "static" && helper === "jrequest") {
      return this.evaluateRequestCall(node, name, args.length > 3 ? [args[0], args[1], args[3]] : args.slice(0, 2)); // Joomla 1.5 and 2.5
    }
    if (helper === "normalizer" && name === "normalize") {
      const plain = (): any => ({ kind: "call", what: { kind: "name", name: "normalizer_normalize" }, arguments: node.arguments });
      return this.evaluate(this.variant(node, "normalizer_normalize", plain));
    }
    if (callee.kind === "static" && helper === "rule" && name === "in") {
      const allowed = (args.length === 1 ? elementsOf(this.evaluate(args[0])) : args.map((arg) => this.evaluate(arg))).map(fixedText);
      return allowed.length > 0 && allowed.every((text) => text !== null && !/[,"]/.test(text)) ? literal(`in:${allowed.join(",")}`) : UNKNOWN;
    }
    if (callee.kind === "static" && helper === "validator" && name === "make" && args.length > 1) {
      const data = this.evaluate(args[0]);
      return assignPath(OBJECT, [{ key: "->validated" }], this.validatedFields(args[1], data) ?? data);
    }
    if (["validate", "validated", "safe"].includes(name) && receiver.fields?.has("->validated")) {
      return receiver.fields.get("->validated")!;
    }
    const target = this.resolveCall(node, callee);
    if (!target && (INPUT_METHODS.has(name) || (URI_METHODS.has(name) && isPropertyLookup(callee.receiver) && this.lookupKey(callee.receiver) === "->uri"))) {
      return this.sourceValue(name === "fromheader" ? "SERVER" : name === "fromfiles" ? "FILES" : "REQUEST", node, name === "fromheader" ? "HTTP_" : null);
    }
    if (!target && FILE_READING_METHODS.has(name) && args.some((arg) => uploadsIn(this.evaluate(arg)).length > 0)) {
      return this.sourceValue("INPUT_STREAM", node, null);
    }
    if (name === "getinput" && args.length === 0 && !target) {
      return REQUEST_OBJECT; // Joomla: $app->getInput()->getString('q')
    }
    if (name === "escape" && !target && this.escapeMayAddQuotes(callee)) {
      return MAYBE_QUOTED;
    }
    if (ESCAPE_METHODS.has(name)) {
      const escaped = this.escapedByName(node, target, args);
      if (escaped) {
        return escaped;
      }
    }
    if (QUOTE_METHODS.has(name) && !target) {
      return quotedValue(this.joinArguments(args));
    }
    if (target) {
      return this.callOutcome(node, target).value;
    }
    const passed = (): Value[] => [literal(callee.name), arrayOf(args.map((arg) => ({ key: null, value: this.evaluate(arg) })))];
    const declared = callee.kind === "static" ? this.classes.get(helper) : null;
    const answer = declared ? this.findMethod(this.classInfo(declared), "__callstatic") : null;
    const magic = answer ? this.invoke(answer, passed(), undefined).value : receiver.object ? this.magicResult(receiver, "__call", passed()) : null;
    if (magic) {
      return magic;
    }
    const [bound] = name === "bindto" ? receiver.fns : name === "bind" && helper === "closure" ? this.evaluate(args[0]).fns : [];
    if (bound) {
      const self = this.evaluate(args[name === "bind" ? 1 : 0]);
      return { ...UNKNOWN, fns: [{ ...bound, owner: self.object ? this.classInfo(self.object) : bound.owner, self }] };
    }
    const message = receiver.fields?.get("->message");
    if (message) {
      // An exception.
      return name === "getmessage" || name === "__tostring" ? message : name === "getcode" || name === "getline" ? NUMERIC : UNKNOWN;
    }
    const onWpdb = callee.kind === "method" && this.isWpdb(callee.receiver);
    if (name === "prepare") {
      const sql = flat(this.evaluate(args[0]));
      // $wpdb->prepare() returns SQL text; other APIs return a statement object.
      return onWpdb && hasInput(sql) ? tainted(unsafeInput(sql, null)) : CLEAN;
    }
    if (onWpdb && ["esc_like", "remove_placeholder_escape", "add_placeholder_escape"].includes(name)) {
      return transformed(this.joinArguments(args));
    }
    if (callee.kind === "static" && HELPER_CLASSES.has(helper)) {
      return this.evaluateHelperCall(name, args);
    }
    const input = this.joinArguments(args);
    if (CLEAN_METHODS.has(name) || (name === "format" && !hasInput(input))) {
      return CLEAN;
    }
    if (name === "format" && (DATE_CLASSES.has(fixedText(fieldOf(receiver, "->class")) ?? "") || DATE_EXPRESSION_RE.test(this.text(callee.receiver)))) {
      return transformed(input);
    }
    if (name === "id" && /^auth(?:\(|$)/i.test(this.text(node.what?.what))) {
      return NUMERIC;
    }
    if (callee.kind === "static" && (name === "from" || name === "tryfrom" || (name === "cases" && args.length === 0))) {
      return this.enumCases(node.what, name === "cases");
    }
    if (TABLE_FUNCTION_RE.test(callee.name) && !hasInput(input)) {
      return TRUSTED;
    }
    const result = receiver.fields && isCollection(receiver) ? this.collectionResult(node, callee, args, receiver) : null;
    if (result) {
      return result;
    }
    const [method, position] = COLLECTION_METHODS[name] ?? [];
    if (method && args.length < 2 && isCollection(receiver)) {
      const collection = valueNode(receiver);
      return this.evaluate({
        kind: "call", what: { kind: "name", name: method }, loc: node.loc,
        arguments: position === 0 ? [collection, ...args] : [args[0] ?? { kind: "string", value: "" }, collection],
      });
    }
    // Methods of a value that is itself input ($request->query->get('q')) return input.
    const data = receiver.fields && !isCollection(receiver) ? UNKNOWN : flat(receiver);
    if (!hasInput(data)) {
      return UNKNOWN;
    }
    if (data.taint.every(({ type }) => type === "FILES") && !UPLOAD_METHOD_RE.test(name)) {
      return { ...UNKNOWN, filteredTaint: data.taint };
    }
    return BAG_SAFE_METHODS.has(name) ? NUMERIC : transformed(data);
  }

  /**
   * The statement of $wpdb->prepare(): it puts quotes around `%s`, but not around
   * `%1$s` and `%5s`, where the value is only escaped.
   */
  preparedParts(args: readonly any[]): Part[] | null {
    const format = this.stringParts(args[0]);
    const given = this.sprintfArguments(args.slice(1), false);
    const parts: Part[] = [];
    let next = 0;
    for (const piece of format ?? []) {
      let last = 0;
      for (const match of typeof piece === "string" && args.length > 1 ? piece.matchAll(PREPARE_PLACEHOLDER_RE) : []) {
        if (match[0] === "%%") {
          continue;
        }
        const { node, value } = given(match[1] ? Number(match[1]) - 1 : next++);
        if (match[2] === "s" && match[0] !== "%s") {
          pushPart(parts, (piece as string).slice(last, match.index));
          pushPart(parts, { text: match[0], value: escapedValue(value), node, direct: true, via: null, placeholder: null });
          last = match.index + match[0].length;
        }
      }
      pushPart(parts, typeof piece === "string" ? piece.slice(last) : piece);
    }
    return format && parts;
  }

  /**
   * `escape()` of CodeIgniter returns the value with quotes around it, the one of
   * ezSQL and WordPress without. `$this->db` can be either, unless the file names one.
   */
  private escapeMayAddQuotes({ kind, className: owner, receiver }: CalleeInfo): boolean {
    if (kind === "static" && owner === "DB") {
      return LARAVEL_DB_RE.test(this.source);
    }
    if (kind !== "method" || this.isWpdb(receiver)) {
      return false;
    }
    return this.escapeAddsQuotes ?? (isPropertyLookup(receiver) && this.lookupKey(receiver) === "->db");
  }

  /** `$this->argument('id')` in a console command of Laravel, `$input->getOption('id')` in one of Symfony. */
  private isConsoleInput({ lower, receiver }: CalleeInfo): boolean {
    if (!CONSOLE_METHODS.has(lower)) {
      return false;
    }
    return lower.startsWith("get")
      ? receiver?.kind === "variable" ? receiver.name === "input" : isLookup(receiver) && this.lookupKey(receiver) === "->input"
      : receiver?.kind === "variable" && receiver.name === "this" && /command$/i.test(String(this.currentClass?.node.extends?.name));
  }

  private evaluateRequestCall(node: any, name: string, args: any[]): Value {
    const filter = args.length === 3 ? this.literalText(args[2])?.toLowerCase() ?? "" : "";
    if (REQUEST_NUMERIC_METHODS.has(name) || SAFE_INPUT_FILTERS.has(filter)) {
      return NUMERIC;
    }
    if (name === "getcmd" || filter === "cmd") {
      return restricted(this.sourceValue("REQUEST", node, null), SIGNED);
    }
    if (name === "enum") {
      return this.enumCase();
    }
    if (name === "variable" || name === "raw_variable") {
      return this.typedAsDefault(node, args[1]);
    }
    if (!REQUEST_INPUT_METHODS.has(name) || ((name === "route" || name === "segment") && args.length === 0)) {
      return UNKNOWN;
    }
    const type = requestSourceKind(name);
    const value = this.sourceValue(type, node, type === "SERVER" ? "HTTP_" : null);
    if (name === "validate" && args[0]) {
      return this.validatedFields(args[0], value) ?? listOf(value);
    }
    const isList = REQUEST_LIST_METHODS.has(name) || (REQUEST_ALL_METHODS.has(name) && args.length === 0);
    return REQUEST_FIXED_KEYS_METHODS.has(name) ? listOf(value) : isList ? manyOf(value) : value;
  }

  /** `$request->variable('id', 0)` and `request_var('id', 0)` of phpBB: the input gets the type of the default value. */
  private typedAsDefault(call: any, node: any): Value {
    const isList = node?.kind === "array";
    const type = isList ? node.items[0]?.value : node;
    const input = type?.kind === "number" || type?.kind === "boolean" ? NUMERIC : this.sourceValue("REQUEST", call, null);
    return isList ? listOf(input) : input;
  }

  /** `Sort::cases()`, or the one of them that `Sort::from($x)` gives. */
  private enumCases(callee: any, isList: boolean): Value {
    const names = (this.classOf(callee)?.node.body ?? []).filter((member: any) => member?.kind === "enumcase").map(({ name }: any) => name);
    const cases: Value[] = names.map((offset: any) => this.declaredConstant({ ...callee, offset }));
    if (cases.length === 0) {
      return isList ? listOf(this.enumCase()) : this.enumCase();
    }
    return isList ? arrayOf(cases.map((value) => ({ key: null, value }))) : cases.reduce(mergeAlternatives);
  }

  /** A case of an enum: whatever selected it, its value is written in the code. */
  private enumCase(declared?: any): Value {
    const fields: Array<[string, Value]> = [
      ["->name", declared ? literal(String(declared.name?.name ?? declared.name)) : TRUSTED],
      ["->value", declared?.value ? this.evaluate(declared.value) : TRUSTED],
    ];
    return fields.reduce((v, [key, value]) => assignPath(v, [{ key }], value), (declared && this.currentClass?.self) || OBJECT);
  }

  private evaluateHelperCall(name: string, args: any[]): Value {
    if (name === "slug" || name === "uuid" || name === "ulid" || name === "random") {
      return CLEAN;
    }
    if (name === "only") {
      return listOf(elementOf(this.evaluate(args[0])));
    }
    return this.mixture(args, !/base64|markdown|ascii|transliterate/.test(name));
  }
}
