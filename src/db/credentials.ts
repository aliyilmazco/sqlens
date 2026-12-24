/** Identifies the server a stored password belongs to. */
export interface CredentialTarget {
  driver: string;
  host: string;
  port: number;
  user: string;
}

/** Host names are case-insensitive; "db.local." and "[::1]" are other spellings of "db.local" and "::1". */
function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "");
}

/**
 * SecretStorage key for the password of one server and user, so a password is
 * never sent to another server than the one it was entered for. JSON keeps the
 * parts apart whatever characters they contain.
 */
export function passwordSecretKey(target: CredentialTarget): string {
  const parts = [target.driver.trim().toLowerCase(), normalizeHost(target.host), Number(target.port), target.user];
  return `sqlens.password:${JSON.stringify(parts)}`;
}

/** The longest user or database name a server accepts (MySQL). */
const MAX_NAME_CHARS = 64;

/** A workspace can choose these texts: characters that could hide something are shown. */
function visible(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "\uFFFD");
}

/** The name of a user or database in quotes, for messages. */
export function quoteName(name: string): string {
  return visible(JSON.stringify(name.length > MAX_NAME_CHARS ? `${name.slice(0, MAX_NAME_CHARS)}…` : name));
}

/** `db.local:3306 (mysql), user "readonly"`; the server comes first. */
export function describeTarget(target: CredentialTarget): string {
  const host = normalizeHost(target.host).replace(/\s/g, "\uFFFD");
  const server = `${host.includes(":") ? `[${host}]` : host}:${target.port}`;
  return `${visible(`${server} (${target.driver})`)}, user ${quoteName(target.user)}`;
}
