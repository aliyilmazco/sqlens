import * as assert from "assert";
import { buildMysqlTlsOptions, buildTlsOptions } from "../db/tls";

suite("TLS options", () => {
  test("disabled by default", () => {
    assert.strictEqual(buildTlsOptions({}), undefined);
    assert.strictEqual(buildTlsOptions({ ssl: "disable" }), undefined);
  });

  test("require encrypts without verifying the certificate", () => {
    assert.deepStrictEqual(buildTlsOptions({ ssl: "require" }), { rejectUnauthorized: false });
  });

  test("verify uses system CAs or the configured CA file", () => {
    assert.deepStrictEqual(buildTlsOptions({ ssl: "verify" }), { rejectUnauthorized: true });
    const read: string[] = [];
    const options = buildTlsOptions({ ssl: "verify", sslCaPath: " /etc/ca.pem " }, (path) => {
      read.push(path);
      return "PEM";
    });
    assert.deepStrictEqual(options, { rejectUnauthorized: true, ca: "PEM" });
    assert.deepStrictEqual(read, ["/etc/ca.pem"]);
  });

  test("mysql2 has to be told to check the host name", () => {
    assert.deepStrictEqual(buildMysqlTlsOptions({ host: "db.local", ssl: "verify" }), {
      rejectUnauthorized: true,
      verifyIdentity: true,
    });
    assert.deepStrictEqual(buildMysqlTlsOptions({ host: "db.local", ssl: "require" }), { rejectUnauthorized: false });
    assert.strictEqual(buildMysqlTlsOptions({ host: "db.local" }), undefined);
  });

  test("mysql2 cannot verify an IP address other than the local one", () => {
    assert.throws(() => buildMysqlTlsOptions({ host: "10.0.0.5", ssl: "verify" }), /host name in the certificate/);
    assert.throws(() => buildMysqlTlsOptions({ host: "fe80::1", ssl: "verify" }), /host name in the certificate/);
    assert.strictEqual(buildMysqlTlsOptions({ host: "127.0.0.1", ssl: "verify" })?.verifyIdentity, true);
    assert.strictEqual(buildMysqlTlsOptions({ host: "10.0.0.5", ssl: "require" })?.rejectUnauthorized, false);
  });
});
