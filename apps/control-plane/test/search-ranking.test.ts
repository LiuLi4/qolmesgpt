import assert from "node:assert/strict";
import test from "node:test";
import { rankSearchLocations } from "../dist/investigation/repositories.js";

const commit = "a".repeat(40);
function row(file: string, line: number, text: string) {
  return `${commit}:${file}:${line}:${text}`;
}

test("diagnostic codes outrank a service name that matches build and ci files", () => {
  const output = [
    row("ci/release.py", 27, "image = 'trade-data-pipeline'"),
    row("cmd/data-pipeline/main.go", 24, "const service = \"trade-data-pipeline\""),
    row("internal/rightledger/alipay_postcheck.go", 91, "Issue{Code: \"YESTERDAY_PAYMENT_ROWS_EMPTY\"}"),
    row("internal/rightledger/alipay_postcheck_match.go", 210, "if errors.Is(err, ErrEXPECTED_REFUND_MISSING) {"),
  ].join("\n");
  const ranked = rankSearchLocations(output, ["YESTERDAY_PAYMENT_ROWS_EMPTY", "EXPECTED_REFUND_MISSING", "trade-data-pipeline"]);
  assert.deepEqual(new Set(ranked), new Set([
    "internal/rightledger/alipay_postcheck.go:91",
    "internal/rightledger/alipay_postcheck_match.go:210",
  ]));
});

test("build, documentation and configuration paths never become code evidence", () => {
  const output = [
    row("docs/alipay-right-bill-runbook.md", 100, "YESTERDAY_PAYMENT_ROWS_EMPTY"),
    row("helm/values.yaml", 12, "YESTERDAY_PAYMENT_ROWS_EMPTY"),
    row("internal/rightledger/alipay_postcheck.go", 91, "YESTERDAY_PAYMENT_ROWS_EMPTY"),
    row("package.json", 4, "YESTERDAY_PAYMENT_ROWS_EMPTY"),
  ].join("\n");
  assert.deepEqual(rankSearchLocations(output, ["YESTERDAY_PAYMENT_ROWS_EMPTY"]), [
    "internal/rightledger/alipay_postcheck.go:91",
  ]);
});

test("locations are deduplicated, deterministic and bounded", () => {
  const output = Array.from({ length: 80 }, (_, index) =>
    row(`internal/rightledger/file${String(index).padStart(2, "0")}.go`, index + 1, "YESTERDAY_PAYMENT_ROWS_EMPTY")).join("\n");
  const ranked = rankSearchLocations(output, ["YESTERDAY_PAYMENT_ROWS_EMPTY"], 10);
  assert.equal(ranked.length, 10);
  assert.deepEqual(ranked, [...ranked].sort());
  assert.equal(new Set(ranked).size, ranked.length);
});

test("generic matches survive when the diagnostic term is absent from that repository", () => {
  const output = [
    row("internal/rightledger/alipay_sync.go", 18, "data-pipeline sync"),
  ].join("\n");
  assert.deepEqual(rankSearchLocations(output, ["YESTERDAY_PAYMENT_ROWS_EMPTY", "data-pipeline"]), [
    "internal/rightledger/alipay_sync.go:18",
  ]);
});

test("application source paths still surface for generic terms when nothing else matches", () => {
  const output = [
    row("cmd/data-pipeline/main.go", 24, "data-pipeline"),
    row("internal/rightledger/alipay_sync.go", 18, "data-pipeline"),
  ].join("\n");
  const ranked = rankSearchLocations(output, ["data-pipeline"]);
  assert.equal(ranked[0], "internal/rightledger/alipay_sync.go:18");
  assert.ok(ranked.includes("cmd/data-pipeline/main.go:24"));
});
