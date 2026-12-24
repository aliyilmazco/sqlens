/** Operations on composed strings (see `Part`) that keep the composition. */

import { keepsEscapingOf } from "./coreRegex";
import { Part, pushPart, tainted, unsafeInput } from "./coreValue";

/** The list of characters that trim() or addcslashes() gets has this one, by itself or in a range (`a..z`). */
export function listsCharacter(list: string, character: string): boolean {
  for (let i = 0; i < list.length; i++) {
    const isRange = list.startsWith("..", i + 1) && list[i + 3] >= list[i];
    if (isRange ? list[i] <= character && character <= list[i + 3] : list[i] === character) {
      return true;
    }
    i += isRange ? 3 : 0;
  }
  return false;
}

/** Index of the first / last part that contributes text. */
function outerPart(parts: readonly Part[], end: boolean): number {
  const visible = (p: Part): boolean => typeof p === "string" || p.text !== "";
  if (!end) {
    return parts.findIndex(visible);
  }
  let i = parts.length - 1;
  while (i >= 0 && !visible(parts[i])) {
    i--;
  }
  return i;
}

/** trim() / ltrim() / rtrim(): only literal text at the ends is cut. */
export function trimParts(parts: readonly Part[], ends: { start: boolean; end: boolean }, chars: string): readonly Part[] {
  const out = [...parts];
  const trimmed = (text: string, start: boolean): string => {
    let from = 0;
    let to = text.length;
    while (start && from < to && listsCharacter(chars, text[from])) {
      from++;
    }
    while (!start && to > from && listsCharacter(chars, text[to - 1])) {
      to--;
    }
    return text.slice(from, to);
  };
  for (const start of [true, false]) {
    const index = outerPart(out, !start);
    if ((start ? ends.start : ends.end) && index !== -1 && typeof out[index] === "string") {
      out[index] = trimmed(out[index] as string, start);
    }
  }
  return out;
}

/** substr() with fixed offsets, or null when it would cut into a dynamic part. */
export function cutParts(parts: readonly Part[], start: number, length: number | null): readonly Part[] | null {
  const out = [...parts];
  const first = outerPart(out, false);
  if (first === -1) {
    return parts;
  }
  if (out.every((p) => typeof p === "string")) {
    const text = out.join("");
    const from = start < 0 ? Math.max(0, text.length + start) : start;
    return [text.slice(from, length === null ? undefined : length < 0 ? length : from + length)];
  }
  if (start < 0 || (length !== null && length >= 0)) {
    return null;
  }
  if (start > 0) {
    const text = out[first];
    if (typeof text !== "string" || text.length < start) {
      return null;
    }
    out[first] = text.slice(start);
  }
  if (length !== null) {
    const last = outerPart(out, true);
    const text = out[last];
    if (typeof text !== "string" || text.length < -length) {
      return null;
    }
    out[last] = text.slice(0, length);
  }
  return out;
}

/** str_replace() / strtr() with fixed search texts. */
export function replaceInParts(
  parts: readonly Part[],
  replacements: ReadonlyArray<[string, readonly Part[]]>
): readonly Part[] {
  let current = parts;
  for (const [search, replacement] of replacements) {
    if (search === "") {
      continue;
    }
    const next: Part[] = [];
    for (const part of current) {
      if (typeof part !== "string") {
        // Replacing inside the value may undo its escaping.
        const input = unsafeInput(part.value, null);
        const isRemoved = replacement.every((p) => p === "");
        const isKept = input.length === 0 || part.value.plain || keepsEscapingOf(search, isRemoved ? "" : " ");
        const value = isKept ? part.value : tainted(input);
        const identifier = search === "`"
          ? value.identifier || (replacement.length === 1 && replacement[0] === "``")
          : value.identifier && !replacement.some((p) => typeof p !== "string" || p.includes("`"));
        pushPart(next, { ...part, value: { ...value, identifier } });
        continue;
      }
      part.split(search).forEach((text, i) => {
        if (i > 0) {
          replacement.forEach((p) => pushPart(next, p));
        }
        pushPart(next, text);
      });
    }
    current = next;
  }
  return current;
}
