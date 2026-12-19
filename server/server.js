// us-stocks server — Node built-ins only, zero npm dependencies.
// Serves the frontend + JSON API, runs the daily refresh in-process at
// ~08:00 Australia/Sydney, and exposes POST /api/refresh for the manual
// refresh button (rate-limited: once per 30 minutes).
//
// Env:
//   PORT            default 3000
//   DATA_DIR        default <project>/data (snapshots live here; mount a
//                   volume on this path in Coolify/Docker so snapshots
//                   survive container restarts)
//   REFRESH_ON_START  "false" = skip the boot refresh (default true — avoid
//                   serving the seed snapshot indefinitely after deployment)
//   TZ              set to Australia/Sydney in Docker/Coolify

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runRefresh, SNAP_DIR } from "./refresh.js";
import { fetchYahooHistory, fetchTickerCikMap, fetchEdgarTtmEps } from "./fetchers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const PUBLIC = path.join(ROOT, "public");
const PORT = parseInt(process.env.PORT || "3000", 10);
const detailCache = new Map();

async function stockResearch(ticker) {
  const cached = detailCache.get(ticker);
  if (cached && Date.now() - cached.at < 30 * 60_000) return cached.value;
  const [chart, news, filings, earnings] = await Promise.allSettled([
    fetchYahooHistory(ticker, "6mo", "1d"),
    fetch(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(ticker)}&newsCount=6&quotesCount=0`, { signal: AbortSignal.timeout(10000) }).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }),
    (async () => {
      const cik = (await fetchTickerCikMap())[ticker];
      if (!cik) return [];
      const r = await fetch(`https://data.sec.gov/submissions/CIK${cik}.json`, { headers: { "User-Agent": process.env.EDGAR_USER_AGENT || "us-stocks-jackywang/1.0 (contact: us-stocks.jackywang.me)" }, signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const recent = (await r.json()).filings?.recent || {};
      return (recent.form || []).map((form, i) => ({ form, date: recent.filingDate[i], accession: recent.accessionNumber[i], document: recent.primaryDocument[i], cik: Number(cik) }))
        .filter((x) => ["10-K", "10-Q", "8-K"].includes(x.form)).slice(0, 6);
    })(),
    (async () => {
      const cik = (await fetchTickerCikMap())[ticker];
      return cik ? fetchEdgarTtmEps(cik) : null;
    })(),
  ]);
  const price = readLatest()?.stocks?.find((s) => s.ticker === ticker)?.price;
  const epsTtm = earnings.status === "fulfilled" ? earnings.value : null;
  const value = {
    ticker, candles: chart.status === "fulfilled" ? chart.value.rows.slice(-90) : [],
    news: news.status === "fulfilled" ? (news.value.news || []).filter((n) => n.link && n.title).slice(0, 6).map((n) => ({ title: n.title, publisher: n.publisher, published: n.providerPublishTime, url: n.link })) : [],
    filings: filings.status === "fulfilled" ? filings.value : [],
    epsTtm, pe: epsTtm > 0 && price > 0 ? +(price / epsTtm).toFixed(1) : null,
    errors: [chart, news, filings, earnings].map((x, i) => x.status === "rejected" ? ["chart", "news", "filings", "earnings"][i] : null).filter(Boolean),
    fetchedAt: new Date().toISOString(),
  };
  detailCache.set(ticker, { at: Date.now(), value });
  return value;
}

const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml" };

function readLatest() {
  for (const f of [path.join(SNAP_DIR, "latest.json"), path.join(ROOT, "seed", "latest.json")]) {
    try { return JSON.parse(fs.readFileSync(f, "utf8")); }
    catch { /* try next */ }
  }
  return null;
}

function snapshotAgeDays(snap) {
  if (!snap?.dataDate) return null;
  return Math.max(0, (Date.now() - new Date(`${snap.dataDate}T23:59:59Z`).getTime()) / 86400000);
}

function history() {
  const out = [];
  try {
    for (const f of fs.readdirSync(SNAP_DIR).sort()) {
      if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(f)) continue;
      const s = JSON.parse(fs.readFileSync(path.join(SNAP_DIR, f), "utf8"));
      out.push({ dataDate: s.dataDate, riskScore: s.riskScore, level: s.level });
    }
  } catch { /* no snapshots yet */ }
  if (!out.length) {
    const s = readLatest();
    if (s) out.push({ dataDate: s.dataDate, riskScore: s.riskScore, level: s.level });
  }
  return out;
}

let lastManualRefresh = 0;
let refreshRunning = null;

async function doRefresh(trigger) {
  if (refreshRunning) return refreshRunning;
  refreshRunning = runRefresh({ log: console })
    .catch((e) => { console.error(`[refresh:${trigger}] failed:`, e.message); return null; })
    .finally(() => { refreshRunning = null; });
  return refreshRunning;
}

// Sydney wall-clock offset from UTC at a given instant (DST-aware via Intl).
function sydneyOffsetMs(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Australia/Sydney",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]));
  return Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute, values.second) - date.getTime();
}

// Next 08:00 Australia/Sydney as an absolute instant.
function msUntilNext0800Sydney() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Australia/Sydney",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]));
  let y = values.year, m = values.month - 1, d = values.day;
  if (values.hour >= 8) d += 1; // today's 08:00 already passed
  // Sydney 08:00 on (y,m,d): UTC instant = 08:00 UTC minus the offset that
  // applies at that instant. Iterate twice so a DST change overnight lands.
  let target = Date.UTC(y, m, d, 8, 0, 0) - sydneyOffsetMs(new Date(Date.UTC(y, m, d, 8, 0, 0)));
  target = Date.UTC(y, m, d, 8, 0, 0) - sydneyOffsetMs(new Date(target));
  const at = new Date(target);
  return { ms: at.getTime() - now.getTime(), at };
}

function scheduleDaily() {
  const { ms, at } = msUntilNext0800Sydney();
  console.log(`[scheduler] next daily refresh at ${at.toISOString()} (in ${Math.round(ms / 60000)} min)`);
  setTimeout(async () => {
    await doRefresh("daily");
    scheduleDaily();
  }, ms);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const send = (code, obj, type = "application/json; charset=utf-8") => {
    res.writeHead(code, { "Content-Type": type });
    res.end(typeof obj === "string" ? obj : JSON.stringify(obj));
  };

  if (url.pathname === "/api/health") return send(200, { ok: true, time: new Date().toISOString() });

  if (url.pathname === "/api/dashboard") {
    const snap = readLatest();
    if (!snap) return send(503, { ok: false, error: "no snapshot yet" });
    return send(200, { ok: true, snapshot: snap, snapshotAgeDays: snapshotAgeDays(snap), history: history() });
  }

  if (url.pathname === "/api/history") return send(200, { ok: true, history: history() });

  if (url.pathname.startsWith("/api/stocks/") && req.method === "GET") {
    const ticker = url.pathname.slice("/api/stocks/".length).toUpperCase();
    if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(ticker) || !readLatest()?.stocks?.some((s) => s.ticker === ticker)) return send(404, { ok: false, error: "股票不在当前研究列表" });
    return send(200, { ok: true, research: await stockResearch(ticker) });
  }

  if (url.pathname === "/api/refresh" && req.method === "POST") {
    if (Date.now() - lastManualRefresh < 30 * 60 * 1000 && lastManualRefresh !== 0) {
      return send(429, { ok: false, error: "手动刷新每 30 分钟只能用一次，请稍后再试" });
    }
    lastManualRefresh = Date.now();
    const snap = await doRefresh("manual");
    if (!snap) return send(502, { ok: false, error: "刷新失败，已保留上一次快照" });
    return send(200, { ok: true, snapshot: snap });
  }

  // Static frontend.
  let file = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
  file = path.normalize(file);
  if (file.includes("..")) return send(403, "forbidden", "text/plain");
  const full = path.join(PUBLIC, file);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return send(404, "not found", "text/plain");
  res.writeHead(200, { "Content-Type": MIME[path.extname(full)] || "application/octet-stream", "Cache-Control": "no-store, max-age=0" });
  fs.createReadStream(full).pipe(res);
});

server.listen(PORT, () => {
  console.log(`[server] us-stocks listening on :${PORT} (TZ=${process.env.TZ || "unset"})`);
  scheduleDaily();
  if (process.env.REFRESH_ON_START !== "false") doRefresh("startup");
});
