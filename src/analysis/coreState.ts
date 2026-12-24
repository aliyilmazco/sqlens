/**
 * Variables of one PHP scope at one point of the program, with cheap forks for
 * branches.
 *
 * Every assignment gives a variable a new version. What is learned about a value
 * later (`if (is_numeric($id))`) belongs to the version it was learned for, and
 * so ends with the next assignment.
 *
 * Where paths meet, a variable that tells them apart (`$ok`, `$errors`) remembers
 * what is known on each of them: its value gets `cases` (see coreValue.ts).
 */

import { assignPath } from "./coreArray";
import {
  bothHold, Case, changeAt, countElements, elementAt, fieldOf, flat, holdsInput, isFloating, joinFlat, Knowledge, Known,
  Handle, mergeAlternatives, mergeValues, NEVER, REMOVED, UNKNOWN, Value, withObject,
} from "./coreValue";

/** An element that was assigned after a variable had this version; the others are still as they were. */
interface Edit {
  readonly version: number;
  readonly key: string;
}

interface Slot {
  readonly value: Value | undefined;
  readonly version: number;
  /** Oldest first. */
  readonly edits: readonly Edit[];
  /** An argument of the call being followed: this is its value, not just one it can have. */
  readonly given: boolean;
  /** On some of the paths that met here the variable had no value (yet, or any more). */
  readonly missing: boolean;
  /** The parts of it whose value takes those paths into account, by their keys: `` for the variable itself. */
  readonly told: readonly string[];
}

/** A variable, or an element or property of one. */
export interface Place {
  readonly name: string;
  readonly keys: readonly string[];
}

/** One way in which a value can come about where paths meet. */
interface Variant {
  readonly path: FlowState;
  readonly value: Value;
  readonly known: Knowledge;
}

/** Counts changes, so that results computed from a state can be reused until it changes. */
export interface Clock {
  time: number;
  /** Value that a variable which other functions see as well has before the code assigns it. */
  readonly shared: (name: string) => Value | undefined;
}

export type Merge = (a: Value | undefined, b: Value | undefined) => Value | undefined;

const UNASSIGNED: Slot = { value: undefined, version: 0, edits: [], given: false, missing: false, told: [] };
const NOTHING: Knowledge = new Map();

/** Facts about expressions kept at a time; the oldest is forgotten first. */
const MAX_FACTS = 64;
const MAX_EDITS = 8;
/** Variables remembered for each case. */
const MAX_VARYING = 16;
/** Elements of an array or object that is remembered for each case: larger ones take too much time and memory. */
const MAX_VARYING_SIZE = 100;
/** Variables and elements that get cases where paths meet. */
const MAX_TELLING = 8;
const MAX_CASES = 6;
/** Levels of an array or object searched for them (`$this->errors`, `$result['ok']`). */
const MAX_TELLING_DEPTH = 2;
/** Paths that are joined at once. */
const MAX_JOINED = 32;

/** Input of either of two values, where UNKNOWN stands for none. */
function joinInput(a: Value, b: Value): Value {
  return a === UNKNOWN ? b : b === UNKNOWN ? a : joinFlat(a, b);
}

/** Knowledge is kept by the name of a variable (`$id`, `self::$id`) or the source text of a lookup or call. */
function isVariable(key: string): boolean {
  return !/[[({>]/.test(key);
}

/** Variables that are the same ones in other functions: superglobals, static properties, `global $x`. */
function isShared(name: string): boolean {
  return name.startsWith("$_") ? /^\$_[A-Z]/.test(name) : name.includes("::");
}

/** What is known in all of these cases. */
export function commonKnowledge([first, ...others]: readonly Case[]): Knowledge {
  if (others.length === 0) {
    return first.known;
  }
  const common = new Map<string, Known>();
  for (const [key, { value, versions }] of first.known) {
    const rest = others.map((c) => c.known.get(key));
    if (rest.every((known) => known && [...versions].every(([name, version]) => known.versions.get(name) === version))) {
      common.set(key, { value: rest.reduce((joined, known) => mergeValues(joined, known!.value)!, value), versions });
    }
  }
  return common;
}

/** The same cases, or when there are many, one for each outcome that a test of the value can have. */
export function fewerCases(cases: readonly Case[]): readonly Case[] {
  if (cases.length <= MAX_CASES) {
    return cases;
  }
  return [true, false, null].map((truth) => cases.filter(({ value }) => value.truth === truth)).filter((group) => group.length > 0)
    .map((group) => ({ value: group.map(({ value }) => value).reduce((a, b) => mergeValues(a, b)!), known: commonKnowledge(group) }));
}

/** Values with the same condition cannot be told apart by a test. */
function conditionOf(value: Value | undefined): string {
  if (!value || value.truth === null) {
    return "?" + (value?.not.join() ?? "");
  }
  return value.constant ?? String(value.truth);
}

/** A value that comes about in one of several ways, each with the state it does so in. */
export function joinChoices(choices: ReadonlyArray<{ value: Value; path: FlowState }>): Value {
  const cases = choices.flatMap(({ value, path }): Case[] => {
    const known = path.changes();
    return value.cases?.map((c) => ({ value: c.value, known: new Map([...known, ...c.known]) })) ?? [{ value, known }];
  });
  const joined = choices.map(({ value }) => value).reduce(mergeAlternatives, NEVER);
  const isTelling = cases.length <= MAX_CASES && cases.some(({ known }) => known.size > 0)
    && new Set(cases.map(({ value }) => conditionOf(value))).size > 1;
  return isTelling ? { ...joined, cases } : joined;
}

function groupBy(variants: readonly Variant[], keyOf: (value: Value) => string): Variant[][] {
  const groups = new Map<string, Variant[]>();
  for (const variant of variants) {
    const key = keyOf(variant.value);
    groups.set(key, [...(groups.get(key) ?? []), variant]);
  }
  return [...groups.values()];
}

/** The parts of a variable whose values on these paths a test can tell apart. */
function tellingPlaces(name: string, valuesOnPaths: ReadonlyArray<Value | undefined>): Place[] {
  const places: Place[] = [];
  const search = (keys: readonly string[], values: ReadonlyArray<Value | undefined>): void => {
    if (places.length >= MAX_TELLING || values.every((v) => v === values[0])) {
      return;
    }
    if (values.some((v) => v?.cases) || new Set(values.map(conditionOf)).size > 1) {
      places.push({ name, keys });
    }
    if (keys.length < MAX_TELLING_DEPTH) {
      for (const key of new Set(values.flatMap((v) => [...(v?.fields?.keys() ?? [])]))) {
        if (!isFloating(key)) {
          search([...keys, key], values.map((v) => v && elementAt(v, key)));
        }
      }
    }
  };
  search([], valuesOnPaths);
  return places;
}

/** Elements that were assigned since a version, or null when more than elements has changed. */
function editsSince(slot: Slot, version: number): string[] | null {
  if (slot.version === version) {
    return [];
  }
  const index = slot.edits.findIndex((edit) => edit.version === version);
  return index === -1 ? null : slot.edits.slice(index).map((edit) => edit.key);
}

/** The versions all of `slots` come from, with the elements that at least one of them has changed since. */
function commonEdits(slots: readonly Slot[]): Edit[] {
  return [...slots[0].edits.map((edit) => edit.version), slots[0].version].flatMap((version) => {
    const edited = slots.map((slot) => editsSince(slot, version));
    return edited.includes(null) ? [] : [...new Set(edited.flat())].map((key) => ({ version, key: key! }));
  }).slice(-MAX_EDITS);
}

export class FlowState {
  private readonly local = new Map<string, Slot>();
  /** What is known about expressions that are not plain variables or elements with a fixed key. */
  private facts: Knowledge;
  /** Variables that are another name for something else (`$b = &$a['x'];`, `global $db;`). */
  private references: ReadonlyMap<string, Place>;
  /** Input that may have been written to any variable (extract(), `$$name = ...`); UNKNOWN when there is none. */
  private anyVariable: Value;
  /** The scope is that of the script, not of a function. */
  readonly isGlobal: boolean;
  /** The code after this point is not reached on this path (return, throw, break, ...). */
  dead = false;
  /** Time of the last change. */
  changed = 0;

  constructor(private readonly parent: FlowState | null, private readonly clock: Clock, isGlobal = false) {
    this.facts = parent?.facts ?? NOTHING;
    this.references = parent?.references ?? new Map();
    this.anyVariable = parent?.anyVariable ?? UNKNOWN;
    this.isGlobal = parent?.isGlobal ?? isGlobal;
  }

  /** The nearest state with the same content: results computed there hold here, too. */
  get origin(): FlowState {
    let st: FlowState = this;
    while (st.parent && st.isUntouched(st.parent)) {
      st = st.parent;
    }
    return st;
  }

  /** The state a function (or the script) has started with: the same for all paths through one run of it. */
  get root(): FlowState {
    let st: FlowState = this;
    while (st.parent) {
      st = st.parent;
    }
    return st;
  }

  private isUntouched(parent: FlowState): boolean {
    return this.local.size === 0 && this.facts === parent.facts && this.references === parent.references
      && this.anyVariable === parent.anyVariable;
  }

  private touch(): number {
    this.changed = ++this.clock.time;
    return this.changed;
  }

  private slot(name: string): Slot {
    for (let st: FlowState | null = this; st; st = st.parent) {
      const slot = st.local.get(name);
      if (slot) {
        return slot;
      }
    }
    return UNASSIGNED;
  }

  /** Slot of a variable, which may be another name for something else. */
  private read(name: string): Slot {
    const place = this.references.get(name);
    if (!place) {
      return this.slot(name);
    }
    const slot = this.slot(place.name);
    return place.keys.length === 0
      ? slot
      : { ...slot, value: place.keys.reduce((value: Value | undefined, key) => value && fieldOf(value, key), slot.value) };
  }

  get(name: string): Value | undefined {
    return this.read(name).value;
  }

  /** The variable that this is a name for: another one after `global $x` or `$x = &$y`. */
  originOf(name: string): string {
    return this.references.get(name)?.name ?? name;
  }

  /** Number of the assignment that gave the variable its value; 0 when there was none. */
  version(name: string): number {
    return this.read(name).version;
  }

  /** The variable still has the value that the call being followed, or the round for one element of a list, started with. */
  isGiven(name: string): boolean {
    return this.read(name).given;
  }

  /** Value of a variable that is not assigned in this scope. */
  get unassigned(): Value {
    return this.anyVariable;
  }

  /** Assign a variable (`undefined` unsets it); `element`: only this element of it has changed. */
  set(name: string, value: Value | undefined, element: string | null = null): void {
    const place = this.references.get(name);
    if (place && place.keys.length > 0) {
      this.write(place.name, assignPath(this.slot(place.name).value, place.keys.map((key) => ({ key })), value ?? REMOVED), place.keys[0]);
    } else {
      this.write(place?.name ?? name, value, element);
    }
  }

  private write(name: string, value: Value | undefined, element: string | null, given = false): void {
    this.leaveTwins(name);
    const { version, edits, missing } = this.slot(name);
    this.local.set(name, {
      value,
      version: this.touch(),
      edits: element === null ? [] : [...edits, { version, key: element }].slice(-MAX_EDITS),
      given,
      missing: missing && element !== null, // its other elements are no more certain than before
      told: missing && element !== null ? [""] : [],
    });
  }

  /** Set a parameter to the argument of a call, or the variable of a loop to the element that a round is about. */
  bind(name: string, value: Value): void {
    this.write(name, value, null, true);
  }

  /** End a variable; what it is another name for keeps its value, and so does another name for it. */
  unset(name: string): void {
    if (this.references.has(name)) {
      this.separate(name);
    } else {
      this.release({ name, keys: [] });
    }
    this.write(name, undefined, null);
  }

  /** A place is about to go: the other names for it, or for something in it, have their values on their own from now on. */
  release({ name, keys }: Place): void {
    const target = this.references.get(name);
    const [storage, path] = target ? [target.name, [...target.keys, ...keys]] : [name, keys];
    const held = [...this.references].filter(([, place]) => place.name === storage && path.every((key, i) => place.keys[i] === key))
      .sort(([, a], [, b]) => a.keys.length - b.keys.length);
    if (held.length === 0) {
      return;
    }
    const slots = new Map(held.map(([other]) => [other, this.read(other)]));
    const references = new Map(this.references);
    const homes: Place[] = [];
    for (const [other, place] of held) {
      const home = homes.find((h) => h.keys.every((key, i) => place.keys[i] === key));
      if (home) {
        references.set(other, { name: home.name, keys: place.keys.slice(home.keys.length) });
      } else {
        homes.push({ name: other, keys: place.keys });
        references.delete(other);
        this.local.set(other, slots.get(other)!);
      }
    }
    this.references = references;
    this.touch();
  }

  /** Record more precise knowledge about the current value of a variable. */
  refine(name: string, value: Value): void {
    const place = this.references.get(name);
    const storage = place?.name ?? name;
    const slot = this.slot(storage);
    const keys = place?.keys ?? [];
    this.local.set(storage, {
      ...slot,
      value: keys.length > 0 ? changeAt(slot.value ?? UNKNOWN, keys, () => value) : value,
    });
    this.touch();
  }

  /**
   * Give a variable without a value the one it is known to have, on every path
   * since it was unset, or from the start if it was never assigned: a branch that
   * learns more about it must not hide it from the others.
   */
  seed(name: string, value: Value): void {
    if (this.get(name) === undefined) {
      const storage = this.references.get(name)?.name ?? name;
      let origin: FlowState = this;
      while (origin.parent && !origin.local.has(storage)) {
        origin = origin.parent;
      }
      origin.refine(name, value);
    }
  }

  /** Note which object a place holds, on every path: this is a name for it, nothing that was found out. */
  identify({ name, keys }: Place, handle: Handle): void {
    const place = this.references.get(name);
    const storage = place?.name ?? name;
    const path = [...place?.keys ?? [], ...keys];
    const { version } = this.slot(storage);
    for (let st: FlowState | null = this; st; st = st.parent) {
      const slot = st.local.get(storage);
      if (slot?.value && slot.version === version) {
        st.local.set(storage, { ...slot, value: changeAt(slot.value, path, (value) => ({ ...value, handle }), false) });
        st.touch();
      }
    }
  }

  /** An object has changed (`key`: only this property of it), and so has what every variable that holds it. */
  updateObject(object: Value, key: string | null): void {
    for (const name of this.names()) {
      const { value } = this.slot(name);
      const updated = value && withObject(value, object);
      if (value && updated !== value) {
        this.write(name, updated, value.handle === object.handle ? key : null);
      }
    }
  }

  /** The variables that have been assigned since this state was made from another one. */
  changedNames(origin: FlowState): string[] {
    return [...this.names()].filter((name) => this.version(name) !== origin.version(name));
  }

  /** The objects of a class that variables hold. */
  objectsOf(declaration: any): Value[] {
    const values = [...this.names()].map((name) => this.get(name));
    return [...new Set(values)].filter((value): value is Value => value !== undefined && value.object === declaration);
  }

  /** The variables that have been assigned. */
  private names(): Set<string> {
    const names = new Set<string>();
    for (let st: FlowState | null = this; st; st = st.parent) {
      for (const name of st.local.keys()) {
        names.add(name);
      }
    }
    return names;
  }

  /** Give a variable the value, and the version, that one has in another scope. */
  adopt(name: string, from: FlowState, source = name): void {
    this.local.set(name, { ...from.read(source), given: false });
    this.touch();
  }

  /** Variables of this state that other functions see as well. */
  get sharedNames(): string[] {
    return [...this.names()].filter(isShared);
  }

  /** Make the variable `name` another name of `place`. */
  refer(name: string, place: Place): void {
    const target = this.references.get(place.name);
    const storage = target ? { name: target.name, keys: [...target.keys, ...place.keys] } : place;
    if (storage.name !== name) {
      this.references = new Map(this.references).set(name, storage);
      this.touch();
    }
  }

  private separate(name: string): void {
    if (this.references.has(name)) {
      const references = new Map(this.references);
      references.delete(name);
      this.references = references;
    }
  }

  // ---------------------------------------------------------------------
  // Knowledge
  // ---------------------------------------------------------------------

  /** Known value of a variable or expression, as far as it still holds. */
  private current(key: string, { value, versions, twin }: Known): Value | undefined {
    let result = (twin === undefined ? undefined : this.get(twin)) ?? value;
    for (const [name, version] of versions) {
      const edited = editsSince(this.read(name), version);
      if (!edited || (key !== name && edited.some((element) => key.includes(element.replace("->", ""))))) {
        return undefined;
      }
      const now = edited.length > 0 && key === name ? this.get(name) : undefined;
      if (now) {
        result = edited.reduce((v, element) => changeAt(v, [element], () => fieldOf(now, element)), result);
      }
    }
    return result;
  }

  /** What is known about expressions; null when that is nothing. */
  get knownExpressions(): Knowledge | null {
    return this.facts.size > 0 ? this.facts : null;
  }

  fact(expression: string): Value | undefined {
    const known = this.facts.get(expression);
    return known && this.current(expression, known);
  }

  setFact(expression: string, value: Value, variables: Iterable<string>, twin?: string): void {
    this.keepFact(expression, { value, versions: new Map([...variables].map((name) => [name, this.version(name)])), twin });
  }

  /** The variable that has the value of an expression, see `Known.twin`. */
  twinOf(expression: string): string | undefined {
    return this.fact(expression) && this.facts.get(expression)!.twin;
  }

  /** The variable that is a reference to an element, `$v` in `foreach ($a as $k => &$v)` to `$a[$k]`. */
  referenceTo(expression: string): string | undefined {
    const twin = this.twinOf(expression);
    return twin !== undefined && !this.facts.get(expression)!.versions.has(twin) ? twin : undefined;
  }

  /** The expressions that have the value of a variable. */
  sameAs(name: string): string[] {
    return [...this.facts].filter(([key, { twin }]) => twin === name && this.fact(key)).map(([key]) => key);
  }

  /** The variable changes, but not the expressions that have had the same value. */
  private leaveTwins(name: string): void {
    for (const [key, known] of this.facts) {
      if (known.twin === name && known.versions.has(name)) {
        const value = this.current(key, known);
        const facts = new Map(this.facts);
        if (value) {
          facts.set(key, { value, versions: new Map([...known.versions].filter(([variable]) => variable !== name)) });
        } else {
          facts.delete(key);
        }
        this.facts = facts;
      }
    }
  }

  /** `expression`, a variable or an element of it, may have changed since the variable had this version. */
  hasChanged(name: string, version: number, expression: string): boolean {
    const edited = editsSince(this.read(name), version);
    return !edited || (expression === name ? edited.length > 0 : edited.some((element) => expression.includes(element.replace("->", ""))));
  }

  private keepFact(expression: string, known: Known): void {
    const facts = new Map([...this.facts].filter(([key, fact]) => key !== expression && this.current(key, fact)));
    if (facts.size >= MAX_FACTS) {
      facts.delete(facts.keys().next().value!);
    }
    this.facts = facts.set(expression, known);
    this.touch();
  }

  /** Value of a variable or expression on this path when, in addition, something else is known. */
  private valueGiven(key: string, known: Knowledge): Value | undefined {
    const own = isVariable(key) ? this.get(key) ?? this.unassigned : this.fact(key);
    const entry = known.get(key);
    const value = entry && this.current(key, entry);
    return own && value ? bothHold(value, own) : value ?? own;
  }

  /** What this fork knows that the state it was made from does not. */
  changes(): Knowledge {
    const known = new Map<string, Known>();
    for (const [name, { value, version }] of this.local) {
      known.set(name, { value: value ?? this.unassigned, versions: new Map([[name, version]]) });
    }
    for (const [expression, fact] of this.facts) {
      if (this.parent?.facts.get(expression) !== fact) {
        known.set(expression, fact);
      }
    }
    return known;
  }

  /** What some knowledge says about a variable or expression, if it still holds. */
  valueIn(knowledge: Knowledge, key: string): Value | undefined {
    const known = knowledge.get(key);
    return known && this.current(key, known);
  }

  /** Take over what still holds of some knowledge. */
  learn(knowledge: Knowledge): void {
    for (const [key, known] of knowledge) {
      const value = this.current(key, known);
      if (!value) {
        continue;
      }
      if (isVariable(key)) {
        const own = this.get(key);
        this.refine(key, own ? bothHold(value, own) : value);
      } else {
        this.keepFact(key, known);
      }
    }
  }

  /** Any variable may now hold this input. */
  taintAll(input: Value): void {
    for (const name of this.names()) {
      const { value } = this.slot(name);
      if (value && name !== "$this" && !name.startsWith("$_") && !name.includes("::") && !value.request) {
        this.write(name, joinFlat(flat(value), input), null);
      }
    }
    this.anyVariable = joinInput(this.anyVariable, input);
    this.touch();
  }

  // ---------------------------------------------------------------------
  // Paths
  // ---------------------------------------------------------------------

  fork(): FlowState {
    return new FlowState(this, this.clock);
  }

  /** Copy of this state as a live, direct fork of `base`, one of its ancestors. */
  relativeTo(base: FlowState): FlowState {
    const chain: FlowState[] = [];
    for (let st: FlowState | null = this; st && st !== base; st = st.parent) {
      chain.unshift(st);
    }
    const out = new FlowState(base, this.clock);
    for (const st of chain) {
      out.absorb(st);
    }
    return out;
  }

  /** Adopt a forked child's changes (the other path cannot reach this point). */
  absorb(child: FlowState): void {
    for (const [name, slot] of child.local) {
      this.local.set(name, slot);
    }
    this.facts = child.facts;
    this.references = child.references;
    this.anyVariable = child.anyVariable;
    this.touch();
  }

  /** Go on with what `path` has changed since `base`, instead of what was changed here since then. */
  replaceBy(path: FlowState, base: FlowState): void {
    for (const name of this.relativeTo(base).local.keys()) {
      if (!path.local.has(name)) {
        this.local.set(name, base.slot(name));
      }
    }
    this.absorb(path);
    this.dead = false;
  }

  /** Join forked children (and optionally the current state) into this state. */
  mergeFrom(children: readonly FlowState[], includeSelf: boolean, merge: Merge = mergeValues): void {
    const paths: readonly FlowState[] = includeSelf ? [this, ...children] : children;
    if (paths.length < 2) {
      children.forEach((child) => this.absorb(child));
      return;
    }
    if (children.length > MAX_JOINED) {
      // In steps: each of the paths may have changed another variable.
      const joined: FlowState[] = [];
      for (let i = 0; i < children.length; i += MAX_JOINED) {
        const path = this.fork();
        path.mergeFrom(children.slice(i, i + MAX_JOINED), false, merge);
        joined.push(path);
      }
      this.mergeFrom(joined, includeSelf, merge);
      return;
    }
    const names = new Set(children.flatMap((c) => [...c.local.keys()]));
    const references = new Map(paths[0].references);
    for (const { references: others } of paths) {
      for (const name of others === paths[0].references ? [] : [...references.keys(), ...others.keys()]) {
        if (others.get(name) !== paths[0].references.get(name)) {
          references.delete(name);
          names.add(name);
        }
      }
    }
    for (const name of [...names].filter(isShared)) {
      const untouched = paths.filter((path) => path.version(name) === 0 && path.get(name) === undefined);
      const value = untouched.length > 0 ? this.clock.shared(name) : undefined;
      untouched.forEach((path) => value && path.local.set(name, { ...UNASSIGNED, value }));
    }
    const joined = new Map<string, Slot>();
    for (const name of names) {
      joined.set(name, this.joinSlots(name, paths.map((p) => p.read(name)), merge));
    }
    const versionOf = (name: string): number => {
      const storage = references.get(name)?.name ?? name;
      return (joined.get(storage) ?? this.slot(storage)).version;
    };
    const facts = FlowState.joinFacts(paths, versionOf);
    this.addCases(paths, joined, versionOf);
    for (const [name, slot] of joined) {
      this.local.set(name, slot);
    }
    this.facts = facts;
    this.references = references;
    this.anyVariable = paths.map((p) => p.anyVariable).reduce(joinInput);
    this.touch();
  }

  /** What is known about a variable or expression in all of these cases, or null. */
  private static joinKnown(key: string, variants: readonly Variant[], versionOf: (name: string) => number): Known | null {
    const values = variants.map(({ path, known }) => path.valueGiven(key, known));
    if (values.includes(undefined)) {
      return null;
    }
    const { path, known } = variants[0];
    const fact = known.get(key) ?? path.facts.get(key);
    const names = isVariable(key) ? [key] : [...fact!.versions.keys()].filter((name) => name !== fact!.twin);
    return {
      value: values.reduce((a, b) => mergeValues(a, b))!,
      versions: new Map(names.map((name) => [name, versionOf(name)])),
    };
  }

  private static joinFacts(paths: readonly FlowState[], versionOf: (name: string) => number): Knowledge {
    const [{ facts }] = paths;
    if (paths.every((p) => p.facts === facts)) {
      return facts;
    }
    const variants = paths.map((path): Variant => ({ path, value: UNKNOWN, known: NOTHING }));
    const joined = new Map<string, Known>();
    for (const [key, fact] of facts) {
      const isTwin = fact.twin !== undefined && paths.every((path) => path.facts.get(key) === fact && path.fact(key));
      const known = isTwin ? fact : FlowState.joinKnown(key, variants, versionOf);
      if (known) {
        joined.set(key, known);
      }
    }
    return joined;
  }

  private joinSlots(name: string, slots: readonly Slot[], merge: Merge): Slot {
    const value = slots.map((slot) => slot.value).reduce((a, b) => merge(a, b));
    const given = slots.every((slot) => slot.given);
    const missing = value !== undefined && slots.some((slot) => slot.missing || slot.value === undefined);
    if (slots.some((slot) => slot.version !== slots[0].version)) {
      return { value, version: this.touch(), edits: commonEdits(slots), given, missing, told: [] };
    }
    // The same value on all paths: what is known about it cannot become less.
    const own = this.slot(name);
    const isOwn = own.version === slots[0].version && own.value !== undefined && value !== undefined;
    return { ...slots[0], value: isOwn ? bothHold(own.value!, value!) : value, given, missing };
  }

  /**
   * Let the variables that tell the paths apart remember what the others hold on
   * each of them. This concerns only variables with user input.
   */
  private addCases(paths: readonly FlowState[], joined: Map<string, Slot>, versionOf: (name: string) => number): void {
    const changed = [...joined.keys()].filter((name) => paths.some((p) => p.get(name) !== paths[0].get(name)));
    const isSmall = (name: string): boolean => {
      const value = (joined.get(name) ?? this.slot(name)).value;
      return value === undefined || countElements(value) <= MAX_VARYING_SIZE;
    };
    const varying = changed.filter((name) => {
      const { value } = joined.get(name)!;
      return value !== undefined && holdsInput(value) && isSmall(name);
    }).slice(0, MAX_VARYING);
    const expressions = paths.some((p) => p.facts !== paths[0].facts) ? paths.flatMap((p) => [...p.facts.keys()]) : [];

    for (const { name, keys } of changed.flatMap((n) => tellingPlaces(n, paths.map((p) => p.get(n)))).slice(0, MAX_TELLING)) {
      const variants = paths.flatMap((path): Variant[] => {
        const slot = path.read(name);
        const value = keys.reduce((v: Value | undefined, key) => v && elementAt(v, key), slot.value);
        const found = value && (value.cases?.map((c): Variant => ({ path, ...c })) ?? [{ path, value, known: NOTHING }]);
        return found && (!slot.missing || slot.told.includes(keys.join(" "))) ? found : [...found ?? [], { path, value: UNKNOWN, known: NOTHING }];
      });
      if (varying.length + expressions.length === 0 && variants.every((v) => v.known.size === 0)) {
        continue;
      }
      const groups = groupBy(variants, conditionOf);
      const cases = (groups.length > MAX_CASES ? groupBy(variants, ({ truth }) => String(truth)) : groups).map((group): Case => {
        const known = new Map<string, Known>();
        for (const key of new Set([...varying, ...expressions, ...group.flatMap((v) => [...v.known.keys()])])) {
          const entry = known.size < 2 * MAX_VARYING && isSmall(key) ? FlowState.joinKnown(key, group, versionOf) : null;
          if (entry && entry.value !== (joined.get(key) ?? this.slot(key)).value) {
            known.set(key, entry);
          }
        }
        return { value: group.map((v) => v.value).reduce((a, b) => mergeValues(a, b)!), known };
      });
      const slot = joined.get(name)!;
      if (cases.length > 1 && cases.some(({ known }) => known.size > 0)) {
        const value = changeAt(slot.value ?? UNKNOWN, keys, (v) => ({ ...v, cases }), false);
        joined.set(name, { ...slot, value, told: [...slot.told, keys.join(" ")] });
      }
    }
  }
}
