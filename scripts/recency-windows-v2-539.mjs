import fs from "node:fs";

const draws = JSON.parse(fs.readFileSync("data/daily539.json", "utf8")).draws
  .filter(d => Array.isArray(d.numbers) && d.numbers.length === 5)
  .sort((a,b) => a.date.localeCompare(b.date) || a.period.localeCompare(b.period));
const N=39, TEST=Math.min(3000, draws.length-730), START=draws.length-TEST;
if(TEST<1200) throw new Error("Insufficient history");
const SPLIT=Math.floor(TEST/2), windows=[30,60,90,120,180,270,365,540,730];
const methods={};
for(const w of windows) methods[`window${w}`]=`單一近${w}期`;
for(const h of [30,45,60,90,120,180,270]) methods[`decay${h}`]=`指數衰減半衰期${h}期`;
methods.blend_short="短窗組合 30/60/90，權重 0.5/0.3/0.2";
methods.blend_balanced="多窗組合 60/120/365，權重 0.5/0.3/0.2";
methods.blend_long="長窗組合 180/365/730，權重 0.5/0.3/0.2";
const keys=Object.keys(methods);
const blank=()=>({n:0,hits:0,ge2:0,ge3:0,dist:[0,0,0,0,0,0]});
const add=(s,h)=>{s.n++;s.hits+=h;s.dist[h]++;if(h>=2)s.ge2++;if(h>=3)s.ge3++;};
const sum=s=>({periods:s.n,avgHits:+(s.hits/s.n).toFixed(4),ge2Pct:+(100*s.ge2/s.n).toFixed(2),ge3Pct:+(100*s.ge3/s.n).toFixed(2),distribution:s.dist});
const stats=Object.fromEntries(keys.map(k=>[k,{5:blank(),10:blank(),holdout5:blank(),holdout10:blank(),dev5:blank(),dev10:blank()}]));
const choose=(n,k)=>{let v=1;for(let j=1;j<=k;j++)v=v*(n-j+1)/j;return v;};
const baseline=k=>{let p=0,q=0,den=choose(39,5);for(let h=0;h<=5;h++){const x=choose(k,h)*choose(39-k,5-h)/den;if(h>=2)p+=x;if(h>=3)q+=x;}return {ge2Pct:+(p*100).toFixed(3),ge3Pct:+(q*100).toFixed(3)};};
const halfLives=[30,45,60,90,120,180,270];
function scoreZ(count, sumW, sumW2){
 const p=5/39, variance=Math.max(1e-9,sumW2*p*(1-p));
 return (count-sumW*p)/Math.sqrt(variance);
}
for(let i=START;i<draws.length;i++){
 const c=Object.fromEntries(windows.map(w=>[w,Array(40).fill(0)]));
 const decay=Object.fromEntries(halfLives.map(h=>[h,{c:Array(40).fill(0),sw:0,sw2:0}]));
 const maxW=730, from=Math.max(0,i-maxW);
 for(let t=from;t<i;t++){
   const age=i-t;
   for(const n of draws[t].numbers) for(const w of windows) if(age<=w)c[w][n]++;
   for(const h of halfLives){const weight=Math.exp(-Math.LN2*(age-1)/h);decay[h].sw+=weight;decay[h].sw2+=weight*weight;for(const n of draws[t].numbers)decay[h].c[n]+=weight;}
 }
 const z=Object.fromEntries(windows.map(w=>[w,Array.from({length:39},(_,j)=>{const n=j+1;return {n,s:scoreZ(c[w][n],Math.min(w,i),Math.min(w,i))};})]));
 const rankings={};
 for(const w of windows)rankings[`window${w}`]=[...z[w]].sort((a,b)=>b.s-a.s||a.n-b.n).map(x=>x.n);
 for(const h of halfLives){const d=decay[h];rankings[`decay${h}`]=Array.from({length:39},(_,j)=>{const n=j+1;return {n,s:scoreZ(d.c[n],d.sw,d.sw2)};}).sort((a,b)=>b.s-a.s||a.n-b.n).map(x=>x.n);}
 const blend=(name,parts)=>rankings[name]=Array.from({length:39},(_,j)=>{const n=j+1;return {n,s:parts.reduce((v,[w,a])=>v+a*z[w][n-1].s,0)};}).sort((a,b)=>b.s-a.s||a.n-b.n).map(x=>x.n);
 blend("blend_short",[[30,.5],[60,.3],[90,.2]]);
 blend("blend_balanced",[[60,.5],[120,.3],[365,.2]]);
 blend("blend_long",[[180,.5],[365,.3],[730,.2]]);
 const actual=new Set(draws[i].numbers),phase=(i-START)<SPLIT?"dev":"holdout";
 for(const k of keys) for(const size of [5,10]){
   const h=rankings[k].slice(0,size).filter(n=>actual.has(n)).length;
   add(stats[k][size],h);add(stats[k][phase+size],h);
 }
}
const results={};
for(const k of keys) results[k]={description:methods[k],dev:{top5:sum(stats[k].dev5),top10:sum(stats[k].dev10)},holdout:{top5:sum(stats[k].holdout5),top10:sum(stats[k].holdout10)},all:{top5:sum(stats[k][5]),top10:sum(stats[k][10])}};
const ranking=keys.map(k=>({key:k,ge2:stats[k].dev10.ge2/stats[k].dev10.n,ge3:stats[k].dev10.ge3/stats[k].dev10.n,top5ge2:stats[k].dev5.ge2/stats[k].dev5.n})).sort((a,b)=>b.ge2-a.ge2||b.ge3-a.ge3||b.top5ge2-a.top5ge2);
const report={version:"539-recency-windows-v2",dataThrough:draws.at(-1).date,historyCount:draws.length,testCount:TEST,devCount:SPLIT,holdoutCount:TEST-SPLIT,testFrom:draws[START].date,testTo:draws.at(-1).date,baseline:{top5:baseline(5),top10:baseline(10)},selectionRule:"只用前半段dev依TOP10中2顆以上比例排序，並列再看TOP10中3顆、TOP5中2顆；後半段holdout只做驗證，不再調參。",devRanking:ranking,results,caution:"歷史開獎具隨機性；大量候選比較仍有多重比較風險。不得自動更新正式預測。"};
fs.writeFileSync("data/recency-windows-v2-539.json",JSON.stringify(report,null,2)+"\n");
console.log(JSON.stringify(report,null,2));
