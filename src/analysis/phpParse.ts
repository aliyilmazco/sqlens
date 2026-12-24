/**
 * PHP source -> AST, for code that is being edited.
 *
 * php-parser recovers from most syntax errors, but on some unfinished input its
 * lexer or parser loops forever without consuming text. The engines created here
 * count the steps taken since the parser last moved forward and throw when there
 * are too many, so every input returns. The line that broke the parser is then
 * blanked (offsets stay the same) and parsing is retried, which keeps the
 * queries in the rest of the file.
 */

import { Engine } from "php-parser";
import { usesShortTags } from "./phpRegions";

/**
 * Parser steps allowed without reading any new text. Unwinding deeply nested
 * code at the end of a file legitimately takes some; an endless loop takes all.
 */
const MAX_STALLED_STEPS = 20_000;

/** Lines that may be blanked before a file is given up. */
const MAX_REPAIRS = 5;

const MAX_ATTRIBUTE_ARGUMENTS = 2_000;

class ParserStalledError extends Error {}

/** php-parser internals the guard relies on (not part of its type declarations). */
interface EngineInternals {
  lexer: {
    offset: number;
    size: number;
    conditionStack: string[];
    short_tags: boolean;
    attributeIndex: number;
    attributeListDepth: Record<number, number>;
    yylloc: { first_offset: number; first_line: number };
    setInput(input: string): unknown;
    begin(condition: string): unknown;
    input(): string;
  };
  parser: {
    lex(): unknown;
    raiseError(...args: unknown[]): unknown;
    node(name?: string): unknown;
  };
}

/** One php-parser engine that throws instead of looping. */
class GuardedEngine {
  private readonly engine: Engine;
  private readonly internals: EngineInternals;
  private furthest = -1;
  private stalled = 0;
  private attributeStart = 0;

  constructor(options: { suppressErrors: boolean; withPositions: boolean }) {
    this.engine = new Engine({
      parser: { extractDoc: false, php7: true, suppressErrors: options.suppressErrors },
      ast: { withPositions: options.withPositions },
    });
    this.internals = this.engine as unknown as EngineInternals;
    this.installGuard();
  }

  parse(text: string): any {
    this.internals.lexer.short_tags = usesShortTags(text);
    // The final newline ends tokens the lexer reads past the end of the file for
    // (`enum Name`); being appended, it does not move any position.
    return this.engine.parseCode(text + "\n", "");
  }

  /** Offset of the `#[` the lexer was inside of when the last parse failed, or null. */
  get openAttribute(): number | null {
    return this.internals.lexer.conditionStack.includes("ST_ATTRIBUTE") ? this.attributeStart : null;
  }

  /** Line (1-based) of the token the last parse failed at. */
  get currentLine(): number {
    return this.internals.lexer.yylloc.first_line;
  }

  private step(): void {
    const { offset } = this.internals.lexer;
    if (offset > this.furthest) {
      this.furthest = offset;
      this.stalled = 0;
    } else if (++this.stalled > MAX_STALLED_STEPS) {
      throw new ParserStalledError("The PHP parser stopped making progress");
    }
  }

  private installGuard(): void {
    const { lexer, parser } = this.internals;
    const { setInput, begin, input } = lexer;
    const { lex, raiseError, node } = parser;

    lexer.setInput = (text) => {
      this.furthest = -1;
      this.stalled = 0;
      // The lexer keeps these between files; a failed parse leaves them open.
      lexer.attributeIndex = 0;
      lexer.attributeListDepth = {};
      return setInput.call(lexer, text);
    };
    lexer.begin = (condition) => {
      if (condition === "ST_ATTRIBUTE") {
        this.attributeStart = lexer.yylloc.first_offset;
      }
      return begin.call(lexer, condition);
    };
    lexer.input = () => {
      if (lexer.offset >= lexer.size) {
        this.step();
      }
      return input.call(lexer);
    };
    parser.lex = () => {
      this.step();
      return lex.call(parser);
    };
    parser.raiseError = (...args) => {
      this.step();
      return raiseError.apply(parser, args);
    };
    parser.node = (name) => {
      this.step();
      return node.call(parser, name);
    };
  }
}

/** Replace text by spaces, keeping line breaks and therefore every position. */
function blank(text: string, start: number, end: number): string {
  return text.slice(0, start) + text.slice(start, end).replace(/[^\r\n]/g, " ") + text.slice(end);
}

/** Blank the given 1-based line, or the closest line above it that has text. */
function blankLine(text: string, line: number): string | null {
  const lines = text.split("\n");
  let index = Math.min(line, lines.length) - 1;
  while (index >= 0 && lines[index].trim() === "") {
    index--;
  }
  if (index < 0) {
    return null;
  }
  lines[index] = blank(lines[index], 0, lines[index].length);
  return lines.join("\n");
}

/** Offset after the `)` matching the `(` at `open`, or -1 when it is not closed within the attribute. */
function closingParenthesis(text: string, open: number): number {
  const end = Math.min(text.length, open + MAX_ATTRIBUTE_ARGUMENTS);
  let depth = 0;
  for (let i = open; i < end; i++) {
    const ch = text[i];
    if (ch === "'" || ch === "\"") {
      i++;
      while (i < end && text[i] !== ch) {
        i += text[i] === "\\" ? 2 : 1;
      }
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      if (--depth === 0) {
        return i + 1;
      }
    } else if (ch === ";" || ch === "{") {
      return -1;
    }
  }
  return -1;
}

/**
 * End of the attribute list opened at `start` whose `]` is missing: after the
 * last complete attribute (`#[Route('/a')`), else the end of the line.
 */
function unclosedAttributeEnd(text: string, start: number): number {
  const name = /[ \t]*[\w\\\x80-\uffff]+[ \t]*/y;
  const separator = /\s*,\s*/y;
  let pos = start + 2;
  for (;;) {
    name.lastIndex = pos;
    if (!name.test(text)) {
      return pos;
    }
    pos = name.lastIndex;
    if (text[pos] === "(") {
      const close = closingParenthesis(text, pos);
      if (close === -1) {
        const lineEnd = text.indexOf("\n", pos);
        return lineEnd === -1 ? text.length : lineEnd;
      }
      pos = close;
    }
    separator.lastIndex = pos;
    if (!separator.test(text)) {
      return pos;
    }
    pos = separator.lastIndex;
  }
}

export class PhpParser {
  /** Keeps partial ASTs for files with syntax errors (e.g. while typing). */
  private readonly lenient = new GuardedEngine({ suppressErrors: true, withPositions: true });
  /** Used only to find the line of the first syntax error. */
  private readonly strict = new GuardedEngine({ suppressErrors: false, withPositions: false });

  /** AST of `code` with positions into `code`, or null when it cannot be parsed even in part. */
  parse(code: string): any | null {
    let text = code;
    for (let repairs = 0; ; repairs++) {
      try {
        return this.lenient.parse(text);
      } catch {
        const repaired = repairs < MAX_REPAIRS ? this.repair(text) : null;
        if (repaired === null || repaired === text) {
          return null;
        }
        text = repaired;
      }
    }
  }

  /** Blank what made the last parse of `text` fail; null when there is nothing left to blank. */
  private repair(text: string): string | null {
    const attribute = this.lenient.openAttribute;
    if (attribute !== null) {
      return blank(text, attribute, unclosedAttributeEnd(text, attribute));
    }
    return blankLine(text, this.errorLine(text) ?? this.lenient.currentLine);
  }

  private errorLine(text: string): number | null {
    try {
      this.strict.parse(text);
      return null;
    } catch (error: any) {
      return typeof error?.lineNumber === "number" ? error.lineNumber : this.strict.currentLine;
    }
  }
}
