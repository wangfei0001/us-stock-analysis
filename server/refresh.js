// Daily refresh: fetch -> score -> store a dated snapshot.
// Run: `node server/refresh.js` (manual / cron) or via the server's
// in-process scheduler and POST /api/refresh.
// Exit code 0 = snapshot stored (even if some tickers failed — those keep
// their previous values and are counted in stocksFailed). Exit code 1 =
// no snapshot could be produced at all (e.g. indices fetch failed).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TICKERS } from "./tickers.js";
import { MODEL } from "./config.js";
import { sma, rsi, atr, buildSnapshot } from "./scoring.js";
import {
  fetchYahooHistory, fetchMacroInputs, fetchBlsMacroInputs, fetchTickerCikMap,
  fetchFundamentals, mapLimit,
} from "./fetchers.js";
import { generateAiAnalysis } from "./ai.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "..", "data");
export const SNAP_DIR = path.join(DATA_DIR, "snapshots");
const FUND_CACHE = path.join(DATA_DIR, "fundamentals.json");
const AI_CACHE = path.join(DATA_DIR, "ai-analysis.json");

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 1));
}

// Indices used for macro inputs. Yahoo symbols.
const INDICES = { spx: "^GSPC", dji: "^DJI", ixic: "^IXIC", vix: "^VIX", tnx: "^TNX", irx: "^IRX", oil: "CL=F", gold: "GC=F" };

function pctChange(rows, days) {
  if (rows.length < days + 1) return null;
  const now = rows[rows.length - 1].close;
  const then = rows[rows.length - 1 - days].close;
  return +(((now / then) - 1) * 100).toFixed(2);
}

export async function runRefresh({ dataDateOverride = null, log = console } = {}) {
  const started = new Date();
  // 1) Indices first — they define the data date and the macro inputs.
  log.log("[refresh] fetching indices…");
  const idx = {};
  for (const [key, sym] of Object.entries(INDICES)) {
    try {
      const h = await fetchYahooHistory(sym, "6mo", "1d");
      idx[key] = h;
    } catch (e) { log.log(`[refresh] index ${sym} failed: ${e.message}`); }
  }
  const spxRows = idx.spx?.rows;
  if (!spxRows || !spxRows.length) throw new Error("SPX history unavailable — aborting refresh, previous snapshot kept");
  // Data date = last SPX close date (US trading day), from Yahoo bar timestamp.
  // Always label the snapshot with the date of the latest market bar, not
  // the server calendar date. This prevents a weekend/holiday refresh from
  // presenting Friday's prices as if they were Saturday/Sunday data.
  const dataDate = dataDateOverride || idx.spx.lastDate || new Date().toISOString().slice(0, 10);
  // On a US holiday/weekend the fetched closes may be unchanged, but the
  // snapshot remains labeled with the actual last market bar date.

  // 2) Macro inputs: FRED (primary) with Yahoo fallbacks for market series.
  const prev = readJson(path.join(SNAP_DIR, "latest.json"), null);
  let macro = null;
  try {
    const fred = await fetchMacroInputs(dataDate);
    macro = {
      unemp: fred.unemp, unempChg3m: fred.unempChg3m,
      nfpChangeK: fred.nfpChangeK, nfpExpectedK: null,
      cpiYoy: fred.cpiYoy, cpiMom: fred.cpiMom,
      tnx: fred.tnx ?? idx.tnx?.lastClose ?? null,
      tnxChg20pp: fred.tnxChg20pp,
      spread10y2y: fred.spread10y2y ?? (idx.tnx && idx.irx ? +(idx.tnx.lastClose - idx.irx.lastClose).toFixed(2) : null),
    };
  } catch (e) {
    log.log(`[refresh] FRED failed: ${e.message}; trying BLS`);
    try {
      macro = await fetchBlsMacroInputs(dataDate);
      macro.tnx = idx.tnx?.lastClose ?? null;
      macro.tnxChg20pp = idx.tnx?.rows?.length > 20 ? +(idx.tnx.lastClose - idx.tnx.rows.at(-21).close).toFixed(2) : null;
      macro.spread10y2y = prev?.inputs?.spread10y2y ?? null;
    }
    catch (blsError) { log.log(`[refresh] BLS failed: ${blsError.message}`); }
  }
  if (!macro || macro.unemp == null || macro.cpiYoy == null) {
    if (!prev) throw new Error("No macro inputs and no previous snapshot — aborting");
    log.log("[refresh] macro fetch incomplete — reusing previous snapshot macro inputs");
    const pm = prev.inputs?.macro || {};
    macro = {
      unemp: macro?.unemp ?? pm.unemp?.value ?? null,
      unempChg3m: macro?.unempChg3m ?? pm.unemp?.chg3m ?? null,
      nfpChangeK: macro?.nfpChangeK ?? pm.nfp?.changeK ?? null,
      nfpExpectedK: null,
      cpiYoy: macro?.cpiYoy ?? pm.cpi?.yoy ?? null,
      cpiMom: macro?.cpiMom ?? pm.cpi?.mom ?? null,
      tnx: macro?.tnx ?? prev.inputs?.tnx ?? null,
      tnxChg20pp: macro?.tnxChg20pp ?? prev.inputs?.tnxChg20pp ?? null,
      // 10Y-2Y spread: derive from Yahoo ^TNX/^IRX when FRED is down,
      // else from the previous snapshot's yields (never silently use 0 —
      // a 0 spread would overstate policy risk by ~+8 points).
      spread10y2y: macro?.spread10y2y
        ?? (idx.tnx?.lastClose != null && idx.irx?.lastClose != null ? +(idx.tnx.lastClose - idx.irx.lastClose).toFixed(2) : null)
        ?? (prev.inputs?.tnx != null && prev.inputs?.irx != null ? +(prev.inputs.tnx - prev.inputs.irx).toFixed(2) : null),
    };
    if (macro.unemp == null || macro.cpiYoy == null) throw new Error("Macro inputs still incomplete after fallback — aborting");
  }
  const inputs = {
    tnx: macro.tnx, tnxChg20pp: macro.tnxChg20pp ?? 0, spread10y2y: macro.spread10y2y ?? 0,
    unemp: macro.unemp, unempChg3m: macro.unempChg3m ?? 0,
    nfpChangeK: macro.nfpChangeK, nfpExpectedK: macro.nfpExpectedK,
    cpiYoy: macro.cpiYoy, cpiMom: macro.cpiMom ?? 0,
    vix: idx.vix?.lastClose ?? prev?.inputs?.vix ?? null,
    spxChg5: idx.spx ? pctChange(idx.spx.rows, 5) : prev?.inputs?.spx?.chg5 ?? null,
    spxRet3m: idx.spx ? pctChange(idx.spx.rows, 63) : prev?.inputs?.spx?.ret3m ?? null,
    breadthAbove200: prev?.inputs?.breadthAbove200 ?? 57.5,
    oilChg20: idx.oil ? pctChange(idx.oil.rows, 20) : prev?.inputs?.oilChg20 ?? null,
    goldChg20: idx.gold ? pctChange(idx.gold.rows, 20) : prev?.inputs?.goldChg20 ?? null,
    spx: { close: idx.spx.lastClose, chgPct: idx.spx.rows.length > 1 ? +(((idx.spx.lastClose / idx.spx.rows[idx.spx.rows.length - 2].close) - 1) * 100).toFixed(2) : null, chg5: idx.spx ? pctChange(idx.spx.rows, 5) : null, ret3m: idx.spx ? pctChange(idx.spx.rows, 63) : null },
    dji: idx.dji ? { close: idx.dji.lastClose, chgPct: +(((idx.dji.lastClose / idx.dji.rows[idx.dji.rows.length - 2].close) - 1) * 100).toFixed(2), chg5: pctChange(idx.dji.rows, 5), ret3m: pctChange(idx.dji.rows, 63) } : prev?.inputs?.dji,
    ixic: idx.ixic ? { close: idx.ixic.lastClose, chgPct: +(((idx.ixic.lastClose / idx.ixic.rows[idx.ixic.rows.length - 2].close) - 1) * 100).toFixed(2), chg5: pctChange(idx.ixic.rows, 5), ret3m: pctChange(idx.ixic.rows, 63) } : prev?.inputs?.ixic,
    irx: idx.irx?.lastClose ?? prev?.inputs?.irx,
    macro: { unemp: { value: macro.unemp, chg3m: macro.unempChg3m, label: "最新" }, nfp: { changeK: macro.nfpChangeK, label: "最新" }, cpi: { yoy: macro.cpiYoy, mom: macro.cpiMom, label: "最新" } },
  };

  // 3) Fundamentals cache (EDGAR, at most weekly).
  const fundCache = readJson(FUND_CACHE, { asOf: null, data: {} });
  const fundStale = fundCache.schemaVersion !== 3 || !fundCache.asOf || (Date.now() - new Date(fundCache.asOf).getTime()) > 7 * 86400000;
  let cikMap = null;
  if (fundStale) {
    try { cikMap = await fetchTickerCikMap(); } catch (e) { log.log(`[refresh] SEC ticker map failed: ${e.message}`); }
  }

  // 4) All 114 tickers (concurrency 8).
  log.log(`[refresh] fetching ${TICKERS.length} tickers…`);
  const prevByTicker = new Map((prev?.stocks || []).map((s) => [s.ticker, s]));
  const results = await mapLimit(TICKERS, 8, async (t) => {
    const h = await fetchYahooHistory(t.ticker, "1y", "1d");
    if (h.tradingDays < MODEL.minTradingDays) return { excluded: true, ticker: t.ticker, reason: `上市不足 ${MODEL.minTradingDays} 个交易日（仅 ${h.tradingDays} 天）` };
    const closes = h.rows.map((r) => r.close);
    const highs = h.rows.map((r) => r.high);
    const lows = h.rows.map((r) => r.low);
    const price = +h.lastClose.toFixed(2);
    const row = {
      ticker: t.ticker, nameCn: t.nameCn, sector: t.sector, price,
      chgPct: h.prevClose ? +(((price / h.prevClose) - 1) * 100).toFixed(2) : null,
      ma20: sma(closes, 20) != null ? +sma(closes, 20).toFixed(2) : null,
      ma50: sma(closes, 50) != null ? +sma(closes, 50).toFixed(2) : null,
      ma200: sma(closes, 200) != null ? +sma(closes, 200).toFixed(2) : null,
      rsi: rsi(closes) != null ? +rsi(closes).toFixed(1) : null,
      atr: atr(highs, lows, closes) != null ? +atr(highs, lows, closes).toFixed(2) : null,
      // 52-week high/low from intraday highs/lows (not closes), last 252 sessions.
      hi52: +Math.max(...highs.slice(-252)).toFixed(2),
      lo52: +Math.min(...lows.slice(-252)).toFixed(2),
      spark: closes.slice(-30),
      fundamentals: null, note: null,
    };
    // SEC fundamentals refresh weekly; PE follows the latest close daily.
    let fund = fundCache.data[t.ticker];
    if (fundStale || !fund) {
      fund = await fetchFundamentals(t.ticker, cikMap, null);
      fundCache.data[t.ticker] = fund;
    }
    row.fundamentals = { ...fund, pe: fund?.epsTtm > 0 ? +(price / fund.epsTtm).toFixed(1) : null };
    return { excluded: false, row };
  });

  const stocks = [];
  let stocksOk = 0, stocksFailed = 0;
  const excluded = [];
  for (const r of results) {
    if (!r.ok) {
      stocksFailed++;
      const t = TICKERS[results.indexOf(r)];
      const prevRow = prevByTicker.get(t.ticker);
      if (prevRow) { stocks.push({ ...prevRow, note: "本次行情抓取失败，沿用上次数据" }); }
      log.log(`[refresh] ${t.ticker} failed: ${r.error}`);
      continue;
    }
    if (r.value.excluded) { excluded.push(r.value); continue; }
    stocks.push(r.value.row);
    stocksOk++;
  }
  const breadthRows = stocks.filter((s) => s.price > 0 && s.ma200 > 0);
  if (breadthRows.length) inputs.breadthAbove200 = +((breadthRows.filter((s) => s.price > s.ma200).length / breadthRows.length) * 100).toFixed(1);
  if (fundStale) { fundCache.asOf = new Date().toISOString(); fundCache.schemaVersion = 3; writeJson(FUND_CACHE, fundCache); }

  const snapshot = buildSnapshot({ dataDate, inputs, stocks, stocksOk, stocksFailed, source: "refresh" });
  snapshot.excluded = excluded;
  snapshot.aiAnalysis = await generateAiAnalysis(snapshot, log, AI_CACHE);
  snapshot.runMs = Date.now() - started.getTime();
  writeJson(path.join(SNAP_DIR, `${dataDate}.json`), snapshot);
  writeJson(path.join(SNAP_DIR, "latest.json"), snapshot);
  // Prune snapshots older than 120 days (keep latest.json always).
  for (const f of fs.readdirSync(SNAP_DIR)) {
    if (/^\d{4}-\d{2}-\d{2}\.json$/.test(f)) {
      const age = (Date.now() - new Date(f.slice(0, 10)).getTime()) / 86400000;
      if (age > 120) fs.unlinkSync(path.join(SNAP_DIR, f));
    }
  }
  log.log(`[refresh] done: ${dataDate} score=${snapshot.riskScore} ${snapshot.level} stocksOk=${stocksOk} failed=${stocksFailed} excluded=${excluded.map((e) => e.ticker).join(",") || "none"} ${snapshot.runMs}ms`);
  return snapshot;
}

// CLI: node server/refresh.js [--date YYYY-MM-DD]
if (import.meta.url === `file://${process.argv[1]}`) {
  const dateArg = process.argv.find((a) => a.startsWith("--date="))?.slice(7);
  runRefresh({ dataDateOverride: dateArg || null })
    .then(() => process.exit(0))
    .catch((e) => { console.error("[refresh] FATAL:", e.message); process.exit(1); });
}
