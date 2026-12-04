import assert from "node:assert/strict";
import test from "node:test";
import { inspectSource } from "../dist/investigation/source-structure.js";

const fixtures = [
  ["inventory.py", 'def lookup(error):\n    if error.code == "STOCK.ARCHIVED":\n        return loadCachedItem()\n'],
  ["inventory.ts", 'function lookup(error: Error) {\n  if (error.message === "STOCK.ARCHIVED") { return loadCachedItem(); }\n}'],
  ["inventory.go", 'package inventory\nfunc lookup() { if code == "STOCK.ARCHIVED" { loadCachedItem() } }'],
  ["Inventory.java", 'class Inventory { void lookup() {\n if (code.equals("STOCK.ARCHIVED")) { loadCachedItem(); } } }'],
];
for (const [file, source] of fixtures) {
  test("extracts a bounded condition and call from " + file, async () => {
    const [fact] = await inspectSource(file!, source!, [{ term: "STOCK.ARCHIVED", line: 2 }], false, Date.now() + 4_000);
    assert.equal(fact?.kind, "matching condition");
    assert.equal(fact.symbol, "lookup");
    assert.ok(fact.calls?.includes("loadCachedItem"));
    assert.doesNotMatch(JSON.stringify(fact), /STOCK\.ARCHIVED|return loadCachedItem/);
  });
}

test("test declarations, comments and private literals never become production branch evidence", async () => {
  const source = 'def test_archived_item_uses_cache():\n    assert lookup("STOCK.ARCHIVED", "private-value")\n    # COMMENT_ONLY\n';
  const facts = await inspectSource("tests/test_catalog.py", source, [{ line: 2, term: "STOCK.ARCHIVED" }, { line: 3, term: "COMMENT_ONLY" }], false, Date.now() + 2_000);
  assert.deepEqual(facts, [{ line: 1, symbol: "test_archived_item_uses_cache", kind: "test declaration" }]);
  assert.deepEqual(await inspectSource("catalog.py", source, [{ line: 3, term: "COMMENT_ONLY" }], false, Date.now() + 2_000), []);
});

test("only referenced named durations accompany a candidate definition", async () => {
  const source = 'package cache\nconst cacheGrace = 3 * time.Minute\nconst unrelated = 4 * time.Hour\nfunc withinCacheGrace() bool { return !now.After(start.Add(cacheGrace)) }';
  const [fact] = await inspectSource("policy.go", source, [{ line: 4, term: "withinCacheGrace" }], true, Date.now() + 2_000);
  assert.deepEqual(fact?.durations, [{ line: 2, name: "cacheGrace", amount: 3, unit: "Minute" }]);
  assert.ok(fact.steps?.[0]?.operators?.includes("!"));
});
