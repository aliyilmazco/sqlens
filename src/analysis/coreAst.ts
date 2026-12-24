/** What the data-flow engine needs to know about the nodes php-parser makes. */

import { PARAMETER_NAMES } from "./coreBuiltins";

export const NUMERIC_TYPES = new Set(["int", "integer", "float", "double", "bool", "boolean", "null", "false", "true"]);

export const SKIP_KEYS = new Set(["loc", "kind", "leadingComments", "trailingComments", "attrGroups"]);

export interface CalleeInfo {
  kind: "function" | "method" | "static" | "dynamic";
  /** Name as written (no namespace). */
  name: string;
  lower: string;
  /** Node whose position is the callee name. */
  nameNode: any;
  /** Receiver expression for method calls. */
  receiver: any;
  /** Class name (last segment) for static calls. */
  className: string;
}

export function lastSegment(name: string): string {
  const idx = name.lastIndexOf("\\");
  return idx === -1 ? name : name.slice(idx + 1);
}

export function isPropertyLookup(node: any): boolean {
  return node?.kind === "propertylookup" || node?.kind === "nullsafepropertylookup";
}

export function isLookup(node: any): boolean {
  return node?.kind === "offsetlookup" || isPropertyLookup(node);
}

/** Callee of a call node. */
export function describeCallee(node: any): CalleeInfo {
  const what = node?.what;
  const empty: CalleeInfo = { kind: "dynamic", name: "", lower: "", nameNode: what ?? node, receiver: null, className: "" };
  if (!what || what.parenthesizedExpression) {
    return empty; // `($this->callback)($x)` calls what the property holds
  }
  if (what.kind === "name" && typeof what.name === "string") {
    const name = lastSegment(what.name);
    return { kind: "function", name, lower: name.toLowerCase(), nameNode: what, receiver: null, className: "" };
  }
  if (isPropertyLookup(what) && what.offset?.kind === "identifier" && typeof what.offset.name === "string") {
    const name = what.offset.name;
    return { kind: "method", name, lower: name.toLowerCase(), nameNode: what.offset, receiver: what.what, className: "" };
  }
  if (what.kind === "staticlookup" && what.offset?.kind === "identifier" && typeof what.offset.name === "string") {
    const name = what.offset.name;
    const className = what.what?.kind === "name" && typeof what.what.name === "string"
      ? lastSegment(what.what.name)
      : "";
    return { kind: "static", name, lower: name.toLowerCase(), nameNode: what.offset, receiver: what.what, className };
  }
  return empty;
}

/** Arguments by position, with named arguments / spreads unwrapped; null for one that is left out. */
export function callArguments(node: any): any[] {
  if (!Array.isArray(node?.arguments)) {
    return [];
  }
  const names = node.arguments.some((arg: any) => arg?.kind === "namedargument") ? PARAMETER_NAMES[describeCallee(node).lower] ?? [] : [];
  const args: any[] = [];
  for (const arg of node.arguments) {
    if (arg?.kind === "namedargument") {
      const position = names.indexOf(String(arg.name?.name ?? arg.name));
      args[position === -1 ? args.length : position] = arg.value;
    } else {
      args.push(arg?.kind === "variadic" ? arg.what : arg);
    }
  }
  return Array.from(args, (arg) => arg ?? null);
}

export function parameterName(param: any): string | null {
  const name = param?.name;
  if (typeof name === "string") {
    return "$" + name;
  }
  return name?.kind === "identifier" && typeof name.name === "string" ? "$" + name.name : null;
}

export function typeNames(type: any): string[] {
  if (!type) {
    return [];
  }
  if (Array.isArray(type.types)) {
    return type.types.flatMap(typeNames);
  }
  return typeof type.name === "string" ? [lastSegment(type.name).toLowerCase()] : [];
}

export function isNumericType(type: any): boolean {
  const names = typeNames(type);
  return names.length > 0 && names.every((t) => NUMERIC_TYPES.has(t));
}

/** Name of a class, trait, interface or enum, in lower case. */
export function className(node: any): string {
  return String(node.name?.name ?? node.name ?? "").toLowerCase();
}

/** A property or method that has no visibility is public, too. */
export function isPublic(member: any): boolean {
  return !member.visibility || member.visibility === "public";
}

/** `self::LIMIT`, but not `self::class`. */
export function isConstantLookup(node: any): boolean {
  return node?.kind === "staticlookup" && node.offset?.kind === "identifier" && node.offset.name !== "class";
}

export function isLiteral(node: any): boolean {
  return node?.kind === "string" || node?.kind === "number" || node?.kind === "boolean" || node?.kind === "nullkeyword";
}

/** Nothing to find below this node, and nothing it does to the variables. */
export function isLeaf(node: any): boolean {
  switch (node?.kind) {
    case "variable":
      return typeof node.name === "string";
    case "entry":
      return !node.key && isLeaf(node.value);
    case "string":
    case "number":
    case "boolean":
    case "nullkeyword":
    case "name":
    case "identifier":
    case "nowdoc":
    case "magic":
    case "typereference":
    case "inline":
    case "noop":
      return true;
    default:
      return false;
  }
}

/** The limit argument of preg_replace() lets it replace all matches. */
export function isEverywhere(limit: any): boolean {
  return !limit || limit.kind === "nullkeyword"
    || (limit.kind === "unary" && limit.type === "-") || (limit.kind === "number" && Number(limit.value) === -1);
}

/** `a && b && c` for `&&` / `and` (or `||` / `or`) as its terms. */
export function chainTerms(node: any, isAnd: boolean): any[] {
  const terms: any[] = [];
  let first = node;
  for (; first?.kind === "bin" && chainKind(first) === isAnd; first = first.left) {
    terms.push(first.right);
  }
  return [first, ...terms.reverse()];
}

/** `a . b . c` as its operands. */
export function joinedOperands(node: any): any[] {
  const operands: any[] = [];
  let first = node;
  for (; first?.kind === "bin" && first.type === "."; first = first.left) {
    operands.push(first.right);
  }
  return [first, ...operands.reverse()];
}

/** The parts of an expression that give the values it is made of, in the order in which they run. */
export function operandsOf(node: any): any[] {
  switch (node.kind) {
    case "bin":
      return node.type === "." ? joinedOperands(node) : [node.left, node.right];
    case "array":
      return (node.items ?? []).flatMap((item: any) => (item?.kind === "entry" ? [item.key, item.value] : [item?.kind === "variadic" ? item.what : item]));
    case "encapsed":
      return (node.value ?? []).map((piece: any) => (piece?.kind === "encapsedpart" ? piece.expression : piece));
    case "call":
    case "new":
      return [node.what, ...(node.arguments ?? []).map((arg: any) => (arg?.kind === "namedargument" ? arg.value : arg?.kind === "variadic" ? arg.what : arg))];
    default:
      return [];
  }
}

/** True for a logical "and", false for an "or", null for other operators. */
export function chainKind(node: any): boolean | null {
  switch (node.type) {
    case "&&":
    case "and":
      return true;
    case "||":
    case "or":
      return false;
    default:
      return null;
  }
}

/** Variables that a closure shares with the code around it: `use (&$list)`. */
export function variablesByReference(closure: any): string[] {
  const uses: any[] = closure.uses ?? [];
  return uses.filter((use) => use?.kind === "variable" && use.byref && typeof use.name === "string").map((use) => "$" + use.name);
}

/** `name(...)`: not a call, but a function made of one. */
export function isCallableSyntax(node: any): boolean {
  return node?.arguments?.[0]?.kind === "variadicplaceholder";
}

/** Functions and methods of PHP that change arguments: from which position to which one. */
const CHANGING_FUNCTIONS: ReadonlyMap<string, readonly [number, number]> = new Map<string, readonly [number, number]>([
  ..."array_push array_unshift array_splice array_shift array_pop array_walk array_walk_recursive settype shuffle sort rsort asort arsort ksort krsort usort uasort uksort natsort natcasesort"
    .split(" ").map((name) => [name, [0, 1]] as const),
  ["array_multisort", [0, Infinity]], ["parse_str", [1, 2]], ["mb_parse_str", [1, 2]], ["preg_match", [2, 3]], ["preg_match_all", [2, 3]],
  ["sscanf", [2, Infinity]], ["bind_result", [0, Infinity]], ["mysqli_stmt_bind_result", [1, Infinity]], ["bindcolumn", [1, 2]],
]);
const MAX_ARGUMENTS_TEXT = 1_000;

/** Source texts of the arguments that start at a position of the code. */
function argumentTexts(code: string, start: number): string[] {
  const texts: string[] = [];
  let depth = 0;
  let quote = "";
  let from = start;
  for (let i = start; i < code.length && i < start + MAX_ARGUMENTS_TEXT; i++) {
    const ch = code[i];
    if (quote) {
      if (ch === "\\") {
        i++;
      } else if (ch === quote) {
        quote = "";
      }
    } else if (ch === "'" || ch === "\"") {
      quote = ch;
    } else if (ch === "," && depth === 0) {
      texts.push(code.slice(from, i));
      from = i + 1;
    } else if ("([{".includes(ch)) {
      depth++;
    } else if (")]}".includes(ch) && --depth < 0) {
      return [...texts, code.slice(from, i)];
    }
  }
  return texts;
}

/** Functions that change arguments: from which position to which one, and what a call of one looks like. */
export interface Changers {
  readonly positions: ReadonlyMap<string, readonly [number, number]>;
  readonly call: RegExp;
}

function changersOf(positions: ReadonlyMap<string, readonly [number, number]>): Changers {
  return { positions, call: new RegExp(`\\b(${[...positions.keys()].join("|")})\\s{0,20}\\(`, "gi") };
}

const PHP_CHANGERS = changersOf(CHANGING_FUNCTIONS);

/** The functions of PHP that change arguments, and those declared in `code` with parameters by reference. */
export function changersIn(code: string): Changers {
  const own = new Map<string, readonly [number, number]>();
  for (const match of code.matchAll(/\bfunction\s+&?\s*(\w+)\s*\(/gi)) {
    const texts = argumentTexts(code, match.index + match[0].length);
    const changed = texts.flatMap((text, i) => (/&\s*(?:\.\.\.\s*)?\$/.test(text) ? [i, text.includes("...") ? Infinity : i + 1] : []));
    if (changed.length > 0) {
      const name = match[1].toLowerCase();
      const [from, to] = own.get(name) ?? CHANGING_FUNCTIONS.get(name) ?? [Infinity, 0];
      own.set(name, [Math.min(from, ...changed), Math.max(to, ...changed)]);
    }
  }
  return own.size > 0 ? changersOf(new Map([...CHANGING_FUNCTIONS, ...own])) : PHP_CHANGERS;
}

/** Pieces of code in which properties stand for places that get a value: targets of `foreach` and `list()`, references, arguments of `sort()`. */
function targetTexts(code: string, changers: Changers): string[] {
  const texts = [
    /\bas\s([^){]{1,200})\)/g,
    /(?:\blist\s{0,9}\(|(?<![\w\])"']\s{0,3})\[)((?:[^;[\]()]|\[[^;[\]]{0,100}\]|\([^;()]{0,100}\)){0,300})[\])]\s{0,9}=(?![=>])/g,
    /(?<!&)&\s{0,9}((?:\$\w+\s{0,9}->|\w+::\$)\w+)/g,
  ].flatMap((pattern) => [...code.matchAll(pattern)].map(([, text]) => text));
  for (const match of code.matchAll(changers.call)) {
    const changed = argumentTexts(code, match.index + match[0].length).slice(...changers.positions.get(match[1].toLowerCase())!);
    texts.push(...changed.map((text) => /^\s*(?:\$\w+|\w+)\s*(?:->|::\$)\w+/.exec(text)?.[0] ?? ""));
  }
  return texts;
}

/** Properties written in a piece of code (`->name =`, `::$name['x'] .=`, `sort($this->name)`), and whether they are its own (`$this`, `self`). */
function writtenProperties(code: string, changers: Changers): Array<{ name: string; isOwn: boolean }> {
  const PROPERTY_RE = /(\$this\s{0,20}->|\b(?:self|static)::\$)(\w+)|(?:->|::\$)(\w+)/g;
  const found = (match: RegExpMatchArray): { name: string; isOwn: boolean } => ({ name: match[2] ?? match[3], isOwn: match[2] !== undefined });
  const assignment = /\s{0,20}(?:\[[^\]]{0,200}\]\s{0,20}){0,8}(?:[-+*/.%&|^]|\*\*|\?\?)?=(?![=>])/y;
  const assigned = [...code.matchAll(PROPERTY_RE)].filter((match) => {
    assignment.lastIndex = match.index + match[0].length;
    return assignment.test(code);
  });
  return [...assigned, ...targetTexts(code, changers).flatMap((text) => [...text.matchAll(PROPERTY_RE)])].map(found);
}

/** A variable, or the property or element of it that is named. */
const PLACE = "\\$\\w+(?:\\s{0,9}->\\s{0,9}\\w+|\\s{0,9}\\[\\s{0,9}['\"]?\\w{1,40}['\"]?\\s{0,9}\\])?";
const ASSIGNMENT = `(${PLACE})(?:\\[[^;=]{0,99}\\]|->\\w+){0,4}\\s{0,9}(?:[-+*/.%&|^]|\\*\\*|\\?\\?)?=(?![=>])([^;]{1,2000})`;
const MAX_ASSIGNMENTS = 60;

/**
 * For how many rounds a value that the body of a loop assigns waits in variables on its way to others,
 * at most `limit`: two for `$c = $b; $b = trim($a); $a = next($list);`.
 */
export function roundsWaited(body: string, limit: number): number {
  const placesIn = (text: string): string[] => (text.match(new RegExp(PLACE, "g")) ?? []).map((place) => place.replace(/[\s'"]+/g, ""));
  const rootOf = (place: string): string => place.match(/^\$\w+/)![0];
  const assignments = [...body.matchAll(new RegExp(ASSIGNMENT, "g"))].slice(0, MAX_ASSIGNMENTS)
    .map(([, target, value]) => ({ target: placesIn(target)[0], value, sources: [...new Set(placesIn(value))] }));
  const waits = assignments.map(({ target: origin, value }, start) => {
    const reached = new Map([[rootOf(origin), new Set([origin])]]);
    const isReached = (place: string): boolean => {
      const root = rootOf(place);
      const places = reached.get(root);
      return places !== undefined && (place === root || places.has(root) || places.has(place));
    };
    /** Go on from an assignment to the end of the round; true when the value has got further. */
    const pass = (from: number): boolean => {
      let isFurther = false;
      for (const { target, sources } of assignments.slice(from)) {
        const root = rootOf(target);
        if (!reached.get(root)?.has(target) && sources.some(isReached)) {
          reached.set(root, (reached.get(root) ?? new Set()).add(target));
          isFurther = true;
        }
      }
      return isFurther;
    };
    pass(start + 1);
    let rounds = 0;
    while (/[$(]/.test(value) && rounds < limit && pass(0)) {
      rounds++;
    }
    return rounds;
  });
  return Math.max(0, ...waits);
}

/** Names of the properties written in a piece of code, with the number of times. */
export function propertyWrites(code: string, changers: Changers = PHP_CHANGERS): Map<string, number> {
  const writes = new Map<string, number>();
  writtenProperties(code, changers).forEach(({ name }) => writes.set(name, (writes.get(name) ?? 0) + 1));
  return writes;
}

/** Names of the properties of other objects than `$this` that the code writes. */
export function foreignWrites(code: string, changers: Changers): Set<string> {
  return new Set(writtenProperties(code, changers).filter(({ isOwn }) => !isOwn).map(({ name }) => name));
}
