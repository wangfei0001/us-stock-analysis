import { createHash } from "node:crypto";

const OPENAI_URL = "https://api.openai.com/v1/chat/completions";

export async function generateAiAnalysis(snapshot, log = console, cacheFile = null) {
  const top = (snapshot.stocks || []).slice(0, 8).map((s) => ({
    ticker: s.ticker, name: s.nameCn, score: s.scoreTotal, rating: s.rating,
    price: s.price, change: s.chgPct, sector: s.sector,
  }));
  const payload = {
    dataDate: snapshot.dataDate, riskScore: snapshot.riskScore, level: snapshot.level,
    positionCap: snapshot.positionCap, components: snapshot.components,
    market: snapshot.inputs, topStocks: top,
  };
  const inputHash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  if (cacheFile) {
    try {
      const fs = await import("node:fs/promises");
      const cached = JSON.parse(await fs.readFile(cacheFile, "utf8"));
      if (cached?.inputHash === inputHash) return cached;
    } catch { /* cache miss */ }
  }
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(OPENAI_URL, {
      method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: process.env.OPENAI_MODEL || "gpt-4o-mini", temperature: 0.2, response_format: { type: "json_object" },
        messages: [
          { role: "system", content: "你是专业但谨慎的美股研究助理。只能根据输入数据总结，不得编造新闻或事实。用简体中文输出 JSON：{headline:string, summary:string, outlook:string, risks:string[], actions:string[], watchlist:string[] }。明确这是研究参考，不是投资建议。" },
          { role: "user", content: `请分析以下最新快照，给普通投资者能看懂的结论：\n${JSON.stringify(payload)}` },
        ], max_tokens: 900 }),
    });
    if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}`);
    const body = await res.json();
    const text = body?.choices?.[0]?.message?.content;
    if (!text) throw new Error("empty AI response");
    const parsed = JSON.parse(text.replace(/^```json\s*|\s*```$/g, ""));
    const result = { ...parsed, model: process.env.OPENAI_MODEL || "gpt-4o-mini", generatedAt: new Date().toISOString(), dataDate: snapshot.dataDate, inputHash };
    if (cacheFile) {
      const fs = await import("node:fs/promises");
      await fs.mkdir(new URL(".", `file://${cacheFile}`).pathname, { recursive: true }).catch(() => {});
      await fs.writeFile(cacheFile, JSON.stringify(result, null, 1));
    }
    return result;
  } catch (e) {
    log.log(`[ai] analysis unavailable: ${e.message}`);
    return null;
  } finally { clearTimeout(timer); }
}
