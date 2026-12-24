import { SQLCall } from "../phpAst";
import { AntiPattern, RuleChecker } from "./ruleTypes";
import { SecurityRuleChecker } from "./securityRules";
import { SafetyRuleChecker } from "./safetyRules";
import { PerformanceRuleChecker } from "./performanceRules";
import { CorrectnessRuleChecker } from "./correctnessRules";
import { BestPracticeRuleChecker } from "./bestPracticeRules";

/**
 * Hints that repeat the advice of a stronger rule. When one of the listed rules
 * reports the same query (after disabled rules are removed), the hint is dropped,
 * so each issue produces one diagnostic.
 */
export const SUPERSEDED_BY: Readonly<Record<string, readonly string[]>> = Object.freeze({
  SUGGEST_PREPARED_STMT: ["SQL_INJECTION", "SPRINTF_TAINT", "WPDB_NO_PREPARE", "LARAVEL_RAW_NO_BINDING", "EZSQL_NO_ESCAPE"],
});

/** Normalise configured rule ids: trimmed, upper-case, non-strings and blanks ignored. */
export function normalizeRuleIds(rules: readonly unknown[] | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const rule of rules ?? []) {
    if (typeof rule === "string" && rule.trim()) {
      out.add(rule.trim().toUpperCase());
    }
  }
  return out;
}

export class RuleRegistry {
  private checkers: RuleChecker[] = [
    new SecurityRuleChecker(),
    new SafetyRuleChecker(),
    new PerformanceRuleChecker(),
    new CorrectnessRuleChecker(),
    new BestPracticeRuleChecker(),
  ];

  private readonly disabled: Set<string>;

  constructor(disabledRules: readonly string[] = []) {
    this.disabled = normalizeRuleIds(disabledRules);
  }

  runAll(sqlCall: SQLCall): AntiPattern[] {
    let all = this.checkers.flatMap((c) => c.check(sqlCall));
    if (this.disabled.size > 0) {
      all = all.filter(p => !this.disabled.has(p.type));
    }
    const present = new Set<string>(all.map(p => p.type));
    return all.filter(p => !(SUPERSEDED_BY[p.type] ?? []).some(t => present.has(t)));
  }
}
