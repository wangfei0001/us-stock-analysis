// Data fetchers — free public sources only, no API key required for the
// default path. Optional FRED_API_KEY improves FRED reliability.
// Every fetcher fails soft: on error it returns null and the refresh keeps
// the previous snapshot's value for that input, flagged in the run log.
// Sources:
//   Prices / indices / FX-commodities : Yahoo Finance chart API (query1/query2)
//   Macro (unemployment, payrolls, CPI, 10Y/2Y) : FRED fredgraph.csv (no key)
//   Fundamentals : SEC EDGAR (data.sec.gov, needs a User-Agent; CIK lookup
//     via sec.gov/files/company_tickers.json). Cached, refreshed at most
//     weekly — fundamentals are stale-only data for a daily tool.

import fs from "node:fs";

const UA = process.env.EDGAR_USER_AGENT || "us-stocks-jackywang/1.0 (contact: us-stocks.jackywang.me)";
const bundledCikMap = JSON.parse(fs.readFileSync(new URL("./cik-map.json", import.meta.url), "utf8"));
const FETCH_TIMEOUT_MS = 15000;

// SEC EDGAR asks for max 10 req/s. Space data.sec.gov requests >= 150ms apart.
let secGovQueue = Promise.resolve();
function secGovThrottle() {
  const wait = secGovQueue.then(() => new Promise((r) => setTimeout(r, 150)));
  secGovQueue = wait.catch(() => {});
  return wait;
}

async function fetchJson(url, headers = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, ...headers }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    return await res.json();
  } finally { clearTimeout(t); }
}

async function fetchText(url, headers = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, ...headers }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    return await res.text();
  } finally { clearTimeout(t); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Yahoo chart v8: returns { closes, highs, lows, volumes, lastClose, prevClose }
export async function fetchYahooHistory(symbol, range = "1y", interval = "1d") {
  const hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
  let lastErr = null;
  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}&includePrePost=false`;
      const j = await fetchJson(url);
      const r = j?.chart?.result?.[0];
      if (!r) throw new Error(`no chart result for ${symbol}`);
      const q = r.indicators?.quote?.[0] || {};
      const closes = (q.close || []).map((v) => (v == null ? null : v));
      const highs = q.high || [], lows = q.low || [], opens = q.open || [], vols = q.volume || [];
      // Drop leading nulls; keep only rows with a close.
      const timestamps = r.timestamp || [];
      const rows = [];
      for (let i = 0; i < closes.length; i++) {
        if (closes[i] == null) continue;
        rows.push({ date: timestamps[i] ? new Date(timestamps[i] * 1000).toISOString().slice(0, 10) : null, open: opens[i] ?? closes[i], close: closes[i], high: highs[i] ?? closes[i], low: lows[i] ?? closes[i], volume: vols[i] ?? 0 });
      }
      const meta = r.meta || {};
      return { symbol, rows, currency: meta.currency, exchange: meta.exchangeName,
        lastClose: rows.length ? rows[rows.length - 1].close : null,
        lastDate: rows.length ? rows[rows.length - 1].date : null,
        // NOTE: meta.chartPreviousClose is the close BEFORE the requested
        // range (a year ago for range=1y) — NOT yesterday's close. The
        // previous session's close is the second-to-last row.
        prevClose: rows.length > 1 ? rows[rows.length - 2].close : null,
        tradingDays: rows.length };
    } catch (e) { lastErr = e; await sleep(300); }
  }
  throw lastErr || new Error(`Yahoo fetch failed for ${symbol}`);
}

// Concurrency-limited map.
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: limit }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = { ok: true, value: await fn(items[idx], idx) }; }
      catch (e) { out[idx] = { ok: false, error: String(e?.message || e) }; }
    }
  });
  await Promise.all(workers);
  return out;
}

// FRED series via fredgraph.csv (no key). Returns [{date, value}] sorted.
export async function fetchFredCsv(series) {
  const key = process.env.FRED_API_KEY;
  if (key) {
    try {
      const j = await fetchJson(`https://api.stlouisfed.org/fred/series/observations?series_id=${series}&api_key=${key}&file_type=json&sort_order=asc&observation_start=2024-01-01`);
      return (j.observations || []).filter((o) => o.value !== ".").map((o) => ({ date: o.date, value: parseFloat(o.value) }));
    } catch { /* fall through to CSV */ }
  }
  const txt = await fetchText(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${series}`);
  const rows = [];
  for (const line of txt.split("\n").slice(1)) {
    const [date, value] = line.trim().split(",");
    if (date && value && value !== ".") rows.push({ date, value: parseFloat(value) });
  }
  return rows;
}

export function latestBefore(rows, dateISO) {
  let out = null;
  for (const r of rows) if (r.date <= dateISO) out = r; else break;
  return out;
}

// Macro inputs from FRED series, as of the given data date (YYYY-MM-DD).
// UNRATE (unemployment %), PAYEMS (payrolls, thousands), CPIAUCSL (CPI
// index), DGS10 / DGS2 (Treasury yields %).
export async function fetchMacroInputs(dataDate) {
  const [unrate, payems, cpi, dgs10, dgs2] = await Promise.all([
    fetchFredCsv("UNRATE"), fetchFredCsv("PAYEMS"), fetchFredCsv("CPIAUCSL"),
    fetchFredCsv("DGS10"), fetchFredCsv("DGS2"),
  ]);
  const un = latestBefore(unrate, dataDate);
  const un3m = latestBefore(unrate, shiftMonth(dataDate, -3));
  const pay = latestBefore(payems, dataDate);
  const payPrev = payems[payems.indexOf(pay) - 1];
  const cpiNow = latestBefore(cpi, dataDate);
  const cpiPrev = cpi[cpi.indexOf(cpiNow) - 1];
  const cpiYearAgo = latestBefore(cpi, shiftMonth(dataDate, -12));
  const y10 = latestBefore(dgs10, dataDate);
  const y10_20d = dgs10[dgs10.indexOf(y10) - 20];
  const y2 = latestBefore(dgs2, dataDate);
  return {
    unemp: un?.value ?? null,
    unempChg3m: un && un3m ? +(un.value - un3m.value).toFixed(2) : null,
    nfpChangeK: pay && payPrev ? Math.round(pay.value - payPrev.value) : null,
    nfpExpectedK: null, // no free consensus feed; refresh log records it as unknown
    cpiYoy: cpiNow && cpiYearAgo ? +(((cpiNow.value / cpiYearAgo.value) - 1) * 100).toFixed(2) : null,
    cpiMom: cpiNow && cpiPrev ? +(((cpiNow.value / cpiPrev.value) - 1) * 100).toFixed(2) : null,
    tnx: y10?.value ?? null,
    tnxChg20pp: y10 && y10_20d ? +(y10.value - y10_20d.value).toFixed(2) : null,
    spread10y2y: y10 && y2 ? +(y10.value - y2.value).toFixed(2) : null,
  };
}

// Official BLS fallback when the VPS cannot reach FRED. Monthly series are
// seasonally adjusted: unemployment %, nonfarm payrolls (thousands), CPI-U.
export async function fetchBlsMacroInputs(dataDate) {
  const series = await Promise.all(["LNS14000000", "CES0000000001", "CUSR0000SA0"].map(async (id) => {
    const j = await fetchJson(`https://api.bls.gov/publicAPI/v2/timeseries/data/${id}`);
    if (j.status !== "REQUEST_SUCCEEDED") throw new Error(`BLS ${id}: ${j.status}`);
    return (j.Results?.series?.[0]?.data || [])
      .filter((r) => /^M\d{2}$/.test(r.period) && Number.isFinite(Number(r.value)))
      .map((r) => ({ date: `${r.year}-${r.period.slice(1)}-28`, value: Number(r.value) }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }));
  const [unrate, payems, cpi] = series;
  const un = latestBefore(unrate, dataDate), un3m = latestBefore(unrate, shiftMonth(dataDate, -3));
  const pay = latestBefore(payems, dataDate), payPrev = payems[payems.indexOf(pay) - 1];
  const cpiNow = latestBefore(cpi, dataDate), cpiPrev = cpi[cpi.indexOf(cpiNow) - 1];
  const cpiYearAgo = latestBefore(cpi, shiftMonth(dataDate, -12));
  return {
    unemp: un?.value ?? null,
    unempChg3m: un && un3m ? +(un.value - un3m.value).toFixed(2) : null,
    nfpChangeK: pay && payPrev ? Math.round(pay.value - payPrev.value) : null,
    nfpExpectedK: null,
    cpiYoy: cpiNow && cpiYearAgo ? +(((cpiNow.value / cpiYearAgo.value) - 1) * 100).toFixed(2) : null,
    cpiMom: cpiNow && cpiPrev ? +(((cpiNow.value / cpiPrev.value) - 1) * 100).toFixed(2) : null,
  };
}

function shiftMonth(dateISO, months) {
  const d = new Date(dateISO + "T12:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

// ---------- SEC EDGAR fundamentals ----------
// Ticker -> CIK map, cached in memory (refreshed per process start).
let cikCache = null;
export async function fetchTickerCikMap() {
  if (cikCache) return cikCache;
  // www.sec.gov blocks the production VPS, while data.sec.gov is reachable.
  // The tracked universe has a checked CIK map bundled with each release.
  cikCache = bundledCikMap;
  return cikCache;
}

function pickConceptValue(data, form /* "10-K" | "10-Q" */) {
  const units = data?.units;
  if (!units) return null;
  const usd = units["USD"] || units["USD/shares"] || Object.values(units)[0];
  if (!usd) return null;
  const rows = usd.filter((r) => r.form === form && r.val != null);
  if (!rows.length) return null;
  rows.sort((a, b) => (a.end < b.end ? 1 : -1));
  return { value: rows[0].val, end: rows[0].end, filed: rows[0].filed, form };
}

// Latest annual (10-K) value for a concept; falls back to 10-Q when a filer
// has no 10-K yet (e.g. a new listing's parent). Returns null on any failure.
export async function fetchEdgarConcept(cik, concept) {
  try {
    await secGovThrottle();
    const j = await fetchJson(`https://data.sec.gov/api/xbrl/companyconcept/CIK${cik}/us-gaap/${concept}.json`, { Accept: "application/json", Host: "data.sec.gov" });
    return pickConceptValue(j, "10-K") || pickConceptValue(j, "10-Q");
  } catch { return null; }
}

// All annual (10-K) values for a concept, newest first — used for YoY growth.
export async function fetchEdgarConceptAnnual(cik, concept) {
  try {
    await secGovThrottle();
    const j = await fetchJson(`https://data.sec.gov/api/xbrl/companyconcept/CIK${cik}/us-gaap/${concept}.json`, { Accept: "application/json", Host: "data.sec.gov" });
    const units = j?.units || {};
    const usd = units["USD"] || Object.values(units)[0];
    if (!usd) return [];
    const rows = usd.filter((r) => r.form === "10-K" && r.val != null && r.start && r.end && (new Date(r.end) - new Date(r.start)) > 300 * 86400000);
    // The same fiscal period is restated in later 10-Ks with a different fy.
    const byEnd = new Map();
    for (const r of rows) if (!byEnd.has(r.end) || r.filed > byEnd.get(r.end).filed) byEnd.set(r.end, r);
    return [...byEnd.values()].sort((a, b) => b.end.localeCompare(a.end));
  } catch { return []; }
}

export function computeTtmEps(rows) {
  const valid = rows.filter((r) => ["10-K", "10-Q"].includes(r.form) && r.start && r.end && Number.isFinite(r.val));
  const annual = valid.filter((r) => r.form === "10-K" && r.fp === "FY" && (new Date(r.end) - new Date(r.start)) > 300 * 86400000)
    .sort((a, b) => b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed))[0];
  if (!annual) return null;
  const later = valid.filter((r) => r.form === "10-Q" && r.start > annual.start && Math.abs(new Date(r.start) - new Date(annual.end)) < 10 * 86400000 && r.end > annual.end)
    .sort((a, b) => b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed))[0];
  if (!later) return annual.val;
  const prior = valid.filter((r) => r.form === "10-Q" && r.start === annual.start && r.fp === later.fp)
    .sort((a, b) => b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed))[0];
  return prior ? annual.val + later.val - prior.val : null;
}

export async function fetchEdgarTtmEps(cik) {
  try {
    await secGovThrottle();
    const j = await fetchJson(`https://data.sec.gov/api/xbrl/companyconcept/CIK${cik}/us-gaap/EarningsPerShareDiluted.json`, { Accept: "application/json", Host: "data.sec.gov" });
    return computeTtmEps(j?.units?.["USD/shares"] || []);
  } catch { return null; }
}

// Fundamentals for one ticker: { revGrowth, netMargin, roe, pe, epsTtm }.
// Revenue growth = latest annual revenue vs prior annual revenue.
// Diluted EPS TTM comes from SEC XBRL; PE is computed from the latest close
// during refresh. Yahoo quote is retained as a fallback for other callers.
export async function fetchFundamentals(ticker, cikMap, yahooQuote) {
  const cik = cikMap?.[ticker];
  const out = { revGrowth: null, netMargin: null, roe: null, pe: null, epsTtm: null };
  if (yahooQuote) {
    if (yahooQuote.trailingPE) out.pe = +yahooQuote.trailingPE.toFixed(1);
    if (yahooQuote.trailingEps) out.epsTtm = +yahooQuote.trailingEps.toFixed(2);
  }
  if (!cik) return out;
  try {
    const [contractRev, legacyRev, ni, eq, eps] = await Promise.all([
      fetchEdgarConceptAnnual(cik, "RevenueFromContractWithCustomerExcludingAssessedTax"),
      fetchEdgarConceptAnnual(cik, "Revenues"),
      fetchEdgarConcept(cik, "NetIncomeLoss"),
      fetchEdgarConcept(cik, "StockholdersEquity"),
      fetchEdgarTtmEps(cik),
    ]);
    let revAnnual = contractRev[0]?.end >= (legacyRev[0]?.end || "") ? contractRev : legacyRev;
    if (!revAnnual.length) {
      for (const concept of ["RevenueFromContractWithCustomerIncludingAssessedTax", "RevenuesNetOfInterestExpense"]) {
        revAnnual = await fetchEdgarConceptAnnual(cik, concept);
        if (revAnnual.length) break;
      }
    }
    if (eps != null) out.epsTtm = +eps.toFixed(2);
    const rev = revAnnual[0] || null;
    // Revenue growth: latest 10-K revenue vs the prior fiscal year.
    // Falls back to Yahoo's revenueGrowth only when EDGAR has < 2 years.
    if (revAnnual.length >= 2 && revAnnual[1].val) {
      out.revGrowth = +(((revAnnual[0].val / revAnnual[1].val) - 1) * 100).toFixed(1);
    } else if (yahooQuote?.revenueGrowth != null) {
      out.revGrowth = +(yahooQuote.revenueGrowth * 100).toFixed(1);
    }
    if (ni && rev?.val) out.netMargin = +((ni.value / rev.val) * 100).toFixed(1);
    if (ni && eq && eq.value) out.roe = +((ni.value / eq.value) * 100).toFixed(1);
  } catch { /* soft fail — blanks shown as — */ }
  return out;
}

// Yahoo quote (quoteSummary subset via v7 quote) for PE / EPS / growth.
export async function fetchYahooQuote(symbol) {
  try {
    const j = await fetchJson(`https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(symbol)}`);
    return j?.quoteResponse?.result?.[0] || null;
  } catch { return null; }
}
