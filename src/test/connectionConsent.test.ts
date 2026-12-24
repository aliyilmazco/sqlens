import * as assert from "assert";
import { TlsChoice } from "../db/types";
import { connectionConcerns, WorkspaceInfluence } from "../utils/connectionConsent";

const none: WorkspaceInfluence = {
  turnsOnPreview: false,
  turnsOnNonSelect: false,
  choosesServerForUserPassword: false,
};

suite("Connection consent", () => {
  test("the user's own settings need no question", () => {
    assert.deepStrictEqual(connectionConcerns(none, { ssl: "disable" }), []);
    assert.deepStrictEqual(connectionConcerns(none, { ssl: "require" }, { ssl: "require" }), []);
  });

  test("everything a workspace turns on or chooses is named", () => {
    const concerns = connectionConcerns(
      { turnsOnPreview: true, turnsOnNonSelect: true, choosesServerForUserPassword: true },
      { ssl: "disable" }
    );
    assert.strictEqual(concerns.length, 3);
    assert.match(concerns[0], /live database access/);
    assert.match(concerns[1], /INSERT, UPDATE and DELETE/);
    assert.match(concerns[2], /password from your user settings/);
  });

  test("a password saved for this server is not the one from the user settings", () => {
    const influence = { ...none, choosesServerForUserPassword: true };
    assert.deepStrictEqual(connectionConcerns(influence, { ssl: "require" }, { ssl: "require" }), []);
  });

  test("a saved password is not sent with less protection than it was saved for", () => {
    const verified: TlsChoice = { ssl: "verify", sslCaPath: "/ca.pem" };
    for (const [current, saved, pattern] of [
      [{ ssl: "disable" }, { ssl: "require" }, /"require", this connection uses "disable"/],
      [{ ssl: "require" }, verified, /"verify", this connection uses "require"/],
      [{}, verified, /"verify", this connection uses "disable"/],
      [{ ssl: "verify" }, verified, /another CA certificate/],
      [{ ssl: "verify", sslCaPath: "/repo/ca.pem" }, { ssl: "verify" }, /another CA certificate/],
    ] as [TlsChoice, TlsChoice, RegExp][]) {
      const concerns = connectionConcerns(none, current, saved);
      assert.strictEqual(concerns.length, 1, JSON.stringify(current));
      assert.match(concerns[0], pattern);
    }
  });

  test("more protection than before is fine", () => {
    for (const saved of [{}, { ssl: "disable" }, { ssl: "require" }] as TlsChoice[]) {
      assert.deepStrictEqual(connectionConcerns(none, { ssl: "verify", sslCaPath: "/ca.pem" }, saved), []);
    }
  });
});
