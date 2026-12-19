// us-stocks frontend — vanilla JS, fetches /api/dashboard.
let SNAP = null;
let page = 0;
const PAGE_SIZE = 20;

const $ = (id) => document.getElementById(id);
const fmt = (v, d = 2) => (v == null ? "—" : Number(v).toFixed(d));
const clamp = (v, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, v));

function levelClass(l) { return "level " + l; }

function render(snap) {
  SNAP = snap;
  const ai = snap.aiAnalysis;
  $("aiHeadline").textContent = ai?.headline || "AI 解读暂不可用";
  $("aiSummary").textContent = ai?.summary || "本次更新没有生成 AI 摘要，请查看规则评分与原始数据。";
  $("aiOutlook").textContent = ai?.outlook || "—";
  const list = (id, values) => $(id).innerHTML = (values?.length ? values : ["—"]).map((x) => `<li>${x}</li>`).join("");
  list("aiRisks", ai?.risks); list("aiActions", ai?.actions);
  $("aiMeta").textContent = ai ? `AI 模型 ${ai.model} · 生成于 ${new Date(ai.generatedAt).toLocaleString("zh-CN", { timeZone: "Australia/Sydney" })}（悉尼）· 基于数据日 ${ai.dataDate} · 仅供研究参考，不构成投资、交易或收益保证。` : "AI 摘要暂不可用；规则评分仍可正常查看。";
  $("snapshotLine").textContent =
    `数据日 ${snap.dataDate} · ${snap.fetchedAt ? "抓取于 " + new Date(snap.fetchedAt).toLocaleString("zh-CN", { timeZone: "Australia/Sydney" }) + "（悉尼）" : ""} · 行情成功 ${snap.stocksOk} 只${snap.stocksFailed ? ` · ${snap.stocksFailed} 只抓取失败已沿用上次` : ""} · 来源 ${snap.source || "daily refresh"}`;
  $("riskScore").textContent = snap.riskScore;
  const lv = $("riskLevel");
  lv.textContent = snap.level;
  lv.className = levelClass(snap.level);
  $("positionCap").textContent = "模型参考仓位区间 " + snap.positionCap;
  $("gaugeMarker").style.left = snap.riskScore + "%";
  $("rawLevelLine").textContent = snap.rawLevel !== snap.level
    ? `原始等级 ${snap.rawLevel}，事件保护生效后降为 ${snap.level}。`
    : `原始等级 ${snap.rawLevel}，无事件保护。`;
  $("disciplineLevel").textContent = snap.level;
  $("disciplineCap").textContent = snap.positionCap;

  const pb = $("protectionBanner");
  if (snap.protectionNote) {
    pb.innerHTML = `<div class="warn"><b>事件保护生效中：</b>${snap.protectionNote}</div>`;
  } else pb.innerHTML = "";

  $("components").innerHTML = snap.components.map((c) => `
    <div style="margin:8px 0">
      <div style="display:flex;justify-content:space-between"><span>${c.label} <span class="sub">权重 ${c.weight}%</span></span><b class="mono">${c.score}</b></div>
      <div class="bar"><i style="width:${c.score}%"></i></div>
      <div class="sub">${c.detail}</div>
    </div>`).join("");

  const inp = snap.inputs || {};
  const kv = [
    ["标普 500", inp.spx?.close, (inp.spx?.chgPct != null ? (inp.spx.chgPct >= 0 ? "+" : "") + inp.spx.chgPct + "%" : "—")],
    ["纳斯达克", inp.ixic?.close, (inp.ixic?.chgPct != null ? (inp.ixic.chgPct >= 0 ? "+" : "") + inp.ixic.chgPct + "%" : "—")],
    ["道琼斯", inp.dji?.close, (inp.dji?.chgPct != null ? (inp.dji.chgPct >= 0 ? "+" : "") + inp.dji.chgPct + "%" : "—")],
    ["VIX", inp.vix, "恐慌指数"],
    ["10 年期美债", inp.tnx != null ? inp.tnx.toFixed(2) + "%" : "—", ""],
    ["失业率", inp.macro?.unemp?.value != null ? inp.macro.unemp.value + "%" : "—", ""],
    ["非农", inp.macro?.nfp?.changeK != null ? (inp.macro.nfp.changeK >= 0 ? "+" : "") + inp.macro.nfp.changeK + "k" : "—", ""],
    ["CPI 同比", inp.macro?.cpi?.yoy != null ? inp.macro.cpi.yoy + "%" : "—", ""],
  ];
  $("marketKv").innerHTML = kv.map(([k, v, d]) =>
    `<div><div class="k">${k}</div><div class="v mono">${v ?? "—"}</div><div class="d">${d}</div></div>`).join("");

  // Calendar with ET -> AEDT conversion.
  const tzAedt = (date, timeEt) => {
    // ET time on `date` -> Sydney time. ET offset is -5 (EST) in Dec.
    const [h, m] = timeEt.split(":").map(Number);
    const utc = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h + 5, m);
    return new Date(utc).toLocaleString("zh-CN", { timeZone: "Australia/Sydney", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  };
  $("calendarBody").innerHTML = (snap.calendar || []).map((e) => `
    <tr><td>${e.date}</td><td>${e.name}</td><td>${e.timeEt} ET</td><td>${tzAedt(e.date, e.timeEt)}</td>
    <td>${e.protects ? "前 2 天降一档" : "—"}</td></tr>`).join("");

  // Excluded (e.g. ANT) note.
  const ex = snap.excluded || [];
  if (ex.length) {
    $("listCount").textContent = `共 ${snap.stocks.length} 只已评分 · ${ex.map((e) => e.ticker + "（" + e.reason + "）").join("；")}暂未纳入`;
  } else {
    $("listCount").textContent = `共 ${snap.stocks.length} 只`;
  }

  renderStocks();
  initStress(snap);
}

function filteredStocks() {
  const q = $("search").value.trim().toLowerCase();
  const f = $("filterRating").value;
  const sort = $("sortBy").value;
  let list = (SNAP.stocks || []).filter((s) =>
    (!f || s.rating === f) &&
    (!q || s.ticker.toLowerCase().includes(q) || (s.nameCn || "").includes(q) || (s.sector || "").includes(q)));
  if (sort === "score") list.sort((a, b) => (b.scoreTotal ?? -1) - (a.scoreTotal ?? -1));
  if (sort === "price") list.sort((a, b) => b.price - a.price);
  if (sort === "chg") list.sort((a, b) => (b.chgPct ?? -99) - (a.chgPct ?? -99));
  if (sort === "ticker") list.sort((a, b) => a.ticker.localeCompare(b.ticker));
  return list;
}

function renderStocks() {
  const list = filteredStocks();
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  page = Math.min(page, pages - 1);
  const rows = list.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
  $("stockBody").innerHTML = rows.map((s) => `
    <tr class="clickable" data-t="${s.ticker}">
      <td><b>${s.ticker}</b></td><td>${s.nameCn || ""}</td><td>${s.sector || ""}</td>
      <td class="num mono">${fmt(s.price)}</td>
      <td class="num mono ${s.chgPct >= 0 ? "up" : "down"}">${s.chgPct != null ? (s.chgPct >= 0 ? "+" : "") + s.chgPct + "%" : "—"}</td>
      <td class="num mono">${s.scoreTotal ?? "—"}</td>
      <td><span class="tag ${s.rating === "买入" ? "buy" : s.rating === "观察" ? "watch" : "avoid"}">${s.rating}</span></td>
      <td class="num mono">${s.buyLow != null ? fmt(s.buyLow) + "–" + fmt(s.buyHigh) : "—"}</td>
      <td class="num mono">${fmt(s.stopLoss)}</td>
      <td class="num mono">${fmt(s.target)}</td>
    </tr>`).join("") || `<tr><td colspan="10">没有符合条件的股票</td></tr>`;
  $("pageInfo").textContent = `第 ${page + 1} / ${pages} 页 · 共 ${list.length} 只`;
  document.querySelectorAll("#stockBody tr.clickable").forEach((tr) =>
    tr.addEventListener("click", () => showDetail(tr.dataset.t)));
}

let detailRequest = 0;
async function showDetail(ticker) {
  const request = ++detailRequest;
  const s = (SNAP.stocks || []).find((x) => x.ticker === ticker);
  if (!s) return;
  const f = s.fundamentals || {};
  const p = s.parts || {};
  const rr = s.riskReward != null ? "1:" + s.riskReward : "—";
  const extreme = s.riskReward != null && s.riskReward > 5 ? "（风险回报比极高，通常是因为止损很贴近买入区，请谨慎看待）" : "";
  $("stockDetail").innerHTML = `
    <div class="panel" style="background:var(--panel2)">
      <h3 style="margin-top:0">${s.ticker} ${s.nameCn || ""} · ${s.sector || ""} · 评分 ${s.scoreTotal ?? "—"} · <span class="tag ${s.rating === "买入" ? "buy" : s.rating === "观察" ? "watch" : "avoid"}">${s.rating}</span></h3>
      <div class="detail-grid">
        <div><div class="k">价格 / 涨跌</div><div class="mono">${fmt(s.price)} / ${s.chgPct != null ? (s.chgPct >= 0 ? "+" : "") + s.chgPct + "%" : "—"}</div></div>
        <div><div class="k">MA20 / MA50 / MA200</div><div class="mono">${fmt(s.ma20)} / ${fmt(s.ma50)} / ${fmt(s.ma200)}</div></div>
        <div><div class="k">RSI / ATR</div><div class="mono">${fmt(s.rsi, 1)} / ${fmt(s.atr)}</div></div>
        <div><div class="k">52 周高 / 低</div><div class="mono">${fmt(s.hi52)} / ${fmt(s.lo52)}</div></div>
        <div><div class="k">买入区 / 止损 / 目标</div><div class="mono">${s.buyLow != null ? fmt(s.buyLow) + "–" + fmt(s.buyHigh) : "—"} / ${fmt(s.stopLoss)} / ${fmt(s.target)}</div></div>
        <div><div class="k">风险回报比</div><div class="mono">${rr}${extreme}</div></div>
        <div><div class="k">建议仓位</div><div class="mono">${s.positionPct ? s.positionPct + "%" : "—（当前等级下不建仓）"}</div></div>
        <div><div class="k">基本面：营收增速 / 净利率 / ROE</div><div class="mono">${fmt(f.revGrowth, 1)}% / ${fmt(f.netMargin, 1)}% / ${fmt(f.roe, 1)}%</div></div>
        <div><div class="k">估值：PE（收盘价估算） / EPS（近12个月）</div><div class="mono" id="stockValuation">${fmt(f.pe, 1)} / ${fmt(f.epsTtm)}</div></div>
      </div>
      <h3>五项分项分</h3>
      <div class="detail-grid">
        <div><div class="k">基本面 30%</div><div class="mono">${p.fundamentals ?? "—"}</div></div>
        <div><div class="k">技术面 25%</div><div class="mono">${p.technicals ?? "—"}</div></div>
        <div><div class="k">宏观适配度 25%</div><div class="mono">${p.macroFit ?? "—"}</div></div>
        <div><div class="k">估值 10%</div><div class="mono">${p.valuation ?? "—"}</div></div>
        <div><div class="k">资金情绪 10%</div><div class="mono">${p.flow ?? "—"}</div></div>
      </div>
      ${s.note ? `<div class="sub" style="margin-top:8px">备注：${s.note}</div>` : ""}
      <div class="research-grid">
        <section><h3>近 90 个交易日 K 线</h3><div id="stockChart" class="research-loading">加载行情中…</div></section>
        <section><h3>近期消息</h3><div id="stockNews" class="research-loading">加载消息中…</div><h3>SEC 公司报告与公告</h3><div id="stockFilings" class="research-loading">加载文件中…</div></section>
      </div>
      <div id="researchMeta" class="sub"></div>
    </div>`;
  $("stockDetail").scrollIntoView({ behavior: "smooth", block: "nearest" });
  try {
    const response = await fetch(`/api/stocks/${encodeURIComponent(ticker)}`);
    if (!response.ok) throw new Error("研究资料暂不可用");
    const { research: data } = await response.json();
    if (request !== detailRequest) return;
    if (data.epsTtm != null) $("stockValuation").textContent = `${fmt(data.pe, 1)} / ${fmt(data.epsTtm)}`;
    const candles = data.candles || [];
    if (candles.length) {
      const lo = Math.min(...candles.map((c) => c.low)), hi = Math.max(...candles.map((c) => c.high));
      const y = (v) => 176 - (v - lo) / (hi - lo || 1) * 156;
      const w = 720 / candles.length;
      $("stockChart").innerHTML = `<svg viewBox="0 0 740 200" role="img" aria-label="${ticker} 日 K 线，${candles[0].date} 至 ${candles.at(-1).date}">${candles.map((c, i) => {
        const x = 10 + i * w + w / 2, up = c.close >= (c.open ?? c.close), color = up ? "#34c77b" : "#e5484d";
        return `<line x1="${x}" y1="${y(c.high)}" x2="${x}" y2="${y(c.low)}" stroke="${color}"/><rect x="${x - Math.max(2,w*.3)}" y="${Math.min(y(c.open ?? c.close),y(c.close))}" width="${Math.max(4,w*.6)}" height="${Math.max(1,Math.abs(y(c.open ?? c.close)-y(c.close)))}" fill="${color}"/>`;
      }).join("")}</svg><div class="sub">${candles[0].date} — ${candles.at(-1).date} · Yahoo Finance 日线 · 美元 · 非盘中实时</div>`;
    } else $("stockChart").textContent = "K 线暂不可用";
    const safe = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]);
    const safeUrl = (v) => /^https:\/\//.test(v) ? safe(v) : "#";
    $("stockNews").innerHTML = data.news?.length ? data.news.map((n) => `<div class="research-item"><a href="${safeUrl(n.url)}" target="_blank" rel="noopener noreferrer">${safe(n.title)}</a><div class="sub">${safe(n.publisher)} · ${n.published ? new Date(n.published * 1000).toLocaleDateString("zh-CN") : ""} · 原文</div></div>`).join("") : "暂无可用的近期消息";
    $("stockFilings").innerHTML = data.filings?.length ? data.filings.map((f) => `<div class="research-item"><a href="https://www.sec.gov/Archives/edgar/data/${f.cik}/${safe(f.accession.replace(/-/g,""))}/${safe(f.document)}" target="_blank" rel="noopener noreferrer">${safe(f.form)} · ${safe(f.date)}</a></div>`).join("") : "暂无可用的 SEC 文件";
    $("researchMeta").textContent = `研究资料抓取于 ${new Date(data.fetchedAt).toLocaleString("zh-CN")}；消息为原文链接，报告为 SEC 原始文件。`;
  } catch { if (request === detailRequest && $("stockChart")) $("stockChart").textContent = "研究资料加载失败，请稍后重试"; }
}

// Stress test: same component formulas as server/scoring.js, applied to
// slider values over the current snapshot's other inputs.
function initStress(snap) {
  const inp = snap.inputs || {};
  const calc = () => {
    const vix = +$("stVix").value, tnx = +$("stTnx").value, nfp = +$("stNfp").value;
    $("stVixV").textContent = vix.toFixed(2);
    $("stTnxV").textContent = tnx.toFixed(2);
    $("stNfpV").textContent = (nfp >= 0 ? "+" : "") + nfp + "k";
    const policy = clamp(44 + (tnx - 4) * 20 + (inp.tnxChg20pp || 0) * 30 - (inp.spread10y2y || 0) * 10);
    const jobs = clamp(21 + (4.5 - (inp.macro?.unemp?.value ?? 4)) * 10 - (inp.nfpExpectedK == null ? 0 : nfp - inp.nfpExpectedK) * 0.1 + (inp.macro?.unemp?.chg3m || 0) * 20);
    const inflation = clamp(((inp.macro?.cpi?.yoy ?? 3.9) - 2) * 15 + (inp.macro?.cpi?.mom || 0) * 5);
    const sentiment = clamp((vix - 15) * 5 + Math.max(0, -(inp.spx?.chg5 || 0)) * 8 + Math.max(0, 60 - (inp.breadthAbove200 ?? 50)) * 1.5 + Math.max(0, -(inp.spx?.ret3m || 0)) * 0.5);
    const geo = clamp(28 + (inp.oilChg20 || 0) + (inp.goldChg20 || 0));
    const score = Math.round((policy * 0.35 + jobs * 0.25 + inflation * 0.15 + sentiment * 0.15 + geo * 0.10) * 10) / 10;
    const level = score <= 20 ? "R1" : score <= 40 ? "R2" : score <= 54 ? "R3" : score <= 80 ? "R4" : "R5";
    const cap = { R1: "70–90%", R2: "50–70%", R3: "15–25%", R4: "5–15%", R5: "0–5%" }[level];
    $("stressScore").textContent = score;
    $("stressLevel").textContent = level;
    $("stressCap").textContent = cap;
  };
  ["stVix", "stTnx", "stNfp"].forEach((id) => $(id).addEventListener("input", calc));
  $("stVix").value = inp.vix ?? 21.67;
  $("stTnx").value = inp.tnx ?? 5.02;
  $("stNfp").value = inp.macro?.nfp?.changeK ?? -6;
  calc();
}

async function load() {
  try {
    const r = await fetch("/api/dashboard");
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || "no snapshot");
    render(j.snapshot);
    if (j.snapshotAgeDays != null && j.snapshotAgeDays > 3) {
      $("snapshotLine").textContent += ` · ⚠ 数据已超过 ${Math.floor(j.snapshotAgeDays)} 天未更新`;
    }
    $("historyLine").textContent = (j.history || []).map((h) => `${h.dataDate}: ${h.riskScore} (${h.level})`).join("  ·  ") || "暂无历史";
  } catch (e) {
    $("snapshotLine").textContent = "加载失败：" + e.message + "（请确认服务器在运行）";
  }
}

$("search").addEventListener("input", () => { page = 0; renderStocks(); });
$("filterRating").addEventListener("change", () => { page = 0; renderStocks(); });
$("sortBy").addEventListener("change", () => { page = 0; renderStocks(); });
$("prevPage").addEventListener("click", () => { if (page > 0) { page--; renderStocks(); } });
$("nextPage").addEventListener("click", () => { page++; renderStocks(); });

$("refreshBtn").addEventListener("click", async () => {
  const btn = $("refreshBtn");
  btn.disabled = true;
  $("refreshStatus").textContent = "刷新中…（抓取 114 只行情，约需 1–3 分钟）";
  try {
    const r = await fetch("/api/refresh", { method: "POST" });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || "刷新失败");
    render(j.snapshot);
    $("refreshStatus").textContent = `已更新到 ${j.snapshot.dataDate}`;
  } catch (e) {
    $("refreshStatus").textContent = "刷新失败：" + e.message + "（已保留上一次快照）";
  } finally { btn.disabled = false; }
});

load();
