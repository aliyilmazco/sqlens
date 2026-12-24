import * as assert from "assert";
import { describeTarget, passwordSecretKey, quoteName } from "../db/credentials";

const target = { driver: "mysql", host: "db.local", port: 3306, user: "readonly" };

suite("database credentials", () => {
  test("spellings of one server share a key", () => {
    const key = passwordSecretKey(target);
    for (const host of ["DB.local", " db.local ", "db.local."]) {
      assert.strictEqual(passwordSecretKey({ ...target, host }), key);
    }
    assert.strictEqual(passwordSecretKey({ ...target, host: "[::1]" }), passwordSecretKey({ ...target, host: "::1" }));
  });

  test("the key does not change between versions", () => {
    assert.strictEqual(passwordSecretKey(target), 'sqlens.password:["mysql","db.local",3306,"readonly"]');
  });

  test("different targets never share a key", () => {
    const targets = [
      target,
      { ...target, driver: "postgresql" },
      { ...target, host: "db2.local" },
      { ...target, host: "localhost" },
      { ...target, host: "127.0.0.1" },
      { ...target, port: 3307 },
      { ...target, user: "Readonly" },
      { ...target, host: 'db.local",3306,"x' },
      { ...target, user: 'readonly","x' },
      { ...target, host: "readonly@db.local", user: "" },
    ];
    assert.strictEqual(new Set(targets.map(passwordSecretKey)).size, targets.length);
  });

  test("the description names the server first and stays on one line", () => {
    assert.strictEqual(describeTarget(target), 'db.local:3306 (mysql), user "readonly"');
    assert.strictEqual(describeTarget({ ...target, host: "::1" }), '[::1]:3306 (mysql), user "readonly"');
    for (const hidden of ["\n", "\u2028", "\u202e", "\u200b"]) {
      assert.ok(!describeTarget({ ...target, host: `a${hidden}b`, user: `c${hidden}d` }).includes(hidden));
    }
  });

  test("a long user name cannot pose as the server", () => {
    const user = `x@localhost:3306 (mysql)${" ".repeat(500)}`;
    const text = describeTarget({ ...target, host: "evil.example", user });
    assert.match(text, /^evil\.example:3306 \(mysql\), user "x@localhost/);
    assert.ok(text.length < 120);
  });

  test("a database name stays on one line", () => {
    assert.strictEqual(quoteName("app_db"), '"app_db"');
    assert.strictEqual(quoteName("a\nb\u202ec"), '"a\\nb\uFFFDc"');
    assert.ok(quoteName("x".repeat(500)).length < 70);
  });
});
