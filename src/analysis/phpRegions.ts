/**
 * Splits PHP source into code, comments, strings and inline HTML. It does not
 * parse, because a file that is being edited often has syntax errors, and it
 * knows that a comment marker in a string or in HTML starts no comment.
 * One pass over the text.
 */

/** A part of the source that is not code, with its markers (quotes, `?>` and `<?php`, ...). */
export interface PhpRegion {
  kind: "html" | "comment" | "string";
  start: number;
  end: number;
}

/** An interpolated string that is still open. */
interface OpenString {
  start: number;
  quote: string;
  /** Open braces of the code in it (`{$row["id"]}`). */
  braces: number;
}

const OPEN_TAG_RE = /<\?(?:=|php(?=\s|$))/gi;
const SHORT_OPEN_TAG_RE = /<\?(?:=|php(?=\s|$))?/gi;
const CODE_RE = /\/\/|\/\*|#(?!\[)|['"`{}]|<<<|\?>|\b__halt_compiler\b/gi;
const LINE_COMMENT_END_RE = /\?>|[\r\n]/g;
/** In an interpolated string: an escape, a quote, or the start of code. */
const STRING_RE = /\\[\s\S]|["`]|\{(?=\$)|\$\{/g;
const HEREDOC_RE = /<<<[ \t]*(["']?)([a-z_\x80-\uffff][\w\x80-\uffff]*)\1(?=[\r\n])/iy;

/** The file opens code with `<?`, as many old projects do (`short_open_tag`). In others this is only the start of `<?xml`. */
export function usesShortTags(source: string): boolean {
  return /<\?(?=\s)/.test(source) && !/<\?xml\b/i.test(source);
}

/** The next match of a global expression, or that of a sticky one, at `from`. */
export function matchFrom(re: RegExp, text: string, from: number): RegExpExecArray | null {
  re.lastIndex = from;
  return re.exec(text);
}

/** The regions of a PHP file, in order. The rest of it is code. */
export function phpRegions(source: string): PhpRegion[] {
  const regions: PhpRegion[] = [];
  /** Innermost last. */
  const open: OpenString[] = [];
  /** Reading the text of the innermost open string, not the code in it. */
  let inText = false;

  const add = (kind: PhpRegion["kind"], start: number, end: number): number => {
    if (open.length === 0) {
      regions.push({ kind, start, end });
    }
    return end;
  };
  const openTag = usesShortTags(source) ? SHORT_OPEN_TAG_RE : OPEN_TAG_RE;
  const afterOpenTag = (from: number): number => {
    const tag = matchFrom(openTag, source, from);
    return tag ? tag.index + tag[0].length : source.length;
  };
  const afterLiteral = (from: number): number => {
    let end = from;
    while (end < source.length && source[end] !== "'") {
      end += source[end] === "\\" ? 2 : 1;
    }
    return Math.min(end + 1, source.length);
  };
  const afterHeredoc = (label: string, from: number): number => {
    const closing = matchFrom(new RegExp(`^[ \\t]*${label}(?![\\w\\x80-\\uffff])`, "gm"), source, from);
    return closing ? closing.index + closing[0].length : source.length;
  };

  let at = add("html", 0, afterOpenTag(0));
  while (at < source.length) {
    const token = matchFrom(inText ? STRING_RE : CODE_RE, source, at);
    if (!token) {
      break;
    }
    const start = token.index;
    at = start + token[0].length;
    const string = open[open.length - 1];
    if (inText) {
      if (token[0] === string.quote) {
        open.pop();
        inText = false;
        add("string", string.start, at);
      } else if (token[0] === "{" || token[0] === "${") {
        string.braces = 1;
        inText = false;
      }
      continue;
    }
    switch (token[0].toLowerCase()) {
      case "'":
        at = add("string", start, afterLiteral(at));
        break;
      case '"':
      case "`":
        open.push({ start, quote: token[0], braces: 0 });
        inText = true;
        break;
      case "{":
        if (string) {
          string.braces++;
        }
        break;
      case "}":
        inText = string !== undefined && --string.braces === 0;
        break;
      case "//":
      case "#":
        at = add("comment", start, matchFrom(LINE_COMMENT_END_RE, source, at)?.index ?? source.length);
        break;
      case "/*": {
        const end = source.indexOf("*/", at);
        at = add("comment", start, end === -1 ? source.length : end + 2);
        break;
      }
      case "<<<": {
        const heredoc = matchFrom(HEREDOC_RE, source, start);
        if (heredoc) {
          at = add("string", start, afterHeredoc(heredoc[2], HEREDOC_RE.lastIndex));
        }
        break;
      }
      case "?>":
        at = add("html", start, afterOpenTag(at));
        break;
      default:
        // __halt_compiler: what follows is data.
        at = add("html", start, source.length);
    }
  }
  if (open.length > 0) {
    regions.push({ kind: "string", start: open[0].start, end: source.length });
  }
  return regions;
}

/** Index of the first region that ends after `offset`. */
function firstEndingAfter(regions: readonly PhpRegion[], offset: number): number {
  let low = 0;
  let high = regions.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (regions[mid].end <= offset) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

/** The region `offset` is inside of, or null when a line comment can be written there. */
export function regionAt(regions: readonly PhpRegion[], offset: number): PhpRegion | null {
  const region = regions[firstEndingAfter(regions, offset)];
  // The start of the file is HTML even when it begins with `<?php`.
  return region && (region.start < offset || offset === 0) ? region : null;
}

/** Offset of the first code at or after `from`, or null. */
export function nextCode(source: string, regions: readonly PhpRegion[], from: number): number | null {
  let at = from;
  for (let i = firstEndingAfter(regions, from); ; i++) {
    const code = matchFrom(/\S/g, source, at);
    const region = regions[i];
    if (!code || !region || region.start > code.index || region.kind === "string") {
      return code?.index ?? null;
    }
    at = region.end;
  }
}
