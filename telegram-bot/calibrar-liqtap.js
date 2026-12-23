// Calibra los umbrales de "liquidez tocada" con historia real (Binance guarda ~30 días de OI en 5m).
// Uso: node telegram-bot/calibrar-liqtap.js [BTC,ETH,SOL]
// Para cada combinación de umbrales mide, tras cada evento, qué pasó en las 2 horas siguientes:
//  - "acierto": el precio se movió 0.4% en la dirección esperada (baja tras un techo, sube tras un suelo)
//    antes de moverse 0.4% en contra.
//  - "base": el mismo acierto en velas tomadas al azar (si el evento no supera la base, no sirve).
import { metricasLiqTap, decidirLiqTap, LIQTAP_P } from './factores.js';

const syms = (process.argv[2] || 'BTC,ETH,SOL').split(',').map(x => x.trim().toUpperCase());
const P5 = 300000, DIAS = 29, FWD = 24, MOV = 0.004;
const get = async u => { const r = await fetch(u); if(!r.ok) throw new Error(r.status + ' ' + u); return r.json(); };

async function bajar(sym){
  const pair = sym + 'USDT', end = Date.now(), start = end - DIAS * 86400000, k = [], oiRows = [];
  for(let t = start; t < end; ){ const a = await get(`https://fapi.binance.com/fapi/v1/klines?symbol=${pair}&interval=5m&startTime=${t}&limit=1500`); if(!a.length) break; k.push(...a); t = a[a.length - 1][0] + P5; }
  for(let t = start; t < end; ){ const a = await get(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${pair}&period=5m&startTime=${t}&endTime=${Math.min(end, t + 500 * P5)}&limit=500`); if(a.length) oiRows.push(...a); t += 500 * P5; }
  const m = new Map(oiRows.map(x => [Math.floor(+x.timestamp / P5), +x.sumOpenInterest]));
  const kk = k.map(x => ({ t:+x[0], o:+x[1], h:+x[2], l:+x[3], c:+x[4], v:+x[7] }));
  return { k: kk, oi: kk.map(b => m.get(Math.floor(b.t / P5)) ?? null) };
}

// +1 si el precio se mueve MOV a favor de `dir` (+1 sube, -1 baja) antes que MOV en contra; 0 si ninguno en FWD velas
function resultado(k, i, dir){
  const e = k[i].c;
  for(let j = i + 1; j <= Math.min(k.length - 1, i + FWD); j++){
    const fav = dir > 0 ? k[j].h >= e * (1 + MOV) : k[j].l <= e * (1 - MOV), con = dir > 0 ? k[j].l <= e * (1 - MOV) : k[j].h >= e * (1 + MOV);
    if(fav && !con) return 1; if(con) return -1; }
  return 0;
}

const datos = {};
for(const s of syms){ try{ datos[s] = await bajar(s); console.log(`${s}: ${datos[s].k.length} velas, OI en ${datos[s].oi.filter(x => x != null).length}`); }catch(e){ console.log(`${s}: no se pudo bajar (${e.message})`); } }
if(!Object.keys(datos).length){ console.log('Sin datos: no hay nada que calibrar.'); process.exit(0); }

// base: acierto "al azar" tomando una vela cada 12 para cada dirección
let bn = 0, bw = 0;
for(const d of Object.values(datos)) for(let i = 60; i < d.k.length - FWD; i += 12) for(const dir of [1, -1]){ const r = resultado(d.k, i, dir); bn++; if(r === 1) bw++; }
const base = bw / (bn || 1);

const MET = {}; // medidas por vela, una sola vez
for(const [s, d] of Object.entries(datos)){ MET[s] = d.k.map((_, i) => (i >= 60 && i < d.k.length - FWD) ? metricasLiqTap(d.k, d.oi, i) : null); }
const filas = [];
for(const oiDrop of [0.5, 0.8, 1.0, 1.5, 2.0]) for(const vol of [1.5, 2, 3]) for(const wick of [0.3, 0.4, 0.5]) for(const acum of [0.5, 1, 2]){
  const P = { ...LIQTAP_P, oiDrop, vol, wick, acum }; let n = 0, w = 0, l = 0;
  for(const [s, d] of Object.entries(datos)){ let ult = -99;
    for(let i = 60; i < d.k.length - FWD; i++){ if(i - ult < 12) continue; const ev = decidirLiqTap(MET[s][i], P); if(!ev) continue; ult = i;
      const r = resultado(d.k, i, ev.tipo === 'TECHO' ? -1 : 1); n++; if(r === 1) w++; else if(r === -1) l++; } }
  if(n >= 8) filas.push({ oiDrop, vol, wick, acum, n, acierto: w / n, contra: l / n, edge: w / n - base });
}
filas.sort((a, b) => (b.edge * Math.sqrt(b.n)) - (a.edge * Math.sqrt(a.n)));
const pct = x => (x * 100).toFixed(0) + '%';
console.log(`\nBase al azar: ${pct(base)} (n=${bn}). Actuales: OI -${LIQTAP_P.oiDrop}% · vol x${LIQTAP_P.vol} · mecha ${LIQTAP_P.wick} · acum ${LIQTAP_P.acum}%`);
console.log('\nMejores combinaciones (ordenadas por ventaja sobre la base y cantidad de eventos):');
filas.slice(0, 10).forEach(f => console.log(`OI -${f.oiDrop}% · vol x${f.vol} · mecha ${f.wick} · acum ${f.acum}% → ${f.n} eventos · acierto ${pct(f.acierto)} · en contra ${pct(f.contra)} · ventaja ${(f.edge * 100).toFixed(0)} pts`));
const act = filas.find(f => f.oiDrop === LIQTAP_P.oiDrop && f.vol === LIQTAP_P.vol && f.wick === LIQTAP_P.wick && f.acum === LIQTAP_P.acum);
console.log('\nLos actuales: ' + (act ? `${act.n} eventos · acierto ${pct(act.acierto)} · ventaja ${(act.edge * 100).toFixed(0)} pts` : 'menos de 8 eventos en la muestra'));
console.log('Ojo: son ~29 días y pocos eventos por combinación. Sirve para descartar umbrales malos, no para prometer un porcentaje.');
