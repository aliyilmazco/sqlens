import * as vscode from "vscode";
import type { ConnectionSettings, SslMode } from "../db/types";
import type { SqlDialect } from "../db/sqlGuard";
import type { WorkspaceInfluence } from "./connectionConsent";
import {
  CodeLensSettings,
  normalizeCodeLensSettings,
  normalizeDisabledRules,
  SqlensSettingsSource,
} from "./settings";
import { normalizeScanSettings, WorkspaceScanSettings } from "../providers/workspaceScan";
import { CONFIGURABLE_FRAMEWORKS } from "../analysis/sqlDetect";

/** `sqlens.schema.ssl`: "disable" (default), "require" or "verify". */
export function normalizeSslMode(value: unknown): SslMode {
  return value === "require" || value === "verify" ? value : "disable";
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const numeric = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, Math.floor(numeric)));
}

/** VS Code does not check the types of values in settings.json. */
function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export interface SQLensConfig {
  enable: boolean;
  frameworks: string[];
  schema: {
    driver: "mysql" | "postgresql";
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
  };
  preview: {
    enabled: boolean;
    rowLimit: number;
    timeoutMs: number;
    allowNonSelect: boolean;
  };
}

export class ConfigManager {
  private readonly configSection = "sqlens";

  get<T>(key: string): T {
    const config = vscode.workspace.getConfiguration(this.configSection);
    return config.get<T>(key) as T;
  }

  getAll(): SQLensConfig {
    const config = vscode.workspace.getConfiguration(this.configSection);
    return {
      enable: config.get("enable", true),
      frameworks: config.get<string[]>("frameworks", [...CONFIGURABLE_FRAMEWORKS]),
      schema: {
        driver: config.get("schema.driver", "mysql"),
        host: config.get("schema.host", "127.0.0.1"),
        port: config.get("schema.port", 3306),
        database: config.get("schema.database", "app_db"),
        user: config.get("schema.user", "readonly"),
        password: config.get("schema.password", ""),
      },
      preview: {
        enabled: config.get("preview.enabled", false),
        rowLimit: config.get("preview.rowLimit", 5),
        timeoutMs: config.get("preview.timeoutMs", 2000),
        allowNonSelect: config.get("preview.allowNonSelect", false),
      },
    };
  }

  /** Connection and safety settings for the database drivers, clamped to sane ranges. */
  getConnectionSettings(): ConnectionSettings {
    const all = this.getAll();
    const raw = vscode.workspace.getConfiguration(this.configSection);
    const { password } = all.schema;
    return {
      driver: this.getDialect(),
      host: asText(all.schema.host),
      port: Number(this.resolvePort(raw, all.schema.port)),
      user: asText(all.schema.user),
      password: typeof password === "string" ? password : "",
      database: asText(all.schema.database),
      timeoutMs: clamp(all.preview.timeoutMs, 500, 10000, 2000),
      rowLimit: clamp(all.preview.rowLimit, 1, 100, 5),
      allowNonSelect: all.preview.allowNonSelect === true,
      ssl: normalizeSslMode(raw.get<unknown>("schema.ssl")),
      sslCaPath: asText(raw.get("schema.sslCaFile")) || undefined,
    };
  }

  /** What the settings of the open workspace decide about a live run, instead of the user. */
  getWorkspaceInfluence(): WorkspaceInfluence {
    const config = vscode.workspace.getConfiguration(this.configSection);
    const isSet = (key: string): boolean => {
      const inspected = config.inspect(key);
      return inspected?.workspaceValue !== undefined || inspected?.workspaceFolderValue !== undefined;
    };
    const turnsOn = (key: string): boolean =>
      isSet(key) && config.get(key) === true && config.inspect(key)?.globalValue !== true;
    return {
      turnsOnPreview: turnsOn("preview.enabled"),
      turnsOnNonSelect: turnsOn("preview.allowNonSelect"),
      choosesServerForUserPassword:
        Boolean(config.inspect<string>("schema.password")?.globalValue) &&
        !isSet("schema.password") &&
        ["driver", "host", "port", "user", "ssl", "sslCaFile"].some((key) => isSet(`schema.${key}`)),
    };
  }

  /**
   * The declared default port is MySQL's 3306. When the user has not set a port
   * anywhere, use the driver's own default (5432 for PostgreSQL).
   */
  private resolvePort(raw: vscode.WorkspaceConfiguration, configured: number): number {
    const inspected = typeof raw.inspect === "function" ? raw.inspect<number>("schema.port") : undefined;
    const explicitlySet =
      inspected !== undefined &&
      [inspected.globalValue, inspected.workspaceValue, inspected.workspaceFolderValue].some((v) => v !== undefined);
    if (explicitlySet || inspected === undefined) {
      return configured;
    }
    return this.getDialect() === "postgresql" ? 5432 : 3306;
  }

  /** `sqlens.enable`, read on every call so changes apply without a reload. */
  isEnabled(): boolean {
    return vscode.workspace.getConfiguration(this.configSection).get<boolean>("enable", true) !== false;
  }

  /** Only `true` turns live database access on, not "true" or 1. */
  isPreviewEnabled(): boolean {
    return this.get<unknown>("preview.enabled") === true;
  }

  /** Current `sqlens.disabledRules` (always read fresh). */
  getDisabledRules(): string[] {
    return normalizeDisabledRules(
      vscode.workspace.getConfiguration(this.configSection).get<unknown>("disabledRules", [])
    );
  }

  getCodeLensSettings(): CodeLensSettings {
    const config = vscode.workspace.getConfiguration(this.configSection);
    return normalizeCodeLensSettings(config.get<unknown>("codeLens.enabled"), config.get<unknown>("codeLens.actions"));
  }

  getWorkspaceScanSettings(): WorkspaceScanSettings {
    const config = vscode.workspace.getConfiguration(this.configSection);
    return normalizeScanSettings(config.get<unknown>("workspaceScan.exclude"), config.get<unknown>("workspaceScan.maxFiles"));
  }

  /** "postgresql" or "mysql" (anything else falls back to MySQL, as before). */
  getDialect(): SqlDialect {
    return this.get<string>("schema.driver") === "postgresql" ? "postgresql" : "mysql";
  }

  async update(
    key: string,
    value: any,
    target?: vscode.ConfigurationTarget
  ): Promise<void> {
    const config = vscode.workspace.getConfiguration(this.configSection);
    await config.update(key, value, target);
  }
}

/** Settings source for the providers, always reading the current values. */
export function createSettingsSource(config: ConfigManager = new ConfigManager()): SqlensSettingsSource {
  return {
    isEnabled: () => config.isEnabled(),
    codeLens: () => config.getCodeLensSettings(),
    preview: () => ({
      enabled: config.isPreviewEnabled(),
      trusted: vscode.workspace.isTrusted,
      rowLimit: config.getConnectionSettings().rowLimit,
    }),
  };
}
