import * as assert from "assert";
import { formatCell, formatPreview } from "../db/previewFormat";

suite("preview format", () => {
  test("simple values", () => {
    assert.strictEqual(formatCell(null), "NULL");
    assert.strictEqual(formatCell(undefined), "NULL");
    assert.strictEqual(formatCell(0), "0");
    assert.strictEqual(formatCell(false), "false");
    assert.strictEqual(formatCell(""), "");
    assert.strictEqual(formatCell(18446744073709551615n), "18446744073709551615");
    assert.strictEqual(formatCell(new Date(Date.UTC(2026, 0, 2, 3, 4, 5))), "2026-01-02T03:04:05.000Z");
    assert.strictEqual(formatCell(new Date(Number.NaN)), "Invalid Date");
  });

  test("objects are JSON", () => {
    assert.strictEqual(formatCell({ a: [1, null], b: 2n }), '{"a":[1,null],"b":"2"}');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    assert.strictEqual(formatCell(circular), "[object Object]");
  });

  test("bytes are hex, long ones shortened with their length", () => {
    assert.strictEqual(formatCell(Buffer.from("deadbeef", "hex")), "0xdeadbeef");
    assert.strictEqual(formatCell(new Uint8Array([1, 2, 3]).subarray(1)), "0x0203");
    assert.strictEqual(formatCell(Buffer.alloc(5000)), `0x${"00".repeat(32)}… (5000 bytes)`);
  });

  test("a value stays on one line", () => {
    assert.strictEqual(formatCell("a\tb\r\nc\u001b\u2028"), "a\\tb\\r\\nc\\u001b\\u2028");
  });

  test("long text is shortened without breaking a character", () => {
    assert.strictEqual(formatCell("x".repeat(200)), "x".repeat(200));
    assert.strictEqual(formatCell("x".repeat(1000)), `${"x".repeat(200)}… (1000 characters)`);
    assert.strictEqual(formatCell(`${"x".repeat(199)}😀😀`), `${"x".repeat(199)}… (203 characters)`);
  });

  test("a table with duplicate columns and a note about missing rows", () => {
    const lines = formatPreview({ columns: ["id", "id"], rows: [[1, 2], [3, null]], truncated: true });
    assert.deepStrictEqual([lines[0], lines[2], lines[3]], ["id\tid", "1\t2", "3\tNULL"]);
    assert.match(lines[1], /^-+$/);
    assert.match(lines[4], /more rows not shown/);
    assert.strictEqual(formatPreview({ columns: ["id"], rows: [[1]], truncated: false }).length, 3);
  });

  test("no rows", () => {
    assert.deepStrictEqual(formatPreview({ columns: ["id"], rows: [], truncated: false }), ["(no results)"]);
  });
});
