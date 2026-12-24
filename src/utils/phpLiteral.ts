/**
 * Parsing of a single PHP string literal (the SQL argument of a call) with a
 * map from every decoded character back to its source offset. Quick fixes
 * compute their edits on the decoded SQL and use this map to write them back
 * into the PHP source without breaking quotes, escapes or heredoc indentation.
 *
 * Only plain literals are accepted: single-quoted, double-quoted and heredoc
 * strings without interpolation, and nowdoc strings. Anything else
 * (concatenation, interpolation, a variable) returns null, and callers must
 * then leave the source alone.
 *
 * No VS Code dependency, so it can be unit-tested directly.
 */

export type PhpLiteralKind = "single" | "double" | "heredoc" | "nowdoc";

export interface PhpLiteral {
  kind: PhpLiteralKind;
  /** The string value as PHP evaluates it (the SQL). */
  value: string;
  /**
   * offsets[i] is the offset in the parsed text where value[i] starts (the
   * start of its escape sequence, if any); offsets[value.length] is the end of
   * the literal content (the closing quote, or the newline before a heredoc
   * closing marker).
   */
  offsets: number[];
}

/** A replacement of [start, end) by `text`; offsets are relative to some string. */
export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

interface SourceChar {
  ch: string;
  off: number;
}

const IDENTIFIER_START = /[A-Za-z_\x80-￿]/;
const IDENTIFIER_CHAR = /[A-Za-z0-9_\x80-￿]/;
const SIMPLE_ESCAPES: Record<string, string> = {
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  e: "\x1b",
  f: "\f",
  "\\": "\\",
  $: "$",
};

/**
 * Replacement text that is identical in every PHP literal kind: no quotes,
 * backslashes, `$`, `{` or newlines. Quick-fix replacements must match it.
 */
export const LITERAL_SAFE_TEXT = /^[A-Za-z0-9_ ,()*.`]*$/;

/** Index of the closing quote of the quoted string that starts at `start`, or -1. */
export function findClosingQuote(text: string, start: number, quote: string): number {
  let j = start + 1;
  while (j < text.length) {
    const ch = text[j];
    if (ch === "\\") {
      j += 2;
      continue;
    }
    if (ch === quote) {
      return j;
    }
    j++;
  }
  return -1;
}

/**
 * Parses `text` (surrounding whitespace allowed) as exactly one plain PHP
 * string literal. Returns null for anything else.
 */
export function parsePhpStringLiteral(text: string): PhpLiteral | null {
  let start = 0;
  while (start < text.length && /\s/.test(text[start])) {
    start++;
  }
  let end = text.length;
  while (end > start && /\s/.test(text[end - 1])) {
    end--;
  }
  if (start >= end) {
    return null;
  }

  let i = start;
  // Binary string prefix: b"..." / b'...' / b<<<EOT
  if ((text[i] === "b" || text[i] === "B") && /^(['"]|<<<)/.test(text.slice(i + 1, i + 4))) {
    i++;
  }

  const ch = text[i];
  if (ch === "'" || ch === '"') {
    const close = findClosingQuote(text, i, ch);
    if (close !== end - 1) {
      // Unterminated, or followed by something else (concatenation, ...).
      return null;
    }
    const source: SourceChar[] = [];
    for (let k = i + 1; k < close; k++) {
      source.push({ ch: text[k], off: k });
    }
    return decode(source, close, ch === "'" ? "single" : "double");
  }

  if (text.startsWith("<<<", i)) {
    return parseHeredoc(text, i, end);
  }

  return null;
}

function parseHeredoc(text: string, start: number, end: number): PhpLiteral | null {
  const header = /^<<<[ \t]*(["']?)([A-Za-z_\x80-￿][A-Za-z0-9_\x80-￿]*)\1\r?\n/.exec(
    text.slice(start)
  );
  if (!header) {
    return null;
  }
  const kind: PhpLiteralKind = header[1] === "'" ? "nowdoc" : "heredoc";
  const id = header[2];
  const bodyStart = start + header[0].length;

  // Collect body lines until the closing marker line.
  const lines: Array<{ start: number; end: number }> = [];
  let closeIndent: string | undefined;
  let closeEnd = -1;
  let pos = bodyStart;
  while (pos <= end) {
    const newline = text.indexOf("\n", pos);
    const lineEnd = newline === -1 || newline > end ? end : newline;
    const lineText = text.slice(pos, lineEnd);
    const marker = /^([ \t]*)(\S+)?/.exec(lineText);
    const word = marker?.[2] ?? "";
    if (word.startsWith(id) && !IDENTIFIER_CHAR.test(word[id.length] ?? "")) {
      closeIndent = marker?.[1] ?? "";
      closeEnd = pos + closeIndent.length + id.length;
      break;
    }
    lines.push({ start: pos, end: lineEnd });
    if (lineEnd >= end) {
      break;
    }
    pos = lineEnd + 1;
  }

  if (closeIndent === undefined || closeEnd < 0) {
    return null;
  }
  // Only whitespace may follow the closing marker inside the argument range.
  if (text.slice(closeEnd, end).trim() !== "") {
    return null;
  }
  if (lines.length === 0) {
    return { kind, value: "", offsets: [bodyStart] };
  }

  const source: SourceChar[] = [];
  let contentEnd = bodyStart;
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    let lineEnd = line.end;
    const isLast = n === lines.length - 1;
    if (isLast && lineEnd > line.start && text[lineEnd - 1] === "\r") {
      lineEnd--;
    }
    // Remove the closing marker's indentation (PHP 7.3+ flexible heredoc).
    let skip = 0;
    while (
      skip < closeIndent.length &&
      line.start + skip < lineEnd &&
      text[line.start + skip] === closeIndent[skip]
    ) {
      skip++;
    }
    const rest = text.slice(line.start + skip, lineEnd);
    if (skip < closeIndent.length && rest.trim() !== "") {
      // Less indented than the closing marker: a PHP parse error.
      return null;
    }
    for (let k = line.start + skip; k < lineEnd; k++) {
      source.push({ ch: text[k], off: k });
    }
    if (!isLast) {
      source.push({ ch: "\n", off: line.end });
    } else {
      contentEnd = lineEnd;
    }
  }

  if (kind === "nowdoc") {
    return {
      kind,
      value: source.map((s) => s.ch).join(""),
      offsets: [...source.map((s) => s.off), contentEnd],
    };
  }
  return decode(source, contentEnd, "heredoc");
}

/**
 * Applies PHP escape rules (and rejects interpolation) for one literal body.
 * Every decoded char maps to the offset of the first source char it came from.
 */
function decode(source: SourceChar[], endOffset: number, kind: PhpLiteralKind): PhpLiteral | null {
  let value = "";
  const offsets: number[] = [];
  const push = (ch: string, off: number) => {
    value += ch;
    for (let n = 0; n < ch.length; n++) {
      offsets.push(off);
    }
  };

  let k = 0;
  while (k < source.length) {
    const { ch, off } = source[k];
    const next = source[k + 1]?.ch;

    if (kind === "single") {
      if (ch === "\\" && (next === "\\" || next === "'")) {
        push(next, off);
        k += 2;
      } else {
        push(ch, off);
        k++;
      }
      continue;
    }

    if (kind === "nowdoc") {
      push(ch, off);
      k++;
      continue;
    }

    // Double-quoted and heredoc strings.
    if (ch === "$" && next !== undefined && (IDENTIFIER_START.test(next) || next === "{")) {
      return null; // "$var" / "${expr}" interpolation
    }
    if (ch === "{" && next === "$") {
      return null; // "{$expr}" interpolation
    }
    if (ch !== "\\" || next === undefined) {
      push(ch, off);
      k++;
      continue;
    }

    if (next in SIMPLE_ESCAPES) {
      push(SIMPLE_ESCAPES[next], off);
      k += 2;
      continue;
    }
    if (next === '"' && kind === "double") {
      push('"', off);
      k += 2;
      continue;
    }
    if (/[0-7]/.test(next)) {
      let digits = "";
      let j = k + 1;
      while (j < source.length && digits.length < 3 && /[0-7]/.test(source[j].ch)) {
        digits += source[j].ch;
        j++;
      }
      push(String.fromCharCode(parseInt(digits, 8) & 0xff), off);
      k = j;
      continue;
    }
    if (next === "x" && /[0-9A-Fa-f]/.test(source[k + 2]?.ch ?? "")) {
      let digits = "";
      let j = k + 2;
      while (j < source.length && digits.length < 2 && /[0-9A-Fa-f]/.test(source[j].ch)) {
        digits += source[j].ch;
        j++;
      }
      push(String.fromCharCode(parseInt(digits, 16)), off);
      k = j;
      continue;
    }
    if (next === "u" && source[k + 2]?.ch === "{") {
      let digits = "";
      let j = k + 3;
      while (j < source.length && /[0-9A-Fa-f]/.test(source[j].ch)) {
        digits += source[j].ch;
        j++;
      }
      const codePoint = parseInt(digits, 16);
      if (!digits || source[j]?.ch !== "}" || codePoint > 0x10ffff) {
        return null; // invalid \u{...} is a PHP parse error
      }
      push(String.fromCodePoint(codePoint), off);
      k = j + 1;
      continue;
    }

    // Unknown escape: PHP keeps the backslash. The next char is handled on its own.
    push("\\", off);
    k++;
  }

  offsets.push(endOffset);
  return { kind, value, offsets };
}

/**
 * Maps edits on the decoded literal value to edits on the source text the
 * literal was parsed from. Returns null when a replacement is not safe to
 * insert verbatim into a PHP literal or an edit is out of range.
 */
export function mapValueEditsToSource(literal: PhpLiteral, edits: TextEdit[]): TextEdit[] | null {
  const mapped: TextEdit[] = [];
  for (const edit of edits) {
    if (
      !LITERAL_SAFE_TEXT.test(edit.text) ||
      edit.start < 0 ||
      edit.end < edit.start ||
      edit.end > literal.value.length
    ) {
      return null;
    }
    mapped.push({
      start: literal.offsets[edit.start],
      end: literal.offsets[edit.end],
      text: edit.text,
    });
  }
  return mapped;
}

/** Applies non-overlapping edits to `text`. */
export function applyTextEdits(text: string, edits: TextEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let result = text;
  for (const edit of sorted) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return result;
}
