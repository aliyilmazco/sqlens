import * as assert from "assert";
import { analyzePlan, flattenPostgresPlan } from "../db/explainPlan";

suite("Explain plan helpers", () => {
  test("flattens nested PostgreSQL plans depth-first", () => {
    const rows = flattenPostgresPlan([
      {
        "QUERY PLAN": [
          {
            Plan: {
              "Node Type": "Hash Join",
              "Hash Cond": "(o.user_id = u.id)",
              "Plan Rows": 100,
              Plans: [
                { "Node Type": "Seq Scan", "Parent Relationship": "Outer", "Relation Name": "orders", "Plan Rows": 1000 },
                {
                  "Node Type": "Index Scan",
                  "Parent Relationship": "Inner",
                  "Relation Name": "users",
                  "Index Name": "users_pkey",
                  "Plan Rows": 1,
                },
              ],
            },
          },
        ],
      },
    ]);

    assert.deepStrictEqual(
      rows.map((r) => [r.type, r.table, r.key, r.rows]),
      [
        ["Hash Join", null, null, 100],
        ["Seq Scan", "orders", null, 1000],
        ["Index Scan", "users", "users_pkey", 1],
      ]
    );
    assert.strictEqual(rows[0].Extra, "Hash Cond: (o.user_id = u.id)");
  });

  test("accepts the plan as a JSON string", () => {
    const rows = flattenPostgresPlan([{ "QUERY PLAN": JSON.stringify([{ Plan: { "Node Type": "Result" } }]) }]);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].type, "Result");
  });

  test("warns once per table about full scans (MySQL ALL and PostgreSQL Seq Scan)", () => {
    const { warnings, suggestions } = analyzePlan([
      { table: "users", type: "ALL", key: null },
      { table: "users", type: "ALL", key: null },
      { table: "orders", type: "Seq Scan", key: null },
      { table: "items", type: "ref", key: "idx_items_order" },
      { table: null, type: "Hash Join", key: null },
    ]);
    assert.deepStrictEqual(warnings, [
      "Full table scan on users (no index used)",
      "Full table scan on orders (no index used)",
    ]);
    assert.strictEqual(suggestions.length, 1);
  });

  test("no warnings for indexed access", () => {
    assert.deepStrictEqual(analyzePlan([{ table: "users", type: "const", key: "PRIMARY" }]).warnings, []);
  });
});
