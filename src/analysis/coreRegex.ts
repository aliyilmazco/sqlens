/**
 * What a PHP regular expression says about the text it accepts or removes.
 *
 * `preg_match('/^[a-z_]+$/', $s)` makes `$s` harmless in SQL, `/^.+$/` does not.
 * Only the characters that matter to a SQL lexer are tracked; anything this
 * small reader does not understand counts as "accepts everything".
 */

/**
 * Where text is safe: "anywhere" in a statement; "hyphenated", anywhere but
 * before a condition that `--` would turn into a comment; "delimited", inside a
 * string literal or an identifier in backticks; only inside a "quoted" string
 * literal; null when it may break out of the literal too.
 */
export type TextSafety = "anywhere" | "hyphenated" | "delimited" | "quoted" | null;

/** Characters that end a string literal or escape its closing quote. */
const LITERAL_BREAKERS = "'\"\\";
/**
 * Escaping writes a backslash and one of these for a control character. Without
 * the character, the backslash takes the one of the next quote: `\0\'` -> `\\'`.
 */
const ESCAPE_LETTERS = "0nrZ";
/**
 * Characters needed to write SQL outside a literal: separators, comments and
 * the operators that turn a value into a condition (`1=1`, `1||1`). A hyphen
 * only matters when two can stand side by side (`--`), see `Shape`.
 */
const SQL_CHARACTERS = LITERAL_BREAKERS + "` \t\r\n();*#=<>|&";
/** Longer patterns are not read. */
const MAX_PATTERN = 2_000;

const POSIX_CLASSES: Record<string, RegExp> = {
  alpha: /[a-z]/i, digit: /\d/, alnum: /[a-z\d]/i, upper: /[a-z]/i, lower: /[a-z]/i, word: /\w/,
  xdigit: /[a-f\d]/i, space: /\s/, blank: /[ \t]/, punct: /[!-/:-@[-`{-~]/,
};
const CLOSING_DELIMITERS: Record<string, string> = { "(": ")", "[": "]", "{": "}", "<": ">" };
const QUANTIFIER = /[*+?][+?]?|\{\d*,?\d*\}[+?]?/y;

class UnsupportedPattern extends Error {}

type CharTest = (ch: string) => boolean;

/** What an escape sequence, or a character, stands for: `single` when that is one character. */
interface Characters {
  test: CharTest;
  single: string | null;
}

function character(single: string): Characters {
  return { test: (ch) => ch === single, single };
}

function characters(set: RegExp): Characters {
  return { test: (ch) => set.test(ch), single: null };
}

const NO_CHARACTER: Characters = { test: () => false, single: null };

interface Branch {
  anchoredStart: boolean;
  anchoredEnd: boolean;
  atoms: number;
}

/** Where hyphens can be in the text a part of the pattern matches, and how that can start. */
interface Shape {
  empty: boolean;
  startsWithEscapeLetter: boolean;
  startsWithHyphen: boolean;
  endsWithHyphen: boolean;
  doubleHyphen: boolean;
}

const EMPTY: Shape = {
  empty: true, startsWithEscapeLetter: false, startsWithHyphen: false, endsWithHyphen: false, doubleHyphen: false,
};

function sequence(a: Shape, b: Shape): Shape {
  return {
    empty: a.empty && b.empty,
    startsWithEscapeLetter: a.startsWithEscapeLetter || (a.empty && b.startsWithEscapeLetter),
    startsWithHyphen: a.startsWithHyphen || (a.empty && b.startsWithHyphen),
    endsWithHyphen: b.endsWithHyphen || (b.empty && a.endsWithHyphen),
    doubleHyphen: a.doubleHyphen || b.doubleHyphen || (a.endsWithHyphen && b.startsWithHyphen),
  };
}

function either(a: Shape, b: Shape): Shape {
  return {
    empty: a.empty || b.empty,
    startsWithEscapeLetter: a.startsWithEscapeLetter || b.startsWithEscapeLetter,
    startsWithHyphen: a.startsWithHyphen || b.startsWithHyphen,
    endsWithHyphen: a.endsWithHyphen || b.endsWithHyphen,
    doubleHyphen: a.doubleHyphen || b.doubleHyphen,
  };
}

function repeated(shape: Shape, quantifier: string): Shape {
  const once = /^(?:\?|\{[01]?(?:,1)?\})/.test(quantifier);
  const all = once ? shape : { ...shape, doubleHyphen: shape.doubleHyphen || (shape.endsWithHyphen && shape.startsWithHyphen) };
  return /^(?:[*?]|\{0?[,}])/.test(quantifier) ? { ...all, empty: true } : all;
}

/** A capturing group: what it can match. */
interface Group {
  name: string | null;
  accepted: ReadonlySet<string>;
  shape: Shape;
}

class PatternReader {
  /** SQL characters some atom of the pattern can match. */
  accepted = new Set<string>();
  readonly branches: Branch[] = [];
  readonly groups: Group[] = [];
  readonly shape: Shape;
  /** The last quantifier read. */
  quantifier = "";
  /** What it matches depends on the characters around it (`\b`). */
  looksAround = false;
  private pos = 0;
  /** The group read last is anchored at its start / end in each of its branches. */
  private groupAnchors = { start: false, end: false };

  constructor(private readonly body: string) {
    this.shape = this.readBranches(this.branches);
    if (this.pos < body.length) {
      throw new UnsupportedPattern();
    }
  }

  private accept(test: CharTest): Shape {
    for (const ch of SQL_CHARACTERS) {
      if (test(ch)) {
        this.accepted.add(ch);
      }
    }
    const hyphen = test("-");
    return {
      empty: false,
      startsWithEscapeLetter: [...ESCAPE_LETTERS].some(test),
      startsWithHyphen: hyphen,
      endsWithHyphen: hyphen,
      doubleHyphen: false,
    };
  }

  /** Alternatives up to the closing parenthesis (or the end), added to `branches`; returns with `pos` on it. */
  private readBranches(branches: Branch[]): Shape {
    let branch: Branch = { anchoredStart: false, anchoredEnd: false, atoms: 0 };
    let shape = EMPTY;
    let others: Shape | null = null;
    const finish = (): void => {
      others = others ? either(others, shape) : shape;
      shape = EMPTY;
      branches.push(branch);
    };
    while (this.pos < this.body.length && this.body[this.pos] !== ")") {
      const ch = this.body[this.pos++];
      if (ch === "|") {
        finish();
        branch = { anchoredStart: false, anchoredEnd: false, atoms: 0 };
        continue;
      }
      const escaped = ch === "\\" ? this.body[this.pos] : "";
      if (ch === "^" || escaped === "A") {
        branch.anchoredStart = branch.anchoredStart || branch.atoms === 0;
        this.pos += escaped ? 1 : 0;
        continue;
      }
      if (ch === "$" || escaped === "z" || escaped === "Z") {
        branch.anchoredEnd = true;
        this.pos += escaped ? 1 : 0;
        continue;
      }
      if (escaped === "b" || escaped === "B") {
        this.looksAround = true;
        this.pos++;
        continue;
      }
      branch.atoms++;
      branch.anchoredEnd = false;
      let atom = this.readAtom(ch);
      QUANTIFIER.lastIndex = this.pos;
      this.quantifier = QUANTIFIER.exec(this.body)?.[0] ?? "";
      if (this.quantifier) {
        this.pos += this.quantifier.length;
        atom = repeated(atom, this.quantifier);
      } else if (ch === "(") {
        // `(^\d+$)`
        branch.anchoredStart = branch.anchoredStart || (branch.atoms === 1 && this.groupAnchors.start);
        branch.anchoredEnd = this.groupAnchors.end;
      }
      shape = sequence(shape, atom);
    }
    finish();
    return others ?? EMPTY;
  }

  private readAtom(ch: string): Shape {
    switch (ch) {
      case "(":
        return this.readGroup();
      case "[":
        return this.accept(this.readClass());
      case "\\": {
        const isReference = /[1-9]/.test(this.body[this.pos] ?? "");
        const shape = this.accept(this.readEscape().test);
        return isReference
          ? { empty: true, startsWithEscapeLetter: true, startsWithHyphen: true, endsWithHyphen: true, doubleHyphen: false }
          : shape;
      }
      case ".":
        return this.accept(() => true);
      default:
        return this.accept((c) => c === ch);
    }
  }

  private readGroup(): Shape {
    const prefix = /\?(?:[:>|]|P?<[A-Za-z_]\w*>|'[A-Za-z_]\w*'|[imsuU-]*:|(<?[=!]))/y;
    prefix.lastIndex = this.pos;
    const match = prefix.exec(this.body);
    if (match) {
      this.pos = prefix.lastIndex;
    } else if (this.body[this.pos] === "?" || this.body[this.pos] === "*") {
      throw new UnsupportedPattern();
    }
    if (match?.[0] === "?|") {
      throw new UnsupportedPattern(); // numbers its groups differently
    }
    const name = match ? /[A-Za-z_]\w*/.exec(match[0].replace(/^\?P/, ""))?.[0] ?? null : null;
    const isCapturing = !match || /^\?(?:P?<[A-Za-z_]|')/.test(match[0]);
    const index = this.groups.length;
    if (isCapturing) {
      this.groups.push({ name, accepted: new Set(), shape: EMPTY });
    }
    const outside = this.accepted;
    this.accepted = new Set();
    const branches: Branch[] = [];
    const shape = this.readBranches(branches);
    if (this.body[this.pos++] !== ")") {
      throw new UnsupportedPattern();
    }
    const isAround = match?.[1] !== undefined;
    this.groupAnchors = {
      start: !isAround && branches.every((b) => b.anchoredStart),
      end: !isAround && branches.every((b) => b.anchoredEnd),
    };
    const inside = this.accepted;
    this.accepted = outside;
    if (isCapturing) {
      this.groups[index] = { name, accepted: inside, shape };
    }
    if (match?.[1]) {
      return EMPTY; // lookarounds consume nothing: what they mention is not accepted by them
    }
    inside.forEach((ch) => outside.add(ch));
    return shape;
  }

  /** Escape sequence after its backslash. */
  private readEscape(isInClass = false): Characters {
    const ch = this.body[this.pos++];
    if (ch === undefined) {
      throw new UnsupportedPattern();
    }
    switch (ch) {
      case "d": return characters(/\d/);
      case "w": return characters(/\w/);
      case "s": return characters(/\s/);
      case "D": return characters(/\D/);
      case "W": return characters(/\W/);
      case "S": return characters(/\S/);
      case "h": return characters(/[ \t]/);
      case "n": return character("\n");
      case "r": return character("\r");
      case "R": case "v": return characters(/[\n\r]/);
      case "f": return character("\f");
      case "e": return character("\x1b");
      case "a": return character("\x07");
      case "t": return character("\t");
      case "x": {
        const hex = /\{([0-9a-f]+)\}|[0-9a-f]{1,2}/iy;
        hex.lastIndex = this.pos;
        const match = hex.exec(this.body);
        if (!match) {
          throw new UnsupportedPattern();
        }
        this.pos = hex.lastIndex;
        return character(String.fromCodePoint(Math.min(parseInt(match[1] ?? match[0], 16), 0x10ffff)));
      }
      case "p": {
        const property = /\{[LNM]\w?\}|[LNM]/y;
        property.lastIndex = this.pos;
        if (!property.test(this.body)) {
          throw new UnsupportedPattern();
        }
        this.pos = property.lastIndex;
        return NO_CHARACTER;
      }
      default: {
        const octal = /[0-7]{1,3}/y;
        octal.lastIndex = this.pos - 1;
        const digits = ch === "0" || isInClass ? octal.exec(this.body)?.[0] : null;
        if (digits) {
          this.pos += digits.length - 1;
          return character(String.fromCharCode(parseInt(digits, 8) & 0xff));
        }
        if (/[1-9]/.test(ch) && !isInClass) {
          return NO_CHARACTER; // back reference: repeats accepted text
        }
        if (/\w/.test(ch)) {
          throw new UnsupportedPattern();
        }
        return character(ch);
      }
    }
  }

  /** One character of a class, or a sequence that stands for several. */
  private readMember(): Characters {
    const ch = this.body[this.pos++];
    if (ch === undefined) {
      throw new UnsupportedPattern();
    }
    return ch === "\\" ? this.readEscape(true) : character(ch);
  }

  /** Character class after its `[`. */
  private readClass(): CharTest {
    const tests: CharTest[] = [];
    const negated = this.body[this.pos] === "^";
    if (negated) {
      this.pos++;
    }
    for (let first = true; first || this.body[this.pos] !== "]"; first = false) {
      if (this.pos >= this.body.length) {
        throw new UnsupportedPattern();
      }
      const posix = /\[:(\^?)(\w+):\]/y;
      posix.lastIndex = this.pos;
      const named = posix.exec(this.body);
      if (named) {
        const set = POSIX_CLASSES[named[2]];
        if (!set) {
          throw new UnsupportedPattern();
        }
        this.pos = posix.lastIndex;
        tests.push((c) => set.test(c) !== (named[1] === "^"));
        continue;
      }
      const { test, single: from } = this.readMember();
      if (from === null || this.body[this.pos] !== "-" || this.body[this.pos + 1] === "]") {
        tests.push(test);
        continue;
      }
      this.pos++;
      const { single: to } = this.readMember();
      if (to === null) {
        throw new UnsupportedPattern();
      }
      tests.push((c) => c >= from && c <= to);
    }
    this.pos++;
    return (c) => tests.some((test) => test(c)) !== negated;
  }
}

/** The pattern without the spaces and comments that the flag `x` allows. */
function condensed(body: string): string {
  return body.replace(/\\[^]|\[\^?\]?(?:\\[^]|\[:\^?\w+:\]|[^\]\\])*\]|\s+|#.*/g, (piece) => (/^[\s#]/.test(piece) ? "" : piece));
}

/** Reads a delimited PHP pattern; null when it is malformed or uses unsupported syntax. */
function readPattern(pattern: string): { reader: PatternReader; flags: string } | null {
  const text = pattern.trimStart();
  const open = text[0];
  if (!open || text.length > MAX_PATTERN || /[\w\s\\]/.test(open)) {
    return null;
  }
  const end = text.lastIndexOf(CLOSING_DELIMITERS[open] ?? open);
  const flags = text.slice(end + 1).trim();
  if (end <= 0 || !/^[a-zA-Z]*$/.test(flags)) {
    return null;
  }
  try {
    const body = text.slice(1, end);
    return { reader: new PatternReader(flags.includes("x") ? condensed(body) : body), flags };
  } catch {
    return null;
  }
}

function safetyOf(possible: (ch: string) => boolean, doubleHyphen: boolean): TextSafety {
  if ([...LITERAL_BREAKERS].some(possible)) {
    return null;
  }
  if (possible("`")) {
    return "quoted";
  }
  if ([...SQL_CHARACTERS].some(possible)) {
    return "delimited";
  }
  return doubleHyphen ? "hyphenated" : "anywhere";
}

/** Everything that matches the pattern has at least one character: an empty text does not. */
export function needsCharacter(pattern: string): boolean {
  return readPattern(pattern)?.reader.shape.empty === false;
}

/** Safety of a text that matches `pattern`, which must be anchored at both ends. */
export function matchedTextSafety(pattern: string): TextSafety {
  const parsed = readPattern(pattern);
  if (!parsed || parsed.flags.includes("m")) {
    return null;
  }
  const { reader } = parsed;
  return reader.branches.every((b) => b.anchoredStart && b.anchoredEnd)
    ? safetyOf((ch) => reader.accepted.has(ch), reader.shape.doubleHyphen)
    : null;
}

/**
 * Safety of the text each group of `pattern` captures, by number and name; "0"
 * is the whole match. Null when the pattern cannot be read.
 */
export function capturedTextSafety(pattern: string): Array<[string, TextSafety]> | null {
  const reader = readPattern(pattern)?.reader;
  if (!reader) {
    return null;
  }
  return [{ name: null, accepted: reader.accepted, shape: reader.shape }, ...reader.groups].flatMap((group, i) => {
    const safety = safetyOf((ch) => group.accepted.has(ch), group.shape.doubleHyphen);
    const keys = group.name ? [group.name, String(i)] : [String(i)];
    return keys.map((key): [string, TextSafety] => [key, safety]);
  });
}

/**
 * Safety of a text in which `pattern` matches nowhere, or whose matches were all
 * replaced by the fixed text `replacement`. Only patterns for a single character
 * say something about the rest: `/[^a-z_]/`, `/\D+/`, `/['"\\]/`.
 */
export function unmatchedTextSafety(pattern: string, replacement = ""): TextSafety {
  const parsed = readPattern(pattern);
  // `$0` puts the matched text back.
  if (!parsed || /[$\\]\{?\d/.test(replacement)) {
    return null;
  }
  const { reader } = parsed;
  // A dot leaves line breaks, groups and lookarounds can match more than one character.
  const singleCharacter = !reader.looksAround && !/[({.]/.test(pattern.replace(/\\.|\[(?:\\.|[^\]\\])*\]/g, "").slice(1, -1))
    && reader.branches.every((b) => b.atoms === 1 && !b.anchoredStart && !b.anchoredEnd);
  if (!singleCharacter) {
    return null;
  }
  // `/[^a-z]+/` replaced by "-" leaves single hyphens: a run of matches is replaced at once.
  const keepsHyphens = !reader.shape.startsWithHyphen;
  const replacesRuns = reader.branches.length === 1 && /^\+\+?$/.test(reader.quantifier);
  const addsHyphens = replacement.includes("-") && !(replacement === "-" && replacesRuns);
  return safetyOf((ch) => !reader.accepted.has(ch) || replacement.includes(ch), keepsHyphens || addsHyphens);
}

/** Replacing matches of `pattern` by the fixed text `replacement` leaves the escaping of the text intact. */
export function keepsEscaping(pattern: string, replacement: string): boolean {
  const reader = readPattern(pattern)?.reader;
  return reader !== undefined && ![...LITERAL_BREAKERS].some((ch) => reader.accepted.has(ch))
    && (replacement !== "" || !reader.shape.startsWithEscapeLetter);
}

/** Same for a fixed text that is replaced. */
export function keepsEscapingOf(search: string, replacement: string): boolean {
  return !/['"\\]/.test(search) && !/['"]|\\$/.test(replacement)
    && (replacement !== "" || !ESCAPE_LETTERS.toLowerCase().includes(search.charAt(0).toLowerCase()));
}

const SAFETIES: readonly TextSafety[] = ["anywhere", "hyphenated", "delimited", "quoted", null];

/** Safety of a text with pieces of both kinds. */
export function weakerSafety(a: TextSafety, b: TextSafety): TextSafety {
  return SAFETIES[Math.max(SAFETIES.indexOf(a), SAFETIES.indexOf(b))];
}

/** Safety of a fixed text, on the same scale as the pattern results. */
export function literalTextSafety(text: string): TextSafety {
  return safetyOf((ch) => text.includes(ch), text.includes("--"));
}
