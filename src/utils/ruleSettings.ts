import * as vscode from "vscode";
import { normalizeDisabledRules } from "./settings";

const SETTING = "disabledRules";
const { Global, Workspace } = vscode.ConfigurationTarget;

function configuration(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration("sqlens");
}

function valueAt(target: vscode.ConfigurationTarget): unknown {
  const inspected = configuration().inspect(SETTING);
  return target === Workspace ? inspected?.workspaceValue : inspected?.globalValue;
}

/** Turning a rule off concerns the open project. Without one it goes to the user settings. */
export function hasProjectSettings(): boolean {
  return Boolean(vscode.workspace.workspaceFolders?.length || vscode.workspace.workspaceFile);
}

/** Adds a rule to `sqlens.disabledRules`. Returns what takes it out again. */
export async function disableRule(rule: string): Promise<() => Promise<void>> {
  const target = hasProjectSettings() ? Workspace : Global;
  const before = valueAt(target);
  // The list of the project replaces the one of the user, so it has to repeat those rules.
  const written = [...normalizeDisabledRules(configuration().get(SETTING)), rule];
  await configuration().update(SETTING, written, target);
  return async () => {
    const current = valueAt(target);
    const isUnchanged = JSON.stringify(current) === JSON.stringify(written);
    const others = normalizeDisabledRules(current).filter((name) => name.toUpperCase() !== rule);
    await configuration().update(SETTING, isUnchanged ? before : others, target);
  };
}

/** Removes `sqlens.disabledRules` everywhere. Returns what brings it back, or null when no rule was off. */
export async function enableAllRules(): Promise<(() => Promise<void>) | null> {
  const removed = [Workspace, Global]
    .map((target) => ({ target, value: valueAt(target) }))
    .filter(({ value }) => value !== undefined);
  for (const { target } of removed) {
    await configuration().update(SETTING, undefined, target);
  }
  if (removed.every(({ value }) => normalizeDisabledRules(value).length === 0)) {
    return null;
  }
  return async () => {
    for (const { target, value } of removed) {
      await configuration().update(SETTING, value, target);
    }
  };
}
