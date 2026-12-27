// Recolector de datos propios: liquidaciones reales (stream de Binance) + foto del mercado.
// Guarda líneas JSON en ./datos/liq-AAAA-MM-DD.jsonl y ./datos/snap-AAAA-MM-DD.jsonl
import fs from 'fs';
const ESCUCHAR_MS = +(process.env.ESCUCHAR_S || 240) * 1000;
const ACTIVOS = (process.env.ACTIVOS || 'BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT').split(',');
const DIR = process.env.DATOS_DIR || 'datos';
const dia = t => new Date(t).toISOString().slice(0, 10);
fs.mkdirSync(DIR, { recursive: true });
const anexar = (nombre, filas) => { if (!filas.length) return; const por = {}; for (const f of filas) (por[dia(f.t)] ||= []).push(JSON.stringify(f)); for (const [d, l] of Object.entries(por)) fs.appendFileSync(`${DIR}/${nombre}-${d}.jsonl`, l.join('\n') + '\n'); };
const J = (u) => fetch(u, { signal: AbortSignal.timeout(12000) }).then(r => { if (!r.ok) throw new Error(r.status + ' ' + u); return r.json(); });

// ── Foto del mercado (OI, funding, libro agrupado en bandas, long/short de top traders) ──
async function foto(s) {
  const t = Date.now(), o = { t, s };
  const [p, oi, d, ls] = await Promise.all([
    J(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${s}`).catch(() => null),
    J(`https://fapi.binance.com/fapi/v1/openInterest?symbol=${s}`).catch(() => null),
    J(`https://fapi.binance.com/fapi/v1/depth?symbol=${s}&limit=500`).catch(() => null),
    J(`https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=${s}&period=5m&limit=1`).catch(() => null)]);
  if (p) { o.px = +p.markPrice; o.fund = +p.lastFundingRate; o.idx = +p.indexPrice; }
  if (oi) o.oi = +oi.openInterest;
  if (ls && ls[0]) o.ls = +ls[0].longShortRatio;
  if (d && o.px) { const w = o.px * 0.002, agr = (a) => { const m = {}; for (const [pr, q] of a) { const b = Math.round(pr / w) * w; m[b] = (m[b] || 0) + (+q * +pr); } return Object.entries(m).map(([b, v]) => [+(+b).toFixed(2), Math.round(v)]).filter(x => Math.abs(x[0] - o.px) / o.px < 0.04); }; o.bid = agr(d.bids); o.ask = agr(d.asks); }
  return o;
}
// ── Liquidaciones reales: stream público !forceOrder@arr ──
function escucharLiq(ms) {
  return new Promise(res => {
    const out = []; let ws, cerrado = false;
    const fin = () => { if (cerrado) return; cerrado = true; try { ws && ws.close(); } catch (e) { /* nada */ } res(out); };
    setTimeout(fin, ms);
    try {
      ws = new WebSocket('wss://fstream.binance.com/ws/!forceOrder@arr');
      ws.onmessage = ev => { try { const m = JSON.parse(ev.data), o = m.o; if (!o) return; const usd = +o.ap * +o.z || +o.p * +o.q; out.push({ t: +o.T, s: o.s, lado: o.S === 'SELL' ? 'largo' : 'corto', p: +o.ap || +o.p, q: +o.q, usd: Math.round(usd) }); } catch (e) { /* ignora */ } };
      ws.onerror = () => { console.error('ws error'); fin(); }; ws.onclose = () => fin();
    } catch (e) { console.error('ws no disponible:', e.message); fin(); }
  });
}
const [liqs, fotos] = await Promise.all([escucharLiq(ESCUCHAR_MS), (async () => { const a = []; for (const s of ACTIVOS) { const f = await foto(s); if (f.px) a.push(f); } return a; })()]);
// segunda foto al final de la escucha para tener 2 puntos por corrida
const fotos2 = []; for (const s of ACTIVOS) { const f = await foto(s); if (f.px) fotos2.push(f); }
anexar('snap', fotos.concat(fotos2)); anexar('liq', liqs);
console.log(`liquidaciones: ${liqs.length} · fotos: ${fotos.length + fotos2.length}`);
