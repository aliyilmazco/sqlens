import type { QueryFindings } from "../analysis/analysisCache";
import type { SQLCall } from "../analysis/phpAst";
import type { AntiPattern } from "../analysis/rules/ruleTypes";
import { listNames } from "../analysis/sqlSummary";

/** A query is only "safe" when nothing was found, not when the findings are hidden. */
export type QueryStatus = "error" | "warning" | "ignored" | "safe";

export function queryStatus({ isSafe, shown, ignored }: QueryFindings): QueryStatus {
  const has = (patterns: readonly AntiPattern[], severity: AntiPattern["severity"]): boolean =>
    patterns.some((pattern) => pattern.severity === severity);
  if (has(shown, "error")) {
    return "error";
  }
  if (has(shown, "warning")) {
    return "warning";
  }
  return has(ignored, "error") || has(ignored, "warning") || !isSafe ? "ignored" : "safe";
}

/** What hides the findings of a query whose status is "ignored". */
export function ignoredReason({ ignored }: QueryFindings): string {
  const rules = new Set(ignored.filter(({ severity }) => severity !== "info").map(({ type }) => type));
  return rules.size > 0
    ? `A comment silences: ${[...rules].join(", ")}`
    : "User input reaches this query, but the rule that reports it is turned off";
}

/** What the data-flow analysis knows about the PHP values in the SQL text. */
export function injectionRisk({ isSafe, safetySignals }: Pick<SQLCall, "isSafe" | "safetySignals">): string {
  if (!isSafe) {
    const sources = safetySignals.taintSources ?? [];
    return `${sources.length > 0 ? listNames(sources) : "user input"} reaches the SQL text`;
  }
  if (safetySignals.hasDynamicParts === false) {
    return "none, there are no PHP values in the SQL text";
  }
  return safetySignals.hasLegacySafeHandling
    ? "none found, the PHP values in the SQL text are numbers, escaped or checked"
    : "unknown, the SQL text has PHP values of unknown origin";
}

const SEVERITY_LABELS = { error: "[ERROR]", warning: "[WARN]", info: "[INFO]" };

/** The findings of a query, for an output channel. */
export function findingLines(findings: QueryFindings): string[] {
  const { shown, ignored } = findings;
  const lines: string[] = [];
  if (shown.length > 0 || ignored.length === 0) {
    lines.push("", "-- Issues --");
    for (const { severity, message, type, suggestion } of shown) {
      lines.push(`${SEVERITY_LABELS[severity]} ${message} (${type})`);
      if (suggestion) {
        lines.push(`       -> ${suggestion}`);
      }
    }
    if (ignored.length === 0 && queryStatus(findings) === "ignored") {
      lines.push(`${ignoredReason(findings)}.`);
    } else if (shown.length === 0) {
      lines.push("[OK] No issues detected.");
    }
  }
  if (ignored.length > 0) {
    lines.push("", "-- Ignored by a comment --", ...ignored.map(({ message, type }) => `${message} (${type})`));
  }
  return lines;
}
