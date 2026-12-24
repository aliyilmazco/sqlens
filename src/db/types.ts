import { PlanRow } from "./explainPlan";
import type { SqlDialect } from "./sqlLexer";

export const CONNECT_TIMEOUT_MS = 2000;
/** The server-side timeout fires first; this much later the client gives up. */
export const CLIENT_GRACE_MS = 1000;
/** A polite goodbye is not worth more waiting than this. */
export const DISCONNECT_TIMEOUT_MS = 500;

/** Rows of a preview, in the server's column order; duplicate column names are kept. */
export interface PreviewResult {
  columns: string[];
  rows: unknown[][];
  /** The server had more rows than the row limit. */
  truncated: boolean;
}

/**
 * One connection serves one preview or EXPLAIN: a single time limit runs from
 * `connect` to `disconnect` and drops the connection when it is over.
 */
export interface DatabaseConnection {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  /**
   * Runs a single read-only SELECT (validated, row-limited, rolled back).
   * `params` are bound to the driver's markers (`?` MySQL, `$n` PostgreSQL).
   */
  executeQuery(sql: string, params?: readonly unknown[]): Promise<PreviewResult>;
  /** Runs plain EXPLAIN (never ANALYZE) inside a rolled-back transaction. */
  explainQuery(sql: string, params?: readonly unknown[]): Promise<PlanRow[]>;
}

/**
 * TLS for the database connection:
 * - "disable": plain TCP (default, local development databases)
 * - "require": encrypt, but do not verify the server certificate
 * - "verify":  encrypt and verify the certificate (system CAs or `sslCaPath`)
 */
export type SslMode = "disable" | "require" | "verify";

/** How well a connection protects the password on its way to the server. */
export type TlsChoice = Pick<ConnectionSettings, "ssl" | "sslCaPath">;

/** Everything a live run needs, read once from the `sqlens.*` settings. */
export interface ConnectionSettings {
  driver: SqlDialect;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  /** Server-side statement timeout in milliseconds. */
  timeoutMs: number;
  /** Maximum number of rows returned by a preview. */
  rowLimit: number;
  /** Allow plain EXPLAIN for INSERT/UPDATE/DELETE (never executed). */
  allowNonSelect: boolean;
  /** TLS mode; defaults to "disable". */
  ssl?: SslMode;
  /** Optional PEM file with the CA certificate(s) used when ssl is "verify". */
  sslCaPath?: string;
}
