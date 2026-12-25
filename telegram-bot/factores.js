// Factores nuevos de TheHaton en MODO OBSERVACIÓN.
// Calculan POC semanal/mensual, VWAP de 7 días y un detector de ping-pong entre ambos POC,
// y guardan junto a cada señal qué decía cada factor. NO bloquean ni abren operaciones:
// primero se mide con datos reales cuáles separan ganadoras de perdedoras (ver state.shadowFx).
// Todo está pensado para fallar en silencio: si algo da error, el bot sigue como antes.
//
// Velas: { t (ms), o, h, l, c, v } igual que el resto del motor.

const DAY = 86400000;

// Perfil de volumen ESTIMADO: reparte el volumen de cada vela entre los precios que toca
// (no hay trades reales por precio en velas). POC/VAH/VAL son aproximaciones.
export function perfilVolumen(candles, N = 48, areaPct = 0.7){
  if(!candles || candles.length < 5) return null;
  let lo = Infinity, hi = -Infinity;
  for(const x of candles){ if(x.l < lo) lo = x.l; if(x.h > hi) hi = x.h; }
  if(!(hi > lo)) return null;
  const st = (hi - lo) / N, pf = new Array(N).fill(0);
  for(const x of candles){
    const a = Math.max(0, Math.floor((x.l - lo) / st)), b = Math.min(N - 1, Math.floor((x.h - lo) / st));
    const r = (x.v || 0) / (b - a + 1);
    for(let q = a; q <= b; q++) pf[q] += r;
  }
  let pi = 0; for(let q = 1; q < N; q++) if(pf[q] > pf[pi]) pi = q;
  const total = pf.reduce((s, v) => s + v, 0); if(!(total > 0)) return null;
  let a = pi, b = pi, acc = pf[pi];
  while(acc < total * areaPct && (a > 0 || b < N - 1)){
    const up = b < N - 1 ? pf[b + 1] : -1, dn = a > 0 ? pf[a - 1] : -1;
    if(up >= dn){ b++; acc += pf[b]; } else { a--; acc += pf[a]; }
  }
  return { poc: lo + (pi + 0.5) * st, vah: lo + (b + 1) * st, val: lo + a * st, lo, hi, estimado: true };
}

export function pocVentana(candles, dias){
  if(!candles || !candles.length) return null;
  const fin = candles[candles.length - 1].t, ini = fin - dias * DAY;
  const seg = candles.filter(x => x.t >= ini);
  return { ...(perfilVolumen(seg) || {}), velas: seg.length, cubreDias: seg.length ? (fin - seg[0].t) / DAY : 0 };
}

export function vwapVentana(candles, dias){
  if(!candles || !candles.length) return null;
  const fin = candles[candles.length - 1].t, ini = fin - dias * DAY; let pv = 0, vv = 0;
  for(const x of candles){ if(x.t < ini) continue; pv += ((x.h + x.l + x.c) / 3) * (x.v || 0); vv += (x.v || 0); }
  return vv > 0 ? pv / vv : null;
}

export function atr(candles, n = 14){
  if(!candles || candles.length < n + 1) return null; let s = 0;
  for(let i = candles.length - n; i < candles.length; i++){ const c = candles[i], p = candles[i - 1]; s += Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c)); }
  return s / n;
}

// Ping-pong: el precio rebota entre el POC de 7 días y el POC de 30 días.
// "formado" = el rango es lo bastante ancho, el precio tocó AMBOS extremos al menos una vez cada uno
// con alternancia (al menos 3 toques en total) y no hubo cierres fuera del rango (con tolerancia) en las últimas 72 h.
// Entrada: cuando el precio vuelve a un extremo después de haber tocado el otro. Objetivo: el extremo opuesto.
export function pingPong(c1h, c4h){
  try{
    if(!c1h || c1h.length < 120 || !c4h || c4h.length < 60) return null;
    const p7 = pocVentana(c1h, 7), p30 = pocVentana(c4h, 30);
    if(!p7 || !p30 || !p7.poc || !p30.poc || p30.cubreDias < 20) return null;
    const a1 = atr(c1h, 14), a4 = atr(c4h, 14), px = c1h[c1h.length - 1].c; if(!a1 || !a4) return null;
    const lo = Math.min(p7.poc, p30.poc), hi = Math.max(p7.poc, p30.poc), W = hi - lo;
    const out = { poc7: p7.poc, poc30: p30.poc, lo, hi, ancho: W, anchoPct: W / px * 100, estado: 'no' };
    if(W < Math.max(2 * a1, 0.5 * a4)){ out.motivo = 'POC 7d y POC 30d demasiado juntos (no hay rango para rebotar)'; return out; }
    const tol = Math.max(0.12 * W, 0.4 * a1), ult = c1h.slice(-72);
    // toques alternados
    let ultimoLado = null, toques = 0; const seq = [];
    for(const x of ult){
      const tocaLo = x.l <= lo + tol, tocaHi = x.h >= hi - tol;
      const lado = tocaLo && !tocaHi ? 'lo' : tocaHi && !tocaLo ? 'hi' : null;
      if(lado && lado !== ultimoLado){ seq.push(lado); ultimoLado = lado; toques++; }
    }
    const fuera = ult.some(x => x.c > hi + tol * 2 || x.c < lo - tol * 2);
    out.toques = toques; out.secuencia = seq.join('>'); out.fuera = fuera;
    const dosLados = seq.includes('lo') && seq.includes('hi');
    if(fuera){ out.estado = 'roto'; out.motivo = 'el precio cerró fuera del rango en las últimas 72 h'; return out; }
    if(!dosLados){ out.estado = 'no'; out.motivo = 'solo tocó un extremo: todavía no es un ping-pong'; return out; }
    out.estado = toques >= 3 ? 'formado' : 'formando';
    // Señal: precio en un extremo y el último toque fue en el otro (o es el primero de la alternancia)
    const cercaLo = px <= lo + tol, cercaHi = px >= hi - tol;
    const previo = seq.length >= 2 ? seq[seq.length - 2] : null; // lado anterior al toque actual
    let dir = null;
    if(cercaLo && previo !== 'lo') dir = 'LONG'; else if(cercaHi && previo !== 'hi') dir = 'SHORT';
    if(out.estado === 'formado' && dir){
      const stop = dir === 'LONG' ? lo - Math.max(0.3 * W, a1) : hi + Math.max(0.3 * W, a1);
      const tp1 = dir === 'LONG' ? hi - 0.1 * W : lo + 0.1 * W;
      const riesgo = Math.abs(px - stop), premio = Math.abs(tp1 - px), rr = riesgo > 0 ? premio / riesgo : 0;
      out.senal = { dir, entrada: px, stop, tp1, rr: +rr.toFixed(2), valida: rr >= 1.2 };
    }
    return out;
  }catch(e){ return null; }
}

// Foto de todos los factores en el momento de una señal (ligera, para no inflar state.json)
export function fotoFactores({ c1h, c4h, result, mmd, regimen }){
  const f = {};
  try{
    const px = c1h && c1h.length ? c1h[c1h.length - 1].c : null;
    const p7 = c1h ? pocVentana(c1h, 7) : null, p30 = c4h ? pocVentana(c4h, 30) : null, v7 = c1h ? vwapVentana(c1h, 7) : null;
    const r = x => (x == null || !isFinite(x)) ? null : +(+x).toPrecision(6);
    f.px = r(px); f.poc7 = r(p7 && p7.poc); f.poc30 = r(p30 && p30.poc); f.vah30 = r(p30 && p30.vah); f.val30 = r(p30 && p30.val); f.vwap7 = r(v7);
    if(px){ f.vsPoc7 = f.poc7 ? (px > f.poc7 ? 'arriba' : 'abajo') : null; f.vsPoc30 = f.poc30 ? (px > f.poc30 ? 'arriba' : 'abajo') : null; f.vsVwap7 = f.vwap7 ? (px > f.vwap7 ? 'arriba' : 'abajo') : null; }
    const pp = pingPong(c1h, c4h); if(pp){ f.pp = { estado: pp.estado, toques: pp.toques, seq: pp.secuencia, anchoPct: r(pp.anchoPct), senal: pp.senal ? pp.senal.dir : null }; }
    if(result && result.metrics){ const m = result.metrics; f.rsi = r(m.lastRSI); f.macdH = r(m.lastHist); f.funding = r(m.funding); try{ f.div = m.divergencia ? JSON.stringify(m.divergencia).slice(0, 140) : null; }catch(e){} }
    if(result){ try{ f.cvd = result.cvd ? JSON.stringify(result.cvd).slice(0, 160) : null; }catch(e){} f.fase = result.recommendation; }
    if(mmd !== undefined) f.mmd = mmd ? { lado: mmd.lado, lideraBTC: mmd.lideraA } : null;
    if(regimen) f.regimen = regimen.tipo + (regimen.dir ? ':' + regimen.dir : '');
  }catch(e){}
  return f;
}

// Evalúa (24 h después) las señales de ping-pong registradas, igual que las señales sombra.
export async function evaluarShadowFx(state, fetchTokenData){
  const lista = (state.shadowFx || []).filter(s => !s.evaluada && (Date.now() - s.detectadaEn) > 24 * 3600 * 1000);
  for(const s of lista.slice(0, 8)){
    try{
      const d = await fetchTokenData(s.symbol, '15m');
      if(!d || !d.candles || !d.candles.length){ s.evaluada = true; s.resultado = 'sin datos'; continue; }
      const desde = d.candles.filter(v => v.t >= s.detectadaEn); if(desde.length < 4) continue;
      let tp = false, sl = false;
      for(const v of desde){
        if(s.dir === 'LONG'){ if(v.l <= s.stop){ sl = true; break; } if(v.h >= s.tp1){ tp = true; break; } }
        else { if(v.h >= s.stop){ sl = true; break; } if(v.l <= s.tp1){ tp = true; break; } }
      }
      s.evaluada = true; s.evaluadaEn = Date.now(); s.resultado = tp ? 'habría ganado' : sl ? 'habría perdido' : 'sin definir';
    }catch(e){}
    await new Promise(r => setTimeout(r, 250));
  }
  const ev = (state.shadowFx || []).filter(s => s.evaluada && ['habría ganado', 'habría perdido'].includes(s.resultado));
  if(ev.length >= 5){ const g = ev.filter(s => s.resultado === 'habría ganado').length; console.log(`  → Ping-pong (observación): ${ev.length} evaluadas, ${(g / ev.length * 100).toFixed(0)}% habrían ganado.`); }
}

// ── Niveles de liquidación estimados (mismo método que la capa "Niveles de liquidación en el tiempo" de la app) ──
// Cada suba de Open Interest en una vela se reparte entre longs/shorts según dónde cerró la vela y entre
// apalancamientos 10/25/50/100x; el nivel "vive" hasta que el precio lo toca. Es una ESTIMACIÓN, no datos del exchange.
const LV_LEV = [[10, .30], [25, .30], [50, .25], [100, .15]], LV_MM = 0.005;
export async function nivelesLiquidacion(symbol, c1h){
  try{
    if(!c1h || c1h.length < 60) return null;
    const pair = String(symbol).toUpperCase().replace(/USDT$/, '') + 'USDT';
    const r = await fetch(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${pair}&period=1h&limit=500`);
    if(!r.ok) return null; const rows = await r.json(); if(!Array.isArray(rows) || rows.length < 20) return null;
    const H = 3600000, oi = new Map(rows.map(x => [Math.floor(+x.timestamp / H), +x.sumOpenInterest]));
    const oiAt = t => oi.get(Math.floor(t / H));
    const n = c1h.length, from = Math.max(1, n - 480), all = [];
    for(let i = from; i < n; i++){
      const a = oiAt(c1h[i-1].t), b = oiAt(c1h[i].t); if(a == null || b == null) continue; const d = b - a; if(!(d > 0)) continue;
      const k = c1h[i], px = (k.h + k.l + k.c) / 3, usd = d * px, rg = (k.h - k.l) || 1, pL = Math.min(1, Math.max(0, (k.c - k.l) / rg));
      for(const [lev, w] of LV_LEV) for(const side of ['L', 'S']){
        const u = usd * w * (side === 'L' ? pL : 1 - pL); if(!(u > 0)) continue;
        const p = side === 'L' ? k.c * (1 - 1 / lev + LV_MM) : k.c * (1 + 1 / lev - LV_MM); let tocado = false;
        for(let q = i + 1; q < n; q++){ if(side === 'L' ? c1h[q].l <= p : c1h[q].h >= p){ tocado = true; break; } }
        if(!tocado) all.push({ p, usd: u, side });
      }
    }
    if(!all.length) return null;
    const px = c1h[n-1].c, L = all.filter(x => x.side === 'L'), S = all.filter(x => x.side === 'S');
    // se agrupan niveles cercanos (bandas de 0.5% de precio) para medir cuánto se acumula en una misma zona
    const zonas = arr => { const m = new Map(); for(const x of arr){ const k = Math.round(Math.log(x.p) / 0.005), z = m.get(k) || { pu: 0, usd: 0 }; z.pu += x.p * x.usd; z.usd += x.usd; m.set(k, z); } return [...m.values()].map(z => ({ p: z.pu / z.usd, usd: z.usd })); };
    const top = (arr, arriba) => zonas(arr.filter(x => arriba ? x.p > px : x.p < px)).sort((x, y) => y.usd - x.usd)[0] || null;
    const sum = a => a.reduce((s, x) => s + x.usd, 0);
    const f = x => x ? { p: x.p, usd: x.usd, dist: (x.p - px) / px * 100 } : null;
    return { px, longsAbajo: f(top(L, false)), shortsArriba: f(top(S, true)), usdL: sum(L), usdS: sum(S), nL: L.length, nS: S.length };
  }catch(e){ return null; }
}
export function lineaLiquidaciones(lv){
  if(!lv) return '';
  const M = v => v >= 1e9 ? (v/1e9).toFixed(2) + 'B' : v >= 1e6 ? (v/1e6).toFixed(1) + 'M' : (v/1e3).toFixed(0) + 'K';
  const sg = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1) + '%';
  const p = [];
  if(lv.shortsArriba) p.push(`Shorts arriba ≈ $${M(lv.shortsArriba.usd)} en ${lv.shortsArriba.p.toPrecision(6)} (${sg(lv.shortsArriba.dist)})`);
  if(lv.longsAbajo) p.push(`Longs abajo ≈ $${M(lv.longsAbajo.usd)} en ${lv.longsAbajo.p.toPrecision(6)} (${sg(lv.longsAbajo.dist)})`);
  const dom = lv.usdL > lv.usdS * 1.15 ? 'más longs que shorts por liquidar' : lv.usdS > lv.usdL * 1.15 ? 'más shorts que longs por liquidar' : 'longs y shorts parejos';
  return p.join('\n') + `\nBalance: ${dom} (estimado)`;
}

// ── Volatilidad implícita (Deribit): curva por vencimiento + skew puts/calls ──
const MESES = { JAN:0, FEB:1, MAR:2, APR:3, MAY:4, JUN:5, JUL:6, AUG:7, SEP:8, OCT:9, NOV:10, DEC:11 };
export function resumenVolImplicita(res){
  try{
    if(!Array.isArray(res) || res.length < 20) return null;
    const por = new Map(); let spot = null;
    for(const x of res){
      const m = /^[A-Z]+-(\d{1,2})([A-Z]{3})(\d{2})-(\d+)-([CP])$/.exec(x.instrument_name || ''); if(!m || !(x.mark_iv > 0)) continue;
      const f = Date.UTC(2000 + +m[3], MESES[m[2]], +m[1], 8), k = +m[4]; if(x.underlying_price) spot = x.underlying_price;
      const e = por.get(f) || []; e.push({ k, tipo: m[5], iv: x.mark_iv, oi: x.open_interest || 0 }); por.set(f, e);
    }
    if(!spot) return null; const ahora = Date.now(), out = [];
    for(const [f, arr] of [...por.entries()].sort((a, b) => a[0] - b[0])){
      const dias = (f - ahora) / 864e5; if(dias < 1.5) continue;
      const cerca = (obj, tgt, t) => arr.filter(o => o.tipo === t).sort((a, b) => Math.abs(a.k - tgt) - Math.abs(b.k - tgt))[0];
      const atmC = cerca(0, spot, 'C'), atmP = cerca(0, spot, 'P'); if(!atmC || !atmP) continue;
      const p95 = cerca(0, spot * 0.95, 'P'), c105 = cerca(0, spot * 1.05, 'C');
      out.push({ f, dias, atm: (atmC.iv + atmP.iv) / 2, skew: p95 && c105 ? p95.iv - c105.iv : null, oi: arr.reduce((s, o) => s + o.oi, 0) });
      if(out.length >= 5) break;
    }
    if(out.length < 2) return null; return { spot, exp: out };
  }catch(e){ return null; }
}
export async function volImplicita(cur = 'BTC'){
  try{ const r = await fetch(`https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${cur}&kind=option`); if(!r.ok) return null; return resumenVolImplicita((await r.json()).result); }catch(e){ return null; }
}
export function textoVolImplicita(v){
  if(!v) return '';
  const e = v.exp, a = e[0], z = e[e.length - 1], fmt = d => new Date(d.f).toLocaleDateString('es-AR', { day: '2-digit', month: 'short', timeZone: 'UTC' });
  const curva = e.map(d => `${fmt(d)} ${d.atm.toFixed(0)}%`).join(' · ');
  const estr = a.atm > z.atm * 1.03 ? 'invertida (el mercado paga más por protegerse a corto plazo: señal de tensión)' : z.atm > a.atm * 1.03 ? 'normal (más incertidumbre a largo plazo: mercado tranquilo)' : 'plana';
  const sk = a.skew; let skT = '';
  if(sk != null) skT = sk > 4 ? `Skew ${sk.toFixed(1)} pts: los puts cuestan más que los calls, el mercado se está cubriendo contra una caída.` : sk < -2 ? `Skew ${sk.toFixed(1)} pts: los calls cuestan más que los puts, hay demanda por subas.` : `Skew ${sk.toFixed(1)} pts: sin sesgo claro entre puts y calls.`;
  return `Volatilidad implícita (ATM): ${curva}\nCurva ${estr}.${skT ? '\n' + skT : ''}`;
}

// ═══ LIQUIDEZ TOCADA ═══
// Confirma en tiempo real que el precio llegó a una zona de liquidez (stops de la multitud) y la barrió:
//  1) venía acumulándose Open Interest durante el tramo (posiciones del lado contrario apiladas),
//  2) el precio supera el extremo previo con una mecha (barrido) y cierra de vuelta,
//  3) el OI cae fuerte de golpe (cierres/liquidaciones forzadas) con volumen anormal.
// TECHO: se barrieron stops de shorts (compra forzada) → momento de tomar ganancias en largos.
// SUELO: se barrieron stops de longs (venta forzada) → momento de tomar ganancias en cortos.
export const LIQTAP_P = { W: 6, prior: 40, oiDrop: 1.0, vol: 2.0, wick: 0.4, acum: 1.0 };

// Medidas crudas en la vela `end` (inclusive). Se separan de la decisión para poder calibrar rápido.
export function metricasLiqTap(k, oi, end, P = LIQTAP_P){
  const n = end + 1, W = P.W; if(n < W + P.prior + 1) return null;
  const prior = k.slice(n - W - P.prior, n - W), win = k.slice(n - W);
  const avgV = prior.reduce((s, b) => s + b.v, 0) / prior.length || 1;
  const oiPrior = oi.slice(n - W - P.prior, n - W).filter(x => x != null), oiNow = oi[end];
  if(oiPrior.length < P.prior / 2 || oiNow == null) return null;
  const oiPeak = Math.max(...oiPrior, ...oi.slice(n - W, n).filter(x => x != null)), oiStart = oiPrior[0];
  const hiPrev = Math.max(...prior.map(b => b.h)), loPrev = Math.min(...prior.map(b => b.l));
  const hiW = Math.max(...win.map(b => b.h)), loW = Math.min(...win.map(b => b.l));
  const px = k[end].c;
  return { px, hiW, loW, barreTecho: hiW > hiPrev && px < hiW, barreSuelo: loW < loPrev && px > loW,
    acumulo: (oiPeak / oiStart - 1) * 100, caida: (oiNow / oiPeak - 1) * 100,
    volX: Math.max(...win.map(b => b.v)) / avgV,
    wickUp: Math.max(...win.map(b => (b.h - Math.max(b.o, b.c)) / ((b.h - b.l) || 1))),
    wickDn: Math.max(...win.map(b => (Math.min(b.o, b.c) - b.l) / ((b.h - b.l) || 1))) };
}

export function decidirLiqTap(m, P = LIQTAP_P){
  if(!m) return null;
  const techo = m.barreTecho && m.wickUp >= P.wick, suelo = m.barreSuelo && m.wickDn >= P.wick;
  const tipo = techo && !suelo ? 'TECHO' : suelo && !techo ? 'SUELO' : null; if(!tipo) return null;
  const okOI = m.caida <= -P.oiDrop, okVol = m.volX >= P.vol, okAcum = m.acumulo >= P.acum;
  if(!((okOI && okVol) || (okOI && okAcum) || (okVol && okAcum && m.caida <= -P.oiDrop / 2))) return null;
  const puntos = [okOI, okVol, okAcum].filter(Boolean).length;
  return { tipo, precio: m.px, nivel: tipo === 'TECHO' ? m.hiW : m.loW, oiCaida: m.caida, oiAcumulo: m.acumulo, volX: m.volX,
           mecha: tipo === 'TECHO' ? m.wickUp : m.wickDn, confianza: puntos === 3 ? 'ALTA' : 'MEDIA' };
}

export function evaluarLiqTap(k, oi, end, P = LIQTAP_P){ return decidirLiqTap(metricasLiqTap(k, oi, end, P), P); }

export async function liquidezTocada(symbol){
  try{
    const pair = String(symbol).toUpperCase().replace(/USDT$/, '') + 'USDT';
    const [rk, ro] = await Promise.all([
      fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${pair}&interval=5m&limit=80`),
      fetch(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${pair}&period=5m&limit=80`)
    ]);
    if(!rk.ok || !ro.ok) return null;
    const k = (await rk.json()).map(x => ({ t:+x[0], o:+x[1], h:+x[2], l:+x[3], c:+x[4], v:+x[7] }));
    const oiRows = await ro.json(); if(k.length < 60 || !Array.isArray(oiRows) || oiRows.length < 40) return null;
    const P5 = 300000, oiMap = new Map(oiRows.map(x => [Math.floor(+x.timestamp / P5), +x.sumOpenInterest]));
    return evaluarLiqTap(k, k.map(b => oiMap.get(Math.floor(b.t / P5)) ?? null), k.length - 1);
  }catch(e){ return null; }
}

export function textoLiquidezTocada(lt, simbolo, f = x => x){
  if(!lt) return '';
  const techo = lt.tipo === 'TECHO';
  return `<b>${simbolo} · Liquidez tocada (${techo ? 'techo' : 'suelo'})</b>\n` +
    `Barrió ${techo ? 'los máximos' : 'los mínimos'} hasta ${f(lt.nivel)} y volvió a ${f(lt.precio)}.\n` +
    `OI venía ${lt.oiAcumulo >= 0 ? '+' : ''}${lt.oiAcumulo.toFixed(1)}% y cayó ${Math.abs(lt.oiCaida).toFixed(1)}% · volumen ×${lt.volX.toFixed(1)} · mecha ${(lt.mecha * 100).toFixed(0)}%\n` +
    `Los stops de los ${techo ? 'cortos' : 'largos'} fueron la compra/venta forzada del movimiento: ${techo ? 'zona para tomar ganancias en largos' : 'zona para tomar ganancias en cortos'}. Confianza ${lt.confianza}.`;
}

// ═══ BALLENAS EN HYPERLIQUID ═══
// Sigue las posiciones abiertas de las billeteras más grandes del leaderboard público en BTC, ETH,
// oro e índices (mercados builder-deployed). Compara con la foto anterior y avisa cambios.
const HL = 'https://api.hyperliquid.xyz/info';
const HL_RE = /^(?:[a-z0-9]+:)?(BTC|ETH|SP500|US500|SPX|GOLD|XAU|PAXG|NDX|US100|NAS100|XYZ100|SILVER|XAG)$/i;
const hlPost = async body => { const r = await fetch(HL, { method:'POST', headers:{ 'content-type':'application/json' }, body: JSON.stringify(body) }); if(!r.ok) throw new Error('HL '+r.status); return r.json(); };
const hlNombre = c => { const k = String(c).replace(/^[a-z0-9]+:/i, '').toUpperCase(); return ({ SP500:'US500', SPX:'US500', XAU:'ORO', GOLD:'ORO', PAXG:'ORO', NDX:'US100', NAS100:'US100', XYZ100:'US100', XAG:'PLATA', SILVER:'PLATA' })[k] || k; };

export async function posicionesBallenas({ top = 40, minUsd = 1e6 } = {}){
  try{
    const lbR = await fetch('https://stats-data.hyperliquid.xyz/Mainnet/leaderboard'); if(!lbR.ok) return null;
    const lb = (await lbR.json()).leaderboardRows || [];
    const pnl = r => +((r.windowPerformances.find(w => w[0] === 'month') || [0, {}])[1].pnl || 0);
    const wallets = lb.filter(r => +r.accountValue >= 5e6).sort((a, b) => pnl(b) - pnl(a)).slice(0, top).map(r => r.ethAddress);
    let dexs = ['']; try{ dexs = dexs.concat((await hlPost({ type:'perpDexs' })).filter(Boolean).map(d => d.name)); }catch(e){}
    const out = {}; let i = 0, ok = 0;
    const worker = async () => { while(i < wallets.length){ const w = wallets[i++];
      for(const dex of dexs){ try{
        const st = await hlPost({ type:'clearinghouseState', user:w, ...(dex ? { dex } : {}) }); ok++;
        for(const ap of st.assetPositions || []){ const p = ap.position, szi = +p.szi, v = +p.positionValue;
          if(!szi || !HL_RE.test(p.coin) || v < minUsd) continue;
          const k = w + '|' + p.coin; out[k] = { w, coin:p.coin, a:hlNombre(p.coin), lado: szi > 0 ? 'LONG' : 'SHORT', usd:v, entry:+p.entryPx, pnl:+p.unrealizedPnl, lev:+(p.leverage?.value || 0) };
        } }catch(e){} } } };
    await Promise.all(Array.from({ length: 6 }, worker));
    return ok ? out : null;
  }catch(e){ return null; }
}

export function cambiosBallenas(prev, cur, { minEvento = 10e6, minAumento = 5e6 } = {}){
  // Solo movimientos que importan: abrir/cerrar/girar desde $10M, o aumentar al menos $5M (y 1.4x). Devuelve {txt, usd, a, lado}.
  const ev = [], M = x => '$' + (x >= 1e6 ? (x / 1e6).toFixed(1) + 'M' : (x / 1e3).toFixed(0) + 'K'), s = w => w.slice(0, 6) + '…' + w.slice(-4);
  for(const [k, c] of Object.entries(cur)){ const p = prev[k];
    if(!p){ if(c.usd >= minEvento) ev.push({ usd:c.usd, a:c.a, txt:`Abrió ${c.lado} ${c.a} ${M(c.usd)} a ${c.entry}${c.lev ? ' · ' + c.lev + 'x' : ''} · ${s(c.w)}` }); }
    else if(p.lado !== c.lado){ if(c.usd >= minEvento) ev.push({ usd:c.usd, a:c.a, txt:`Giró ${p.lado} → ${c.lado} en ${c.a} (${M(c.usd)}) · ${s(c.w)}` }); }
    else if(c.usd >= p.usd * 1.4 && c.usd - p.usd >= minAumento) ev.push({ usd:c.usd - p.usd, a:c.a, txt:`Aumentó ${c.lado} ${c.a}: ${M(p.usd)} → ${M(c.usd)} · ${s(c.w)}` }); }
  for(const [k, p] of Object.entries(prev)) if(!cur[k] && p.usd >= minEvento) ev.push({ usd:p.usd, a:p.a, txt:`Cerró ${p.lado} ${p.a} (${M(p.usd)}, P&L no realizado último ${p.pnl >= 0 ? '+' : '-'}${M(Math.abs(p.pnl))}) · ${s(p.w)}` });
  return ev.sort((x, y) => y.usd - x.usd);
}

export function resumenBallenas(cur, soloActivos = null){
  const g = {}, M = x => '$' + (x >= 1e6 ? (x / 1e6).toFixed(1) + 'M' : (x / 1e3).toFixed(0) + 'K');
  Object.values(cur).forEach(c => { const o = g[c.a] || (g[c.a] = { L:0, S:0, nl:0, ns:0 }); if(c.lado === 'LONG'){ o.L += c.usd; o.nl++; } else { o.S += c.usd; o.ns++; } });
  return Object.entries(g).filter(([a]) => !soloActivos || soloActivos.includes(a)).map(([a, o]) => `${a}: ${o.nl} largos ${M(o.L)} · ${o.ns} cortos ${M(o.S)} → ${o.L > o.S * 1.3 ? 'predominan largos' : o.S > o.L * 1.3 ? 'predominan cortos' : 'parejo'}`);
}

// ═══ SWING HTF (movimientos de 15–20%+) ═══
// Mismo principio que "liquidez tocada", en velas diarias: el precio barre una liquidez de swing (mecha y cierre de vuelta),
// el OI se limpia, el flujo agresivo (CVD) acompaña, y queda una liquidez grande SIN tocar a 15%+ como imán.
// No es el método de nadie en particular: es una lectura propia con las piezas que ya usa este sistema.
export const SWING_P = { piv: 4, ventana: 3, mecha: 0.35, oiCaida: 3.0, minPot: 15, minRR: 3, minApoyos: 2 };

export function evaluarSwingHTF(k, oi4h, funding, P = SWING_P){
  const n = k.length; if(n < 80) return null;
  const px = k[n - 1].c, W = P.ventana;
  // pivotes
  const hi = [], lo = [];
  for(let i = P.piv; i < n - P.piv; i++){ let H = true, L = true;
    for(let j = 1; j <= P.piv; j++){ if(k[i].h <= k[i-j].h || k[i].h <= k[i+j].h) H = false; if(k[i].l >= k[i-j].l || k[i].l >= k[i+j].l) L = false; }
    if(H) hi.push(i); if(L) lo.push(i); }
  const noBarrido = (i, tipo) => { for(let j = i + 1; j < n; j++){ if(tipo === 'h' ? k[j].h >= k[i].h : k[j].l <= k[i].l) return false; } return true; };
  const win = k.slice(n - W), prior = k.slice(n - W - 30, n - W);
  const loPrev = Math.min(...prior.map(b => b.l)), hiPrev = Math.max(...prior.map(b => b.h));
  const bw = b => (b.h - b.l) || 1;
  const sueloB = win.some(b => b.l < loPrev && b.c > loPrev && (Math.min(b.o, b.c) - b.l) / bw(b) >= P.mecha);
  const techoB = win.some(b => b.h > hiPrev && b.c < hiPrev && (b.h - Math.max(b.o, b.c)) / bw(b) >= P.mecha);
  const lado = sueloB && !techoB ? 'LONG' : techoB && !sueloB ? 'SHORT' : null; if(!lado) return null;
  // OI limpiado (4h)
  let oiCaida = null; if(oi4h && oi4h.length >= 24){ const u = oi4h.slice(-18), pk = Math.max(...u), now = u[u.length - 1]; oiCaida = (now / pk - 1) * 100; }
  const okOI = oiCaida != null && oiCaida <= -P.oiCaida;
  // CVD de los últimos 3 días a favor
  const d3 = k.slice(-3).reduce((s, b) => s + b.delta, 0), okCVD = lado === 'LONG' ? d3 > 0 : d3 < 0;
  // funding no extremo contra el lado
  const okFund = funding == null ? null : lado === 'LONG' ? funding <= 0.03 : funding >= -0.03;
  const apoyos = [okOI, okCVD, okFund === true].filter(Boolean).length; if(apoyos < (P.minApoyos ?? 2)) return null;
  // objetivo: liquidez de swing sin tocar a 15%+ en la dirección
  const cand = (lado === 'LONG' ? hi.filter(i => noBarrido(i, 'h') && k[i].h > px) : lo.filter(i => noBarrido(i, 'l') && k[i].l < px))
    .map(i => ({ i, p: lado === 'LONG' ? k[i].h : k[i].l })).map(o => ({ ...o, pot: Math.abs(o.p / px - 1) * 100 })).filter(o => o.pot >= P.minPot).sort((a, b) => a.pot - b.pot);
  if(!cand.length) return null;
  const obj = cand[0];
  const nivel = lado === 'LONG' ? Math.min(...win.map(b => b.l)) : Math.max(...win.map(b => b.h));
  const stop = lado === 'LONG' ? nivel * 0.995 : nivel * 1.005, riesgo = Math.abs(px - stop) / px * 100, rr = obj.pot / riesgo;
  if(rr < P.minRR) return null;
  return { lado, precio: px, stop, objetivo: obj.p, potencial: obj.pot, riesgo, rr, nivelBarrido: nivel, oiCaida, okOI, okCVD, okFund, apoyos, diasObjetivo: n - 1 - obj.i };
}

export async function swingHTF(symbol){
  try{
    const pair = String(symbol).toUpperCase().replace(/USDT$/, '') + 'USDT', B = 'https://fapi.binance.com';
    const [rk, ro, rf] = await Promise.all([ fetch(`${B}/fapi/v1/klines?symbol=${pair}&interval=1d&limit=200`), fetch(`${B}/futures/data/openInterestHist?symbol=${pair}&period=4h&limit=60`), fetch(`${B}/fapi/v1/fundingRate?symbol=${pair}&limit=1`) ]);
    if(!rk.ok) return null;
    const k = (await rk.json()).map(x => ({ t:+x[0], o:+x[1], h:+x[2], l:+x[3], c:+x[4], v:+x[7], delta: 2 * (+x[10]) - (+x[7]) }));
    const oi = ro.ok ? (await ro.json()).map(x => +x.sumOpenInterest) : null;
    const f = rf.ok ? (await rf.json())[0] : null;
    return evaluarSwingHTF(k, oi, f ? +f.fundingRate * 100 : null);
  }catch(e){ return null; }
}

export function textoSwingHTF(s, simbolo, f = x => x){
  const L = s.lado === 'LONG';
  const razones = [`barrió ${L ? 'los mínimos' : 'los máximos'} de swing (${f(s.nivelBarrido)}) y cerró de vuelta`];
  if(s.okOI) razones.push(`OI limpiado ${s.oiCaida.toFixed(1)}% (posiciones forzadas fuera)`);
  if(s.okCVD) razones.push(`flujo agresivo de 3 días a favor ${L ? '(compradores absorbiendo)' : '(vendedores empujando)'}`);
  if(s.okFund) razones.push('funding sin exceso en contra');
  return `<b>${simbolo} · Swing ${s.lado} · potencial +${s.potencial.toFixed(0)}%</b>\n` +
    `Entrada ${f(s.precio)} · Stop ${f(s.stop)} (−${s.riesgo.toFixed(1)}%) · Objetivo ${f(s.objetivo)}\n` +
    `R:R ${s.rr.toFixed(1)} · el objetivo es liquidez sin tocar de hace ${s.diasObjetivo} días\n\n` +
    razones.map(r => '• ' + r).join('\n') + `\n\nOperación de plazo largo (días a semanas): menos tamaño, stop por cierre diario, sin apalancamiento alto.`;
}

// ═══ SQUEEZE Y FLUJO DE ÓRDENES (OI + CVD perp + CVD spot + funding) ═══
// Lee lo mismo que un gráfico de flujo agregado: dónde se acumuló OI, quién lo hizo, si el spot acompaña,
// y si la vela final barrió a los apalancados (OI cae de golpe con volumen).
export const SQZ_P = { acumOI: 1.5, caidaOI: 0.8, movSqueeze: 1.2, planoPx: 1.0 };

export function evaluarSqueeze(perp, spot, oi, funding, P = SQZ_P){
  const n = perp.length; if(n < 80 || !spot || spot.length < n || !oi) return null;
  const px = perp[n - 1].c, chg = (a, b) => (perp[b].c / perp[a].c - 1) * 100;
  const chg6 = chg(n - 7, n - 1), chg24 = chg(n - 25, n - 1), chgAcum = chg(n - 49, n - 7);
  const oiAt = i => oi[i];
  if(oiAt(n - 1) == null || oiAt(n - 49) == null || oiAt(n - 7) == null) return null;
  const oiAcum = (oiAt(n - 7) / oiAt(n - 49) - 1) * 100;                      // acumulación previa
  const oiAcum24 = (oiAt(n - 1) / oiAt(n - 25) - 1) * 100;                    // acumulación reciente
  const pico = Math.max(...oi.slice(n - 10).filter(x => x != null)), oiCaida = (oiAt(n - 1) / pico - 1) * 100;
  const sumD = (arr, a, b) => arr.slice(a, b).reduce((s, x) => s + x.delta, 0), avgV = perp.slice(n - 60, n - 6).reduce((s, x) => s + x.v, 0) / 54 || 1;
  const cvdP6 = sumD(perp, n - 6, n) / avgV, cvdS24 = sumD(spot, n - 24, n) / avgV, cvdP24 = sumD(perp, n - 24, n) / avgV;
  const volX = Math.max(...perp.slice(n - 6).map(x => x.v)) / avgV;
  const minReciente = Math.min(...perp.slice(n - 12).map(x => x.l)), maxReciente = Math.max(...perp.slice(n - 12).map(x => x.h));
  const desdeMin = (px / minReciente - 1) * 100, desdeMax = (px / maxReciente - 1) * 100;
  const out = { precio: px, chg6, chg24, oiAcum, oiAcum24, oiCaida, cvdP6, cvdP24, cvdS24, volX, funding, estados: [], spot: null };

  if(desdeMin >= P.movSqueeze && oiCaida <= -P.caidaOI && oiAcum >= P.acumOI && chgAcum <= P.planoPx)
    out.estados.push({ id:'SQUEEZE_CORTOS', lado:'LONG' });
  if(desdeMax <= -P.movSqueeze && oiCaida <= -P.caidaOI && oiAcum >= P.acumOI && chgAcum >= -P.planoPx)
    out.estados.push({ id:'SQUEEZE_LARGOS', lado:'SHORT' });
  if(!out.estados.length){
    if(oiAcum24 >= P.acumOI && chg24 <= 0.3 && (funding == null || funding <= 0.01)) out.estados.push({ id:'CORTOS_TARDIOS', lado:'LONG' });
    else if(oiAcum24 >= P.acumOI && chg24 >= -0.3 && (funding == null || funding >= 0.01)) out.estados.push({ id:'LARGOS_TARDIOS', lado:'SHORT' });
  }
  if(chg24 > 0.5 && cvdS24 < 0 && cvdP24 > 0) out.spot = 'SUBE_SPOT_VENDE';
  else if(chg24 < -0.5 && cvdS24 > 0 && cvdP24 < 0) out.spot = 'CAE_SPOT_COMPRA';
  return out;
}

export async function lecturaSqueeze(symbol){
  try{
    const pair = String(symbol).toUpperCase().replace(/USDT$/, '') + 'USDT', F = 'https://fapi.binance.com', S = 'https://api.binance.com';
    const [rp, rs, ro, rf] = await Promise.all([ fetch(`${F}/fapi/v1/klines?symbol=${pair}&interval=30m&limit=120`), fetch(`${S}/api/v3/klines?symbol=${pair}&interval=30m&limit=120`),
      fetch(`${F}/futures/data/openInterestHist?symbol=${pair}&period=30m&limit=120`), fetch(`${F}/fapi/v1/premiumIndex?symbol=${pair}`) ]);
    if(!rp.ok || !rs.ok || !ro.ok) return null;
    const mk = r => r.map(x => ({ t:+x[0], o:+x[1], h:+x[2], l:+x[3], c:+x[4], v:+x[7], delta: 2 * (+x[10]) - (+x[7]) }));
    const perp = mk(await rp.json()), spotAll = mk(await rs.json()), mapS = new Map(spotAll.map(b => [b.t, b]));
    const spot = perp.map(b => mapS.get(b.t)).filter(Boolean); if(spot.length < perp.length) return null;
    const P30 = 1800000, mo = new Map((await ro.json()).map(x => [Math.floor(+x.timestamp / P30), +x.sumOpenInterest]));
    const oi = perp.map(b => mo.get(Math.floor(b.t / P30)) ?? null);
    const fj = rf.ok ? await rf.json() : null;
    return evaluarSqueeze(perp, spot, oi, fj ? +fj.lastFundingRate * 100 : null);
  }catch(e){ return null; }
}

export function textoSqueeze(r, simbolo, f = x => x){
  if(!r || (!r.estados.length && !r.spot)) return '';
  const sg = x => (x >= 0 ? '+' : '') + x.toFixed(1) + '%';
  const e = r.estados[0] ? r.estados[0].id : null, T = [];
  if(e === 'SQUEEZE_CORTOS'){
    T.push(`<b>${simbolo} · Short squeeze en curso</b>`);
    T.push(`Qué pasó: el OI subió ${sg(r.oiAcum)} mientras el precio no avanzaba (cortos acumulándose). Ahora el precio sube ${Math.abs(r.chg6).toFixed(1)}% en 3 horas y el OI cae ${Math.abs(r.oiCaida).toFixed(1)}% desde su pico con volumen ×${r.volX.toFixed(1)}: los cortos están siendo liquidados y sus stops son compra forzada.`);
    T.push(`Qué significa: el impulso es de liquidaciones, no de demanda nueva. Suele agotarse cuando el OI termina de caer.`);
    T.push(`Qué vigilar: si el OI sigue cayendo y el precio sostiene, el squeeze no terminó. Si aparecen cortos nuevos (OI vuelve a subir con precio alto), puede haber otro tramo o un techo. Los largos que entraron antes pueden tomar ganancias en esta zona.`);
  } else if(e === 'SQUEEZE_LARGOS'){
    T.push(`<b>${simbolo} · Long squeeze en curso</b>`);
    T.push(`Qué pasó: el OI subió ${sg(r.oiAcum)} con el precio sin caer (largos acumulándose). Ahora el precio cae ${Math.abs(r.chg6).toFixed(1)}% y el OI baja ${Math.abs(r.oiCaida).toFixed(1)}% desde su pico con volumen ×${r.volX.toFixed(1)}: están liquidando largos.`);
    T.push(`Qué significa: la caída es forzada. Cuando el OI se limpia suele aparecer un rebote.`);
    T.push(`Qué vigilar: que el OI deje de caer y el precio recupere el nivel barrido. Los cortos pueden tomar ganancias en esta zona.`);
  } else if(e === 'CORTOS_TARDIOS'){
    T.push(`<b>${simbolo} · Cortos entrando tarde</b>`);
    T.push(`El OI sube ${sg(r.oiAcum24)} en 12 horas con el precio ${sg(r.chg24)}${r.funding != null ? ` y funding ${r.funding.toFixed(3)}%` : ''}: se están abriendo cortos después de la caída.`);
    T.push(`Qué significa: es combustible para un squeeze alcista. No es señal de compra por sí sola: hace falta que el precio suba y el OI empiece a caer.`);
  } else if(e === 'LARGOS_TARDIOS'){
    T.push(`<b>${simbolo} · Largos entrando tarde</b>`);
    T.push(`El OI sube ${sg(r.oiAcum24)} en 12 horas con el precio ${sg(r.chg24)}${r.funding != null ? ` y funding ${r.funding.toFixed(3)}%` : ''}: se están abriendo largos tras la subida.`);
    T.push(`Qué significa: riesgo de barrida hacia abajo. Hace falta que el precio caiga y el OI se limpie para confirmarlo.`);
  } else T.push(`<b>${simbolo} · Flujo de órdenes</b>`);
  if(r.spot === 'SUBE_SPOT_VENDE') T.push(`Spot: el precio sube ${Math.abs(r.chg24).toFixed(1)}% pero el CVD spot cae mientras el de futuros sube: la suba la empuja el apalancamiento, no la demanda spot.`);
  if(r.spot === 'CAE_SPOT_COMPRA') T.push(`Spot: el precio cae ${Math.abs(r.chg24).toFixed(1)}% pero el CVD spot sube mientras el de futuros cae: el spot está comprando la caída.`);
  return T.join('\n\n');
}
