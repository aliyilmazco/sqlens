/**
 * What the declarations of a file say before any of its code is followed: which
 * functions may bring in user input, change an object or give something else each
 * time, and of which classes the objects are that properties hold.
 */

import { Changers, isPropertyLookup, parameterName, propertyWrites, SKIP_KEYS, typeNames } from "./coreAst";

/** Names of variables, functions and methods that bring in user input, and words in the names of others that do. */
const MAY_READ_INPUT_RE = new RegExp(
  "\\$_[A-Z]|\\$HTTP_|\\$argv\\b|php://|STDIN|request|input|param|header|cookie|segment|query_var|uri_string|getenv|getopt|readline", "i"
);

/** User input may come in here. Whether it does shows when the code is followed. */
export function mayReadInput(code: string): boolean {
  return MAY_READ_INPUT_RE.test(code);
}

/** The code assigns to properties, maybe to one whose name is in a variable (`$this->$key = ...`). */
export function writesProperties(code: string, changers: Changers): boolean {
  return propertyWrites(code, changers).size > 0 || /\$this->(?:\$|\{)/.test(code);
}

/** The code assigns to a property whose name is not written there. */
export function writesAnyProperty(code: string): boolean {
  return /(?:->\s{0,9}(?:\$\w+|\{[^{}]{0,200}\})|::\$(?:\$\w+|\{[^{}]{0,200}\}))\s{0,9}(?:\[[^\]]{0,200}\]\s{0,9}){0,8}(?:[-+*/.%&|^]|\*\*|\?\?)?=(?![=>])/.test(code);
}

/** Functions without a name in a piece of code. */
export function closuresIn(node: any): any[] {
  if (!node || typeof node !== "object") {
    return [];
  }
  if (Array.isArray(node)) {
    return node.flatMap(closuresIn);
  }
  if (node.kind === "closure" || node.kind === "arrowfunc") {
    return [node];
  }
  return Object.keys(node).flatMap((key) => (SKIP_KEYS.has(key) ? [] : closuresIn(node[key])));
}

/** From where methods can be called in a piece of code. */
export interface CallSites {
  /** Calls by the name of the method, in lower case. */
  readonly counts: ReadonlyMap<string, number>;
  /** Names in quotes: `[$this, 'compare']`. */
  readonly quoted: ReadonlySet<string>;
  /** `$this->$name()` */
  readonly isDynamic: boolean;
}

export function callSites(code: string): CallSites {
  const counts = new Map<string, number>();
  for (const [, name] of code.matchAll(/(?:->|::)\s{0,20}(\w+)\s{0,20}\(/g)) {
    counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1);
  }
  return {
    counts,
    quoted: new Set([...code.matchAll(/['"](?:\w+::)?(\w+)['"]/g)].map(([, name]) => name.toLowerCase())),
    isDynamic: /(?:->|::)\s{0,20}(?:\$\w+|\{[^{}]{0,200}\})\s{0,20}\(/.test(code),
  };
}

/** Names (in lower case) of the functions whose code meets a condition, and of those that call one of them. */
export function namesReaching(functions: Iterable<readonly [string, string]>, meets: (code: string) => boolean): ReadonlySet<string> {
  const found = new Set<string>();
  const callers: Array<{ name: string; called: readonly string[] }> = [];
  for (const [name, code] of functions) {
    if (meets(code)) {
      found.add(name);
    } else {
      callers.push({ name, called: [...code.matchAll(/(\w+)\s{0,20}\(/g)].map(([, callee]) => callee.toLowerCase()) });
    }
  }
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const { name, called } of callers) {
      if (called.some((callee) => found.has(callee))) {
        found.add(name);
      }
    }
  }
  return found;
}

/** Functions and methods that give something else each time, by their names. */
const MOVING_FUNCTION_RE = new RegExp(
  "^(?:array_(?:shift|pop|splice|rand)|next|prev|each|strtok|f(?:gets|getc|getss|getcsv|read|scanf)|[gb]z(?:gets|getc|getss|read)|read(?:line|dir)"
    + "|stream_get_(?:line|contents)|(?:stream_)?socket_recv\\w*|socket_read|(?:mt_)?rand|random_int|\\w+_fetch(?:_\\w+)?)$"
);
const MOVING_METHOD_RE = /^(?:next|prev|previous|shift|pop|dequeue|extract|advance|consume|poll|receive|recv|f?(?:gets|getc|getcsv)|fread|fscanf|(?:get|read)line|fetch\w*)$/;
/** What stands before the name, the name, and how the arguments start. */
const CALL_RE = /(\$this\s{0,9}->|\b(?:self|static|parent)\s{0,9}::|->|::|\$)?\s{0,9}\b(\w+)\s{0,9}\(\s{0,9}(\d|\)|\.\.\.\s{0,9}\))?/gi;

interface NamedCall {
  readonly before: string;
  readonly name: string;
  readonly start: string;
}

function namedCalls(code: string): NamedCall[] {
  return [...code.matchAll(CALL_RE)]
    .map(([, before = "", name, start = ""]) => ({ before: before.replace(/\s+/g, "").toLowerCase(), name: name.toLowerCase(), start }))
    .filter(({ start }) => !start.startsWith("..."));
}

/** Code without the spaces around signs. */
const squeeze = (code: string): string => code.replace(/\s+/g, " ").replace(/ ?([^\w$ ]) ?/g, "$1");

/** Where a place that a piece of code mentions ends, with the keys and properties after it. */
function endOfPlace(code: string, start: number): number {
  let end = start;
  for (;;) {
    const property = /^(?:->|\?->)\w+(?!\w|\()/.exec(code.slice(end, end + 100));
    if (property) {
      end += property[0].length;
      continue;
    }
    if (code[end] !== "[") {
      return end;
    }
    let depth = 0;
    do {
      depth += code[end] === "[" ? 1 : code[end] === "]" ? -1 : 0;
      end++;
    } while (depth > 0 && end < code.length);
  }
}

/**
 * A function changes something that outlives it (a static or global variable, a property, a reference) and that its
 * result depends on the next time: `return $list[$this->position++];`. What it only fills once does not count.
 */
function dependsOnEarlierRuns(head: string, body: string): boolean {
  const code = squeeze(body);
  const listed = [...code.matchAll(/\b(?:static|global) (\$[^;]{1,500});/g)].flatMap(([, list]) => list.match(/\$\w+/g) ?? []);
  const references = [...head.matchAll(/&\s{0,9}(?:\.\.\.\s{0,9})?(\$\w+)/g)].map(([, name]) => name);
  const others = code.match(/\$this->\w+\b(?!\()|\b\w+::\$\w+|\$GLOBALS\[['"]\w+['"]\]/g) ?? [];
  const own = code.replace(/\b(?:static|global) \$[^;]{0,500};/g, ";");
  return [...new Set([...listed, ...references, ...others])].some((place) => {
    let [isRead, isCounted, isWritten, isFilledOnce] = [false, false, false, false];
    for (let at = own.indexOf(place); at >= 0; at = own.indexOf(place, at + place.length)) {
      if (/\w/.test(own[at + place.length] ?? "")) {
        continue;
      }
      const end = endOfPlace(own, at + place.length);
      const [before, after] = [own.slice(Math.max(0, at - 12), at), own.slice(end, end + 9)];
      if (/(?:isset\(|empty\(|is_null\(|!|null[!=]==?|\bif\()$/i.test(before) || /^(?:[!=]==?(?:null|false)|\?\?|\|\|)/i.test(after)) {
        isFilledOnce = true;
      } else if (/(?:\+\+|--)$/.test(before) || /^(?:\+\+|--)/.test(after)) {
        isCounted = true;
        isRead = isRead || !(/(?:^|[;{}])(?:\+\+|--)?$/.test(before) && /^(?:\+\+|--)?;/.test(after));
      } else if (/^(?:[-+*/.%&|^]|\*\*)=/.test(after) || /\bunset\($/i.test(before)) {
        isCounted = true;
      } else if (/^=(?![=>])/.test(after)) {
        if (!isRead && end === at + place.length) {
          isFilledOnce = true; // it is new in each run
        }
        isWritten = true;
      } else {
        isRead = true;
      }
    }
    return isRead && (isCounted || (isWritten && !isFilledOnce));
  });
}

/** The calls that give something else each time in a file with these functions and methods; closures have the name `$`. */
export class MovingCalls {
  private readonly declared = new Map<string, boolean>();

  constructor(functions: ReadonlyArray<{ name: string; head: string; body: string }>) {
    for (const { name, head, body } of functions) {
      this.declared.set(name, this.declared.get(name) || dependsOnEarlierRuns(head, body));
    }
    const calls = functions.map(({ name, body }) => ({ name, called: namedCalls(body) }));
    for (let isComplete = false; !isComplete;) {
      isComplete = true;
      for (const { name, called } of calls) {
        if (!this.declared.get(name) && called.some((call) => this.isMoving(call))) {
          this.declared.set(name, true);
          isComplete = false;
        }
      }
    }
  }

  /** A piece of code has a value that is another one the next time, whatever its variables hold. */
  isIn(code: string): boolean {
    return /\+\+|--/.test(code) || namedCalls(code).some((call) => this.isMoving(call));
  }

  private isMoving({ before, name, start }: NamedCall): boolean {
    if (before === "$") {
      return this.declared.get("$") ?? false;
    }
    const known = this.declared.get(name);
    if (known || before === "" || /^(?:\$this|self|static)/.test(before)) {
      return known ?? (before === "" ? MOVING_FUNCTION_RE : MOVING_METHOD_RE).test(name);
    }
    return MOVING_METHOD_RE.test(name) || (name === "read" && start !== "");
  }
}

/** The class of the objects that a property, or each element of one, holds. */
export interface HeldClass {
  /** `self`, `static`, a name, or a type. */
  readonly reference: any;
  readonly isElement: boolean;
}

/** The class of the object that an expression makes, or gets as a parameter with a type. */
function madeClass(node: any, types: ReadonlyMap<string, any>): any {
  switch (node?.kind) {
    case "new":
      return node.what;
    case "variable":
      return types.get("$" + node.name) ?? null;
    case "assign":
      return madeClass(node.right, types);
    case "retif":
      return madeClass(node.trueExpr ?? node.test, types) ?? madeClass(node.falseExpr, types);
    case "bin":
      return madeClass(node.left, types) ?? madeClass(node.right, types);
    default:
      return null;
  }
}

/** Name under which a class keeps `$this->name` and `self::$name`. */
function propertyName(node: any): string | null {
  if (isPropertyLookup(node) && node.what?.kind === "variable" && node.what.name === "this" && typeof node.offset?.name === "string") {
    return node.offset.kind === "identifier" ? "->" + node.offset.name : null;
  }
  const isStatic = node?.kind === "staticlookup" && node.offset?.kind === "variable" && typeof node.offset.name === "string";
  return isStatic ? "self::$" + node.offset.name : null;
}

/**
 * Classes of the objects that methods assign to properties: `$this->repo = $repo ?? new Repo($db)`.
 * Other values can get there as well, but nothing is called on those. A property for objects of several
 * classes is left out.
 */
export function heldClasses(methods: Iterable<any>): Map<string, HeldClass> {
  const found = new Map<string, HeldClass | null>();
  const nameOf = (reference: any): string => String(reference?.name ?? reference?.kind).toLowerCase();
  const search = (node: any, types: ReadonlyMap<string, any>): void => {
    if (node.kind === "assign") {
      const isElement = node.left?.kind === "offsetlookup";
      const name = propertyName(isElement ? node.left.what : node.left);
      const reference = name && madeClass(node.right, types);
      if (name && reference) {
        const known = found.get(name);
        const isSame = known === undefined || (known?.isElement === isElement && nameOf(known.reference) === nameOf(reference));
        found.set(name, isSame ? { reference, isElement } : null);
      }
    }
    for (const key in node) {
      const child = SKIP_KEYS.has(key) ? null : node[key];
      for (const item of Array.isArray(child) ? child : [child]) {
        if (item && typeof item === "object") {
          search(item, types);
        }
      }
    }
  };
  for (const method of methods) {
    const types = new Map<string, any>();
    for (const param of method.arguments ?? []) {
      const names = typeNames(param?.type).filter((name) => name !== "null");
      if (names.length === 1) {
        types.set(parameterName(param) ?? "", { kind: "name", name: names[0] });
      }
    }
    search(method.body, types);
  }
  return new Map([...found].filter((entry): entry is [string, HeldClass] => entry[1] !== null));
}

/** Properties (`name`) and methods (`name()`) of its own object that code uses. */
export function usedMembers(code: string): Set<string> {
  return new Set([...code.matchAll(/(?:\$this->|self::|static::)\$?(\w+)(\s{0,20}\()?/g)].map(([, name, call]) => (call ? `${name.toLowerCase()}()` : name)));
}
