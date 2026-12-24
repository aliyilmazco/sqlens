/**
 * Arrays of the PHP data-flow engine: which element stands where after an array
 * was written to, sorted, or put together with another one.
 */

import {
  asContainer, asElement, asKey, constantsOf, elementOf, elementsOf, EMPTY_ARRAY, fieldOf, fixedText, flat, floatingAt, floatingKey, gapless,
  heldKeys, holdsInput, isFloating, isGapless, isIndex, joinFlat, keySource, Layout, leadingOf, listOf, literal, lowestIndex, MAX_NESTING,
  mergeAlternatives, mergeValues, NULL, orNull, REMOVED, rewritten, storedAt, TRUSTED, UNKNOWN, Value,
} from "./coreValue";

const MAX_FIELDS = 512;
/** Most elements that a callback is followed for one by one. */
const MAX_MAPPED = 16;
/** Appended elements kept apart, so that a list of SQL pieces can be joined in order. */
const MAX_LIST = 64;

/** One step of a path to an element: a known key, an append (`[]`), or a key only known at run time. */
export interface PathStep {
  key: string | null;
  /** Value of a run-time key. */
  keyValue?: Value;
  /** The key is a constant of another file, taken for a name that no other key has. */
  isNamed?: boolean;
  /** The key is the name of a property. */
  isProperty?: boolean;
}

/** The keys a run-time key can be, or null when it can be any. */
function keysUnder({ keyValue, isProperty }: PathStep): string[] | null {
  const constants = keyValue ? constantsOf(keyValue) : null;
  return constants?.every((c) => c.startsWith("="))
    ? constants.map((c) => (isProperty ? "->" : "") + c.slice(1))
    : null;
}

/** A run-time key of which no list is known can be this one. */
function canBeKey({ keyValue, isNamed, isProperty }: PathStep, name: string): boolean {
  return !isNamed && name.startsWith("->") === !!isProperty && (lowestIndex(name) !== null || !keyValue?.numeric);
}

/** Which elements get new numbers: all of them, those without a name, or none. */
type Numbering = "all" | "unnamed" | "none";

/** Puts an array together element by element, numbered as PHP does it. */
class ArrayBuilder {
  private readonly fields: Map<string, Value>;
  private readonly maybe: Set<string>;
  private readonly open: Set<string>;
  private rest: Value | undefined;
  private keys: Value;
  private isOrdered: boolean;
  private low: number;
  private high: number;
  private cuts: number;
  private isList: boolean;
  private leading: number;

  constructor(private readonly start: Value = EMPTY_ARRAY) {
    const { maybe, open, isOrdered, low, high, cuts, isList } = start.layout;
    this.fields = new Map(start.fields);
    this.maybe = new Set(maybe);
    this.open = new Set(open);
    this.rest = start.rest ?? undefined;
    this.keys = keySource(start);
    this.isOrdered = isOrdered;
    this.low = low;
    this.high = high;
    this.cuts = cuts;
    this.isList = isList;
    this.leading = leadingOf(start);
  }

  /** An element at the end, or (`from`) at any place from this number on. */
  append(value: Value, isCertain = true, from: number | null = null): void {
    if (this.fields.size >= MAX_FIELDS) {
      this.addOthers(value);
      return;
    }
    const lowest = from ?? this.low;
    const isPlaced = from === null && this.low === this.high;
    if (!isPlaced) {
      this.refillFrom(lowest);
    }
    this.put(isPlaced ? String(lowest) : floatingKey(this.fields, lowest), value, isCertain);
    this.low += isCertain ? 1 : 0;
    this.high++;
  }

  /** An element with this key: it replaces an earlier one, if it is there itself. */
  set(key: string, value: Value, isCertain = true): void {
    const field = this.fields.get(key);
    const earlier = field === REMOVED ? undefined : field;
    const isNext = this.low === this.high && key === String(this.low);
    this.isList = this.isList && value !== REMOVED && isIndex(key) && (isNext || Number(key) < this.low);
    if (!field && this.fields.size >= MAX_FIELDS) {
      this.addOthers(value);
      return;
    }
    const other = isCertain ? undefined : earlier ?? this.rest;
    if (field ? this.maybe.has(key) : isIndex(key) && [...this.fields.keys()].some(isFloating)) {
      this.isOrdered = false; // an element that was there already keeps its place
    }
    this.put(key, other ? mergeAlternatives(other, value) : value, isCertain || (!!earlier && !this.maybe.has(key)));
    if (isIndex(key) && value !== REMOVED) {
      this.low = isCertain ? Math.max(this.low, Number(key) + 1) : this.low;
      this.high = Math.max(this.high, Number(key) + 1);
    }
  }

  /**
   * An element whose key is only known at run time, or null to unset it: any
   * element this key fits may be replaced by what `change` makes of it.
   */
  setUnder(step: PathStep, change: (current: Value | undefined) => Value): void {
    const names = keysUnder(step);
    if (names) {
      for (const name of names) {
        this.set(name, change(storedAt(this.build(), name)), names.length === 1);
      }
      return;
    }
    this.isList = false;
    for (const [name, field] of this.fields) {
      if (!canBeKey(step, name)) {
        continue;
      }
      if (field === REMOVED) {
        const added = change(undefined);
        if (added !== REMOVED) {
          this.put(name, added, false);
        }
        continue;
      }
      const changed = change(field);
      this.fields.set(name, changed !== REMOVED && holdsInput(changed) ? mergeValues(field, changed)! : rewritten(field));
      if (changed === REMOVED) {
        this.maybe.add(name);
      }
    }
    const element = change(this.rest);
    if (element !== REMOVED) {
      this.addOthers(element);
      this.keys = joinFlat(this.keys, asKey(step.keyValue ?? TRUSTED));
    }
  }

  /** Elements of which only the kind is known. */
  addOthers(value: Value): void {
    this.refillFrom(this.low);
    this.rest = mergeValues(this.rest, value);
    this.high = Infinity;
  }

  /** The elements of another array, which replace those with the same key. */
  add(source: Value, numbering: Numbering): void {
    const { fields, rest, layout } = source;
    const isRenumbered = (key: string): boolean => numbering === "all" || (numbering === "unnamed" && lowestIndex(key) !== null);
    const from = layout.isOrdered ? null : this.low;
    const { isList, leading } = this;
    const others = new Map(fields);
    let isMoved = false;
    for (const key of rest ? [...fields!.keys()].slice(0, leadingOf(source)) : []) {
      if (isRenumbered(key)) {
        this.append(others.get(key)!);
      } else {
        this.set(key, others.get(key)!);
      }
      others.delete(key);
    }
    if (rest) {
      for (const [key, field] of this.fields) {
        if (!isRenumbered(key) && !fields!.has(key)) {
          this.fields.set(key, mergeAlternatives(field, rest));
        }
      }
      this.addOthers(rest);
    }
    if (layout.high === Infinity) {
      this.high = Infinity; // a loop may have added more elements than are listed
    }
    for (const [key, value] of others) {
      const isCertain = !layout.maybe.has(key);
      if (value === REMOVED) {
        continue;
      }
      if (isRenumbered(key)) {
        isMoved ||= this.low < (lowestIndex(key) ?? 0);
        this.append(value, isCertain, from);
      } else if (isFloating(key)) {
        this.float(value, isCertain, lowestIndex(key)!);
      } else {
        this.set(key, value, isCertain);
        if (layout.open.has(key)) {
          this.open.add(key);
        }
      }
    }
    if (numbering === "none") {
      this.high = Math.max(this.high, layout.high);
    }
    if (numbering !== "all") {
      this.keys = joinFlat(this.keys, keySource(source));
      const isNumbered = !rest && [...fields!].every(([key, value]) => value === REMOVED || isRenumbered(key));
      this.isList = isList && (layout.isList || isNumbered);
    } else {
      this.isList = isList;
    }
    this.isOrdered = this.isOrdered && layout.isOrdered;
    this.leading = layout.isOrdered ? this.leading : Math.min(this.leading, leading + leadingOf(source));
    this.cuts = Math.max(this.cuts, layout.cuts + (isMoved ? 1 : 0));
  }

  /** What was put together, with the other qualities of the array it started from. */
  build(): Value {
    const { fields, maybe, open, rest, isOrdered, low, high, cuts, isList, leading } = this;
    const elements = [...fields].filter(([, value]) => value !== REMOVED);
    const isEmpty = elements.length === 0 && !rest;
    return {
      ...this.start,
      fields,
      rest: rest ?? null,
      keys: heldKeys(this.keys),
      layout: { maybe, open, isOrdered, low, high, cuts, isList, leading },
      truth: isEmpty ? false : elements.some(([key]) => !maybe.has(key)) || null,
      constant: isEmpty ? EMPTY_ARRAY.constant : null,
      oneOf: null,
      not: EMPTY_ARRAY.not,
      cases: null,
    };
  }

  /** Elements are added whose numbers are not known: they can have those, from this one on, that are free. */
  private refillFrom(lowest: number): void {
    for (const [key, field] of this.fields) {
      if ((field === REMOVED || this.maybe.has(key)) && isIndex(key) && Number(key) >= lowest) {
        this.maybe.add(key);
        this.open.add(key);
      }
    }
  }

  /** An element that keeps a number which is not known, so that it can replace others. */
  private float(value: Value, isCertain: boolean, lowest: number): void {
    for (const key of this.fields.keys()) {
      if (isIndex(key) && Number(key) >= lowest) {
        this.maybe.add(key);
        this.open.add(key);
      }
    }
    this.put(floatingKey(this.fields, lowest), value, isCertain);
    this.isOrdered = false;
  }

  private put(key: string, value: Value, isCertain: boolean): void {
    if (this.fields.get(key) === REMOVED) {
      this.fields.delete(key); // it comes back at the end
    }
    if (!isCertain || value === REMOVED || this.maybe.has(key)) {
      this.leading = Math.min(this.leading, isIndex(key) ? Number(key) : Infinity);
    } else if (!this.rest && key === String(this.leading) && this.fields.size === this.leading) {
      this.leading++;
    }
    this.fields.set(key, value);
    if (isCertain) {
      this.maybe.delete(key);
      this.open.delete(key);
    } else {
      this.maybe.add(key);
      if (floatingAt(this.fields, key).length > 0) {
        this.open.add(key);
      }
    }
  }
}

/** An element of an array in the code: with a key, or with one only known at run time (see PathStep), or without. */
export interface ArrayItem {
  key: string | null;
  keyValue?: Value;
  isNamed?: boolean;
  value: Value;
  /** All elements of another array (`...$list`). */
  isSpread?: boolean;
}

/** Array written in the code, from its elements in order. */
export function arrayOf(items: readonly ArrayItem[]): Value {
  const builder = new ArrayBuilder();
  for (const { key, keyValue, isNamed, value, isSpread } of items) {
    const element = asElement(value);
    if (isSpread) {
      builder.add(asContainer(value), "unnamed");
    } else if (key !== null) {
      builder.set(key, element);
    } else if (keyValue) {
      builder.setUnder({ key, keyValue, isNamed }, () => element);
    } else {
      builder.append(element);
    }
  }
  const array = builder.build();
  return items.some(({ isSpread, value }) => !isSpread || value.truth) ? { ...array, truth: true } : array;
}

/** `base` after assigning `value` to the element reached by `path` (REMOVED: after unsetting it). */
export function assignPath(base: Value | undefined, path: readonly PathStep[], value: Value): Value {
  return assignElement(base, path.slice(0, MAX_NESTING), asElement(value, path.length));
}

function assignElement(base: Value | undefined, path: readonly PathStep[], value: Value): Value {
  if (path.length === 0) {
    return value;
  }
  const container = asContainer(base);
  const [step, ...deeper] = path;
  const builder = new ArrayBuilder(container);
  const change = (current: Value | undefined): Value => assignElement(current === REMOVED ? undefined : current, deeper, value);
  if (step.key !== null) {
    builder.set(step.key, change(storedAt(container, step.key)));
  } else if (step.keyValue) {
    builder.setUnder(step, change);
  } else if (container.rest || container.fields!.size >= MAX_LIST) {
    builder.addOthers(change(undefined));
  } else {
    builder.append(change(undefined));
  }
  const built = builder.build();
  const isObject = step.isProperty || step.key?.startsWith("->");
  return value === REMOVED && !isObject ? built : { ...built, truth: true, constant: null };
}

/** `list` after putting the elements of `added` at its end. */
export function pushed(list: Value, added: Value): Value {
  if (listed(added)) {
    return elementsOf(added).reduce((v, element) => assignPath(v, [{ key: null }], element), list);
  }
  const builder = new ArrayBuilder(asContainer(list));
  builder.add(added, "all");
  const all = builder.build();
  return { ...all, truth: list.truth || all.truth };
}

/** Value stored under the key a step of a path stands for, as far as that is known. */
export function elementUnder(v: Value, step: PathStep): Value {
  if (step.key !== null) {
    return fieldOf(v, step.key);
  }
  const names = v.fields ? keysUnder(step) : null;
  if (names) {
    return names.map((name) => storedAt(v, name) ?? (step.isProperty ? UNKNOWN : NULL)).reduce(mergeAlternatives);
  }
  return orNull(elementOf(v));
}

/** The same elements in the same order, some of them with new numbers. */
export function renumbered(array: Value, numbering: Numbering): Value {
  if (!array.fields) {
    return numbering === "all" ? gapless(listOf(array)) : array;
  }
  const builder = new ArrayBuilder();
  builder.add(array, numbering);
  return { ...builder.build(), truth: array.truth, constant: array.constant };
}

/** The same elements in the opposite order (array_reverse). */
export function reversed(array: Value, keepsKeys: boolean): Value {
  const turned = array.fields ? { ...array, fields: new Map([...array.fields].reverse()), layout: { ...array.layout, leading: 0 } } : array;
  return renumbered(turned, keepsKeys ? "none" : "unnamed");
}

/** The same elements in another order. */
export function inAnyOrder(array: Value, numbering: Numbering): Value {
  const isOrdered = !array.rest && elementsOf(array).length < 2;
  return renumbered({ ...array, layout: { ...array.layout, isOrdered, leading: 0 } }, numbering);
}

/** The same array, of which only the elements that `isKept` is true for are certain to be left. */
export function thinned(array: Value, isKept: (value: Value, position: number) => boolean): Value {
  if (!array.fields) {
    return rewritten(array);
  }
  const { layout } = array;
  const left = [...array.fields].filter(([key, value], i) => !layout.maybe.has(key) && isKept(value, i));
  const gone = [...array.fields.keys()].filter((key) => !left.some(([name]) => name === key));
  return {
    ...array,
    layout: { ...layout, maybe: new Set(gone), low: 0, isList: false },
    truth: left.length > 0 ? array.truth : array.truth === false ? false : null,
    constant: array.truth === false ? array.constant : null,
    cases: null,
  };
}

/** The same array, each of whose elements may have got this value (REMOVED: may have been taken out). */
export function maybeChanged(array: Value, value: Value): Value {
  if (value === REMOVED || !array.fields) {
    return value === REMOVED ? thinned(array, () => false) : joinFlat(flat(array), flat(value));
  }
  const change = (element: Value): Value => (element === REMOVED ? element : mergeAlternatives(element, value));
  return { ...array, fields: new Map([...array.fields].map(([key, element]) => [key, change(element)])), rest: array.rest && change(array.rest), cases: null };
}

/** The elements in order, when all of them are known. */
export function listed({ fields, rest, layout }: Value): Array<[string, Value]> | null {
  return fields && !rest && layout.isOrdered && layout.maybe.size === 0 && layout.high < Infinity
    ? [...fields].filter(([, value]) => value !== REMOVED)
    : null;
}

/** The elements at the start of an array as far as they are known, and what any other one can be. */
export function spread(array: Value): { known: readonly Value[]; others: Value | null } {
  const all = listed(array);
  if (all || !array.fields) {
    return { known: all?.map(([, value]) => value) ?? [], others: all ? null : elementOf(array) };
  }
  const elements = [...array.fields.values()];
  const leading = leadingOf(array);
  const others = [...elements.slice(leading), ...(array.rest ? [array.rest] : [])].filter((value) => value !== REMOVED);
  return { known: elements.slice(0, leading), others: others.length > 0 ? others.reduce(mergeAlternatives) : null };
}

function joined(parts: ReadonlyArray<ReadonlyArray<[string, Value]>>, numbering: Numbering): Value {
  const builder = new ArrayBuilder();
  for (const part of parts) {
    const isList = part.every(([key], i) => key === String(i));
    builder.add({ ...EMPTY_ARRAY, fields: new Map(part), layout: { ...EMPTY_ARRAY.layout, isList } }, numbering);
  }
  return builder.build();
}

/** Positions of the first element of a part of a list, and of the first one after it (`null`: not known). */
export interface Range {
  start: number | null;
  /** From the end of the list when negative. */
  length: number | null;
}

function placeIn(count: number, { start, length }: Range): [number, number] | null {
  if (start === null || length === null) {
    return null;
  }
  const from = Math.min(count, start < 0 ? Math.max(0, count + start) : start);
  return [from, Math.max(from, length < 0 ? count + length : Math.min(count, from + length))];
}

/** What array_slice() returns. */
export function sliceOf(array: Value, range: Range, keepsKeys: boolean): Value {
  const elements = listed(array);
  const place = elements && placeIn(elements.length, range);
  const numbering = keepsKeys ? "none" : "unnamed";
  const slice = cutFrom(array, place ? joined([elements.slice(...place)], numbering) : inAnyOrder(thinned(array, () => false), numbering));
  return isGapless(array) && !keepsKeys ? gapless(slice) : slice;
}

/** `rest` is what was left of `array` after taking out elements by their place. */
function cutFrom(array: Value, rest: Value): Value {
  return { ...rest, layout: { ...rest.layout, cuts: array.layout.cuts + 1 } };
}

/** What array_splice() leaves. */
export function spliced(array: Value, range: Range, added: Value): Value {
  const elements = listed(array);
  const place = elements && placeIn(elements.length, range);
  const list = renumbered(asContainer(added), "all");
  const parts = listed(list);
  if (!place) {
    const left = cutFrom(array, inAnyOrder(mergeArrays(thinned(array, () => false), list), "unnamed"));
    return isGapless(array) ? gapless(left) : left;
  }
  const [before, after] = [elements.slice(0, place[0]), elements.slice(place[1])];
  if (parts) {
    return cutFrom(array, joined([before, parts, after], "unnamed"));
  }
  const builder = new ArrayBuilder(joined([before], "unnamed"));
  builder.add(list, "all");
  builder.add(joined([after], "unnamed"), "unnamed");
  return cutFrom(array, builder.build());
}

/** What array_pad() returns, or null when it is not known how many elements it adds. */
export function padded(array: Value, size: number | null, value: Value): Value | null {
  const elements = listed(array);
  if (!elements || size === null || Math.abs(size) > MAX_LIST) {
    return null;
  }
  if (Math.abs(size) <= elements.length) {
    return array; // with the keys it has
  }
  const added = Array.from({ length: Math.abs(size) - elements.length }, (_, i): [string, Value] => [String(i), value]);
  return joined(size < 0 ? [added, elements] : [elements, added], "unnamed");
}

/** `array`, which goes on after its last element, or (`base`) not before the place where that array does. */
function numberedAfter(array: Value, base: Value | null): Value {
  let low = base?.layout.low ?? 0;
  for (const [key, value] of array.fields ?? []) {
    const index = value === REMOVED || array.layout.maybe.has(key) ? null : lowestIndex(key);
    low = index === null ? low : Math.max(low, index + 1);
  }
  return low === array.layout.low ? array : { ...array, layout: { ...array.layout, low } };
}

/** A new array with these elements and their keys: the next number no longer shows which ones were taken out. */
function copied(array: Value): Value {
  return array.fields ? numberedAfter(array, null) : array;
}

/** The array with `change` made to each of its elements, or null when they are not kept apart. */
export function mapped(array: Value, change: (value: Value) => Value): Value | null {
  return array.fields && !array.rest && array.fields.size <= MAX_MAPPED
    ? copied({ ...array, fields: new Map([...array.fields].map(([key, value]) => [key, value === REMOVED ? value : change(value)])) })
    : null;
}

/** A list of the keys, or null when they are not all known. */
export function keyList({ fields, rest, layout }: Value): Value | null {
  const keys = [...fields?.entries() ?? []].filter(([, value]) => value !== REMOVED).map(([key]) => key);
  if (!fields || rest || !layout.isOrdered || keys.some(isFloating)) {
    return null;
  }
  const builder = new ArrayBuilder();
  keys.forEach((key) => builder.append(literal(key, isIndex(key)), !layout.maybe.has(key)));
  return builder.build();
}

/** `(object) $array` and `(array) $object`: the elements of the one are the properties of the other. */
export function converted(value: Value, isObject: boolean): Value {
  const { fields } = value;
  if (!fields) {
    return value;
  }
  const rename = (key: string): string => (isFloating(key) || key.startsWith("->") === isObject ? key : isObject ? "->" + key : key.slice(2));
  return copied({
    ...value, fields: new Map([...fields].map(([key, element]) => [rename(key), element])),
    layout: { ...value.layout, maybe: new Set([...value.layout.maybe].map(rename)), open: new Set([...value.layout.open].map(rename)) },
    truth: isObject ? true : value.object ? null : value.truth, constant: null, oneOf: null, object: null, kinds: UNKNOWN.kinds, handle: null, cases: null,
  });
}

/** An array with the elements of one list as keys and those of another as values, or null when they are not all known. */
export function combined(keys: Value, values: Value): Value | null {
  const elements = listed(values);
  return elements && elements.length === listed(keys)?.length ? keyedBy(keys, (i) => elements[i][1]) : null;
}

/** An array whose keys are the elements of a list, or null unless all of them are known. */
export function keyedBy(keys: Value, valueOf: (i: number, key: string) => Value): Value | null {
  const items = listed(keys)?.map(([key, name], i) => ({ key: fixedText(name), value: valueOf(i, key) }));
  return items?.every(({ key }) => key !== null) ? arrayOf(items) : null;
}

/** What array_shift() or array_pop() takes out of an array, and what is left. */
export function takeEnd(array: Value, isFirst: boolean): { taken: Value; left: Value } {
  if (!array.fields) {
    return { taken: elementOf(array), left: rewritten(array) };
  }
  const { rest, layout } = array;
  const isKnown = layout.isOrdered && !rest;
  const elements = [...array.fields].filter(([, value]) => value !== REMOVED);
  const fromEnd = isFirst ? elements : [...elements].reverse();
  // It can be any up to the first one that is certainly there.
  const certain = fromEnd.findIndex(([key]) => !layout.maybe.has(key));
  const candidates = isKnown && certain !== -1 ? fromEnd.slice(0, certain + 1) : fromEnd;
  const values = candidates.map(([, value]) => value);
  const taken = isKnown ? (certain === -1 ? [...values, NULL] : values).reduce(mergeAlternatives) : elementOf(array);

  // The outermost of them is gone in any case, unless it stands for all that a loop added. Each of the others is if it was the end.
  const isSingle = isKnown && (layout.high < Infinity || !isFloating(candidates[0]?.[0] ?? ""));
  const [outermost] = isSingle ? candidates : [];
  const left: Layout = {
    ...layout,
    maybe: new Set([...layout.maybe, ...candidates.map(([key]) => key)]),
    low: Math.min(layout.low, ...candidates.map(([key]) => lowestIndex(key) ?? Infinity)),
  };
  const isLastNumber = !isFirst && candidates.length === 1 && lowestIndex(candidates[0][0]) === layout.high - 1;
  const remaining: Value = {
    ...array,
    fields: new Map(elements.filter((element) => element !== outermost)),
    layout: isLastNumber ? { ...left, high: layout.high - 1 } : left,
  };
  const builder = new ArrayBuilder(isFirst ? undefined : remaining);
  if (isFirst) {
    builder.add(remaining, "unnamed");
  }
  return { taken, left: cutFrom(array, builder.build()) };
}

/** Arrays put together as by array_merge() (or array_replace(), with `numbering` "none"). */
export function mergeArrays(a: Value, b: Value, numbering: Numbering = "unnamed"): Value {
  const [x, y] = [asContainer(a), asContainer(b)];
  const builder = new ArrayBuilder();
  builder.add(x, numbering);
  builder.add(y, numbering);
  const truth = x.truth || y.truth ? true : x.truth === false ? y.truth : null;
  const merged = { ...builder.build(), truth };
  return numbering === "none" ? numberedAfter(merged, x) : merged;
}

/** `a + b`: the elements of `a`, and those of `b` with other keys. */
export function addArrays(a: Value, b: Value): Value {
  const [x, y] = [asContainer(a), asContainer(b)];
  const sum = mergeArrays(y, x, "none");
  const fields = new Map<string, Value>();
  const own = [...x.fields!].filter(([, value]) => value !== REMOVED).map(([key]) => key);
  for (const key of [...own, ...sum.fields!.keys()]) {
    const value = sum.fields!.get(key);
    if (value) {
      fields.set(key, value);
    }
  }
  // An element that may come from either of them can stand at two places.
  const isPlaced = ![...x.layout.maybe].some((key) => y.fields!.has(key));
  const isOrdered = x.layout.isOrdered && y.layout.isOrdered && isPlaced && sum.layout.isOrdered;
  return numberedAfter({ ...sum, fields, layout: { ...sum.layout, isOrdered, leading: leadingOf(x) } }, x);
}
