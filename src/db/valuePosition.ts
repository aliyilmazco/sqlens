/**
 * Decides whether a PHP expression inside a statement stands for one value.
 * Only then can it be bound: `WHERE $where` or `ORDER BY $column` would still
 * run with a bound parameter, but as a different query.
 */
import { isNonOperandWord, isPunct, nextIndex, previousIndex, SqlDialect, Token, wordOf } from "./sqlLexer";

/** What a parenthesis or bracket encloses. */
type FrameKind = "statement" | "arguments" | "row" | "names" | "list" | "group" | "subscript";

interface Frame {
  kind: FrameKind;
  /** Index of the opening token, -1 for the statement itself. */
  open: number;
  /** Function name in front of the parenthesis, upper case. */
  callee: string;
}

interface Scope {
  frame: Frame;
  /** The clause keyword that applies inside the frame ("" before the first one). */
  clause: string;
  /** A BETWEEN is waiting for its AND. */
  inBetween: boolean;
  /** Inside `CASE operand WHEN value ...`. */
  simpleCase: boolean;
  /** Commas so far, which is the number of the current argument. */
  commas: number;
}

const CLAUSE_WORDS = new Set(
  "SELECT FROM JOIN WHERE HAVING ON SET VALUES LIMIT OFFSET BY INTO WITH RETURNING UPDATE".split(" ")
);

/** Always followed by a value. */
const VALUE_WORDS = new Set(
  "LIMIT OFFSET LIKE ILIKE RLIKE REGEXP BETWEEN SYMMETRIC DIV MOD THEN ELSE ESCAPE INTERVAL FIRST NEXT ZONE BOTH LEADING TRAILING".split(" ")
);

/** Start a condition: a value may follow, but only when it is compared with something. */
const CONDITION_WORDS = new Set("WHERE AND OR XOR NOT ON HAVING WHEN".split(" "));

const LIKE_WORDS = new Set("LIKE ILIKE RLIKE REGEXP SIMILAR BETWEEN".split(" "));

const LITERAL_WORDS = new Set("NULL TRUE FALSE DEFAULT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER".split(" "));

/** Over a constant these say nothing about the column the PHP code meant. */
const AGGREGATES = new Set("COUNT SUM AVG MIN MAX".split(" "));

/** A list of names follows in parentheses. */
const NAME_LIST_WORDS = new Set("USING MATCH CONFLICT KEY INDEX PARTITION COLUMNS OVER ROLLUP CUBE SETS".split(" "));

/** Comma lists PHP code usually builds as one string. */
const LIST_WORDS = new Set("IN FIELD".split(" "));

/** Which argument is a format that looks like printf: `DATE_FORMAT(d, '%d')`. */
const DATE_FORMAT_ARGUMENT = new Map([
  ["DATE_FORMAT", 1],
  ["TIME_FORMAT", 1],
  ["STR_TO_DATE", 1],
  ["FROM_UNIXTIME", 1],
  ["STRFTIME", 0],
]);

const OPERATOR_CHARACTERS = new Set("=<>!~+-*/%^|&#?".split(""));

/** The PHP expression touches other text, so it is only a part of a name or value. */
export function isFused(tokens: readonly Token[], index: number): boolean {
  const joins = (token: Token | undefined) =>
    token !== undefined && (token.type !== "punct" ? token.type !== "space" : ".$@`".includes(token.value));
  return joins(tokens[index - 1]) || joins(tokens[index + 1]) || isPunct(tokens[index + 1], "(");
}

export class ValuePositions {
  private readonly scopes: Scope[] = [];

  constructor(
    private readonly tokens: readonly Token[],
    private readonly dialect: SqlDialect
  ) {
    this.readScopes();
  }

  /** True when the token stands where SQL expects exactly one value. */
  isValue(index: number): boolean {
    return !isFused(this.tokens, index) && this.expectsValue(index);
  }

  /** True inside `IN (...)` or `ARRAY[...]`. */
  isListItem(index: number): boolean {
    const { frame, clause } = this.scopes[index];
    return frame.kind === "list" && clause === "";
  }

  /** True for the format argument of DATE_FORMAT and the like. */
  isDateFormat(index: number): boolean {
    const { frame, commas } = this.scopes[index];
    return DATE_FORMAT_ARGUMENT.get(frame.callee) === commas;
  }

  private readScopes(): void {
    const stack: Scope[] = [
      { frame: { kind: "statement", open: -1, callee: "" }, clause: "", inBetween: false, simpleCase: false, commas: 0 },
    ];
    this.tokens.forEach((token, index) => {
      const scope = stack[stack.length - 1];
      this.scopes.push({ ...scope });
      if (isPunct(token, "(") || isPunct(token, "[")) {
        stack.push({
          frame: this.openFrame(index, scope),
          clause: "",
          inBetween: false,
          simpleCase: false,
          commas: 0,
        });
      } else if (isPunct(token, ")") || isPunct(token, "]")) {
        if (stack.length > 1) {
          stack.pop();
        }
      } else if (isPunct(token, ",")) {
        scope.commas++;
      } else if (token.type === "word") {
        this.applyKeyword(index, scope);
      }
    });
  }

  private applyKeyword(index: number, scope: Scope): void {
    const word = wordOf(this.tokens[index]);
    if (word === "BETWEEN") {
      scope.inBetween = true;
    } else if (word === "AND") {
      scope.inBetween = false;
    } else if (word === "CASE") {
      scope.simpleCase = wordOf(this.tokens[nextIndex(this.tokens, index)]) !== "WHEN";
    } else if (CLAUSE_WORDS.has(word) && !(word === "FROM" && this.isValueFrom(index, scope))) {
      scope.clause = word;
      scope.inBetween = false;
    }
  }

  /** `SUBSTRING(x FROM 2)`, `EXTRACT(YEAR FROM d)` and `IS DISTINCT FROM x` do not name a table. */
  private isValueFrom(index: number, scope: Scope): boolean {
    const before = previousIndex(this.tokens, index);
    const beforeThat = wordOf(this.tokens[previousIndex(this.tokens, before)]);
    const isDistinctFrom =
      wordOf(this.tokens[before]) === "DISTINCT" && (beforeThat === "IS" || beforeThat === "NOT");
    return isDistinctFrom || (scope.frame.kind === "arguments" && scope.clause === "");
  }

  private openFrame(open: number, scope: Scope): Frame {
    const calleeIndex = previousIndex(this.tokens, open);
    const callee = this.tokens[calleeIndex];
    const word = wordOf(callee);
    const frame = (kind: FrameKind): Frame => ({ kind, open, callee: word });

    if (isPunct(this.tokens[open], "[")) {
      return frame(word === "ARRAY" || scope.frame.kind === "list" ? "list" : "subscript");
    }
    if (LIST_WORDS.has(word)) {
      return frame("list");
    }
    if (word === "VALUES" || word === "VALUE" || scope.clause === "VALUES") {
      return frame("row");
    }
    if (NAME_LIST_WORDS.has(word)) {
      return frame("names");
    }
    if (word === "ANY" || word === "SOME") {
      return frame("arguments");
    }
    if (callee?.type === "ident" || (word !== "" && (!isNonOperandWord(callee) || FUNCTION_KEYWORDS.has(word)))) {
      const namesColumns = scope.clause === "INTO" || (scope.clause === "WITH" && scope.frame.kind === "statement");
      return frame(namesColumns ? "names" : "arguments");
    }
    return frame("group");
  }

  private expectsValue(index: number): boolean {
    const before = previousIndex(this.tokens, index);
    const previous = this.tokens[before];
    if (previous?.type === "word") {
      return this.followsValueWord(index, before);
    }
    if (previous?.type !== "punct") {
      return false;
    }
    switch (previous.value) {
      case "(":
        return this.startsParentheses(index, before);
      case ",":
        return this.followsComma(index);
      case "[":
        return this.scopes[index].frame.kind === "subscript";
      case ":":
        return this.scopes[index].frame.kind === "subscript";
      case "@":
        // "@@" (text search) and "<@" are operators, "@name" is a variable.
        return isPunct(this.tokens[before - 1], "@") || isPunct(this.tokens[before - 1], "<");
      default:
        return OPERATOR_CHARACTERS.has(previous.value) && this.followsOperator(index, before);
    }
  }

  private followsOperator(index: number, operator: number): boolean {
    const { value } = this.tokens[operator];
    if (this.dialect === "mysql" && "&|".includes(value) && isPunct(this.tokens[operator - 1], value)) {
      // MySQL's other spelling of AND / OR.
      return this.isComparedWithColumn(index);
    }
    const left = this.tokens[previousIndex(this.tokens, operator)];
    const hasLeftOperand =
      left !== undefined &&
      !isNonOperandWord(left) &&
      !(left.type === "punct" && !")]?".includes(left.value));
    if (value === "*") {
      return hasLeftOperand;
    }
    if ("-+!~".includes(value) && !hasLeftOperand) {
      return this.expectsValue(operator);
    }
    return true;
  }

  private startsParentheses(index: number, open: number): boolean {
    const { frame } = this.scopes[index];
    switch (frame.kind) {
      case "row":
        return true;
      case "arguments":
        return !(AGGREGATES.has(frame.callee) && isPunct(this.tokens[nextIndex(this.tokens, index)], ")"));
      case "group":
        return this.expectsValue(open) || this.isComparedWithColumn(index);
      case "list":
        return this.listsSingleValues(open);
      default:
        return false;
    }
  }

  /**
   * `IN ($a, $b)` has one variable per value. `IN ($ids)` and `IN (0, $ids)`
   * are the usual ways to splice in a whole list.
   */
  private listsSingleValues(open: number): boolean {
    let count = 0;
    let i = open;
    do {
      i = nextIndex(this.tokens, i);
      if (this.tokens[i]?.type !== "php") {
        return false;
      }
      count++;
      i = nextIndex(this.tokens, i);
    } while (isPunct(this.tokens[i], ","));
    return count > 1 && isPunct(this.tokens[i], ")");
  }

  private followsComma(index: number): boolean {
    const { frame, clause } = this.scopes[index];
    if (clause !== "") {
      return clause === "LIMIT";
    }
    switch (frame.kind) {
      case "row":
      case "arguments":
        return true;
      case "group":
        return this.expectsValue(frame.open);
      case "list":
        return this.listsSingleValues(frame.open);
      default:
        return false;
    }
  }

  private followsValueWord(index: number, before: number): boolean {
    const word = wordOf(this.tokens[before]);
    const { frame, clause, simpleCase } = this.scopes[index];
    if (VALUE_WORDS.has(word)) {
      return true;
    }
    if (word === "AND" && this.scopes[before].inBetween) {
      return true;
    }
    if (word === "WHEN" && simpleCase) {
      return true;
    }
    if (CONDITION_WORDS.has(word)) {
      return this.isComparedWithColumn(index);
    }
    switch (word) {
      case "BINARY":
        return this.expectsValue(before);
      case "FROM":
        return this.isValueFrom(before, this.scopes[before]);
      case "FOR":
        return frame.kind === "arguments" && clause === "";
      case "IN":
        return frame.kind === "arguments" && frame.callee === "POSITION";
      case "TO":
        return wordOf(this.tokens[previousIndex(this.tokens, before)]) === "SIMILAR";
      default:
        return false;
    }
  }

  /**
   * `$min <= price` compares a value with a column. When the other side is a
   * literal or another placeholder (`$column = 5`), the PHP expression has to
   * be the column name.
   */
  private isComparedWithColumn(index: number): boolean {
    let i = nextIndex(this.tokens, index);
    if (wordOf(this.tokens[i]) === "NOT") {
      i = nextIndex(this.tokens, i);
    }
    if (LIKE_WORDS.has(wordOf(this.tokens[i]))) {
      i = nextIndex(this.tokens, i);
    } else {
      const start = i;
      while (this.tokens[i]?.type === "punct" && "=<>!".includes(this.tokens[i].value)) {
        i++;
      }
      if (i === start) {
        return false;
      }
      i = nextIndex(this.tokens, i - 1);
    }
    const other = this.tokens[i];
    const isName =
      other?.type === "ident" ||
      (other?.type === "word" && !isNonOperandWord(other) && !LITERAL_WORDS.has(wordOf(other)));
    return isName && !isPunct(this.tokens[nextIndex(this.tokens, i)], "(");
  }
}

/** Keywords that are functions when a parenthesis follows. */
const FUNCTION_KEYWORDS = new Set("LEFT RIGHT REPLACE INSERT MOD".split(" "));
