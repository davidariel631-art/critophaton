// Backtest de la estrategia (AMD/Turtle Soup/Envolvente/Subasta/P3) y de Eliot (ondas de Elliott).
// Usa EXACTAMENTE el mismo código de la app (lo extrae de index.html), así lo medido es lo que ves en pantalla.
// Uso: node telegram-bot/backtest.js [SIMBOLOS=BTC,ETH,PAXG] [TFS=15m,1h,4h] [BARS=6000]
import fs from 'fs';
const arg=(k,d)=>{ const a=process.argv.find(x=>x.startsWith(k+'=')); return a?a.split('=')[1]:(process.env[k]||d); };
const SYMS=arg('SIMBOLOS','BTC,ETH,PAXG').split(',').map(s=>s.trim().toUpperCase());
const TFS=arg('TFS','15m,1h,4h').split(',');
const BARS=+arg('BARS',6000), FEE=+arg('FEE',0.0008), MAXHOLD=+arg('HOLD',60);
const SYNTH=process.env.SYNTH==='1'; // solo para probar el script sin red
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const W={}; new Function('window',html.match(/<script id="krPlayEngine">([\s\S]*?)<\/script>/)[1])(W);
const elCalc=new Function(html.slice(html.indexOf('function elCalc(c){'),html.indexOf('function drawEliot('))+';return elCalc;')();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function klines(sym,tf,n){
  if(SYNTH){ let c=100+Math.random()*50000,a=[],t=1.6e9; const vol=.004; for(let i=0;i<n;i++){ const o=c; c=o*(1+(Math.random()-.5)*vol*2+(process.env.SYNTH_TREND?Math.sin(i/30)*vol*.4:0)); a.push({time:t+i*900,open:o,high:Math.max(o,c)*(1+Math.random()*vol/2),low:Math.min(o,c)*(1-Math.random()*vol/2),close:c,vol:100+Math.random()*50,vc:50}); } return a; }
  let out=[], end=Date.now();
  while(out.length<n){ const r=await fetch(`https://api.binance.com/api/v3/klines?symbol=${sym}USDT&interval=${tf}&limit=1000&endTime=${end}`); if(!r.ok) throw new Error(sym+' '+tf+' HTTP '+r.status); const a=await r.json(); if(!a.length) break; out=a.map(k=>({time:Math.floor(k[0]/1000),open:+k[1],high:+k[2],low:+k[3],close:+k[4],vol:+k[5],vc:+k[9]||0})).concat(out); end=a[0][0]-1; await sleep(120); }
  return out.slice(-n);
}
// simula una operación hacia adelante. Si en la misma vela toca SL y TP, cuenta como pérdida (criterio conservador).
function sim(c,i,dir,e,sl,tp){ const risk=Math.abs(e-sl); if(!(risk>0)||risk/e<0.002) return null; const lg=dir==='LONG';
  for(let k=i+1;k<Math.min(c.length,i+1+MAXHOLD);k++){ const hs=lg?c[k].low<=sl:c[k].high>=sl, ht=lg?c[k].high>=tp:c[k].low<=tp; if(hs) return {r:-1-FEE*e/risk,out:'SL',bars:k-i}; if(ht) return {r:Math.abs(tp-e)/risk-FEE*e/risk,out:'TP',bars:k-i}; }
  const last=c[Math.min(c.length-1,i+MAXHOLD)].close; return {r:(lg?last-e:e-last)/risk-FEE*e/risk,out:'TIEMPO',bars:MAXHOLD}; }
const S0=()=>({n:0,w:0,l:0,t:0,R:0,gw:0,gl:0,dd:0,peak:0,eq:0});
function add(S,x){ S.n++; if(x.out==='TP')S.w++; else if(x.out==='SL')S.l++; else S.t++; S.R+=x.r; if(x.r>0)S.gw+=x.r; else S.gl+=-x.r; S.eq+=x.r; S.peak=Math.max(S.peak,S.eq); S.dd=Math.max(S.dd,S.peak-S.eq); }
const fmt=S=>S.n?`${S.n} ops · acierto ${(100*S.w/S.n).toFixed(0)}% · R prom ${(S.R/S.n).toFixed(2)} · factor ${(S.gl?S.gw/S.gl:S.gw?99:0).toFixed(2)} · peor racha ${S.dd.toFixed(1)}R`:'sin operaciones';
const rep={strat:{},tags:{},eliot:{},by:{}};
for(const sym of SYMS) for(const tf of TFS){
  let c; try{ c=await klines(sym,tf,BARS); }catch(e){ console.error('⚠️',e.message); continue; } if(c.length<500) continue;
  const key=sym+' '+tf, step=tf==='15m'?2:1; let lastSig='', lastEl='';
  const A=rep.by[key]={strat:S0(),eliot:S0()};
  for(let i=400;i<c.length-2;i+=step){ const win=c.slice(Math.max(0,i-499),i+1);
    try{ const r=W._krPlay(win,Math.max(0,win.length-60)); const n=r&&r.now; if(n&&n.dir&&n.e&&n.sl&&n.tp){ const sg=n.dir+Math.floor(i/12); if(sg!==lastSig){ lastSig=sg; const x=sim(c,i,n.dir,n.e,n.sl,n.tp); if(x){ add(A.strat,x); add(rep.strat[tf]??=S0(),x); (n.reasons||[]).forEach(t=>{ const k=String(t).split(' ')[0].slice(0,18); add(rep.tags[k]??=S0(),x); }); } } } }catch(e){}
    try{ const E=elCalc(win); if(E&&E.pts&&E.pts.length&&(E.st==='w3'||E.st==='w4'||E.st==='w5')&&E.inval!=null&&E.targets.length){ const sg=E.st+E.pts[E.pts.length-1].i+E.d; if(sg!==lastEl){ const px=win[win.length-1].close; const dir=E.d===1?'LONG':'SHORT'; const tp=E.targets[Math.min(1,E.targets.length-1)].p; const sl=E.inval; const ok=dir==='LONG'?(sl<px&&tp>px):(sl>px&&tp<px); if(ok){ lastEl=sg; const x=sim(c,i,dir,px,sl,tp); if(x){ add(A.eliot,x); add(rep.eliot[E.st+' '+tf]??=S0(),x); add(rep.eliot['TODAS']??=S0(),x); } } } } }catch(e){}
  }
  console.log(key,'| estrategia:',fmt(A.strat),'| Eliot:',fmt(A.eliot));
}
let md=`# Backtest · ${new Date().toISOString().slice(0,10)}\nSímbolos: ${SYMS.join(', ')} · Temporalidades: ${TFS.join(', ')} · ${BARS} velas c/u · comisión ${(FEE*100).toFixed(2)}% ida y vuelta · salida máx ${MAXHOLD} velas · si toca SL y TP en la misma vela cuenta como pérdida.\n\n`;
md+='## Estrategia (señales de la capa "Estrategia")\n'+Object.entries(rep.strat).map(([k,v])=>`- **${k}**: ${fmt(v)}`).join('\n')+'\n\n### Por motivo de la señal\n'+Object.entries(rep.tags).sort((a,b)=>b[1].n-a[1].n).map(([k,v])=>`- ${k}: ${fmt(v)}`).join('\n')+'\n\n';
md+='## Eliot (entradas en onda 3 / 4 / 5, objetivo 2º, stop en la invalidación)\n'+Object.entries(rep.eliot).map(([k,v])=>`- **${k}**: ${fmt(v)}`).join('\n')+'\n\n## Detalle por símbolo y temporalidad\n'+Object.entries(rep.by).map(([k,v])=>`- ${k} → estrategia: ${fmt(v.strat)} · Eliot: ${fmt(v.eliot)}`).join('\n')+'\n\n> R = ganancia medida en veces el riesgo. Factor > 1.3 y R prom > 0.15 con 100+ operaciones suele ser señal de ventaja real; menos que eso es ruido.\n';
fs.writeFileSync('backtest-report.md',md); console.log('\n'+md);
if(process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,md);
