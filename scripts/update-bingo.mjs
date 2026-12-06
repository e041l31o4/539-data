import fs from "node:fs";

// Sync official Bingo results first; use AUZO as a validated third-party fallback when blocked.
const API = "https://api.taiwanlottery.com/TLCAPIWeB/Lottery";
const FILE = "data/bingo-data.json";
const START_DATE = "2024-01-01";
const TZ = "Asia/Taipei";

const read = () => {
  try { return JSON.parse(fs.readFileSync(FILE, "utf8")); }
  catch { return { schemaVersion: 1, source: "Taiwan Lottery official API", history: [], predictions: [], backfillCursor: START_DATE, updatedAt: null }; }
};
const write = data => {
  fs.mkdirSync("data", { recursive: true });
  data.history.sort((a,b) => Number(a.period)-Number(b.period));
  data.predictions.sort((a,b) => Number(a.targetPeriod)-Number(b.targetPeriod));
  fs.writeFileSync(FILE, JSON.stringify(data, null, 2) + "\n");
};
const dateTaipei = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year:"numeric", month:"2-digit", day:"2-digit" }).format(new Date());
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); };
const normalize = (raw, fallbackDate = "") => {
  const period = String(raw?.drawTerm ?? raw?.period ?? "").trim();
  const orderNumbers = (raw?.openShowOrder ?? raw?.open_show_order ?? []).map(Number);
  const numbers = (raw?.bigShowOrder ?? raw?.drawNumberSize ?? raw?.numbers ?? []).map(Number);
  const clean = [...new Set(numbers)].filter(n => Number.isInteger(n) && n >= 1 && n <= 80).sort((a,b)=>a-b);
  if (!period || clean.length !== 20 || orderNumbers.length !== 20 ||
      new Set(orderNumbers).size !== 20 || orderNumbers.some(n => !Number.isInteger(n) || n < 1 || n > 80) ||
      clean.some(n => !orderNumbers.includes(n))) return null;
  return {
    period, date: String(raw?.dDate ?? raw?.lotteryDate ?? fallbackDate).slice(0,10),
    numbers: clean, orderNumbers,
    source: "taiwanlottery-official-api"
  };
};
async function getJson(url) {
  const res = await fetch(url, { headers: { accept:"application/json, text/plain, */*", "user-agent":"539-DATA-Bingo-Research/1.0" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error("Official API HTTP " + res.status);
  const body = await res.json();
  if (body?.rtCode !== undefined && Number(body.rtCode) !== 0) throw new Error("Official API rtCode=" + body.rtCode);
  return body;
}
function findRows(value, fallbackDate = "", out = []) {
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) { for (const v of value) findRows(v, fallbackDate, out); return out; }
  if (value.drawTerm && value.bigShowOrder) {
    const d = normalize(value, fallbackDate);
    if (d) out.push(d);
  }
  for (const v of Object.values(value)) if (v && typeof v === "object") findRows(v, fallbackDate, out);
  return out;
}
function normalizeLatest(body) {
  const post = body?.content?.lotteryBingoLatestPost;
  if (!post) return null;
  const d = normalize({
    drawTerm: post.drawTerm,
    bigShowOrder: post.bigShowOrder,
    openShowOrder: post.openShowOrder
  }, String(post.dDate ?? "").slice(0,10));
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return null;
  return d;
}
function parseAuzoPage(html) {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ");
  const dateMatch = text.match(/(20\d{2}-\d{2}-\d{2})/);
  const fallbackDate = dateMatch?.[1] || dateTaipei();
  const rows = [];
  const re = /(\d{9})\s+(\d{2}:\d{2})\s+((?:\d{2}\s+){19}\d{2})/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const period = match[1];
    const numbers = match[3].trim().split(/\s+/).map(Number);
    if (numbers.length !== 20 || new Set(numbers).size !== 20 ||
        numbers.some(n => !Number.isInteger(n) || n < 1 || n > 80)) continue;
    rows.push({
      period, date:fallbackDate, time:match[2],
      numbers:numbers.slice().sort((a,b)=>a-b),
      orderNumbers:numbers,
      source:"auzo-third-party"
    });
  }
  const unique = [...new Map(rows.map(row => [row.period,row])).values()];
  return unique.sort((a,b)=>Number(a.period)-Number(b.period));
}
async function fetchAuzoDate(date) {
  const compact = date.replace(/-/g, "");
  const urls = [
    "https://lotto.auzo.com.tw/bingobingo/list_" + compact + ".html",
    "https://lotto.auzo.tw/bingobingo/list_" + compact + ".html"
  ];
  let lastError;
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        headers: { "accept":"text/html,application/xhtml+xml", "user-agent":"Mozilla/5.0 (compatible; BingoDataResearch/1.0)" },
        signal: AbortSignal.timeout(20000)
      });
      if (!response.ok) throw new Error("AUZO archive HTTP " + response.status);
      const html = await response.text();
      const rows = parseAuzoPage(html).map(row => ({...row,date}));
      if (!rows.length) throw new Error("AUZO archive parsed zero draws for " + date);
      return rows;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("AUZO archive unavailable for " + date);
}
async function fetchAuzoDraws() {
  const urls = [
    "https://lotto.auzo.tw/bingobingo.php",
    "https://lotto.auzo.com.tw/bingobingoV1.php"
  ];
  let lastError;
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        headers: { "accept":"text/html,application/xhtml+xml", "user-agent":"Mozilla/5.0 (compatible; BingoDataResearch/1.0)" },
        signal: AbortSignal.timeout(20000)
      });
      if (!response.ok) throw new Error("AUZO HTTP " + response.status);
      const html = await response.text();
      const draws = parseAuzoPage(html);
      if (!draws.length) throw new Error("AUZO page parsed zero valid 20-number draws");
      console.log("AUZO backup source returned", draws.length, "draws; latest", draws.at(-1).period);
      return draws;
    } catch (error) {
      lastError = error;
      console.error("AUZO backup attempt failed:", error.message);
    }
  }
  throw lastError || new Error("AUZO backup source unavailable");
}

function scoreRanking(history) {
  const windows = [{n:30,w:.40},{n:100,w:.30},{n:500,w:.20},{n:2000,w:.10}];
  const scores = Array.from({length:80},(_,i)=>({n:i+1,score:0}));
  for (const win of windows) {
    const sample = history.slice(-win.n);
    const counts = Array(81).fill(0);
    for (const d of sample) for (const n of d.numbers) counts[n]++;
    const total = Math.max(1,sample.length);
    for (const item of scores) {
      // Beta smoothing toward the exact 20/80 marginal probability.
      const p = (counts[item.n] + 20) / (total + 80);
      item.score += win.w * p;
    }
  }
  return scores.sort((a,b)=>b.score-a.score || a.n-b.n).map(x=>x.n);
}
const hits = (pick, actual) => pick.filter(n=>actual.includes(n)).length;
function metrics(history) {
  const minTrain = 100;
  const split = Math.floor(history.length * .8);
  const windows = [30,100,500,2000];
  const weights = [.40,.30,.20,.10];
  const counts = windows.map(() => Array(81).fill(0));
  const all = [], oos = [];
  for (let i=0; i<history.length; i++) {
    if (i >= minTrain) {
      const ranked = Array.from({length:80},(_,j) => {
        const n=j+1;
        let score=0;
        for(let k=0;k<windows.length;k++) {
          const sampleSize=Math.min(windows[k],i);
          score += weights[k] * ((counts[k][n]+20)/(sampleSize+80));
        }
        return {n,score};
      }).sort((x,y)=>y.score-x.score || x.n-y.n).slice(0,20).map(x=>x.n);
      const h = hits(ranked, history[i].numbers);
      const row = {period:history[i].period,hit:h};
      all.push(row);
      if(i>=split)oos.push(row);
    }
    // Maintain rolling windows for the next issue. No future draw enters a score.
    for(let k=0;k<windows.length;k++) {
      if(i>=windows[k]) for(const n of history[i-windows[k]].numbers) counts[k][n]--;
      for(const n of history[i].numbers) counts[k][n]++;
    }
  }
  const summarize = rows => {
    const avg = rows.length ? rows.reduce((s,x)=>s+x.hit,0)/rows.length : null;
    const above = rows.length ? rows.filter(x=>x.hit>5).length/rows.length : null;
    const variance = rows.length>1 ? rows.reduce((s,x)=>s+(x.hit-avg)**2,0)/(rows.length-1) : null;
    const se = variance===null ? null : Math.sqrt(variance/rows.length);
    return {draws:rows.length,averageHits:avg,randomExpected:5,aboveRandomDrawShare:above,standardError:se,
      approximate95CI:se===null?null:[avg-1.96*se,avg+1.96*se]};
  };
  return {method:"strict chronological walk-forward; each draw uses only earlier official draws",warmupDraws:minTrain,
    total:summarize(all),outOfSample:summarize(oos),splitBeforePeriod:history[split]?.period??null,
    disclaimer:"Historical walk-forward results do not establish future predictive advantage. Random TOP20 expectation is 5 hits per draw."};
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function fetchLatestAfterDraw(previousPeriod) {
  // Keep this GitHub Actions run polling AUZO throughout the five-minute
  // schedule window. GitHub scheduled workflows are not real-time and may be delayed.
  const deadline = Date.now() + 270000;
  let lastError = null;
  let officialResponded = false;
  let lastSeenPeriod = previousPeriod;
  while (Date.now() < deadline) {
    try {
      const draws = await fetchAuzoDraws();
      const latest = draws.at(-1);
      if (!latest) throw new Error("AUZO has no valid latest draw");
      lastSeenPeriod = latest.period;
      if (!previousPeriod || Number(latest.period) > Number(previousPeriod)) {
        console.log("AUZO confirmed new issue:", latest.period, latest.date, latest.time);
        return { latest, draws, responded:true, fallback:false, source:"auzo-primary" };
      }
    } catch (error) {
      lastError = error;
      console.error("AUZO polling attempt failed:", error.message);
    }
    await sleep(Math.min(15000, Math.max(1000, deadline - Date.now())));
  }

  // A single official API check is a fallback only; AUZO remains primary.
  try {
    const res = await getJson(API + "/LatestBingoResult");
    const official = normalizeLatest(res);
    if (official) {
      officialResponded = true;
      if (!previousPeriod || Number(official.period) > Number(previousPeriod)) {
        console.log("Official API fallback confirmed issue:", official.period);
        return { latest:official, draws:[official], responded:true, fallback:true, source:"official-secondary" };
      }
    }
  } catch (error) {
    console.error("Official API fallback failed:", error.message);
  }
  console.log("No newer draw found during polling window; last AUZO period:", lastSeenPeriod);
  if (lastError) console.error("Last AUZO error:", lastError.message);
  return { latest:null, draws:[], responded:officialResponded };
}

function isBeforeTargetDraw(latest) {
  // Bingo draws are five minutes apart. Fail closed if the source does not
  // provide a trustworthy draw date/time; never fabricate a pre-draw lock.
  if (!latest?.date || !/^\d{2}:\d{2}$/.test(latest?.time || "")) return false;
  const drawAt = new Date(`${latest.date}T${latest.time}:00+08:00`).getTime();
  if (!Number.isFinite(drawAt)) return false;
  const targetDrawAt = drawAt + 5 * 60 * 1000;
  return Date.now() < targetDrawAt;
}

async function main() {
  const data = read();
  data.history = (data.history || []).sort((a,b)=>Number(a.period)-Number(b.period));
  data.predictions = data.predictions || [];
  const beforeSnapshot = JSON.stringify({
    history:data.history, predictions:data.predictions, backfillCursor:data.backfillCursor
  });
  const known = new Map(data.history.map(d=>[String(d.period),d]));
  const previousPeriod = data.history.reduce((m,d)=>Number(d.period)>m?Number(d.period):m,0);
  let latest = null;
  let latestApiResponded = false;
  try {
    const result = await fetchLatestAfterDraw(previousPeriod ? String(previousPeriod) : null);
    latest = result.latest;
    latestApiResponded = result.responded;
    for (const draw of (result.draws || [])) known.set(draw.period, draw);
    if (result.fallback) data.source = "AUZO third-party fallback; validate against Taiwan Lottery official results";
  } catch (e) { console.error("Latest official draw unavailable:", e.message); }

  // One official date page per run: bounded catch-up, oldest date first.
  // A full 2024-to-present import completes progressively while the live poll continues.
  let backfillSucceeded = false;
  if (data.backfillCursor && data.backfillCursor <= dateTaipei()) {
    const date = data.backfillCursor;
    const url = API + "/BingoResult?openDate=" + date + "&pageNum=1&pageSize=210";
    try {
      const page = await getJson(url);
      const rows = findRows(page?.content ?? page, date);
      if (!rows.length) throw new Error("Official API returned zero Bingo draws for " + date);
      for (const row of rows) known.set(row.period, row);
      data.backfillCursor = addDays(date, 1);
      data.lastBackfillDate = date;
      data.lastBackfillCount = rows.length;
      backfillSucceeded = true;
      console.log("Backfill", date, rows.length, "official draws");
    } catch (officialError) {
      console.error("Official backfill failed for", date, officialError.message);
      try {
        const rows = await fetchAuzoDate(date);
        for (const row of rows) known.set(row.period, row);
        data.backfillCursor = addDays(date, 1);
        data.lastBackfillDate = date;
        data.lastBackfillCount = rows.length;
        data.backfillSource = "auzo-third-party";
        backfillSucceeded = true;
        console.log("AUZO backfill", date, rows.length, "draws");
      } catch (auzoError) {
        console.error("Backfill held at", date, "AUZO:", auzoError.message);
      }
    }
  }

  if (!latestApiResponded && !backfillSucceeded) {
    throw new Error("Both official Bingo endpoints failed; archive was not updated.");
  }
  data.history = [...known.values()].sort((a,b)=>Number(a.period)-Number(b.period));
  if (latest) {
    const targetPeriod = String(Number(latest.period)+1);
    const exists = data.predictions.some(p=>String(p.targetPeriod)===targetPeriod);
    if (!exists && data.history.length >= 100 && isBeforeTargetDraw(latest)) {
      const top10 = scoreRanking(data.history.filter(d=>Number(d.period)<=Number(latest.period))).slice(0,10);
      const pickSets = Object.fromEntries([3,4,5,6,7,8].map(k=>[String(k),top10.slice(0,k)]));
      const lockedAt = new Date().toISOString();
      data.predictions.push({
        targetPeriod, basedOnPeriod: latest.period, generatedAt: lockedAt, lockedAt,
        modelVersion:"bingo-top10-frequency-ensemble-v3", numbers:top10, top10, pickSets,
        status:"pending", source:"pre-draw-locked", validPreDraw:true
      });
      console.log("Locked next issue before scheduled draw:", targetPeriod, lockedAt);
    } else if (!exists) {
      console.warn("Skipped prediction lock: too late or missing verified draw time for target", targetPeriod);
    }
  }

  // Upgrade any still-pending legacy TOP20 prediction to the new locked TOP10 format.
  for (const p of data.predictions) {
    if (p.status !== "pending" || p.pickSets) continue;
    const train = data.history.filter(d=>Number(d.period)<=Number(p.basedOnPeriod));
    if (train.length < 100) continue;
    const top10 = scoreRanking(train).slice(0,10);
    p.numbers = top10;
    p.top10 = top10;
    p.pickSets = Object.fromEntries([3,4,5,6,7,8].map(k=>[String(k),top10.slice(0,k)]));
    p.modelVersion = "bingo-top10-frequency-ensemble-v2";
    p.updatedAt = new Date().toISOString();
  }

  // Immediately invalidate any pending pick that was locked at/after its scheduled draw.
  for (const p of data.predictions) {
    if (p.status !== "pending") continue;
    const baseDraw = data.history.find(d=>String(d.period)===String(p.basedOnPeriod));
    const lockAt = Date.parse(p.lockedAt || p.generatedAt || "");
    const targetAt = baseDraw?.date && /^\\d{2}:\\d{2}$/.test(baseDraw?.time || "")
      ? new Date(`${baseDraw.date}T${baseDraw.time}:00+08:00`).getTime() + 5 * 60 * 1000
      : NaN;
    if (Number.isFinite(lockAt) && Number.isFinite(targetAt) && lockAt >= targetAt) {
      p.validPreDraw = false;
      p.status = "invalid_late_prediction";
      p.invalidReason = "Prediction was locked at or after the target draw time.";
    }
  }

  // Settle only when an official result exists for the exact target issue.
  const historyByPeriod = new Map(data.history.map(d=>[String(d.period),d]));
  for (const p of data.predictions) {
    const actual = historyByPeriod.get(String(p.targetPeriod));
    if (actual && p.status !== "settled" && p.status !== "invalid_late_prediction") {
      p.actualNumbers = actual.numbers;
      const baseDraw = historyByPeriod.get(String(p.basedOnPeriod));
      const lockAt = Date.parse(p.lockedAt || p.generatedAt || "");
      const baseAt = baseDraw?.date && /^\\d{2}:\\d{2}$/.test(baseDraw?.time || "")
        ? new Date(`${baseDraw.date}T${baseDraw.time}:00+08:00`).getTime() + 5 * 60 * 1000
        : NaN;
      const validPreDraw = Number.isFinite(lockAt) && Number.isFinite(baseAt) && lockAt < baseAt;
      p.validPreDraw = validPreDraw;
      p.settledAt = new Date().toISOString();
      p.resultSource = actual.source;
      if (!validPreDraw) {
        p.status = "invalid_late_prediction";
        p.hitNumbers = [];
        p.hitCount = null;
        p.invalidReason = "Prediction was not verifiably locked before the target draw.";
        delete p.pickSetResults;
      } else {
        p.hitNumbers = p.numbers.filter(n=>actual.numbers.includes(n));
        p.hitCount = p.hitNumbers.length;
        if (p.pickSets) {
          p.pickSetResults = Object.fromEntries(Object.entries(p.pickSets).map(([k,nums]) => {
            const matched = nums.filter(n=>actual.numbers.includes(n));
            return [k,{numbers:nums,hitNumbers:matched,hitCount:matched.length}];
          }));
        }
        p.status = "settled";
      }
    }
  }
  data.metrics = metrics(data.history);
  data.latestPeriod = data.history.at(-1)?.period ?? null;
  data.source = data.history.at(-1)?.source === "auzo-third-party" || data.history.some(d=>d.source==="auzo-third-party")
    ? "AUZO third-party fallback; validate against Taiwan Lottery official results"
    : "Taiwan Lottery official API";
  data.modelNotice = "No guaranteed win rate. Predictions are locked before target draw; no future results used.";
  const afterSnapshot = JSON.stringify({
    history:data.history, predictions:data.predictions, backfillCursor:data.backfillCursor
  });
  if (afterSnapshot !== beforeSnapshot) data.updatedAt = new Date().toISOString();
  write(data);
  const live = {
    schemaVersion:1, source:data.source, updatedAt:data.updatedAt,
    latestPeriod:data.latestPeriod, historyCount:data.history.length,
    recentHistory:data.history.slice(-100),
    predictions:data.predictions.slice(-100),
    metrics:data.metrics, backfillCursor:data.backfillCursor,
    modelNotice:data.modelNotice
  };
  fs.writeFileSync("data/bingo-live.json", JSON.stringify(live, null, 2) + "\n");
  console.log(JSON.stringify({ history:data.history.length, latest:data.latestPeriod, predictions:data.predictions.length, backfillCursor:data.backfillCursor, metrics:data.metrics.outOfSample }));
}
main().catch(e=>{ console.error(e); process.exit(1); });
