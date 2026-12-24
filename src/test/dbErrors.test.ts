import * as assert from "assert";
import { ConnectTimeoutError, describeDbError, isConnectionError, QueryTimeoutError } from "../db/errors";

function withCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

/** What Node throws for "localhost" when both addresses refuse. */
function refusedLocalhost(): Error {
  return Object.assign(
    new AggregateError([
      withCode("connect ECONNREFUSED ::1:3306", "ECONNREFUSED"),
      withCode("connect ECONNREFUSED 127.0.0.1:3306", "ECONNREFUSED"),
    ]),
    { code: "ECONNREFUSED" }
  );
}

suite("database error texts", () => {
  test("an AggregateError without a message shows its attempts", () => {
    assert.strictEqual(
      describeDbError(refusedLocalhost()),
      "connect ECONNREFUSED ::1:3306; connect ECONNREFUSED 127.0.0.1:3306"
    );
  });

  test("a missing password names the command that sets one", () => {
    const error = new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string");
    const text = describeDbError(error, "db.local:5432");
    assert.match(text, /no password is stored for db\.local:5432\./);
    assert.match(text, /"SQLens: Set Database Password"/);
    assert.match(describeDbError(error), /no password is stored\./);
  });

  test("other driver messages are unchanged", () => {
    assert.strictEqual(describeDbError(new Error("Unknown column 'x'"), "h:1"), "Unknown column 'x'");
    assert.strictEqual(describeDbError("plain text"), "plain text");
  });

  test("the text is never empty", () => {
    for (const error of [undefined, null, "", 0, {}, new Error(""), new AggregateError([]), new AggregateError([new Error("")])]) {
      assert.ok(describeDbError(error).length > 0);
    }
    assert.strictEqual(describeDbError(withCode("", "ECONNRESET")), "ECONNRESET");
    assert.strictEqual(describeDbError(undefined, "h:1"), "Unknown database error (h:1)");
  });

  test("connection errors are told from server errors", () => {
    for (const code of ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "PROTOCOL_CONNECTION_LOST"]) {
      assert.ok(isConnectionError(withCode("x", code)), code);
    }
    assert.ok(isConnectionError(refusedLocalhost()));
    assert.ok(isConnectionError(new AggregateError([withCode("x", "EHOSTUNREACH")])));
    assert.ok(isConnectionError(new ConnectTimeoutError("h", 1)));
    assert.ok(isConnectionError(new Error("Connection terminated unexpectedly")));
    for (const error of [withCode("denied", "ER_ACCESS_DENIED_ERROR"), new QueryTimeoutError(5), "ECONNREFUSED", undefined]) {
      assert.ok(!isConnectionError(error));
    }
  });
});
