import test from "node:test";
import assert from "node:assert/strict";
import { computeTtmEps } from "../server/fetchers.js";

test("SEC annual EPS plus current YTD minus prior YTD gives TTM EPS", () => {
  const rows = [
    { form: "10-K", fp: "FY", start: "2025-01-01", end: "2025-12-31", val: 8, filed: "2026-02-01" },
    { form: "10-Q", fp: "Q3", start: "2026-01-01", end: "2026-09-30", val: 7, filed: "2026-11-01" },
    { form: "10-Q", fp: "Q3", start: "2025-01-01", end: "2025-09-30", val: 5, filed: "2025-11-01" },
    { form: "10-K", fp: "FY", start: "2024-01-01", end: "2024-12-31", val: 6, filed: "2025-02-01" },
  ];
  assert.equal(computeTtmEps(rows), 10);
  assert.equal(computeTtmEps(rows.filter((r) => r.form === "10-K")), 8);
  assert.equal(computeTtmEps(rows.filter((r) => r.end !== "2025-09-30")), null);
});
