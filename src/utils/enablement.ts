/**
 * Applies the `sqlens.enable` setting at runtime (no reload needed).
 * Providers and commands are always registered; they check `enabled` and do
 * nothing while SQLens is off. This controller keeps the `sqlens.enabled`
 * context key (used by `when` clauses in package.json) in sync and starts or
 * clears the work when the value flips. No VS Code dependency.
 */

export const ENABLED_CONTEXT_KEY = "sqlens.enabled";

export interface EnablementTargets {
  /** Set the `sqlens.enabled` context key. */
  setContext(enabled: boolean): void;
  /** SQLens was switched on: analyze open documents. */
  start(): void;
  /** SQLens was switched off: drop diagnostics, caches and view contents. */
  stop(): void;
  /** Ask CodeLens / views to re-render. */
  refresh(): void;
}

export class EnablementController {
  private current: boolean | undefined;

  constructor(
    private readonly targets: EnablementTargets,
    private readonly readSetting: () => boolean
  ) {}

  /** Last applied value (reads the setting if nothing was applied yet). */
  get enabled(): boolean {
    return this.current ?? this.readSetting();
  }

  /**
   * Reads the setting and applies it. Returns true when the state changed.
   * The first call always applies (sets the context key).
   */
  sync(): boolean {
    const next = this.readSetting();
    if (next === this.current) {
      return false;
    }
    const first = this.current === undefined;
    this.current = next;
    this.targets.setContext(next);
    if (next) {
      this.targets.start();
    } else if (!first) {
      this.targets.stop();
    }
    if (!first) {
      this.targets.refresh();
    }
    return true;
  }
}
