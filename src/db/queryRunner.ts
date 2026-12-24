import { analyzePlan, PlanRow } from "./explainPlan";
import { MySQLConnection } from "./mysql";
import { PostgreSQLConnection } from "./pg";
import { assertExplainable, assertPreviewable } from "./sqlGuard";
import { ConnectionSettings, DatabaseConnection, PreviewResult } from "./types";

export interface ExplainOutcome {
  query: string;
  plan: PlanRow[];
  warnings: string[];
  suggestions: string[];
}

function createDbConnection(settings: ConnectionSettings): DatabaseConnection {
  return settings.driver === "postgresql" ? new PostgreSQLConnection(settings) : new MySQLConnection(settings);
}

/** Refuses settings without a server or user before anything is asked or sent. */
export function assertConnectable({ driver, host, port, user }: ConnectionSettings): void {
  if (!host) {
    throw new Error('The setting "sqlens.schema.host" has no server name.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('The setting "sqlens.schema.port" has to be a number from 1 to 65535.');
  }
  if (driver === "postgresql" && !user) {
    throw new Error('The setting "sqlens.schema.user" has no user name.');
  }
}

/**
 * Validates first (so rejected SQL never opens a connection or sends
 * credentials), then runs a read-only, row-limited preview. `params` are bound
 * to the driver's markers (`?` MySQL, `$n` PostgreSQL); see parameterizeSql.
 */
export async function runPreview(
  sql: string,
  settings: ConnectionSettings,
  params: readonly unknown[] = []
): Promise<PreviewResult> {
  assertPreviewable(sql, settings.driver, { boundParameters: params.length });
  assertConnectable(settings);

  const db = createDbConnection(settings);
  try {
    await db.connect();
    return await db.executeQuery(sql, params);
  } finally {
    await db.disconnect().catch(() => undefined);
  }
}

/** Validates first, then runs plain EXPLAIN (never ANALYZE) and derives warnings. */
export async function runExplain(
  sql: string,
  settings: ConnectionSettings,
  params: readonly unknown[] = []
): Promise<ExplainOutcome> {
  assertExplainable(sql, settings.driver, settings.allowNonSelect, { boundParameters: params.length });
  assertConnectable(settings);

  const db = createDbConnection(settings);
  try {
    await db.connect();
    const plan = await db.explainQuery(sql, params);
    return { query: sql, plan, ...analyzePlan(plan) };
  } finally {
    await db.disconnect().catch(() => undefined);
  }
}
