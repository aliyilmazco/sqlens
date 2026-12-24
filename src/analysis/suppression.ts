/**
 * Comments that silence the findings of a query:
 *
 *   // sqlens-ignore-next-line SELECT_STAR, LARGE_OFFSET
 *   $db->query("...");  // sqlens-ignore-line SQL_INJECTION -- the reason, after two hyphens
 *   # sqlens-ignore-file SELECT_STAR
 *
 * A comment without rule names silences every rule. One with other text in
 * their place silences nothing, so a typing mistake never hides everything.
 */

import { LineIndex } from "../utils/lineIndex";
import type { TextEdit } from "../utils/phpLiteral";
import type { SQLCall } from "./phpAst";
import { matchFrom, nextCode, PhpRegion, phpRegions, regionAt } from "./phpRegions";
import { RULE_CATALOG } from "./rules/ruleTypes";

export interface IgnoreDirective {
  kind: "next-line" | "line" | "file";
  /** Upper-case rule names, or null for every rule. */
  rules: ReadonlySet<string> | null;
  /** The line it applies to, 1-based like those of SQLCall; 0 for a file. */
  line: number;
  /** Offset after the last rule name, where another name can be added. */
  listEnd: number;
}

/** What tells the lines a query is on. */
export type QueryLines = Pick<SQLCall, "line" | "sqlRange" | "statementLine" | "endLine">;

/** An edit that silences a rule, with what the comment is for afterwards. */
export interface IgnoreEdit extends TextEdit {
  directive: Pick<IgnoreDirective, "kind" | "line">;
}

/** Directives are the first thing in a comment, so that commented-out code and prose hold none. */
const START_RE = /(?:(?:\/\/|#)[ \t]*|\/\*[\s*]*)(?=sqlens-ignore-)/y;
const DIRECTIVE_RE = /sqlens-ignore-(next-line|line|file)(?![\w-])/y;
/** To another one in the next line of a block comment. */
const NEXT_DIRECTIVE_RE = /(?:[^\r\n*]|\*(?!\/))*(?:\r\n?|\n)[ \t*]*(?=sqlens-ignore-)/y;
/** Statements that no output may come before: the first ones of a file, and the cases of a switch. */
const NOT_AFTER_HTML_RE = /(?:declare|namespace|case|default)\b/iy;

interface ListSyntax {
  first: RegExp;
  other: RegExp;
  /** There are no names, and none in the next line that are only misspelt. */
  none: RegExp;
}

/** How rule names are written, given what starts the next line of the comment. */
function listSyntax(nextLine: string): ListSyntax {
  const name = String.raw`([a-z]+(?:_[a-z]+)+)(?![\w-])`;
  const misspelt = RULE_CATALOG.map(({ type }) => type.replace(/_/g, "[ -]?")).join("|");
  return {
    first: new RegExp(String.raw`[ \t:]*(?:${nextLine})?${name}`, "iy"),
    other: new RegExp(String.raw`(?:[ \t]*,[ \t]*(?:${nextLine})?|[ \t]+)${name}`, "iy"),
    none: new RegExp(String.raw`[ \t:*]*(?:$|\*\/|\?>|--(?![\w-])|(?=[\r\n])(?!${nextLine}(?:[a-z]+_|${misspelt})))`, "iy"),
  };
}

const IN_BLOCK = listSyntax(String.raw`(?:\r\n?|\n)[ \t*]*`);
/** A list goes on in a line comment that stands directly below. */
const IN_LINES = listSyntax(String.raw`(?:\r\n?|\n)[ \t]*(?:\/\/|#)[ \t]*`);

/** The rule names at `from`, or null when other text is there. */
function readRules(source: string, from: number, syntax: ListSyntax): Pick<IgnoreDirective, "rules" | "listEnd"> | null {
  const rules = new Set<string>();
  let listEnd = from;
  for (let match = matchFrom(syntax.first, source, from); match; match = matchFrom(syntax.other, source, listEnd)) {
    rules.add(match[1].toUpperCase());
    listEnd += match[0].length;
  }
  if (rules.size > 0) {
    return { rules, listEnd };
  }
  return matchFrom(syntax.none, source, from) ? { rules: null, listEnd } : null;
}

/** The directive is for this query. */
export function isFor({ kind, line }: IgnoreEdit["directive"], query: QueryLines): boolean {
  const sqlLine = query.sqlRange?.startLine ?? query.line;
  switch (kind) {
    case "file":
      return true;
    case "next-line":
      return [query.statementLine, query.line, sqlLine].includes(line);
    case "line": {
      const last = query.endLine ?? query.sqlRange?.endLine ?? query.line;
      return line === query.statementLine || (line >= Math.min(query.line, sqlLine) && line <= last);
    }
  }
}

/** The ignore comments of one PHP file. */
export class IgnoreComments {
  readonly directives: readonly IgnoreDirective[];
  private cachedRegions: PhpRegion[] | undefined;
  private cachedLines: LineIndex | undefined;

  constructor(private readonly source: string) {
    this.directives = source.includes("sqlens-ignore-") ? this.readDirectives() : [];
  }

  /** A comment silences this rule for the query. */
  isIgnored(rule: string, query: QueryLines): boolean {
    return this.directives.some((d) => (d.rules === null || d.rules.has(rule)) && isFor(d, query));
  }

  /** The edit that silences `rule` for one query, or null when there is no place for a comment. */
  queryEdit(rule: string, query: QueryLines): IgnoreEdit | null {
    const existing = this.directives.find((d) => d.kind !== "file" && d.rules && isFor(d, query));
    if (existing) {
      return this.addName(existing, rule);
    }
    const sqlLine = query.sqlRange?.startLine ?? query.line;
    return this.commentAbove([query.statementLine ?? query.line, query.line, sqlLine], "next-line", rule);
  }

  /** The edit that silences `rule` in the whole file, or null when there is no place for a comment. */
  fileEdit(rule: string): IgnoreEdit | null {
    const existing = this.directives.find((d) => d.kind === "file" && d.rules);
    if (existing) {
      return this.addName(existing, rule);
    }
    // The first line that starts in PHP code; in a template with only short pieces of code, the first line.
    const below = Array.from({ length: this.lines.lineCount - 1 }, (_, i) => i + 2);
    const inCode = below.find((line) => {
      const start = this.lines.offsetAt(line - 1, 0);
      return start < this.source.length && !regionAt(this.regions, start);
    });
    return this.commentAbove([inCode ?? (this.source.startsWith("#!") ? 2 : 1)], "file", rule);
  }

  private get regions(): PhpRegion[] {
    return this.cachedRegions ??= phpRegions(this.source);
  }

  private get lines(): LineIndex {
    return this.cachedLines ??= new LineIndex(this.source);
  }

  private readDirectives(): IgnoreDirective[] {
    const { source, regions, lines } = this;
    const lineOf = (offset: number): number => lines.positionAt(offset).line + 1;
    const directives: IgnoreDirective[] = [];

    // The end of the line a comment ends in, and the code below it; comments in a row share both.
    let lineEnd = -1;
    let code: number | null = -1;
    const codeBelow = (offset: number): number | null => {
      if (lineEnd < offset) {
        const found = source.indexOf("\n", offset);
        lineEnd = found === -1 ? source.length : found;
      }
      if (code !== null && code <= lineEnd) {
        code = nextCode(source, regions, lineEnd + 1);
      }
      return code;
    };

    for (const region of regions.filter((r) => r.kind === "comment")) {
      const isBlock = source[region.start + 1] === "*";
      let step = matchFrom(START_RE, source, region.start);
      while (step) {
        const start = step.index + step[0].length;
        const match = matchFrom(DIRECTIVE_RE, source, start);
        const list = match && readRules(source, start + match[0].length, isBlock ? IN_BLOCK : IN_LINES);
        if (list) {
          const kind = match[1] as IgnoreDirective["kind"];
          const place = kind === "file" ? null : kind === "line" ? start : codeBelow(region.end);
          if (kind === "file" || place !== null) {
            directives.push({ kind, line: place === null ? 0 : lineOf(place), ...list });
          }
        }
        step = isBlock ? matchFrom(NEXT_DIRECTIVE_RE, source, list?.listEnd ?? start) : null;
      }
    }
    return directives;
  }

  private addName({ kind, line, listEnd }: IgnoreDirective, rule: string): IgnoreEdit {
    return { start: listEnd, end: listEnd, text: `, ${rule}`, directive: { kind, line } };
  }

  /** A comment on a line of its own, above the first of the lines (1-based) where one can stand. */
  private commentAbove(candidates: readonly number[], kind: IgnoreDirective["kind"], rule: string): IgnoreEdit | null {
    const { source, regions, lines } = this;
    const comment = `// sqlens-ignore-${kind} ${rule}`;
    const newline = source.includes("\r\n") ? "\r\n" : "\n";
    for (const line of candidates) {
      const start = lines.offsetAt(line - 1, 0);
      const edit = { start, end: start, directive: { kind, line: kind === "file" ? 0 : line } };
      const region = regionAt(regions, start);
      if (!region) {
        const indentation = source.slice(start, lines.offsetAt(line - 1, Infinity)).match(/^[ \t]*/)![0];
        return { ...edit, text: `${indentation}${comment}${newline}` };
      }
      const code = region.kind === "html" ? nextCode(source, regions, start) : null;
      if (code !== null && !matchFrom(NOT_AFTER_HTML_RE, source, code)) {
        // PHP swallows the line break after `?>`, so the page stays the same.
        return { ...edit, text: `<?php ${comment} ?>${newline}` };
      }
    }
    return null;
  }
}
