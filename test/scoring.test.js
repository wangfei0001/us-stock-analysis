// Run: npm test  (node --test test/)
// Calibration: the verified 2026-12-04 inputs must reproduce the verified
// Muse dynamic tool snapshot: composite 41.8 (R3), components
// policy 61.9 / jobs 33.9 / inflation 29.0 / sentiment 41.2 / geo 11.4.
// Small rounding differences are expected; the LEVEL must match.
import test from "node:test";
import assert from "node:assert/strict";
import { scoreMacroComponents, compositeScore, applyEventProtection, scoreStock, rateStock, levelsFor } from "../server/scoring.js";
import { levelForScore } from "../server/config.js";

const DEC4 = { tnx: 5.02, tnxChg20pp: 0.18, spread10y2y: 0.80, unemp: 4.0, unempChg3m: -0.1, nfpChangeK: -6, nfpExpectedK: 90, cpiYoy: 3.91, cpiMom: 0.17, vix: 21.67, spxChg5: -0.01, spxRet3m: -5.5, breadthAbove200: 57.5, oilChg20: -8.1, goldChg20: -8.0 };

test("Dec 4 inputs reproduce the verified snapshot level (R3)", () => {
  const comps = scoreMacroComponents(DEC4);
  const byKey = Object.fromEntries(comps.map((c) => [c.key, c.score]));
  assert.ok(Math.abs(byKey.policy - 61.9) < 1.5, `policy ${byKey.policy}`);
  assert.ok(Math.abs(byKey.jobs - 33.9) < 1.5, `jobs ${byKey.jobs}`);
  assert.ok(Math.abs(byKey.inflation - 29) < 1.5, `inflation ${byKey.inflation}`);
  assert.ok(Math.abs(byKey.sentiment - 41.2) < 2.5, `sentiment ${byKey.sentiment}`);
  assert.ok(Math.abs(byKey.geo - 11.4) < 1.5, `geo ${byKey.geo}`);
  const score = compositeScore(comps);
  assert.ok(Math.abs(score - 41.8) < 1, `composite ${score}`);
  assert.equal(levelForScore(score).level, "R3");
});

test("missing payroll consensus is shown as unavailable and has neutral surprise", () => {
  const a = scoreMacroComponents({ ...DEC4, nfpExpectedK: null, nfpChangeK: -6 });
  const b = scoreMacroComponents({ ...DEC4, nfpExpectedK: null, nfpChangeK: 90 });
  assert.equal(a.find((x) => x.key === "jobs").score, b.find((x) => x.key === "jobs").score);
  assert.match(a.find((x) => x.key === "jobs").detail, /无可核实预期值/);
});

test("event protection: FOMC 7-8 Dec, CPI 8-9 Dec, clean from 10 Dec, cap at one level", () => {
  assert.equal(applyEventProtection("R3", "2026-12-04").level, "R3"); // event day itself: no protection
  assert.equal(applyEventProtection("R3", "2026-12-07").level, "R4");
  assert.equal(applyEventProtection("R3", "2026-12-08").level, "R4"); // overlap caps at one level
  assert.equal(applyEventProtection("R3", "2026-12-09").level, "R4"); // CPI eve
  assert.equal(applyEventProtection("R3", "2026-12-10").level, "R3"); // CPI day: clean
  assert.equal(applyEventProtection("R3", "2026-12-11").level, "R3");
  assert.equal(applyEventProtection("R5", "2026-12-07").level, "R5"); // cannot go past R5
});

test("V buy zone / stop matches the verified snapshot construction", () => {
  const lv = levelsFor({ price: 430.97, ma20: 421.51, atr: 8.61, hi52: 442.23 });
  assert.ok(Math.abs(lv.buyLow - 417.21) < 0.5, `buyLow ${lv.buyLow}`);
  assert.ok(Math.abs(lv.buyHigh - 423.23) < 0.5, `buyHigh ${lv.buyHigh}`);
  assert.ok(Math.abs(lv.stopLoss - 406.88) < 0.5, `stop ${lv.stopLoss}`);
  assert.equal(lv.target, 442.23);
});

test("R4+ downgrades 买入 to 观察", () => {
  const v = scoreStock({ ticker: "V", sector: "支付", price: 430.97, ma20: 421.51, ma50: 404.77, ma200: 353.74, rsi: 53.8, atr: 8.61, hi52: 442.23, lo52: 293.89, chgPct: 0.15, fundamentals: { revGrowth: 14.8, netMargin: 51.2, roe: 88.9 }, policyScore: 61.9 });
  assert.equal(rateStock(v.scoreTotal, "R3"), "买入");
  assert.equal(rateStock(v.scoreTotal, "R4"), "观察");
  assert.equal(rateStock(v.scoreTotal, "R5"), "观察");
});
