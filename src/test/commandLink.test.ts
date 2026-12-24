import * as assert from "assert";
import { commandLinkTarget } from "../utils/commandLink";

suite("Command links", () => {
  test("the target has no character that ends a Markdown link and decodes to the arguments", () => {
    const args = ["SELECT ':)' AS a, '(' AS b FROM t WHERE c = \"it's\" /* ğüş */", { line: 3, column: 7 }];
    const target = commandLinkTarget("sqlens.previewQuery", args);
    assert.ok(target.startsWith("command:sqlens.previewQuery?"));
    assert.doesNotMatch(target, /[()'"<>\s]/);
    assert.deepStrictEqual(JSON.parse(decodeURIComponent(target.slice(target.indexOf("?") + 1))), args);
  });
});
