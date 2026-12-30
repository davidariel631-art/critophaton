// Backtest de la estrategia TheHaton (H2) sobre velas históricas de Binance.
// Usa EXACTAMENTE la misma función buscarSenal() del bot (scan.js), no una copia.
// Uso: BACKTEST_H2=1 node telegram-bot/backtest2.js [DIAS=120] [ACTIVOS=BTC,ETH,SOL] [FEE=0.1]
process.env.BACKTEST_H2 = '1';
import fs from 'fs';
const { H2 } = await import('./scan.js');
const arg = (k, d) => (process.argv.find(x => x.startsWith(k + '=')) || '').split('=')[1] || d;
const DIAS = +arg('DIAS', 120), WARM = 45, FEE = +arg('FEE', 0.1) / 100;           // FEE = costo ida y vuelta (comisión + deslizamiento), en %
const SEL = arg('ACTIVOS', 'BTC,ETH,SOL,BNB,XRP,Oro').split(',');
const MS = H2.MS, MODOS = H2.MODOS, LIM = { '5m': 300, '15m': 300, '1h': 800, '4h': 300, '1d': 300 };
const J = async u => { for (let i = 0; i < 4; i++) { try { const r = await fetch(u, { signal: AbortSignal.timeout(20000) }); if (r.ok) return r.json(); } catch (e) { /* reintenta */ } await new Promise(r => setTimeout(r, 800 * (i + 1))); } return null; };
async function bajar(sym, tf, desde, hasta) {
  const out = []; let t = desde;
  while (t < hasta) { const d = await J(`https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=${tf}&startTime=${t}&limit=1500`); if (!d || !d.length) break;
    for (const k of d) out.push({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], tb: +k[9], ct: +k[6] }); t = +d[d.length - 1][0] + MS[tf]; if (d.length < 1500) break; }
  return out;
}
const idxHasta = (a, T) => { let lo = 0, hi = a.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m].ct <= T) { r = m; lo = m + 1; } else hi = m - 1; } return r; };
const fin = Date.now(), ini = fin - (DIAS + WARM) * 864e5, empieza = fin - DIAS * 864e5;
const trades = [];
for (const a of H2.ACTIVOS.filter(x => x.k === 'c' && SEL.includes(x.n))) {
  const D = {}; let simbolo = a.s;
  for (const tf of ['5m', '15m', '1h', '4h', '1d']) { let d = await bajar(a.s, tf, ini, fin); if ((!d || d.length < 50) && a.alt) { simbolo = a.alt; d = await bajar(a.alt, tf, ini, fin); } D[tf] = d || []; }
  if (D['1h'].length < 300) { console.log(`${a.n}: sin datos suficientes, se omite`); continue; }
  // funding histórico real (cada 8 h), en % igual que el bot en vivo
  const FU = []; { let t = ini; while (t < fin) { const d = await J(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${simbolo}&startTime=${t}&limit=1000`); if (!d || !d.length) break; for (const r of d) FU.push({ t: +r.fundingTime, v: +r.fundingRate * 100 }); t = +d[d.length - 1].fundingTime + 1; if (d.length < 1000) break; } }
  const fundEn = T => { let lo = 0, hi = FU.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (FU[m].t <= T) { r = m; lo = m + 1; } else hi = m - 1; } return r < 0 ? null : FU[r].v; };
  console.log(`${a.n}: funding ${FU.length} registros`);
  console.log(`${a.n} (${simbolo}): ${D['5m'].length} velas 5m, ${D['1h'].length} de 1h`);
  for (const mk of Object.keys(MODOS)) {
    const M = MODOS[mk], tc = D[M.tf]; let libreDesde = 0, enfria = 0;
    for (let i = 60; i < tc.length; i++) {
      const T = tc[i].ct; if (tc[i].t < empieza || T < libreDesde || T < enfria) continue;
      globalThis.__BT_NOW = T; const W = {};
      for (const tf of Object.keys(LIM)) { const j = tf === M.tf ? i : idxHasta(D[tf], T); if (j < 0) { W[tf] = []; continue; } W[tf] = D[tf].slice(Math.max(0, j - LIM[tf] + 1), j + 1); }
      const s = H2.buscarSenal(mk, a, W, fundEn(T), 0); if (!s) continue;
      // simular desde la vela siguiente con velas de 5m (igual que el bot)
      const lim = M.maxH * 36e5, f5 = D['5m'], i0 = idxHasta(f5, T) + 1, tr = { dir: s.dir, entry: s.entry, sl: s.sl, sl0: s.sl, tp: s.tp, rr: s.rr, ts: T };
      let res = null; const serie = [];
      for (let q = i0; q < f5.length && f5[q].ct - T <= lim; q++) serie.push(f5[q]);
      if (serie.length < 2 || f5[f5.length - 1].ct - T < lim * 0.2) continue;       // sin futuro suficiente
      const e = H2.evaluar(tr, serie); let cierre = T + lim;
      if (e.fin) { let lo = 1, hi = serie.length; while (lo < hi) { const m = (lo + hi) >> 1; if (H2.evaluar(tr, serie.slice(0, m)).fin) hi = m; else lo = m + 1; } cierre = serie[Math.max(0, lo - 1)].ct; res = { r: e.r, motivo: e.motivo }; }
      else { const px = serie[serie.length - 1].c, R0 = Math.abs(s.entry - s.sl), r = (s.dir === 'L' ? px - s.entry : s.entry - px) / R0; res = { r: Math.max(-1, Math.min(s.rr, r)), motivo: 'tiempo' }; }
      const R = Math.abs(s.entry - s.sl), costo = s.entry * FEE / R; const rNeto = res.r - costo;
      trades.push({ activo: a.n, modo: mk, dir: s.dir, t: T, pts: s.pts, nivel: s.por[0].replace('rebote en ', ''), rr: +s.rr.toFixed(2), r: +res.r.toFixed(2), rNeto: +rNeto.toFixed(2), motivo: res.motivo, cierre });
      libreDesde = cierre; if (rNeto < 0) enfria = cierre + 2 * 36e5;
    }
  }
}
// ── Estadísticas ──
const gan = a => a.filter(x => x.rNeto > 0.05).length, per = a => a.filter(x => x.rNeto < -0.05).length;
const pf = a => { const g = a.filter(x => x.rNeto > 0).reduce((s, x) => s + x.rNeto, 0), p = -a.filter(x => x.rNeto < 0).reduce((s, x) => s + x.rNeto, 0); return p ? g / p : (g ? Infinity : 0); };
const dd = a => { let e = 0, pk = 0, m = 0; for (const x of a.slice().sort((p, q) => p.cierre - q.cierre)) { e += x.rNeto; pk = Math.max(pk, e); m = Math.max(m, pk - e); } return m; };
const fila = (n, a) => a.length ? `| ${n} | ${a.length} | ${(gan(a) / Math.max(1, gan(a) + per(a)) * 100).toFixed(0)}% | ${(a.reduce((s, x) => s + x.rNeto, 0) / a.length).toFixed(2)} | ${pf(a).toFixed(2)} | ${a.reduce((s, x) => s + x.rNeto, 0).toFixed(1)} | ${dd(a).toFixed(1)} |` : `| ${n} | 0 | | | | | |`;
const grupo = (arr, f) => { const m = {}; for (const t of arr) (m[f(t)] ||= []).push(t); return Object.entries(m).sort((a, b) => String(a[0]).localeCompare(String(b[0]))); };
const CAB = '| Grupo | Operaciones | Acierto* | R neto prom. | Factor de ganancia | R total | Peor racha (R) |\n|---|---|---|---|---|---|---|\n';
const tabla = (tit, arr, f) => `\n### ${tit}\n` + CAB + grupo(arr, f).map(([k, a]) => fila(k, a)).join('\n') + '\n';
const orden = trades.slice().sort((a, b) => a.t - b.t), tCorte = (orden[Math.floor(orden.length * 0.6)] || { t: 0 }).t, minPts = +arg('MINPTS', 3);
const base = trades.filter(x => x.pts >= minPts);
let md = `# Backtest TheHaton (H2) · ${DIAS} días · costo ida y vuelta ${(FEE * 100).toFixed(2)}%\n\nUsa la misma función buscarSenal() del bot. Entrada al cierre de la vela de señal; stop, objetivo y break-even a +1R simulados con velas de 5m; duración máxima por modo. Sin funding.\n\n**Limitaciones:** incluye el funding real histórico, pero no los puntos de flujo spot/futuros, liquidez barrida ni ballenas (no hay histórico), ni el bloqueo por noticias. *Acierto excluye break-even.\n\n## Total (calidad >= ${minPts})\n` + CAB + fila('Todo', base) + '\n' + fila('Primer 60% (entrenamiento)', base.filter(x => x.t <= tCorte)) + '\n' + fila('Último 40% (fuera de muestra)', base.filter(x => x.t > tCorte)) + '\n';
md += tabla('Por modo', base, t => t.modo) + tabla('Por activo', base, t => t.activo) + tabla('Por dirección', base, t => t.dir === 'L' ? 'Long' : 'Short') + tabla('Por nivel donde rebotó', base, t => t.nivel.split(' + ')[0]) + tabla('Por calidad, sin filtro', trades, t => t.pts);
fs.mkdirSync('backtest-out', { recursive: true }); fs.writeFileSync('backtest-out/informe.md', md); fs.writeFileSync('backtest-out/operaciones.json', JSON.stringify(trades));
console.log(md);
