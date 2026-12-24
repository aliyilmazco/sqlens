/**
 * Error types of the live database layer and the text shown for driver errors.
 */

/** The SQL was refused by SQLens before (or instead of) running it. */
export class UnsafeQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeQueryError";
  }
}

/** The client gave up on the server and dropped the connection. */
export class QueryTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Query timed out after ${timeoutMs} ms`);
    this.name = "QueryTimeoutError";
  }
}

/** The server sent more than the editor should hold in memory. */
export class ResultTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`The result is larger than ${Math.round(maxBytes / 1024 / 1024)} MB. Select fewer or smaller columns.`);
    this.name = "ResultTooLargeError";
  }
}

/** No usable connection before the deadline. */
export class ConnectTimeoutError extends Error {
  readonly code = "ETIMEDOUT";

  constructor(host: string, port: number) {
    super(`connect ETIMEDOUT ${host}:${port}`);
    this.name = "ConnectTimeoutError";
  }
}

const CONNECTION_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "ENETUNREACH",
  "ENETDOWN",
  "EPIPE",
  "PROTOCOL_CONNECTION_LOST",
]);

/** The pg driver reports these without a code. */
const CONNECTION_ERROR_MESSAGE = /^(?:timeout expired|Connection terminated)/;

/** Thrown by the pg driver when the server asks for a password and none is set. */
const MISSING_PASSWORD_MESSAGE = /SASL.*client password must be a/;

function property(error: unknown, name: string): unknown {
  return typeof error === "object" && error !== null ? (error as Record<string, unknown>)[name] : undefined;
}

function textProperty(error: unknown, name: string): string {
  const value = property(error, name);
  return typeof value === "string" ? value.trim() : "";
}

/** The attempts inside an AggregateError (Node tries every address of a host name). */
function innerErrors(error: unknown): unknown[] {
  const errors = property(error, "errors");
  return Array.isArray(errors) ? errors.filter((inner) => inner !== error) : [];
}

function rawMessage(error: unknown): string {
  if (typeof error === "string") {
    return error.trim();
  }
  const message = textProperty(error, "message");
  if (message) {
    return message;
  }
  const inner = Array.from(new Set(innerErrors(error).map(rawMessage).filter(Boolean)));
  return inner.join("; ") || textProperty(error, "code");
}

/**
 * Readable text for an error of the database layer; never empty. Driver
 * messages are kept as they are, except where they hide the cause. `server` is
 * the name of the server and user for messages.
 */
export function describeDbError(error: unknown, server = ""): string {
  const message = rawMessage(error);

  if (MISSING_PASSWORD_MESSAGE.test(message)) {
    return (
      `The server asks for a password, but no password is stored${server ? ` for ${server}` : ""}. ` +
      'Run the command "SQLens: Set Database Password" to set one.'
    );
  }
  if (message) {
    return message;
  }
  const name = textProperty(error, "name");
  return `${name && name !== "Error" ? name : "Unknown database error"}${server ? ` (${server})` : ""}`;
}

/** True when the server could not be reached or the connection was lost. */
export function isConnectionError(error: unknown): boolean {
  return (
    CONNECTION_ERROR_CODES.has(textProperty(error, "code")) ||
    CONNECTION_ERROR_MESSAGE.test(textProperty(error, "message")) ||
    innerErrors(error).some(isConnectionError)
  );
}
