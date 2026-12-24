import * as assert from "assert";
import { PasswordStore, SecretStorageLike } from "../utils/passwordStore";

class FakeSecrets implements SecretStorageLike {
  readonly values = new Map<string, string>();
  async get(key: string): Promise<string | undefined> {
    return this.values.get(key);
  }
  async store(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }
}

const local = { driver: "mysql", host: "127.0.0.1", port: 3306, user: "readonly" };

suite("Password store", () => {
  test("a password is only returned for the server and user it was saved for", async () => {
    const store = new PasswordStore(new FakeSecrets(), 0);
    await store.set(local, "s3cret");
    assert.strictEqual((await store.get(local))?.password, "s3cret");
    assert.strictEqual(await store.get({ ...local, host: "db.example.com" }), undefined);
    assert.strictEqual(await store.get({ ...local, port: 3307 }), undefined);
    assert.strictEqual(await store.get({ ...local, user: "root" }), undefined);
    assert.strictEqual(await store.get({ ...local, driver: "postgresql" }), undefined);
  });

  test("targets are independent; an empty password is a password", async () => {
    const secrets = new FakeSecrets();
    const store = new PasswordStore(secrets, 0);
    const other = { ...local, host: "db.example.com" };
    await store.set(local, "");
    await store.set(other, "b");
    assert.strictEqual((await store.get(local))?.password, "");
    assert.strictEqual((await store.targets()).length, 2);

    assert.strictEqual(await store.delete(local), true);
    assert.strictEqual(await store.delete(local), false);
    assert.strictEqual((await store.get(other))?.password, "b");
    await store.clear();
    assert.deepStrictEqual(await store.targets(), []);
    assert.strictEqual(secrets.values.size, 0);
  });

  test("deleting the last password leaves nothing in the secret storage", async () => {
    const secrets = new FakeSecrets();
    const store = new PasswordStore(secrets, 0);
    await store.set(local, "a");
    await store.delete(local);
    assert.strictEqual(secrets.values.size, 0);
  });

  test("unreadable storage counts as empty", async () => {
    const secrets = new FakeSecrets();
    const store = new PasswordStore(secrets, 0);
    for (const raw of ["not json", "{}", "[[1,2]]", '[["k",{"label":"x"}]]']) {
      secrets.values.set(PasswordStore.storageKey, raw);
      assert.strictEqual(await store.get(local), undefined, raw);
      assert.deepStrictEqual(await store.targets(), [], raw);
    }
  });

  test("clearing removes an unreadable secret too", async () => {
    const secrets = new FakeSecrets();
    secrets.values.set(PasswordStore.storageKey, "not json");
    await new PasswordStore(secrets, 0).clear();
    assert.strictEqual(secrets.values.size, 0);
  });

  test("a change survives another window that writes back what it read before", async () => {
    const other = { ...local, host: "db.example.com" };
    /** Right after our next write, the other window writes `text()`. */
    const overwrittenOnce = (secrets: FakeSecrets, text: () => string): void => {
      for (const name of ["store", "delete"] as const) {
        const original = secrets[name].bind(secrets) as (...args: string[]) => Promise<void>;
        secrets[name] = async (...args: string[]) => {
          Object.assign(secrets, { store: FakeSecrets.prototype.store, delete: FakeSecrets.prototype.delete });
          await original(...args);
          secrets.values.set(PasswordStore.storageKey, text());
        };
      }
    };
    const snapshot = async (...targets: Array<typeof local>): Promise<string> => {
      const secrets = new FakeSecrets();
      for (const target of targets) {
        await new PasswordStore(secrets, 0).set(target, `password of ${target.host}`);
      }
      return secrets.values.get(PasswordStore.storageKey) ?? "";
    };

    const secrets = new FakeSecrets();
    const store = new PasswordStore(secrets, 0);
    const theirs = await snapshot(other);
    overwrittenOnce(secrets, () => theirs);
    await store.set(local, "s3cret");
    assert.strictEqual((await store.get(local))?.password, "s3cret");
    assert.strictEqual((await store.get(other))?.password, "password of db.example.com");

    const both = await snapshot(local, other);
    overwrittenOnce(secrets, () => both);
    assert.strictEqual(await store.delete(local), true);
    assert.strictEqual(await store.get(local), undefined, "a deleted password does not come back");
    assert.strictEqual((await store.targets()).length, 1);

    overwrittenOnce(secrets, () => both);
    await store.clear();
    assert.deepStrictEqual(await store.targets(), []);
  });

  test("the TLS choice is kept with the password", async () => {
    const store = new PasswordStore(new FakeSecrets(), 0);
    await store.set({ ...local, ssl: "verify", sslCaPath: "/ca.pem" }, "s3cret");
    assert.deepStrictEqual(await store.get({ ...local }), {
      label: '127.0.0.1:3306 (mysql), user "readonly"',
      password: "s3cret",
      ssl: "verify",
      sslCaPath: "/ca.pem",
    });
  });
});
