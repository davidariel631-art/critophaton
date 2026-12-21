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
