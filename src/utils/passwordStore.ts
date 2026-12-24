import { CredentialTarget, describeTarget, passwordSecretKey } from "../db/credentials";
import { TlsChoice } from "../db/types";

/** The part of VS Code's SecretStorage used here (lets tests inject a fake). */
export interface SecretStorageLike {
  get(key: string): Thenable<string | undefined>;
  store(key: string, value: string): Thenable<void>;
  delete(key: string): Thenable<void>;
}

/** A password together with the TLS choice it was saved for. */
export interface SavedPassword extends TlsChoice {
  /** Readable name of the server and user, for messages. */
  label: string;
  password: string;
}

type Passwords = Map<string, SavedPassword>;

/** Time another window may take between reading and writing the passwords, in ms. */
const SETTLE_TIME = 100;
const MAX_ATTEMPTS = 5;

/**
 * Database passwords in VS Code's secret storage, one per server and user.
 * Workspace settings can point SQLens to another server; a password saved for
 * one server must never be sent to a different one.
 */
export class PasswordStore {
  static readonly storageKey = "sqlens.schema.passwords";

  constructor(private readonly secrets: SecretStorageLike, private readonly settleTime = SETTLE_TIME) {}

  async get(target: CredentialTarget): Promise<SavedPassword | undefined> {
    return (await this.read()).get(passwordSecretKey(target));
  }

  async set(target: CredentialTarget & TlsChoice, password: string): Promise<void> {
    const { ssl, sslCaPath } = target;
    const key = passwordSecretKey(target);
    const entry: SavedPassword = { label: describeTarget(target), password, ssl, sslCaPath };
    await this.change(
      (entries) => JSON.stringify(entries.get(key)) === JSON.stringify(entry),
      (entries) => entries.set(key, entry)
    );
  }

  /** Returns false when no password was stored for the target. */
  async delete(target: CredentialTarget): Promise<boolean> {
    const key = passwordSecretKey(target);
    return this.change((entries) => !entries.has(key), (entries) => entries.delete(key));
  }

  /** Readable names of all targets with a stored password. */
  async targets(): Promise<string[]> {
    return [...(await this.read()).values()].map((entry) => entry.label);
  }

  async clear(): Promise<void> {
    if (!(await this.change((entries) => entries.size === 0, (entries) => entries.clear()))) {
      // Not even an unreadable secret stays behind.
      await this.secrets.delete(PasswordStore.storageKey);
    }
  }

  /**
   * All windows share one secret. One that saves at the same moment can write back
   * what it read before our change, so look again and repeat the change if needed.
   * Returns false when there was nothing to do.
   */
  private async change(isDone: (entries: Passwords) => boolean, apply: (entries: Passwords) => void): Promise<boolean> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const entries = await this.read();
      if (isDone(entries)) {
        return attempt > 0;
      }
      apply(entries);
      await this.write(entries);
      await new Promise((resolve) => setTimeout(resolve, this.settleTime));
    }
    return true;
  }

  private async read(): Promise<Passwords> {
    const raw = await this.secrets.get(PasswordStore.storageKey);
    if (!raw) {
      return new Map();
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      return new Map(Array.isArray(parsed) ? parsed.filter(isEntry) : []);
    } catch {
      return new Map();
    }
  }

  private async write(entries: Passwords): Promise<void> {
    if (entries.size === 0) {
      await this.secrets.delete(PasswordStore.storageKey);
    } else {
      await this.secrets.store(PasswordStore.storageKey, JSON.stringify([...entries]));
    }
  }
}

function isEntry(value: unknown): value is [string, SavedPassword] {
  if (!Array.isArray(value) || typeof value[0] !== "string") {
    return false;
  }
  const entry = value[1] as Partial<SavedPassword> | undefined;
  return typeof entry?.label === "string" && typeof entry.password === "string";
}
