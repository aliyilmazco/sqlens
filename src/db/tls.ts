import { readFileSync } from "fs";
import { isIP } from "net";
import { ConnectionSettings } from "./types";

export interface TlsOptions {
  rejectUnauthorized: boolean;
  ca?: string;
}

/**
 * TLS options for the pg driver, or undefined for plain connections. With
 * `rejectUnauthorized` pg also checks that the certificate names the host.
 */
export function buildTlsOptions(
  settings: Pick<ConnectionSettings, "ssl" | "sslCaPath">,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8")
): TlsOptions | undefined {
  switch (settings.ssl) {
    case "require":
      return { rejectUnauthorized: false };
    case "verify": {
      const caPath = settings.sslCaPath?.trim();
      return caPath ? { rejectUnauthorized: true, ca: readFile(caPath) } : { rejectUnauthorized: true };
    }
    default:
      return undefined;
  }
}

/**
 * mysql2 takes the same options but checks the host name only on request. It
 * compares the certificate with "localhost" when the host is an IP address, so
 * any other address cannot be verified.
 */
export function buildMysqlTlsOptions(
  settings: Pick<ConnectionSettings, "ssl" | "sslCaPath" | "host">,
  readFile?: (path: string) => string
): (TlsOptions & { verifyIdentity?: boolean }) | undefined {
  const options = buildTlsOptions(settings, readFile);
  if (!options?.rejectUnauthorized) {
    return options;
  }
  if (isIP(settings.host) !== 0 && !/^(?:127\.|::1$)/.test(settings.host)) {
    throw new Error(
      `The certificate of ${settings.host} cannot be verified by its IP address. ` +
        'Set "sqlens.schema.host" to the host name in the certificate.'
    );
  }
  return { ...options, verifyIdentity: true };
}
