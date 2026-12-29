// Walk-forward strategy comparison for Daily 539.
// Every pick for draw i uses only draws[0..i-1]. The last 3000 draws are
// evaluated; the first 2000 are the selection segment and the final 1000 are
// a chronological validation segment. Candidates were explored on this
// history before, so the validation segment is diagnostic, not a pristine
// pre-registered blind test. Multiple-comparison / overfitting risk remains.
import fs from "node:fs";

const draws = JSON.parse(fs.readFileSync("data/daily539.json", "utf8")).draws
  .filter(d => Array.isArray(d.numbers) && d.numbers.length === 5)
  .sort((a, b) => a.date.localeCompare(b.date) || a.period.localeCompare(b.period));
const BASE = 5 / 39;
const TEST = 3000, START = draws.length - TEST, VALIDATION = 1000;
const VAL_START = draws.length - VALIDATION;
const NUMS = Array.from({ length: 39 }, (_, i) => i + 1);

// ---- incremental state over history draws[0..i-1] ----
const WINDOWS = [30, 60, 90, 180, 365, 730];
const freq = Object.fromEntries(WINDOWS.map(w => [w, Array(40).fill(0)]));
const lastSeen = Array(40).fill(-1);
const ewma30 = Array(40).fill(BASE), ewma90 = Array(40).fill(BASE);
const tailFreq365 = Array(10).fill(0), zoneFreq365 = Array(3).fill(0);
const tailFreq90 = Array(10).fill(0), zoneFreq90 = Array(3).fill(0);
// position-drag conditional stats: key -> {opp, hits[40]}
const dragStats = new Map();
const dragKey = (pos, trigger, lag, cal) => `${pos}|${trigger}|${lag}|${cal ? 1 : 0}`;
function dragAdd(pos, trigger, lag, cal, targetNumbers) {
  const k = dragKey(pos, trigger, lag, cal);
  let s = dragStats.get(k);
  if (!s) { s = { opp: 0, hits: Array(40).fill(0) }; dragStats.set(k, s); }
  s.opp++;
  for (const n of targetNumbers) s.hits[n]++;
}
const dateIndex = new Map(draws.map((d, i) => [d.date, i]));

function addDraw(t) {
  const d = draws[t];
  for (const w of WINDOWS) {
    for (const n of d.numbers) freq[w][n]++;
    if (t >= w) for (const n of draws[t - w].numbers) freq[w][n]--;
  }
  for (const n of d.numbers) {
    lastSeen[n] = t;
    tailFreq365[n % 10]++; zoneFreq365[n <= 13 ? 0 : n <= 26 ? 1 : 2]++;
    tailFreq90[n % 10]++; zoneFreq90[n <= 13 ? 0 : n <= 26 ? 1 : 2]++;
  }
  if (t >= 365) for (const n of draws[t - 365].numbers) { tailFreq365[n % 10]--; zoneFreq365[n <= 13 ? 0 : n <= 26 ? 1 : 2]--; }
  if (t >= 90) for (const n of draws[t - 90].numbers) { tailFreq90[n % 10]--; zoneFreq90[n <= 13 ? 0 : n <= 26 ? 1 : 2]--; }
  const a30 = 1 - Math.pow(0.5, 1 / 30), a90 = 1 - Math.pow(0.5, 1 / 90);
  for (let n = 1; n <= 39; n++) {
    const x = d.numbers.includes(n) ? 1 : 0;
    ewma30[n] += a30 * (x - ewma30[n]);
    ewma90[n] += a90 * (x - ewma90[n]);
  }
  // drag transitions where draw t is the target; sources at lag 1..5.
  // Mirror archive-prediction: only pairs with targetIndex < len-1 relative
  // to the prediction point, i.e. source i and target i+lag both strictly
  // before the latest draw. Here state is built before predicting draw i,
  // and the latest known draw is i-1, so admissible targets are <= i-2.
  // We therefore register transition for target t only when predicting
  // draws > t+1; handled by lagging registration one step (see main loop).
}
function registerDragTarget(t) {
  const target = draws[t].numbers;
  for (let lag = 1; lag <= 5; lag++) {
    const s = t - lag;
    if (s < 0) continue;
    const src = draws[s].numbers;
    for (let p = 1; p <= 5; p++) dragAdd(p, src[p - 1], lag, false, target);
    for (const trigger of src) dragAdd(0, trigger, lag, false, target);
  }
  // calendar D+1: source is the draw on the previous calendar day
  const dt = new Date(draws[t].date + "T00:00:00Z");
  dt.setUTCDate(dt.getUTCDate() - 1);
  const s = dateIndex.get(dt.toISOString().slice(0, 10));
  if (s !== undefined && s < t) {
    const src = draws[s].numbers;
    for (let p = 1; p <= 5; p++) dragAdd(p, src[p - 1], 1, true, target);
  }
}

function zWindow(w, i) {
  const size = Math.min(w, i), se = Math.sqrt(BASE * (1 - BASE) / (size + 39));
  return NUMS.map(n => ((freq[w][n] + 5) / (size + 39) - BASE) / se);
}
function dragScores(i) {
  const latest = draws[i - 1].numbers, hw = [.34, .26, .18, .13, .09], scores = Array(40).fill(0);
  const add = (pos, trigger, lag, weight, cal = false) => {
    const s = dragStats.get(dragKey(pos, trigger, lag, cal));
    const opp = s ? s.opp : 0, alpha = 25;
    const se = Math.sqrt(BASE * (1 - BASE) / (opp + alpha));
    for (let n = 1; n <= 39; n++) {
      const post = ((s ? s.hits[n] : 0) + alpha * BASE) / (opp + alpha);
      scores[n] += weight * Math.max(-2, Math.min(2, (post - BASE) / se));
    }
  };
  for (let p = 1; p <= 5; p++) for (let lag = 1; lag <= 5; lag++) add(p, latest[p - 1], lag, .75 / 5 * hw[lag - 1]);
  for (const trigger of latest) for (let lag = 1; lag <= 5; lag++) add(0, trigger, lag, .10 / 5 * hw[lag - 1]);
  for (let p = 1; p <= 5; p++) add(p, latest[p - 1], 1, .15 / 5, true);
  return scores;
}

const rankOf = scores => {
  const order = NUMS.slice().sort((a, b) => scores[b] - scores[a] || Math.abs(a - 20) - Math.abs(b - 20) || a - b);
  const rank = Array(40).fill(0);
  order.forEach((n, idx) => rank[n] = idx);
  return { order, rank };
};
const toScores = arr39 => { const s = Array(40).fill(0); NUMS.forEach((n, j) => s[n] = arr39[j]); return s; };

function strategyScores(i) {
  const z = Object.fromEntries(WINDOWS.map(w => [w, zWindow(w, i)]));
  const gap = NUMS.map(n => lastSeen[n] < 0 ? i : i - 1 - lastSeen[n]);
  const maxGap = Math.max(1, ...gap);
  const omission = gap.map(g => Math.min(2, g / maxGap));
  const gapZ = gap.map(g => Math.min(3, g / 7.8)); // expected gap ~7.8 draws
  const trend = NUMS.map((n, j) => .40 * z[30][j] + .30 * z[90][j] + .30 * z[365][j]);
  const adv = NUMS.map((n, j) => .34 * z[30][j] + .29 * z[90][j] + .22 * z[180][j] + .15 * z[365][j]);
  const baseScore = NUMS.map((n, j) => .30 * trend[j] + .08 * omission[j] + .10 * adv[j]);
  const baseRank = rankOf(toScores(baseScore)).rank;
  const drag = dragScores(i);
  const dragRank = rankOf(drag).rank;
  const current = NUMS.map(n => .95 * ((39 - baseRank[n]) / 38) + .05 * ((39 - dragRank[n]) / 38));
  const prev = draws[i - 1].numbers;
  const tailSizes = [3, 4, 4, 4, 4, 4, 4, 4, 4, 4];
  const tailZ = (tf, size) => NUMS.map(n => {
    const t = n % 10, expected = size * 5 * tailSizes[t] / 39;
    return (tf[t] - expected) / Math.sqrt(Math.max(1, expected));
  });
  const zoneZ = (zf, size) => NUMS.map(n => {
    const zn = n <= 13 ? 0 : n <= 26 ? 1 : 2, expected = size * 5 / 3;
    return (zf[zn] - expected) / Math.sqrt(expected);
  });
  const mix = (parts) => NUMS.map((n, j) => parts.reduce((s, [arr, w]) => s + w * arr[j], 0));
  const S = {
    currentFormal: current,
    currentNoDrag: baseScore,
    freq30: z[30], freq60: z[60], freq90: z[90], freq180: z[180], freq365: z[365], freq730: z[730],
    freqBalanced: mix([[z[30], .4], [z[90], .3], [z[365], .3]]),
    freqShort: mix([[z[30], .6], [z[60], .4]]),
    freqLong: mix([[z[180], .4], [z[365], .4], [z[730], .2]]),
    freqAdv: adv,
    ewma30: NUMS.map(n => ewma30[n]), ewma90: NUMS.map(n => ewma90[n]),
    ewmaMix: NUMS.map(n => .5 * ewma30[n] + .5 * ewma90[n]),
    omissionOnly: omission, gapZOnly: gapZ,
    freqPlusGap: mix([[z[30], .4], [z[90], .3], [z[365], .3], [omission, .5]]),
    freqPlusGapSmall: mix([[z[30], .4], [z[90], .3], [z[365], .3], [omission, .2]]),
    trendPlusGap: mix([[trend, 1], [omission, .3]]),
    cold90: z[90].map(v => -v), cold365: z[365].map(v => -v),
    coldHotBalance: z[90].map(v => -Math.abs(v)),
    hotColdMix: mix([[z[30], .5], [z[365].map(v => -v), .5]]),
    tail365: tailZ(tailFreq365, Math.min(365, i)),
    tail90: tailZ(tailFreq90, Math.min(90, i)),
    zone365: zoneZ(zoneFreq365, Math.min(365, i)),
    tailZoneFreq: mix([[z[90], .6], [tailZ(tailFreq365, Math.min(365, i)), .25], [zoneZ(zoneFreq365, Math.min(365, i)), .15]]),
    neighborPrev: NUMS.map(n => prev.some(x => Math.abs(x - n) === 1) ? 1 : 0),
    repeatPrev: NUMS.map(n => prev.includes(n) ? 1 : 0),
    tailPrev: NUMS.map(n => prev.some(x => x % 10 === n % 10) ? 1 : 0),
    dragOnly: NUMS.map(n => drag[n]),
    basePlusDrag20: NUMS.map(n => .80 * ((39 - baseRank[n]) / 38) + .20 * ((39 - dragRank[n]) / 38)),
    cold30: z[30].map(v => -v), cold60: z[60].map(v => -v), cold180: z[180].map(v => -v),
    coldBalanced: mix([[z[30].map(v=>-v),.4],[z[90].map(v=>-v),.3],[z[365].map(v=>-v),.3]]),
    cold90Gap: mix([[z[90].map(v=>-v),1],[omission,.3]]),
    trendPlusGap15: mix([[trend,1],[omission,.15]]),
    trendPlusGap45: mix([[trend,1],[omission,.45]]),
    trendPlusGap60: mix([[trend,1],[omission,.6]]),
    freqLongAlt: mix([[z[365],.5],[z[730],.5]]),
    fixed12345: NUMS.map(n => n <= 5 ? 1 : 0),
  };
  // rank-ensemble of predeclared components (no fitting on validation)
  const comp = ["freqBalanced", "freqPlusGapSmall", "ewmaMix", "tailZoneFreq"].map(k => rankOf(toScores(S[k])).rank);
  S.ensembleRank = NUMS.map(n => comp.reduce((s, r) => s + (39 - r[n]) / 38, 0) / comp.length);
  return S;
}

const LABELS = {
  currentFormal: "現行正式 v1.3.1（含5%拖牌）", currentNoDrag: "現行基礎分（無拖牌）",
  freq30: "頻率30", freq60: "頻率60", freq90: "頻率90", freq180: "頻率180", freq365: "頻率365", freq730: "頻率730",
  freqBalanced: "頻率融合30/90/365", freqShort: "頻率短窗30/60", freqLong: "頻率長窗180/365/730",
  freqAdv: "進階頻率融合", ewma30: "EWMA半衰30", ewma90: "EWMA半衰90", ewmaMix: "EWMA混合",
  omissionOnly: "遺漏值", gapZOnly: "遺漏Z", freqPlusGap: "頻率+遺漏(0.5)", freqPlusGapSmall: "頻率+遺漏(0.2)",
  trendPlusGap: "趨勢+遺漏", cold90: "冷號90", cold365: "冷號365", coldHotBalance: "冷熱平衡(中庸)",
  hotColdMix: "短熱+長冷", tail365: "尾數365", tail90: "尾數90", zone365: "區間365",
  tailZoneFreq: "頻率+尾數+區間", neighborPrev: "前後號±1", repeatPrev: "隔期重複", tailPrev: "同尾延伸",
  dragOnly: "位置拖牌單獨", basePlusDrag20: "基礎+拖牌20%", fixed12345: "固定01-05", ensembleRank: "排名集成(預宣告)",
  cold30: "冷號30", cold60: "冷號60", cold180: "冷號180", coldBalanced: "冷號融合30/90/365", cold90Gap: "冷號90+遺漏",
  trendPlusGap15: "趨勢+遺漏0.15", trendPlusGap45: "趨勢+遺漏0.45", trendPlusGap60: "趨勢+遺漏0.6", freqLongAlt: "頻率365/730",
};

function blank() { return { n: 0, hits: 0, ge2: 0, ge3: 0, dist: [0,0,0,0,0,0], sumSq: 0 }; }
function addStat(s, h) { s.n++; s.hits += h; s.sumSq += h * h; s.dist[h]++; if (h >= 2) s.ge2++; if (h >= 3) s.ge3++; }
function summary(s) {
  const avg = s.hits / s.n, sd = Math.sqrt(Math.max(0, s.sumSq / s.n - avg * avg));
  return { periods: s.n, averageHits: +avg.toFixed(4), se: +(sd / Math.sqrt(s.n)).toFixed(4),
    atLeast2Pct: +(100 * s.ge2 / s.n).toFixed(2), atLeast3Pct: +(100 * s.ge3 / s.n).toFixed(2), distribution: s.dist };
}

const stats = new Map();
const prevPicks = new Map();
for (let t = 0; t < START; t++) { addDraw(t); if (t >= 1) registerDragTarget(t - 1); }
for (let i = START; i < draws.length; i++) {
  const S = strategyScores(i);
  // turnover-penalty variants of currentFormal
  for (const pen of [0.1, 0.25]) {
    const key = `currentTurnover${pen}`;
    const prev = prevPicks.get(key) || [];
    const arr = S.currentFormal.slice();
    const mean = arr.reduce((a, b) => a + b, 0) / 39;
    const sd = Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / 39) || 1;
    S[key] = NUMS.map((n, j) => arr[j] - (prev.includes(n) ? pen * sd : 0));
    LABELS[key] = `現行+換號懲罰${pen}SD`;
  }
  const actual = new Set(draws[i].numbers);
  const segment = Math.min(2, Math.floor((i - START) / 1000));
  for (const [key, arr] of Object.entries(S)) {
    if (!stats.has(key)) stats.set(key, { total: blank(), selection: blank(), validation: blank(), segments: [blank(), blank(), blank()] });
    const picks = rankOf(toScores(arr)).order.slice(0, 5);
    if (key.startsWith("currentTurnover")) prevPicks.set(key, picks);
    const h = picks.filter(n => actual.has(n)).length;
    const st = stats.get(key);
    addStat(st.total, h); addStat(st.segments[segment], h);
    addStat(i < VAL_START ? st.selection : st.validation, h);
  }
  addDraw(i);
  registerDragTarget(i - 1);
}

const rows = [...stats.entries()].map(([id, st]) => ({
  id, label: LABELS[id] || id,
  selection: summary(st.selection), validation: summary(st.validation),
  total: summary(st.total), segments: st.segments.map(summary),
}));
rows.sort((a, b) => b.validation.averageHits - a.validation.averageHits);
const report = {
  version: "walkforward-strategy-v1",
  dataThrough: draws.at(-1).date, historyCount: draws.length,
  testPeriods: TEST, testFrom: draws[START].date, testTo: draws.at(-1).date,
  selectionPeriods: TEST - VALIDATION, selectionFrom: draws[START].date, selectionTo: draws[VAL_START - 1].date,
  validationPeriods: VALIDATION, validationFrom: draws[VAL_START].date, validationTo: draws.at(-1).date,
  method: "逐期 walk-forward：每期選號只用開獎前資料。前2000期為選型段、後1000期為時間順序驗證段；候選策略曾在同一歷史上探索，驗證段屬診斷性、非預先註冊盲測，多重比較下最佳者有過擬合風險。隨機基準平均命中0.6410、≥2為11.40%、≥3為1.00%。",
  randomBaseline: { averageHits: 25 / 39, atLeast2Pct: 11.3973, atLeast3Pct: 1.0041 },
  strategies: rows,
};
fs.writeFileSync("data/strategy-backtest539.json", JSON.stringify(report, null, 2) + "\n");
console.log(`selection ${report.selectionFrom}..${report.selectionTo}  validation ${report.validationFrom}..${report.validationTo}`);
for (const r of rows) {
  console.log(r.id.padEnd(20), "sel", r.selection.averageHits, r.selection.atLeast2Pct + "%",
    "| val", r.validation.averageHits, r.validation.atLeast2Pct + "%", r.validation.atLeast3Pct + "%",
    "| seg", r.segments.map(s => s.averageHits).join("/"));
}
