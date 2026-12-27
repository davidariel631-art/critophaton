// Análisis diario de BTC (antes de la apertura de Wall Street y después del cierre, para el día siguiente).
// Solo INFORMATIVO: no abre operaciones. Recibe datos ya calculados por scan.js y devuelve texto (HTML de Telegram) + gráfico SVG.
import { pocVentana, vwapVentana, textoVolImplicita } from './factores.js';

const f$ = v => v == null ? '—' : v >= 1000 ? Math.round(v).toLocaleString('en-US') : v.toPrecision(5);
const pc = (v, d = 1) => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d) + '%';
const emaArr = (vals, n) => { const k = 2 / (n + 1), o = []; let p; vals.forEach((v, i) => { p = i === 0 ? v : v * k + p * (1 - k); o.push(p); }); return o; };
const M = v => v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : (v / 1e3).toFixed(0) + 'K';

function nivelesDia(c1h){ // máximo/mínimo del día UTC anterior y del actual
  if(!c1h || c1h.length < 30) return null;
  const dia = t => new Date(t).toISOString().slice(0, 10), hoy = dia(c1h[c1h.length - 1].t);
  const prev = [...new Set(c1h.map(x => dia(x.t)))].filter(d => d < hoy).pop(); if(!prev) return null;
  const A = c1h.filter(x => dia(x.t) === prev), B = c1h.filter(x => dia(x.t) === hoy);
  return { prevH: Math.max(...A.map(x => x.h)), prevL: Math.min(...A.map(x => x.l)), prevC: A[A.length - 1].c, hoyH: B.length ? Math.max(...B.map(x => x.h)) : null, hoyL: B.length ? Math.min(...B.map(x => x.l)) : null };
}

export function analisisDiario(D){
  const { volImp, tipo, c1h, c4h, m4h, flujo, divergencia, mmd, regimen, fundingPct, oiTrend, fundTrend, ratio, liqLv, lecturaLiq, agenda, rsi1d, votos } = D;
  const px = c4h[c4h.length - 1].c, n = c4h.length;
  const closes = c4h.map(x => x.c), e20 = emaArr(closes, 20), e50 = emaArr(closes, 50), e200 = emaArr(closes, 200);
  const chg24 = (px / c4h[Math.max(0, n - 7)].c - 1) * 100;
  const pts = []; // {dir:+1/-1, t}
  const sum = (dir, t) => pts.push({ dir, t });

  // 1) TENDENCIA / EMAs
  const s6 = (e20[n - 1] / e20[n - 7] - 1) * 100, s6p = (e20[n - 7] / e20[n - 13] - 1) * 100;
  const sobre20 = px > e20[n - 1], sobre50 = px > e50[n - 1], sobre200 = px > e200[n - 1];
  let tend = `Precio $${f$(px)} ${sobre20 ? 'sobre' : 'bajo'} la EMA20 ($${f$(e20[n - 1])}), ${sobre50 ? 'sobre' : 'bajo'} la EMA50 ($${f$(e50[n - 1])}) y ${sobre200 ? 'sobre' : 'bajo'} la EMA200 ($${f$(e200[n - 1])}). `;
  tend += `La EMA20 de 4h ${s6 >= 0 ? 'sube' : 'baja'} ${Math.abs(s6).toFixed(2)}% en las últimas 24 h`;
  let tdir = 0;
  if(sobre20 && sobre50){ tdir = 1; tend += s6 < s6p * 0.5 || s6 <= 0 ? ' y viene perdiendo fuerza: el avance se está frenando, cuidado con un techo.' : ' y acelera: la tendencia alcista tiene fuerza.'; if(s6 < s6p * 0.5 || s6 <= 0) tdir = 0.5; }
  else if(!sobre20 && !sobre50){ tdir = -1; tend += s6 > s6p * 0.5 && s6 >= 0 ? ' y está perdiendo presión bajista: los vendedores aflojan.' : ' y empuja hacia abajo: los vendedores controlan el marco de 4h.'; if(s6 > s6p * 0.5 && s6 >= 0) tdir = -0.5; }
  else { tend += '. El precio está entre las medias: zona de indecisión, sin tendencia clara en 4h.'; }
  if(tdir) sum(Math.sign(tdir), 'tendencia 4h');

  // 2) COMPRADORES VS VENDEDORES
  let flu = 'Sin datos de flujo ejecutado.';
  if(flujo){ flu = `${flujo.pctComprador}% del volumen ejecutado fue comprador y ${(100 - flujo.pctComprador).toFixed(1)}% vendedor: ${flujo.sesgo === 'COMPRADOR' ? 'predominan los compradores' : flujo.sesgo === 'VENDEDOR' ? 'predominan los vendedores' : 'fuerzas equilibradas'}. ${flujo.tendencia.charAt(0).toUpperCase() + flujo.tendencia.slice(1)}.`; sum(flujo.sesgo === 'COMPRADOR' ? 1 : flujo.sesgo === 'VENDEDOR' ? -1 : 0, 'flujo'); if(flujo.cambio > 6) sum(1, 'flujo mejora'); else if(flujo.cambio < -6) sum(-1, 'flujo empeora'); }
  const vols = c4h.slice(-30).map(x => x.v), vProm = vols.reduce((a, b) => a + b, 0) / vols.length, vUlt = c4h[n - 1].v;
  flu += ` Volumen de la última vela 4h: ${(vUlt / vProm * 100).toFixed(0)}% del promedio.`;

  // 3) MOMENTUM + DIVERGENCIAS + MMD
  const hist = m4h.lastHist, rs = m4h.lastRSI; let mom = [];
  if(rs != null) mom.push(`RSI 4h en ${rs.toFixed(0)} (${rs >= 70 ? 'sobrecomprado' : rs <= 30 ? 'sobrevendido' : rs >= 55 ? 'zona alcista' : rs <= 45 ? 'zona bajista' : 'neutral'})`);
  if(rsi1d != null) mom.push(`RSI diario ${rsi1d.toFixed(0)}`);
  if(hist != null){ mom.push(`MACD ${hist >= 0 ? 'positivo' : 'negativo'}`); sum(hist >= 0 ? 1 : -1, 'MACD'); }
  let mo = mom.join(' · ') + '.';
  if(divergencia){ mo += ` Divergencia ${divergencia.tipo} RSI+MACD: ${divergencia.tipo === 'alcista' ? 'el precio hace mínimos más bajos pero el impulso no, posible suelo' : 'el precio hace máximos más altos pero el impulso no, posible techo'}.`; sum(divergencia.tipo === 'alcista' ? 1 : -1, 'divergencia'); }
  else mo += ' Sin divergencia RSI+MACD.';
  if(mmd){ mo += ` BTC vs ETH (MMD): divergencia ${mmd.lado === 'LONG' ? 'alcista' : 'bajista'} (${mmd.lideraA ? 'BTC marcó el extremo y ETH no' : 'ETH marcó el extremo y BTC no'}).`; sum(mmd.lado === 'LONG' ? 1 : -1, 'MMD'); }
  else mo += ' BTC y ETH sin divergencia.';
  if(regimen) mo += ` Régimen: ${regimen.tipo === 'TENDENCIA' ? 'tendencia ' + (regimen.dir === 'LONG' ? 'alcista' : 'bajista') : regimen.tipo.toLowerCase()}.`;

  // 4) DERIVADOS
  const der = [];
  if(fundingPct != null){ der.push(`Funding ${fundingPct >= 0 ? '+' : '−'}${Math.abs(fundingPct).toFixed(4)}% (${fundingPct > 0.03 ? 'longs apalancados, riesgo de barrida' : fundingPct < -0.01 ? 'shorts pagan: combustible para squeeze' : 'neutral'})`); if(fundingPct > 0.03) sum(-1, 'funding alto'); else if(fundingPct < -0.01) sum(1, 'funding negativo'); }
  if(oiTrend){ const sube = oiTrend === 'RISING'; der.push(`Open Interest ${sube ? 'subiendo' : oiTrend === 'FALLING' ? 'bajando' : 'estable'} (${sube ? 'entra apalancamiento nuevo' : oiTrend === 'FALLING' ? 'se cierran posiciones' : 'sin cambio relevante'})`); }
  if(D.sqz){ const q = D.sqz, id = q.estados && q.estados[0] ? q.estados[0].id : null;
    const M = { SQUEEZE_CORTOS:'Squeeze de cortos reciente: el OI se acumuló sin que el precio cayera y ahora cae con la suba (impulso por liquidaciones)', SQUEEZE_LARGOS:'Squeeze de largos reciente: el OI se acumuló y ahora cae con la baja (caída forzada)', CORTOS_TARDIOS:'Cortos entrando tarde: el OI sube con el precio sin avanzar (combustible para un squeeze alcista)', LARGOS_TARDIOS:'Largos entrando tarde: el OI sube con el precio sin caer (riesgo de barrida bajista)' };
    if(id) der.push(M[id]);
    if(q.spot === 'SUBE_SPOT_VENDE') der.push('El spot vende mientras el precio sube: la suba es apalancada'); else if(q.spot === 'CAE_SPOT_COMPRA') der.push('El spot compra la caída'); }
  if(ratio) der.push(`Top traders ${ratio.longPct.toFixed(0)}% long / ${ratio.shortPct.toFixed(0)}% short`);
  const derT = der.length ? der.join('. ') + '.' : 'Sin datos de derivados.';

  // 5) NIVELES
  const nd = nivelesDia(c1h), p7 = pocVentana(c1h, 7), p30 = c4h.length > 60 ? pocVentana(c4h, 30) : null, v7 = vwapVentana(c1h, 7);
  const niv = [];
  const L = []; // niveles para el gráfico {p,l,k}
  const add = (p, l, k) => { if(p != null && isFinite(p)) L.push({ p, l, k }); };
  add(m4h.resistance, 'Resistencia 4h', 'res'); add(m4h.support, 'Soporte 4h', 'sup');
  if(nd){ add(nd.prevH, 'Máx. ayer', 'ref'); add(nd.prevL, 'Mín. ayer', 'ref'); niv.push(`Ayer: máx $${f$(nd.prevH)} · mín $${f$(nd.prevL)} · cierre $${f$(nd.prevC)}`); }
  if(p7){ add(p7.poc, 'POC 7d', 'poc'); niv.push(`POC 7 días $${f$(p7.poc)} (${px > p7.poc ? 'precio arriba' : 'precio abajo'})`); }
  if(p30){ add(p30.poc, 'POC 30d', 'poc'); niv.push(`POC 30 días $${f$(p30.poc)}`); }
  if(v7){ add(v7, 'VWAP 7d', 'poc'); niv.push(`VWAP 7 días $${f$(v7)} (${px > v7 ? 'precio arriba: compradores en ganancia' : 'precio abajo: compradores recientes en pérdida'})`); if(px > v7) sum(1, 'VWAP'); else sum(-1, 'VWAP'); }
  if(D.nuevo){ for(const z of D.nuevo.zonas || []){ if(z.nm === 'día' || z.nm === 'semana' || z.nm === 'mes') add(z.poc, 'POC ' + z.nm, 'poc'); if(z.nm === 'semana'){ add(z.vah, 'VAH semanal', 'ref'); add(z.val, 'VAL semanal', 'ref'); } } if(D.nuevo.vwap30) add(D.nuevo.vwap30, 'VWAP 30d', 'poc'); }
  niv.unshift(`Resistencia 4h $${f$(m4h.resistance)} · Soporte 4h $${f$(m4h.support)}`);

  // 6) LIQUIDEZ
  const liq = [];
  if(lecturaLiq && lecturaLiq.lineas) lecturaLiq.lineas.filter(x => /^[▲▼] (Arriba|Abajo)/.test(x)).forEach(x => liq.push(x.replace(/<[^>]+>/g, '')));
  if(liqLv){ if(liqLv.shortsArriba){ liq.push(`Liquidaciones estimadas de shorts: ≈ $${M(liqLv.shortsArriba.usd)} en ${f$(liqLv.shortsArriba.p)} (${pc(liqLv.shortsArriba.dist)})`); add(liqLv.shortsArriba.p, 'Liq. shorts', 'liq'); }
    if(liqLv.longsAbajo){ liq.push(`Liquidaciones estimadas de longs: ≈ $${M(liqLv.longsAbajo.usd)} en ${f$(liqLv.longsAbajo.p)} (${pc(liqLv.longsAbajo.dist)})`); add(liqLv.longsAbajo.p, 'Liq. longs', 'liq'); } }
  const liqT = liq.length ? liq.join('\n') : 'Sin niveles de liquidez definidos cerca del precio.';

  // 7) AGENDA
  const ag = (agenda || []).slice(0, 3).map(e => `${e.nombre} (${e.horas < 24 ? 'en ' + Math.max(0, e.horas).toFixed(0) + ' h' : 'en ' + (e.horas / 24).toFixed(0) + ' días'}, impacto ${e.impacto.toLowerCase()})`);

  const ivT = volImp ? textoVolImplicita(volImp) : ''; try{ const sk = volImp && volImp.exp[0].skew; if(sk != null){ if(sk > 4) sum(-1, 'skew de opciones (cobertura)'); else if(sk < -2) sum(1, 'skew de opciones (demanda de calls)'); } }catch(e){}
  // SESGO por balance de puntos
  const up = pts.filter(x => x.dir > 0).length, dn = pts.filter(x => x.dir < 0).length, dif = up - dn;
  const sesgo = dif >= 2 ? 'ALCISTA' : dif <= -2 ? 'BAJISTA' : 'SIN SESGO CLARO';

  // ESCENARIOS (niveles por encima/debajo del precio más cercanos a los clave)
  const encima = [...L].filter(x => x.p > m4h.resistance * 1.002).sort((a, b) => a.p - b.p)[0];
  const debajo = [...L].filter(x => x.p < m4h.support * 0.998).sort((a, b) => b.p - a.p)[0];
  const objUp = encima ? encima.p : m4h.resistance * 1.03, objDn = debajo ? debajo.p : m4h.support * 0.97;
  const cuando = tipo === 'cierre' ? 'mañana' : 'hoy';
  const esc = `<b>Escenario alcista:</b> cierre de 4h sobre $${f$(m4h.resistance)} con volumen. Objetivo $${f$(objUp)}${encima ? ' (' + encima.l + ')' : ''}. Se invalida si pierde $${f$(m4h.support)}.\n` +
              `<b>Escenario bajista:</b> cierre de 4h bajo $${f$(m4h.support)} con volumen. Objetivo $${f$(objDn)}${debajo ? ' (' + debajo.l + ')' : ''}. Se invalida si recupera $${f$(m4h.resistance)}.\n` +
              `<b>Rango:</b> mientras el precio esté entre $${f$(m4h.support)} y $${f$(m4h.resistance)}, lo más probable ${cuando} es movimiento lateral con barridos en los extremos.`;

  const fecha = new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const titulo = tipo === 'cierre' ? 'CIERRE DE WALL STREET · PLAN PARA MAÑANA' : 'ANTES DE LA APERTURA DE WALL STREET';
  const resumen = `${sesgo === 'SIN SESGO CLARO' ? 'Los datos están repartidos' : 'Los datos apuntan a un mercado ' + sesgo.toLowerCase()}: ${up} señales alcistas contra ${dn} bajistas.`;
  const why = pts.length ? '\n' + pts.map(x => `${x.dir > 0 ? '+' : '−'} ${x.t}`).join(' · ') : '';
  const texto =
    `<b>BTC · ${titulo}</b>\n<i>${fecha} (Argentina)</i>\n\n` +
    `Precio <code>$${f$(px)}</code> (${pc(chg24)} en 24 h)\n` +
    `<b>Sesgo: ${sesgo}</b>\n${resumen}<i>${why}</i>\n\n` +
    `<b>1. Tendencia en 4h</b>\n${tend}\n\n` +
    `<b>2. Compradores y vendedores</b>\n${flu}\n\n` +
    `<b>3. Momentum y divergencias</b>\n${mo}\n\n` +
    `<b>4. Derivados</b>\n${derT}\n\n` +
    `<b>5. Niveles clave</b>\n${niv.join('\n')}\n\n` +
    `<b>6. Liquidez</b>\n${liqT}\n\n` +
    (ivT ? `<b>7. Opciones (Deribit)</b>\n${ivT}\n\n` : '') +
    (ag.length ? `<b>8. Agenda macro</b>\n${ag.join('\n')}\n\n` : '') +
    `<b>Plan ${tipo === 'cierre' ? 'para mañana' : 'de hoy'}</b>\n${esc}\n\n` +
    `<i>Análisis informativo, no es señal de entrada ni asesoramiento financiero.</i>`;

  // ═══ VERSIÓN CORTA: solo lo que importa ahora, ordenado por peso ═══
  const rel = []; const R_ = (peso, t) => rel.push({ peso, t });
  try{
    if(D.sqz){ const q = D.sqz, id = q.estados && q.estados[0] ? q.estados[0].id : null;
      const T = { SQUEEZE_CORTOS:'Squeeze de cortos: el precio sube por liquidaciones de cortos, no por compra nueva', SQUEEZE_LARGOS:'Squeeze de largos: la caída viene de liquidaciones de largos', CORTOS_TARDIOS:'Cortos tardíos acumulados: el OI sube sin que el precio caiga, riesgo de squeeze al alza', LARGOS_TARDIOS:'Largos tardíos acumulados: el OI sube sin que el precio suba, riesgo de barrida a la baja' };
      if(id && T[id]) R_(9, T[id]);
      if(q.spot === 'SUBE_SPOT_VENDE') R_(8, 'El spot vende mientras sube el precio: suba apalancada, frágil'); else if(q.spot === 'CAE_SPOT_COMPRA') R_(8, 'El spot compra la caída: absorción'); }
    if(divergencia) R_(7, `Divergencia ${divergencia.tipo} RSI+MACD: ${divergencia.tipo === 'alcista' ? 'posible suelo' : 'posible techo'}`);
    if(mmd) R_(7, `BTC vs ETH (MMD) ${mmd.lado === 'LONG' ? 'alcista' : 'bajista'}: ${mmd.lideraA ? 'BTC marcó el extremo y ETH no' : 'ETH marcó el extremo y BTC no'}`);
    if(liqLv){ const a = liqLv.shortsArriba, b = liqLv.longsAbajo; const cerca = [a && { t:`Liquidaciones de cortos ≈ $${M(a.usd)} en $${f$(a.p)} (${pc(a.dist)})`, d:Math.abs(a.dist) }, b && { t:`Liquidaciones de largos ≈ $${M(b.usd)} en $${f$(b.p)} (${pc(b.dist)})`, d:Math.abs(b.dist) }].filter(Boolean).sort((x, y) => x.d - y.d)[0]; if(cerca) R_(cerca.d < 2 ? 8 : 4, cerca.t); }
    if(fundingPct != null && (fundingPct > 0.03 || fundingPct < -0.01)) R_(6, fundingPct > 0 ? `Funding alto (${fundingPct.toFixed(3)}%): largos apalancados, riesgo de barrida` : `Funding negativo (${fundingPct.toFixed(3)}%): cortos pagan, combustible para una suba`);
    if(D.bal) R_(6, D.bal);
    if(D.nuevo && D.nuevo.flu && D.nuevo.flu.sp != null){ const f = Math.sign(D.nuevo.flu.fut), sp = Math.sign(D.nuevo.flu.sp);
      if(f && f === sp) R_(7, f > 0 ? 'Futuros y spot compran a la vez (48 h): suba con respaldo' : 'Futuros y spot venden a la vez (48 h): caída con respaldo');
      else if(f > 0 && sp < 0) R_(7, 'Solo los futuros compran y el spot vende (48 h): suba apalancada'); else if(f < 0 && sp > 0) R_(7, 'Los futuros venden y el spot compra (48 h): posible absorción'); }
    if(D.nuevo && D.nuevo.zonas){ const px0 = D.nuevo.px; const z = D.nuevo.zonas.find(x => x.nm === 'semana'); if(z){ if(px0 > z.vah) R_(6, `Precio sobre la zona de valor semanal ($${f$(z.val)}–$${f$(z.vah)}): aceptación arriba`); else if(px0 < z.val) R_(6, `Precio bajo la zona de valor semanal ($${f$(z.val)}–$${f$(z.vah)}): aceptación abajo`); } }
    const ev0 = (agenda || []).find(e => e.horas < 24 && /alto/i.test(e.impacto)); if(ev0) R_(9, `${ev0.nombre} en ${Math.max(0, ev0.horas).toFixed(0)} h (impacto alto): volatilidad esperable`);
    if(ratio && (ratio.longPct >= 65 || ratio.shortPct >= 65)) R_(4, `Top traders ${ratio.longPct.toFixed(0)}% largos / ${ratio.shortPct.toFixed(0)}% cortos: posicionamiento cargado`);
    if(tdir) R_(5, tdir > 0 ? `Tendencia 4h alcista (sobre EMA20 y EMA50)${s6 <= 0 ? ', pero pierde fuerza' : ''}` : `Tendencia 4h bajista (bajo EMA20 y EMA50)${s6 >= 0 ? ', pero los vendedores aflojan' : ''}`); else R_(3, 'Precio entre las medias: sin tendencia clara en 4h');
    if(regimen && regimen.tipo === 'RANGO') R_(3, 'Régimen de rango: las rupturas fallan más, mejor operar los extremos');
  }catch(e){}
  rel.sort((x, y) => y.peso - x.peso);
  const clave = rel.slice(0, 4).map(x => '• ' + x.t).join('\n');
  const N_ = D.nuevo; let valor = '';
  if(N_){ const L_ = []; for(const z of N_.zonas || []) L_.push(`Zona de valor ${z.nm}: $${f$(z.val)}–$${f$(z.vah)} · POC $${f$(z.poc)}`);
    if(N_.vwap7 && N_.vwap30) L_.push(`VWAP 7d $${f$(N_.vwap7)} · 30d $${f$(N_.vwap30)} (precio ${N_.px > N_.vwap30 ? 'sobre' : 'bajo'} el de 30d)`);
    if(N_.oe && (N_.oe.largos || N_.oe.cortos)) L_.push(`OI abierto por entrada: largos ≈ $${N_.oe.largos ? f$(N_.oe.largos) : '—'} · cortos ≈ $${N_.oe.cortos ? f$(N_.oe.cortos) : '—'}`);
    if(L_.length) valor = `<b>Zonas de valor y posicionamiento</b>\n${L_.join('\n')}\n\n`; }
  const corto = `<b>BTC · ${tipo === 'cierre' ? 'PLAN PARA MAÑANA' : 'ANTES DE LA APERTURA'}</b>\n<i>${fecha}</i>\n\n` +
    `<code>$${f$(px)}</code> (${pc(chg24)} en 24 h) · <b>${sesgo}</b> (${up} a favor / ${dn} en contra)\n\n` +
    `<b>Lo importante ahora</b>\n${clave || 'Sin señales fuertes.'}\n\n` +
    `<b>Niveles</b> · Soporte $${f$(m4h.support)} · Resistencia $${f$(m4h.resistance)}${nd ? ` · Ayer $${f$(nd.prevL)}–$${f$(nd.prevH)}` : ''}\n\n` +
    valor + `<b>Plan</b>\n↑ Sobre $${f$(m4h.resistance)} con volumen → objetivo $${f$(objUp)}. Se invalida bajo $${f$(m4h.support)}.\n↓ Bajo $${f$(m4h.support)} con volumen → objetivo $${f$(objDn)}. Se invalida sobre $${f$(m4h.resistance)}.\n` +
    `Entre ambos: lateral con barridos en los extremos.` + (ag.length ? `\n\n<b>Agenda</b> · ${ag.slice(0, 2).join(' · ')}` : '') +
    `\n\n<i>Informativo, no es señal de entrada.</i>`;

  const svg = graficoSVG({ c4h, e20, e50, e200, L, px, titulo: 'BTC/USDT · 4h', sub: `${sesgo} · ${up} alcistas / ${dn} bajistas`, fecha });
  return { texto: corto, textoCompleto: texto, svg, sesgo, up, dn };
}

function graficoSVG({ c4h, e20, e50, e200, L, px, titulo, sub, fecha }){
  const W = 1000, H = 620, ml = 16, mr = 150, mt = 70, mb = 34, N = 72, n = c4h.length, i0 = Math.max(0, n - N);
  const cs = c4h.slice(i0), E = [e20, e50, e200].map(a => a.slice(i0));
  let lo = Math.min(...cs.map(x => x.l)), hi = Math.max(...cs.map(x => x.h));
  const rel = L.filter(l => l.p > lo * 0.93 && l.p < hi * 1.07); rel.forEach(l => { lo = Math.min(lo, l.p); hi = Math.max(hi, l.p); });
  const pad = (hi - lo) * 0.05; lo -= pad; hi += pad;
  const X = i => ml + (i + .5) * (W - ml - mr) / cs.length, Y = p => mt + (hi - p) / (hi - lo) * (H - mt - mb), bw = Math.max(3, (W - ml - mr) / cs.length * .62);
  const UP = '#2ee59a', DN = '#ff6b78', col = { res: '#ff6b78', sup: '#2ee59a', poc: '#f5a524', liq: '#a78bfa', ref: '#8b98a8' };
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="DejaVu Sans, Arial, sans-serif">` +
    `<defs><clipPath id="pl"><rect x="${ml}" y="${mt - 6}" width="${W - ml - mr}" height="${H - mt - mb + 6}"/></clipPath></defs><rect width="${W}" height="${H}" fill="#0b0e14"/>` +
    `<text x="${ml + 4}" y="30" fill="#e6edf3" font-size="20" font-weight="700">${titulo}</text>` +
    `<text x="${ml + 4}" y="52" fill="#8b98a8" font-size="13">${sub}  ·  ${fecha}</text>`;
  for(let k = 0; k <= 5; k++){ const p = lo + (hi - lo) * k / 5, y = Y(p); s += `<line x1="${ml}" x2="${W - mr}" y1="${y}" y2="${y}" stroke="#1a2030" stroke-width="1"/><text x="${W - mr + 8}" y="${y + 4}" fill="#5d6b7e" font-size="11">${f$(p)}</text>`; }
  cs.forEach((c, i) => { const up = c.c >= c.o, cl = up ? UP : DN, x = X(i); s += `<line x1="${x}" x2="${x}" y1="${Y(c.h)}" y2="${Y(c.l)}" stroke="${cl}" stroke-width="1.4"/><rect x="${x - bw / 2}" y="${Y(Math.max(c.o, c.c))}" width="${bw}" height="${Math.max(1.5, Math.abs(Y(c.o) - Y(c.c)))}" fill="${cl}"/>`; });
  const line = (arr, color, w) => { const d = arr.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' '); return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${w}" opacity=".9"/>`; };
  s += `<g clip-path="url(#pl)">` + line(E[2], '#c4b5fd', 1.6) + line(E[1], '#f5a524', 1.8) + line(E[0], '#4aa3ff', 1.8) + `</g>`;
  // niveles con etiquetas sin solaparse
  const lv = rel.map(l => ({ ...l, y: Y(l.p) })).sort((a, b) => a.y - b.y); let last = -99;
  lv.forEach(l => { const ly = Math.max(l.y, last + 15); last = ly; const c = col[l.k] || '#8b98a8';
    s += `<line x1="${ml}" x2="${W - mr}" y1="${l.y}" y2="${l.y}" stroke="${c}" stroke-width="1" stroke-dasharray="${l.k === 'ref' ? '2 4' : '7 5'}" opacity=".8"/>` +
         `<rect x="${W - mr + 2}" y="${ly - 8}" width="${mr - 6}" height="15" rx="3" fill="#0b0e14" stroke="${c}" stroke-width=".8"/><text x="${W - mr + 6}" y="${ly + 3.5}" fill="${c}" font-size="10.5">${l.l} ${f$(l.p)}</text>`; });
  const yp = Y(px); s += `<line x1="${ml}" x2="${W - mr}" y1="${yp}" y2="${yp}" stroke="#e6edf3" stroke-width="1" opacity=".5"/><rect x="${W - mr + 2}" y="${yp - 9}" width="${mr - 6}" height="18" rx="3" fill="#e6edf3"/><text x="${W - mr + 6}" y="${yp + 4}" fill="#0b0e14" font-size="12" font-weight="700">${f$(px)}</text>`;
  s += `<g font-size="11"><rect x="${ml + 4}" y="${H - 26}" width="12" height="3" fill="#4aa3ff"/><text x="${ml + 21}" y="${H - 21}" fill="#8b98a8">EMA20</text><rect x="${ml + 75}" y="${H - 26}" width="12" height="3" fill="#f5a524"/><text x="${ml + 92}" y="${H - 21}" fill="#8b98a8">EMA50</text><rect x="${ml + 146}" y="${H - 26}" width="12" height="3" fill="#c4b5fd"/><text x="${ml + 163}" y="${H - 21}" fill="#8b98a8">EMA200</text><text x="${W - mr - 4}" y="${H - 21}" fill="#5d6b7e" text-anchor="end">KRAX CAPITAL · informativo</text></g></svg>`;
  return s;
}

export async function svgAPng(svg){
  try{ const { Resvg } = await import('@resvg/resvg-js'); return new Resvg(svg, { fitTo: { mode: 'width', value: 1200 }, font: { loadSystemFonts: true } }).render().asPng(); }
  catch(e){ console.error('No se pudo renderizar el gráfico (resvg):', e.message); return null; }
}
