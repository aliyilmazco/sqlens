/**
 * Pure helpers for SQLens settings: normalization, CodeLens selection and
 * classification of configuration changes. No VS Code dependency.
 */

export type CodeLensAction = "preview" | "explain" | "copy" | "safety";

export const CODE_LENS_ACTIONS: readonly CodeLensAction[] = ["preview", "explain", "copy", "safety"];

export interface CodeLensSettings {
  enabled: boolean;
  actions: CodeLensAction[];
}

export function normalizeCodeLensSettings(enabled: unknown, actions: unknown): CodeLensSettings {
  const list = Array.isArray(actions)
    ? CODE_LENS_ACTIONS.filter((action) => actions.includes(action))
    : [...CODE_LENS_ACTIONS];
  return { enabled: enabled !== false, actions: list };
}

export function normalizeDisabledRules(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((rule): rule is string => typeof rule === "string" && rule.trim() !== "").map((r) => r.trim())
    : [];
}

const EXPLAINABLE_TYPES = new Set(["SELECT", "INSERT", "UPDATE", "DELETE", "REPLACE", "MERGE"]);

/**
 * The CodeLens actions to show for one query, in display order. Preview is only
 * offered for SELECT, Explain for statements that have a plan.
 */
export function selectCodeLensActions(settings: CodeLensSettings, sqlType: string): CodeLensAction[] {
  if (!settings.enabled) {
    return [];
  }
  return settings.actions.filter((action) => (
    action === "preview" ? sqlType === "SELECT" : action !== "explain" || EXPLAINABLE_TYPES.has(sqlType)
  ));
}

export interface PreviewState {
  /** sqlens.preview.enabled */
  enabled: boolean;
  /** Workspace trust (live database access needs it). */
  trusted: boolean;
  /** Clamped sqlens.preview.rowLimit */
  rowLimit: number;
}

export function previewTooltip(state: PreviewState): string {
  if (!state.enabled) {
    return "Show a static analysis of this query (enable sqlens.preview.enabled for live results)";
  }
  if (!state.trusted) {
    return "Show a static analysis of this query (live preview is disabled in Restricted Mode)";
  }
  const rows = state.rowLimit === 1 ? "1 row" : `${state.rowLimit} rows`;
  return `Preview query results (limited to ${rows})`;
}

export interface ConfigChangeEffects {
  /** sqlens.enable changed */
  enablement: boolean;
  /** sqlens.disabledRules or sqlens.frameworks changed: re-run analysis, refresh diagnostics and CodeLens */
  rules: boolean;
  /** CodeLens appearance changed (codeLens.* or preview.* used in tooltips) */
  codeLens: boolean;
  /** Workspace scan settings changed: rescan the queries view */
  workspaceScan: boolean;
}

/** What has to be refreshed for a configuration change. */
export function classifyConfigChange(affects: (section: string) => boolean): ConfigChangeEffects {
  const rules = affects("sqlens.disabledRules") || affects("sqlens.frameworks");
  return {
    enablement: affects("sqlens.enable"),
    rules,
    codeLens: rules || affects("sqlens.codeLens") || affects("sqlens.preview"),
    workspaceScan: affects("sqlens.workspaceScan") || affects("files.exclude"),
  };
}

/** Live settings as the providers see them (injected so tests can fake them). */
export interface SqlensSettingsSource {
  isEnabled(): boolean;
  codeLens(): CodeLensSettings;
  preview(): PreviewState;
}
