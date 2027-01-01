// Graba liquidaciones REALES de varias monedas y 5 exchanges (Binance, Bybit, OKX, BitMEX, Deribit),
// aunque la app esté cerrada. Guarda en la rama "liq-data" del repo (un archivo por moneda: liq-BTC.json),
// sobrescribiendo un solo commit: el repo no crece. Se corre desde GitHub Actions (.github/workflows/liq.yml).
// Además, cada 5 min guarda una foto del mercado por moneda (snap-BTC.json): precio, interés abierto, funding,
// long/short de minoristas y de ballenas, flujo agresivo y profundidad del libro, de cada exchange que responda.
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

// ===== Fotos del mercado (cada SNAP_S segundos) =====
const SNAP_S = +(process.env.SNAP_S || 300), SNAP_KEEP = 2100;   // 7 días a 5 min
const SN = {}; COINS.forEach(c => SN[c] = []);
const jget = async (u) => { try { const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(9000) }); if (!r.ok) return null; return await r.json(); } catch (e) { return null; } };
const num = v => { const n = +v; return isFinite(n) && v !== null && v !== '' && v !== undefined ? n : null; };
const r2 = (v, d = 4) => v == null ? null : Math.round(v * 10 ** d) / 10 ** d;
export const pBinance = (prem, oi, gl, top, tk) => ({
  px: num(prem && prem.markPrice), f: num(prem && prem.lastFundingRate), oi: oi && num(oi.openInterest),
  ls: gl && gl[0] ? r2(num(gl[0].longShortRatio)) : null, lsL: gl && gl[0] ? r2(num(gl[0].longAccount)) : null,
  top: top && top[0] ? r2(num(top[0].longShortRatio)) : null, tk: tk && tk[0] ? r2(num(tk[0].buySellRatio)) : null });
export const pBybit = (tk, ar) => { const t = tk && tk.result && tk.result.list && tk.result.list[0], a = ar && ar.result && ar.result.list && ar.result.list[0];
  return { px: num(t && t.lastPrice), f: num(t && t.fundingRate), oiUsd: num(t && t.openInterestValue), ls: a ? r2(num(a.buyRatio) / num(a.sellRatio)) : null, lsL: a ? r2(num(a.buyRatio)) : null }; };
export const pOkx = (oi, fr, ls, tk) => { const o = oi && oi.data && oi.data[0], f = fr && fr.data && fr.data[0], l = ls && ls.data && ls.data[0], t = tk && tk.data && tk.data[0];
  return { px: num(t && t.last), f: num(f && f.fundingRate), oiUsd: num(o && o.oiUsd), ls: l ? r2(num(l[1])) : null }; };
export const pHyper = (ctx) => ctx ? { px: num(ctx.markPx), f: num(ctx.funding), oiUsd: num(ctx.openInterest) != null && num(ctx.markPx) ? Math.round(num(ctx.openInterest) * num(ctx.markPx)) : null, prem: num(ctx.premium) } : {};
export const pBitget = (tk) => { const t = tk && tk.data && tk.data[0]; return t ? { px: num(t.lastPr), f: num(t.fundingRate), oiUsd: num(t.holdingAmount) && num(t.lastPr) ? Math.round(num(t.holdingAmount) * num(t.lastPr)) : null } : {}; };
export const pGate = (c) => c ? { px: num(c.mark_price), f: num(c.funding_rate), oiUsd: num(c.position_size) && num(c.quanto_multiplier) && num(c.mark_price) ? Math.round(num(c.position_size) * num(c.quanto_multiplier) * num(c.mark_price)) : null } : {};
export const parseHyperTrades = m => (m && m.channel === 'trades' && Array.isArray(m.data)) ? m.data.map(t => [t.coin, t.side === 'B' ? 1 : -1, (+t.px) * (+t.sz)]) : [];
const HV = {}; COINS.forEach(c => HV[c] = { b: 0, s: 0 });
let HLC = null, HLC_AT = 0;
async function hlCtx() { if (HLC && Date.now() - HLC_AT < 60000) return HLC; try { const r = await fetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'metaAndAssetCtxs' }), signal: AbortSignal.timeout(9000) }); const j = await r.json(); const m = {}; (j[0].universe || []).forEach((u, i) => m[u.name] = j[1][i]); HLC = m; HLC_AT = Date.now(); } catch (e) {} return HLC; }
export function depth(bids, asks, px) { if (!px || !bids || !asks) return null; const lo = px * .99, hi = px * 1.01; let b = 0, a = 0; bids.forEach(x => { if (+x[0] >= lo) b += +x[0] * +x[1]; }); asks.forEach(x => { if (+x[0] <= hi) a += +x[0] * +x[1]; }); return [Math.round(b), Math.round(a)]; }
async function snapCoin(c) {
  const S = c + 'USDT', o = { t: sec() };
  const [prem, oi, gl, top, tk, byT, byA, byB, okO, okF, okL, okT, okB, cb, bgT, gtC, hlM] = await Promise.all([
    jget(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${S}`), jget(`https://fapi.binance.com/fapi/v1/openInterest?symbol=${S}`),
    jget(`https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=${S}&period=5m&limit=1`), jget(`https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=${S}&period=5m&limit=1`),
    jget(`https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=${S}&period=5m&limit=1`),
    jget(`https://api.bybit.com/v5/market/tickers?category=linear&symbol=${S}`), jget(`https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=${S}&period=5min&limit=1`), jget(`https://api.bybit.com/v5/market/orderbook?category=linear&symbol=${S}&limit=200`),
    jget(`https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${c}-USDT-SWAP`), jget(`https://www.okx.com/api/v5/public/funding-rate?instId=${c}-USDT-SWAP`),
    jget(`https://www.okx.com/api/v5/rubik/stream/trading-data/long-short-account-ratio?ccy=${c}&period=5m`), jget(`https://www.okx.com/api/v5/market/ticker?instId=${c}-USDT-SWAP`),
    jget(`https://www.okx.com/api/v5/market/books?instId=${c}-USDT-SWAP&sz=400`), jget(`https://api.exchange.coinbase.com/products/${c}-USD/ticker`),
    jget(`https://api.bitget.com/api/v2/mix/market/ticker?symbol=${S}&productType=USDT-FUTURES`), jget(`https://api.gateio.ws/api/v4/futures/usdt/contracts/${c}_USDT`), hlCtx()]);
  const bn = pBinance(prem, oi, gl, top, tk), by = pBybit(byT, byA), ok = pOkx(okO, okF, okL, okT);
  if (bn.px && bn.oi) bn.oiUsd = Math.round(bn.oi * bn.px);
  const px = bn.px || by.px || ok.px || num(cb && cb.price) || pHyper(hlM && hlM[c]).px || pBitget(bgT).px; if (!px) return null;
  o.px = px; o.cb = num(cb && cb.price);
  o.bn = { f: bn.f, oi: bn.oiUsd || null, ls: bn.ls, lsL: bn.lsL, top: bn.top, tk: bn.tk };
  o.by = { f: by.f, oi: by.oiUsd && Math.round(by.oiUsd), ls: by.ls, lsL: by.lsL, bd: depth(byB && byB.result && byB.result.b, byB && byB.result && byB.result.a, px) };
  o.ok = { f: ok.f, oi: ok.oiUsd && Math.round(ok.oiUsd), ls: ok.ls, bd: depth(okB && okB.data && okB.data[0] && okB.data[0].bids, okB && okB.data && okB.data[0] && okB.data[0].asks, px) };
  const hl = pHyper(hlM && hlM[c]), bg = pBitget(bgT), gt = pGate(gtC), hv = HV[c]; HV[c] = { b: 0, s: 0 };
  o.hl = { f: hl.f, oi: hl.oiUsd, prem: hl.prem, vb: Math.round(hv.b), vs: Math.round(hv.s) }; o.bg = { f: bg.f, oi: bg.oiUsd }; o.gt = { f: gt.f, oi: gt.oiUsd };
  o.oi = Math.round((o.bn.oi || 0) + (o.by.oi || 0) + (o.ok.oi || 0) + (hl.oiUsd || 0) + (bg.oiUsd || 0) + (gt.oiUsd || 0));
  if (!o.px && hl.px) o.px = hl.px;
  return o;
}
async function snapAll() { for (const c of COINS) { try { const o = await snapCoin(c); if (o) { SN[c].push(o); if (SN[c].length > SNAP_KEEP) SN[c].splice(0, SN[c].length - SNAP_KEEP); } } catch (e) {} } }

function sh(cmd, cwd) { return execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString(); }

function loadOld() {
  if (!REPO || !TOKEN) return;
  try {
    const dir = fs.mkdtempSync('/tmp/liqold-');
    sh(`git clone --depth 1 -b liq-data https://x-access-token:${TOKEN}@github.com/${REPO}.git ${dir}`);
    for (const c of COINS) { const f = path.join(dir, `liq-${c}.json`); if (fs.existsSync(f)) { const j = JSON.parse(fs.readFileSync(f, 'utf8')); (j.ev || []).forEach(e => { if (Array.isArray(e)) { const k = c + e[4] + e[0] + '_' + Math.round(e[1]) + '_' + Math.round(e[2]); seen.add(k); D[c].push(e); } }); } }
    for (const c of COINS) { const f = path.join(dir, `snap-${c}.json`); if (fs.existsSync(f)) { try { SN[c] = JSON.parse(fs.readFileSync(f, 'utf8')).s || []; } catch (e) {} } }
    console.log('historial anterior cargado');
  } catch (e) { console.log('sin historial anterior (primera vez)'); }
}
function snap(c) { const lim = sec() - KEEP_H * 3600; D[c] = D[c].filter(e => e[0] >= lim).sort((a, b) => a[0] - b[0]).slice(-(CAP[c] || CAP_DEF)); return { ev: D[c], updated: sec(), status }; }
function flush() {
  fs.mkdirSync(OUT, { recursive: true });
  let n = 0; for (const c of COINS) { const j = snap(c); n += j.ev.length; fs.writeFileSync(path.join(OUT, `liq-${c}.json`), JSON.stringify(j)); if (SN[c].length) fs.writeFileSync(path.join(OUT, `snap-${c}.json`), JSON.stringify({ s: SN[c], updated: sec() })); }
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
    connect('hl', 'wss://api.hyperliquid.xyz/ws', w => { COINS.forEach(c => w.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'trades', coin: c } }))); const pg = setInterval(() => { try { w.send('{"method":"ping"}'); } catch (e) {} }, 30000); w.on('close', () => clearInterval(pg)); }, m => { parseHyperTrades(m).forEach(([c, sd, u]) => { const h = HV[c]; if (h) { if (sd > 0) h.b += u; else h.s += u; } }); return []; }),
    connect('dr', 'wss://www.deribit.com/ws/api/v2', w => { w.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'public/subscribe', params: { channels: ['BTC', 'ETH'].filter(c => COINS.includes(c)).map(c => `trades.${c}-PERPETUAL.raw`) } })); }, m => parseDeribit(m)),
  ];
  snapAll(); const sv = setInterval(snapAll, SNAP_S * 1000);
  const iv = setInterval(flush, FLUSH_S * 1000);
  await new Promise(r => setTimeout(r, RUN_MIN * 60000));
  clearInterval(iv); clearInterval(sv); stops.forEach(f => f()); flush();
  process.exit(0);
}
if (process.argv[1] && process.argv[1].endsWith('liq-recorder.js')) main();
