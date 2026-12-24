import { PHPASTAnalyzer, SQLCall } from "./phpAst";
import { buildTaintFlows, TaintFlow, toTaintSink } from "./taint";
import { looksLikeSqlStatement } from "./coreSql";

export interface SQLDetectionResult {
  queries: SQLCall[];
  totalQueries: number;
  riskyQueries: number;
  safeQueries: number;
  /** User input reaching each query's SQL text (sink = the query at its line/column). */
  taintFlows?: TaintFlow[];
}

/**
 * Database API ids that `sqlens.frameworks` can switch off. Queries whose
 * framework is "unknown" are always analyzed.
 */
export const CONFIGURABLE_FRAMEWORKS = [
  "pdo",
  "mysqli",
  "wordpress",
  "ezsql",
  "laravel-db",
  "doctrine",
  "mysql",
  "pgsql",
  "sqlsrv",
  "oci8",
  "odbc",
  "db2",
] as const;

export class SQLDetector {
  private phpAnalyzer = new PHPASTAnalyzer();
  private enabledFrameworks: ReadonlySet<string> | null = null;

  /** Restrict analysis to these framework ids (null = all). */
  setEnabledFrameworks(frameworks: readonly string[] | null): void {
    this.enabledFrameworks = frameworks ? new Set(frameworks.map((f) => String(f).trim().toLowerCase())) : null;
  }

  private isFrameworkEnabled(framework: string): boolean {
    return (
      this.enabledFrameworks === null ||
      !(CONFIGURABLE_FRAMEWORKS as readonly string[]).includes(framework) ||
      this.enabledFrameworks.has(framework)
    );
  }

  detectSQLInDocument(code: string): SQLDetectionResult {
    // One pass over the AST finds the queries and the data flow into each of
    // them; taint facts are attached per call node, never matched by line.
    const analysis = this.phpAnalyzer.analyze(code);
    const queries = analysis.calls.filter((q) => this.isFrameworkEnabled(q.framework));
    const places = queries.map(({ line, column, scope }) => ({ line, column, scope }))
      .sort((a, b) => a.line - b.line || a.column - b.column);
    const inStatement = new Map<number | undefined, number>();
    for (const { statementLine } of queries) {
      inStatement.set(statementLine, (inStatement.get(statementLine) ?? 0) + 1);
    }
    for (const query of queries) {
      query.fileQueries = places;
      if (inStatement.get(query.statementLine)! > 1) {
        query.statementLine = undefined;
      }
    }

    const taintFlows: TaintFlow[] = [];
    for (const [query, parts] of analysis.taintedParts) {
      if (this.isFrameworkEnabled(query.framework)) {
        taintFlows.push(...buildTaintFlows(toTaintSink(query), parts));
      }
    }

    const riskyQueries = queries.filter((q) => !q.isSafe).length;
    const safeQueries = queries.filter((q) => q.isSafe).length;

    return {
      queries,
      totalQueries: queries.length,
      riskyQueries,
      safeQueries,
      taintFlows,
    };
  }

  isValidSQL(sql: string): boolean {
    return looksLikeSqlStatement(sql);
  }
}
