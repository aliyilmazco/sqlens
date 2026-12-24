/**
 * What the validation rules of Laravel (`'id' => 'required|integer'`) say about
 * the text of a value that passed them.
 */

import { literalTextSafety, matchedTextSafety, TextSafety, weakerSafety } from "./coreRegex";

/** What a value that passed is: a number, or text that is safe in some places. */
export type Validated = "number" | TextSafety;

const NUMBER_RULES = new Set(["integer", "numeric", "boolean", "decimal", "digits", "digits_between", "multiple_of"]);

/** Rules that leave no character with a meaning in SQL. */
const WORD_RULES = new Set(["alpha", "alpha_num", "uuid", "ulid", "ip", "ipv4", "ipv6", "mac_address", "timezone"]);

function allowedBy(rule: string): Validated {
  const [name, ...rest] = rule.split(":");
  const parameters = rest.join(":");
  if (NUMBER_RULES.has(name)) {
    return "number";
  }
  if (WORD_RULES.has(name)) {
    return "anywhere";
  }
  switch (name) {
    case "alpha_dash":
      return "hyphenated";
    case "hex_color":
      return "delimited";
    case "in":
      return parameters.split(",").map(literalTextSafety).reduce(weakerSafety);
    case "date_format":
      // The value is what this format makes of a date.
      return literalTextSafety(parameters) === null ? null : "delimited";
    case "regex":
      return matchedTextSafety(parameters);
    default:
      return null;
  }
}

/** All of the `rules` hold for the value. */
export function validatedBy(rules: readonly string[]): Validated {
  const known = rules.map(allowedBy);
  return known.includes("number")
    ? "number"
    : (known as TextSafety[]).reduce((best: TextSafety, one) => (weakerSafety(best, one) === best ? one : best), null);
}
