import * as assert from "assert";
import { plainMarkdown } from "../utils/markdown";

suite("Markdown", () => {
  test("words are separated by normal spaces, so that lines can wrap", () => {
    assert.strictEqual(plainMarkdown("User input\n   reaches\tthe\u00a0SQL"), "User input reaches the SQL");
  });

  test("nothing in the text is Markdown", () => {
    const punctuation = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";
    assert.strictEqual(plainMarkdown(punctuation), [...punctuation].map((ch) => `\\${ch}`).join(""));
    assert.strictEqual(plainMarkdown("[a](command:b)"), "\\[a\\]\\(command\\:b\\)");
  });

  test("letters of every language stay as they are", () => {
    assert.strictEqual(plainMarkdown("Müşteri 名前 7"), "Müşteri 名前 7");
  });
});
