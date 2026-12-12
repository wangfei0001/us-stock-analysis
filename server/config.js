// Model C 保守防御型 — locked design (chosen by Jacky 2026-12-05).
// These numbers are the spec. Change them only with Jacky's approval.

export const MODEL = {
  // Macro risk weights (must sum to 100)
  macroWeights: { policy: 35, jobs: 25, inflation: 15, sentiment: 15, geo: 10 },
  // Stock score weights (must sum to 100)
  stockWeights: { fundamentals: 30, technicals: 25, macroFit: 25, valuation: 10, flow: 10 },
  // Risk bands (score -> level)
  bands: [
    { level: "R1", min: 0, max: 20, cap: "70–90%" },
    { level: "R2", min: 21, max: 40, cap: "50–70%" },
    { level: "R3", min: 41, max: 54, cap: "15–25%" },
    { level: "R4", min: 55, max: 80, cap: "5–15%" },
    { level: "R5", min: 81, max: 100, cap: "0–5%" },
  ],
  singleStockCapPct: 10,
  // R4+ : no strong buy / 买入 — watch only.
  noBuyAtLevels: ["R4", "R5"],
  // Stock rating thresholds on the 0-100 total score.
  // Calibrated from the verified 2026-12-04 snapshot: its 45 买入 are
  // exactly the 45 stocks with total >= 65, and its 12 回避 are exactly
  // the 12 with total < 50. So buy = 65, watch = 50 (not 70/55).
  ratingThresholds: { buy: 65, watch: 50 },
  // ANT / any new listing: needs >= 16 trading days of history to be scored.
  minTradingDays: 16,
};

// Position % assigned to each 买入 stock at each risk level.
// R3 matches the verified 2026-12-04 snapshot (2.5% per 买入 stock).
export const POSITION_PER_BUY = { R1: 5, R2: 4, R3: 2.5, R4: 0, R5: 0 };

// Economic calendar. Dates/times are US Eastern (ET) as published by the
// Fed / BLS. `protects: true` means the event triggers the 2-day event
// protection (auto-downgrade one level). Update this list when the Fed/BLS
// publish new schedules — it is config, not fetched data, because there is
// no free, reliable machine-readable calendar feed for all three series.
// Verified against Fed/BLS calendars on 2026-12-05.
export const CALENDAR = [
  { date: "2026-12-04", name: "非农就业报告（11月）", type: "NFP", timeEt: "08:30", protects: true },
  { date: "2026-12-09", name: "FOMC 利率决议（含点阵图）", type: "FOMC", timeEt: "14:00", protects: true },
  { date: "2026-12-10", name: "CPI 通胀（11月）", type: "CPI", timeEt: "08:30", protects: true },
  { date: "2026-12-15", name: "PPI（11月）", type: "PPI", timeEt: "08:30", protects: false },
  { date: "2026-12-16", name: "零售销售（11月）", type: "零售销售", timeEt: "08:30", protects: false },
  { date: "2026-12-23", name: "PCE 物价 + GDP 三读", type: "PCE/GDP", timeEt: "08:30", protects: false },
  { date: "2026-12-30", name: "FOMC 会议纪要（12月会议）", type: "FOMC", timeEt: "14:00", protects: false },
  { date: "2027-01-08", name: "非农就业报告（12月）", type: "NFP", timeEt: "08:30", protects: true },
  { date: "2027-01-13", name: "CPI 通胀（12月）", type: "CPI", timeEt: "08:30", protects: true },
  { date: "2027-01-27", name: "FOMC 利率决议", type: "FOMC", timeEt: "14:00", protects: true },
  { date: "2027-01-28", name: "FOMC 利率决议（第二天）", type: "FOMC", timeEt: "14:00", protects: false },
];

// Sector defensiveness (0-100) used for macro-fit scoring: under a
// high-rate / high-policy-risk regime, defensive sectors score higher.
export const SECTOR_DEFENSIVENESS = {
  "公用事业": 90, "日用消费": 88, "饮料": 86, "食品": 86, "医药 / 消费": 85,
  "制药": 82, "医疗器械": 80, "医疗保险": 80, "生物科技": 72, "生命科学": 78,
  "电信": 75, "烟草": 78, "餐饮": 65, "零售": 68, "折扣零售": 72, "家居零售": 62,
  "支付": 70, "银行": 55, "券商": 50, "资产管理": 52, "银行 / 投行": 52,
  "银行 / 财富": 52, "支付 / 信贷": 65, "保险": 70, "酒店": 45, "娱乐": 48,
  "在线旅游": 45, "物流": 55, "铁路": 60, "航空制造": 45, "军工": 70,
  "工业": 58, "工业机械": 55, "工业气体": 62, "电气设备": 58, "涂料": 55,
  "农业机械": 50, "能源": 55, "油服": 50, "黄金矿业": 65, "矿业": 55,
  "消费电子": 45, "软件 / 云 / AI": 42, "软件": 45, "软件 / SaaS": 42,
  "软件 / 咨询": 48, "互联网 / AI": 40, "社交 / AI": 40, "电商 / 云": 45,
  "流媒体": 45, "半导体": 35, "半导体 / AI": 35, "半导体设备": 38,
  "存储芯片": 35, "网络安全": 45, "AI软件": 40, "EDA软件": 45, "IT服务": 55,
  "网络设备": 50, "电信 / 媒体": 60, "通信REIT": 65, "仓储REIT": 62,
  "数据中心REIT": 55, "医疗零售": 68, "服饰": 45, "电动车 / AI": 30,
  "AI / 新上市": 30,
};

export const LEVELS = ["R1", "R2", "R3", "R4", "R5"];

export function levelForScore(score) {
  for (const b of MODEL.bands) if (score >= b.min && score <= b.max) return b;
  return MODEL.bands[MODEL.bands.length - 1];
}

export function downgradeOne(level) {
  const i = LEVELS.indexOf(level);
  return LEVELS[Math.min(i + 1, LEVELS.length - 1)];
}
