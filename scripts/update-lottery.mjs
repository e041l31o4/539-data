import fs from "node:fs";
import path from "node:path";
const API="https://api.taiwanlottery.com/TLCAPIWeB/Lottery/Daily539Result";
const OUT=path.resolve("data/daily539.json");
const full=process.argv.includes("--full");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const twNow=new Date(Date.now()+8*3600*1000);
const monthNow=twNow.toISOString().slice(0,7);
function months(from,to){let [y,m]=from.split("-").map(Number),[ey,em]=to.split("-").map(Number),a=[];while(y<ey||(y===ey&&m<=em)){a.push(y+"-"+String(m).padStart(2,"0"));if(++m>12){m=1;y++}}return a}
function parse(r){const period=String(r.period??r.Period??"").trim(),date=String(r.lotteryDate??r.LotteryDate??"").slice(0,10),raw=Array.isArray(r.drawNumberAppear)?r.drawNumberAppear:(Array.isArray(r.DrawNumberAppear)?r.DrawNumberAppear:(Array.isArray(r.drawNumberSize)?r.drawNumberSize:[])),numbers=[...new Set(raw.map(Number).filter(n=>Number.isInteger(n)&&n>=1&&n<=39))].sort((a,b)=>a-b);return period&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&numbers.length===5?{period,date,numbers}:null}
async function fetchMonth(month){
  const variants = [
    API + "?period=&month=" + month + "&pageSize=31",
    API + "?month=" + month + "&pageNum=1&pageSize=31",
    API + "?period=&month=" + month + "&pageNum=1&pageSize=31"
  ];
  let failures = [];
  for (const url of variants) {
    try {
      let response;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          response = await fetch(url, {
            signal: AbortSignal.timeout(20000),
            headers: {
              Accept: "application/json, text/plain, */*",
              "Accept-Language": "zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7",
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
              Referer: "https://www.taiwanlottery.com/",
              Origin: "https://www.taiwanlottery.com"
            }
          });
          if (!response.ok) throw new Error("HTTP " + response.status + " " + month + " " + (await response.text()).slice(0, 160));
          break;
        } catch (e) {
          if (attempt === 3) throw e;
          await sleep(900 * attempt);
        }
      }
      const json = await response.json();
      if (json.rtCode !== 0 && json.rtCode !== "0000") throw new Error("API " + json.rtCode + " " + (json.rtMsg || ""));
      const list = json?.content?.daily539Res || [];
      const rows = list.map(parse).filter(Boolean);
      const total = Number(json?.content?.totalSize ?? rows.length);
      if (total > rows.length) throw new Error("月資料不完整：" + month + " totalSize=" + total + " parsed=" + rows.length);
      if (!rows.length) throw new Error("官方 API 回傳空資料：" + month);
      return rows;
    } catch (e) {
      failures.push(String(e));
    }
  }
  throw new Error("官方 API 所有查詢格式皆失敗 " + month + ": " + failures.join(" | "));
}
async function main(){
  let old = { draws: [] };
  if (fs.existsSync(OUT)) {
    try { old = JSON.parse(fs.readFileSync(OUT, "utf8")); } catch {}
  }
  const prev = new Date(Date.UTC(twNow.getUTCFullYear(), twNow.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const list = full || !old.draws?.length ? months(process.env.START_MONTH || "2007-01", monthNow) : [prev, monthNow];
  const map = new Map((old.draws || []).map(d => [d.period, d]));
  let got = 0, changed = 0;
  for (const month of list) {
    const rows = await fetchMonth(month);
    rows.forEach(d => {
      const before = map.get(d.period);
      if (!before || before.date !== d.date || before.numbers.join(",") !== d.numbers.join(",")) changed++;
      map.set(d.period, d);
    });
    got += rows.length;
    console.log(month, rows.length, "筆");
    await sleep(500);
  }
  if (!got) throw new Error("官方 API 沒有回傳任何開獎資料，停止更新與部署。");
  const draws = [...map.values()].sort((a, b) => a.date.localeCompare(b.date) || a.period.localeCompare(b.period));
  const latest = draws.at(-1);
  if (!latest?.date || !Array.isArray(latest.numbers) || latest.numbers.length !== 5) {
    throw new Error("最新開獎資料格式不完整，停止更新與部署。");
  }
  const taiwanToday = twNow.toISOString().slice(0, 10);
  const cutoff = new Date(taiwanToday + "T00:00:00Z");
  cutoff.setUTCDate(cutoff.getUTCDate() - 4);
  const cutoffDate = cutoff.toISOString().slice(0, 10);
  if (latest.date < cutoffDate) {
    throw new Error("官方資料過舊：最新日期 " + latest.date + "；今日 " + taiwanToday + "。停止產生新預測及部署，避免使用舊資料。");
  }
  if (!changed) {
    console.log("官方資料已成功核對；沒有新增或修正，保留原始資料檔。最新期別日期：" + latest.date);
    return;
  }
  const result = {
    source: API,
    updatedAt: new Date().toISOString(),
    count: draws.length,
    firstDate: draws[0]?.date,
    lastDate: latest.date,
    errors: [],
    draws
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const tmp = OUT + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(result));
  fs.renameSync(tmp, OUT);
  console.log("完成", draws.length, "期；本次取得", got, "筆；新增或修正", changed, "筆；最新日期", latest.date);
}
main().catch(e=>{console.error(e);process.exit(1)});
