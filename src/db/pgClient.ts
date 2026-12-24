import type { Socket } from "net";
import { Client, ClientConfig, QueryConfig } from "pg";

export interface PgQuery extends QueryConfig {
  /** `queryMode` exists in pg >= 8.13 but is not in @types/pg yet. */
  queryMode?: "extended";
  rowMode?: "array";
}

export interface PgResult {
  rows: any[];
  fields?: { name: string }[];
}

/** The subset of `pg.Client` SQLens uses (lets tests inject a fake client). */
export interface PgClientLike {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(query: string | PgQuery): Promise<PgResult>;
  /** Everything the server has sent so far. */
  receivedBytes(): number;
  /** Drops the socket at once; pending queries are rejected. */
  destroy(): void;
}

export type PgClientFactory = (config: ClientConfig) => PgClientLike;

/**
 * pg fills in what is missing from PG* environment variables, which may be
 * meant for another server. Some values it takes even where nothing is missing.
 */
function createIndependentClient(config: ClientConfig): Client {
  const explicit = { ...config, sslnegotiation: "postgres", client_encoding: "utf8" };
  const client = new Client(explicit as ClientConfig);
  const { connectionParameters } = client as unknown as { connectionParameters: object };
  Object.assign(connectionParameters, { options: undefined, replication: undefined });
  return client;
}

export const createPgClient: PgClientFactory = (config) => {
  const client = createIndependentClient(config);
  // A connection lost between two queries must not become an uncaught exception;
  // the next query on it is rejected.
  client.on("error", () => undefined);
  const socket = () => (client as unknown as { connection: { stream: Socket } }).connection.stream;
  return {
    connect: async () => {
      await client.connect();
    },
    end: () => client.end(),
    query: (query) => client.query(query as QueryConfig),
    receivedBytes: () => socket().bytesRead,
    destroy: () => {
      socket().destroy();
    },
  };
};

const BOOL = 16;
const BYTEA = 17;
const INT2 = 21;
const INT4 = 23;
const OID = 26;

const parseText = (text: string): unknown => text;

/**
 * Values as the server prints them: numerics and bigints keep every digit, and
 * dates are not moved to another time zone. Only types that lose nothing are
 * converted.
 */
export const EXACT_TYPES = {
  getTypeParser(oid: number): (text: string) => unknown {
    switch (oid) {
      case BOOL:
        return (text) => text === "t";
      case BYTEA:
        return (text) => (text.startsWith("\\x") ? Buffer.from(text.slice(2), "hex") : text);
      case INT2:
      case INT4:
      case OID:
        return Number;
      default:
        return parseText;
    }
  },
};
