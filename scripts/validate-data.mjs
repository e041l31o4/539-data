import fs from "node:fs";

const errors = [];
const validNumbers = (numbers, label) => {
  if (!Array.isArray(numbers) || numbers.length !== 5) { errors.push(label + " 必須是 5 個號碼"); return; }
  if (new Set(numbers).size !== 5) errors.push(label + " 號碼重複: " + numbers.join(","));
  for (const n of numbers) if (!Number.isInteger(n) || n < 1 || n > 39) errors.push(label + " 號碼超出 1-39: " + n);
};

const daily = JSON.parse(fs.readFileSync("data/daily539.json", "utf8"));
const draws = daily.draws || [];
if (draws.length < 150) errors.push("歷史開獎資料不足 150 期: " + draws.length);
const periods = new Set();
let previousDate = "";
for (const draw of draws) {
  if (!draw.period || periods.has(draw.period)) errors.push("期別缺漏或重複: " + draw.period);
  periods.add(draw.period);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draw.date || "")) errors.push("日期格式錯誤: " + draw.period);
  if (draw.date < previousDate) errors.push("開獎資料未依日期排序: " + draw.period);
  previousDate = draw.date;
  validNumbers(draw.numbers, "開獎 " + draw.period);
}

if (fs.existsSync("data/predictions539.json")) {
  const archive = JSON.parse(fs.readFileSync("data/predictions539.json", "utf8"));
  const sources = new Set();
  for (const prediction of archive.predictions || []) {
    if (!prediction.sourcePeriod || sources.has(prediction.sourcePeriod)) {
      errors.push("預測來源期別缺漏或重複: " + prediction.sourcePeriod);
    }
    sources.add(prediction.sourcePeriod);
    if (!periods.has(prediction.sourcePeriod)) errors.push("預測來源期別不在開獎資料中: " + prediction.sourcePeriod);
    validNumbers(prediction.top5, "預測 " + prediction.sourcePeriod);
    if (prediction.backup5) validNumbers(prediction.backup5, "預測備選 " + prediction.sourcePeriod);
    if (prediction.result) {
      validNumbers(prediction.result.numbers, "預測結算 " + prediction.sourcePeriod);
      const actual = new Set(prediction.result.numbers);
      const hits = (prediction.top5 || []).filter(n => actual.has(n));
      if (prediction.result.hitCount !== hits.length) {
        errors.push("預測命中數不一致: " + prediction.sourcePeriod);
      }
    }
  }
}

if (errors.length) {
  console.error("資料驗證失敗（" + errors.length + " 項）:");
  for (const error of errors.slice(0, 50)) console.error("- " + error);
  process.exit(1);
}
console.log("資料驗證通過：開獎 " + draws.length + " 期，最新 " + draws.at(-1).date + "（" + draws.at(-1).period + "）");
