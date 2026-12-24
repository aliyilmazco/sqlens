import * as assert from "assert";
import {
  capturedTextSafety, keepsEscaping, keepsEscapingOf, literalTextSafety, matchedTextSafety, TextSafety, unmatchedTextSafety,
} from "../analysis/coreRegex";

/** What a preg_match() / preg_replace() pattern proves about the text. */
suite("Core regex text safety", () => {
  const MATCHED: Array<[string, TextSafety]> = [
    ["/^[a-z_]+$/", "anywhere"],
    ["/^\\d+$/", "anywhere"],
    ["~^\\w{1,20}\\z~D", "anywhere"],
    ["/^(asc|desc)$/i", "anywhere"],
    ["/^-?\\d+$/", "anywhere"],
    ["/^\\d{4}-\\d{2}-\\d{2}$/", "anywhere"],
    ["/^[a-z]+(-[a-z]+)*$/", "anywhere"],
    ["/^(-|[a-z])$/", "anywhere"],
    ["/^[\\w-]+$/", "hyphenated"],
    ["/^\\w+-?-?$/", "hyphenated"],
    ["/^([a-z]*-)+$/", "hyphenated"],
    ["/^(-)\\1$/", "hyphenated"],
    ["/^[a-z ]+$/", "delimited"],
    ["/^\\w+=\\w+$/", "delimited"],
    ["/^[\\w#]+$/", "delimited"],
    ["/^[\\w|&<>]+$/", "delimited"],
    ["/^[\\w`]+$/", "quoted"],
    ["/[a-z]+/", null],
    ["/^[a-z]+/", null],
    ["/^a|b$/", null],
    ["/^.+$/", null],
    ["/^[^;]+$/", null],
    ["/^\\d+$/m", null],
    ["/^\\S+$/", null],
    ["/^['a]+$/", null],
    ["not a pattern", null],
  ];
  for (const [pattern, expected] of MATCHED) {
    test(`text matching ${pattern}: ${expected ?? "nothing known"}`, () => {
      assert.strictEqual(matchedTextSafety(pattern), expected);
    });
  }

  test("removing everything but a character class", () => {
    assert.strictEqual(unmatchedTextSafety("/[^0-9]/"), "anywhere");
    assert.strictEqual(unmatchedTextSafety("/[^a-z0-9_]+/i"), "anywhere");
    assert.strictEqual(unmatchedTextSafety("/[0-9]/"), null);
    assert.strictEqual(unmatchedTextSafety("/^[^0-9]/"), null);
    assert.strictEqual(unmatchedTextSafety("/.+/"), null);
    assert.strictEqual(unmatchedTextSafety("/[({.]/"), null);
  });

  test("replacing everything but a character class", () => {
    assert.strictEqual(unmatchedTextSafety("/[^a-z]+/", "-"), "anywhere");
    assert.strictEqual(unmatchedTextSafety("/[^a-z]/", "-"), "hyphenated");
    assert.strictEqual(unmatchedTextSafety("/[^a-z]+/", "--"), "hyphenated");
    assert.strictEqual(unmatchedTextSafety("/[^a-z]+?/", "-"), "hyphenated");
    assert.strictEqual(unmatchedTextSafety("/[^a-z]|\\s+/", "-"), "hyphenated");
    assert.strictEqual(unmatchedTextSafety("/[^a-z-]+/"), "hyphenated");
    assert.strictEqual(unmatchedTextSafety("/[^a-z]/", "'"), null);
    assert.strictEqual(unmatchedTextSafety("/([^a-z])/", "[$1]"), null);
  });

  test("captured groups", () => {
    const groups = (pattern: string): Record<string, TextSafety> => Object.fromEntries(capturedTextSafety(pattern) ?? []);
    assert.deepStrictEqual(groups("/^(\\d+)-(.+)$/"), { 0: null, 1: "anywhere", 2: null });
    assert.deepStrictEqual(groups("/(?<id>\\d+)(?:x)(?='y')((a)b)/"), { 0: "anywhere", 1: "anywhere", id: "anywhere", 2: "anywhere", 3: "anywhere" });
    assert.deepStrictEqual(groups("/([\\w-]+)/"), { 0: "hyphenated", 1: "hyphenated" });
    assert.strictEqual(capturedTextSafety("not a pattern"), null);
  });

  test("replacement text", () => {
    assert.strictEqual(literalTextSafety(""), "anywhere");
    assert.strictEqual(literalTextSafety("_"), "anywhere");
    assert.strictEqual(literalTextSafety("'"), null);
  });

  test("replacing in escaped text", () => {
    assert.ok(keepsEscaping("/\\s+/", " "));
    assert.ok(keepsEscaping("/[^\\w'\"\\\\]/", ""));
    assert.ok(!keepsEscaping("/'/", ""));
    assert.ok(!keepsEscaping("/\\W/", ""));
    assert.ok(!keepsEscaping("not a pattern", ""));
    assert.ok(keepsEscapingOf(" ", ""));
    assert.ok(keepsEscapingOf("a", ""));
    assert.ok(!keepsEscapingOf("'", ""));
    assert.ok(!keepsEscapingOf("-", "'"));
    assert.ok(!keepsEscapingOf("-", "\\"));
  });

  test("removing the letter of an escape sequence brings the next backslash out", () => {
    // The text `\0\'` without its 0 is `\\'`.
    assert.ok(!keepsEscaping("/[0-9]/", ""));
    assert.ok(!keepsEscaping("/n/", ""));
    assert.ok(keepsEscaping("/[1-9]/", ""));
    assert.ok(keepsEscaping("/[0-9]/", "x"));
    assert.ok(!keepsEscapingOf("0", ""));
    assert.ok(!keepsEscapingOf("news", ""));
    assert.ok(keepsEscapingOf("0", "zero"));
  });
});
