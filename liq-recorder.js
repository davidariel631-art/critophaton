// Graba liquidaciones REALES de varias monedas y 5 exchanges (Binance, Bybit, OKX, BitMEX, Deribit),
// aunque la app esté cerrada. Guarda en la rama "liq-data" del repo (un archivo por moneda: liq-BTC.json),
// sobrescribiendo un solo commit: el repo no crece. Se corre desde GitHub Actions (.github/workflows/liq.yml).
// Prueba local: DRY=1 RUN_MIN=1 node liq-recorder.js
import WebSocket from 'ws';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const COINS = (process.env.COINS || 'BTC,ETH,SOL,XRP,DOGE,BNB,ADA,LINK').split(',');
const RUN_MIN = +(process.env.RUN_MIN || 345);
const FLUSH_S = +(process.env.FLUSH_S || 240);
const KEEP_H = +(process.env.KEEP_H || 168);                 // 7 días
const MIN_USD = +(process.env.MIN_USD || 2000);
const CAP = { BTC: 90000 }, CAP_DEF = 40000;
const REPO = process.env.GITHUB_REPOSITORY || '', TOKEN = process.env.GITHUB_TOKEN || '', DRY = !!process.env.DRY;
const OUT = path.resolve(process.env.OUT_DIR || './liq-out');
const CT = { BTC: .01, ETH: .1, SOL: 1, XRP: 100, DOGE: 1000, BNB: .01, ADA: 100, LINK: 1 };   // contratos OKX (se corrigen por API)
const D = {}, seen = new Set(), status = {}; COINS.forEach(c => D[c] = []);

// evento: [t(seg), precio, usd, long(1/0), exchange]  · long=1 significa que liquidaron un LONG
export function add(coin, x, t, p, u, l) {
  if (!D[coin] || !(p > 0) || !(u >= MIN_USD)) return false;
  const k = coin + x + t + '_' + Math.round(p) + '_' + Math.round(u); if (seen.has(k)) return false; seen.add(k);
  D[coin].push([t, Math.round(p * 10) / 10, Math.round(u), l ? 1 : 0, x]); return true;
}
const sec = ms => Math.floor((+ms || Date.now()) / 1000);
const coinOf = s => { const c = String(s || '').replace(/(USDT|USDC|BUSD|-USDT-SWAP|-USDT|_USDT)$/, ''); return COINS.includes(c) ? c : null; };
export const parseBinance = m => { const o = m && m.o; if (!o) return []; const c = coinOf(o.s); if (!c) return []; const p = +(o.ap > 0 ? o.ap : o.p), q = +o.z || +o.q; return [[c, 'bn', sec(o.T), p, p * q, o.S === 'SELL']]; };
export const parseBybit = m => { if (!m || !m.topic || !/allLiquidation/.test(m.topic)) return []; return (Array.isArray(m.data) ? m.data : [m.data]).map(o => { const c = coinOf(o.s); if (!c) return null; const p = +o.p, q = +o.v; return [c, 'by', sec(o.T), p, p * q, o.S === 'Buy']; }).filter(Boolean); };
export const parseOkx = m => { if (!m || !m.data) return []; const out = []; m.data.forEach(r => { const c = coinOf(r.instId || ''); if (!c) return; (r.details || []).forEach(d => { const p = +d.bkPx; out.push([c, 'ok', sec(d.ts), p, (+d.sz) * (CT[c] || 1) * p, d.posSide ? d.posSide === 'long' : d.side === 'sell']); }); }); return out; };
export const parseBitmex = m => { if (!m || m.table !== 'liquidation' || m.action !== 'insert') return []; return (m.data || []).filter(o => o.symbol === 'XBTUSD' && COINS.includes('BTC')).map(o => ['BTC', 'bm', sec(), +o.price, +o.leavesQty, o.side === 'Sell']); };
export const parseDeribit = m => { if (!m || m.method !== 'subscription' || !m.params) return []; const mm = /^trades\.(BTC|ETH)-PERPETUAL/.exec(m.params.channel || ''); if (!mm || !COINS.includes(mm[1])) return []; return (m.params.data || []).filter(t => t.liquidation).map(t => [mm[1], 'dr', sec(t.timestamp), +t.price, +t.amount, t.direction === 'sell']); };

function connect(x, url, onopen, onmsg) {
  let ws, dead = false, pg;
  const go = () => {
    if (dead) return;
    try { ws = new WebSocket(url); } catch (e) { status[x] = { ok: 0, msg: String(e.message || e) }; setTimeout(go, 15000); return; }
    ws.on('open', () => { status[x] = { ok: 1, at: sec() }; try { onopen && onopen(ws); } catch (e) {} });
    ws.on('message', d => { try { onmsg(JSON.parse(d.toString())).forEach(([c, xx, t, p, u, l]) => add(c, xx, t, p, u, l)); } catch (e) {} });
    ws.on('close', () => { clearInterval(pg); if (!dead) setTimeout(go, 5000); });
    ws.on('error', e => { status[x] = { ok: 0, msg: String(e.message || e).slice(0, 80) }; try { ws.close(); } catch (_) {} });
  };
  go();
  return () => { dead = true; try { ws.close(); } catch (e) {} };
}
function sh(cmd, cwd) { return execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString(); }

function loadOld() {
  if (!REPO || !TOKEN) return;
  try {
    const dir = fs.mkdtempSync('/tmp/liqold-');
    sh(`git clone --depth 1 -b liq-data https://x-access-token:${TOKEN}@github.com/${REPO}.git ${dir}`);
    for (const c of COINS) { const f = path.join(dir, `liq-${c}.json`); if (fs.existsSync(f)) { const j = JSON.parse(fs.readFileSync(f, 'utf8')); (j.ev || []).forEach(e => { if (Array.isArray(e)) { const k = c + e[4] + e[0] + '_' + Math.round(e[1]) + '_' + Math.round(e[2]); seen.add(k); D[c].push(e); } }); } }
    console.log('historial anterior cargado');
  } catch (e) { console.log('sin historial anterior (primera vez)'); }
}
function snap(c) { const lim = sec() - KEEP_H * 3600; D[c] = D[c].filter(e => e[0] >= lim).sort((a, b) => a[0] - b[0]).slice(-(CAP[c] || CAP_DEF)); return { ev: D[c], updated: sec(), status }; }
function flush() {
  fs.mkdirSync(OUT, { recursive: true });
  let n = 0; for (const c of COINS) { const j = snap(c); n += j.ev.length; fs.writeFileSync(path.join(OUT, `liq-${c}.json`), JSON.stringify(j)); }
  console.log(new Date().toISOString(), 'eventos:', n, JSON.stringify(Object.fromEntries(Object.entries(status).map(([k, v]) => [k, v.ok]))));
  if (DRY || !REPO || !TOKEN) return;
  try {
    sh('rm -rf .git', OUT); sh('git init -q && git checkout -q -b liq-data', OUT);
    sh('git config user.email "liq-recorder@users.noreply.github.com" && git config user.name "liq-recorder"', OUT);
    sh('git add -A && git commit -q -m "liq"', OUT);
    sh(`git push -q --force https://x-access-token:${TOKEN}@github.com/${REPO}.git liq-data`, OUT);
    console.log('subido');
  } catch (e) { console.log('error al subir:', String(e.message).slice(0, 200).replace(TOKEN, '***')); }
}

async function main() {
  loadOld();
  for (const c of COINS) { try { const r = await fetch(`https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=${c}-USDT-SWAP`); const j = await r.json(); const v = +(j.data && j.data[0] && j.data[0].ctVal); if (v > 0) CT[c] = v; } catch (e) {} }
  const stops = [
    connect('bn', 'wss://fstream.binance.com/ws/!forceOrder@arr', null, m => parseBinance(m)),
    connect('by', 'wss://stream.bybit.com/v5/public/linear', w => { w.send(JSON.stringify({ op: 'subscribe', args: COINS.map(c => 'allLiquidation.' + c + 'USDT') })); const pg = setInterval(() => { try { w.send('{"op":"ping"}'); } catch (e) {} }, 20000); w.on('close', () => clearInterval(pg)); }, m => parseBybit(m)),
    connect('ok', 'wss://ws.okx.com:8443/ws/v5/public', w => { w.send(JSON.stringify({ op: 'subscribe', args: [{ channel: 'liquidation-orders', instType: 'SWAP' }] })); }, m => parseOkx(m)),
    connect('bm', 'wss://ws.bitmex.com/realtime?subscribe=liquidation', null, m => parseBitmex(m)),
    connect('dr', 'wss://www.deribit.com/ws/api/v2', w => { w.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'public/subscribe', params: { channels: ['BTC', 'ETH'].filter(c => COINS.includes(c)).map(c => `trades.${c}-PERPETUAL.raw`) } })); }, m => parseDeribit(m)),
  ];
  const iv = setInterval(flush, FLUSH_S * 1000);
  await new Promise(r => setTimeout(r, RUN_MIN * 60000));
  clearInterval(iv); stops.forEach(f => f()); flush();
  process.exit(0);
}
if (process.argv[1] && process.argv[1].endsWith('liq-recorder.js')) main();
