/**
 * Values of the PHP data-flow engine: what is known about the possible contents
 * of an expression, and how that knowledge is joined and collapsed.
 *
 * A string that was composed in the code keeps its composition (`str`) and an
 * array its elements (`fields`, `rest`). Facts about such a value as a whole
 * (user input, escaping, ...) are derived by `flat()`; read them from there,
 * never from the composed value itself.
 */

import { isSqlStatementText, LiteralQuote, quoteContexts } from "./coreSql";

export type TaintSourceKind =
  | "GET" | "POST" | "REQUEST" | "COOKIE" | "SERVER" | "SESSION"
  | "FILES" | "ENV" | "INPUT_STREAM" | "GETENV" | "ARGV";

export type FlowRisk = "HIGH" | "MEDIUM" | "LOW";

export interface FlowSource {
  type: TaintSourceKind;
  /** PHP source text of the input expression, e.g. `$_GET['id']`. */
  variable: string;
  line: number;
  column: number;
  risk: FlowRisk;
  /** Variables the value was stored in on its way, oldest first. */
  path: readonly string[];
}

export interface DynPart {
  /**
   * Text shown in the rendered SQL: PHP source of the expression or a sprintf
   * placeholder. Empty for input that reaches the string only on another path
   * than the one whose text is shown.
   */
  readonly text: string;
  /** Collapsed value (see `flat`). */
  readonly value: Value;
  /** AST node of the expression (null for synthetic parts). */
  readonly node: any;
  /** The expression appears in the evaluated expression itself (not inlined from a variable). */
  readonly direct: boolean;
  /** Variable the part was inlined from, if any. */
  readonly via: string | null;
  /** sprintf conversion type when the part is a sprintf placeholder. */
  readonly placeholder: string | null;
}

/** A piece of a composed string: literal text or a dynamic part. */
export type Part = string | DynPart;

/** What is known about a variable or another expression as long as the variables it reads keep their values. */
export interface Known {
  readonly value: Value;
  /** The variables, with the version (see coreState.ts) this holds for. */
  readonly versions: ReadonlyMap<string, number>;
  /** The variable that has the same value: what is found out about it later holds for the expression as well. */
  readonly twin?: string;
}

/** By name of the variable or source text of the expression. */
export type Knowledge = ReadonlyMap<string, Known>;

/** One of the values something can have, with what is known when it has this one. */
export interface Case {
  readonly value: Value;
  readonly known: Knowledge;
}

/**
 * Quoted literals in which an escaped value is not safe, as bits. A double quote
 * may not be escaped, a backslash may not be, and quotes that got a backslash
 * are not escaped in standard SQL, where it is a character like any other.
 */
export const NOT_IN_DOUBLE_QUOTES = 1;
export const NOT_IN_MYSQL = 2;
export const NOT_IN_STANDARD_SQL = 4;

/** Functions that one value can be. */
const MAX_FUNCTIONS = 16;
/** Objects, and classes of objects, that one value can be. */
const MAX_OBJECTS = 12;

/** A closure, an arrow function or `method(...)`, held in a variable. */
export interface FunctionValue {
  readonly node: any;
  /** Captured variables. */
  readonly scope: any;
  /** The function run that made it (its root state): the variables it has captured by reference are there. */
  readonly home: any;
  /** The class it was written in. */
  readonly owner: any;
  /** The object of a method. */
  readonly self: Value | null;
}

/** Identity of an object: PHP copies the reference, so what one variable changes another one finds. */
export interface Handle {
  /** Values with this handle are certain to be one and the same object. Not so for what a loop or a function makes. */
  isUnique: boolean;
  /** It stands for one of these objects: the paths that met held different ones. */
  readonly of?: ReadonlySet<Handle>;
}

/** What is known about the places of the elements of an array. */
export interface Layout {
  /** Keys of the `fields` that are not there on every path. */
  readonly maybe: ReadonlySet<string>;
  /** Those of them that another element can have, one that is not listed or whose number is not known. */
  readonly open: ReadonlySet<string>;
  /** The elements have the order of the `fields`. */
  readonly isOrdered: boolean;
  /** The next element without a key gets a number from `low` to `high`. */
  readonly low: number;
  readonly high: number;
  /** Counts how often elements were taken from an end, or moved forward. What does it in a loop can do it any number of times. */
  readonly cuts: number;
  /** The keys are 0, 1, 2 and so on, with none left out. */
  readonly isList: boolean;
  /** The array starts with so many elements 0, 1, 2 and so on, whatever comes after them. See `leadingOf()`. */
  readonly leading: number;
}

export interface Value {
  /** User input that can break out of any SQL context. */
  readonly taint: readonly FlowSource[];
  /** User input escaped for a quoted SQL string literal: harmless there, unsafe elsewhere. */
  readonly escapedTaint: readonly FlowSource[];
  /** User input in a literal that has its own quotes: harmless, unless written inside quotes again. */
  readonly quotedTaint: readonly FlowSource[];
  /** User input reduced to harmless characters. Decoding it (hex2bin(), urldecode()) can bring the others back. */
  readonly filteredTaint: readonly FlowSource[];
  /** The whole value is safe inside a quoted SQL string literal (addslashes, escape(), ...). */
  readonly escaped: boolean;
  /** The quoted literals for which that is not true (see `NOT_IN_DOUBLE_QUOTES`). */
  readonly limit: number;
  /** A complete quoted SQL literal (PDO::quote, pg_escape_literal): safe anywhere. */
  readonly quoted: boolean;
  /** Has no quotes and no backslashes at all: escaped text can be cut in the middle of an escape, this cannot. */
  readonly plain: boolean;
  /** Has no single backtick: safe as an identifier between backticks. */
  readonly identifier: boolean;
  /** Letters, digits, signs and separators (`5--`): all it can do is turn the rest of the line into a comment. */
  readonly signed: boolean;
  /** Numeric (or boolean) value: safe anywhere in SQL. */
  readonly numeric: boolean;
  /** Text that cannot carry foreign SQL (hashes, dates, fragments built from safe parts): safe anywhere. */
  readonly clean: boolean;
  /** Not attacker-controlled and not worth reporting as dynamic (constants, literals, prefixes). */
  readonly trusted: boolean;
  /** An HTTP request object whose input accessors are taint sources. */
  readonly request: boolean;
  /** Composition of a string value, when known. */
  readonly str: readonly Part[] | null;
  /** Known array keys / object properties (`'id'`, `->name`); null when the value is not a tracked container. */
  readonly fields: ReadonlyMap<string, Value> | null;
  /** Container: value of every element not listed in `fields`; null when there is none. */
  readonly rest: Value | null;
  /** Container: where its keys come from; null when they are written in the code. */
  readonly keys: Value | null;
  /** Array: where its elements stand. */
  readonly layout: Layout;
  readonly fns: readonly FunctionValue[];
  /** AST node of the class of an object, when it is in this file. */
  readonly object: any;
  /** The classes of an object that can be of several, with null for one that is not in this file. */
  readonly kinds: readonly any[];
  /** Which object it is, when that is known. */
  readonly handle: Handle | null;
  /** Whether PHP takes the value for true; null when that is not known. */
  readonly truth: boolean | null;
  /** Identifies a value fixed in the code: `=text`, `true`, `false`, `null`, `[]`. */
  readonly constant: string | null;
  /** The constants it is one of, when there are several and nothing else is possible. */
  readonly oneOf: readonly string[] | null;
  /** It can be true or false itself, not only a number: `++` does not change these. */
  readonly isBoolean: boolean;
  /** Constants it is not equal to. */
  readonly not: readonly string[];
  /** The values it is one of, when these tell something about variables (`$ok`, `$errors`). */
  readonly cases: readonly Case[] | null;
}

const NO_KEYS: ReadonlySet<string> = new Set();
const START: Layout = Object.freeze({ maybe: NO_KEYS, open: NO_KEYS, isOrdered: true, low: 0, high: 0, cuts: 0, isList: true, leading: 0 });
/** Any number of elements that are not listed. */
const UNPLACED: Layout = Object.freeze({ ...START, high: Infinity, isList: false });

const BASE: Value = Object.freeze({
  taint: Object.freeze([]) as readonly FlowSource[],
  escapedTaint: Object.freeze([]) as readonly FlowSource[],
  quotedTaint: Object.freeze([]) as readonly FlowSource[],
  filteredTaint: Object.freeze([]) as readonly FlowSource[],
  escaped: false,
  limit: 0,
  quoted: false,
  plain: false,
  identifier: false,
  signed: false,
  numeric: false,
  clean: false,
  trusted: false,
  request: false,
  str: null,
  fields: null,
  rest: null,
  keys: null,
  layout: START,
  fns: [],
  object: null,
  kinds: Object.freeze([]) as readonly any[],
  handle: null,
  truth: null,
  constant: null,
  oneOf: null,
  isBoolean: false,
  not: Object.freeze([]) as readonly string[],
  cases: null,
});

/** Unknown origin: neither user input nor known to be safe. */
export const UNKNOWN: Value = BASE;
export const NUMERIC: Value = Object.freeze({ ...BASE, numeric: true });
/** Numbers, booleans and null written in the code. */
export const CONSTANT: Value = Object.freeze({ ...BASE, numeric: true, trusted: true });
export const BOOLEAN: Value = Object.freeze({ ...CONSTANT, isBoolean: true });
export const TRUE: Value = Object.freeze({ ...BOOLEAN, truth: true, constant: "true" });
export const FALSE: Value = Object.freeze({ ...BOOLEAN, truth: false, constant: "false" });
export const NULL: Value = Object.freeze({ ...CONSTANT, truth: false, constant: "null" });
/** `""`, `"0"`, 0, null, false or `[]`: harmless in any case. */
export const FALSY: Value = Object.freeze({ ...CONSTANT, truth: false });
/** Left where an element was unset. */
export const REMOVED: Value = Object.freeze({ ...NULL });
export const TRUSTED: Value = Object.freeze({ ...BASE, trusted: true });
const SOME_ARRAY: Value = Object.freeze({ ...BASE, layout: UNPLACED });
const QUOTED: Value = Object.freeze({ ...BASE, quoted: true });
export const CLEAN: Value = Object.freeze({ ...BASE, clean: true });
const ESCAPED: Value = Object.freeze({ ...BASE, escaped: true });
/** Text without quotes and backslashes. */
export const PLAIN: Value = Object.freeze({ ...ESCAPED, plain: true });
/** Plain text without backticks. */
export const DELIMITED: Value = Object.freeze({ ...PLAIN, identifier: true });
export const SIGNED: Value = Object.freeze({ ...DELIMITED, signed: true });
/** Result of an escaping method that may or may not add the quotes itself. */
export const MAYBE_QUOTED: Value = Object.freeze({ ...QUOTED, escaped: true });
export const REQUEST_OBJECT: Value = Object.freeze({ ...BASE, request: true });
const NO_FIELDS: ReadonlyMap<string, Value> = new Map();
export const EMPTY_ARRAY: Value = Object.freeze({ ...BASE, fields: NO_FIELDS, truth: false, constant: "[]" });
/** An object without known properties. */
export const OBJECT: Value = Object.freeze({ ...BASE, fields: NO_FIELDS, rest: UNKNOWN, truth: true });
/** Result of an expression that does not return (`throw`, `exit`): no value flows on. */
export const NEVER: Value = Object.freeze({ ...BASE });

const MAX_TAINT_SOURCES = 4;
const MAX_PATH = 6;
const MAX_PARTS = 256;
const MAX_TEXT = 200_000;
/** Containers nested deeper than this are collapsed (`$node = [$node, ...]` in a loop). */
export const MAX_NESTING = 4;
/** Constants a value is remembered to be one of. */
const MAX_CONSTANTS = 32;

export function unionTaint(a: readonly FlowSource[], b: readonly FlowSource[]): readonly FlowSource[] {
  if (a.length === 0) {
    return b;
  }
  if (b.length === 0 || a === b) {
    return a;
  }
  const out = [...a];
  for (const s of b) {
    if (out.length >= MAX_TAINT_SOURCES) {
      break;
    }
    if (!out.some((o) => sameSource(o, s))) {
      out.push(s);
    }
  }
  return out;
}

function sameSource(a: FlowSource, b: FlowSource): boolean {
  return a.line === b.line && a.column === b.column && a.variable === b.variable;
}

// -------------------------------------------------------------------------
// Safety of collapsed values
// -------------------------------------------------------------------------

/** `value` (collapsed) cannot change the meaning of a statement wherever it is written. */
export function isSafeAnywhere(value: Value): boolean {
  return value.trusted || value.numeric || value.quoted || value.clean;
}

/** Harmless text without quotes of its own: what is known about the text around it holds for both. */
function isNeutral(value: Value): boolean {
  return isSafeAnywhere(value) && !value.quoted && value.quotedTaint.length === 0;
}

/** Quotes around a dynamic part of a statement; null outside of string literals. */
export type Quote = LiteralQuote | null;

/** Same, for a value written into a SQL string literal or (`null`) outside of one. */
export function isSafeIn(value: Value, quote: Quote, isStandardSql = false): boolean {
  if (isSafeAnywhere(value)) {
    return quote === null || value.quotedTaint.length === 0;
  }
  return quote !== null && value.escaped && value.quotedTaint.length === 0 && isEscapedFor(value, quote, isStandardSql);
}

/** Same, in the SQL of one database or the other. */
export function canBeSafeIn(value: Value, quote: Quote): boolean {
  return isSafeIn(value, quote, false) || isSafeIn(value, quote, true);
}

/** The escaping of a value, if it has any, works in literals with this quote. */
function isEscapedFor({ limit }: Value, quote: Quote, isStandardSql: boolean): boolean {
  if (quote === "E'") {
    return (limit & (NOT_IN_DOUBLE_QUOTES | NOT_IN_MYSQL)) === 0;
  }
  return (limit & ((quote === "\"" ? NOT_IN_DOUBLE_QUOTES : 0) | (isStandardSql ? NOT_IN_STANDARD_SQL : NOT_IN_MYSQL))) === 0;
}

/** User input in `value` (collapsed) that is unsafe inside / outside a SQL string literal. */
export function unsafeInput(value: Value, quote: Quote, isStandardSql = false): readonly FlowSource[] {
  if (quote === null) {
    return unionTaint(value.taint, value.escapedTaint);
  }
  const input = unionTaint(value.taint, value.quotedTaint);
  return isEscapedFor(value, quote, isStandardSql) ? input : unionTaint(input, value.escapedTaint);
}

export function hasInput(value: Value): boolean {
  return value.taint.length > 0 || value.escapedTaint.length > 0;
}

/** User input in `value` (collapsed), harmless where it is now or not. */
export function anyInput(value: Value): readonly FlowSource[] {
  return unionTaint(unsafeInput(value, null), value.quotedTaint);
}

export function tainted(taint: readonly FlowSource[]): Value {
  return taint.length > 0 ? { ...BASE, taint } : UNKNOWN;
}

/** Text that is safe anywhere, made from this input. */
function filtered(filteredTaint: readonly FlowSource[]): Value {
  return filteredTaint.length > 0 ? { ...CLEAN, filteredTaint } : CLEAN;
}

/** `value` after escaping for a quoted SQL literal. */
export function escapedValue(value: Value, limit = 0): Value {
  const v = flat(value);
  if (v.trusted) {
    return TRUSTED;
  }
  const input = anyInput(v);
  return isSafeAnywhere(v) && input.length === 0
    ? { ...ESCAPED, clean: true }
    : { ...ESCAPED, limit, escapedTaint: input, identifier: v.plain && v.identifier };
}

/** `value` as a complete SQL literal. */
export function quotedValue(value: Value): Value {
  return { ...QUOTED, quotedTaint: unsafeInput(flat(value), null) };
}

/** `value` once it is known to be like `known` (one of the constants above). */
export function restricted(value: Value, known: Value): Value {
  // Text without quotes and backslashes is still input outside of a quoted literal.
  if (known.escaped && !known.quoted) {
    const v = escapedValue(value, known.limit);
    const escapedTaint = !known.signed ? v.escapedTaint : v.escapedTaint.map((s) => (s.risk === "HIGH" ? { ...s, risk: "MEDIUM" as const } : s));
    return { ...v, escapedTaint, plain: known.plain, identifier: known.identifier, signed: known.signed };
  }
  const v = flat(value);
  const filteredTaint = unionTaint(anyInput(v), v.filteredTaint);
  return (known.numeric || known === CLEAN) && filteredTaint.length > 0 ? { ...known, filteredTaint } : known;
}

/** `value` when something may have made it safe since: its input is a lower risk. */
export function doubted(value: Value): Value {
  const lower = (sources: readonly FlowSource[]): readonly FlowSource[] =>
    sources.map((source) => (source.risk === "HIGH" ? { ...source, risk: "MEDIUM" as const } : source));
  return {
    ...value,
    taint: lower(value.taint),
    escapedTaint: lower(value.escapedTaint),
    str: value.str && value.str.map((part) => (typeof part === "string" ? part : { ...part, value: doubted(part.value) })),
    fields: value.fields && new Map([...value.fields].map(([key, element]) => [key, doubted(element)])),
    rest: value.rest && doubted(value.rest),
    cases: null,
  };
}

/** `value` after a change that may undo escaping (replacing, cutting, decoding, ...). */
export function transformed(value: Value): Value {
  const v = flat(value);
  const input = anyInput(v);
  if (input.length > 0) {
    return tainted(input);
  }
  if (v.trusted) {
    return TRUSTED;
  }
  return v.numeric || v.clean ? filtered(v.filteredTaint) : UNKNOWN;
}

/** What holds for the value, and for each element of it, at any time: not its text, and not how many elements there are. */
export function summary(v: Value): Value {
  return v.fields ? listOf(summary(elementOf(v)), CLEAN) : loosened(flat(v));
}

/** What a variable may still hold when its function is called again: an array can have more elements of the same kind by then. */
export function lasting(v: Value): Value {
  return v.object || v.kinds.length > 0 || v.fns.length > 0 ? v : v.fields ? listOf(elementOf(v), keysOf(v)) : loosened(flat(v));
}

/** No part of the value is of unknown origin, or input that is not harmless. */
export function isSafeThroughout(v: Value): boolean {
  return v.fields ? elementsOf(v).every(isSafeThroughout) : isSafeAnywhere(v);
}

/** Both summaries say the same. */
export function isSameSummary(a: Value, b: Value): boolean {
  return a.trusted === b.trusted && a.numeric === b.numeric && a.quoted === b.quoted && a.clean === b.clean && (a.fields === null) === (b.fields === null)
    && (!a.fields || isSameSummary(elementOf(a), elementOf(b)));
}

/** What stays true of a value whose text has changed: whether it is empty is not known any more. */
export function rewritten(v: Value): Value {
  return v.truth === null && v.constant === null && !v.oneOf && !v.cases && !v.handle && v.not.length === 0
    ? v
    : { ...v, truth: null, constant: null, oneOf: null, not: BASE.not, cases: null, handle: null };
}

/** The same value, but nothing is known any more about whether it is empty: something may have changed it. */
export function loosened(v: Value): Value {
  return { ...v, truth: null, constant: v.str ? v.constant : null, oneOf: null, not: BASE.not, cases: null };
}

/** `value` after it was cut, reversed, padded or put together in another order. */
export function rearranged(value: Value): Value {
  const v = flat(value);
  return v.plain ? rewritten(v) : transformed(v);
}

/** `value` can put quotes or backslashes into other text: it has some in the code, or it is a function. */
export function bringsBreakers(value: Value): boolean {
  return value.fns.length > 0
    || (value.str !== null && value.str.some((p) => typeof p === "string" && /['"\\]/.test(p)))
    || (value.fields !== null && elementsOf(value).some(bringsBreakers));
}

/** `value` after a change that can bring out characters it does not show (decoding, raw hashes). */
export function decoded(value: Value): Value {
  const v = transformed(value);
  return v.clean ? tainted(v.filteredTaint) : v;
}

/** The text between the quotes of a complete literal is an escaped string. */
export function withoutQuotes(value: Value): Value {
  return { ...ESCAPED, escapedTaint: value.quotedTaint };
}

// -------------------------------------------------------------------------
// Composed strings
// -------------------------------------------------------------------------

export function pushPart(parts: Part[], part: Part): void {
  if (typeof part === "string") {
    if (part.length === 0) {
      return;
    }
    const last = parts.length - 1;
    if (last >= 0 && typeof parts[last] === "string") {
      parts[last] = (parts[last] as string) + part;
      return;
    }
  }
  parts.push(part);
}

/** Between backticks, text without a backtick is harmless, and a quoted literal is not. */
function closeIdentifiers(parts: readonly Part[]): readonly Part[] {
  if (!parts.some((p) => typeof p !== "string" && (p.value.identifier || p.value.quotedTaint.length > 0))) {
    return parts;
  }
  const last = parts.reduce((found, p, i) => (typeof p === "string" && p.includes("`") ? i : found), -1);
  let inside = false;
  return parts.map((part, i) => {
    if (typeof part === "string") {
      inside = (part.split("`").length % 2 === 0) !== inside;
      return part;
    }
    if (!inside || i >= last) {
      return part;
    }
    const { identifier, quotedTaint } = part.value;
    return identifier || quotedTaint.length > 0 ? { ...part, value: identifier ? CLEAN : tainted(quotedTaint) } : part;
  });
}

/** Whether PHP takes a string for true: all but `""` and `"0"`. */
function textTruth(text: string): boolean {
  return text !== "" && text !== "0";
}

export function stringValue(composed: readonly Part[]): Value {
  const parts = closeIdentifiers(composed);
  const text = parts.every((p) => typeof p === "string") ? parts.join("") : null;
  const value: Value = {
    ...BASE,
    str: parts,
    truth: text !== null ? textTruth(text) : parts.some((p) => typeof p === "string" && textTruth(p)) || null,
    constant: text === null ? null : "=" + text,
  };
  const length = parts.reduce((sum, p) => sum + (typeof p === "string" ? p.length : 0), 0);
  return parts.length > MAX_PARTS || length > MAX_TEXT ? flat(value) : value;
}

export function literal(text: string, isNumber = false): Value {
  const truth = isNumber ? Number(text) !== 0 : textTruth(text);
  return { ...BASE, trusted: true, numeric: isNumber, str: [text], truth, constant: "=" + text };
}

/** Text of a value that is fixed in the code, or null. */
export function fixedText({ constant }: Value): string | null {
  return constant?.startsWith("=") ? constant.slice(1) : null;
}

export interface PartSpan {
  start: number;
  end: number;
  part: DynPart;
}

/** Text of a composition, with the offsets of its dynamic parts. */
export function renderParts(parts: readonly Part[]): { text: string; spans: PartSpan[] } {
  let text = "";
  const spans: PartSpan[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      text += part;
    } else {
      spans.push({ start: text.length, end: text.length + part.text.length, part });
      text += part.text;
    }
  }
  return { text, spans };
}

function flatString(parts: readonly Part[]): Value {
  const { text, spans } = renderParts(parts);
  if (spans.every(({ part }) => part.value.trusted)) {
    return spans.length === 0 && /^-?\d+(?:\.\d+)?$/.test(text) ? CONSTANT : TRUSTED;
  }
  // The extra empty span tells whether the string ends inside a SQL literal.
  const quotes = quoteContexts(text, [...spans, { start: text.length, end: text.length }]);
  const balanced = quotes[spans.length] === null;
  let taint: readonly FlowSource[] = [];
  let escapedTaint: readonly FlowSource[] = [];
  let quotedTaint: readonly FlowSource[] = [];
  let filteredTaint: readonly FlowSource[] = [];
  let safe = true;
  let escaped = true;
  let limit = 0;
  spans.forEach(({ part }, i) => {
    const quoted = quotes[i] !== null;
    const value = part.value.signed ? CLEAN : part.value;
    limit |= value.limit;
    taint = unionTaint(taint, value.taint);
    filteredTaint = unionTaint(filteredTaint, value.filteredTaint);
    if (quoted) {
      taint = unionTaint(taint, unsafeInput(value, quotes[i]));
      // The quotes that make it harmless are in this string: no others may be put around it.
      quotedTaint = unionTaint(quotedTaint, value.escapedTaint);
    } else {
      quotedTaint = unionTaint(quotedTaint, value.quotedTaint);
    }
    if (!quoted || !balanced) {
      escapedTaint = unionTaint(escapedTaint, value.escapedTaint);
    }
    safe = safe && isSafeIn(value, quotes[i]);
    escaped = escaped && canBeSafeIn(value, "'");
  });
  if (safe && balanced) {
    return quotedTaint.length > 0 ? { ...CLEAN, quotedTaint, filteredTaint } : filtered(filteredTaint);
  }
  if (escaped && !parts.some((p) => typeof p === "string" && /['"\\]/.test(p))) {
    return { ...ESCAPED, limit, escapedTaint, plain: spans.every(({ part }) => part.value.plain || isNeutral(part.value)) };
  }
  if (!balanced || escapedTaint.length === 0) {
    return { ...BASE, taint, escapedTaint, quotedTaint };
  }
  // The string brings its own quotes: nothing around it makes the unquoted part safe.
  return { ...BASE, taint: unionTaint(taint, escapedTaint), quotedTaint };
}

/** Relative importance of the dynamic parts of a composition for the injection check. */
function riskOf(parts: readonly Part[]): number {
  let risk = 0;
  for (const p of parts) {
    if (typeof p !== "string" && !p.value.trusted) {
      risk += hasInput(p.value) ? 1_000_000 : isSafeAnywhere(p.value) || p.value.escaped ? 1 : 1_000;
    }
  }
  return risk;
}

function sameParts(a: readonly Part[], b: readonly Part[]): boolean {
  return a === b || (a.length === b.length && a.every((x, i) => {
    const y = b[i];
    return typeof x === "string" || typeof y === "string" ? x === y : x.text === y.text && x.value === y.value;
  }));
}

/** The value is a string composed in the code that forms a whole SQL statement. */
export function isStatement(value: Value): boolean {
  return value.str !== null && isSqlStatementText(renderParts(value.str).text);
}

/** `parts` plus the user input of an alternative whose text is not shown. */
function withHiddenInput(parts: readonly Part[], other: Value): readonly Part[] {
  const shown = parts.flatMap((p) => (typeof p === "string" ? [] : [...unsafeInput(p.value, null)]));
  const hidden = flat(other).taint.filter((s) => !shown.some((o) => sameSource(o, s)));
  if (hidden.length === 0) {
    return parts;
  }
  return [...parts, { text: "", value: tainted(hidden), node: null, direct: false, via: null, placeholder: null }];
}

/** `value` as a composed string, with the input of `others` added when its text no longer shows where it went. */
export function withInputOf(value: Value, others: readonly Value[]): Value {
  const input = others.map((o) => transformed(o)).reduce(joinFlat, UNKNOWN);
  return value.str ? stringValue(withHiddenInput(value.str, input)) : value;
}

// -------------------------------------------------------------------------
// Containers (see coreArray.ts for how they change)
// -------------------------------------------------------------------------

const elementCache = new WeakMap<Value, Value>();

/** The value is certain to be an array, whose elements are all like this. */
export function manyOf(v: Value): Value {
  return v === UNKNOWN ? SOME_ARRAY : v.fields || v.request || v.str ? v : { ...v, layout: UNPLACED };
}

export function isArray({ fields, layout, object }: Value): boolean {
  return fields ? !object : layout !== START;
}

/** `result` has an element for each one of `list`, with the same keys. */
export function likeList(list: Value, result: Value): Value {
  return isGapless(list) ? gapless(result) : result;
}

/** The value is certain to be an array with the keys 0, 1, 2 and so on. */
export function isGapless({ fields, layout }: Value): boolean {
  return fields !== null && layout.isList;
}

/** How many elements at the start of an array are certain to be there, in places that are known. */
export function leadingOf({ fields, layout }: Value): number {
  let count = 0;
  for (const [key, value] of layout.leading > 0 ? fields ?? [] : []) {
    if (count === layout.leading || key !== String(count) || value === REMOVED || layout.maybe.has(key)) {
      break;
    }
    count++;
  }
  return count;
}

/** The array, whose keys are 0, 1, 2 and so on. */
export function gapless(v: Value): Value {
  return !v.fields || v.layout.isList ? v : { ...v, layout: { ...v.layout, isList: true } };
}

/** Value of some element of an array / a character of a string. */
export function elementOf(v: Value): Value {
  if (v.request || (!v.fields && !v.handle && v.layout === START)) {
    return v.request ? v : flat(v);
  }
  let element = elementCache.get(v);
  if (!element) {
    if (v.rest?.handle) {
      v.rest.handle.isUnique = false; // it stands for any number of elements
    }
    element = v.fields
      ? elementsOf(v).reduce((joined: Value | undefined, e) => mergeAlternatives(joined, e), undefined) ?? CONSTANT
      : { ...flat(v), layout: START, handle: null };
    elementCache.set(v, element);
  }
  return element;
}

/** Elements of an array in order (one stands for all the unlisted ones). */
export function elementsOf(v: Value): Value[] {
  return v.fields ? [...v.fields.values(), ...(v.rest ? [v.rest] : [])].filter((e) => e !== REMOVED) : [elementOf(v)];
}

/** Value stored under a known key. */
export function fieldOf(v: Value, key: string): Value {
  return v.fields ? storedAt(v, key) ?? UNKNOWN : elementOf(v);
}

/** Same, but null when the array does not have the key. */
export function elementAt(v: Value, key: string): Value {
  return v.fields ? storedAt(v, key) ?? NULL : elementOf(v);
}

/** What stands under a key: the element of that name, or any that can have this number. */
export function storedAt(v: Value, key: string): Value | undefined {
  const { open, isOrdered, low, high } = v.layout;
  const field = v.fields!.get(key);
  if (!field && v.rest?.handle) {
    v.rest.handle.isUnique = false;
  }
  if ((field && !open.has(key)) || (isOrdered && low === high) || !isIndex(key) || Number(key) >= high) {
    const isOutside = v.layout.isList && lowestIndex(key) === null && !key.startsWith("->");
    return field ?? (isOutside ? undefined : v.rest ?? undefined);
  }
  const candidates = [v.rest, ...floatingAt(v.fields!, key).map((name) => v.fields!.get(name)!)].filter((element) => element !== null);
  if (field && (field !== REMOVED || candidates.length === 0)) {
    candidates.unshift(field);
  }
  if (candidates.length === 0 || (candidates.length === 1 && candidates[0] === field)) {
    return field;
  }
  return rewritten(candidates.reduce(mergeAlternatives));
}

// An element that was added after others that may be missing has a number that is not
// known, and so has every element of a sorted array. The `fields` hold it under a name
// of its own, which tells the lowest number it can have.
const FLOATING = "\uFFFF";

/** A new name for an element whose number is not known, but is not lower than `lowest`. */
export function floatingKey(fields: ReadonlyMap<string, Value>, lowest: number): string {
  let n = fields.size;
  while (fields.has(`${FLOATING}${lowest}:${n}`)) {
    n++;
  }
  return `${FLOATING}${lowest}:${n}`;
}

export function isFloating(key: string): boolean {
  return key.startsWith(FLOATING);
}

/** Names of the elements whose number is not known and that can have this key. */
export function floatingAt(fields: ReadonlyMap<string, Value>, key: string): string[] {
  return isIndex(key) ? [...fields.keys()].filter((name) => isFloating(name) && lowestIndex(name)! <= Number(key)) : [];
}

/** PHP takes the key for a number. */
export function isIndex(key: string): boolean {
  return /^(?:0|[1-9]\d*)$/.test(key);
}

/** The lowest number the key of an element can be; null for a name. */
export function lowestIndex(key: string): number | null {
  const number = isFloating(key) ? key.slice(1, key.indexOf(":")) : key;
  return isIndex(number) ? Number(number) : null;
}

/**
 * Another description of the same value: `change` is made to what is known about the element at `keys`.
 * When it tells the outcome of a check (`isChecked`), it can also tell that the element is there.
 */
export function changeAt(value: Value, keys: readonly string[], change: (element: Value) => Value, isChecked = true): Value {
  if (keys.length === 0) {
    return change(value);
  }
  const container = value.fields ? value : { ...asContainer(value), truth: null, constant: null };
  const [key, ...deeper] = keys;
  const element = changeAt(elementAt(container, key), deeper, change, isChecked);
  const fields = new Map(container.fields).set(key, element);
  const isNew = fields.size > container.fields!.size;
  let { layout } = container;
  if (isChecked && layout.open.has(key)) {
    layout = { ...layout, open: new Set([...layout.open].filter((name) => name !== key)) };
  }
  if (isNew || (isChecked && layout.maybe.has(key))) {
    // With elements in places that are not known, this describes the one that is there, wherever it comes from.
    const isThere = isNew || container.rest ? isSet(element) !== false && element.truth !== false : isSet(element) === true;
    const maybe = new Set(layout.maybe);
    if (isThere) {
      maybe.delete(key);
    } else {
      maybe.add(key);
    }
    layout = { ...layout, maybe, isOrdered: layout.isOrdered && !isNew };
  }
  return { ...container, fields, layout };
}

const keyCache = new WeakMap<Value, Value>();

/** An array of which something is known, or input: when it has methods, it was made a collection. */
export function isCollection(v: Value): boolean {
  const isArray = v.fields !== null && ((v.rest !== null && v.rest !== UNKNOWN) || [...v.fields.keys()].some((key) => !key.startsWith("->")));
  return !v.object && v.kinds.length === 0 && (isArray || v.constant === "[]" || hasInput(flat(v)));
}

/** One of the keys of an array. */
export function keysOf(v: Value): Value {
  if (!v.fields) {
    return keySource(v);
  }
  let keys = keyCache.get(v);
  if (!keys) {
    const names = [...v.fields].filter(([, element]) => element !== REMOVED).map(([name]) => name);
    const isListed = names.length > 0 && names.length <= MAX_CONSTANTS && !names.some(isFloating);
    const known = names.every((name) => lowestIndex(name) !== null) ? CONSTANT : TRUSTED;
    const own = isListed ? { ...known, oneOf: names.map((name) => "=" + name.replace(/^->/, "")) } : known;
    keys = !v.rest && !v.keys ? own : names.length > 0 ? joinFlat(own, keySource(v)) : keySource(v);
    keyCache.set(v, keys);
  }
  return keys;
}

/** Where the keys of an array come from that are not among its `fields`. */
export function keySource(v: Value): Value {
  if (v.fields) {
    return v.keys ?? TRUSTED;
  }
  const f = flat(v);
  return hasInput(f) ? tainted(unsafeInput(f, null)) : f.trusted ? TRUSTED : UNKNOWN;
}

/** Keys as an array holds them: only if there is something to tell about them. */
export function heldKeys(keys: Value): Value | null {
  return keys.trusted && !keys.oneOf ? null : keys;
}

const nestingCache = new WeakMap<Value, number>();

function nestingOf(v: Value): number {
  if (!v.fields) {
    return 0;
  }
  let nesting = nestingCache.get(v);
  if (nesting === undefined) {
    nesting = 1 + elementsOf(v).reduce((max, element) => Math.max(max, nestingOf(element)), 0);
    nestingCache.set(v, nesting);
  }
  return nesting;
}

/** The value as an element `depth` levels down in an array. */
export function asElement(value: Value, depth = 1): Value {
  return nestingOf(value) + depth > MAX_NESTING ? flat(value) : value;
}

/** Array whose elements are all described by `element`, and its keys by `keys`. */
export function listOf(element: Value, keys: Value = TRUSTED): Value {
  return { ...BASE, fields: NO_FIELDS, rest: asElement(element), keys: heldKeys(keys), layout: UNPLACED };
}

/** The value as an array or object: what an assignment to one of its elements starts from. */
export function asContainer(v: Value | undefined): Value {
  if (v === undefined || (v.numeric && v.trusted)) {
    return EMPTY_ARRAY;
  }
  if (v.fields) {
    return v;
  }
  if (v.request) {
    return { ...v, fields: NO_FIELDS };
  }
  return { ...BASE, fields: NO_FIELDS, rest: elementOf(v), keys: heldKeys(keySource(v)), layout: UNPLACED, handle: v.handle };
}

/** Nothing is known about the value that only text, numbers and arrays have. */
export function mayBeObject(v: Value): boolean {
  if (v.fields) {
    const isObject = v.fields.size > 0 ? [...v.fields.keys()].every((key) => key.startsWith("->")) : v.layout === START;
    return isObject && v.constant === null;
  }
  return !v.str && v.fns.length === 0 && v.layout === START && !v.request && !v.trusted && !v.numeric && v.constant === null && !hasInput(v)
    && !isSafeAnywhere(v);
}

const objectCache = new WeakMap<Value, boolean>();

/** An element, at any depth, is an object that other variables may hold as well. */
export function holdsObjects(v: Value): boolean {
  if (!v.fields) {
    return false;
  }
  let holds = objectCache.get(v);
  if (holds === undefined) {
    holds = elementsOf(v).some((element) => element.handle !== null || holdsObjects(element));
    objectCache.set(v, holds);
  }
  return holds;
}

/** The value once `object` has changed, which it may be or hold. */
export function withObject(value: Value, object: Value, isCertain = object.handle!.isUnique): Value {
  if (value === object) {
    return value;
  }
  if (value.handle === object.handle) {
    return isCertain ? object : mergeValues(value, object)!;
  }
  if (canBeSame(value.handle, object.handle)) {
    return { ...mergeValues(value, object)!, object: value.object, kinds: value.kinds, handle: value.handle };
  }
  if (!holdsObjects(value)) {
    return value;
  }
  let fields = value.fields!;
  for (const [key, element] of value.fields!) {
    const changed = withObject(element, object, isCertain);
    if (changed !== element) {
      fields = fields === value.fields ? new Map(fields) : fields;
      (fields as Map<string, Value>).set(key, asElement(changed));
    }
  }
  const rest = value.rest && asElement(withObject(value.rest, object, false));
  return fields === value.fields && rest === value.rest ? value : { ...value, fields, rest };
}

/** Remembers the results of a function of two values: where paths meet, the same two are compared again and again. */
function remembered(work: (a: Value, b: Value) => Value): (a: Value, b: Value) => Value {
  const results = new WeakMap<Value, WeakMap<Value, Value>>();
  return (a, b) => {
    let known = results.get(a);
    if (!known) {
      known = new WeakMap();
      results.set(a, known);
    }
    let result = known.get(b);
    if (!result) {
      result = work(a, b);
      known.set(b, result);
    }
    return result;
  };
}

const CONTAINER_JOINS: Record<Preference, (a: Value, b: Value) => Value> = {
  riskier: remembered((a, b) => joinContainers(a, b, "riskier")),
  first: remembered((a, b) => joinContainers(a, b, "first")),
};

function mergeContainers(a: Value, b: Value, prefer: Preference): Value {
  return CONTAINER_JOINS[prefer](a, b);
}

function joinContainers(a: Value, b: Value, prefer: Preference): Value {
  const x = asContainer(a);
  const y = asContainer(b);
  let fields = x.fields!;
  if (x.fields !== y.fields) {
    const merged = new Map(fields);
    for (const key of [...x.fields!.keys(), ...y.fields!.keys()]) {
      const [own, other] = [x.fields!.get(key), y.fields!.get(key)];
      if (own !== other && merged.get(key) === own) {
        const [va, vb] = [own ?? x.rest, other ?? y.rest].map((v) => (v === REMOVED ? undefined : v ?? undefined));
        const value = join(va, vb, prefer) ?? REMOVED;
        merged.set(key, value === REMOVED || (own && other && va && vb) ? value : rewritten(value));
      }
    }
    fields = merged;
  }
  const joined = {
    ...BASE,
    request: x.request || y.request,
    fields,
    rest: join(x.rest ?? undefined, y.rest ?? undefined, prefer) ?? null,
    keys: heldKeys(joinFlat(keySource(x), keySource(y))),
    layout: joinLayouts(x, y, prefer),
    ...commonObject(a, b),
    ...common(a, b),
  };
  return prefer === "first" && y.layout.cuts > x.layout.cuts ? usedUp(joined) : joined;
}

/** An array that a loop takes elements from, like a queue: none is certain to be left, and each can have the number of any other. */
function usedUp(array: Value): Value {
  const elements = [...array.fields!].filter(([, value]) => value !== REMOVED);
  const any = elements.length > 1 ? rewritten(elements.map(([, value]) => value).reduce(mergeAlternatives)) : null;
  const fields = new Map(array.fields);
  elements.forEach(([key, value]) => fields.set(key, lowestIndex(key) === null ? value : any ?? value));
  let { high } = array.layout;
  if (any && elements.some(([key]) => lowestIndex(key) === null) && ![...fields.keys()].some(isFloating)) {
    fields.set(floatingKey(fields, 0), any); // one with a name gets a number when it is put back
    high = Infinity;
  }
  const all = new Set(fields.keys());
  return { ...array, fields, layout: { ...array.layout, maybe: all, open: all, low: 0, high, leading: 0 }, truth: null, constant: null, cases: null };
}

/** Which object both values are. Null can be left aside: nothing is called on it, and nothing written to it. */
function commonObject(a: Value, b: Value): Pick<Value, "object" | "kinds" | "handle"> {
  const [x, y] = [a.constant === "null" ? b : a, b.constant === "null" ? a : b];
  const classesOf = ({ kinds, object }: Value): readonly any[] => (kinds.length > 0 ? kinds : [object]);
  const kinds = x === y ? classesOf(x) : [...new Set([...classesOf(x), ...classesOf(y)])];
  const isKnown = kinds.length <= MAX_OBJECTS && kinds.some((kind) => kind !== null);
  return {
    object: kinds.length === 1 ? kinds[0] : null,
    kinds: kinds.length > 1 && isKnown ? kinds : BASE.kinds,
    handle: eitherOf(x.handle, y.handle),
  };
}

/** Identity of an object that is one of two. */
function eitherOf(a: Handle | null, b: Handle | null): Handle | null {
  if (a === b) {
    return a;
  }
  const objects = new Set([a, b].flatMap((handle) => (handle?.of ? [...handle.of] : handle ? [handle] : [])));
  const same = [a, b].find((handle) => handle?.of && handle.of.size === objects.size);
  return same ?? (objects.size > MAX_OBJECTS ? null : { isUnique: false, of: objects });
}

/** Two names for an object can stand for the same one. */
export function canBeSame(a: Handle | null, b: Handle | null): boolean {
  if (!a || !b || a === b) {
    return a !== null && a === b;
  }
  const others = b.of ?? new Set([b]);
  return [...a.of ?? [a]].some((handle) => others.has(handle));
}

/** The value as an object of each of the classes it can be of. */
export function instancesOf(value: Value): Value[] {
  return value.kinds.length > 0 ? value.kinds.map((object) => ({ ...value, object, kinds: BASE.kinds })) : [value];
}

/** How many elements without a name are known. */
function numberedIn({ fields }: Value): number {
  return [...fields!].filter(([key, value]) => value !== REMOVED && lowestIndex(key) !== null).length;
}

function joinLayouts(x: Value, y: Value, prefer: Preference): Layout {
  if (x.layout === y.layout && x.fields === y.fields) {
    return x.layout;
  }
  const maybe = new Set([...x.layout.maybe, ...y.layout.maybe]);
  let isOrdered = x.layout.isOrdered && y.layout.isOrdered;
  let isNew = false;
  const order = x.fields!.keys();
  for (const key of y.fields!.keys()) {
    if (key.startsWith("->")) {
      return START; // the properties of an object have no order
    }
    if (!x.fields!.has(key)) {
      if (y.fields!.get(key) !== REMOVED || x.rest || floatingAt(x.fields!, key).length > 0) {
        maybe.add(key);
        isNew = true;
      }
      continue;
    }
    let next = isOrdered ? order.next() : null;
    while (next && !next.done && next.value !== key) {
      next = order.next();
    }
    isOrdered = isOrdered && !isNew && !next?.done;
  }
  for (const [key, value] of x.fields!) {
    const other = y.fields!.get(key);
    const isNowhere = !other && value === REMOVED && !y.rest && floatingAt(y.fields!, key).length === 0;
    if (!isNowhere && (!other || (value === REMOVED) !== (other === REMOVED))) {
      maybe.add(key);
    }
  }
  const open = new Set([...x.layout.open, ...y.layout.open]);
  for (const key of maybe) {
    const [own, other] = [x.fields!, y.fields!].map((fields) => fields.has(key) || floatingAt(fields, key).length === 0);
    if (!own || !other) {
      open.add(key);
    }
  }
  // What one round of a loop adds, others can add as well.
  const isGrowing = prefer === "first" && (y.layout.high > x.layout.high || numberedIn(y) > numberedIn(x));
  return {
    maybe,
    open,
    isOrdered,
    low: Math.min(x.layout.low, y.layout.low),
    high: isGrowing ? Infinity : Math.max(x.layout.high, y.layout.high),
    cuts: Math.max(x.layout.cuts, y.layout.cuts),
    isList: x.layout.isList && y.layout.isList,
    // A round that puts elements in front moves the others: none of them has a certain place.
    leading: prefer === "first" && leadingOf(y) > leadingOf(x) ? 0 : Math.min(leadingOf(x), leadingOf(y)),
  };
}

// -------------------------------------------------------------------------
// Collapsing and joining
// -------------------------------------------------------------------------

const flatCache = new WeakMap<Value, Value>();

/**
 * Facts about a value as a whole, without its composition: what holds for every
 * element of an array, and for a composed string wherever it may be written.
 */
export function flat(v: Value): Value {
  if (!v.str && !v.fields) {
    return v;
  }
  let result = flatCache.get(v);
  if (!result) {
    if (v.str) {
      result = flatString(v.str);
    } else {
      const elements = elementsOf(v).map(flat);
      result = elements.length > 0 ? rewritten(elements.reduce(joinFlat)) : CONSTANT;
    }
    flatCache.set(v, result);
  }
  return result;
}

const elementCounts = new WeakMap<ReadonlyMap<string, Value>, number>();

/** Elements in an array or object, those in its elements as well. */
export function countElements({ fields }: Value): number {
  if (!fields) {
    return 0;
  }
  let count = elementCounts.get(fields);
  if (count === undefined) {
    count = fields.size;
    for (const element of fields.values()) {
      count += countElements(element);
    }
    elementCounts.set(fields, count);
  }
  return count;
}

/** The value, or an element of it, is user input that can do harm somewhere. */
export function holdsInput(value: Value): boolean {
  if (!value.fields) {
    return hasInput(flat(value));
  }
  for (const element of value.fields.values()) {
    if (holdsInput(element)) {
      return true;
    }
  }
  return value.rest !== null && holdsInput(value.rest);
}

/** The value, or an element of it, is user input now and was not before. */
export function gainsInput(before: Value | undefined, after: Value): boolean {
  if (!before || !after.fields || !before.fields) {
    return holdsInput(after) && !(before && holdsInput(before));
  }
  const { fields } = before;
  return [...after.fields].some(([key, value]) => value !== fields.get(key) && gainsInput(fields.get(key) ?? before.rest ?? undefined, value))
    || (after.rest !== null && after.rest !== before.rest && gainsInput(before.rest ?? undefined, after.rest));
}

/** Facts that hold for both of two collapsed values; user input of either is kept. */
export function joinFlat(a: Value, b: Value): Value {
  if (a === b) {
    return a;
  }
  const safe = isSafeAnywhere(a) && isSafeAnywhere(b);
  const [anyA, anyB] = [!safe && isNeutral(a), !safe && isNeutral(b)];
  const trusted = a.trusted && b.trusted;
  const numeric = a.numeric && b.numeric;
  const quoted = a.quoted && b.quoted;
  return {
    ...BASE,
    layout: a.layout === b.layout ? a.layout : START,
    taint: unionTaint(a.taint, b.taint),
    escapedTaint: unionTaint(a.escapedTaint, b.escapedTaint),
    quotedTaint: unionTaint(a.quotedTaint, b.quotedTaint),
    filteredTaint: unionTaint(a.filteredTaint, b.filteredTaint),
    trusted,
    numeric,
    quoted,
    plain: (a.plain || anyA) && (b.plain || anyB),
    identifier: (a.identifier || anyA) && (b.identifier || anyB),
    signed: (a.signed || anyA) && (b.signed || anyB),
    clean: safe && !trusted && !numeric && !quoted,
    escaped: !safe && canBeSafeIn(a, "'") && canBeSafeIn(b, "'"),
    limit: a.limit | b.limit,
    ...common(a, b),
  };
}

/** The constants a value is one of, or null when it can be something else. */
export function constantsOf({ constant, oneOf }: Value): readonly string[] | null {
  return constant !== null ? [constant] : oneOf;
}

/** The value as a key: only what it can be matters, not how it is put together. */
export function asKey(value: Value): Value {
  const constants = constantsOf(value);
  return constants ? { ...flat(value), oneOf: constants } : flat(value);
}

/** What two values have in common as conditions. */
function common(a: Value, b: Value): Pick<Value, "truth" | "constant" | "oneOf" | "isBoolean" | "not"> {
  const isSame = a.constant === b.constant;
  let oneOf = isSame && a.oneOf === b.oneOf ? a.oneOf : null;
  if (!oneOf && !(isSame && a.constant !== null)) {
    const [x, y] = [constantsOf(a), constantsOf(b)];
    const all = x && y && [...new Set([...x, ...y])];
    oneOf = all && all.length <= MAX_CONSTANTS ? all : null;
  }
  return {
    truth: a.truth === b.truth ? a.truth : null,
    constant: isSame ? a.constant : null,
    oneOf,
    isBoolean: a.isBoolean || b.isBoolean,
    not: a.not.length > 0 && b.not.length > 0 ? a.not.filter((c) => b.not.includes(c)) : BASE.not,
  };
}

/** The value, or null: a place that is not known may be empty. The text to show stays the same. */
export function orNull(v: Value): Value {
  const cases = v.cases && [...v.cases, { value: NULL, known: new Map() }];
  return v.truth === null && v.constant === null && !v.oneOf && !cases && v.not.length === 0 ? v : { ...v, ...common(v, NULL), cases };
}

/** Which text to show when two paths build different strings. */
type Preference = "riskier" | "first";

function join(a: Value | undefined, b: Value | undefined, prefer: Preference): Value | undefined {
  if (a === b || !b || b === NEVER) {
    return a ?? b;
  }
  if (!a || a === NEVER) {
    return b;
  }
  if (a.fields || b.fields) {
    return mergeContainers(a, b, prefer);
  }
  if (a.request || b.request) {
    return a.request ? a : b;
  }
  let shown: Value | null = null;
  if (a.str && b.str) {
    if (sameParts(a.str, b.str)) {
      // Not `a` itself, which may stand for what a variable was before a loop: `b` was assigned.
      return a.constant === b.constant && a.truth === b.truth && a.truth !== null ? a : { ...a, ...common(a, b), cases: null };
    }
    shown = prefer === "first" || riskOf(a.str) >= riskOf(b.str) ? a : b;
  } else if (isStatement(a) || isStatement(b)) {
    // Keep the readable statement; input of the other path is added to it.
    shown = a.str ? a : b;
  }
  if (shown) {
    const text = stringValue(withHiddenInput(shown.str!, shown === a ? b : a));
    return { ...text, ...common(a, b) };
  }
  const joined = { ...joinFlat(flat(a), flat(b)), ...commonObject(a, b), ...common(a, b) };
  const fns = [...new Set([...a.fns, ...b.fns])];
  return fns.length > 0 && fns.length <= MAX_FUNCTIONS ? { ...joined, fns } : joined;
}

/** Join of two possible values of the same variable (branches, loops). */
export function mergeValues(a: Value | undefined, b: Value | undefined): Value | undefined {
  return join(a, b, "riskier");
}

/** Value at the start of a loop body: before the loop, or from the previous round. */
export function mergeLoopEntry(before: Value | undefined, previousRound: Value | undefined): Value | undefined {
  return join(before, previousRound, "first");
}

/**
 * Value of an expression that picks one of two (`?:`, `??`, `match`). Unless they
 * are whole statements, different strings are not worth showing one of: the
 * expression itself stays visible in the SQL text.
 */
export function mergeAlternatives(a: Value | undefined, b: Value | undefined): Value {
  const merged = mergeValues(a, b) ?? UNKNOWN;
  if (!a || !b || !merged.str || (a.str && b.str && sameParts(a.str, b.str)) || a === NEVER || b === NEVER) {
    return merged;
  }
  return isStatement(merged) ? merged : { ...joinFlat(flat(a), flat(b)), ...common(a, b) };
}

/** `v` stored in the variable `name`: extends the path of the input it carries. */
export function withPath(v: Value, name: string): Value {
  if (!hasInput(v) && v.quotedTaint.length === 0) {
    return v;
  }
  const extend = (sources: readonly FlowSource[]): FlowSource[] =>
    sources.map((s) => ({ ...s, path: [...s.path, name].slice(-MAX_PATH) }));
  return { ...v, taint: extend(v.taint), escapedTaint: extend(v.escapedTaint), quotedTaint: extend(v.quotedTaint) };
}

// -------------------------------------------------------------------------
// Values as conditions
// -------------------------------------------------------------------------

/** Something is true (false) of a value, or that is not known (null). */
export type Test = (value: Value) => boolean | null;

export const isTrue: Test = ({ truth }) => truth;

export const isSet: Test = ({ truth, constant, not }) => {
  if (constant === "null") {
    return truth === null ? null : false;
  }
  return truth === true || (truth === false && constant !== null) || not.includes("null") || null;
};

export function negated(test: Test): Test {
  return (value) => {
    const holds = test(value);
    return holds === null ? null : !holds;
  };
}

/** `value == other`, or `===` when strict. */
export function equals(other: Value, strict: boolean): Test {
  return (value) => {
    if (other.constant !== null && value.not.includes(other.constant)) {
      return false;
    }
    if (value.truth === null || other.truth === null) {
      return null;
    }
    if (value.truth !== other.truth) {
      return false;
    }
    if (value.constant === null || other.constant === null) {
      return null;
    }
    return strict ? value.constant === other.constant && value.numeric === other.numeric : looselyEqual(value, other);
  };
}

/** `a == b` for two constants that are both true, or both false. */
function looselyEqual(a: Value, b: Value): boolean {
  if (a.constant === b.constant) {
    return true;
  }
  const texts = [a, b].filter((v) => fixedText(v) !== null);
  if (texts.length === 2) {
    const [x, y] = texts.map(fixedText).map((text) => (text!.trim() === "" ? NaN : Number(text)));
    return x === y;
  }
  // `null == ""` and `null == 0` hold, `null == "0"` and `[] == ""` do not.
  const [other] = [a, b].filter((v) => fixedText(v) === null);
  return texts.length === 0 || other.constant === "true" || other.constant === "false"
    || (other.constant === "null" && (texts[0].numeric || texts[0].constant === "="));
}

/** `value < number` and the like. */
export function compares(operator: string, number: number): Test {
  const holds = (x: number): boolean => {
    switch (operator) {
      case "<":
        return x < number;
      case "<=":
        return x <= number;
      case ">":
        return x > number;
      default:
        return x >= number;
    }
  };
  return ({ truth, constant }) => {
    if (truth === null || constant === "[]") {
      return null;
    }
    if (truth && constant === null) {
      // A counter that is not 0.
      return holds(1) === holds(Infinity) ? holds(1) : null;
    }
    const x = constant?.startsWith("=") ? Number(constant.slice(1)) : Number(truth);
    return Number.isNaN(x) ? null : holds(x);
  };
}

const SAFETY: ReadonlyArray<(value: Value) => boolean> = [
  isSafeAnywhere, (v) => v.escaped && v.plain, (v) => v.escaped, (v) => !hasInput(v), () => true,
];

/** The more telling one of two descriptions of the same value, or of each of its elements; `a` when they are equally good. */
export function bothHold(a: Value, b: Value): Value {
  if (a === b) {
    return a;
  }
  if (!a.fields || !b.fields) {
    const [x, y] = [a, b].map((v) => SAFETY.findIndex((holds) => holds(flat(v))));
    if ((!a.fields && !b.fields) || (x === 0 && !a.fields) || (y === 0 && !b.fields)) {
      return y < x ? b : a;
    }
  }
  return bothContainersHold(a, b);
}

const bothContainersHold = remembered((a, b) => {
  const [left, right] = [asContainer(a), asContainer(b)];
  const better = new Map<string, Value>();
  for (const key of left.fields === right.fields ? [] : [left, right].flatMap((v) => [...v.fields!.keys()])) {
    const [mine, other] = [fieldOf(left, key), fieldOf(right, key)];
    const value = mine === other || better.has(key) ? mine : bothHold(mine, other);
    if (value !== mine) {
      better.set(key, value);
    }
  }
  const rest = left.rest && right.rest ? bothHold(left.rest, right.rest) : null;
  const keys = bothHold(keySource(left), keySource(right));
  if (better.size === 0 && rest === left.rest && keys === keySource(left)) {
    return a;
  }
  const fields = new Map(left.fields);
  for (const key of [...right.fields!.keys(), ...better.keys()]) {
    fields.set(key, better.get(key) ?? fieldOf(left, key));
  }
  const [mine, others] = [left.layout, right.layout];
  const layout = {
    maybe: new Set([...fields.keys()].filter((key) => (
      (mine.maybe.has(key) || !left.fields!.has(key)) && (others.maybe.has(key) || !right.fields!.has(key))
    ))),
    open: new Set([...mine.open].filter((key) => !right.fields!.has(key) && !better.has(key))),
    isOrdered: mine.isOrdered && fields.size === left.fields!.size,
    low: Math.max(mine.low, others.low),
    high: Math.min(mine.high, others.high),
    cuts: Math.max(mine.cuts, others.cuts),
    isList: mine.isList || others.isList,
    leading: leadingOf(left),
  };
  const { object, kinds } = a.object || (a.kinds.length > 0 && !b.object) ? a : b;
  return { ...(a.fields ? a : b), fields, rest, keys: heldKeys(keys), layout, object, kinds, handle: a.handle ?? b.handle };
});

/** `a`, one of its elements or one of its keys holds input that `b` does not. */
export function addsInput(a: Value, b: Value): boolean {
  const [added, known] = [a, b].map((v) => [...flat(v).taint, ...(v.fields ? flat(keysOf(v)).taint : [])].map(({ variable }) => variable));
  return added.some((variable) => !known.includes(variable));
}

/** Truth of a value as PHP converts it to a boolean, in each case. */
export function asCondition(value: Value): Value {
  const convert = ({ truth }: Value): Value => (truth === null ? CONSTANT : truth ? TRUE : FALSE);
  return mapCases(value, convert);
}

/** Null or an empty text, which most functions take for the same. */
export function isNothing({ constant }: Value): boolean {
  return constant === "null" || constant === "=";
}

/** Result of converting a value to text. */
export function asString(value: Value): Value {
  const texts: Record<string, string> = { null: "", false: "", true: "1", "[]": "Array" };
  const convert = (v: Value): Value => (v.constant !== null && v.constant in texts ? literal(texts[v.constant]) : v);
  return value.cases || convert(value) !== value ? mapCases(value, convert) : value;
}

/** Result of converting a value to a number. */
export function asNumber(value: Value): Value {
  return mapCases(value, (v) => {
    const number = restricted(v, NUMERIC);
    if (v.truth === null || (v.constant === null && !v.numeric)) {
      return number;
    }
    const text = isNothing(v) ? "0" : fixedText(v) ?? (v.constant === null ? null : v.truth ? "1" : "0");
    if (text === null) {
      return { ...number, truth: v.truth };
    }
    return /^-?\d+(?:\.\d+)?$/.test(text) ? literal(text, true) : number;
  });
}

/** What count() or strlen() return: 0 when `isEmpty`. */
export function sizeOf(value: Value, isEmpty: Test): Value {
  return mapCases(value, (v) => {
    const empty = isEmpty(v);
    return empty === null ? NUMERIC : empty ? literal("0", true) : { ...NUMERIC, truth: true };
  });
}

/** Result of a function that treats a value in the same way in each of its cases. */
function mapCases(value: Value, convert: (value: Value) => Value): Value {
  return { ...convert(value), cases: value.cases?.map((c) => ({ ...c, value: convert(c.value) })) ?? null };
}

/** strlen() returns 0. */
export const isEmptyText: Test = ({ truth, constant }) => {
  if (truth === false) {
    return constant === null ? null : constant !== "=0";
  }
  return truth === null ? null : false;
};

/** An array whose elements were all found to be like `element`, and its keys like `key`. */
export function withElements(array: Value, element: Value | null, key: Value | null): Value {
  const container = asContainer(array);
  const keys = key ? bothHold(keySource(container), key) : keySource(container);
  return {
    ...container,
    fields: element ? new Map([...container.fields!].map(([k, v]) => [k, bothHold(v, element)])) : container.fields,
    rest: element && container.rest ? bothHold(container.rest, element) : container.rest,
    keys: heldKeys(keys),
  };
}
