/**
 * Helpers that turn raw EXPLAIN output into the row shape the Explain view
 * renders (select_type, table, type, key, rows, Extra) and derive warnings.
 */

export interface PlanRow {
  select_type?: string;
  table?: string | null;
  type?: string;
  key?: string | null;
  rows?: number | string | null;
  Extra?: string;
  [column: string]: unknown;
}

export interface PlanAnalysis {
  warnings: string[];
  suggestions: string[];
}

const PG_DETAIL_FIELDS = [
  "Index Cond",
  "Recheck Cond",
  "Filter",
  "Hash Cond",
  "Merge Cond",
  "Join Filter",
  "Sort Key",
  "Group Key",
];

function pgNodeToRow(node: Record<string, any>): PlanRow {
  const details = PG_DETAIL_FIELDS
    .filter((field) => node[field] !== undefined)
    .map((field) => {
      const value = Array.isArray(node[field]) ? node[field].join(", ") : String(node[field]);
      return `${field}: ${value}`;
    });

  return {
    select_type: node["Parent Relationship"] ?? "",
    table: node["Relation Name"] ?? null,
    type: node["Node Type"] ?? "",
    key: node["Index Name"] ?? null,
    rows: node["Plan Rows"] ?? null,
    Extra: details.join("; "),
  };
}

/**
 * Flattens PostgreSQL `EXPLAIN (FORMAT JSON)` output (one row with a
 * "QUERY PLAN" column) into one row per plan node, depth-first.
 */
export function flattenPostgresPlan(resultRows: any[]): PlanRow[] {
  const flattened: PlanRow[] = [];

  const visit = (node: Record<string, any> | undefined) => {
    if (!node || typeof node !== "object") {
      return;
    }
    flattened.push(pgNodeToRow(node));
    if (Array.isArray(node.Plans)) {
      for (const child of node.Plans) {
        visit(child);
      }
    }
  };

  for (const row of resultRows ?? []) {
    let plan = row?.["QUERY PLAN"];
    if (typeof plan === "string") {
      try {
        plan = JSON.parse(plan);
      } catch {
        continue;
      }
    }
    const entries = Array.isArray(plan) ? plan : [plan];
    for (const entry of entries) {
      visit(entry?.Plan);
    }
  }

  return flattened;
}

function readField(row: PlanRow, lower: string, upper: string): unknown {
  if (row[lower] !== undefined) {
    return row[lower];
  }
  return row[upper];
}

/** Warnings and suggestions for MySQL EXPLAIN rows or flattened PostgreSQL rows. */
export function analyzePlan(plan: PlanRow[]): PlanAnalysis {
  const warnings = new Set<string>();
  const suggestions = new Set<string>();

  for (const row of plan ?? []) {
    const type = String(readField(row, "type", "Type") ?? "");
    const table = readField(row, "table", "Table");
    const tableLabel = typeof table === "string" && table.length > 0 ? ` on ${table}` : "";

    if (type === "ALL" || type === "Seq Scan") {
      warnings.add(`Full table scan${tableLabel} (no index used)`);
      suggestions.add("Consider adding an index on the filtered or joined columns");
    }
  }

  return { warnings: Array.from(warnings), suggestions: Array.from(suggestions) };
}
