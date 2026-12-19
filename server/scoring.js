// Scoring — Model C 保守防御型. Pure functions, no I/O, unit-testable.
// All formulas are documented here so a score can be traced back to its
// inputs. The 2026-12-04 seed snapshot was produced by the Muse dynamic
// tool's own scorer; later refreshes use THESE formulas, so a later
// snapshot's score may differ slightly from what the Muse tool would have
// produced for the same inputs. Same model, same bands — different
// arithmetic inside each component. That difference is disclosed in the
// UI's "评分方法与数据来源" section, not hidden.

import { MODEL, levelForScore, downgradeOne, POSITION_PER_BUY, SECTOR_DEFENSIVENESS, CALENDAR } from "./config.js";

export const clamp = (v, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, v));
const round1 = (v) => Math.round(v * 10) / 10;

// ---------- technical indicators (from daily closes) ----------
export function sma(values, n) {
  if (values.length < n) return null;
  return values.slice(-n).reduce((a, b) => a + b, 0) / n;
}

export function rsi(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let gains = 0, losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d; else losses -= d;
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

export function atr(highs, lows, closes, period = 14) {
  if (closes.length < period + 1) return null;
  let sum = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const tr = Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]));
    sum += tr;
  }
  return sum / period;
}

// ---------- macro components (each 0-100, higher = riskier) ----------
// inputs: { tnx (10Y %), tnxChg20pp, spread10y2y, unemp, unempChg3m,
//   nfpChangeK, nfpExpectedK, cpiYoy, cpiMom, vix, spxChg5, breadthAbove200,
//   oilChg20, goldChg20 }
export function scoreMacroComponents(inp) {
  // Calibrated so the verified 2026-12-04 inputs reproduce the verified
  // snapshot: policy 61.9 / jobs 33.9 / inflation 29.0 / sentiment 41.2 /
  // geo 11.4 -> composite 41.8 (R3). See README "校准" for the check.
  const policy = clamp(
    44 + (inp.tnx - 4) * 20 + (inp.tnxChg20pp || 0) * 30 - (inp.spread10y2y || 0) * 10,
  );
  const nfpSurpriseK = inp.nfpExpectedK == null ? 0 : (inp.nfpChangeK ?? 0) - inp.nfpExpectedK;
  const jobs = clamp(
    21 + (4.5 - inp.unemp) * 10 - nfpSurpriseK * 0.1 + (inp.unempChg3m || 0) * 20,
  );
  const inflation = clamp((inp.cpiYoy - 2) * 15 + (inp.cpiMom || 0) * 5);
  const sentiment = clamp(
    (inp.vix - 15) * 5 + Math.max(0, -(inp.spxChg5 || 0)) * 8
    + Math.max(0, 60 - (inp.breadthAbove200 ?? 50)) * 1.5
    + Math.max(0, -(inp.spxRet3m || 0)) * 0.5,
  );
  const geo = clamp(28 + (inp.oilChg20 || 0) + (inp.goldChg20 || 0));
  return [
    { key: "policy", label: "货币政策 / 利率", score: round1(policy), weight: 35,
      detail: `10年期美债 ${inp.tnx?.toFixed(2)}% · 长短利差 ${inp.spread10y2y >= 0 ? "+" : ""}${inp.spread10y2y?.toFixed(2)}pp · 20日 ${inp.tnxChg20pp >= 0 ? "+" : ""}${inp.tnxChg20pp?.toFixed(2)}pp` },
    { key: "jobs", label: "就业 / 经济", score: round1(jobs), weight: 25,
      detail: `失业率 ${inp.unemp}% · 非农 ${inp.nfpChangeK >= 0 ? "+" : ""}${inp.nfpChangeK}k（${inp.nfpExpectedK == null ? "无可核实预期值" : `预期 ${inp.nfpExpectedK >= 0 ? "+" : ""}${inp.nfpExpectedK}k`}）` },
    { key: "inflation", label: "通胀 / 增长", score: round1(inflation), weight: 15,
      detail: `CPI 同比 ${inp.cpiYoy}% · 环比 ${inp.cpiMom}%` },
    { key: "sentiment", label: "市场情绪 / 流动性", score: round1(sentiment), weight: 15,
      detail: `VIX ${inp.vix} · 标普5日 ${inp.spxChg5 >= 0 ? "+" : ""}${inp.spxChg5}% · 研究池站上200日线 ${inp.breadthAbove200}%` },
    { key: "geo", label: "地缘 / 政策", score: round1(geo), weight: 10,
      detail: `原油20日 ${inp.oilChg20 >= 0 ? "+" : ""}${inp.oilChg20}% · 黄金20日 ${inp.goldChg20 >= 0 ? "+" : ""}${inp.goldChg20}%（市场代理指标）` },
  ];
}

export function compositeScore(components) {
  let total = 0;
  for (const c of components) total += c.score * (c.weight / 100);
  return round1(total);
}

// ---------- event protection ----------
// If the snapshot date is within 2 calendar days BEFORE a protecting event
// (NFP / CPI / FOMC), downgrade one level. Overlapping protections cap at
// ONE level — they do not stack. (This was an open design gap in the
// 2026-12-05 snapshot note; capping at one level is this project's rule.)
export function applyEventProtection(rawLevel, snapshotDateISO, calendar = CALENDAR) {
  const d = new Date(snapshotDateISO + "T12:00:00Z");
  const upcoming = calendar.filter((e) => {
    if (!e.protects) return false;
    const ed = new Date(e.date + "T12:00:00Z");
    const diffDays = (ed - d) / 86400000;
    // Strictly BEFORE the event: 1-2 days out. On the event day itself the
    // release is out and the tool scores on actual data (no protection).
    // This matches the verified Dec 2026 window: FOMC protection 7-8 Dec,
    // CPI protection 8-9 Dec, clean read from 11 Dec.
    return diffDays >= 1 && diffDays <= 2;
  });
  if (!upcoming.length) return { level: rawLevel, protectionActive: false, protectionNote: null };
  return {
    level: downgradeOne(rawLevel),
    protectionActive: true,
    protectionNote: `事件保护：${upcoming.map((e) => `${e.name}（${e.date}）`).join("、")}前 2 天，自动降一档（重叠保护只降一档，不叠加）`,
  };
}

// ---------- stock scoring ----------
// Parts are calibrated against the verified 2026-12-04 snapshot (113
// stocks) so this project's totals land in the same bands as the Muse
// dynamic tool's scorer. The calibration is documented in README "校准";
// the formulas below are this project's own, fitted by least squares on
// that snapshot — not the Muse tool's internal code (which is not visible).
// Missing parts are excluded and the remaining weights renormalised.
export function scoreStock({ ticker, sector, price, ma20, ma50, ma200, rsi: rsiVal, atr: atrVal, hi52, lo52, chgPct, fundamentals, policyScore }) {
  const f = fundamentals || {};
  // Fundamentals (30): OLS fit on the seed snapshot (R²≈0.73). Net margin
  // dominates; revenue growth helps; ROE adds almost nothing once margin
  // is known. Null net margin -> part is null (shown as —).
  let fundamentalsScore = null;
  if (f.netMargin != null) {
    fundamentalsScore = round1(clamp(
      40 + 0.48 * Math.min(f.revGrowth ?? 0, 50)
         + 0.99 * Math.min(f.netMargin, 60)
         + 0.01 * Math.min(f.roe ?? 0, 60),
    ));
  }

  // Technicals (25): OLS fit on the seed snapshot (R²≈0.83) over
  // price/MA50, price/MA200, RSI and price/52-week-high.
  const pMa50 = ma50 ? price / ma50 : 1;
  const pMa200 = ma200 ? price / ma200 : pMa50;
  const rsi = rsiVal ?? 50;
  const pHi = hi52 ? price / hi52 : 0.9;
  const technicalsScore = round1(clamp(-61.4 + 18.19 * pMa50 + 36.07 * pMa200 + 0.549 * rsi + 47.93 * pHi));

  // Macro fit (25): the seed's macro-fit values cluster 55-75 with only a
  // weak sector pattern, so this part is deliberately compressed around
  // 67 with a mild defensive tilt. It is an approximation, disclosed as such.
  const def = SECTOR_DEFENSIVENESS[sector] ?? 50;
  const macroFitScore = round1(clamp(67 + (def - 50) * 0.25 + (policyScore - 50) * 0.1 * (def >= 50 ? 1 : -1)));

  // Valuation (10): PE bands read off the seed snapshot exactly
  // (negative PE -> 20; <=12 -> 95; <=20 -> 80; <=28 -> 62; <=38 -> 42;
  // <=55 -> 26; above -> 12). Null when no PE (shown as —).
  let valuationScore = null;
  if (f.pe != null) {
    valuationScore = f.pe <= 0 ? 20 : f.pe <= 12 ? 95 : f.pe <= 20 ? 80
      : f.pe <= 28 ? 62 : f.pe <= 38 ? 42 : f.pe <= 55 ? 26 : 12;
  }

  // Flow / momentum (10): OLS fit on the seed snapshot (R²≈0.44 — the
  // noisiest part; treat it as an approximation).
  const flowScore = round1(clamp(
    15.6 + 2.68 * (chgPct ?? 0) - 55 * (ma20 ? price / ma20 - 1 : 0) + 0.96 * rsi,
  ));

  const parts = { fundamentals: fundamentalsScore, technicals: technicalsScore, macroFit: macroFitScore, valuation: valuationScore, flow: flowScore };
  const w = MODEL.stockWeights;
  let sum = 0, wsum = 0;
  for (const [k, weight] of Object.entries(w)) {
    if (parts[k] != null) { sum += parts[k] * weight; wsum += weight; }
  }
  const total = wsum ? round1(sum / wsum) : null;
  return { parts, scoreTotal: total };
}

export function rateStock(total, level) {
  if (total == null) return "观察";
  let rating = total >= MODEL.ratingThresholds.buy ? "买入"
    : total >= MODEL.ratingThresholds.watch ? "观察" : "回避";
  // R4+ : no 买入, watch only.
  if (MODEL.noBuyAtLevels.includes(level) && rating === "买入") rating = "观察";
  return rating;
}

// Buy zone around MA20, stop = buyLow - 1.2 * ATR, target = 52-week high
// (or +5% if already at the high). Matches the verified 2026-12-04
// snapshot's construction (e.g. V: buy 417.21-423.23, stop 406.88).
export function levelsFor({ price, ma20, atr: atrVal, hi52 }) {
  if (!ma20 || !atrVal) return { buyLow: null, buyHigh: null, stopLoss: null, target: null };
  const round2 = (v) => Math.round(v * 100) / 100;
  const buyLow = round2(ma20 * 0.99);
  const buyHigh = round2(ma20 * 1.005);
  const stopLoss = round2(buyLow - 1.2 * atrVal);
  const target = hi52 && price < hi52 * 0.98 ? round2(hi52) : round2(price * 1.05);
  return { buyLow, buyHigh, stopLoss, target };
}

export function riskReward({ price, stopLoss, target }) {
  if (!price || !stopLoss || !target || price <= stopLoss) return null;
  return round1((target - price) / (price - stopLoss));
}

// Full snapshot assembly from per-stock rows + macro inputs.
export function buildSnapshot({ dataDate, inputs, stocks, stocksOk, stocksFailed, source }) {
  const components = scoreMacroComponents(inputs);
  const rawScore = compositeScore(components);
  const rawLevel = levelForScore(rawScore).level;
  const prot = applyEventProtection(rawLevel, dataDate);
  const level = prot.level;
  const band = MODEL.bands.find((b) => b.level === level);
  const scored = stocks.map((s) => {
    const { parts, scoreTotal } = scoreStock({ ...s, policyScore: components[0].score });
    const rating = rateStock(scoreTotal, level);
    const lv = levelsFor(s);
    const positionPct = rating === "买入" ? (POSITION_PER_BUY[level] ?? 0) : 0;
    return { ...s, parts, scoreTotal, rating, ...lv, positionPct,
      riskReward: riskReward({ price: s.price, stopLoss: lv.stopLoss, target: lv.target }) };
  });
  scored.sort((a, b) => (b.scoreTotal ?? -1) - (a.scoreTotal ?? -1));
  return {
    dataDate, fetchedAt: new Date().toISOString(), source,
    riskScore: rawScore, level, rawLevel,
    positionCap: band.cap, protectionNote: prot.protectionNote, protectionActive: prot.protectionActive,
    components, inputs, calendar: CALENDAR,
    stocks: scored, stocksOk, stocksFailed,
    fundamentalsAsOf: dataDate,
  };
}
