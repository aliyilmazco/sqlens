/**
 * Is the result of a query only ever asked "zero or not"? Only then can a
 * COUNT(*) be replaced by EXISTS, which returns 0 or 1 instead of the count.
 * Anything that is not recognized counts as another use of the value.
 */
import { SQLCall } from "../phpAst";
import { calledName, CallSite, PhpStatement, callStatements, maskPhp, skipBrackets, splitPhpStatements } from "./rulePhp";

export type ResultSite = CallSite & Pick<SQLCall, "enclosingFunctionCode">;

/** Stands for the result, or a handle or value read from it, in a rewritten statement. */
const VALUE = "`";
/** The same after a cast to a number. EXISTS is a boolean in PostgreSQL, so `=== 0` needs the cast. */
const NUMBER = "`#";

/** Expressions that hand the value on unchanged; each is rewritten to VALUE. */
const SAME_VALUE_RES: Array<[RegExp, string]> = [
  // ->fetchColumn(), ->fetch_row(), ->execute([$id]), ->close()
  [/`\s*\??->\s*\w+\s*\((?:[^()`]|\([^()`]*\))*\)/, VALUE],
  // $row[0], but not $row['total']
  [/`\s*\[\s*\d+\s*\]/, VALUE],
  [/\(\s*int(?:eger)?\s*\)\s*`#?/, NUMBER],
  [/\bintval\s*\(\s*`#?\s*\)/, NUMBER],
  // current($row), mysqli_fetch_row($res), $wpdb->get_var($wpdb->prepare(...))
  [/(?:\b(?:current|reset|unset|mysqli?_(?:fetch_row|fetch_array|fetch_column|result|free_result|stmt_execute|stmt_close)|pg_(?:fetch_result|fetch_row|free_result))|\$\w+(?:->\w+)*->get_var)\s*\(\s*`(?:\s*,\s*\d+)*\s*\)/, VALUE],
  // ($n), but not the parentheses of a call
  [/(?<![\w$\]]\s*)\(\s*(`#?)\s*\)/, "$1"],
  // $n ?? 0, $n ?: 0
  [/(`#?)\s*\?[?:]\s*0(?![\w.])/, "$1"],
];

/** Where an expression can start and end. */
const STARTS_RE = /(?:^|[([,?:]|=>|&&|\|\||(?<![=!<>+\-*/.%&|^?])=|\b(?:return|echo|print|and|or|xor))\s*$/;
const ENDS_RE = /^\s*(?:$|[),:\]]|&&|\|\||\?(?![?:>])|(?:and|or|xor)\b)/;
/** "> 0", "== 0", "<= 0", "< 1", ">= 1" after the value; "0 <", "0 ==", "1 <=" before it. */
const COMPARED_AFTER_RE = /^\s*(?:(?:>(?!=)|[!=]=(=?)|<=)\s*0(?![\w.])|(?:<(?![=<>])|>=)\s*1(?![\w.]))/;
const COMPARED_BEFORE_RE = /(?<![\w.$\]])(?:0\s*(?:<(?![=<>])|[!=]=(=?))|1\s*<=)\s*$/;
const CONDITION_RE = /(?:\b(?:if|elseif|while|empty)\s*\(|\(\s*bool\s*\)|!|&&|\|\||\b(?:and|or|xor))\s*$/;
/** Constructs that read local variables without naming them. */
const READS_LOCALS_RE = /\b(?:compact|get_defined_vars|include|include_once|require|require_once|eval)\b|\$\$/;

/** Is the value between `before` and `after` only tested for being zero or not? */
function isTest(before: string, after: string, isNumber: boolean): boolean {
  const compared = COMPARED_AFTER_RE.exec(after);
  if (compared) {
    return (isNumber || !compared[1]) && STARTS_RE.test(before) && ENDS_RE.test(after.slice(compared[0].length));
  }
  const reversed = COMPARED_BEFORE_RE.exec(before);
  if (reversed) {
    return (isNumber || !reversed[1]) && STARTS_RE.test(before.slice(0, reversed.index)) && ENDS_RE.test(after);
  }
  if (CONDITION_RE.test(before)) {
    return ENDS_RE.test(after);
  }
  return STARTS_RE.test(before) && /^\s*(?:&&|\|\||\?(?![?:>]))/.test(after);
}

/** Variables that hold the value, with VALUE or NUMBER for each. */
type Tracked = Map<string, string>;

/** Shorten the statement until VALUE stands where the value is finally used. */
function rewrite(statement: string, tracked: Tracked): string {
  let text = statement;
  let previous: string;
  do {
    previous = text;
    for (const [re, value] of SAME_VALUE_RES) {
      text = text.replace(re, value);
    }
    // ($n = <value>) inside a condition.
    text = text.replace(/(?<![\w$\]]\s*)\(\s*(\$\w+)\s*=\s*(`#?)\s*\)/, (_, name: string, value: string) => {
      tracked.set(name, value);
      return value;
    });
  } while (text !== previous);
  return text;
}

function normalize(statement: string): string {
  return statement.replace(/<\?php|@/g, "").replace(/\s+/g, " ").trim();
}

/** Replace the call, with its receiver, by VALUE. */
function withoutCall(statement: string, method: string): string | undefined {
  const call = new RegExp(`\\b${method}\\s*\\(`).exec(statement);
  if (!call) {
    return undefined;
  }
  const receiver = /(?:\$|\b)\w+(?:\s*(?:->|::)\s*\w+(?:\(\))?)*\s*(?:->|::)\s*$/.exec(statement.slice(0, call.index));
  const end = skipBrackets(statement, call.index + call[0].length - 1, statement.length);
  return statement.slice(0, receiver?.index ?? call.index) + VALUE + statement.slice(end);
}

function occurrences(text: string, name: string): number {
  return text.match(new RegExp(`\\${name}(?!\\w)`, "g"))?.length ?? 0;
}

/** The variable stands in a string (`"$n rows"`, `"${n} rows"`), so it is printed or passed on. */
function isInString({ code, bare }: PhpStatement, name: string): boolean {
  return occurrences(code, name) !== occurrences(bare, name) || new RegExp(`\\$\\{\\s*${name.slice(1)}\\b`).test(code);
}

/** Code above the call reads the variable, and a loop can bring it there with the value of the last round. */
function isReadInNextRound(before: string, name: string): boolean {
  return /\b(?:for|foreach|while|do)\b/.test(before) && new RegExp(`\\${name}(?!\\w)(?!\\s*=(?![=>]))`).test(before);
}

/** Follow the value from the statement of the call to the end of the source. */
function onlyTestedFrom(source: string, statements: PhpStatement[], at: number, method: string): boolean {
  const bare = maskPhp(source, true);
  const tracked: Tracked = new Map();
  const seen = new Set<string>();
  let tested = false;
  // Brace depth relative to the call, to tell unconditional reassignments apart.
  let depth = 0;
  let lowest = 0;

  for (let i = at; i < statements.length; i++) {
    for (const brace of i > at ? bare.slice(statements[i - 1].start, statements[i].start).match(/[{}]/g) ?? [] : []) {
      depth += brace === "{" ? 1 : -1;
      lowest = Math.min(lowest, depth);
    }
    let text = normalize(statements[i].bare);
    if (i === at) {
      const replaced = withoutCall(text, method);
      if (replaced === undefined) {
        return false;
      }
      text = replaced;
    } else if (tracked.size > 0 && READS_LOCALS_RE.test(statements[i].bare)) {
      return false;
    }

    const target = /^(\$\w+)\s*=(?![=>])\s*/.exec(text);
    let value = target ? text.slice(target[0].length) : text;
    for (const [name, held] of tracked) {
      if (isInString(statements[i], name)) {
        return false;
      }
      value = value.replace(new RegExp(`\\${name}(?!\\w)`, "g"), held);
    }
    for (const bound of /`\s*->\s*(?:bind_result|bindColumn)\s*\(([^()]*)\)/.exec(value)?.[1].match(/\$\w+/g) ?? []) {
      tracked.set(bound, VALUE);
    }
    value = rewrite(value, tracked);

    if (value === VALUE || value === NUMBER) {
      if (target) {
        tracked.set(target[1], value);
      }
    } else {
      for (let k = value.indexOf(VALUE); k !== -1; k = value.indexOf(VALUE, k + 1)) {
        const isNumber = value.startsWith(NUMBER, k);
        if (!isTest(value.slice(0, k), value.slice(k + (isNumber ? NUMBER : VALUE).length), isNumber)) {
          return false;
        }
        tested = true;
      }
      if (target && depth <= lowest) {
        tracked.delete(target[1]);
      }
    }
    tracked.forEach((_, name) => seen.add(name));
  }
  if (!tested || seen.size === 0) {
    return tested;
  }

  // Held in a variable, the value can also leave by reference, as a global or into a template.
  const before = bare.slice(0, statements[at].start);
  const escapes = /\$GLOBALS\b/.test(bare) || [...seen].some(name =>
    new RegExp(`(?:(?<!&)&(?!&)\\s*|\\b(?:global|static)\\s[^;]*)\\${name}(?!\\w)`).test(bare)
    || isReadInNextRound(before, name));
  return !escapes && !/\?>\s*\S/.test(source.slice(statements[at].start));
}

/** True only when every use of the result, seen in the whole function, is an emptiness check. */
export function onlyTestsForRows(call: ResultSite): boolean {
  const wanted = callStatements(call)[0]?.code.trim();
  if (!wanted) {
    return false;
  }
  const source = call.enclosingFunctionCode || call.surroundingCode;
  const statements = splitPhpStatements(source);
  const method = calledName(call);
  // Identical statements cannot be told apart, so all of them must qualify;
  // many copies are not worth following one by one.
  const found = statements.flatMap((s, i) => (s.code.trim().endsWith(wanted) ? [i] : []));
  return found.length > 0 && found.length <= 8 && found.every(i => onlyTestedFrom(source, statements, i, method));
}
