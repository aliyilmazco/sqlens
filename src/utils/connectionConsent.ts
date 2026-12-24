import { SslMode, TlsChoice } from "../db/types";

/** What the settings of the open workspace decide about a live run, instead of the user. */
export interface WorkspaceInfluence {
  /** Live preview is only on because of the workspace. */
  turnsOnPreview: boolean;
  /** EXPLAIN of writing statements is only allowed because of the workspace. */
  turnsOnNonSelect: boolean;
  /** The plain-text password is the user's own, the server or its TLS mode is not. */
  choosesServerForUserPassword: boolean;
}

const TLS_STRENGTH: Record<SslMode, number> = { disable: 0, require: 1, verify: 2 };

/**
 * Reasons to ask before connecting. A repository brings its own settings, which
 * must not use the user's database or password without the user noticing.
 * `saved` is the TLS choice the stored password was saved with, if there is one.
 */
export function connectionConcerns(influence: WorkspaceInfluence, current: TlsChoice, saved?: TlsChoice): string[] {
  const concerns: string[] = [];
  if (influence.turnsOnPreview) {
    concerns.push("The settings of this workspace turned on live database access.");
  }
  if (influence.turnsOnNonSelect) {
    concerns.push("The settings of this workspace allow EXPLAIN for INSERT, UPDATE and DELETE.");
  }
  if (saved) {
    concerns.push(...tlsConcerns(current, saved));
  } else if (influence.choosesServerForUserPassword) {
    concerns.push("The password from your user settings goes to a server chosen by this workspace.");
  }
  return concerns;
}

function tlsConcerns(current: TlsChoice, saved: TlsChoice): string[] {
  const now = current.ssl ?? "disable";
  const before = saved.ssl ?? "disable";
  if (TLS_STRENGTH[now] < TLS_STRENGTH[before]) {
    return [`The password was saved for TLS mode "${before}", this connection uses "${now}".`];
  }
  if (now === "verify" && before === "verify" && current.sslCaPath !== saved.sslCaPath) {
    return ["The password was saved for another CA certificate file."];
  }
  return [];
}
