import * as assert from "assert";
import { AnalysisCache } from "../analysis/analysisCache";

suite("Core AnalysisCache", () => {
  test("two queries on one line get their own anti-patterns", () => {
    const cache = new AnalysisCache();
    const code = `<?php\n$a = $pdo->query("SELECT * FROM t WHERE x = NULL"); $b = $pdo->exec("DELETE FROM logs");`;
    const detection = cache.getDetection("file:///a.php", 1, code);
    assert.strictEqual(detection.queries.length, 2);
    const first = cache.getAntiPatterns("file:///a.php", 1, code, detection.queries[0]).map((p) => p.type);
    const second = cache.getAntiPatterns("file:///a.php", 1, code, detection.queries[1]).map((p) => p.type);
    assert.ok(first.includes("NULL_COMPARISON"));
    assert.ok(!second.includes("NULL_COMPARISON"), "The DELETE must not inherit the SELECT's findings");
    assert.ok(second.includes("DELETE_NO_WHERE"));
  });

  test("a query of an older text does not get the findings of the new one", () => {
    const cache = new AnalysisCache();
    const before = `<?php\n$db->query("SELECT id FROM users WHERE x = NULL");`;
    const after = `<?php\n$db->query("SELECT id FROM users WHERE x = 1234");`;
    const [old] = cache.getDetection("file:///e.php", 1, before).queries;
    const [current] = cache.getDetection("file:///e.php", 2, after).queries;
    assert.strictEqual(old.sql.length, current.sql.length);
    const types = (query: typeof old): string[] =>
      cache.getAntiPatterns("file:///e.php", 2, after, query).map((p) => p.type);
    assert.ok(!types(current).includes("NULL_COMPARISON"));
    assert.ok(types(old).includes("NULL_COMPARISON"));
  });

  test("same version with different content is re-analyzed (document reopened)", () => {
    const cache = new AnalysisCache();
    const before = `<?php\n$db->query("SELECT * FROM users WHERE id = " . $_GET['id']);`;
    const after = `<?php\n\n\n\n$db->query("SELECT id FROM users WHERE id = ?", [$id]);`;
    cache.getDetection("file:///b.php", 1, before);
    const result = cache.getDetection("file:///b.php", 1, after);
    assert.strictEqual(result.queries.length, 1);
    assert.strictEqual(result.queries[0].line, 5);
    assert.strictEqual(result.queries[0].isSafe, true);
  });

  test("same content is served from the cache across versions", () => {
    const cache = new AnalysisCache();
    const code = `<?php\n$db->query("SELECT 1");`;
    const a = cache.getDetection("file:///c.php", 1, code);
    const b = cache.getDetection("file:///c.php", 2, code);
    assert.strictEqual(a, b);
  });

  test("invalidate drops a document", () => {
    const cache = new AnalysisCache();
    const code = `<?php\n$db->query("SELECT 1");`;
    const a = cache.getDetection("file:///d.php", 1, code);
    cache.invalidate("file:///d.php");
    assert.strictEqual(cache.size, 0);
    assert.notStrictEqual(cache.getDetection("file:///d.php", 1, code), a);
  });

  test("keeps at most the configured number of documents, evicting the least recently used", () => {
    const cache = new AnalysisCache(3);
    const code = `<?php\n$db->query("SELECT 1");`;
    const first = cache.getDetection("file:///1.php", 1, code);
    cache.getDetection("file:///2.php", 1, code);
    cache.getDetection("file:///3.php", 1, code);
    cache.getDetection("file:///1.php", 1, code); // touch 1
    cache.getDetection("file:///4.php", 1, code); // evicts 2
    assert.strictEqual(cache.size, 3);
    assert.strictEqual(cache.getDetection("file:///1.php", 1, code), first);
  });

  test("default bound is 200 documents", () => {
    const cache = new AnalysisCache();
    const code = `<?php\n$db->query("SELECT 1");`;
    for (let i = 0; i < 230; i++) {
      cache.getDetection(`file:///${i}.php`, 1, code);
    }
    assert.strictEqual(cache.size, 200);
  });
});
