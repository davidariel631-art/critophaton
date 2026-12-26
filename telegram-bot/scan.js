// TheHaton v2 — bot desde cero. Pocas señales, todas con la misma lógica simple.
// Solo avisa: (1) entrada, (2) cierre, (3) resumen semanal. Nada más.
// Opera en papel: registra cada señal y mide su resultado real (R) para saber si gana.
import fs from 'fs';
import { pathToFileURL } from 'url';
import { nivelesLiquidacion, liquidezTocada, posicionesBallenas } from './factores.js';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const TD_KEY = process.env.TWELVEDATA_KEY || 'afd54daf55834d41ad0b535b16b9f3b4';
const STATE_FILE = process.env.HATON2_STATE || 'telegram-bot/state.json';
const MIN_PTS = +(process.env.HATON2_MIN_PTS || 3);      // puntos mínimos de calidad (0-4) para avisar
const MAX_OPEN = +(process.env.HATON2_MAX_OPEN || 4);
const MIN_RR = 1.5;
const MAX_RR = 4;

// ── Activos ────────────────────────────────────────────────────────────────
export const ACTIVOS = [
  { n: 'BTC', s: 'BTCUSDT', k: 'c' }, { n: 'ETH', s: 'ETHUSDT', k: 'c' },
  { n: 'Oro', s: 'XAUUSDT', alt: 'PAXGUSDT', k: 'c' },
  { n: 'SOL', s: 'SOLUSDT', k: 'c' }, { n: 'BNB', s: 'BNBUSDT', k: 'c' }, { n: 'XRP', s: 'XRPUSDT', k: 'c' },
  { n: 'NVDA', s: 'NVDA', k: 's' }, { n: 'TSLA', s: 'TSLA', k: 's' }, { n: 'AAPL', s: 'AAPL', k: 's' },
];
if (process.env.HATON2_STOCKS === '0') for (let i = ACTIVOS.length - 1; i >= 0; i--) if (ACTIVOS[i].k === 's') ACTIVOS.splice(i, 1);

// ── Modos: qué temporalidad dispara y cuál manda el sesgo ───────────────────
export const MODOS = {
  scalp: { nombre: 'Scalping', tf: '5m',  sesgo: '1h', sesgo2: '4h', maxH: 6 },
  intra: { nombre: 'Intradía', tf: '15m', sesgo: '4h', sesgo2: '1d', maxH: 24 },
  trend: { nombre: 'Tendencia', tf: '1h', sesgo: '4h', sesgo2: '1d', maxH: 120 },
};
const MS = { '5m': 3e5, '15m': 9e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };

// ── Datos ──────────────────────────────────────────────────────────────────
async function getJSON(url, ms = 12000) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
  try { const r = await fetch(url, { signal: ac.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
// vela: {t, o, h, l, c, v, tb}  (tb = volumen de compra agresiva; si no hay dato se estima)
function estTB(o, h, l, c, v) { const r = h > l ? (c - l) / (h - l) : 0.5; return v * r; }
export async function klines(a, tf, limit = 300) {
  const now = Date.now();
  if (a.k === 'c') {
    const syms = [a.s].concat(a.alt ? [a.alt] : []);
    for (const s of syms) {
      try {
        const d = await getJSON(`https://fapi.binance.com/fapi/v1/klines?symbol=${s}&interval=${tf}&limit=${limit}`);
        const c = d.map(k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], tb: +k[9], ct: +k[6] }));
        if (c.length) return c.filter(k => k.ct < now);
      } catch (e) { /* prueba el siguiente */ }
    }
    try { // respaldo Bybit
      const iv = { '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1d': 'D' }[tf];
      const d = await getJSON(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${a.s.replace('XAUUSDT', 'XAUTUSDT')}&interval=${iv}&limit=${Math.min(limit, 1000)}`);
      const c = d.result.list.reverse().map(k => { const o = +k[1], h = +k[2], l = +k[3], cl = +k[4], v = +k[5]; return { t: +k[0], o, h, l, c: cl, v, tb: estTB(o, h, l, cl, v), ct: +k[0] + MS[tf] - 1 }; });
      return c.filter(k => k.ct < now);
    } catch (e) { return null; }
  }
  // acciones (Twelve Data)
  const iv = { '1h': '1h', '4h': '4h', '1d': '1day' }[tf]; if (!iv) return null;
  try {
    const d = await getJSON(`https://api.twelvedata.com/time_series?symbol=${a.s}&interval=${iv}&outputsize=${Math.min(limit, 500)}&timezone=UTC&apikey=${TD_KEY}`);
    if (!d.values) return null;
    const c = d.values.reverse().map(k => { const t = Date.parse(k.datetime.replace(' ', 'T') + 'Z') || Date.parse(k.datetime + 'T00:00:00Z'); const o = +k.open, h = +k.high, l = +k.low, cl = +k.close, v = +k.volume || 0; return { t, o, h, l, c: cl, v, tb: estTB(o, h, l, cl, v), ct: t + MS[tf] - 1 }; });
    return c.filter(k => k.ct < now);
  } catch (e) { return null; }
}
// Dónde entró el OI real: reparte cada aumento de OI por precio, largos/cortos según quién agredió (taker). Las caídas lo reducen.
export function oiEntrada(c1h, oiRows) {
  if (!c1h || c1h.length < 100 || !oiRows || oiRows.length < 50) return null;
  const H = 36e5, oi = new Map(oiRows.map(x => [Math.floor(+x.timestamp / H), +x.sumOpenInterest]));
  const px = c1h[c1h.length - 1].c, w = px * 0.0015, bins = new Map();
  for (let i = Math.max(1, c1h.length - 480); i < c1h.length; i++) {
    const k = c1h[i], a = oi.get(Math.floor(c1h[i - 1].t / H)), b = oi.get(Math.floor(k.t / H)); if (a == null || b == null) continue;
    const d = b - a;
    if (d > 0) { const key = Math.round(((k.h + k.l + k.c) / 3) / w), r = k.v ? k.tb / k.v : 0.5, o = bins.get(key) || { L: 0, S: 0 }; o.L += d * r; o.S += d * (1 - r); bins.set(key, o); }
    else if (d < 0 && a > 0) { const f = 1 + d / a; for (const o of bins.values()) { o.L *= f; o.S *= f; } }
  }
  let bl = null, bs = null;
  for (const [key, o] of bins) { const p = key * w; if (Math.abs(p - px) / px > 0.08) continue; if (!bl || o.L > bl.v) bl = { p, v: o.L }; if (!bs || o.S > bs.v) bs = { p, v: o.S }; }
  return { largos: bl && bl.v > 0 ? bl.p : null, cortos: bs && bs.v > 0 ? bs.p : null };
}
// Flujo (versión corta del Análisis IA): CVD futuros vs spot (48 h), cambio de OI
export function flujo(c1h, spot1h, oiRows) {
  const cvd = a => a.slice(-48).reduce((s, k) => s + (2 * k.tb - k.v), 0);
  const fut = cvd(c1h), sp = spot1h && spot1h.length >= 24 ? cvd(spot1h) : null;
  let oi = null; if (oiRows && oiRows.length > 14) { const a = +oiRows[oiRows.length - 13].sumOpenInterest, b = +oiRows[oiRows.length - 1].sumOpenInterest; if (a > 0) oi = (b / a - 1) * 100; }
  return { fut, sp, oi };
}
async function funding(a) {
  if (a.k !== 'c') return null;
  try { const d = await getJSON(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${a.s}`); return +d.lastFundingRate * 100; } catch (e) { return null; }
}

// ── Indicadores ────────────────────────────────────────────────────────────
export function ema(vals, p) { const k = 2 / (p + 1); const out = []; let e = vals[0]; for (let i = 0; i < vals.length; i++) { e = i === 0 ? vals[0] : vals[i] * k + e * (1 - k); out.push(e); } return out; }
export function atr(c, p = 14) { let a = 0, n = 0; for (let i = Math.max(1, c.length - p); i < c.length; i++) { a += Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c)); n++; } return n ? a / n : 0; }
export function vwap(c) { let pv = 0, vv = 0; for (const k of c) { pv += (k.h + k.l + k.c) / 3 * k.v; vv += k.v; } return vv ? pv / vv : null; }
// POC: precio con más volumen negociado en el período
export function perfil(c, bins = 60, area = 0.7) {
  if (!c || c.length < 6) return null;
  let lo = Infinity, hi = -Infinity; for (const k of c) { lo = Math.min(lo, k.l); hi = Math.max(hi, k.h); }
  if (!(hi > lo)) return null; const w = (hi - lo) / bins, arr = new Array(bins).fill(0);
  for (const k of c) { const a = Math.min(bins - 1, Math.floor((k.l - lo) / w)), b = Math.min(bins - 1, Math.floor((k.h - lo) / w)); const n = b - a + 1; for (let i = a; i <= b; i++) arr[i] += k.v / n; }
  let m = 0; for (let i = 1; i < bins; i++) if (arr[i] > arr[m]) m = i;
  const tot = arr.reduce((x, y) => x + y, 0); let a = m, b = m, acc = arr[m];
  while (acc < tot * area && (a > 0 || b < bins - 1)) { const up = b < bins - 1 ? arr[b + 1] : -1, dn = a > 0 ? arr[a - 1] : -1; if (up >= dn) { b++; acc += arr[b]; } else { a--; acc += arr[a]; } }
  return { poc: lo + (m + 0.5) * w, val: lo + a * w, vah: lo + (b + 1) * w };
}
export function poc(c, bins = 60) {
  if (!c || c.length < 6) return null;
  let lo = Infinity, hi = -Infinity; for (const k of c) { lo = Math.min(lo, k.l); hi = Math.max(hi, k.h); }
  if (!(hi > lo)) return null; const w = (hi - lo) / bins, arr = new Array(bins).fill(0);
  for (const k of c) { const a = Math.min(bins - 1, Math.floor((k.l - lo) / w)), b = Math.min(bins - 1, Math.floor((k.h - lo) / w)); const n = b - a + 1; for (let i = a; i <= b; i++) arr[i] += k.v / n; }
  let m = 0; for (let i = 1; i < bins; i++) if (arr[i] > arr[m]) m = i; return lo + (m + 0.5) * w;
}
// volumen de 3 colores: compra / venta / neutro
export function colorVol(k) { if (!k.v) return 'n'; const r = k.tb / k.v; return r >= 0.56 ? 'c' : r <= 0.44 ? 'v' : 'n'; }
const dayStart = t => Math.floor(t / 864e5) * 864e5;
const weekStart = t => { const d = dayStart(t); const dow = (new Date(d).getUTCDay() + 6) % 7; return d - dow * 864e5; };
const monthStart = t => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };

export function niveles(h1, htf, extra = []) { // h1 = velas de 1h (≥ 720 ideal), htf = velas del timeframe de sesgo
  const now = h1[h1.length - 1].t, L = [];
  const add = (n, p) => { if (p != null && isFinite(p)) L.push({ n, p }); };
  for (const [nm, ini] of [['diario', dayStart(now)], ['semanal', weekStart(now)], ['mensual', monthStart(now)]]) {
    const pf = perfil(h1.filter(k => k.t >= ini)); if (!pf) continue;
    add('POC ' + nm, pf.poc); add('VAH ' + nm, pf.vah); add('VAL ' + nm, pf.val);   // POC + zona de valor (la zona gris)
  }
  add('VWAP 7d', vwap(h1.slice(-168)));
  add('VWAP 30d', vwap(h1.slice(-720)));
  if (htf && htf.length > 55) add('EMA50 ' + htf.tf, ema(htf.map(k => k.c), 50).slice(-1)[0]);
  for (const e of extra) add(e.n, e.p);
  return L;
}
function sesgoDe(c) { // 'L' | 'S' | null  (precio vs EMA50 y pendiente)
  if (!c || c.length < 60) return null; const e = ema(c.map(k => k.c), 50), n = e.length - 1, px = c[n].c;
  if (px > e[n] && e[n] > e[n - 6]) return 'L'; if (px < e[n] && e[n] < e[n - 6]) return 'S'; return null;
}

// ── Estrategia: rebote en un nivel con rechazo + flujo + sesgo ─────────────
// Devuelve una señal o null. Explica por qué en `por`.
export function buscarSenal(modoKey, a, D, fund, off = 0) {
  const M = MODOS[modoKey], tcFull = D[M.tf], tc = tcFull && tcFull.slice(0, tcFull.length - off), hb = D[M.sesgo], h2 = D[M.sesgo2], h1 = D['1h'];
  if (!tc || tc.length < 60 || !hb || !h1 || h1.length < 200) return null;
  const last = tc[tc.length - 1];
  if (Date.now() - tcFull[tcFull.length - 1].ct > MS[M.tf] * 3) return null;                    // datos viejos / mercado cerrado
  const dir = sesgoDe(hb); if (!dir) return null;
  const A = atr(tc); if (!(A > 0)) return null;
  const hbT = hb.slice(); hbT.tf = M.sesgo;
  const Ls = niveles(h1, hbT, D.extra || []); const tol = 0.25 * A;
  const px = last.c; let touched;
  if (dir === 'L') touched = Ls.filter(x => last.l <= x.p + tol && last.l >= x.p - A && last.c > x.p && x.p < px);
  else touched = Ls.filter(x => last.h >= x.p - tol && last.h <= x.p + A && last.c < x.p && x.p > px);
  if (!touched.length) return null;
  if (dir === 'L' && !(last.c > last.o)) return null;                      // vela de rechazo a favor
  if (dir === 'S' && !(last.c < last.o)) return null;
  // flujo: color del volumen de la vela y delta neto de las últimas 3
  const col = colorVol(last); const net3 = tc.slice(-3).reduce((s, k) => s + (2 * k.tb - k.v), 0);
  if (dir === 'L' && !(col !== 'v' && net3 >= 0)) return null;
  if (dir === 'S' && !(col !== 'c' && net3 <= 0)) return null;
  // stop detrás del rechazo y del nivel
  const base = dir === 'L' ? Math.min(last.l, ...touched.map(x => x.p)) : Math.max(last.h, ...touched.map(x => x.p));
  const sl = dir === 'L' ? base - 0.15 * A : base + 0.15 * A, R = Math.abs(px - sl);
  if (!(R > 0) || R > 3 * A) return null;
  // objetivo: primer nivel opuesto con al menos MIN_RR; si no hay, sin espacio → no operar
  const opp = Ls.map(x => x.p).filter(p => dir === 'L' ? p > px : p < px).sort((x, y) => dir === 'L' ? x - y : y - x);
  let tp = null, tpN = null;
  for (const p of opp) { const rr = Math.abs(p - px) / R; if (rr < MIN_RR) continue; if (rr <= MAX_RR) { tp = p; tpN = Ls.find(x => x.p === p).n; } else { tp = dir === 'L' ? px + 3 * R : px - 3 * R; tpN = '3R'; } break; }
  if (tp == null) return null;
  // señal de una vela anterior (el bot corre cada 30 min): vale solo si el precio sigue cerca de la entrada y no tocó stop ni objetivo
  let entry = px, rrF = Math.abs(tp - px) / R;
  if (off > 0) {
    const cur = tcFull[tcFull.length - 1].c; const post = tcFull.slice(tcFull.length - off);
    if (post.some(k => dir === 'L' ? (k.l <= sl || k.h >= tp) : (k.h >= sl || k.l <= tp))) return null;
    if (Math.abs(cur - px) > 0.35 * R) return null;
    const R2 = Math.abs(cur - sl); if (!(R2 > 0)) return null; rrF = Math.abs(tp - cur) / R2; if (rrF < MIN_RR) return null; entry = cur;
  }
  // calidad
  let pts = 0; const por = [];
  por.push('rebote en ' + touched.map(x => x.n).join(' + '));
  if (touched.length >= 2) { pts++; }
  const d2 = sesgoDe(h2); if (d2 === dir) { pts++; por.push(`${M.sesgo2} a favor`); }
  const v30 = Ls.find(x => x.n === 'VWAP 30d'); if (v30 && (dir === 'L' ? px > v30.p : px < v30.p)) { pts++; por.push(dir === 'L' ? 'sobre VWAP 30d' : 'bajo VWAP 30d'); }
  if (fund != null) { const crowded = dir === 'L' ? fund > 0.03 : fund < -0.03; if (fund > 0.06 && dir === 'L' || fund < -0.06 && dir === 'S') return null; if (!crowded) { pts++; por.push('funding sin exceso'); } }
  else pts++;
  const fl = D.flu; if (fl && fl.sp != null) { const f = Math.sign(fl.fut), sp = Math.sign(fl.sp), q = dir === 'L' ? 1 : -1; if (f === q && sp === q) { pts++; por.push('futuros y spot ' + (dir === 'L' ? 'compran' : 'venden')); } else if (f === q && sp === -q) por.push('ojo: solo los futuros empujan (spot en contra)'); else if (f === -q) por.push('ojo: flujo de futuros en contra'); }
  if (fl && fl.oi != null && Math.abs(fl.oi) >= 1.5) por.push(`OI ${fl.oi > 0 ? '+' : ''}${fl.oi.toFixed(1)}% en 12h`);
  const lt = D.lt; if (lt && ((dir === 'L' && lt.tipo !== 'TECHO') || (dir === 'S' && lt.tipo === 'TECHO'))) { pts++; por.push('liquidez barrida (OI ' + (lt.oiCaida >= 0 ? '+' : '') + lt.oiCaida.toFixed(1) + '%)'); }
  por.push(col === (dir === 'L' ? 'c' : 'v') ? (dir === 'L' ? 'volumen comprador' : 'volumen vendedor') : 'volumen sin oposición');
  por.push(`tendencia ${M.sesgo} ${dir === 'L' ? 'arriba' : 'abajo'}`);
  const rr = rrF;
  return { modo: modoKey, activo: a.n, dir, entry, sl, tp, tpN, rr, pts, por, ts: Date.now(), candleT: last.t };
}

// ── Seguimiento de operaciones abiertas (papel) ────────────────────────────
export function evaluar(tr, velas) {
  const sl0 = tr.sl0 ?? tr.sl; let sl = sl0, be = false; const R = Math.abs(tr.entry - sl0);
  const long = tr.dir === 'L';
  for (const k of velas) {
    if (k.ct <= tr.ts) continue;
    const hitSL = long ? k.l <= sl : k.h >= sl, hitTP = long ? k.h >= tr.tp : k.l <= tr.tp;
    if (hitSL) return { fin: true, r: be ? 0 : -1, motivo: be ? 'break-even' : 'stop', be };
    if (hitTP) return { fin: true, r: tr.rr, motivo: 'objetivo', be };
    if (!be && (long ? k.h >= tr.entry + R : k.l <= tr.entry - R)) { be = true; sl = tr.entry; }
  }
  return { fin: false, be };
}

// ── Telegram ───────────────────────────────────────────────────────────────
const fmt = p => p >= 1000 ? p.toLocaleString('en-US', { maximumFractionDigits: 1 }) : p >= 1 ? p.toFixed(2) : p.toPrecision(3);
async function enviar(txt) {
  if (!BOT_TOKEN || !CHAT_ID) { console.log('[sin Telegram]\n' + txt + '\n'); return; }
  try { await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: CHAT_ID, text: txt, parse_mode: 'HTML', disable_web_page_preview: true }) }); }
  catch (e) { console.error('telegram', e.message); }
}
export function msgEntrada(s) {
  const M = MODOS[s.modo], a = s.dir === 'L' ? '▲ LONG' : '▼ SHORT';
  return `<b>${a} ${s.activo}</b> · ${M.nombre} (${M.tf}) · calidad ${s.pts}/7\n` +
    `Entrada <b>${fmt(s.entry)}</b> · Stop <b>${fmt(s.sl)}</b> · Objetivo <b>${fmt(s.tp)}</b> (${s.rr.toFixed(1)}R${s.tpN === "3R" ? "" : ", " + s.tpN})\n` +
    `<i>${s.por.join(' · ')}</i>`;
}
export function msgCierre(t, ev) {
  const M = MODOS[t.modo], R = ev.r;
  return `<b>Cerrada ${t.activo} ${t.dir === 'L' ? 'LONG' : 'SHORT'}</b> · ${M.nombre}: <b>${R > 0 ? '+' : ''}${R.toFixed(1)}R</b> (${ev.motivo})`;
}

// ── Estado ─────────────────────────────────────────────────────────────────
let RAW = {};
function cargar() { try { RAW = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) || {}; } catch (e) { RAW = {}; } const h = RAW.h2 || {}; return { abiertas: [], cerradas: [], visto: {}, enfriar: {}, semana: '', ...h }; }
function guardar(S) { S.cerradas = S.cerradas.slice(-400); const nuevo = JSON.stringify({ h2: S }, null, 1); let viejo = ''; try { viejo = fs.readFileSync(STATE_FILE, 'utf8'); } catch (e) {} if (nuevo !== viejo) { fs.mkdirSync(STATE_FILE.replace(/\/[^/]*$/, '') || '.', { recursive: true }); fs.writeFileSync(STATE_FILE, nuevo); } }
export function estadisticas(cerr, desde = 0) {
  const o = {}; for (const t of cerr.filter(x => x.cierre >= desde)) { const m = (o[t.modo] ||= { n: 0, g: 0, p: 0, be: 0, R: 0 }); m.n++; m.R += t.r; if (t.r > 0) m.g++; else if (t.r < 0) m.p++; else m.be++; } return o;
}
function resumenSemanal(S) {
  const desde = Date.now() - 7 * 864e5, st = estadisticas(S.cerradas, desde), all = estadisticas(S.cerradas);
  const lin = (nombre, m) => m ? `${nombre}: ${m.n} op · ${m.g} ganadas / ${m.p} perdidas · <b>${m.R >= 0 ? '+' : ''}${m.R.toFixed(1)}R</b>` : `${nombre}: sin operaciones`;
  const tot = Object.values(all).reduce((s, m) => ({ n: s.n + m.n, R: s.R + m.R }), { n: 0, R: 0 });
  return `<b>Resumen de la semana</b>\n` + Object.keys(MODOS).map(k => lin(MODOS[k].nombre, st[k])).join('\n') + `\nAcumulado: ${tot.n} op · ${tot.R >= 0 ? '+' : ''}${tot.R.toFixed(1)}R`;
}

let BALL = undefined;
async function ballenas() { if (BALL === undefined) { try { BALL = await posicionesBallenas({ top: 40, minUsd: 1e6 }); } catch (e) { BALL = null; } } return BALL; }
async function netBallenas(nombre) { const b = await ballenas(); if (!b) return null; const key = nombre === 'Oro' ? 'ORO' : nombre; let net = 0; for (const p of Object.values(b)) if (p.a === key) net += p.lado === 'LONG' ? p.usd : -p.usd; return net; }

// ── Principal ──────────────────────────────────────────────────────────────
export async function main() {
  const S = cargar(); const now = Date.now(); const hace = (S.abiertas || []).length;
  const bajar = async a => { const D = {}; const tfs = a.k === 'c' ? ['5m', '15m', '1h', '4h', '1d'] : ['1h', '4h', '1d']; const lim = { '5m': 300, '15m': 300, '1h': 800, '4h': 300, '1d': 300 }; await Promise.all(tfs.map(async tf => { D[tf] = await klines(a, tf, lim[tf]); })); if (a.k === 'c' && D['1h']) { const par = a.s; const [lv, lt, oiR, spot] = await Promise.all([nivelesLiquidacion(a.s, D['1h']).catch(() => null), liquidezTocada(a.s).catch(() => null), getJSON(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${par}&period=1h&limit=500`).catch(() => null), getJSON(`https://api.binance.com/api/v3/klines?symbol=${par}&interval=1h&limit=48`).then(d => d.map(k => ({ t: +k[0], v: +k[5], tb: +k[9] }))).catch(() => null)]); const oe = oiEntrada(D['1h'], oiR); D.flu = flujo(D['1h'], spot, oiR); D.extra = []; if (lv && lv.longsAbajo) D.extra.push({ n: 'Liquidez longs', p: lv.longsAbajo.p }); if (lv && lv.shortsArriba) D.extra.push({ n: 'Liquidez shorts', p: lv.shortsArriba.p }); if (oe && oe.largos) D.extra.push({ n: 'OI largos', p: oe.largos }); if (oe && oe.cortos) D.extra.push({ n: 'OI cortos', p: oe.cortos }); D.lt = lt; } return D; };
  for (const a of ACTIVOS) {
    if (a.k === 's') { const h = new Date().getUTCHours(); if (h < 13 || h > 21) { /* mercado cerrado: solo seguir abiertas */ } }
    let D; try { D = await bajar(a); } catch (e) { continue; }
    if (!D['1h']) continue;
    // 1) seguir operaciones abiertas de este activo
    for (const t of S.abiertas.filter(x => x.activo === a.n)) {
      const lim = MODOS[t.modo].maxH * 36e5; const serie = (now - t.ts > 24 * 36e5 || !D['5m']) ? D['1h'] : D['5m'];
      const ev = evaluar(t, serie);
      if (ev.be) t.be = true;
      if (!ev.fin && now - t.ts > lim) { const px = D['1h'][D['1h'].length - 1].c, R = Math.abs(t.entry - t.sl0), r = (t.dir === 'L' ? px - t.entry : t.entry - px) / R; ev.fin = true; ev.r = Math.max(-1, Math.min(t.rr, r)); ev.motivo = 'tiempo'; }
      if (ev.fin) {
        S.abiertas = S.abiertas.filter(x => x !== t); S.cerradas.push({ ...t, r: +ev.r.toFixed(2), motivo: ev.motivo, cierre: now });
        if (ev.r < 0) S.enfriar[a.n] = now + 2 * 36e5;
        await enviar(msgCierre(t, ev));
      }
    }
    // 2) buscar señales nuevas
    if (S.enfriar[a.n] && now < S.enfriar[a.n]) continue;
    const fund = await funding(a);
    for (const mk of Object.keys(MODOS)) {
      if (a.k === 's' && mk === 'scalp') continue;                            // acciones: sin scalping
      if (S.abiertas.some(x => x.activo === a.n && x.modo === mk)) continue;
      if (S.abiertas.length >= MAX_OPEN) break;
      let s = null; for (let off = 0; off < ({ scalp: 6, intra: 2, trend: 1 })[mk] && !s; off++) s = buscarSenal(mk, a, D, fund, off); if (!s) continue;
      const clave = a.n + mk; if (S.visto[clave] === s.candleT) continue; S.visto[clave] = s.candleT;
      if (s.pts >= MIN_PTS - 1 && ['BTC', 'ETH', 'Oro'].includes(a.n)) { const net = await netBallenas(a.n); if (net != null && Math.abs(net) >= 20e6) { if ((net > 0) === (s.dir === 'L')) { s.pts++; s.por.push('ballenas HL del mismo lado'); } else s.por.push('ojo: ballenas HL en contra'); } }
      if (s.pts < MIN_PTS) continue;
      S.abiertas.push({ ...s, sl0: s.sl }); await enviar(msgEntrada(s));
    }
  }
  // 3) resumen semanal (domingo ~18 ART = 21 UTC), una sola vez
  const d = new Date(); const sem = d.toISOString().slice(0, 10);
  if (d.getUTCDay() === 0 && d.getUTCHours() >= 21 && S.semana !== sem) { S.semana = sem; await enviar(resumenSemanal(S)); }
  guardar(S);
  console.log(`haton2: abiertas ${hace}→${S.abiertas.length}, cerradas ${S.cerradas.length}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error(e); process.exit(1); });
