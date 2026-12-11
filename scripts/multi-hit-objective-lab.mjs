import fs from "node:fs";

const draws = JSON.parse(fs.readFileSync("data/daily539.json", "utf8")).draws
  .filter(d => Array.isArray(d.numbers) && d.numbers.length === 5)
  .sort((a, b) => a.date.localeCompare(b.date) || a.period.localeCompare(b.period));

const N = 39;
const LOOKBACK = 365;
const TEST = Math.min(3000, draws.length - LOOKBACK);
if (TEST < 500) throw new Error(`Insufficient history for a meaningful test: ${draws.length} draws`);
const START = draws.length - TEST;
const pairP = 10 / 741;

const choose = (n, k) => {
  if (k < 0 || k > n) return 0;
  let v = 1;
  for (let i = 1; i <= k; i++) v = v * (n - i + 1) / i;
  return v;
};
function baseline(k) {
  const den = choose(39, 5);
  const dist = Array.from({ length: 6 }, (_, h) => choose(k, h) * choose(39 - k, 5 - h) / den);
  return {
    atLeast2Pct: +((dist.slice(2).reduce((a, b) => a + b, 0)) * 100).toFixed(3),
    atLeast3Pct: +((dist.slice(3).reduce((a, b) => a + b, 0)) * 100).toFixed(3),
    distributionPct: dist.map(x => +(x * 100).toFixed(3))
  };
}
function blank() {
  return { periods: 0, totalHits: 0, ge2: 0, ge3: 0, dist: [0, 0, 0, 0, 0, 0] };
}
function add(s, hits) {
  s.periods++;
  s.totalHits += hits;
  s.dist[hits]++;
  if (hits >= 2) s.ge2++;
  if (hits >= 3) s.ge3++;
}
function wilson(k, n) {
  if (!n) return null;
  const z = 1.96, p = k / n, den = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / den;
  const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den;
  return [+(100 * (center - half)).toFixed(2), +(100 * (center + half)).toFixed(2)];
}
function summary(s) {
  return {
    periods: s.periods,
    averageHits: +(s.totalHits / s.periods).toFixed(4),
    atLeast2Pct: +(100 * s.ge2 / s.periods).toFixed(2),
    atLeast2Wilson95Pct: wilson(s.ge2, s.periods),
    atLeast3Pct: +(100 * s.ge3 / s.periods).toFixed(2),
    atLeast3Wilson95Pct: wilson(s.ge3, s.periods),
    distribution: s.dist
  };
}
const methods = ["freq365", "multiWindow", "multiWindowGap", "pairAware"];
const sizes = [5, 10];
const stats = Object.fromEntries(methods.map(m => [m, Object.fromEntries(sizes.map(k => [k, blank()]))]));
const segments = Object.fromEntries(methods.map(m => [m, Object.fromEntries(sizes.map(k => [k, [blank(), blank(), blank()]]))]));

function zRate(count, len, window) {
  const expected = window * 5 / 39;
  const variance = Math.max(0.25, window * (5 / 39) * (34 / 39));
  return (count - expected) / Math.sqrt(variance);
}
function windowCounts(from, to) {
  const counts = Array.from({ length: N + 1 }, () => 0);
  for (let t = from; t < to; t++) for (const n of draws[t].numbers) counts[n]++;
  return counts;
}
for (let i = START; i < draws.length; i++) {
  const from365 = Math.max(0, i - LOOKBACK);
  const from180 = Math.max(0, i - 180);
  const from90 = Math.max(0, i - 90);
  const len365 = i - from365, len180 = i - from180, len90 = i - from90;
  const c365 = windowCounts(from365, i);
  const c180 = windowCounts(from180, i);
  const c90 = windowCounts(from90, i);
  const pair = Array.from({ length: N + 1 }, () => Array(N + 1).fill(0));
  for (let t = from365; t < i; t++) {
    const a = draws[t].numbers;
    for (let x = 0; x < 5; x++) for (let y = x + 1; y < 5; y++) {
      pair[a[x]][a[y]]++;
      pair[a[y]][a[x]]++;
    }
  }
  const scores = Array.from({ length: N }, (_, j) => {
    const n = j + 1;
    const f365 = zRate(c365[n], len365, len365);
    const f180 = zRate(c180[n], len180, len180);
    const f90 = zRate(c90[n], len90, len90);
    const multi = 0.5 * f90 + 0.3 * f180 + 0.2 * f365;
    const lastSeen = (() => {
      for (let t = i - 1; t >= from365; t--) if (draws[t].numbers.includes(n)) return i - t;
      return LOOKBACK;
    })();
    const gap = Math.max(-1.5, Math.min(1.5, (lastSeen - 7.8) / 12));
    return { n, f365, multi, multiGap: multi + 0.15 * gap };
  });
  const by = key => [...scores].sort((a, b) => b[key] - a[key] || a.n - b.n);
  const freqRank = by("f365");
  const multiRank = by("multi");
  const gapRank = by("multiGap");
  const anchors = multiRank.slice(0, 5).map(x => x.n);
  const pairScore = (a, b) => {
    const observed = pair[a][b], expected = len365 * pairP;
    const se = Math.sqrt(Math.max(1e-9, len365 * pairP * (1 - pairP)));
    const raw = Math.max(-2, Math.min(2, (observed - expected) / se));
    return raw * Math.min(1, len365 / (len365 + 120));
  };
  const pairRank = scores.map(x => ({
    n: x.n,
    score: x.multi + 0.10 * anchors.reduce((sum, a) => sum + (a === x.n ? 0 : pairScore(x.n, a)), 0) / 5
  })).sort((a, b) => b.score - a.score || a.n - b.n);
  const rankings = {
    freq365: freqRank.map(x => x.n),
    multiWindow: multiRank.map(x => x.n),
    multiWindowGap: gapRank.map(x => x.n),
    pairAware: pairRank.map(x => x.n)
  };
  const actual = new Set(draws[i].numbers);
  const segment = Math.min(2, Math.floor((i - START) / Math.ceil(TEST / 3)));
  for (const method of methods) for (const k of sizes) {
    const hits = rankings[method].slice(0, k).filter(n => actual.has(n)).length;
    add(stats[method][k], hits);
    add(segments[method][k][segment], hits);
  }
}

const results = {};
for (const method of methods) {
  results[method] = {};
  for (const k of sizes) {
    results[method][k] = {
      overall: summary(stats[method][k]),
      segments: segments[method][k].map(summary)
    };
  }
}
const report = {
  version: "multi-hit-objective-lab-v1",
  dataThrough: draws.at(-1).date,
  historyCount: draws.length,
  testPeriodCount: TEST,
  testFrom: draws[START].date,
  testTo: draws.at(-1).date,
  lookback: "每一期只使用當期之前的資料；基礎視窗365期，另測90/180/365期加權。",
  methods: {
    freq365: "近365期頻率標準化排名。",
    multiWindow: "近90/180/365期標準化頻率，權重0.5/0.3/0.2。",
    multiWindowGap: "multiWindow加上有限幅度的遺漏期數調整。",
    pairAware: "multiWindow加上與前五名錨點的配對共現分數；採固定收縮係數，不依測試結果調參。"
  },
  randomBaseline: { top5: baseline(5), top10: baseline(10) },
  results,
  caution: "歷史回測不保證未來命中；參數在測試前固定，結果只作模型比較，不自動更改正式預測。"
};
fs.writeFileSync("data/multi-hit-objective-lab539.json", JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ dataThrough: report.dataThrough, testPeriodCount: TEST, randomBaseline: report.randomBaseline, results }, null, 2));
