/**
 * Turns the placeholders of a statement found in PHP code into the driver's
 * parameter markers, so values are bound and never spliced into the SQL text.
 */
import { UnsafeQueryError } from "./errors";
import {
  isNamedPlaceholder,
  isNonOperandWord,
  isPunct,
  isValueQuestionMark,
  lex,
  previousIndex,
  SqlDialect,
  Token,
  TokenPosition,
  tokenPositions,
  wordOf,
} from "./sqlLexer";
import { isFused, ValuePositions } from "./valuePosition";

/** One value the user has to supply, e.g. ":email", "$id", "{$user->id}", "? #2". */
export interface ParameterSlot {
  /** Label shown to the user. Repeated named placeholders share one value. */
  label: string;
  /** How many times the placeholder occurs in the SQL. */
  occurrences: number;
}

export interface ParameterizedSql {
  /** SQL with driver parameter markers (`?` for MySQL, `$1..$n` for PostgreSQL). */
  text: string;
  /** Distinct values to ask for, in order of first appearance. */
  slots: ParameterSlot[];
  /**
   * Maps the values for `slots` (same order) to the driver's parameter array:
   * MySQL needs one value per `?` occurrence, PostgreSQL one per `$n`.
   */
  toParams(values: readonly unknown[]): unknown[];
}

/** A printf directive that takes a value; `%i` (wpdb) is an identifier and `%%` a percent sign. */
const VALUE_DIRECTIVE = /%(?:\d+\$)?[-+0]*\d*(?:\.\d+)?[sdfF]/;
/** A literal that is nothing but a directive: '%s'. With a width it could as well be a LIKE pattern. */
const WHOLE_VALUE_DIRECTIVE = /^%(?:\d+\$)?[sdfF]$/;

/** The grammar wants a literal after these, a parameter marker is a syntax error. */
const LITERAL_ONLY_WORDS: Record<SqlDialect, ReadonlySet<string>> = {
  mysql: new Set(["AS", "SEPARATOR", "COLLATE", "DATE", "TIME", "TIMESTAMP"]),
  postgresql: new Set(["DATE", "TIME", "TIMESTAMP", "TIMESTAMPTZ", "INTERVAL"]),
};

const FILL_IN_MANUALLY = "Copy the query and fill it in manually.";

/** A double holds every number with this many digits exactly. */
const MAX_EXACT_DIGITS = 15;

/** How PHP writes the value into the SQL text: `id = $id` or `name = '$name'`. */
type Spelling = "bare" | "quoted";

/**
 * MySQL compares numbers differently from text (`name = 0`, JSON values), so a
 * number that PHP writes without quotes has to be sent as one. `0012` is more
 * likely a code that PHP quotes elsewhere (`$zip = $pdo->quote($zip)`).
 */
function toNumber(value: unknown): unknown {
  const text = typeof value === "string" ? value.trim() : "";
  const isExact = text.replace(/\D/g, "").length <= MAX_EXACT_DIGITS;
  return isExact && /^-?(?:(?:0|[1-9]\d*)(?:\.\d+)?|\.\d+)$/.test(text) ? Number(text) : value;
}

/** Collects the markers in the order they are written. */
class ParameterList {
  readonly slots: ParameterSlot[] = [];
  /** Where each driver parameter takes its value from. */
  private readonly sources: { slot: number; spelling: Spelling }[] = [];
  private readonly numbers = new Map<string, number>();
  private positional = 0;

  constructor(private readonly dialect: SqlDialect) {}

  /** A placeholder that never shares its value with another one. */
  addPositional(label: string, spelling: Spelling = "quoted"): string {
    return this.add(`${label} #${++this.positional}`, spelling);
  }

  /**
   * PostgreSQL gives every `$n` one type. A PHP variable used both bare and in
   * quotes (`id = $x OR name = '$x'`) needs two, so `spelling` keeps them apart.
   */
  add(label: string, spelling: Spelling = "quoted"): string {
    let slot = this.slots.findIndex((known) => known.label === label);
    if (slot === -1) {
      slot = this.slots.push({ label, occurrences: 0 }) - 1;
    }
    this.slots[slot].occurrences++;
    if (this.dialect === "mysql") {
      this.sources.push({ slot, spelling });
      return "?";
    }
    const key = `${spelling}:${label}`;
    let number = this.numbers.get(key);
    if (number === undefined) {
      number = this.sources.push({ slot, spelling });
      this.numbers.set(key, number);
    }
    return `$${number}`;
  }

  /** PostgreSQL knows the type of every `$n` and reads the text accordingly. */
  toParams(values: readonly unknown[]): unknown[] {
    return this.sources.map(({ slot, spelling }) =>
      this.dialect === "mysql" && spelling === "bare" ? toNumber(values[slot]) : values[slot]
    );
  }
}

class Parameterizer {
  readonly parameters: ParameterList;
  readonly output: string[] = [];
  /** PDO's escaped `??` was turned into the operator `?`. */
  rewritten = false;
  private readonly positions: TokenPosition[];
  private readonly values: ValuePositions;
  /** The text went through printf / wpdb::prepare, where `%%` means `%`. */
  private readonly isPrintfTemplate: boolean;

  constructor(
    private readonly tokens: readonly Token[],
    private readonly dialect: SqlDialect
  ) {
    this.parameters = new ParameterList(dialect);
    this.positions = tokenPositions(tokens, dialect);
    this.values = new ValuePositions(tokens, dialect);
    this.isPrintfTemplate = tokens.some(
      (token, i) =>
        (token.type === "format" && token.value !== "%%" && !this.isModulo(i)) ||
        (token.type === "string" &&
          WHOLE_VALUE_DIRECTIVE.test(token.value.slice(1, -1)) &&
          !this.values.isDateFormat(i))
    );
  }

  run(): void {
    for (let i = 0; i < this.tokens.length; i++) {
      i += this.convert(i);
    }
  }

  /** Writes the token at `i` and returns how many further tokens were used up. */
  private convert(i: number): number {
    const token = this.tokens[i];
    switch (token.type) {
      case "string":
        this.convertString(i);
        return 0;
      case "ident":
        if (token.embedded) {
          throw this.notAValue(i);
        }
        break;
      case "php":
        if (!this.values.isValue(i)) {
          throw this.notAValue(i);
        }
        this.output.push(this.phpMarker(token.value, "bare"));
        return 0;
      case "format":
        this.convertDirective(i);
        return 0;
      case "punct":
        return this.convertPunctuation(i);
    }
    this.output.push(token.value);
    return 0;
  }

  private convertString(i: number): void {
    const { value, embedded } = this.tokens[i];
    const inner = /^['"]/.test(value) ? value.slice(1, -1) : "";
    if (embedded?.length === 1 && embedded[0] === inner) {
      this.pushQuotedMarker(i, this.phpMarker(inner, "quoted"));
      return;
    }
    if (WHOLE_VALUE_DIRECTIVE.test(inner) && !this.values.isDateFormat(i)) {
      this.pushQuotedMarker(i, this.directiveMarker(inner, "quoted"));
      return;
    }
    const hasDirective =
      (this.isPrintfTemplate || value.includes("%%")) && VALUE_DIRECTIVE.test(value.replaceAll("%%", ""));
    if (embedded || hasDirective) {
      throw new UnsafeQueryError(`Cannot bind a value inside the string literal ${value}. ${FILL_IN_MANUALLY}`);
    }
    this.output.push(this.isPrintfTemplate ? value.replaceAll("%%", "%") : value);
  }

  /** The marker replaces the quotes too, so it must not grow together with the words around it. */
  private pushQuotedMarker(i: number, marker: string): void {
    const before = this.tokens[previousIndex(this.tokens, i)];
    const left = this.tokens[i - 1];
    const right = this.tokens[i + 1];
    const isPrefixed = left?.type === "string" || (left?.type === "word" && !isNonOperandWord(left));
    if (isPrefixed || right?.type === "string" || LITERAL_ONLY_WORDS[this.dialect].has(wordOf(before))) {
      const shown = `${before?.value ?? ""}${left === before ? "" : " "}${this.tokens[i].value}`;
      throw new UnsafeQueryError(
        `Cannot bind ${shown}: SQL needs a literal here, not a parameter. ${FILL_IN_MANUALLY}`
      );
    }
    this.output.push(left?.type === "word" ? " " : "", marker, right?.type === "word" ? " " : "");
  }

  private convertDirective(i: number): void {
    const { value } = this.tokens[i];
    if (value === "%%") {
      this.output.push(this.isPrintfTemplate ? "%" : value);
      return;
    }
    if (this.isModulo(i)) {
      this.output.push(value);
      return;
    }
    const isNumber = /[dfF]$/.test(value);
    // A number cannot stand for a name or a condition; text and %i can.
    const isValue = isNumber
      ? !isFused(this.tokens, i)
      : value.endsWith("s") && (this.values.isValue(i) || (this.values.isListItem(i) && !isFused(this.tokens, i)));
    if (!isValue) {
      throw this.notAValue(i);
    }
    this.output.push(this.directiveMarker(value, isNumber ? "bare" : "quoted"));
  }

  /** `id %d` is "id modulo d". `%s` after an operand is more likely a spliced-in clause. */
  private isModulo(i: number): boolean {
    return this.positions[i].afterOperand && /^%[dfFi]$/.test(this.tokens[i].value);
  }

  private convertPunctuation(i: number): number {
    const token = this.tokens[i];
    const next = this.tokens[i + 1];
    const position = this.positions[i];

    if (token.value === "?") {
      if (isValueQuestionMark(this.tokens, i, position, this.dialect)) {
        this.output.push(this.parameters.addPositional("?"));
        return 0;
      }
      if (isPunct(next, "?")) {
        this.rewritten = true;
        this.output.push("?");
        return 1;
      }
    }
    if (token.value === "$" && this.dialect === "postgresql" && next?.type === "number") {
      this.output.push(this.parameters.add(`$${next.value}`));
      return 1;
    }
    if (isNamedPlaceholder(this.tokens, i, position)) {
      this.output.push(this.parameters.add(`:${next.value}`));
      return 1;
    }
    if (token.value === "%" && !position.afterOperand && next?.type === "word" && /^[sdfFi]/.test(next.value)) {
      // "%sposts": the directive is the start of a name.
      throw this.notAValue(i);
    }
    this.output.push(token.value);
    return 0;
  }

  private phpMarker(expression: string, spelling: Spelling): string {
    return expression === "[EXPR]"
      ? this.parameters.addPositional(expression, spelling)
      : this.parameters.add(expression, spelling);
  }

  /** Numbered directives (`%1$s`) can repeat, all others take the next argument. */
  private directiveMarker(directive: string, spelling: Spelling): string {
    return /^%\d+\$/.test(directive)
      ? this.parameters.add(directive, spelling)
      : this.parameters.addPositional(directive, spelling);
  }

  private notAValue(i: number): UnsafeQueryError {
    let from = i;
    let to = i;
    const isPart = (token: Token | undefined) =>
      token !== undefined && token.type !== "space" && (token.type !== "punct" || token.value === ".");
    while (isPart(this.tokens[from - 1])) {
      from--;
    }
    while (isPart(this.tokens[to + 1])) {
      to++;
    }
    const shown = this.tokens.slice(from, to + 1).map((token) => token.value).join("");
    const place = this.values.isListItem(i)
      ? "it can hold a whole list, and a parameter is one value"
      : "here it is a piece of SQL (such as a table or column name, a condition or a list), and only values can be bound";
    return new UnsafeQueryError(`Cannot bind ${shown}: ${place}. ${FILL_IN_MANUALLY}`);
  }
}

/**
 * Handles PHP variables (`$id`, `{$user->id}`, also when quoted as `'$name'`),
 * PDO named (`:email`) and positional (`?`) placeholders, printf / wpdb
 * directives (`%s`, `%1$d`, also `'%s'`), native `$1` and the analyzer's
 * `[EXPR]` markers. Returns null when nothing needs a value.
 *
 * Throws UnsafeQueryError when a PHP expression is not a single value: a name,
 * a condition, a list, or a part of a larger string literal (`'%$term%'`).
 */
export function parameterizeSql(sql: string, dialect: SqlDialect): ParameterizedSql | null {
  const { tokens } = lex(sql ?? "", dialect, { template: true });
  const conversion = new Parameterizer(tokens, dialect);
  conversion.run();
  const { parameters } = conversion;

  if (parameters.slots.length === 0 && !conversion.rewritten) {
    return null;
  }
  return {
    text: conversion.output.join("").replace(/[\s;]+$/u, "").trim(),
    slots: parameters.slots,
    toParams: (values) => parameters.toParams(values),
  };
}
