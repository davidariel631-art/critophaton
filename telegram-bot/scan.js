// Fortress Terminal — TheHaton Strategy Center (bot)
// Corre en GitHub Actions programado cada 30 min (minutos :07 y :37, no en punto — GitHub atrasa
// más los horarios "en punto" por la carga alta). Aun así, GitHub NO garantiza el horario exacto:
// en la práctica puede tardar entre 30 min y varias horas entre corrida y corrida — es una
// limitación conocida y documentada de GitHub Actions, no un bug de este código.
// USA EL MISMO MOTOR que la web
// (../thehaton-engine.js, un único archivo físico en la raíz del repo,
// el mismo que carga index.html) — no hay una versión "simplificada" acá.
// Cualquier análisis (Binance top N, CUSTOM_COINS multi-exchange, DEX
// nuevas) usa exactamente computeScore/buildSetup/buildAnalystMode del
// motor compartido, con Smart Money, comité de 11 dioses, filtro macro,
// noticias y todo lo demás.
//
// TheHaton Strategy Center: en vez de abrir una operación apenas ve un
// score alto en 4h, crea una TESIS (estado WATCHING) y baja a 15m para
// buscar confirmación usando el MISMO motor completo (no una regla
// simplificada de RSI+volumen). Solo pasa a ACTIVE cuando el motor,
// corrido sobre 15m, confirma la misma dirección con estructura real
// (BOS a favor) o sube su confianza. Cada tesis lleva un diario
// cronológico en lenguaje simple.
//
// Memoria compartida: state.json (este mismo archivo) es LA ÚNICA
// memoria de toda la plataforma. La web la lee (misma URL pública de
// GitHub) para el "Dios Memoria" del comité y el panel TheHaton.

import fs from 'fs';

// Si es true, una entrada con decisión ESPERAR o DESCARTAR no se abre (queda en observación).
const BLOQUEAR_ENTRADA_SI_ESPERAR = true;
import webpush from 'web-push';
import { alertaMovimiento, analizarTransferencias, construirEvidenciaOnChain } from '../wallet-intelligence.js';
import {
  fetchTokenData, fetchMacroTrend, fetchRelevantNews,
  fetchOpenInterestTrend, fetchFundingTrend, divergenciasFlujo, fetchDerivadosLibres, lecturaDerivados, fetchCapitalFlowContext, fetchBTCReference, fetchUnlockRisk, fetchUsdStrength,
  confluenceScore15m, fetchFearGreedIndex, getFOMCWindow, getHighImpactMacroWindow, fetchTopTraderRatio, fetchSpotFuturesFlow, computeLiquidityProfile, rsi, stochasticOscillator, macd, adx,
  computeScore, buildSetup, fmtPrecio, buildAnalystMode, computeGodPerformance, detectSFP, ema, detectVolumeSpike, detectDivergencia, detectTrianguloCompresion, analizarRupturaCompresion, detectIFVG, detectActividadAnomala, fetchOnChainPressure, fetchTransferenciasToken, fetchTransferenciasTokenCached, fetchOnChainPressureCached, fetchLibroOrdenes, calcularPresionFlujo, calendarioMacro, buscarContratoToken, estadoWalletIntelligence, calidadTendenciaCinta, entradaRetrocesoCinta, nivelesCintaATR, horizontesSegunTamano, sintetizarTesis, detallesQueImportan, decidirQueHacer, analizarPorPasos, consultarMemoria, generarReporteResearch, mapaObstaculos, mapaCalorTemporal, scalpDiario, estructuraMarcoGrande, informeEstructuraBTC, precioVsPosicionamiento, fetchRatiosApalancamiento, verificarDatosSanos, analizarCorrelacion, detectZonasOfertaDemanda, detectNivelesEstructurales, computeVolumeProbability, detectLiquidezPorHorizonte, detectMarketPhase, explicarAnalisis, buscarTesisParecidas, postMortem, divergenciaMMD, regimenMercado,
} from '../thehaton-engine.js';
import { analisisDiario, svgAPng } from './diario.js';
import { lecturaSqueeze, textoSqueeze, swingHTF, textoSwingHTF, posicionesBallenas, cambiosBallenas, resumenBallenas, liquidezTocada, textoLiquidezTocada, nivelesLiquidacion, lineaLiquidaciones, volImplicita, fotoFactores, pingPong, evaluarShadowFx } from './factores.js';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const THRESHOLD = 7.6;
const TOP_N_BINANCE = 60;
// Universo operable: solo oro (PAXG), BTC, ETH y monedas grandes. Se puede cambiar con la variable ALLOWED_COINS (separadas por coma).
const ALLOWED_COINS = (process.env.ALLOWED_COINS || 'BTC,ETH,PAXG,BNB,SOL,XRP,ADA,DOGE,LINK,AVAX,LTC,TRX').split(',').map(x=>x.trim().toUpperCase()).filter(Boolean);
const DEX_NETWORKS = ['solana','base','eth'];
const STATE_FILE = 'telegram-bot/state.json';
const MAX_TRADES_PER_DAY = 4;
const KILL_SWITCH_DRAWDOWN = 0.30; // si el drawdown supera esto, se pausa la apertura de operaciones nuevas hasta revisión manual

const WORK_HOUR_START = 4;
const WORK_HOUR_END = 15;
const RISK_PCT = 0.02; // subido de 1% a 2% — probado con backtest real: sube la ganancia proporcional, sube también el drawdown máximo (hasta 23% en los peores casos probados). David lo eligió sabiendo ese trade-off.

// ---- Análisis de Wall Street (apertura/cierre) — solo informativo, NUNCA abre operaciones ----
function isUSDST(date){
  const year = date.getUTCFullYear();
  const marchFirst = new Date(Date.UTC(year,2,1));
  const secondSunday = 1 + ((7 - marchFirst.getUTCDay()) % 7) + 7;
  const dstStart = new Date(Date.UTC(year,2,secondSunday,7));
  const novFirst = new Date(Date.UTC(year,10,1));
  const firstSunday = 1 + ((7 - novFirst.getUTCDay()) % 7);
  const dstEnd = new Date(Date.UTC(year,10,firstSunday,6));
  return date>=dstStart && date<dstEnd;
}
function getWallStreetPulseType(now){
  const dst = isUSDST(now);
  const hourUTC = now.getUTCHours();
  const openHour = dst ? 14 : 15;  // ~9:30am ET (primer hora completa después de la apertura real)
  const closeHour = dst ? 20 : 21; // 4:00pm ET exacto
  if(hourUTC===openHour) return 'open';
  if(hourUTC===closeHour) return 'close';
  return null;
}

// ---- Análisis diario de BTC: 1 h antes de la apertura de Wall Street y 1 h después del cierre (plan para mañana) ----
async function sendTelegramImagen(png, caption){
  try{
    const fd = new FormData(); fd.append('chat_id', CHAT_ID); fd.append('caption', caption); fd.append('parse_mode', 'HTML');
    fd.append('photo', new Blob([png], { type: 'image/png' }), 'btc-analisis.png');
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, { method: 'POST', body: fd });
    if(!res.ok){ console.error('Error enviando imagen a Telegram:', await res.text()); return false; }
    return true;
  }catch(e){ console.error('Error enviando imagen:', e.message); return false; }
}
function tipoAnalisisDiario(now){
  const dst = isUSDST(now), h = now.getUTCHours();
  if(h === (dst ? 13 : 14)) return 'pre';       // 1 h antes de la apertura (9:30 ET)
  if(h === (dst ? 21 : 22)) return 'cierre';    // 1 h después del cierre (4:00 pm ET)
  return null;
}
async function runSqueeze(state){
  if(process.env.SQUEEZE_OFF==='1') return;
  state.lastSqz = state.lastSqz || {};
  for(const sym of ['BTC','ETH']){
    try{
      const r = await lecturaSqueeze(sym); if(!r) continue;
      const id = (r.estados[0] ? r.estados[0].id : '') + '|' + (r.spot || ''); if(id==='|') continue;
      const prev = state.lastSqz[sym]; if(prev && prev.id===id && Date.now()-prev.ts < 6*3600*1000) continue;
      state.lastSqz[sym] = { id, ts: Date.now() };
      const txt = textoSqueeze(r, sym, fmtPrecio); if(txt) sendPromises.push(sendTelegram(txt));
    }catch(e){ console.log('squeeze '+sym+': '+(e.message||e)); }
  }
}
async function runSwingHTF(state){
  if(process.env.SWING_OFF==='1') return;
  const h = new Date().getUTCHours(), m = new Date().getUTCMinutes();
  if(!(h % 4 === 0 && m < 30) && process.env.SWING_FORCE!=='1') return; // se evalúa 1 vez por vela de 4h
  state.lastSwing = state.lastSwing || {};
  try{
    const tk = await (await fetch('https://fapi.binance.com/fapi/v1/ticker/24hr')).json();
    const top = tk.filter(x => /USDT$/.test(x.symbol) && !/^(USDC|FDUSD|TUSD|BUSD)/.test(x.symbol)).sort((a, b) => +b.quoteVolume - +a.quoteVolume).slice(0, 30).map(x => x.symbol.replace(/USDT$/, ''));
    for(const sym of top){
      const prev = state.lastSwing[sym]; if(prev && Date.now() - prev.ts < 72*3600*1000) continue;
      const r = await swingHTF(sym); if(!r) continue;
      state.lastSwing[sym] = { ts: Date.now(), lado: r.lado };
      sendPromises.push(sendTelegram(textoSwingHTF(r, sym, fmtPrecio)));
    }
  }catch(e){ console.log('swing: '+(e.message||e)); }
}
async function runBallenas(state){
  if(process.env.BALLENAS_OFF==='1') return;
  try{
    const cur = await posicionesBallenas(); if(!cur) return;
    const prev = state.ballenas && state.ballenas.pos;
    const resumen = resumenBallenas(cur);
    if(!prev){ state.ballenas = { pos: cur, ts: Date.now() };
      if(resumen.length) sendPromises.push(sendTelegram('<b>Ballenas en Hyperliquid · seguimiento activado</b>\n'+resumen.join('\n')+'\n\nDe ahora en adelante aviso cuando una abre, cierra, aumenta o gira.')); return; }
    const ev = cambiosBallenas(prev, cur); state.ballenas = { pos: cur, ts: Date.now(), lastMsg: (state.ballenas && state.ballenas.lastMsg) || 0 };
    if(!ev.length) return;
    // Un solo mensaje, solo lo grande. Si ya avisé hace menos de 3 h, solo salta algo de $50M o más.
    const grande = ev[0].usd >= 50e6, reciente = Date.now() - (state.ballenas.lastMsg || 0) < 3*3600*1000;
    if(reciente && !grande) return;
    state.ballenas.lastMsg = Date.now();
    const top = ev.slice(0, 4), activos = [...new Set(top.map(e => e.a))];
    sendPromises.push(sendTelegram('<b>Ballena grande en Hyperliquid</b>\n'+top.map(e => e.txt).join('\n')+(ev.length>4?'\n… y '+(ev.length-4)+' movimientos más':'')+'\n\n'+resumenBallenas(cur, activos).join('\n')));
  }catch(e){ console.log('ballenas: '+(e.message||e)); }
}
async function runLiquidezTocada(state){
  if(process.env.LIQTAP_OFF==='1') return;
  state.lastLiqTap = state.lastLiqTap || {};
  for(const sym of ['BTC','ETH']){
    try{
      const lt = await liquidezTocada(sym); if(!lt) continue;
      const prev = state.lastLiqTap[sym];
      if(prev && prev.tipo===lt.tipo && Date.now()-prev.ts < 3*3600*1000) continue;
      state.lastLiqTap[sym] = { tipo: lt.tipo, ts: Date.now() };
      const act = lt.tipo==='TECHO' ? 'Si tenés largos: tomá ganancias o subí el stop. Un corto recién con confirmación.' : 'Si tenés cortos: tomá ganancias o bajá el stop. Un largo recién con confirmación.';
      sendPromises.push(sendTelegram(textoLiquidezTocada(lt, sym, fmtPrecio)+'\n\n'+act));
    }catch(e){ console.log('liqTap '+sym+': '+(e.message||e)); }
  }
}
async function runAnalisisDiario(state, capitalFlow){
  if(process.env.DIARIO_OFF === '1') return;
  const now = new Date(), tipo = tipoAnalisisDiario(now); if(!tipo) return;
  const dia = todayKey(); if(state.lastDiario && state.lastDiario.date === dia && state.lastDiario.tipo === tipo) return;
  try{
    const [d1h, d4h, d1d, eth] = await Promise.all(['1h','4h','1d'].map(tf => fetchTokenData('BTC', tf).catch(()=>null)).concat([fetchTokenData('ETH','4h').catch(()=>null)]));
    if(!d4h?.candles?.length || !d1h?.candles?.length){ console.log('  Análisis diario: sin datos de BTC, se reintenta en la próxima corrida.'); return; }
    const macro = await fetchMacroTrend('BTC').catch(()=>null);
    const [oiT, fT, ratio, usd] = await Promise.all([fetchOpenInterestTrend('BTC','4h').catch(()=>null), fetchFundingTrend('BTC').catch(()=>null), fetchTopTraderRatio('BTC','1h').catch(()=>null), fetchUsdStrength().catch(()=>null)]);
    const res4h = computeScore(d4h, macro, [], state.memory, { oiTrend: oiT?.trend||null, fundingTrend: fT?.trend||null, capitalFlow, usdStrength: usd }, null);
    const m4h = res4h.metrics;
    let rsi1d = null; try{ if(d1d?.candles?.length > 30){ const r1 = computeScore(d1d, null, [], state.memory, { capitalFlow }, null); rsi1d = r1.metrics?.lastRSI ?? null; } }catch(e){}
    let mmd = null; try{ if(eth?.candles?.length) mmd = divergenciaMMD(d4h.candles, eth.candles); }catch(e){}
    let regimen = null; try{ regimen = regimenMercado(d4h.candles); }catch(e){}
    let divergencia = null; try{ divergencia = detectDivergencia(d4h.candles); }catch(e){}
    const flujo = calcularPresionFlujo(d4h.candles, 30);
    const volImp = await volImplicita('BTC');
    const liqLv = await nivelesLiquidacion('BTC', d1h.candles);
    let sqz = null; try{ sqz = await lecturaSqueeze('BTC'); }catch(e){}
    const lecturaLiq = lecturaDeLiquidez(d4h.candles, res4h.structure, res4h.recommendation);
    let agenda = []; try{ agenda = calendarioMacro().proximos.filter(e => e.horas < 72); }catch(e){}
    const fundingPct = (typeof m4h.funding === 'number') ? m4h.funding * 100 : null;
    let nuevo = null; try{ nuevo = await H2.contexto('BTC'); }catch(e){}
    const _bal = (()=>{ try{ const p=state.ballenas&&state.ballenas.pos; if(!p) return null; const l=resumenBallenas(p,['BTC'])[0]; return l?('Ballenas (Hyperliquid) — '+l):null; }catch(e){ return null; } })();
    const R = analisisDiario({ nuevo, bal:_bal, sqz, volImp, tipo, c1h: d1h.candles, c4h: d4h.candles, m4h, flujo, divergencia, mmd, regimen, fundingPct, oiTrend: oiT?.trend, ratio, liqLv, lecturaLiq, agenda, rsi1d });
    const png = await svgAPng(R.svg);
    const cap = `<b>BTC · ${tipo === 'cierre' ? 'plan para mañana' : 'antes de la apertura'}</b>\nSesgo ${R.sesgo} · ${R.up} señales alcistas / ${R.dn} bajistas`;
    if(png) await sendTelegramImagen(png, cap);
    await sendTelegram(R.texto, { permitirRepetido: true });
    state.lastDiario = { date: dia, tipo };
    console.log(`  Análisis diario (${tipo}) enviado: ${R.sesgo}.`);
  }catch(e){ console.error('Error en el análisis diario:', e.message); }
}
async function runMarketPulse(state, capitalFlow){
  const now = new Date();
  const type = getWallStreetPulseType(now);
  if(!type) return;
  const todayKey2 = todayKey();
  const already = state.lastMarketPulse && state.lastMarketPulse.date===todayKey2 && state.lastMarketPulse.type===type;
  if(already) return;

  try{
    const results = {};
    for(const tf of ['1h','4h','1d']){
      const data = await fetchTokenData('BTC', tf);
      const macro = tf==='1d' ? null : await fetchMacroTrend('BTC').catch(()=>null);
      const oiTrendData = await fetchOpenInterestTrend('BTC', tf).catch(()=>null);
      const fundingTrendData = await fetchFundingTrend('BTC').catch(()=>null);
      const mc = { oiTrend: oiTrendData?.trend||null, fundingTrend: fundingTrendData?.trend||null, capitalFlow, usdStrength: await fetchUsdStrength().catch(()=>null) };
      results[tf] = computeScore(data, macro, [], state.memory, mc, null);
      if(tf==='4h') results['4h'].rawData = data; // guardamos el precio actual real de esta temporalidad
    }
    const votes = Object.values(results).map(r=>r.recommendation);
    const longCount = votes.filter(v=>v==='LONG').length, shortCount = votes.filter(v=>v==='SHORT').length;
    const lean = longCount>shortCount ? '🟢 Alcista' : shortCount>longCount ? '🔴 Bajista' : '⚪ Mixto, sin sesgo claro';

    // Niveles clave: soporte/resistencia y liquidez (Equal Highs/Lows) del marco de 4h, que es el
    // más representativo para un pulso "de día" (ni tan ruidoso como 1h, ni tan lento como 1D).
    const m4h = results['4h'].metrics;
    const st4h = results['4h'].structure;
    const price = m4h.price;
    const eqHighsTxt = st4h.eqHighs ? `$${st4h.eqHighs.toFixed(0)} (${st4h.eqHighsCount}x, liquidez compradora)` : 'sin cluster relevante detectado';
    const eqLowsTxt = st4h.eqLows ? `$${st4h.eqLows.toFixed(0)} (${st4h.eqLowsCount}x, liquidez vendedora)` : 'sin cluster relevante detectado';

    const ratio = await fetchTopTraderRatio('BTC', '1h').catch(()=>null);
    const ratioTxt = ratio ? `${ratio.ratio.toFixed(2)}:1 (${ratio.longPct.toFixed(0)}% long / ${ratio.shortPct.toFixed(0)}% short)` : 'no disponible';

    const fomc = getFOMCWindow(24);
    const fomcTxt = fomc.isNear
      ? (fomc.hoursUntil>0 ? `Anuncio de la Fed en ${fomc.hoursUntil.toFixed(0)}hs` : `la Fed anunció hace ${Math.abs(fomc.hoursUntil).toFixed(0)}hs`)
      : null;

    // Contexto de Wall Street real (mismo dato que ya usa la web, vía Twelve Data)
    let stocksTxt = null;
    try{
      const stocksRes = await fetch(`https://api.twelvedata.com/quote?symbol=SPY,QQQ&apikey=afd54daf55834d41ad0b535b16b9f3b4`).then(r=>r.json());
      const spy = stocksRes?.SPY, qqq = stocksRes?.QQQ;
      if(spy?.percent_change) stocksTxt = `S&P 500 ${parseFloat(spy.percent_change)>=0?'+':''}${parseFloat(spy.percent_change).toFixed(1)}%${qqq?.percent_change?`, Nasdaq ${parseFloat(qqq.percent_change)>=0?'+':''}${parseFloat(qqq.percent_change).toFixed(1)}%`:''}`;
    }catch(e){ /* si falla, seguimos sin este dato puntual */ }

    // Narrativa del movimiento reciente: último rechazo (swing high) -> último mínimo (swing low) -> ahora
    const pivots4h = st4h.pivots || [];
    const lastHighPivot = [...pivots4h].reverse().find(p=>p.type==='high');
    const lastLowPivot = [...pivots4h].reverse().find(p=>p.type==='low');
    let narrativa = '';
    if(lastHighPivot && lastLowPivot){
      const highFirst = lastHighPivot.i < lastLowPivot.i; // ¿el rechazo pasó antes que el mínimo?
      if(highFirst){
        narrativa = `Rechazo en $${lastHighPivot.price.toFixed(0)}, cayó a $${lastLowPivot.price.toFixed(0)} y ahora ${price>lastLowPivot.price?'está recuperándose':'sigue presionado'} hacia $${price.toFixed(0)}. `;
      } else {
        narrativa = `Rebote desde $${lastLowPivot.price.toFixed(0)}, llegó a $${lastHighPivot.price.toFixed(0)} y ahora ${price<lastHighPivot.price?'está corrigiendo':'sigue empujando'} hacia $${price.toFixed(0)}. `;
      }
    }

    // Posición respecto a las medias móviles principales (dato que faltaba vs. lo que pediste)
    const emaTxt = (m4h.lastE20!=null && m4h.lastE50!=null)
      ? (price > m4h.lastE20 && price > m4h.lastE50 ? 'por encima de sus medias móviles principales (EMA20/50)'
        : price < m4h.lastE20 && price < m4h.lastE50 ? 'por debajo de sus medias móviles principales (EMA20/50)'
        : 'justo entre sus medias móviles (EMA20/50), zona de indecisión')
      : null;

    // Tesis direccional con invalidación explícita, en vez de solo "sesgo mixto"
    let tesis;
    if(longCount>shortCount){
      tesis = `Sesgo alcista mientras se sostenga por encima de $${(m4h.support||price*0.97).toFixed(0)} (soporte 4h). Objetivo si continúa: zona de resistencia $${(m4h.resistance||price*1.03).toFixed(0)}. Se invalida con un cierre de vela 4h por debajo del soporte.`;
    } else if(shortCount>longCount){
      tesis = `Sesgo bajista mientras se mantenga por debajo de $${(m4h.resistance||price*1.03).toFixed(0)} (resistencia 4h). Objetivo si continúa: soporte en $${(m4h.support||price*0.97).toFixed(0)}. Se invalida con un cierre de vela 4h por encima de la resistencia.`;
    } else {
      tesis = `Sin sesgo claro entre los 3 marcos — mejor esperar una ruptura definida de $${(m4h.support||price*0.97).toFixed(0)}–$${(m4h.resistance||price*1.03).toFixed(0)} antes de operar.`;
    }

    // Párrafo narrativo tipo "todo junto", como en tu ejemplo, antes del desglose en líneas
    let parrafo = narrativa;
    parrafo += `Entrando en zona de resistencia ($${(m4h.resistance||price*1.03).toFixed(0)})`;
    if(emaTxt) parrafo += `, ${emaTxt}`;
    parrafo += '. ';
    const contextoExtra = [];
    if(fomcTxt) contextoExtra.push(fomcTxt);
    if(stocksTxt) contextoExtra.push(stocksTxt);
    if(ratio) contextoExtra.push(`los traders grandes ya están posicionados ${ratio.ratio>=1?'largos':'cortos'} (${ratioTxt})`);
    if(st4h.eqLows) contextoExtra.push(`hay liquidez esperando justo abajo, cerca de $${st4h.eqLows.toFixed(0)}`);
    if(contextoExtra.length) parrafo += 'Contexto: ' + contextoExtra.join('; ') + '.';

    const label = type==='open' ? 'Apertura de Wall Street' : 'Cierre de Wall Street';
    const contexto = type==='open' ? 'perspectiva de las próximas horas' : 'de cara al día de mañana';

    const lecturaLiqWS = lecturaDeLiquidez(results['4h'].rawData?.candles || [], results['4h'].structure, results['4h'].recommendation);
    const DIVW = '━━━━━━━━━━━━━━━━━━━━';
    let _lvWS = ''; try{ const h1 = await fetchTokenData('BTC','1h').catch(()=>null); const lv = h1?.candles ? await nivelesLiquidacion('BTC', h1.candles) : null; _lvWS = bloqueLiq({ liqLv: lv }); }catch(e){}
    const _wsCard = `<b>${label} · BTC/USDT</b>\n` +
      `Precio <code>$${price.toFixed(0)}</code> · Sesgo <b>${sinEmoji(String(lean))}</b>\n` +
      `Marcos: 1h ${results['1h'].recommendation} · 4h ${results['4h'].recommendation} · 1D ${results['1d'].recommendation}\n` +
      `Soporte <code>$${(m4h.support||0).toFixed(0)}</code> · Resistencia <code>$${(m4h.resistance||0).toFixed(0)}</code>\n\n` +
      `<b>Tesis</b>\n${sinEmoji(tesis)}\n\n` +
      _lvWS +
      `<i>${contexto} · pulso informativo, no es señal de entrada.</i>`;
    const _wsDet0 = (
      `${DIVW}\n📊 <b>MULTI-TIMEFRAME</b>\n` +
      `1h → ${results['1h'].recommendation}\n` +
      `4h → ${results['4h'].recommendation}\n` +
      `1D → ${results['1d'].recommendation}\n\n` +

      `${DIVW}\n📍 <b>NIVELES</b>\n` +
      `Soporte: <code>$${(m4h.support||0).toFixed(0)}</code>\n` +
      `Resistencia: <code>$${(m4h.resistance||0).toFixed(0)}</code>\n` +
      `Liquidez arriba: ${eqHighsTxt}\n` +
      `Liquidez abajo: ${eqLowsTxt}\n` +
      `⚖️ Long/Short (top traders): ${ratioTxt}\n\n` +

      (lecturaLiqWS ? `${DIVW}\n${lecturaLiqWS.texto}\n\n` : '') +

      // ═══ AGENDA DE LA SEMANA ═══
      // Los datos macro mueven el precio más que cualquier indicador técnico. Saber que el
      // miércoles salen las minutas de la Fed cambia cómo se lee todo lo demás.
      (() => {
        try{
          const cal = calendarioMacro();
          if(!cal.proximos.length) return '';
          const icono = i => i === 'MUY ALTO' ? '🔴' : i === 'ALTO' ? '🟠' : '🟡';
          const filas = cal.proximos.slice(0,4).map(e => {
            const cuando = e.horas < 24 ? `en ${Math.max(0,e.horas).toFixed(0)}h` : `en ${(e.horas/24).toFixed(0)} días`;
            const estimada = e.exacta ? '' : ' (fecha estimada)';
            return `${icono(e.impacto)} <b>${e.nombre}</b> — ${cuando}${estimada}`;
          }).join('\n');
          const grande = cal.proximos.find(e => e.impacto === 'MUY ALTO' && e.horas < 72);
          return `${DIVW}\n📅 <b>AGENDA DE LA SEMANA</b>\n${filas}\n` +
            (grande ? `<i>${grande.queEs}</i>\n` : '') +
            (cal.aviso ? `${cal.aviso}\n` : '') + '\n';
        }catch(e){ return ''; }
      })() +

      // ═══ FLUJO REAL DE BTC ═══
      // No es el netflow de exchanges de CryptoQuant (eso es de pago). Es quién está siendo más
      // agresivo AHORA: el volumen que ejecuta contra el libro, más el peso de las órdenes puestas.
      (await (async()=>{
        try{
          const flujo = calcularPresionFlujo(results['4h'].rawData?.candles || [], 30);
          const libro = await fetchLibroOrdenes('BTC', 'Binance');
          if(!flujo && !libro) return '';
          const p = [`${DIVW}\n🐳 <b>FLUJO REAL</b>`];
          if(flujo){
            const ic = flujo.sesgo==='COMPRADOR'?'🟢':flujo.sesgo==='VENDEDOR'?'🔴':'⚪';
            p.push(`${ic} ${flujo.resumen}`);
            if(Math.abs(flujo.cambio) > 6) p.push(`   ${flujo.tendencia}`);
          }
          if(libro){
            const ic = libro.sesgo==='COMPRADOR'?'🟢':libro.sesgo==='VENDEDOR'?'🔴':'⚪';
            p.push(`${ic} Órdenes puestas: $${(libro.usdCompra/1e6).toFixed(1)}M de compra contra $${(libro.usdVenta/1e6).toFixed(1)}M de venta (±2% del precio).`);
            // Los niveles concretos donde está el dinero: sin esto solo se sabía de qué lado
            // pesaba el libro, no en qué precios podía frenar el movimiento.
            if(libro.niveles?.length){
              for(const n of libro.niveles.slice(0, 3)){
                const ic2 = n.lado === 'compra' ? '🟢' : '🔴';
                const signo = n.distPct >= 0 ? '↑' : '↓';
                p.push(`   ${ic2} $${fmtPrecio(n.precio)} ${signo}${Math.abs(n.distPct)}% — $${(n.usd/1e6).toFixed(1)}M`);
              }
            }
            const muro = libro.muros[0];
            if(muro) p.push(`   🧱 Muro de ${muro.lado} en $${fmtPrecio(muro.precio)} a ${muro.distPct.toFixed(2)}%: ahí puede frenar.`);
          }
          return p.join('\n') + '\n\n';
        }catch(e){ return ''; }
      })()) +

      `${DIVW}\n📌 <b>TESIS</b>\n${tesis}\n\n` +
      `${parrafo}\n\n` +
      `⚠️ Pulso informativo del mercado, no es una señal de entrada.`
    );
    const _wsDet = sinEmoji(_wsDet0).replace(/(^|\n)━+\n/g,'$1');
    sendPromises.push(sendTelegram(_wsCard));
    { let _d=String(_wsDet); if(_d.length>3600){ const cut=_d.lastIndexOf('\n\n',3600); _d=_d.slice(0,cut>500?cut:3600)+'\n…'; } sendPromises.push(sendTelegram(`<b>Detalle · Wall Street</b>\n<blockquote expandable>${_d}</blockquote>`, { permitirRepetido: true })); }
    state.lastMarketPulse = { date: todayKey2, type };
  }catch(e){ console.error('Error en el análisis de Wall Street:', e.message); }
}

const THESIS_EXPIRY_HOURS = 18; // si no confirma entrada en este tiempo, se archiva como expirada
// (el breakeven ahora se maneja al tomar el 50% en TP1, ver manageActiveTheses)
const MAX_DAYS_OPEN_LIMIT = 30; // cierre forzado si una tesis queda abierta más de este tiempo sin resolver

// Editá esta lista con las monedas que operás aunque no estén en el top 60 de Binance
const CUSTOM_COINS = ['TIA','SEI','JUP','PYTH','WIF','ORDI','STRK','ENA','W','TNSR'];

let sendPromises = [];
let _narrDigest = []; // tesis que siguen en pie: se avisan juntas en un solo mensaje

// ═══════════════════════════════════════════════════════════════════════
// LIQUIDEZ MULTI-TEMPORALIDAD
// Antes la liquidez se leía SOLO en 15m. Con 220 velas eso son 2 días y medio: se veían los
// niveles del día, pero no dónde se vinieron acumulando stops durante semanas.
// Y era incoherente con el resto del sistema, que detecta la tesis en 4h.
//
// Ahora se leen las tres y se distingue el peso de cada una:
//   1D  → los niveles que más importan, donde hay stops de swing acumulados
//   4h  → la temporalidad donde se detecta la tesis
//   15m → dónde puede reaccionar el precio en las próximas horas
// ═══════════════════════════════════════════════════════════════════════
async function liquidezMultiTF(symbol, candles15, precio, marketCap, vol24hUsd){
  // ═══ QUÉ TIMEFRAMES MIRAR SEGÚN EL TAMAÑO ═══
  // Antes eran tres fijos (15m, 4h, 1d) para toda moneda. Eso está mal en los dos extremos:
  //  · A BTC le faltaba el marco mensual, donde están los niveles que más respeta.
  //  · A una memecoin que rota 2x su market cap por día le sobra el marco diario: los que
  //    estaban posicionados ahí ya salieron, el nivel no lo defiende nadie.
  const horizontes = horizontesSegunTamano(marketCap, vol24hUsd);
  const capas = [];
  const agregar = (tf, velas, peso) => {
    if(!velas?.length || velas.length < 40) return;
    try{
      const liq = detectLiquidezPorHorizonte(velas);
      const perfil = computeLiquidityProfile(velas, precio, 200);
      if(!liq && !perfil) return;
      capas.push({ tf, peso, liq, perfil });
    }catch(e){ /* si una temporalidad falla, seguimos con las otras */ }
  };

  const pesos = { '15m':1, '1h':1.6, '4h':2.4, '1d':3.2, '1mo':4 };
  agregar('15m', candles15, pesos['15m']);
  // Se traen solo los marcos que corresponden al tamaño de esta moneda, en paralelo
  const extra = horizontes.tfs.filter(tf => tf !== '15m');
  const traidos = await Promise.allSettled(extra.map(tf => fetchTokenData(symbol, tf)));
  extra.forEach((tf, k) => {
    const r = traidos[k];
    if(r.status === 'fulfilled' && r.value?.candles) agregar(tf, r.value.candles, pesos[tf] || 1);
  });
  if(!capas.length) return null;

  // Se juntan todos los niveles de todas las temporalidades. Un nivel que aparece en 1D pesa
  // el triple que uno de 15m, porque hay muchísimos más stops detrás.
  const niveles = [];
  for(const capa of capas){
    for(const lado of ['cercanaArriba','lejanaArriba','cercanaAbajo','lejanaAbajo']){
      const n = capa.liq?.[lado];
      if(!n?.precio) continue;
      niveles.push({
        precio: n.precio, toques: n.toques || 1, consumida: !!n.consumida,
        tf: capa.tf, peso: capa.peso,
        arriba: n.precio > precio,
        distPct: Math.abs(n.precio - precio)/precio*100,
        fuerza: (n.toques||1) * capa.peso,
      });
    }
  }
  if(!niveles.length) return null;

  // Niveles casi iguales de distintas temporalidades se unifican: si 1D y 4h marcan el mismo
  // precio, no son dos niveles, es UN nivel confirmado por dos marcos — y eso lo hace más fuerte.
  const unificados = [];
  for(const n of niveles.sort((a,b)=>b.fuerza-a.fuerza)){
    const cerca = unificados.find(u => Math.abs(u.precio - n.precio)/precio < 0.004 && u.arriba === n.arriba);
    if(cerca){
      cerca.fuerza += n.fuerza;
      cerca.toques += n.toques;
      if(!cerca.tfs.includes(n.tf)) cerca.tfs.push(n.tf);
      cerca.consumida = cerca.consumida && n.consumida;
    } else {
      unificados.push({ ...n, tfs:[n.tf] });
    }
  }

  const arriba = unificados.filter(n=>n.arriba).sort((a,b)=>a.distPct-b.distPct);
  const abajo  = unificados.filter(n=>!n.arriba).sort((a,b)=>a.distPct-b.distPct);
  const masFuerte = [...unificados].sort((a,b)=>b.fuerza-a.fuerza)[0] || null;
  const perfil1D = capas.find(c=>c.tf==='1D')?.perfil || capas.find(c=>c.tf==='4h')?.perfil || capas[0]?.perfil;

  return {
    temporalidades: capas.map(c=>c.tf),
    arriba: arriba.slice(0,3), abajo: abajo.slice(0,3),
    masFuerte,
    poc: perfil1D?.poc ?? null, vah: perfil1D?.vah ?? null, val: perfil1D?.val ?? null,
    dentroDelArea: perfil1D?.dentroDelAreaDeValor ?? null,
    // Hacia qué lado tira la liquidez, contando el peso de cada temporalidad
    sesgo: (()=>{
      const fa = arriba.filter(n=>!n.consumida).reduce((s,n)=>s+n.fuerza,0);
      const fb = abajo.filter(n=>!n.consumida).reduce((s,n)=>s+n.fuerza,0);
      if(fa + fb === 0) return 'NEUTRO';
      const d = (fa-fb)/(fa+fb);
      return d > 0.25 ? 'ARRIBA' : d < -0.25 ? 'ABAJO' : 'EQUILIBRADO';
    })(),
  };
}

// ═══════════════════════════════════════════════════════════════════════
// LECTURA DE LIQUIDEZ INTERPRETADA
// No alcanza con mostrar los números de liquidez: hay que decir qué es PROBABLE que haga el precio.
// Combina la liquidez cercana (equal highs/lows, con cantidad de toques como medida de fuerza),
// el POC del perfil de volumen, y el Estocástico — porque el mismo nivel de liquidez significa algo
// distinto según si el momentum tiene espacio o ya está agotado.
// ═══════════════════════════════════════════════════════════════════════
// Recibe DOS temporalidades a propósito. Antes solo miraba 15m (unos 2 días y medio de historia),
// así que veía niveles recientes pero se perdía los que de verdad importan: donde se acumularon
// stops durante semanas, que están en 4h. Era incoherente que la tesis se detecte en 4h y la
// liquidez se lea solo en 15m.
function lecturaDeLiquidez(candles, estructura, dirTesis, candles4h){
  try{
    const precio = candles.at(-1).c;
    const liq = detectLiquidezPorHorizonte(candles);
    const perfil = computeLiquidityProfile(candles, precio, 200);
    const st = stochasticOscillator(candles);
    const k = st.k.at(-1);

    if(!liq && !perfil) return null;

    const lineas = [];
    const fuerzaTxt = t => t>=4 ? 'fuerte' : t>=3 ? 'media' : 'débil';

    // 1 y 2: liquidez más cercana arriba y abajo, con su fuerza
    const arriba = liq?.cercanaArriba || liq?.lejanaArriba;
    const abajo  = liq?.cercanaAbajo  || liq?.lejanaAbajo;
    if(arriba) lineas.push(`▲ Arriba: <code>$${fmtPrecio(arriba.precio)}</code> (+${arriba.distPct.toFixed(1)}%) · ${fuerzaTxt(arriba.toques)}, ${arriba.toques} toques${arriba.consumida?' · ya barrida':''}`);
    if(abajo)  lineas.push(`▼ Abajo: <code>$${fmtPrecio(abajo.precio)}</code> (−${abajo.distPct.toFixed(1)}%) · ${fuerzaTxt(abajo.toques)}, ${abajo.toques} toques${abajo.consumida?' · ya barrida':''}`);

    // 3: cuál es la más fuerte
    let ladoFuerte = null;
    if(arriba && abajo){
      ladoFuerte = arriba.toques > abajo.toques ? 'arriba' : abajo.toques > arriba.toques ? 'abajo' : 'pareja';
      lineas.push(`Predomina: <b>${ladoFuerte==='pareja'?'equilibrada (sin lado dominante)':ladoFuerte}</b>`);
    } else if(arriba){ ladoFuerte='arriba'; lineas.push('Predomina: <b>arriba</b> (abajo sin nivel claro)'); }
    else if(abajo){ ladoFuerte='abajo'; lineas.push('Predomina: <b>abajo</b> (arriba sin nivel claro)'); }

    if(perfil?.poc){ const dp=(perfil.poc-precio)/precio*100; lineas.push(`POC (zona de mayor volumen): <code>$${fmtPrecio(perfil.poc)}</code> (${dp>=0?'+':'−'}${Math.abs(dp).toFixed(1)}%)${Math.abs(dp)>8?' · lejos del precio, solo referencia':''}`); }

    // ═══ LIQUIDEZ DEL MARCO MAYOR ═══
    // Los niveles de 4h pesan más: llevan semanas acumulando órdenes. Cuando uno de 15m
    // coincide con uno de 4h, ese nivel es mucho más fuerte que cualquiera de los dos solo.
    let liq4h = null, confluencia = null;
    if(candles4h?.length >= 60){
      try{
        liq4h = detectLiquidezPorHorizonte(candles4h);
        const a4 = liq4h?.cercanaArriba || liq4h?.lejanaArriba;
        const b4 = liq4h?.cercanaAbajo || liq4h?.lejanaAbajo;
        if(a4) lineas.push(`▲ 4h: <code>$${fmtPrecio(a4.precio)}</code> (+${a4.distPct.toFixed(1)}%) · ${fuerzaTxt(a4.toques)}`);
        if(b4) lineas.push(`▼ 4h: <code>$${fmtPrecio(b4.precio)}</code> (−${b4.distPct.toFixed(1)}%) · ${fuerzaTxt(b4.toques)}`);

        // ¿Coincide algún nivel de 15m con uno de 4h? Ese es el nivel que hay que mirar.
        const coincide = (n1, n2) => n1 && n2 && Math.abs(n1.precio - n2.precio)/n2.precio < 0.012;
        if(coincide(arriba, a4)) confluencia = { lado:'arriba', precio:a4.precio, dist:a4.distPct };
        else if(coincide(abajo, b4)) confluencia = { lado:'abajo', precio:b4.precio, dist:b4.distPct };
      }catch(e){ /* si falla, se sigue con la lectura de 15m */ }
    }

    // Estado del Estocástico
    let estadoStoch = 'sin datos';
    if(k!=null) estadoStoch = k>=80 ? 'sobrecomprado' : k<=20 ? 'sobrevendido' : k>=60 ? 'alto, con poco espacio' : k<=40 ? 'bajo, con espacio' : 'neutral';

    // 4: QUÉ ES PROBABLE QUE HAGA EL PRECIO
    // Acá está el valor: el mismo nivel significa algo distinto según el momentum.
    const interpretacion = [];
    if(k!=null){
      const cercaArriba = arriba && !arriba.consumida && arriba.distPct <= 2;
      const cercaAbajo  = abajo  && !abajo.consumida  && abajo.distPct  <= 2;

      if(cercaArriba && k >= 70){
        interpretacion.push(`Hay liquidez a solo ${arriba.distPct.toFixed(1)}% arriba y el Estocástico está en ${k.toFixed(0)} (agotado). Es probable que el precio barra esa liquidez y luego revierta: sería un barrido, no una continuación.`);
      } else if(cercaAbajo && k <= 30){
        interpretacion.push(`Hay liquidez a solo ${abajo.distPct.toFixed(1)}% abajo y el Estocástico está en ${k.toFixed(0)} (agotado a la baja). Es probable que el precio barra esa liquidez y luego rebote.`);
      } else if(cercaArriba && k < 60){
        interpretacion.push(`Hay liquidez a ${arriba.distPct.toFixed(1)}% arriba y el Estocástico en ${k.toFixed(0)} todavía tiene recorrido. Hay espacio real para que el precio llegue hasta esa zona.`);
      } else if(cercaAbajo && k > 40){
        interpretacion.push(`Hay liquidez a ${abajo.distPct.toFixed(1)}% abajo y el Estocástico en ${k.toFixed(0)} tiene espacio para bajar. Hay recorrido hacia esa zona.`);
      } else if(ladoFuerte && ladoFuerte!=='pareja'){
        const obj = ladoFuerte==='arriba' ? arriba : abajo;
        interpretacion.push(`La liquidez más fuerte está ${ladoFuerte}, a ${obj.distPct.toFixed(1)}%, con el Estocástico en ${k.toFixed(0)}. Es el principal punto de atracción del precio por ahora.`);
      }

      // La confluencia entre marcos es la señal más fuerte de todas
      if(confluencia){
        interpretacion.push(`🎯 El nivel de $${fmtPrecio(confluencia.precio)} (${confluencia.dist.toFixed(1)}% ${confluencia.lado}) aparece en 15m Y en 4h: es el nivel más importante del gráfico ahora, porque lleva semanas acumulando órdenes.`);
      }

      // Advertencia si la liquidez fuerte va en contra de la tesis
      if(dirTesis && ladoFuerte && ladoFuerte!=='pareja'){
        const enContra = (dirTesis==='LONG' && ladoFuerte==='abajo') || (dirTesis==='SHORT' && ladoFuerte==='arriba');
        if(enContra) interpretacion.push(`⚠️ Atención: la liquidez dominante está ${ladoFuerte}, en contra de esta operación. El precio podría barrerla antes de moverse a favor.`);
      }
    }

    return {
      lineas, estadoStoch, k,
      interpretacion: interpretacion.join(' '),
      ladoFuerte,
      liq4h, confluencia,
      texto: `<b>LIQUIDEZ</b>\n${lineas.join('\n')}\nEstocástico: <b>${estadoStoch}</b>${k!=null?` (${k.toFixed(0)})`:''}\n\n<b>Lectura:</b> <i>${interpretacion.join(' ') || 'Sin niveles de liquidez definidos cerca del precio; no hay una lectura direccional clara.'}</i>`,
    };
  }catch(e){ registrarFallo(`null#5`, e); return null; }
}

// ═══════════════════════════════════════════════════════════════════════
// LECTURA UNIFICADA
// El problema que resuelve: el mensaje mostraba liquidez, libro de órdenes, wallets, on-chain y
// actividad anómala como cinco bloques sueltos. Si tres decían lo mismo no se notaba, y si se
// contradecían tampoco.
//
// Esta función los junta y responde una sola pregunta: ¿todo esto apunta al mismo lado?
// Cuando varias capas coinciden, eso vale mucho más que cualquiera de ellas por separado.
// Cuando se contradicen, hay que saberlo antes de entrar.
// ═══════════════════════════════════════════════════════════════════════
function lecturaUnificada({ dir, liqMulti, libro, flujo, wallets, onchain, anomalo, precio }){
  const capas = [];
  const sumar = (nombre, sesgo, texto, peso = 1) => {
    if(!sesgo || sesgo === 'NEUTRO' || sesgo === 'EQUILIBRADO') {
      capas.push({ nombre, sesgo:'NEUTRO', texto, peso:0, voto:0 });
      return;
    }
    const esLong = sesgo === 'LONG' || sesgo === 'ARRIBA' || sesgo === 'COMPRADOR' || sesgo === 'ALCISTA';
    capas.push({ nombre, sesgo: esLong?'LONG':'SHORT', texto, peso, voto: (esLong?1:-1)*peso });
  };

  // La liquidez pesa más porque ahora mira tres temporalidades, no una
  if(liqMulti?.sesgo){
    const m = liqMulti.masFuerte;
    sumar('Liquidez', liqMulti.sesgo,
      m ? `El nivel más fuerte está ${m.arriba?'arriba':'abajo'}, a ${m.distPct.toFixed(1)}% (${m.tfs.join('+')}, ${m.toques} toques)`
        : 'Sin un nivel dominante claro', 2);
  }
  // El resumen se corta por longitud, no por punto: split('.') partía los números decimales
  // y salía "Hay $1" en vez de "Hay $1.2M de venta...".
  const recortar = (t, max=95) => !t ? '' : (t.length <= max ? t.replace(/\.$/,'') : t.slice(0, max).replace(/[\s,.]+$/,'') + '…');
  if(libro?.sesgo) sumar('Libro de órdenes', libro.sesgo, recortar(libro.resumen), 1.5);
  if(flujo?.sesgo) sumar('Flujo de órdenes', flujo.sesgo, `${flujo.pctComprador}% del volumen fue comprador agresivo`, 1.5);
  if(wallets?.direccion) sumar('Wallets', wallets.direccion, recortar(wallets.resumen), 1);
  if(onchain?.direccion) sumar('Actividad DEX', onchain.direccion, recortar(onchain.resumen), 1);

  const conVoto = capas.filter(c => c.peso > 0);
  if(!conVoto.length) return null;

  const total = conVoto.reduce((s,c)=>s+c.voto, 0);
  const pesoTotal = conVoto.reduce((s,c)=>s+c.peso, 0);
  const alineacion = pesoTotal > 0 ? total/pesoTotal : 0;   // +1 todo LONG, -1 todo SHORT

  const aFavor = conVoto.filter(c => c.sesgo === dir);
  const enContra = conVoto.filter(c => c.sesgo !== dir);
  const sesgoGeneral = alineacion > 0.3 ? 'LONG' : alineacion < -0.3 ? 'SHORT' : 'DIVIDIDO';

  // El veredicto que importa: ¿todo esto acompaña la operación o no?
  const veredicto = sesgoGeneral === 'DIVIDIDO'
    ? `➖ Las señales de mercado están divididas: ${aFavor.length} acompañan y ${enContra.length} van en contra.`
    : sesgoGeneral === dir
    ? `✅ ${aFavor.length} de ${conVoto.length} señales de mercado acompañan este ${dir}.`
    : `⚠️ El conjunto de señales apunta a ${sesgoGeneral}, no a ${dir}. ${enContra.length} de ${conVoto.length} van en contra de esta operación.`;

  return {
    alineacion: +alineacion.toFixed(2),
    sesgoGeneral,
    acompana: sesgoGeneral === 'DIVIDIDO' ? 'dividido' : sesgoGeneral === dir ? 'acompaña' : 'contradice',
    capas, aFavor: aFavor.length, enContra: enContra.length, total: conVoto.length,
    veredicto,
    // Texto listo para el mensaje: una sola sección en vez de cinco sueltas
    texto: [
      `${sesgoGeneral === dir ? '🟢' : sesgoGeneral === 'DIVIDIDO' ? '⚪' : '🔴'} <b>LECTURA DE MERCADO</b>`,
      veredicto,
      '',
      ...capas.map(c => {
        const ic = c.peso === 0 ? '⚪' : c.sesgo === dir ? '🟢' : '🔴';
        return `${ic} <b>${c.nombre}</b>: ${c.texto}`;
      }),
      anomalo?.hayAlgo ? `\n${anomalo.nivel==='MUY ALTA'?'🚨':'⚠️'} <b>Actividad inusual</b> (${anomalo.nivel.toLowerCase()}): ${anomalo.señales.map(s=>s.tipo).join(', ')}` : null,
    ].filter(x => x !== null).join('\n'),
  };
}

// ═══ ENVÍO A TELEGRAM CON PARTIDO AUTOMÁTICO ═══
// BUG CORREGIDO: los mensajes de señal crecieron mucho (liquidez, flujo, explain engine,
// analista, recorrido...) y superaban los 4096 caracteres que Telegram acepta como máximo.
// Cuando eso pasaba, Telegram devolvía error 400 y el mensaje NO llegaba — pero la operación
// ya había quedado abierta. Por eso aparecían operaciones sin su mensaje.
//
// Ahora se parte en varios mensajes por los divisores, y si el HTML falla se reintenta en
// texto plano antes de darse por vencido.
const LIMITE_TELEGRAM = 4000;   // 4096 es el máximo real; se deja margen

function partirMensaje(texto){
  if(texto.length <= LIMITE_TELEGRAM) return [texto];
  const partes = [];
  // Se corta por los divisores para que cada parte quede completa y legible
  const bloques = texto.split('━━━━━━━━━━━━━━━━━━━━');
  let actual = '';
  for(const b of bloques){
    const candidato = actual ? `${actual}━━━━━━━━━━━━━━━━━━━━${b}` : b;
    if(candidato.length > LIMITE_TELEGRAM && actual){
      partes.push(actual.trim());
      actual = b;
    } else actual = candidato;
  }
  if(actual.trim()) partes.push(actual.trim());
  // Si algún bloque suelto sigue siendo enorme, se corta a lo bruto
  return partes.flatMap(p => {
    if(p.length <= LIMITE_TELEGRAM) return [p];
    const trozos = [];
    for(let i=0; i<p.length; i+=LIMITE_TELEGRAM) trozos.push(p.slice(i, i+LIMITE_TELEGRAM));
    return trozos;
  });
}

async function enviarUno(text, sinHtml = false){
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  const cuerpo = { chat_id: CHAT_ID, text: sinHtml ? text.replace(/<[^>]+>/g,'') : text };
  if(!sinHtml) cuerpo.parse_mode = 'HTML';
  const res = await fetch(url, {
    method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(cuerpo)
  });
  if(res.ok) return true;
  const detalle = await res.text().catch(()=> '');
  // Si el problema es el HTML mal formado, se reintenta en texto plano: es preferible
  // un mensaje sin formato a no recibir nada.
  if(!sinHtml && /parse|entity|tag/i.test(detalle)){
    console.error('Telegram rechazó el HTML, reintentando en texto plano:', detalle.slice(0,120));
    return enviarUno(text, true);
  }
  console.error('Error enviando a Telegram:', detalle.slice(0, 200));
  return false;
}

// El umbral mínimo para considerar una transferencia depende del tamaño de la moneda.
// Antes era $5.000 fijos: en una moneda de $36M eso es el 0,014% del market cap, así que
// casi todo el movimiento real quedaba filtrado como "ruido" y el panel salía vacío.
// Ahora se usa el 0,05% del market cap, con un piso de $500 y un techo de $50.000.
function umbralWallet(marketCap){
  if(!marketCap || marketCap <= 0) return 1000;
  // El 0,02% del market cap: en una moneda de $36M da $7.200, que es un movimiento
  // que se nota de verdad; en una de $2.000M da $50.000 (el techo), que también.
  // Piso de $1.000 para que en monedas muy chicas no entre cualquier cosa.
  return Math.min(50000, Math.max(1000, marketCap * 0.0002));
}

// ═══ EVITAR MENSAJES REPETIDOS ═══
// GitHub Actions a veces ejecuta la misma corrida dos veces (reintentos, corridas superpuestas
// cuando una tarda más de 30 min), y ahí llegaban mensajes duplicados. También pasaba con los
// avisos que se generan en cada corrida mientras la situación no cambia.
// Se guarda una huella de cada mensaje enviado; si el mismo texto vuelve a salir dentro de la
// ventana, no se manda.
// LAS HUELLAS VAN EN EL ESTADO, NO EN MEMORIA.
// Este era el error: `new Map()` se borra cuando termina la corrida. El bot arranca cada
// 30 minutos desde cero, así que el filtro solo evitaba repetidos DENTRO de una corrida —
// y el problema era justamente entre corridas: el mismo mensaje 20 veces en 10 horas.
// Guardándolas en state.json (que se commitea al repo) sí persisten.
let _huellasEnviadas = new Map();

// ═══ REGISTRO DE FALLOS SILENCIOSOS ═══
// Antes había 44 bloques catch que se tragaban el error sin dejar rastro. Por eso las
// wallets estuvieron rotas semanas sin que nadie lo notara: fallaban en silencio.
// Ahora cada fallo se cuenta y se muestra al final de la corrida.
const _fallos = [];
function registrarFallo(donde, err){
  _fallos.push({ donde, msg: err?.message || String(err), cuando: Date.now() });
}
function resumenFallos(){
  if(!_fallos.length) return '  ✅ Sin errores silenciosos en esta corrida.';
  // Se agrupan por mensaje: veinte fallos iguales son un problema, no veinte
  const porMsg = {};
  for(const f of _fallos){
    const k = f.msg.slice(0, 60);
    porMsg[k] = (porMsg[k] || 0) + 1;
  }
  const lineas = Object.entries(porMsg)
    .sort((a,b) => b[1] - a[1])
    .map(([m, n]) => `     ${n}× ${m}`);
  return `  ⚠️ ${_fallos.length} error(es) silencioso(s):\n` + lineas.join('\n');
}

const VENTANA_ANTIREPETIDO = 6 * 3600 * 1000;   // 6 horas

function cargarHuellas(state){
  _huellasEnviadas = new Map(Object.entries(state.huellasMensajes || {}));
  // Se limpian las vencidas al cargar, para que el estado no crezca
  const corte = Date.now() - VENTANA_ANTIREPETIDO;
  for(const [k, v] of _huellasEnviadas) if(v < corte) _huellasEnviadas.delete(k);
}
function guardarHuellas(state){
  state.huellasMensajes = Object.fromEntries(_huellasEnviadas);
}

function huellaDe(texto){
  // ═══ CÓMO SE ARMA LA HUELLA ═══
  // Se ignoran los números que cambian solos (precios, horas, P&L), para que
  // "esperando, precio 0.0089" y "esperando, precio 0.0091" cuenten como el mismo aviso.
  //
  // PERO el símbolo de la moneda SE CONSERVA. Sin eso, "esperando: Fear & Greed adverso"
  // para JUP y para FOGO daban la misma huella y el segundo no se enviaba nunca — un aviso
  // legítimo perdido. Con el símbolo adentro, cada moneda tiene su propia huella.
  const t = String(texto);

  // Los símbolos aparecen como $WIF, <b>WIF</b> o "WIF (cap chico)". Se extraen todos
  // los que estén en mayúsculas de 2 a 12 caracteres, que es el formato de los tickers.
  const simbolos = [...new Set(
    (t.match(/\$([A-Z0-9]{2,12})\b/g) || []).concat(t.match(/\b([A-Z0-9]{2,12})(?=\s*\((?:cap chico|custom)\))/g) || [])
  )].join('|');

  const limpio = t
    .replace(/<[^>]+>/g, '')                 // etiquetas HTML
    .replace(/\$?\d[\d.,]*%?/g, '#')         // cualquier número
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);

  // La huella junta el símbolo con el texto sin números
  const base = `${simbolos}::${limpio}`;
  let h = 0;
  for(let i = 0; i < base.length; i++){ h = ((h << 5) - h + base.charCodeAt(i)) | 0; }
  return String(h);
}

// ═══ ON-CHAIN BTC (Coin Metrics Community, gratis y sin clave) ═══
// Solo informativo: se agrega una línea al mensaje de Telegram. No cambia puntajes ni decisiones.
let _chainCache = null;
async function fetchChainBTC(){
  if(_chainCache && Date.now()-_chainCache.t < 10*60*1000) return _chainCache.v;
  const get = async (m)=>{
    try{
      const ctl = new AbortController(); const to = setTimeout(()=>ctl.abort(), 7000);
      const r = await fetch(`https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics=${m}&frequency=1d&page_size=3&paging_from=end`, { signal: ctl.signal });
      clearTimeout(to); if(!r.ok) return null;
      const j = await r.json(); const d = (j.data||[]).filter(x=>x[m]!=null); const v = d.length ? +d[d.length-1][m] : null;
      return Number.isFinite(v) ? v : null;
    }catch(e){ return null; }
  };
  const fin = await get('FlowInExUSD'), fout = await get('FlowOutExUSD'), mvrv = await get('CapMVRVCur');
  const v = { net: (fin!=null&&fout!=null) ? fin-fout : null, mvrv };
  _chainCache = { t: Date.now(), v }; return v;
}
async function chainLineFor(dir){
  try{
    const c = await fetchChainBTC(); const p = [];
    if(c.net!=null){
      const m = Math.abs(c.net)/1e6, favor = (c.net<0 && dir==='LONG') || (c.net>0 && dir==='SHORT');
      p.push(`${c.net<0?'salen':'entran'} ${m.toFixed(0)}M a exchanges ${favor?'✅ a favor':'⚠️ en contra'}`);
    }
    if(c.mvrv!=null) p.push(`MVRV ${c.mvrv.toFixed(2)}${c.mvrv>3?' (caro)':c.mvrv<1?' (barato)':''}`);
    return p.length ? `⛓ On-chain BTC (ayer): ${p.join(' · ')}\n` : '';
  }catch(e){ return ''; }
}

// ═══ ESTRATEGIA DE ENTRADA: Power of Three (4H) · Turtle Soup · Envolvente · Teoría de subasta ═══
// Mismo motor que usa la app (capa "Estrategia"). Solo informa y puntúa calidad: no cambia la decisión del bot.

/* Estrategia de entrada: Power of Three (AMD) · Turtle Soup · Envolvente · Teoría de subasta */
function krPlay(B,from){
 var n=B.length; if(n<60) return null; from=Math.max(30,from==null?30:from);
 var H=function(i){return B[i].high},L=function(i){return B[i].low},C=function(i){return B[i].close},O=function(i){return B[i].open};
 var tr=[],i,j; for(i=0;i<n;i++) tr.push(i?Math.max(H(i)-L(i),Math.abs(H(i)-C(i-1)),Math.abs(L(i)-C(i-1))):H(i)-L(i));
 var atr=function(k){ var s=0,c=0; for(var q=Math.max(0,k-13);q<=k;q++){ s+=tr[q]; c++; } return s/c; };
 var dt=B[n-1].time-B[n-2].time||3600, day=function(t){return Math.floor(t/86400)};
 var days={}; for(i=0;i<n;i++){ var d=day(B[i].time); if(!days[d]) days[d]={a:i,b:i}; days[d].b=i; }
 var blocks={}; if(dt<=3600) for(i=0;i<n;i++){ var bk=Math.floor(B[i].time/14400); if(!blocks[bk]) blocks[bk]={a:i,b:i,hi:H(i),lo:L(i)}; var rb=blocks[bk]; rb.b=i; rb.hi=Math.max(rb.hi,H(i)); rb.lo=Math.min(rb.lo,L(i)); }
 var va={}; Object.keys(days).forEach(function(d){ var r=days[d]; if(r.b-r.a<6) return; var mn=1e18,mx=-1e18,k; for(k=r.a;k<=r.b;k++){ mn=Math.min(mn,L(k)); mx=Math.max(mx,H(k)); } var NB=24,bin=(mx-mn)/NB||1,pv=[]; for(k=0;k<NB;k++) pv.push(0); var tot=0; for(k=r.a;k<=r.b;k++){ var m=Math.min(NB-1,Math.floor(((H(k)+L(k)+C(k))/3-mn)/bin)); pv[m]+=B[k].v; tot+=B[k].v; } var pi=0; for(k=1;k<NB;k++) if(pv[k]>pv[pi]) pi=k; var lo=pi,hi=pi,acc=pv[pi]; while(acc<.7*tot&&(lo>0||hi<NB-1)){ var dn=lo>0?pv[lo-1]:-1,up=hi<NB-1?pv[hi+1]:-1; if(up>=dn){ hi++; acc+=pv[hi]; } else { lo--; acc+=pv[lo]; } } va[d]={val:mn+lo*bin,vah:mn+(hi+1)*bin,poc:mn+(pi+.5)*bin}; });
 var prevVA=function(k){ var d=day(B[k].time); for(var q=1;q<=4;q++){ if(va[d-q]) return va[d-q]; } return null; };
 var bpd=86400/dt, q4=Math.round(bpd/4), amdOk=dt<=14400&&bpd>=6;
 var amdAt=function(k){ if(!amdOk) return null; var r=days[day(B[k].time)]; if(!r||k<r.a+q4) return {ph:'A'}; var hi=-1e18,lo=1e18,m; for(m=r.a;m<r.a+q4;m++){ hi=Math.max(hi,H(m)); lo=Math.min(lo,L(m)); } for(m=r.a+q4;m<=k;m++){ if(H(m)>hi&&C(m)<hi&&C(m)<O(m)) return {ph:k-m<=2?'M':'D',dir:-1,at:m,hi:hi,lo:lo,ext:H(m)}; if(L(m)<lo&&C(m)>lo&&C(m)>O(m)) return {ph:k-m<=2?'M':'D',dir:1,at:m,hi:hi,lo:lo,ext:L(m)}; } return {ph:'R',hi:hi,lo:lo}; };
 var tags=[]; 
 for(i=from;i<n;i++){ var s=0,pat=[],st='in',lv=null,A=atr(i),pv2=prevVA(i);
  if(pv2){ st=C(i)>pv2.vah?'up':C(i)<pv2.val?'dn':'in';
   if(H(i)>pv2.vah&&C(i)<pv2.vah){ s-=1.5; pat.push('SUB▼'); lv={lvl:pv2.vah,ext:H(i)}; }
   else if(L(i)<pv2.val&&C(i)>pv2.val){ s+=1.5; pat.push('SUB▲'); lv={lvl:pv2.val,ext:L(i)}; }
   else if(st==='up'&&C(i-1)>pv2.vah) s+=.5; else if(st==='dn'&&C(i-1)<pv2.val) s-=.5; }
  var h20=-1e18,l20=1e18; for(j=i-20;j<=i-3;j++){ h20=Math.max(h20,H(j)); l20=Math.min(l20,L(j)); }
  if(H(i)>h20&&C(i)<h20){ s-=2; pat.push('TS▼'); lv=lv||{lvl:h20,ext:H(i)}; } else if(L(i)<l20&&C(i)>l20){ s+=2; pat.push('TS▲'); lv=lv||{lvl:l20,ext:L(i)}; }
  var bd=Math.abs(C(i)-O(i)),pb=Math.abs(C(i-1)-O(i-1));
  if(C(i)>O(i)&&C(i-1)<O(i-1)&&C(i)>=O(i-1)&&O(i)<=C(i-1)&&bd>pb&&bd>=.5*A){ s+=1.5; pat.push('ENV▲'); lv=lv||{lvl:(O(i)+C(i))/2,ext:L(i)}; }
  else if(C(i)<O(i)&&C(i-1)>O(i-1)&&C(i)<=O(i-1)&&O(i)>=C(i-1)&&bd>pb&&bd>=.5*A){ s-=1.5; pat.push('ENV▼'); lv=lv||{lvl:(O(i)+C(i))/2,ext:H(i)}; }
  if(dt<=3600){ var bk2=Math.floor(B[i].time/14400), pbk=blocks[bk2-1]; if(pbk){ var sU=0,sD=0,mxH=-1e18,mnL=1e18,swL=1e18,swH=-1e18,swLi=-1,swHi=-1,j2; for(j2=i-8;j2<=i;j2++){ if(L(j2)<pbk.lo&&L(j2)<swL){ swL=L(j2); swLi=j2; } if(H(j2)>pbk.hi&&H(j2)>swH){ swH=H(j2); swHi=j2; } }
    var pH=-1e18,pL=1e18; for(j2=i-3;j2<i;j2++){ pH=Math.max(pH,H(j2)); pL=Math.min(pL,L(j2)); }
    var sw30H=-1e18,sw30L=1e18; for(j2=i-30;j2<=i;j2++){ sw30H=Math.max(sw30H,H(j2)); sw30L=Math.min(sw30L,L(j2)); }
    if(swL<1e17&&C(i)>O(i)&&C(i)>pH&&bd>=.4*A){ s+=2.5; pat.push('P3▲'); lv={lvl:(O(i)+C(i))/2,ext:swL,tp:Math.max(pbk.hi,sw30H),p3:1,swI:swLi,engI:i,blk:pbk.lo}; }
    else if(swH>-1e17&&C(i)<O(i)&&C(i)<pL&&bd>=.4*A){ s-=2.5; pat.push('P3▼'); lv={lvl:(O(i)+C(i))/2,ext:swH,tp:Math.min(pbk.lo,sw30L),p3:1,swI:swHi,engI:i,blk:pbk.hi}; } } }
  var am=amdAt(i); if(am&&am.dir){ if(am.ph==='M'){ s+=1.5*am.dir; pat.push('AMD'+(am.dir>0?'▲':'▼')); lv=lv||{lvl:am.dir>0?am.lo:am.hi,ext:am.ext}; } else s+=.5*am.dir; }
  var dl=2*B[i].tb-B[i].q; if(B[i].q>0&&Math.abs(dl)>.15*B[i].q) s+=dl>0?.5:-.5;
  tags.push({i:i,s:s,st:st,pat:pat,lv:lv,amd:am&&am.ph}); }
 var rec=tags.slice(-6), up=0,dn=0,rU=[],rD=[],lvU=null,lvD=null; rec.forEach(function(t){ t.pat.forEach(function(p){ var nm=p.replace(/[▲▼]/g,''), long=p.indexOf('▲')>-1; if(long){ up+=1; if(rU.indexOf(nm)<0) rU.push(nm); lvU=t.lv||lvU; } else if(p.indexOf('▼')>-1){ dn+=1; if(rD.indexOf(nm)<0) rD.push(nm); lvD=t.lv||lvD; } }); });
 var now=null,pa=prevVA(n-1),a=atr(n-1),px=C(n-1);
 function fix(now,lg,lv,a,px){ var risk, cand=[]; now.e=px; var ext=lv?lv.ext:(lg?L(n-1):H(n-1)); var sl=lg?Math.min(ext-.15*a,px-.7*a):Math.max(ext+.15*a,px+.7*a); risk=Math.abs(px-sl); if(risk>3*a){ risk=3*a; sl=lg?px-risk:px+risk; } now.sl=sl;
  if(lv&&lv.tp) cand.push(lv.tp); if(pa){ cand.push(pa.poc,pa.vah,pa.val); } var k,hh=-1e18,ll=1e18; for(k=Math.max(0,n-60);k<n;k++){ hh=Math.max(hh,H(k)); ll=Math.min(ll,L(k)); } cand.push(lg?hh:ll);
  var ok=cand.filter(function(t){ return t!=null&&isFinite(t)&&(lg?t>px:t<px)&&Math.abs(t-px)>=1.5*risk; }).sort(function(x,y){ return Math.abs(x-px)-Math.abs(y-px); });
  if(ok.length){ now.tp=ok[0]; now.proj=false; } else { now.tp=lg?px+2*risk:px-2*risk; now.proj=true; }
  now.rr=Math.abs(now.tp-px)/risk; return now; }
 if(up>0&&up>dn){ var p3=lvU&&lvU.p3; now={dir:'LONG',reasons:rU}; fix(now,true,lvU,a,px); if(p3){ now.p3={swI:lvU.swI,engI:lvU.engI,mid:lvU.lvl,blk:lvU.blk}; } }
 else if(dn>0&&dn>up){ var p32=lvD&&lvD.p3; now={dir:'SHORT',reasons:rD}; fix(now,false,lvD,a,px); if(p32){ now.p3={swI:lvD.swI,engI:lvD.engI,mid:lvD.lvl,blk:lvD.blk}; } }
 return {tags:tags,now:now,va:pa,amd:amdAt(n-1)};
}

function estrategiaBloque(candles, dir){
  try{
    if(!candles || candles.length<120) return { text:'', corto:'', plan:null, n:0, rr:null };
    const B = candles.map(c=>({ time:c.t/1000, open:c.o, high:c.h, low:c.l, close:c.c, v:c.v, q:c.v*c.c, tb:(c.vc||0)*c.c }));
    const P = krPlay(B, B.length-8); if(!P) return { text:'', corto:'', plan:null, n:0, rr:null };
    const mark = dir==='LONG' ? '▲' : '▼', opp = dir==='LONG' ? '▼' : '▲';
    const NOM = { P3:'Power of Three (barrido de la vela 4H + envolvente)', TS:'Turtle Soup (falsa ruptura del rango)', ENV:'Vela envolvente', SUB:'Subasta fallida (área de valor de ayer)', AMD:'Power of Three del día' };
    const mine = new Set(), against = new Set();
    P.tags.slice(-6).forEach(t=>t.pat.forEach(p=>{ const k = p.replace(/[▲▼]/g,''); if(p.includes(mark)) mine.add(k); else if(p.includes(opp)) against.add(k); }));
    const lines = [...mine].map(k=>`✅ ${NOM[k]||k}`);
    [...against].forEach(k=>lines.push(`⚠️ ${NOM[k]||k} en CONTRA`));
    if(!lines.length) lines.push('⚪ Sin patrón de la estrategia en las últimas 6 velas');
    const nw = P.now && P.now.dir===dir ? P.now : null;
    let plan = '';
    if(nw && nw.rr){ const f = v=>fmtPrecio(v); plan = `\nPlan de la estrategia: entrada <code>$${f(nw.e)}</code> · stop <code>$${f(nw.sl)}</code> · TP <code>$${f(nw.tp)}</code> · R:R 1:${nw.rr.toFixed(1)}${nw.rr<2?' ⚠️ bajo':''}`; }
    const corto = [...[...mine].map(k=>`✅ ${k}`), ...[...against].map(k=>`⚠️ ${k}`)].join(' · ') || '⚪ sin patrón';
    return { corto, plan: nw&&nw.rr ? { e:nw.e, sl:nw.sl, tp:nw.tp, rr:nw.rr } : null, text:`🎯 <b>ESTRATEGIA</b> <i>(P3 · Turtle Soup · Envolvente · Subasta)</i>\n${lines.join('\n')}${plan}\n\n`, n:mine.size, contra:against.size, rr:nw?nw.rr:null };
  }catch(e){ return { text:'', corto:'', plan:null, n:0, rr:null }; }
}
function calidadSenal(score, estr, chainTxt){
  let p = 0; p += score>=8.5 ? 2 : score>=7.6 ? 1 : 0; p += Math.min(2, estr.n||0); p -= Math.min(2, estr.contra||0);
  p += (estr.rr && estr.rr>=2) ? 1 : 0; p += /✅ a favor/.test(chainTxt||'') ? 1 : /en contra/.test(chainTxt||'') ? -1 : 0;
  const g = p>=5 ? 'A' : p>=3 ? 'B' : 'C';
  return { g, p, txt: g==='A' ? '🟢 A · confluencia fuerte' : g==='B' ? '🟡 B · aceptable' : '🔴 C · cuidado: poca confluencia' };
}

const sinEmoji = t => String(t||'').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2B55}\u{FE0F}\u{200D}]/gu,'').replace(/[ \t]+\n/g,'\n').replace(/ {2,}/g,' ').trim();
const DIV_ = '━━━━━━━━━━━━━━━━━━━━';
const SGN = v => (v>=0?'+':'−')+Math.abs(v).toFixed(2)+'%';
// Datos medidos que apoyan o contradicen la dirección de la tesis (MMD BTC/ETH, divergencia RSI+MACD, régimen, liquidez)
function datosVsTesis(rec, fxU, candles, ladoFuerte){
  const chk = [], marca = (ok, txt) => chk.push({ok, txt}); fxU = fxU || {};
  try{ const m = fxU.mmd; if(m) marca(m.lado===rec, `BTC vs ETH (MMD): divergencia ${m.lado==='LONG'?'alcista':'bajista'}`); else marca(null, 'BTC vs ETH (MMD): sin divergencia'); }catch(e){}
  try{ const dv = detectDivergencia(candles); if(dv) marca((dv.tipo==='alcista'?'LONG':'SHORT')===rec, `Divergencia RSI+MACD ${dv.tipo}`); else marca(null, 'Divergencia RSI+MACD: ninguna'); }catch(e){}
  try{ if(fxU.regimen){ const [tp,dr]=fxU.regimen.split(':'); if(tp==='TENDENCIA') marca(dr===rec, `Régimen: tendencia ${dr==='LONG'?'alcista':'bajista'}`); else marca(null, 'Régimen: rango'); } }catch(e){}
  try{ if(ladoFuerte && ladoFuerte!=='pareja'){ const ec=(rec==='LONG'&&ladoFuerte==='abajo')||(rec==='SHORT'&&ladoFuerte==='arriba'); marca(!ec, `Liquidez dominante ${ladoFuerte}`); } else marca(null, 'Liquidez: sin lado dominante'); }catch(e){}
  const lst=(t,g)=>g.length?`<b>${t} (${g.length})</b>\n${g.map(x=>'· '+x.txt).join('\n')}\n`:'';
  return lst('A favor',chk.filter(x=>x.ok===true)) + lst('En contra',chk.filter(x=>x.ok===false)) + lst('Neutral',chk.filter(x=>x.ok==null));
}
const bloqueLiq = fxU => { const t = lineaLiquidaciones(fxU && fxU.liqLv); return t ? `<b>Liquidaciones estimadas</b>\n${t}\n\n` : ''; };

async function sendTelegram(text, opciones = {}){
  // Los mensajes importantes (señales, cierres) nunca se filtran: si se repiten, es porque
  // pasó algo de verdad dos veces.
  if(!opciones.permitirRepetido){
    const h = huellaDe(text);
    const previo = _huellasEnviadas.get(h);
    if(previo && (Date.now() - previo) < VENTANA_ANTIREPETIDO){
      console.log(`  🔇 Mensaje repetido omitido (ya se envió hace ${((Date.now()-previo)/60000).toFixed(0)} min).`);
      return true;
    }
    _huellasEnviadas.set(h, Date.now());
    // Limpieza para que el mapa no crezca sin control
    if(_huellasEnviadas.size > 300){
      const corte = Date.now() - VENTANA_ANTIREPETIDO;
      for(const [k, v] of _huellasEnviadas) if(v < corte) _huellasEnviadas.delete(k);
    }
  }
  try{
    const partes = partirMensaje(String(text||''));
    if(partes.length > 1) console.log(`  ✂️ Mensaje de ${text.length} caracteres partido en ${partes.length} partes.`);
    for(let i=0; i<partes.length; i++){
      const sufijo = partes.length > 1 ? `\n\n<i>(${i+1}/${partes.length})</i>` : '';
      await enviarUno(partes[i] + sufijo);
      if(i < partes.length-1) await new Promise(r=>setTimeout(r, 350)); // Telegram limita la frecuencia
    }
    return true;
  }catch(e){
    // NUNCA se propaga el error: si un mensaje falla, los demás tienen que salir igual
    console.error('Fallo al enviar a Telegram:', e.message);
    return false;
  }
}

// Genera una imagen del gráfico (vía QuickChart.io, gratis, sin key) con las velas recientes y
// los niveles de entrada/stop/TP1/TP2 marcados como líneas horizontales. Devuelve una URL corta
// que Telegram puede usar directo como foto. Si falla, devuelve null (el mensaje de texto sigue andando igual).
async function buildChartUrl(candles, entry, stop, tp1, tp2, dir, symbol, extras){
  try{
    const N = 60; // más velas que antes (40) para que se vea el contexto
    const recent = candles.slice(-N);
    const closes = recent.map(c=>c.c);
    const closesFull = candles.map(c=>c.c);

    // Velas japonesas de verdad, en vez de una línea
    const ohlc = recent.map((c,i)=>({ x:i, o:c.o, h:c.h, l:c.l, c:c.c }));

    // Medias móviles: se calculan con TODO el histórico y después se recortan, para que los
    // primeros valores no salgan distorsionados por falta de datos previos.
    const cortar = arr => arr.slice(-N);
    const e20 = cortar(ema(closesFull, 20));
    const e50 = cortar(ema(closesFull, 50));
    const e200 = cortar(ema(closesFull, 200));

    const esLong = dir === 'LONG';
    const anotaciones = [];

    // --- Zonas de oferta/demanda: las "cajas" donde el precio suele reaccionar ---
    const zonas = extras?.zonas;
    if(zonas){
      zonas.oferta?.forEach(z => anotaciones.push({
        type:'box', xScaleID:'x-axis-0', yScaleID:'y-axis-0',
        yMin:z.piso, yMax:z.techo,
        backgroundColor:'rgba(239,68,68,0.13)', borderColor:'rgba(239,68,68,0.45)', borderWidth:1,
      }));
      zonas.demanda?.forEach(z => anotaciones.push({
        type:'box', xScaleID:'x-axis-0', yScaleID:'y-axis-0',
        yMin:z.piso, yMax:z.techo,
        backgroundColor:'rgba(16,185,129,0.13)', borderColor:'rgba(16,185,129,0.45)', borderWidth:1,
      }));
    }

    // --- Máximo y mínimo estructurales importantes (donde está la liquidez acumulada) ---
    const niveles = extras?.niveles;
    if(niveles?.maxImportante){
      anotaciones.push({ type:'line', mode:'horizontal', scaleID:'y-axis-0', value:niveles.maxImportante.valor,
        borderColor:'rgba(255,255,255,0.35)', borderWidth:1, borderDash:[6,4],
        label:{ enabled:true, content:'Máx. clave', backgroundColor:'rgba(0,0,0,0.6)', fontColor:'#cfd6e0', fontSize:9, position:'right' } });
    }
    if(niveles?.minImportante){
      anotaciones.push({ type:'line', mode:'horizontal', scaleID:'y-axis-0', value:niveles.minImportante.valor,
        borderColor:'rgba(255,255,255,0.35)', borderWidth:1, borderDash:[6,4],
        label:{ enabled:true, content:'Mín. clave', backgroundColor:'rgba(0,0,0,0.6)', fontColor:'#cfd6e0', fontSize:9, position:'right' } });
    }

    // --- Niveles de la operación: etiquetas cortas y alternadas para que no se amontonen ---
    anotaciones.push(
      { type:'line', mode:'horizontal', scaleID:'y-axis-0', value:entry, borderColor:'#00d9ff', borderWidth:2,
        label:{ enabled:true, content:'ENTRADA', backgroundColor:'#00d9ff', fontColor:'#00131a', fontSize:10, position:'left' } },
      { type:'line', mode:'horizontal', scaleID:'y-axis-0', value:stop, borderColor:'#ef4444', borderWidth:2,
        label:{ enabled:true, content:'STOP', backgroundColor:'#ef4444', fontSize:10, position:'left' } },
      { type:'line', mode:'horizontal', scaleID:'y-axis-0', value:tp1, borderColor:'#10b981', borderWidth:2,
        label:{ enabled:true, content:'TP1', backgroundColor:'#10b981', fontSize:10, position:'right' } },
      { type:'line', mode:'horizontal', scaleID:'y-axis-0', value:tp2, borderColor:'#10b981', borderWidth:1, borderDash:[4,3],
        label:{ enabled:true, content:'TP2', backgroundColor:'#10b981', fontSize:10, position:'right' } },
    );

    // --- Triángulo de compresión, si lo hay ---
    const tri = extras?.triangulo;
    if(tri){
      anotaciones.push(
        { type:'line', mode:'horizontal', scaleID:'y-axis-0', value:tri.techo, borderColor:'rgba(250,204,21,0.6)', borderWidth:1, borderDash:[3,3] },
        { type:'line', mode:'horizontal', scaleID:'y-axis-0', value:tri.piso, borderColor:'rgba(250,204,21,0.6)', borderWidth:1, borderDash:[3,3] },
      );
    }

    // Línea central del índice de fuerza (la naranja de la sección Liquidez): marca el punto medio
    // del rango donde el precio reacciona más seguido.
    if(extras?.fuerza?.centerPrice){
      anotaciones.push({ type:'line', mode:'horizontal', scaleID:'y-axis-0', value:extras.fuerza.centerPrice,
        borderColor:'#f59e0b', borderWidth:1.5 });
    }

    // Zona dorada de Fibonacci (0,5–0,618): donde suelen frenar los retrocesos.
    const fibX = extras?.fib;
    if(fibX?.l500 && fibX?.l618){
      anotaciones.push({ type:'box', xScaleID:'x-axis-0', yScaleID:'y-axis-0',
        yMin: Math.min(fibX.l500, fibX.l618), yMax: Math.max(fibX.l500, fibX.l618),
        backgroundColor:'rgba(250,204,21,0.10)', borderColor:'rgba(250,204,21,0.4)', borderWidth:1 });
    }

    const config = {
      type:'candlestick',
      data:{
        datasets:[
          { label:symbol, data:ohlc, type:'candlestick',
            color:{ up:'#10b981', down:'#ef4444', unchanged:'#8b98a8' },
            borderColor:{ up:'#10b981', down:'#ef4444', unchanged:'#8b98a8' } },
          { label:'EMA20', data:e20.map((y,x)=>({x,y})), type:'line', fill:false, borderColor:'#facc15', borderWidth:1.2, pointRadius:0 },
          { label:'EMA50', data:e50.map((y,x)=>({x,y})), type:'line', fill:false, borderColor:'#60a5fa', borderWidth:1.4, pointRadius:0 },
          { label:'EMA200', data:e200.map((y,x)=>({x,y})), type:'line', fill:false, borderColor:'#c084fc', borderWidth:1.6, pointRadius:0 },
        ]
      },
      options:{
        title:{ display:true, text:`${symbol}  ·  ${esLong?'COMPRA':'VENTA'}`, fontColor:'#eef3f8', fontSize:16 },
        // Leyenda desactivada: ocupaba espacio arriba y las EMAs ya se distinguen por color.
        legend:{ display:false },
        scales:{
          xAxes:[{ type:'linear', gridLines:{ color:'rgba(255,255,255,0.04)' }, ticks:{ display:false } }],
          yAxes:[{ position:'right', gridLines:{ color:'rgba(255,255,255,0.04)' }, ticks:{ fontColor:'#8b98a8', fontSize:11 } }]
        },
        annotation:{ annotations: anotaciones }
      }
    };

    const res = await fetch('https://quickchart.io/chart/create', {
      method:'POST', headers:{'Content-Type':'application/json'},
      // Más grande que antes (era 700x450) para que se lea bien en el celular
      body: JSON.stringify({ width:1000, height:620, backgroundColor:'#000000', version:'2', chart: config })
    });
    if(!res.ok) return null;
    const data = await res.json();
    return data.success ? data.url : null;
  }catch(e){ console.error('Error generando gráfico:', e.message); return null; }
}

async function sendTelegramPhoto(photoUrl, caption){
  try{
    const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`;
    const res = await fetch(url, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({chat_id: CHAT_ID, photo: photoUrl, caption, parse_mode:'HTML'})
    });
    if(!res.ok){ console.error('Error enviando foto a Telegram:', await res.text()); return false; }
    return true;
  }catch(e){ console.error('Error enviando foto:', e.message); return false; }
}

// ---- Notificaciones push de verdad (llegan aunque el celular tenga la app cerrada) ----
const FIRESTORE_PROJECT = 'critophaton';
const VAPID_PUBLIC_KEY = 'BPXgVxHRjeFdsHoHmlRSMx8LlpSu2fWy-Pm6y32m8PYbjpvtg0691ctw46NCnoXyqndoitb98ljppeh26faP9Gk';
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY;
if(VAPID_PRIVATE_KEY){
  webpush.setVapidDetails('mailto:soporte@kraxcapital.app', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
}

async function fetchPushSubscribers(){
  try{
    const res = await fetch(`https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT}/databases/(default)/documents/push_subscriptions`);
    if(!res.ok) return [];
    const data = await res.json();
    return (data.documents||[]).map(d=>{
      try{ return JSON.parse(d.fields.sub.stringValue); }catch(e){ registrarFallo(`null#6`, e); return null; }
    }).filter(Boolean);
  }catch(e){ console.error('Error trayendo suscripciones push:', e.message); return []; }
}

async function sendPushToAll(title, body, url, grupo, symbol){
  if(!VAPID_PRIVATE_KEY) return; // sin la clave privada (secret de GitHub) no se puede firmar el push, se omite en silencio
  const subs = await fetchPushSubscribers();
  // Cada notificación lleva un tag ÚNICO para que Android no reemplace la anterior, y un grupo
  // para que las junte visualmente por tipo: señales, gestión de operaciones y cierres.
  const tag = `krax-${grupo||'general'}-${Date.now()}-${Math.random().toString(36).slice(2,7)}`;
  const payload = JSON.stringify({ title, body, url: url||'./index.html', tag, grupo: grupo||'general', symbol: symbol||null });
  // ═══ DIAGNÓSTICO ═══
  // Antes los errores se tragaban en silencio: si el teléfono no recibía nada, no había forma de
  // saber si era porque no estaba suscripto, porque la suscripción venció, o porque fallaba el envío.
  if(!subs.length){
    console.log(`  📵 Push "${title}": no hay ningún dispositivo suscripto.`);
    return;
  }
  let ok = 0, vencidas = 0, errores = [];
  await Promise.all(subs.map(sub =>
    webpush.sendNotification(sub, payload)
      .then(()=>{ ok++; })
      .catch(e=>{
        // 410/404 = la suscripción ya no existe (app desinstalada, permisos revocados, o venció)
        if(e.statusCode===410 || e.statusCode===404){ vencidas++; }
        else errores.push(`${e.statusCode||'?'}: ${e.message}`);
      })
  ));
  const detalle = [`${ok}/${subs.length} enviadas`];
  if(vencidas) detalle.push(`${vencidas} suscripción(es) vencida(s) — ese dispositivo tiene que volver a activar las notificaciones`);
  if(errores.length) detalle.push(`errores: ${errores.slice(0,2).join(' | ')}`);
  console.log(`  📲 Push "${title}": ${detalle.join(' · ')}`);
}

// ---------- Estado / memoria compartida (única para toda la plataforma) ----------
function loadState(){
  let raw;
  try{ raw = JSON.parse(fs.readFileSync(STATE_FILE,'utf8')); }catch(e){ raw = {}; }
  if(!raw || typeof raw !== 'object') raw = {};
  if(!raw.account){
    const oldNotified = (raw.notified && typeof raw.notified==='object') ? raw.notified : raw;
    console.log('Migrando state.json a formato con TheHaton Strategy Center...');
    raw = {
      notified: oldNotified,
      account: { id:1, capital:100, initialCapital:100, peakCapital:100, theses:[], closedTrades:[], expiredTheses:[], tradesToday:{date:null,count:0} },
      accountHistory: [],
      memory: {}
    };
  }
  if(!raw.notified) raw.notified = {};
  if(!Array.isArray(raw.accountHistory)) raw.accountHistory = [];
  if(!raw.memory) raw.memory = {};
  if(!raw.account.theses){
    // Migración desde v3: esas posiciones YA estaban abiertas (no eran tesis "observando"),
    // así que hay que marcarlas como ACTIVE explícitamente. Este era el bug: al no tener
    // status, ni confirmTheses (busca WATCHING) ni manageActiveTheses (busca ACTIVE) las
    // procesaba nunca — quedaban "flotando" para siempre sin chequear TP/SL.
    raw.account.theses = (raw.account.openPositions || []).map(p => ({
      ...p,
      status: p.status || 'ACTIVE',
      journal: p.journal || [{ts: p.openedAt || Date.now(), note: 'Posición migrada desde una versión anterior del bot (sin diario previo).'}],
      breakEvenMoved: p.breakEvenMoved || false,
    }));
  }
  // Reparación única: las posiciones viejas de julio (openPositions, formato v3) descontaron capital y nunca lo devolvieron.
  // Esa lista ya no se usa; se descarta y el capital se recalcula = capital inicial + suma de lo realmente cerrado.
  if(Array.isArray(raw.account.openPositions) && raw.account.openPositions.length && !raw.account._legacyFix){
    const pnlTot = (raw.account.closedTrades||[]).reduce((x,t)=>x+(+t.pnlUsd||+t.pnl||0),0);
    const nuevo = +((raw.account.initialCapital||100) + pnlTot).toFixed(4);
    console.log(`Reparación: se descartan ${raw.account.openPositions.length} posiciones legacy y el capital pasa de ${raw.account.capital} a ${nuevo}.`);
    raw.account.capital = nuevo; raw.account.openPositions = []; raw.account._legacyFix = new Date().toISOString();
    if(raw.account.peakCapital < nuevo) raw.account.peakCapital = nuevo;
  }
  if(!raw.account.expiredTheses) raw.account.expiredTheses = [];
  if(raw.account.peakCapital == null) raw.account.peakCapital = raw.account.capital;

  // Red de seguridad: cualquier tesis sin status reconocido, o ACTIVE con más de 30 días,
  // se fuerza a cerrar en vez de quedar invisible para siempre.
  const MAX_DAYS_OPEN = MAX_DAYS_OPEN_LIMIT;
  raw.account.theses = raw.account.theses.filter(t=>{
    if(t.status!=='WATCHING' && t.status!=='ACTIVE'){
      console.log(`⚠️ Tesis huérfana detectada en ${t.symbol} (status="${t.status}"). Se fuerza a ACTIVE para que no quede trabada.`);
      t.status = 'ACTIVE';
      t.journal = t.journal || [];
    }
    const ageDays = (Date.now() - (t.detectedAt||t.openedAt||Date.now())) / (1000*60*60*24);
    if(t.status==='ACTIVE' && ageDays > MAX_DAYS_OPEN){
      console.log(`⚠️ ${t.symbol} lleva ${ageDays.toFixed(0)} días abierta (límite ${MAX_DAYS_OPEN}). Se marca para cierre forzado esta corrida.`);
      t.forceClose = true;
    }
    return true;
  });
  return raw;
}
function saveState(state){
  fs.mkdirSync('telegram-bot', {recursive:true});
  // Las huellas se guardan para que la próxima corrida sepa qué ya se envió
  guardarHuellas(state);

  // ═══ ARCHIVO PERMANENTE POR MES ═══
  // Nada se borra nunca. Pero tampoco se guarda todo en un solo archivo, porque state.json se lee
  // y se reescribe COMPLETO en cada corrida (cada 30 min). Con 5 años de historia adentro, cada
  // corrida movería 16 MB para agregar una línea, y el commit a GitHub se volvería lentísimo.
  //
  // La solución: el historial viejo se mueve a telegram-bot/historial/YYYY-MM.json, que se escribe
  // una vez y no se vuelve a tocar. state.json queda liviano con lo que está activo.
  // Para leer el historial completo se juntan todos los archivos de la carpeta.
  try{
    const dirHistorial = 'telegram-bot/historial';
    if(!fs.existsSync(dirHistorial)) fs.mkdirSync(dirHistorial, { recursive:true });
    const mesDe = ts => { const d = new Date(ts||Date.now()); return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}`; };
    const mesActual = mesDe(Date.now());

    // Se archiva todo lo que sea de un mes ANTERIOR al actual. Lo del mes en curso se queda en
    // state.json hasta que el mes termine, para no reescribir el archivo del mes constantemente.
    const porArchivar = {};
    const guardarEn = (mes, clave, items) => {
      if(!items?.length) return;
      porArchivar[mes] = porArchivar[mes] || {};
      porArchivar[mes][clave] = (porArchivar[mes][clave]||[]).concat(items);
    };

    const acc2 = state.account || {};
    const viejasCerradas = (acc2.closedTrades||[]).filter(t => t.closedAt && mesDe(t.closedAt) !== mesActual);
    const viejasExpiradas = (acc2.expiredTheses||[]).filter(t => t.expiredAt && mesDe(t.expiredAt) !== mesActual);
    const viejasSombra = (state.shadowSignals||[]).filter(s => s.detectadaEn && mesDe(s.detectadaEn) !== mesActual);
    const viejoDrawdown = (state.historialDrawdown||[]).filter(d => d.ts && mesDe(d.ts) !== mesActual);

    for(const t of viejasCerradas) guardarEn(mesDe(t.closedAt), 'closedTrades', [t]);
    for(const t of viejasExpiradas) guardarEn(mesDe(t.expiredAt), 'expiredTheses', [t]);
    for(const s of viejasSombra) guardarEn(mesDe(s.detectadaEn), 'shadowSignals', [s]);
    for(const d of viejoDrawdown) guardarEn(mesDe(d.ts), 'historialDrawdown', [d]);

    for(const [mes, datos] of Object.entries(porArchivar)){
      const ruta = `${dirHistorial}/${mes}.json`;
      let previo = { closedTrades:[], expiredTheses:[], shadowSignals:[], historialDrawdown:[] };
      try{ if(fs.existsSync(ruta)) previo = JSON.parse(fs.readFileSync(ruta,'utf8')); }catch(e){ registrarFallo(`silencioso#1`, e); }
      for(const clave of Object.keys(datos)){
        previo[clave] = (previo[clave]||[]).concat(datos[clave]);
      }
      previo.mes = mes;
      previo.actualizadoEn = new Date().toISOString();
      fs.writeFileSync(ruta, JSON.stringify(previo, null, 2));
      console.log(`  📁 Archivado en ${ruta}: ${Object.entries(datos).map(([k,v])=>`${v.length} ${k}`).join(', ')}`);
    }

    // Lo archivado se saca de state.json — pero NO se pierde, quedó en el archivo del mes
    if(viejasCerradas.length) acc2.closedTrades = (acc2.closedTrades||[]).filter(t => !t.closedAt || mesDe(t.closedAt) === mesActual);
    if(viejasExpiradas.length) acc2.expiredTheses = (acc2.expiredTheses||[]).filter(t => !t.expiredAt || mesDe(t.expiredAt) === mesActual);
    if(viejasSombra.length) state.shadowSignals = (state.shadowSignals||[]).filter(s => !s.detectadaEn || mesDe(s.detectadaEn) === mesActual);
    if(viejoDrawdown.length) state.historialDrawdown = (state.historialDrawdown||[]).filter(d => !d.ts || mesDe(d.ts) === mesActual);

    // Índice de todos los meses archivados, para que la web sepa qué hay sin recorrer la carpeta
    state.mesesArchivados = fs.readdirSync(dirHistorial).filter(x=>x.endsWith('.json')).map(x=>x.replace('.json','')).sort();
  }catch(e){ console.error('Error archivando historial (no se pierde nada, se reintenta la próxima):', e.message); }

  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}
function updateSharedMemory(state, displayName, recommendation){
  state.memory[displayName] = { lastRecommendation: recommendation, ts: Date.now() };
}

function argentinaHourNow(){ return (new Date().getUTCHours() - 3 + 24) % 24; }
function todayKey(){ return new Date().toISOString().slice(0,10); }

// Límite de pérdida diaria: si hoy ya hubo 3 pérdidas seguidas, se frena por el resto del día — no
// solo se reduce el tamaño (eso ya lo hace computeDynamicRisk), directamente no se confirma nada
// más hasta el día siguiente. Probado con backtest real: nunca empeoró el resultado, y en 2 de 3
// períodos lo mejoró un poco — protege en rachas malas sin costar nada en los períodos normales.
function frenadoHoyPorRacha(acc, frenarDespuesDe=3){
  const hoy = new Date().toISOString().slice(0,10);
  const deHoy = acc.closedTrades.filter(t => new Date(t.closedAt).toISOString().slice(0,10)===hoy);
  let racha = 0;
  for(let i=deHoy.length-1;i>=0;i--){
    if(deHoy[i].result==='loss') racha++; else break;
  }
  return racha >= frenarDespuesDe;
}

function computeDynamicRisk(acc, confidencePct, patternQuality){
  acc.peakCapital = Math.max(acc.peakCapital, acc.capital);
  const drawdown = acc.peakCapital>0 ? (acc.peakCapital-acc.capital)/acc.peakCapital : 0;
  const recent = acc.closedTrades.slice(-3);
  const recentLosses = recent.filter(t=>t.result==='loss').length;
  // Todo proporcional a RISK_PCT (la base), no números fijos — así, si el día de mañana se cambia
  // RISK_PCT de nuevo, este sistema entero se reajusta solo, en vez de quedar roto como pasó hoy
  // (el bono de "alta confianza" terminaba siendo MENOR que la base nueva del 2%, sin querer).
  let risk = RISK_PCT, reason = `riesgo base (${(RISK_PCT*100).toFixed(1)}%)`;
  if(drawdown>0.15 || recentLosses>=2){ risk=RISK_PCT*0.5; reason=`riesgo reducido a ${(risk*100).toFixed(1)}% (drawdown ${(drawdown*100).toFixed(0)}% o ${recentLosses} pérdidas seguidas)`; }
  else if(confidencePct>=90 && recentLosses===0 && drawdown<0.05){ risk=RISK_PCT*1.5; reason=`riesgo aumentado a ${(risk*100).toFixed(1)}% (alta confianza, sin pérdidas recientes)`; }
  // Patrones "de manual" (BOS de estructura, Bear/Bull Trap confirmado) son entradas más limpias que una
  // confluencia genérica de indicadores — se les da un poco más de tamaño dentro del mismo rango permitido.
  if(patternQuality==='high' && risk < RISK_PCT*1.5){ risk = Math.min(RISK_PCT*1.5, risk*1.2); reason += ' · patrón de alta calidad (BOS/Bear-Trap): tamaño ligeramente mayor'; }
  // Nota: se probó acá una reducción por "riesgo correlacionado" (varias posiciones abiertas en la
  // misma dirección al mismo tiempo) — David decidió no usarla, se sacó. Si en el futuro se quiere
  // retomar: reducía a 0.7x con 2 posiciones misma dirección, 0.5x con 3+.
  return { risk: Math.max(RISK_PCT*0.5, Math.min(RISK_PCT*1.5, risk)), reason };
}

function journal(thesis, note){
  thesis.journal.push({ts: Date.now(), note});
  console.log(`  [${thesis.symbol}] ${note}`);
}

// ═══ TIMELINE DE LA TESIS ═══
// El diario guarda TODO lo que pasa (incluidos los "sigo esperando" repetidos cada 30 min, que
// terminan siendo decenas de entradas iguales). El timeline guarda solo los HITOS: detectada,
// confirmada, entrada, TP1, breakeven, cierre. Sirve para ver de un vistazo qué pasó con cada
// operación, y para después medir cuánto tarda cada etapa.
// ═══ CIERRE UNIFICADO ═══
// Hay 5 caminos distintos por los que una operación puede cerrarse, y tres de ellos NO guardaban
// pnlPct — o sea que el Research Center no podía analizarlas. Esta función garantiza que todos
// registren exactamente los mismos campos y disparen el post-mortem.
function cerrarOperacion(acc, thesis, exit, pnlUsd, motivo, sendPromises){
  // ═══ pnlPct CONTANDO LAS GANANCIAS PARCIALES ═══
  // BUG CORREGIDO (caso INX): antes solo comparaba el precio de salida final contra la entrada.
  // Si una operación alcanzaba TP1, tomaba el 40% con ganancia real, y después el resto cerraba
  // en breakeven, el cálculo daba 0% — ignorando la plata ya realizada.
  // Eso hacía que el post-mortem dijera "PERDIDA" sobre una operación que ganó, y que el Research
  // Center la contara como perdedora, ensuciando todas las estadísticas.
  // Ahora se usa el resultado REAL en dólares como referencia cuando existe.
  let pnlPct = null;
  if(thesis.entry && exit){
    const pctTramoFinal = (exit-thesis.entry)/thesis.entry*100*(thesis.dir==='LONG'?1:-1);
    if(thesis.partialTaken && Number.isFinite(pnlUsd) && thesis.originalUnits > 0){
      // Con toma parcial, el porcentaje se deriva del resultado real en dólares sobre el tamaño
      // original de la posición — así refleja lo que efectivamente entró a la cuenta.
      const valorPosicionOriginal = thesis.originalUnits * thesis.entry;
      pnlPct = valorPosicionOriginal > 0
        ? +(pnlUsd / valorPosicionOriginal * 100).toFixed(3)
        : +pctTramoFinal.toFixed(3);
    } else {
      pnlPct = +pctTramoFinal.toFixed(3);
    }
  }
  const cerrada = {
    ...thesis, exit,
    // Datos que el post-mortem necesita para no confundir "cerró en breakeven" con "perdió"
    alcanzoTp1: !!thesis.partialTaken,
    pnlPctTramoFinal: thesis.entry && exit
      ? +((exit-thesis.entry)/thesis.entry*100*(thesis.dir==='LONG'?1:-1)).toFixed(3) : null,
    result: pnlUsd>=0 ? 'win' : 'loss',
    pnl: +pnlUsd.toFixed(4),
    pnlUsd: +pnlUsd.toFixed(4),
    pnlPct,
    motivoCierre: motivo,
    closedAt: Date.now(),
  };
  acc.closedTrades.push(cerrada);
  // Post-mortem: qué esperaba, qué pasó, qué componente acertó. Solo con datos registrados.
  try{
    const pm = postMortem(cerrada, acc.closedTrades.slice(0,-1));
    if(pm?.texto && sendPromises) sendPromises.push(sendTelegram(`🔍 <b>POST-MORTEM</b>\n━━━━━━━━━━━━━━━━━━━━\n${pm.texto}`));
  }catch(e){ console.error('Error en post-mortem', thesis.symbol, e.message); }
  return cerrada;
}

function hito(thesis, etapa, detalle){
  if(!thesis.timeline) thesis.timeline = [];
  // No se repite el mismo hito dos veces (por ejemplo si una corrida se solapa con otra)
  if(thesis.timeline.some(h=>h.etapa===etapa)) return;
  thesis.timeline.push({ ts: Date.now(), etapa, detalle: detalle||'' });
}

// Arma el timeline en texto para mostrarlo en Telegram o en la web.
function timelineTexto(thesis){
  if(!thesis.timeline?.length) return '';
  const inicio = thesis.timeline[0].ts;
  return thesis.timeline.map(h=>{
    const min = Math.round((h.ts-inicio)/60000);
    const cuando = min===0 ? 'inicio' : min<60 ? `+${min}min` : `+${(min/60).toFixed(1)}hs`;
    return `${h.etapa} <i>(${cuando})</i>${h.detalle?` — ${h.detalle}`:''}`;
  }).join('\n');
}

// ═══ EVALUAR SEÑALES SOMBRA ═══
// Revisa las señales que se rechazaron por poco y comprueba qué habría pasado.
// Se evalúan 24 horas después de registrarlas, comparando contra el precio actual.
async function evaluarShadowSignals(state){
  const pendientes = (state.shadowSignals||[]).filter(s => !s.evaluada && (Date.now()-s.detectadaEn) > 24*3600*1000);
  if(!pendientes.length) return;
  console.log(`--- Evaluando ${pendientes.length} señal(es) sombra de hace 24hs ---`);

  for(const s of pendientes.slice(0, 12)){ // de a 12 por corrida, para no saturar las APIs
    try{
      const d = await fetchTokenData(s.symbol, '15m');
      if(!d?.candles?.length){ s.evaluada = true; s.resultado = 'sin datos'; continue; }
      // Se busca si tocó el TP1 o el stop en las velas posteriores
      const desde = d.candles.filter(v => v.t >= s.detectadaEn);
      if(desde.length < 4){ continue; } // todavía no hay suficientes velas, se reintenta después
      let tocoTp = false, tocoStop = false;
      for(const v of desde){
        if(s.dir === 'LONG'){
          if(v.l <= s.stop){ tocoStop = true; break; }
          if(v.h >= s.tp1){ tocoTp = true; break; }
        } else {
          if(v.h >= s.stop){ tocoStop = true; break; }
          if(v.l <= s.tp1){ tocoTp = true; break; }
        }
      }
      s.evaluada = true;
      s.resultado = tocoTp ? 'habría ganado' : tocoStop ? 'habría perdido' : 'sin definir';
      s.evaluadaEn = Date.now();
    }catch(e){ /* se reintenta en la próxima corrida */ }
    await new Promise(r=>setTimeout(r, 250));
  }

  // Resumen: ¿el umbral está bien puesto?
  const evaluadas = (state.shadowSignals||[]).filter(s => s.evaluada && ['habría ganado','habría perdido'].includes(s.resultado));
  if(evaluadas.length >= 10){
    const ganadoras = evaluadas.filter(s => s.resultado === 'habría ganado').length;
    const wr = (ganadoras/evaluadas.length*100).toFixed(1);
    console.log(`  → Señales sombra: ${evaluadas.length} evaluadas, ${wr}% habrían ganado.`);
    if(parseFloat(wr) >= 55) console.log(`     ⚠️ Las señales rechazadas por poco están ganando ${wr}%. El umbral de ${THRESHOLD} podría estar demasiado alto.`);
    else if(parseFloat(wr) <= 40) console.log(`     ✅ Solo ganan ${wr}%: el umbral está filtrando bien.`);
  }
}

// ═══ FACTORES NUEVOS (MODO OBSERVACIÓN) ═══
// POC semanal/mensual, VWAP 7d, ping-pong, MMD BTC/ETH, CVD/OI/divergencias. Solo se REGISTRAN junto
// a cada señal (state.shadowSignals[].fx, tesis.fx y state.shadowFx); no bloquean ni abren nada.
// Para apagarlo sin tocar código: variable de entorno FX_OFF=1.
const _fxUlt = {};
let _fxCtx = { t: 0, mmd: null };
async function fxContexto(){
  if(Date.now() - _fxCtx.t < 10*60*1000) return _fxCtx;
  try{
    const [b, e] = await Promise.all([fetchTokenData('BTC','4h').catch(()=>null), fetchTokenData('ETH','4h').catch(()=>null)]);
    _fxCtx = { t: Date.now(), mmd: (b?.candles && e?.candles) ? divergenciaMMD(b.candles, e.candles) : null };
  }catch(e){ _fxCtx = { t: Date.now(), mmd: null }; }
  return _fxCtx;
}
async function fxHook(state, symbol, tag, result){
  try{
    if(process.env.FX_OFF === '1') return;
    const [d1, d4] = await Promise.all([fetchTokenData(symbol,'1h').catch(()=>null), fetchTokenData(symbol,'4h').catch(()=>null)]);
    const c1h = d1?.candles, c4h = d4?.candles; if(!c1h?.length || !c4h?.length) return;
    const ctx = await fxContexto(); let regimen = null; try{ regimen = regimenMercado(c4h); }catch(e){}
    _fxUlt[symbol] = fotoFactores({ c1h, c4h, result, mmd: ctx.mmd, regimen });
    try{ _fxUlt[symbol].liqLv = await nivelesLiquidacion(symbol, c1h); }catch(e){}
    const pp = pingPong(c1h, c4h);
    if(pp?.senal?.valida){
      state.shadowFx = state.shadowFx || [];
      const rec = state.shadowFx.find(s => s.symbol === symbol && s.dir === pp.senal.dir && Date.now() - s.detectadaEn < 6*3600*1000);
      if(!rec){
        state.shadowFx.push({ tipo:'pingpong', symbol, tag: tag||'', dir: pp.senal.dir, precio: pp.senal.entrada, stop: pp.senal.stop, tp1: pp.senal.tp1, rr: pp.senal.rr,
          poc7: pp.poc7, poc30: pp.poc30, toques: pp.toques, seq: pp.secuencia, fx: _fxUlt[symbol], detectadaEn: Date.now(), evaluada: false, resultado: null });
        if(state.shadowFx.length > 800) state.shadowFx = state.shadowFx.slice(-800);
        console.log(`  ${symbol}: ping-pong ${pp.senal.dir} registrado en observación (R:R ${pp.senal.rr}, POC7 ${pp.poc7.toPrecision(5)} ↔ POC30 ${pp.poc30.toPrecision(5)}).`);
      }
    }
  }catch(e){ /* observación: nunca interrumpe el escaneo */ }
}

// ---------- Fase 1: escanear 4h/1D en busca de nuevas tesis (usa el motor completo) ----------
async function scanForTheses(state, candidates, capitalFlow, btcReference4h){
  const acc = state.account;
  if(acc.peakCapital==null) acc.peakCapital = acc.capital;
  const drawdownNow = acc.peakCapital>0 ? (acc.peakCapital-acc.capital)/acc.peakCapital : 0;
  // ═══ DRAWDOWN ALTO: AVISA Y REGISTRA, PERO NO FRENA ═══
  // Antes esto hacía `return` y dejaba de abrir operaciones hasta que alguien lo reactivara a mano.
  // Ahora sigue operando: si la cuenta llega a cero, el sistema archiva el historial y abre una
  // cuenta nueva de 100 USDT solo — que es lo que ya hacía cuando el capital se agotaba.
  //
  // Lo importante es que TODO queda registrado: cada operación abierta en zona de drawdown alto
  // se marca, así el Research Center puede después separar "cómo rindió el motor en condiciones
  // normales" de "cómo rindió cuando la cuenta ya venía golpeada".
  const enDrawdownAlto = drawdownNow >= KILL_SWITCH_DRAWDOWN;
  if(enDrawdownAlto){
    const todayKey2 = todayKey();
    // El registro se guarda siempre, aunque el aviso se mande una vez por día
    state.historialDrawdown = state.historialDrawdown || [];
    state.historialDrawdown.push({
      ts: Date.now(), cuenta: acc.id,
      capital: acc.capital, pico: acc.peakCapital,
      drawdownPct: +(drawdownNow*100).toFixed(2),
      operacionesCerradas: acc.closedTrades?.length || 0,
      tesisAbiertas: acc.theses?.length || 0,
    });
    // Sin recorte: el historial del mes en curso se archiva completo al cambiar de mes.

    if(state.killSwitchNotifiedDate !== todayKey2){
      sendPromises.push(sendTelegram(
        `⚠️ <b>Drawdown alto — TheHaton (cuenta #${acc.id})</b>\n\n` +
        `Drawdown actual: ${(drawdownNow*100).toFixed(1)}% (aviso a partir de ${(KILL_SWITCH_DRAWDOWN*100).toFixed(0)}%).\n` +
        `Capital: ${acc.capital.toFixed(2)} USDT · pico: ${acc.peakCapital.toFixed(2)} USDT\n\n` +
        `El bot <b>sigue operando</b>. Todas las operaciones que se abran a partir de acá quedan marcadas como "abiertas en drawdown alto", para poder analizarlas por separado después.\n\n` +
        `Si la cuenta llega a cero, se archiva el historial y se abre una cuenta nueva de 100 USDT automáticamente.`
      ), { permitirRepetido: true });
      state.killSwitchNotifiedDate = todayKey2;
    }
    console.log(`⚠️ Drawdown alto (${(drawdownNow*100).toFixed(1)}%) — se sigue operando, todo queda registrado.`);
  }
  for(const {symbol, tag} of candidates){
    if(acc.theses.find(t=>t.symbol===symbol)) continue; // ya hay una tesis abierta para esa moneda

    try{
      const data = await fetchTokenData(symbol, '4h');
      if(!data.candles || data.candles.length<220) continue;
      const macro = await fetchMacroTrend(symbol).catch(()=>null);
      const news = await fetchRelevantNews(symbol).catch(()=>[]);
      const oiTrendData = data.source==='Binance' ? await fetchOpenInterestTrend(symbol, '4h').catch(()=>null) : null;
      const fundingTrendData = data.source==='Binance' ? await fetchFundingTrend(symbol).catch(()=>null) : null;
      const btcReference = data.displayName!=='BTC' ? btcReference4h : null;
      const marketContext = { oiTrend: oiTrendData?.trend||null, fundingTrend: fundingTrendData?.trend||null, capitalFlow };
      const result = computeScore(data, macro, news, state.memory, marketContext, btcReference);
      const best = Math.max(result.longScore, result.shortScore);
      console.log(`${symbol}${tag}`, result.recommendation, best.toFixed(1));

      // ═══ ESPERA DESPUÉS DE CERRAR ═══
      // Va acá y no antes: necesita `result.recommendation` para saber si la señal nueva va
      // en la misma dirección que la que cerró. Antes estaba arriba de computeScore y usaba
      // una variable `dir` que no existía en ese punto — eso tiraba ReferenceError y mataba
      // toda la fase de búsqueda de tesis.
      //
      // Por qué existe: si una moneda cerró en TP2 a las 13:00, sin esto podía reabrirse a las
      // 13:30 en la misma dirección. Son la misma apuesta, y además se entra tarde.
      // La espera depende de cómo cerró: 12h si llegó a los objetivos, 8h si fue por stop,
      // 4h en breakeven (que es el caso menos concluyente).
      if(result.recommendation !== 'NO OPERAR'){
        const cerradaReciente = (acc.closedTrades||[])
          .filter(t => t.symbol === symbol && t.closedAt)
          .sort((a,b) => b.closedAt - a.closedAt)[0];
        if(cerradaReciente){
          const horas = (Date.now() - cerradaReciente.closedAt) / 3600000;
          const motivo = String(cerradaReciente.motivoCierre || '');
          const espera = /TP2|TP1/i.test(motivo) ? 12 : /stop/i.test(motivo) ? 8 : 4;
          // Solo frena si va en la MISMA dirección: si el mercado se dio vuelta, es otra tesis.
          if(horas < espera && cerradaReciente.dir === result.recommendation){
            console.log(`  ⏸️ ${symbol}: cerró hace ${horas.toFixed(1)}h por "${motivo}" en la misma dirección (${result.recommendation}). Se espera a ${espera}h para no repetir la misma apuesta.`);
            continue;
          }
        }
      }

      updateSharedMemory(state, symbol, result.recommendation);
      await fxHook(state, symbol, tag, result);

      // ═══ SEÑALES SOMBRA ═══
      // Las que quedaron cerca del umbral pero no llegaron. Se registran con lo que hubiera sido
      // el setup, para después poder responder: "¿las que rechazamos por 0,2 puntos habrían ganado?".
      // Permite ajustar el umbral con evidencia, sin arriesgar plata.
      if(result.recommendation !== 'NO OPERAR' && best >= THRESHOLD - 0.8 && best < THRESHOLD){
        try{
          const setupSombra = buildSetup(data, result, 'balanced', null, (tag||'').includes('cap chico'));
          state.shadowSignals = state.shadowSignals || [];
          state.shadowSignals.push({
            symbol, tag: tag||'', dir: result.recommendation,
            score: +best.toFixed(2), faltaba: +(THRESHOLD - best).toFixed(2),
            confianza: result.confidence,
            precio: result.metrics.price,
            stop: setupSombra.stop, tp1: setupSombra.t1, tp2: setupSombra.t2,
            marketPhase: (()=>{ try{ return detectMarketPhase(data.candles)?.fase ?? null; }catch(e){ registrarFallo(`null#7`, e); return null; } })(),
            detectadaEn: Date.now(),
            // Se evalúa sola más adelante, comparando contra el precio de ese momento
            fx: _fxUlt[symbol] || null,
            evaluada: false, resultado: null,
          });
          // Se guardan las últimas 200 para no inflar el archivo de estado
          // Sin recorte: las señales sombra del mes se archivan completas al cambiar de mes.
          console.log(`  ${symbol}: señal sombra registrada (${best.toFixed(2)}, le faltaban ${(THRESHOLD-best).toFixed(2)} puntos).`);
        }catch(e){ /* si falla, no se interrumpe el escaneo */ }
      }

      if(best < THRESHOLD || result.recommendation === 'NO OPERAR') continue;

      // Filtro de sobre-extensión TAMBIÉN en la detección, no solo en la confirmación.
      // Si no está acá, una moneda que subió 500% igual aparece en el radar y manda mensaje —
      // pasó con BICO: subió +674% y el bot lo puso en radar recomendando LONG.
      {
        const v24 = data.candles.slice(-96); // 24hs en velas de 15m
        if(v24.length >= 40){
          const precioAhora = data.candles.at(-1).c;
          const minV = Math.min(...v24.map(c=>c.l));
          const maxV = Math.max(...v24.map(c=>c.h));
          const subio = (precioAhora-minV)/minV*100;
          const cayo = (maxV-precioAhora)/maxV*100;
          if(result.recommendation==='LONG' && subio >= 60){
            console.log(`  ${symbol}: descartado — ya subió ${subio.toFixed(0)}% en 24hs, no se recomienda comprar el techo.`);
            continue;
          }
          if(result.recommendation==='SHORT' && cayo >= 45){
            console.log(`  ${symbol}: descartado — ya cayó ${cayo.toFixed(0)}% en 24hs, no se recomienda vender el piso.`);
            continue;
          }
        }
      }

      const hour = argentinaHourNow();
      if(hour < WORK_HOUR_START || hour >= WORK_HOUR_END) continue;
      const today = todayKey();
      // Defensa: un estado guardado por una versión anterior puede no tener tradesToday, y sin
      // esta guarda la lectura de .date lanza un error que tira abajo el escaneo de esa moneda.
      if(!acc.tradesToday || acc.tradesToday.date !== today) acc.tradesToday = {date:today, count:0};
      if(acc.tradesToday.count >= MAX_TRADES_PER_DAY) continue;

      // Crear la TESIS (todavía no es una operación real)
      const theoSetup = buildSetup(data, result, 'balanced'); // setup teórico, para el Modo Aprendizaje Pasivo si expira sin confirmar
      const thesis = {
        id: Date.now()+'_'+symbol, symbol, dir: result.recommendation, tag,
        status: 'WATCHING', conviction: best*10,
        detectedAt: Date.now(), expiresAt: Date.now()+THESIS_EXPIRY_HOURS*3600*1000,
        breakEvenMoved: false, journal: [],
        theoEntry: result.metrics.price, theoStop: theoSetup.stop, theoTp1: theoSetup.t1,
        fx: _fxUlt[symbol] || null,
      };
      journal(thesis, `Tesis detectada en 4h: ${result.recommendation} (score ${best.toFixed(1)}/10, confianza ${result.confidence}%). ${analystSummary(result)} Bajando a 15m a buscar confirmación de entrada.`);
        hito(thesis, '🔭 Detectada', `score ${best.toFixed(1)}/10 en 4h`);
        // Se marca si la cuenta venía en drawdown alto: permite separar después el rendimiento
        // del motor en condiciones normales del rendimiento con la cuenta ya golpeada.
        thesis.abiertaEnDrawdownAlto = enDrawdownAlto;
        thesis.drawdownAlDetectar = +(drawdownNow*100).toFixed(2);
        thesis.score4h = +best.toFixed(1);
      acc.theses.push(thesis);

      // Mensaje de "en radar" — a propósito con formato bien distinto al de la SEÑAL confirmada
      // (más corto, sin la caja de "Configuración/Riesgo"), para que de un vistazo se note que
      // esto todavía NO es una entrada real, solo algo a seguir.
      const razonesDeteccion = result.committee.filter(c=>c.vote===result.recommendation).slice(0,3).map(c=>c.name.replace(/^[^\s]+\s/,'')).join(', ');
      const nivelClave = result.recommendation==='LONG' ? result.metrics.resistance : result.metrics.support;
      const nivelLabel = result.recommendation==='LONG' ? 'resistencia' : 'soporte';
      const lecturaLiqRadar = lecturaDeLiquidez(data.candles, result.structure, result.recommendation);
      const DIVR = '━━━━━━━━━━━━━━━━━━━━';
      const pctR = (v) => ((v-result.metrics.price)/result.metrics.price*100);
      const esL = result.recommendation==='LONG';
      const rrR = Math.abs(theoSetup.t2-result.metrics.price)/Math.max(1e-12,Math.abs(theoSetup.stop-result.metrics.price));
      const sgn = v => (v>=0?'+':'−')+Math.abs(v).toFixed(1)+'%';
      const rec = result.recommendation, fxU = _fxUlt[symbol] || {};
      sendPromises.push(sendTelegram(
        `<b>$${symbol}${tag||''} · RADAR ${rec}</b>\n` +
        `Score ${best.toFixed(1)}/10 · Confianza ${result.confidence}%\n` +
        `Confirma con ruptura de <code>$${fmtPrecio(nivelClave)}</code> (${nivelLabel} 4h) y volumen\n\n` +
        datosVsTesis(rec, fxU, data.candles, lecturaLiqRadar?.ladoFuerte) + `\n` + bloqueLiq(fxU) +
        `Entrada <code>$${fmtPrecio(result.metrics.price)}</code>\n` +
        `Stop <code>$${fmtPrecio(theoSetup.stop)}</code> (${sgn(pctR(theoSetup.stop))})\n` +
        `TP1 <code>$${fmtPrecio(theoSetup.t1)}</code> (${sgn(pctR(theoSetup.t1))})\n` +
        `TP2 <code>$${fmtPrecio(theoSetup.t2)}</code> (${sgn(pctR(theoSetup.t2))})\n` +
        `R:R 1:${rrR.toFixed(1)}\n\n` +
        `<i>Aún no es entrada. Se avisa al confirmarse.</i>`
      ));
    }catch(e){ console.error('Error escaneando', symbol, e.message); }
    await new Promise(res=>setTimeout(res, 300));
  }
}

function analystSummary(result){
  const top = result.committee.filter(c=>c.vote===result.recommendation).map(c=>c.name.replace(/^[^\s]+\s/,''));
  return top.length ? `A favor: ${top.slice(0,4).join(', ')}.` : '';
}

// ---------- Fase 2: confirmar tesis en 15m usando el MISMO motor completo ----------
async function confirmTheses(state, capitalFlow){
  const acc = state.account;
  const stillWatching = [];
  // Contabilidad de la fase: sin esto, una tesis que falla por un error de red vuelve a la lista
  // como si nada y nunca te enterás de que en realidad no se analizó.
  const _cuenta = { total: 0, analizadas: 0, fallidas: 0, expiradas: 0, confirmadas: 0, fallos: [] };
  for(const thesis of acc.theses){
    if(thesis.status !== 'WATCHING'){ stillWatching.push(thesis); continue; }
    _cuenta.total++;

    if(Date.now() > thesis.expiresAt){
      _cuenta.expiradas++;
      // Modo Aprendizaje Pasivo: simula qué hubiera pasado si igual hubiésemos entrado con el setup
      // teórico de la detección original. Sirve para medir si el filtro de confirmación realmente
      // ayuda (compara win rate de confirmadas vs. win rate simulado de las que el filtro descartó).
      let wouldHaveWon = null, simNote = 'No se pudo simular (sin datos históricos suficientes).';
      try{
        if(thesis.theoStop!=null && thesis.theoTp1!=null){
          const dataSince = await fetchTokenData(thesis.symbol, '4h');
          const relevant = (dataSince?.candles||[]).filter(c=>c.t >= thesis.detectedAt);
          for(const c of relevant){
            if(thesis.dir==='LONG'){
              if(c.l<=thesis.theoStop){ wouldHaveWon=false; break; }
              if(c.h>=thesis.theoTp1){ wouldHaveWon=true; break; }
            } else {
              if(c.h>=thesis.theoStop){ wouldHaveWon=false; break; }
              if(c.l<=thesis.theoTp1){ wouldHaveWon=true; break; }
            }
          }
          simNote = wouldHaveWon==null ? 'Todavía indefinido (nunca tocó ni el TP1 ni el Stop teórico en ese lapso).' : (wouldHaveWon?'✅ HUBIERA GANADO':'❌ HUBIERA PERDIDO');
        }
      }catch(e){ /* si falla la simulación, no rompe el archivado */ }
      thesis.wouldHaveWon = wouldHaveWon;
      journal(thesis, `Expiró sin confirmación después de ${THESIS_EXPIRY_HOURS}h. Simulación pasiva (si hubiéramos entrado igual): ${simNote}. Se archiva (el historial nunca se borra).`);
      state.account.expiredTheses.push(thesis);
      continue;
    }

    try{
      const data15 = await fetchTokenData(thesis.symbol, '15m');
      if(!data15.candles || data15.candles.length<220){ stillWatching.push(thesis); continue; }
      const macro = await fetchMacroTrend(thesis.symbol).catch(()=>null);
      const oiTrendData = data15.source==='Binance' ? await fetchOpenInterestTrend(thesis.symbol, '15m').catch(()=>null) : null;
      const fundingTrendData = data15.source==='Binance' ? await fetchFundingTrend(thesis.symbol).catch(()=>null) : null;
      const btcReference = data15.displayName!=='BTC' ? await fetchBTCReference('15m').catch(()=>null) : null;
      const marketContext15 = { oiTrend: oiTrendData?.trend||null, fundingTrend: fundingTrendData?.trend||null, capitalFlow, usdStrength: await fetchUsdStrength().catch(()=>null) };
      const result15 = computeScore(data15, macro, [], state.memory, marketContext15, btcReference);
      // priceNow se declara ACÁ, apenas existe result15. Antes estaba declarado ~170 líneas más
      // abajo pero se usaba mucho antes (en la entrada anticipada en zona y en el Fibonacci), lo
      // que en JavaScript lanza "Cannot access 'priceNow' before initialization" — la Temporal Dead
      // Zone de const. El catch de cada moneda lo capturaba y la dejaba en WATCHING, así que el
      // proceso no moría: simplemente NINGUNA tesis podía confirmar nunca. Eso explica los días
      // enteros sin abrir una sola operación.
      const priceNow = result15?.metrics?.price ?? data15?.price;
      if(!Number.isFinite(priceNow)) throw new Error(`Precio actual inválido para ${thesis.symbol}`);

      const alineado = result15.recommendation === thesis.dir;
      const bosAFavor = thesis.dir==='LONG' ? result15.structure?.events?.bos==='bullish' : result15.structure?.events?.bos==='bearish';
      const confianzaSubio = result15.confidence >= thesis.conviction;
      // Score de Confluencia: no depender solo del BOS (que suele confirmar tarde) — MACD acelerando +
      // Stochastic saliendo recién de un extremo (no ya agotado adentro) + velas con cuerpo fuerte.
      const confluence = confluenceScore15m(data15.candles);
      const rawConfluenceAFavor = thesis.dir==='LONG' ? confluence.bullConfluence>=3 : confluence.bearConfluence>=3;

      // Combinar confluencia con liquidez (no eran independientes antes):
      // - Si hay un sweep EN CONTRA de la dirección (trampa reciente a favor nuestro), la confluencia sola no alcanza para confirmar.
      // - Si hay un sweep A FAVOR (bear trap barrido y rechazado para un LONG, o al revés), eso en sí mismo es una confirmación fuerte.
      const sweep = result15.structure?.liquiditySweep;
      const sweepEnContra = thesis.dir==='LONG' ? sweep?.sweptUp : sweep?.sweptDown;
      const sweepAFavor = thesis.dir==='LONG' ? sweep?.sweptDown : sweep?.sweptUp; // bear trap para LONG / bull trap barrido para SHORT
      const confluenceAFavor = rawConfluenceAFavor && !sweepEnContra;
      const bearTrapConfirmacion = sweepAFavor && alineado; // "Bear Trap + Test Pump" que proponías: el sweep en contra del mercado, a favor nuestro, ya es señal

      // Combo EMA50 (zona, 4h) + Estocástico (gatillo, 15m) — SOLO para SHORT. Probado con backtest
      // real en 3 períodos (2022, 2023-2025, 2018): profit factor 1.0 a 2.33, consistente. El LONG
      // con esta misma combinación se probó también (varios anchos de stop) y NUNCA dio ventaja real
      // — por eso acá solo se implementa el lado SHORT, a propósito, no es un olvido.
      let ema50ShortConfirmacion = false;
      // data4h se carga acá arriba (antes se usaba sin estar definido y este camino crasheaba
      // siempre que la tesis era SHORT — bug que existía desde antes). También lo usan el filtro
      // de salud de momentum y buildSetup para calcular el stop con el marco mayor.
      let data4h = null;
      try{ data4h = await fetchTokenData(thesis.symbol, '4h'); }catch(e){ data4h = null; }
      if(thesis.dir==='SHORT' && data4h?.candles?.length){
        const closes4hArr = data4h.candles.map(c=>c.c);
        const ema50Arr = ema(closes4hArr, 50);
        const ema50Now = ema50Arr.at(-1);
        const precio4h = closes4hArr.at(-1);
        if(ema50Now!=null){
          const tendenciaBajista = precio4h < ema50Now;
          const distanciaEma = Math.abs(precio4h-ema50Now)/precio4h;
          const enZona = distanciaEma <= 0.015;
          const kArr15 = stochasticOscillator(data15.candles).k;
          const dArr15 = stochasticOscillator(data15.candles).d;
          const kNow = kArr15.at(-1), kPrev = kArr15.at(-2), dNow = dArr15.at(-1), dPrev = dArr15.at(-2);
          const cruceBajista = kNow!=null && kPrev!=null && dNow!=null && dPrev!=null && kPrev>=dPrev && kNow<dNow && kPrev>=65;
          ema50ShortConfirmacion = tendenciaBajista && enZona && cruceBajista;
        }
      }

      // ═══ ENTRADA ANTICIPADA EN LA ZONA (arregla el problema de entrar tarde) ═══
      // Los otros caminos exigen que el movimiento YA haya arrancado: BOS = la estructura ya se
      // rompió, pullback = ya rebotó, patrón completo = el trap ya se confirmó. Para cuando
      // confirman, buena parte del recorrido ya pasó.
      // Acá se entra EN la zona de reacción, sin esperar la vela de confirmación: el precio está
      // tocando una zona de oferta/demanda sin mitigar, o un nivel de liquidez sin barrer, y el
      // Estocástico acompaña. Es entrar donde el precio va a reaccionar, no después de que reaccionó.
      let entradaEnZona = false, zonaNota = '';
      {
        const zonasE = detectZonasOfertaDemanda(data15.candles);
        const liqE = detectLiquidezPorHorizonte(data15.candles);
        const kArrE = stochasticOscillator(data15.candles).k;
        const kE = kArrE.at(-1), kPe = kArrE.at(-2);

        if(kE!=null && kPe!=null){
          if(thesis.dir==='LONG'){
            // El precio entró en una zona de demanda sin mitigar
            const enDemanda = zonasE.demanda.find(z => priceNow <= z.techo*1.005 && priceNow >= z.piso*0.99);
            // O está tocando liquidez de abajo que todavía no fue barrida
            const liqAbajo = liqE?.cercanaAbajo;
            const tocandoLiq = liqAbajo && !liqAbajo.consumida && Math.abs(priceNow - liqAbajo.precio)/priceNow < 0.008;
            // El Estocástico no tiene que estar todavía subiendo — alcanza con que esté bajo y
            // dejando de caer, que es justo antes del giro.
            const estocBajoYFrenando = kE <= 40 && kE >= kPe;
            if((enDemanda || tocandoLiq) && estocBajoYFrenando){
              entradaEnZona = true;
              zonaNota = enDemanda
                ? `el precio entró en una zona de demanda sin mitigar ($${fmtPrecio(enDemanda.piso)}–$${fmtPrecio(enDemanda.techo)}) con el Estocástico en ${kE.toFixed(0)} dejando de caer`
                : `el precio está tocando liquidez sin barrer en $${fmtPrecio(liqAbajo.precio)} (${liqAbajo.toques} toques) con el Estocástico en ${kE.toFixed(0)} frenando`;
            }
          } else {
            const enOferta = zonasE.oferta.find(z => priceNow >= z.piso*0.995 && priceNow <= z.techo*1.01);
            const liqArriba = liqE?.cercanaArriba;
            const tocandoLiq = liqArriba && !liqArriba.consumida && Math.abs(priceNow - liqArriba.precio)/priceNow < 0.008;
            const estocAltoYFrenando = kE >= 60 && kE <= kPe;
            if((enOferta || tocandoLiq) && estocAltoYFrenando){
              entradaEnZona = true;
              zonaNota = enOferta
                ? `el precio entró en una zona de oferta sin mitigar ($${fmtPrecio(enOferta.piso)}–$${fmtPrecio(enOferta.techo)}) con el Estocástico en ${kE.toFixed(0)} dejando de subir`
                : `el precio está tocando liquidez sin barrer en $${fmtPrecio(liqArriba.precio)} (${liqArriba.toques} toques) con el Estocástico en ${kE.toFixed(0)} frenando`;
            }
          }
        }
      }

      // ENTRADA POR FIBONACCI EN LA MITAD DEL SWING, CONFIRMADA CON LIQUIDEZ.
      // La zona 0,5–0,618 es donde el precio suele frenar el retroceso y retomar la dirección del
      // swing. Sola no alcanza (cualquier precio pasa por ahí en algún momento), así que se exige
      // que además haya liquidez a favor: o el precio está tocando una zona de demanda/oferta sin
      // mitigar, o el índice de fuerza del volumen apunta al mismo lado.
      let fibConLiquidez = false, fibNota = '';
      {
        const fib = result15.structure?.fib;
        if(fib && fib.l500 && fib.l618){
          const zonaAlta = Math.max(fib.l500, fib.l618);
          const zonaBaja = Math.min(fib.l500, fib.l618);
          const enZonaDorada = priceNow >= zonaBaja && priceNow <= zonaAlta;
          if(enZonaDorada){
            // Liquidez a favor: zona de oferta/demanda sin mitigar tocando el precio
            const zonasFib = detectZonasOfertaDemanda(data15.candles);
            const enDemanda = zonasFib.demanda.some(z => priceNow >= z.piso*0.995 && priceNow <= z.techo*1.005);
            const enOferta = zonasFib.oferta.some(z => priceNow >= z.piso*0.995 && priceNow <= z.techo*1.005);


        // Índice de fuerza del volumen (la línea naranja de la sección Liquidez)
            const fuerza = computeVolumeProbability(data15.candles, 20);
            const fuerzaAFavor = fuerza && (thesis.dir==='LONG' ? fuerza.probUp >= 55 : fuerza.probDown >= 55);
            const liquidezAFavor = thesis.dir==='LONG' ? (enDemanda || fuerzaAFavor) : (enOferta || fuerzaAFavor);
            if(liquidezAFavor){
              fibConLiquidez = true;
              const motivo = thesis.dir==='LONG'
                ? (enDemanda ? 'sobre una zona de demanda sin mitigar' : `con la fuerza del volumen del lado comprador (${fuerza.probUp.toFixed(0)}%)`)
                : (enOferta ? 'sobre una zona de oferta sin mitigar' : `con la fuerza del volumen del lado vendedor (${fuerza.probDown.toFixed(0)}%)`);
              fibNota = `el precio retrocedió justo a la mitad del swing (zona Fibonacci 0,5–0,618, entre $${fmtPrecio(zonaBaja)} y $${fmtPrecio(zonaAlta)}) y llegó ahí ${motivo}`;
            }
          }
        }
      }

      // GATILLO PROFESIONAL DE ESTOCÁSTICO (uso de GRANMAGO y de la bibliografía clásica):
      // el bot históricamente usa el estocástico como FILTRO — bloquea cuando está en extremo.
      // El uso profesional es al revés: el extremo es la OPORTUNIDAD, siempre que venga acompañado
      // del cruce de K sobre D (o al revés). El extremo solo avisa que hay agotamiento; el cruce
      // confirma que el giro empezó. Sin cruce no hay entrada, con cruce sí.
      // Se agrega como camino ADICIONAL (no reemplaza a los otros) para no romper lo que ya funciona.
      let gatilloEstocastico = false;
      {
        const kArrG = stochasticOscillator(data15.candles).k;
        const dArrG = stochasticOscillator(data15.candles).d;
        const kG = kArrG.at(-1), kPg = kArrG.at(-2), dG = dArrG.at(-1), dPg = dArrG.at(-2);
        if(kG!=null && kPg!=null && dG!=null && dPg!=null){
          if(thesis.dir==='LONG'){
            // Venía de sobreventa (<=25) Y K cruzó hacia arriba sobre D
            gatilloEstocastico = kPg <= 25 && kPg <= dPg && kG > dG;
          } else {
            // Venía de sobrecompra (>=75) Y K cruzó hacia abajo bajo D
            gatilloEstocastico = kPg >= 75 && kPg >= dPg && kG < dG;
          }
        }
      }

      // Entrada temprana de MACD (histograma "aclarándose"), blindada con ADX + Estocástico alineado —
      // ya viene armada y verificada desde el motor (confluence.macdEarlyBull/macdEarlyBear). No se usa
      // sola nunca: solo confirma si además no hay un sweep en contra reciente (misma lógica que el resto).
      const macdEarlyAFavor = (thesis.dir==='LONG' ? confluence.macdEarlyBull : confluence.macdEarlyBear) && !sweepEnContra;

      // NUEVO camino de confirmación: Swing Failure Pattern (SFP) — más riguroso que el sweep básico
      // de arriba. No es solo "hubo una mecha en contra", es "barrió un nivel real de liquidez (Equal
      // High/Low), con volumen elevado de verdad, cerró adentro, Y la estructura después ya viene
      // confirmando la reversión". Es el concepto SMC con mejor evidencia práctica encontrada en la
      // investigación para usarlo como gatillo de entrada, no solo como filtro.
      const sfp = detectSFP(data15.candles, result15.structure?.eqHighs, result15.structure?.eqLows);
      const sfpConfirmacion = false; // desactivado: el backtest mostró que empeora el resultado (probado en 2023-2025 y 2022, ver bitácora) — la función detectSFP queda disponible en el motor por si en el futuro se ajustan los umbrales y se vuelve a probar

      // Patrón completo (más específico y confiable que un sweep suelto): Acumulación con varios
      // "test pumps" fallidos + Bear Trap recién ahora (o el espejo Distribución + Bull Trap para SHORT).
      const patronCompleto = thesis.dir==='LONG' ? result15.structure?.accBearTrap?.patternDetected : result15.structure?.distBullTrap?.patternDetected;
      const patronCompletoConfirmacion = patronCompleto && alineado;

      // Momentum Continuation: en una tendencia ya fuerte, un pullback a EMA20/50 o al Order Block
      // (sin romper la tendencia) es una entrada conservadora clásica de trend-following.
      const mt = result15.metrics;
      const st15 = result15.structure;
      const nearEMA20 = Math.abs(priceNow - mt.lastE20)/priceNow < 0.01;
      const nearEMA50 = Math.abs(priceNow - mt.lastE50)/priceNow < 0.015;
      const ob15 = thesis.dir==='LONG' ? st15?.bullishOB : st15?.bearishOB;
      const nearOB = ob15 && priceNow <= ob15.top*1.02 && priceNow >= ob15.bottom*0.98;
      const trendFuerte = thesis.dir==='LONG'
        ? (priceNow>mt.lastE20 && mt.lastE20>mt.lastE50)
        : (priceNow<mt.lastE20 && mt.lastE20<mt.lastE50);
      // Corrección probada con backtest real: antes entraba apenas tocaba la zona, sin esperar
      // confirmación de que el rebote ya arrancó — eso estaba restando en 2023-2025. Ahora exige
      // que el Estocástico cruce a favor (el gatillo exacto que enseña GRANMAGO) O que el MACD ya
      // esté acelerando a favor (más rápido, para no llegar tarde en mercados veloces como 2022).
      const kArrPull = stochasticOscillator(data15.candles).k;
      const dArrPull = stochasticOscillator(data15.candles).d;
      const kNowPull=kArrPull.at(-1), kPrevPull=kArrPull.at(-2), dNowPull=dArrPull.at(-1), dPrevPull=dArrPull.at(-2);
      const estocCruceAFavor = kNowPull!=null && kPrevPull!=null && dNowPull!=null && dPrevPull!=null && (
        thesis.dir==='LONG' ? (kPrevPull<=dPrevPull && kNowPull>dNowPull) : (kPrevPull>=dPrevPull && kNowPull<dNowPull)
      );
      const histMacdPull = macd(data15.candles.map(c=>c.c)).hist.filter(v=>v!=null);
      const macdAFavorPull = histMacdPull.length>=3 && (
        thesis.dir==='LONG' ? (histMacdPull.at(-1)>histMacdPull.at(-2)) : (histMacdPull.at(-1)<histMacdPull.at(-2))
      );
      const pullbackConfirmacion = trendFuerte && (nearEMA20 || nearEMA50 || nearOB) && alineado && !sweepEnContra && (estocCruceAFavor || macdAFavorPull);

      // "Imán de liquidez" multi-timeframe: si el marco MAYOR (1D) todavía tiene espacio (no está agotado
      // en la misma dirección) y el marco de confirmación está en un extremo local (pullback, no agotamiento
      // real), y además hay un cluster de liquidez (Equal Highs/Lows) esperando en la dirección de la tesis,
      // el precio tiene buenas chances de seguir para "barrer" esa liquidez antes de girar.
      // Válvula de escape por tiempo: los filtros de CAUTELA (no los de bug real) se liberan
      // después de 8 horas. Sin esto, con 22 filtros encadenados podía pasar que ninguna tesis
      // confirmara nunca — pasó en la práctica: 5 días seguidos sin abrir una sola operación.
      const horasEsperando = (Date.now()-thesis.detectedAt)/3600000;
      const escapeValvulaTiempo = horasEsperando >= 8;

      let liquidityMagnetConfirmacion = false, htfNote = '';
      let momentumHealthOk = true, momentumHealthNote = '';
      try{
        const data1d = await fetchTokenData(thesis.symbol, '1d');
        if(data1d?.candles?.length>=30){
          const rsi1d = rsi(data1d.candles.map(c=>c.c), 14).filter(v=>v!=null).at(-1);
          const rsiLTF = result15.metrics.lastRSI;
          const htfConEspacio = rsi1d!=null && rsi1d>35 && rsi1d<65; // 1D neutral, ni sobrecomprado ni sobrevendido: hay recorrido
          const ltfExtremo = thesis.dir==='LONG' ? (rsiLTF!=null && rsiLTF<=35) : (rsiLTF!=null && rsiLTF>=65); // pullback local, no tendencia agotada
          const liqTarget = thesis.dir==='LONG' ? st15?.eqHighs : st15?.eqLows;
          const liqEnDireccion = liqTarget!=null && (thesis.dir==='LONG' ? liqTarget>priceNow : liqTarget<priceNow);
          liquidityMagnetConfirmacion = htfConEspacio && ltfExtremo && liqEnDireccion && alineado && !sweepEnContra;
          htfNote = `1D RSI ${rsi1d?.toFixed(0)??'—'} (${htfConEspacio?'con espacio':'sin espacio'}), LTF RSI ${rsiLTF?.toFixed(0)??'—'} (${ltfExtremo?'pullback local':'sin extremo'}), liquidez objetivo ${liqEnDireccion?`detectada a favor (~$${fmtPrecio(liqTarget)})`:'no detectada a favor'}.`;

          // "¿Tiene tiempo/espacio real de subir (o bajar)?" — no alcanza con que el marco de entrada
          // (15m) se vea bien: si el Estocástico del marco MAYOR (4h/1D) ya está muy extendido, o el
          // MACD/ADX muestran que la fuerza se está yendo, es más probable que no llegue ni a TP1
          // antes de girar (exactamente lo que puede pasar si el precio primero va a buscar liquidez
          // cercana, como un cluster de Equal Highs/Lows fuerte, y ahí revierte).
          const problems = [];
          // BLOQUEO DURO por Estocástico 4h en extremo CONTRA la dirección de la tesis.
          // Antes esto era solo "un problema más" y hacían falta dos para frenar, con umbral 85.
          // El resultado era abrir LONGs con el Estocástico 4h arriba de 80 (caso real: OPEN a 80,59),
          // que es comprar justo donde el movimiento ya se agotó. Ahora alcanza por sí solo y el
          // umbral baja a 80/20, que es la definición clásica de sobrecompra/sobreventa.
          let stochHTFBloquea = false, stochHTFNota = '';
          if(data4h?.candles?.length>=20){
            const stoch4h = stochasticOscillator(data4h.candles).k.filter(v=>v!=null).at(-1);
            if(stoch4h!=null){
              if(thesis.dir==='LONG' && stoch4h>=80){
                stochHTFBloquea = true;
                stochHTFNota = `Estocástico 4h en ${stoch4h.toFixed(0)} (sobrecompra) — abrir un LONG acá es comprar en el techo del movimiento`;
              }
              if(thesis.dir==='SHORT' && stoch4h<=20){
                stochHTFBloquea = true;
                stochHTFNota = `Estocástico 4h en ${stoch4h.toFixed(0)} (sobreventa) — abrir un SHORT acá es vender en el piso del movimiento`;
              }
            }
            const macd4h = macd(data4h.candles.map(c=>c.c));
            const hist4h = macd4h.hist.filter(v=>v!=null);
            if(hist4h.length>=3){
              const perdiendoFuerza = thesis.dir==='LONG' ? (hist4h.at(-1)<hist4h.at(-2) && hist4h.at(-2)<hist4h.at(-3)) : (hist4h.at(-1)>hist4h.at(-2) && hist4h.at(-2)>hist4h.at(-3));
              if(perdiendoFuerza) problems.push('MACD 4h perdiendo fuerza en las últimas 3 velas (el histograma se viene achicando)');
            }
            const adxNow = adx(data4h.candles);
            const adxPrev = adx(data4h.candles.slice(0,-1));
            if(adxNow!=null && adxPrev!=null && adxNow<adxPrev && adxNow<25) problems.push(`ADX 4h débil y bajando (${adxNow.toFixed(0)}) — la tendencia se está quedando sin fuerza`);
          }
          const stoch1d = stochasticOscillator(data1d.candles).k.filter(v=>v!=null).at(-1);
          if(stoch1d!=null){
            if(thesis.dir==='LONG' && stoch1d>=85) problems.push(`Estocástico 1D ya en ${stoch1d.toFixed(0)} (sin espacio en el marco mayor)`);
            if(thesis.dir==='SHORT' && stoch1d<=15) problems.push(`Estocástico 1D ya en ${stoch1d.toFixed(0)} (sin espacio en el marco mayor)`);
          }
          if(stochHTFBloquea){
            momentumHealthOk = false;
            momentumHealthNote = stochHTFNota + '.';
          } else if(problems.length>=2){ // el resto de señales sí exige 2, para no ser demasiado estricto
            momentumHealthOk = false;
            momentumHealthNote = problems.join('; ') + '.';
          }
        }
      }catch(e){ /* si falla, simplemente no aporta este camino, no rompe el resto */ }

      // La válvula de escape NO aplica cuando el bloqueo es por Estocástico en extremo.
      // Motivo: puse la válvula para destrabar el bot cuando no abría operaciones, pero la causa
      // real de eso era el bug de priceNow, no los filtros. Y comprar con el Estocástico en 97 no
      // se vuelve buena idea porque pasaron 8 horas — el agotamiento sigue estando.
      // Caso real que lo motivó: LISTA confirmó un LONG con el Estocástico en 97 porque la tesis
      // llevaba más de 8hs esperando y la válvula desactivó el bloqueo.
      const bloqueoEsPorExtremo = momentumHealthNote.includes('sobrecompra') || momentumHealthNote.includes('sobreventa');
      if(!momentumHealthOk && (bloqueoEsPorExtremo || !escapeValvulaTiempo)){
        journal(thesis, `Todavía esperando confirmación: el marco mayor (4h/1D) no muestra espacio real para que el movimiento continúe — ${momentumHealthNote} Puede que el precio no llegue ni a TP1 antes de girar (por ejemplo, si primero va a buscar liquidez cercana).`);
        stillWatching.push(thesis);
        continue;
      }

      // Filtro de Estocástico — RECODIFICADO para que dependa del régimen del mercado (investigado a
      // fondo): un Estocástico "pegado" en un extremo NO significa lo mismo siempre.
      // - En RANGO (ADX débil, <20): un extremo (≥80/≤20) sí es señal real de agotamiento/reversión —
      //   se mantiene el bloqueo de siempre, ahí es donde ese filtro tiene sentido de verdad.
      // - En TENDENCIA real (ADX≥20): quedarse pegado en el extremo es FUERZA de tendencia, no
      //   agotamiento — pelear contra eso (como hacía el filtro viejo, bloqueando SIEMPRE) es el error
      //   clásico de principiante que describe toda la bibliografía. Acá simplemente no se veta: se
      //   deja que los demás caminos (sobre todo "Momentum Continuation", que ya busca el pullback a
      //   EMA20/50 dentro de la tendencia) hagan su trabajo sin este filtro peleando en contra.
      // ═══ PROTECCIÓN DEL MOTOR ═══
      // Antes que cualquier otro filtro: si los datos no tienen sentido, no se opera.
      // Un precio absurdo o desactualizado produce señales bien formadas pero equivocadas.
      const sanidad = verificarDatosSanos(data15);
      if(!sanidad.sano){
        journal(thesis, `🛑 No se opera por protección del motor: ${sanidad.problemas.join(' ')}`);
        stillWatching.push(thesis);
        continue;
      }

      // ═══ RIESGO DE CORRELACIÓN ═══
      // Cinco LONG en cinco altcoins no son cinco apuestas independientes.
      // Solo bloquea si el riesgo es alto Y la operación va en la MISMA dirección que la mayoría.
      // Antes bloqueaba cualquier tesis con riesgo alto, y como el riesgo siempre daba alto, el bot
      // quedaba paralizado: en una corrida real bloqueó 22 de 25 tesis.
      // Una operación en dirección contraria a la mayoría en realidad REDUCE la correlación.
      const correl = analizarCorrelacion(acc.theses, { riesgoPorOperacion: 2, btcCambio24h: btcReference?.changePct ?? null });
      if(correl.nivel === 'alto'){
        const mayoria = correl.longs > correl.shorts ? 'LONG' : 'SHORT';
        const sumaAlRiesgo = thesis.dir === mayoria;
        if(sumaAlRiesgo){
          journal(thesis, `⚠️ Riesgo de correlación alto y esta operación es ${thesis.dir}, igual que la mayoría (${correl.longs} LONG / ${correl.shorts} SHORT). ${correl.alertas[0]} Se sigue observando para no concentrar más de un solo lado.`);
          stillWatching.push(thesis);
          continue;
        }
        // Si va al lado contrario, se deja pasar y solo se anota
        journal(thesis, `ℹ️ Hay riesgo de correlación, pero esta operación es ${thesis.dir} y la mayoría va ${mayoria}: en realidad ayuda a repartir el riesgo.`);
      }

      // ═══ FILTRO DE SOBRE-EXTENSIÓN PARABÓLICA ═══
      // Caso real que lo motivó: BICO subió +675% desde la base y el bot recomendó LONG justo ahí.
      // Después cayó -19% en una vela. Comprar al final de una subida vertical es comprar el techo:
      // el movimiento ya se hizo y lo que queda es la corrección.
      // Se mide cuánto subió (o cayó) el precio desde la base del movimiento reciente.
      {
        const velas = data15.candles;
        const ventana = velas.slice(-96); // últimas 24hs en velas de 15m
        if(ventana.length >= 40){
          const minVentana = Math.min(...ventana.map(c=>c.l));
          const maxVentana = Math.max(...ventana.map(c=>c.h));
          const subidaPct = (priceNow - minVentana)/minVentana*100;
          const bajadaPct = (maxVentana - priceNow)/maxVentana*100;

          // LONG después de una subida enorme = comprar el techo
          if(thesis.dir==='LONG' && subidaPct >= 60){
            journal(thesis, `Confirmación descartada: el precio ya subió ${subidaPct.toFixed(0)}% desde el mínimo reciente ($${fmtPrecio(minVentana)}). Comprar al final de un movimiento vertical es comprar el techo — lo que suele venir después es la corrección, no la continuación.`);
            stillWatching.push(thesis);
            continue;
          }
          // SHORT después de una caída enorme = vender el piso
          if(thesis.dir==='SHORT' && bajadaPct >= 45){
            journal(thesis, `Confirmación descartada: el precio ya cayó ${bajadaPct.toFixed(0)}% desde el máximo reciente ($${fmtPrecio(maxVentana)}). Vender al final de una caída vertical es vender el piso — el riesgo de rebote es alto.`);
            stillWatching.push(thesis);
            continue;
          }
        }
      }

      const stochK = result15.metrics.lastStochK;
      const enRegimenDeTendencia = confluence.adxStrong; // ADX>=20, mismo umbral que ya usa el motor
      // El gatillo profesional busca EXACTAMENTE el extremo + cruce, así que este filtro no debe
      // vetarlo — si lo bloqueara, el camino nuevo nunca podría dispararse. Son dos lecturas
      // opuestas del mismo dato: el filtro dice "extremo = peligro", el gatillo dice "extremo +
      // cruce = oportunidad". El cruce confirmado es lo que decide cuál de las dos aplica.
      if(stochK!=null && !enRegimenDeTendencia && !gatilloEstocastico && !escapeValvulaTiempo && (stochK>=80 || stochK<=20)){
        journal(thesis, `Todavía esperando confirmación (Estocástico en ${stochK.toFixed(0)}, zona de ${stochK>=80?'sobrecompra':'sobreventa'} en un mercado LATERAL, ADX ${confluence.adxVal?.toFixed(0)} — acá sí es agotamiento real, no se abren operaciones nuevas en el extremo).`);
        stillWatching.push(thesis);
        continue;
      }

      // Filtro de desbloqueo de tokens (el catalizador que usa David en sus señales de BEAT y UB):
      // cuando se libera un lote grande de tokens (vesting de equipo/inversores), entra oferta
      // programada al mercado. No es análisis técnico — es saber que viene una avalancha de supply.
      // Bloquea LONGs antes de un desbloqueo grande; para SHORTs es viento a favor, no se bloquea.
      const unlockRisk = await fetchUnlockRisk(thesis.symbol).catch(()=>null);
      if(unlockRisk?.riesgoAlto && thesis.dir==='LONG'){
        journal(thesis, `Todavía esperando confirmación: hay un ${unlockRisk.descripcion}. Un desbloqueo grande mete oferta nueva al mercado y suele presionar el precio a la baja — no se abre un LONG justo antes de eso.`);
        stillWatching.push(thesis);
        continue;
      }

      // Filtro de coherencia con el perfil de volumen (encontrado analizando la operación real de
      // OPEN): el bot reportaba "87% del volumen está ABAJO" y abría un LONG igual. El perfil de
      // volumen es un imán — si la concentración está mayormente del lado contrario a la operación,
      // el precio tiende a ir hacia allá, no hacia donde apunta la tesis. Se exige que la dominancia
      // no contradiga fuertemente la dirección (más de 70/30 en contra es contradicción seria).
      const liqCoherencia = computeLiquidityProfile(data15.candles, result15.metrics.price, 200);
      if(liqCoherencia){
        const dominanciaEnContra = thesis.dir==='LONG'
          ? liqCoherencia.domDownPct >= 70
          : liqCoherencia.domUpPct >= 70;
        if(dominanciaEnContra && !bosAFavor && !bearTrapConfirmacion && !escapeValvulaTiempo){
          journal(thesis, `Todavía esperando confirmación: el perfil de volumen contradice la dirección — ${thesis.dir==='LONG' ? liqCoherencia.domDownPct.toFixed(0)+'% del volumen está ABAJO del precio en una tesis LONG' : liqCoherencia.domUpPct.toFixed(0)+'% del volumen está ARRIBA del precio en una tesis SHORT'}. El precio tiende a ir hacia donde está la concentración de volumen. Se exige BOS o Bear/Bull Trap para confirmar contra esa lectura.`);
          stillWatching.push(thesis);
          continue;
        }
      }

      // Filtro macro suave (Fear & Greed): F&G<30 (no solo <25) ya se considera zona de miedo relevante para exigir más evidencia.
      const fng = await fetchFearGreedIndex().catch(()=>null);
      const macroAdverso = fng!=null && ((thesis.dir==='LONG' && fng<30) || (thesis.dir==='SHORT' && fng>75));
      // Válvula de escape: si el Fear&Greed se queda extremo por mucho tiempo seguido (pasó en la
      // práctica — 2 días seguidos sin que abriera ninguna operación, con decenas de tesis atascadas
      // acá mismo hasta expirar a las 18hs sin nunca confirmar), este filtro puede bloquear TODO
      // indefinidamente. Después de 8 horas atascada específicamente por este motivo, se libera y se
      // deja confirmar con la confluencia normal — 8hs ya le dieron una chance real de mostrar un
      // BOS o Bear/Bull Trap; seguir esperando después de eso es más probable que mate la tesis por
      // expiración (a las 18hs) que protegerla de algo.
      if(macroAdverso && !bosAFavor && !bearTrapConfirmacion && !sfpConfirmacion && !escapeValvulaTiempo){
        journal(thesis, `Todavía esperando confirmación (Fear&Greed en ${fng}, contexto adverso para ${thesis.dir} — se exige BOS claro o un Bear/Bull Trap confirmado, no alcanza con confluencia sola en este contexto).`);
        stillWatching.push(thesis);
        continue;
      }
      if(macroAdverso && escapeValvulaTiempo && !bosAFavor && !bearTrapConfirmacion && !sfpConfirmacion){
        journal(thesis, `Fear&Greed sigue en ${fng} (adverso), pero ya lleva ${horasEsperando.toFixed(1)}hs esperando un BOS o Bear/Bull Trap que no llegó — se libera el filtro y se deja confirmar con la confluencia normal, para no dejar que expire sin oportunidad.`);
      }

      // Filtro de "crowding" (funding + Open Interest juntos) — el hueco que encontramos: ya
      // traíamos este dato, pero solo se usaba para el texto del mensaje, nunca para decidir nada.
      // Basado en el paper del BIS (Banco de Pagos Internacionales, WP 1087): un funding alto Y el
      // Open Interest subiendo AL MISMO TIEMPO significa que hay longs (o shorts) muy apalancados y
      // amontonados — ahí es donde el mercado suele "purgar" con una liquidación en cadena. Si vamos
      // A FAVOR de esa masa (ej: LONG cuando ya está todo el mundo en largo), pedimos más evidencia,
      // igual que con Fear&Greed. Si vamos EN CONTRA (ej: SHORT justo ahí), no se bloquea — el
      // apretón jugaría a favor nuestro.
      // Aviso honesto (de la investigación): esta ventaja se sabe que se "gasta" con el tiempo —
      // no es una regla fija para siempre, hay que vigilar si sigue aportando con el correr de los meses.
      const lastFunding = fundingTrendData?.values?.at(-1);
      const oiSubiendo = oiTrendData?.trend === 'RISING';
      // Umbrales recalibrados (antes: >0.03% / <-0.02%) — se comprobó con datos reales de octubre
      // 2025 (93 registros, mes completo) que el funding NUNCA llegó a esos niveles ni una sola vez,
      // ni siquiera durante el evento de liquidaciones más grande del año — el filtro estaba dormido
      // todo el tiempo. Los nuevos umbrales salen de la distribución real de ese mes (percentil ~90
      // del lado positivo, percentil ~95 del lado negativo), no de un número inventado — capturan
      // el funding realmente extremo de hoy, no el de un mercado de 2021-2022 que ya no existe así.
      const longsAmontonados = lastFunding!=null && lastFunding > 0.008 && oiSubiendo;
      const shortsAmontonados = lastFunding!=null && lastFunding < -0.005 && oiSubiendo;
      const crowdingEnContra = (thesis.dir==='LONG' && longsAmontonados) || (thesis.dir==='SHORT' && shortsAmontonados);
      if(crowdingEnContra && !bosAFavor && !bearTrapConfirmacion && !sfpConfirmacion && !escapeValvulaTiempo){
        journal(thesis, `Todavía esperando confirmación: funding en ${lastFunding.toFixed(3)}% con Open Interest subiendo — ${thesis.dir==='LONG'?'longs':'shorts'} muy amontonados y apalancados, riesgo de que el mercado los purgue con una liquidación en cadena — se exige BOS claro o un Bear/Bull Trap confirmado, no alcanza con confluencia sola en este contexto.`);
        stillWatching.push(thesis);
        continue;
      }

      // Filtro macro AMPLIADO: antes no solo miraba FOMC — ahora también NFP (empleo, primer viernes
      // del mes) y peticiones de desempleo semanales (todos los jueves), que son los otros datos de
      // EE.UU. que más mueven el mercado. Antes de cualquiera de estos eventos no hay análisis técnico
      // que valga (son eventos binarios) — se pausa por completo. Después, se exige más evidencia,
      // igual que con Fear&Greed, porque el mercado puede estar reaccionando de forma errática todavía.
      const fomc = getHighImpactMacroWindow(2);
      if(fomc.isNear && fomc.hoursUntil>0){
        journal(thesis, `Pausado: ${fomc.kind} en ${fomc.hoursUntil.toFixed(1)}hs. No tiene sentido confirmar una entrada técnica justo antes de un evento binario que puede mover todo el mercado de golpe.`);
        stillWatching.push(thesis);
        continue;
      }
      if(fomc.isNear && fomc.hoursUntil<=0 && !bosAFavor && !bearTrapConfirmacion && !sfpConfirmacion && !escapeValvulaTiempo){
        journal(thesis, `Todavía esperando confirmación (${fomc.kind} fue hace ${Math.abs(fomc.hoursUntil).toFixed(1)}hs — se exige BOS claro o un Bear/Bull Trap confirmado hasta que el mercado se asiente).`);
        stillWatching.push(thesis);
        continue;
      }

      if(frenadoHoyPorRacha(acc)){
        journal(thesis, `Se frena por hoy: 3 pérdidas seguidas ya en el día. No se confirma nada más hasta mañana, para no seguir operando en un momento donde algo está afectando varias operaciones seguidas.`);
        stillWatching.push(thesis);
        continue;
      }
      // Diagnóstico: qué camino confirmó (o cuáles faltaron). Sin esto no hay forma de saber
      // cuál de los 12 caminos está haciendo el trabajo real y cuál nunca se activa.
      const _caminos = {
        BOS: bosAFavor, Confianza: confianzaSubio, Confluencia: confluenceAFavor,
        Trap: bearTrapConfirmacion, Pullback: pullbackConfirmacion, ImanLiq: liquidityMagnetConfirmacion,
        Patron: patronCompletoConfirmacion, MACDtemprano: macdEarlyAFavor, SFP: sfpConfirmacion,
        EMA50short: ema50ShortConfirmacion, GatilloStoch: gatilloEstocastico,
        Fibonacci: fibConLiquidez, EntradaZona: entradaEnZona,
      };
      const _activos = Object.entries(_caminos).filter(([,v])=>v).map(([k])=>k);
      console.log(`  [${thesis.symbol}] alineado:${alineado?'✅':'❌'} | caminos: ${_activos.length? _activos.join(', ') : 'ninguno'}`);

      if(alineado && (bosAFavor || confianzaSubio || confluenceAFavor || bearTrapConfirmacion || pullbackConfirmacion || liquidityMagnetConfirmacion || patronCompletoConfirmacion || macdEarlyAFavor || sfpConfirmacion || ema50ShortConfirmacion || gatilloEstocastico || fibConLiquidez || entradaEnZona)){
        // Las monedas de cap chico llevan el tag ' (cap chico)' — se les aplica stop ancho (10-15%)
        // y apalancamiento fijo 5x, porque se mueven mucho más que las grandes y un stop de 1-2%
        // lo toca el ruido normal antes de que la idea tenga chance.
        const esCapChico = (thesis.tag||'').includes('cap chico');
        const setup = buildSetup(data15, result15, 'balanced', data4h, esCapChico);
        const entryPrice = result15.metrics.price; // mismo precio que usó buildSetup para calcular stop/TP, evita descalces

        // VALIDACIÓN CRÍTICA (encontrada analizando una operación real de ZEST que perdió sí o sí):
        // buildSetup calcula los niveles según la dirección que ve el análisis de 15m, pero la tesis
        // tiene su dirección fijada desde el análisis de 4h. Si las dos no coinciden, los niveles
        // salen INVERTIDOS — un LONG con el stop arriba y el TP abajo, condenado a perder pase lo
        // que pase. Acá se chequea que cada nivel esté del lado correcto antes de abrir nada.
        const nivelesCoherentes = thesis.dir==='LONG'
          ? (setup.stop < entryPrice && setup.t1 > entryPrice && setup.t2 > setup.t1)
          : (setup.stop > entryPrice && setup.t1 < entryPrice && setup.t2 < setup.t1);
        if(!nivelesCoherentes){
          journal(thesis, `Confirmación descartada: los niveles calculados no son coherentes con la dirección ${thesis.dir} (entrada $${fmtPrecio(entryPrice)}, stop $${fmtPrecio(setup.stop)}, TP1 $${fmtPrecio(setup.t1)}). Probablemente el análisis de 15m cambió de dirección respecto a la tesis de 4h — se descarta en vez de abrir una operación con stop y objetivo invertidos.`);
          stillWatching.push(thesis);
          continue;
        }

        // Stop demasiado pegado al precio: si está a menos de 0.15% de la entrada, cualquier
        // movimiento normal del mercado lo toca al instante (ZEST tenía el stop a 0.04% — imposible
        // de sostener). Se exige una distancia mínima realista.
        const distanciaStopPct = Math.abs(entryPrice-setup.stop)/entryPrice*100;
        if(distanciaStopPct < 0.15){
          journal(thesis, `Confirmación descartada: el stop quedó a solo ${distanciaStopPct.toFixed(3)}% del precio de entrada — demasiado pegado, cualquier movimiento normal lo tocaría al instante. Se sigue observando.`);
          stillWatching.push(thesis);
          continue;
        }

        const patternQuality = (bosAFavor || bearTrapConfirmacion || liquidityMagnetConfirmacion || patronCompletoConfirmacion) ? 'high' : 'normal';
        const {risk: riskPct, reason} = computeDynamicRisk(acc, result15.confidence, patternQuality, thesis.dir);
        const riskAmount = acc.capital * riskPct;
        const distance = Math.abs(entryPrice - setup.stop);
        if(distance<=0){ stillWatching.push(thesis); continue; }
        const rrToTp1 = Math.abs(setup.t1-entryPrice)/distance;
        // En cap chico el TP1 usa un múltiplo más chico (0,6R) para que sea alcanzable con el stop
        // ancho, así que el mínimo exigido baja a 0,5:1. La ganancia real viene de TP2 y TP3, que
        // sí conservan buena relación — TP1 acá cumple la función de asegurar parte de la posición.
        // ═══ R:R MÍNIMO REAL ═══
        // Antes cap chico exigía apenas 0,5:1 — o sea que se aceptaba arriesgar el doble de lo que
        // se buscaba. Eso venía del stop fijo del 10%, que obligaba a bajar el umbral para que algo
        // pasara. Con el stop ahora definido por la estructura, se puede exigir 1:1 de verdad.
        // Una señal con score 8 pero R:R de 0,6 sigue siendo una mala operación.
        const rrMinimo = esCapChico ? 1.0 : 1.5;

        // Stop demasiado ancho: si para que la tesis no quede invalidada hace falta arriesgar más
        // del 15%, la moneda directamente no entra. No se fuerza el stop a 15% "porque sí".
        const distStopPct = Math.abs(entryPrice - setup.stop)/entryPrice*100;
        if(distStopPct > 15){
          journal(thesis, `Confirmación descartada: para que la idea no quede invalidada haría falta un stop a ${distStopPct.toFixed(1)}% del precio. Más del 15% no entra — no se fuerza el stop a un número arbitrario, se descarta la operación.`);
          stillWatching.push(thesis);
          continue;
        }
        if(rrToTp1 < rrMinimo){
          journal(thesis, `Confirmación técnica presente pero R:R a TP1 es solo ${rrToTp1.toFixed(2)}:1 (mínimo exigido ${rrMinimo}:1). Se sigue observando en vez de forzar una entrada con mala relación riesgo/beneficio.`);
          stillWatching.push(thesis);
          continue;
        }
        // ═══ TP APUNTANDO A LA LIQUIDEZ REAL ═══
        // Los TP por múltiplos de R son un número matemático, no un lugar donde el precio realmente
        // vaya. La liquidez sí es un destino real: ahí están las órdenes que atraen al precio.
        // Se busca el nivel de liquidez más importante en la dirección de la operación y se usa
        // como objetivo, siempre que quede más cerca que el TP calculado (nunca más lejos).
        const liqObjetivo = detectLiquidezPorHorizonte(data15.candles);
        if(liqObjetivo){
          const candidatosTP = thesis.dir==='LONG'
            ? [liqObjetivo.cercanaArriba, liqObjetivo.lejanaArriba].filter(l => l && l.precio > entryPrice)
            : [liqObjetivo.cercanaAbajo, liqObjetivo.lejanaAbajo].filter(l => l && l.precio < entryPrice);
          if(candidatosTP.length){
            // El más importante = el que más toques tiene (más liquidez acumulada ahí)
            const objetivo = candidatosTP.reduce((a,b) => (b.toques||0) > (a.toques||0) ? b : a);
            const masCercaQueTP2 = thesis.dir==='LONG'
              ? (objetivo.precio < setup.t2 && objetivo.precio > setup.t1)
              : (objetivo.precio > setup.t2 && objetivo.precio < setup.t1);
            if(masCercaQueTP2){
              journal(thesis, `TP2 ajustado a $${fmtPrecio(objetivo.precio)}: ahí hay liquidez acumulada (${objetivo.toques} toques previos), que es un objetivo real hacia donde el precio tiende a ir — más realista que el múltiplo de R calculado.`);
              setup.t2 = objetivo.precio;
            }
          }
        }

        const units = riskAmount / distance;

        // Filtro de "caza de liquidez": si justo arriba (para un LONG) o abajo (para un SHORT) hay
        // una concentración de liquidez mucho más grande y MUY cerca del precio de entrada, lo más
        // probable es que el precio solo esté yendo a buscar esa liquidez (barrer stops) antes de
        // girar — no confirmamos justo antes de esa zona, aunque el resto de la señal se vea bien.
        const liqProfilePre = computeLiquidityProfile(data15.candles, entryPrice);
        const nearestPOC = thesis.dir==='LONG' ? liqProfilePre.pocAbove : liqProfilePre.pocBelow;
        const domDiff = thesis.dir==='LONG' ? (liqProfilePre.domUpPct-liqProfilePre.domDownPct) : (liqProfilePre.domDownPct-liqProfilePre.domUpPct);
        const pocMuyCerca = nearestPOC && Math.abs(nearestPOC.price-entryPrice)/entryPrice < 0.02;
        if(pocMuyCerca && domDiff > 15){
          journal(thesis, `Todavía esperando confirmación: hay una concentración fuerte de liquidez muy cerca (~$${fmtPrecio(nearestPOC.price)}, ${thesis.dir==='LONG'?'Dom. Arriba':'Dom. Abajo'} ${(thesis.dir==='LONG'?liqProfilePre.domUpPct:liqProfilePre.domDownPct).toFixed(0)}%) — parece más una caza de liquidez que una entrada real, se espera a que la barra o se aleje.`);
          stillWatching.push(thesis);
          continue;
        }

        // Ajuste de TP1 por barrera de liquidez (encontrado en la operación real de OPEN): el bot
        // reportaba "hay liquidez a $0.195053, el precio ya la tocó 3 veces sin romperla" y ponía el
        // TP1 en $0.198682, o sea DETRÁS de esa barrera. Para llegar al objetivo el precio tenía que
        // atravesar el nivel que ya lo había rechazado 3 veces. Si hay una barrera confirmada (2+
        // toques) entre la entrada y el TP1, el objetivo se mueve justo antes de ella.
        const barrera = thesis.dir==='LONG' ? result15.structure?.eqHighs : result15.structure?.eqLows;
        const toquesBarrera = thesis.dir==='LONG' ? (result15.structure?.eqHighsCount||0) : (result15.structure?.eqLowsCount||0);
        if(barrera!=null && toquesBarrera >= 2){
          const barreraEnElCamino = thesis.dir==='LONG'
            ? (barrera > entryPrice && barrera < setup.t1)
            : (barrera < entryPrice && barrera > setup.t1);
          if(barreraEnElCamino){
            const margen = thesis.dir==='LONG' ? 0.998 : 1.002; // apenas antes del nivel
            const tp1Ajustado = barrera * margen;
            const rrAjustado = Math.abs(tp1Ajustado-entryPrice)/distance;
            if(rrAjustado >= 1.0){
              journal(thesis, `TP1 ajustado de $${fmtPrecio(setup.t1)} a $${fmtPrecio(tp1Ajustado)}: hay una barrera de liquidez en $${fmtPrecio(barrera)} (${toquesBarrera} toques previos sin romper) en el camino. Es más realista tomar ganancia antes de ese nivel que esperar que lo atraviese.`);
              setup.t1 = tp1Ajustado;
            } else {
              journal(thesis, `Confirmación descartada: el TP1 quedaría detrás de una barrera de liquidez ($${fmtPrecio(barrera)}, ${toquesBarrera} toques) y ajustarlo antes de esa barrera daría un R:R de solo ${rrAjustado.toFixed(2)}:1. No vale la pena la operación.`);
              stillWatching.push(thesis);
              continue;
            }
          }
        }

        // Filtro de CVD (flujo de compra/venta aproximado): si vamos a COMPRAR pero el CVD muestra
        // divergencia bajista (el precio sube sin volumen comprador real detrás), o vamos a VENDER
        // pero el CVD muestra divergencia alcista, es señal de ruptura débil — no confirmamos.
        const cvdEnContra = thesis.dir==='LONG' ? result15.cvd?.bearishDivergence : result15.cvd?.bullishDivergence;
        if(cvdEnContra){
          journal(thesis, `Todavía esperando confirmación: el CVD (flujo de compra/venta aproximado) muestra que el movimiento actual no tiene volumen real detrás — parece una ruptura débil, se espera a que se confirme con volumen de verdad.`);
          stillWatching.push(thesis);
          continue;
        }

        // ═══ DIVERGENCIAS DE FLUJO (CVD real + OI + funding) ═══
        // Si 2+ puntos de fuerza apuntan al lado contrario de la tesis, no se entra todavía.
        const divFlujo = (()=>{ try{
          return divergenciasFlujo(data15.candles, { oiValues: oiTrendData?.values || null, funding: data15.funding });
        }catch(e){ registrarFallo(`null#div`, e); return null; } })();
        try{ // derivados gratis (Bybit/OKX/Coinbase/Deribit): suman evidencia, nunca rompen el flujo
          const dl = await fetchDerivadosLibres(thesis.symbol || thesis.sym || thesis.token);
          const extra = lecturaDerivados(dl, data15.candles.at(-1)?.c);
          if(extra.length && divFlujo){ divFlujo.items.push(...extra); thesis.derivados = extra.map(i=>i.titulo); }
        }catch(e){ registrarFallo(`null#deriv`, e); }
        if(divFlujo?.items?.length){
          const ptsContra = divFlujo.items.filter(i=>i.lado!==thesis.dir).reduce((a,i)=>a+i.fuerza,0);
          if(ptsContra >= 2){
            journal(thesis, `Todavía esperando: divergencia de flujo en contra (${divFlujo.items.filter(i=>i.lado!==thesis.dir).map(i=>i.titulo).join(' + ')}).`);
            stillWatching.push(thesis);
            continue;
          }
        }

        // ═══ LA DECISIÓN DEL MOTOR MANDA ═══
        // Con 40 operaciones cerradas, las 14 que entraron con decisión "ESPERAR" ganaron 14,3%
        // contra 42,5% del total. La decisión se calculaba recién al armar el mensaje, cuando la
        // posición ya estaba abierta, así que no frenaba nada. Ahora se calcula ANTES de entrar.
        // Si el cálculo falla por cualquier motivo, NO bloquea (falla abierta): nunca frena por error.
        // Se apaga con BLOQUEAR_ENTRADA_SI_ESPERAR = false.
        if(BLOQUEAR_ENTRADA_SI_ESPERAR){
          const pre = await (async()=>{ try{
            const libroPre = await fetchLibroOrdenes(thesis.symbol, data15.source==='Bitunix'?'Bitunix':'Binance').catch(()=>null);
            const liqPre = lecturaDeLiquidez(data15.candles, result15.structure, thesis.dir, data4h?.candles);
            const flujoPre = calcularPresionFlujo(data15.candles, 24);
            const pasosPre = analizarPorPasos({ result: result15, candles: data15.candles, macro, btcRef: btcReference,
              marketContext: marketContext15, liquidez: liqPre, libro: libroPre, flujo: flujoPre,
              derivados: data15.derivados, estructura: result15.structure, atrPct: result15.metrics?.atrPct });
            return decidirQueHacer({
              sintesis: { direccion: thesis.dir }, result: result15, setup, liquidez: liqPre, libro: libroPre,
              compresion: detectTrianguloCompresion(data15.candles), cinta: calidadTendenciaCinta(data15.candles),
              calendario: calendarioMacro(), flujo: flujoPre, pasos: pasosPre,
              obstaculos: mapaObstaculos(data15.candles, entryPrice, { libro: libroPre }),
              divergencias: divFlujo,
              posicionesAbiertas: (acc.theses || []).filter(t => t.entry).length, maxPosiciones: 30,
              calidadDatos: result15.dataQuality?.score ?? null,
            });
          }catch(e){ registrarFallo('null#gate', e); return null; } })();
          state.gateDecision = state.gateDecision || { bloqueadas: 0, pasaron: 0, porMotivo: {} };
          if(pre && (pre.accion === 'ESPERAR' || pre.accion === 'DESCARTAR')){
            state.gateDecision.bloqueadas++;
            const motivo = (pre.esperas?.[0]?.motivo || pre.bloqueos?.[0]?.motivo || pre.accion).slice(0, 70);
            state.gateDecision.porMotivo[motivo] = (state.gateDecision.porMotivo[motivo] || 0) + 1;
            journal(thesis, `Entrada frenada por la decisión del motor (${pre.accion}): ${motivo}.`);
            stillWatching.push(thesis);
            continue;
          }
          if(pre) state.gateDecision.pasaron++;
        }

        // Comité con pesos automáticos: cada Dios ya tiene su historial real de aciertos guardado
        // (computeGodPerformance). PERO solo lo usamos como filtro una vez que un Dios tiene AL MENOS
        // 15 votos de muestra — con menos que eso, actuar sobre el número sería repetir el mismo
        // error que ya identificamos (sacar conclusiones de una muestra chica). Hoy (con 1-6 votos
        // por Dios) esto todavía no hace nada — se activa solo cuando la evidencia real alcanza.
        const MIN_VOTOS_PARA_CONFIAR = 15;
        const godPerf = computeGodPerformance(acc.closedTrades);
        const godsAFavor = (result15.committee||[]).filter(g=>g.vote===thesis.dir);
        const godsMaduros = godsAFavor.map(g=>godPerf.find(p=>p.name===g.name)).filter(p=>p && p.agreedTotal>=MIN_VOTOS_PARA_CONFIAR);
        // Válvula de escape (12hs, más conservadora que la de F&G porque acá la protección se basa
        // en evidencia real, no solo cautela): sin esto, si un Dios central (Tendencia, Macro) tiene
        // mal historial, este filtro bloquea toda entrada nueva que dependa de él — y como nunca se
        // generan operaciones nuevas, el historial nunca puede recalcularse ni mejorar. Es una trampa
        // lógica cerrada sobre sí misma. Después de 12hs se libera UNA vez para permitir que la
        // cuenta genere un dato fresco y el promedio pueda moverse de nuevo.
        const escapeValvulaGods = horasEsperando >= 12;
        if(godsMaduros.length>0 && !escapeValvulaGods){
          const avgWinRate = godsMaduros.reduce((s,g)=>s+g.winRate,0)/godsMaduros.length;
          if(avgWinRate < 30){
            journal(thesis, `Todavía esperando confirmación: los Dioses que votan a favor de esta entrada (${godsMaduros.map(g=>g.name).join(', ')}) tienen un historial real flojo (${avgWinRate.toFixed(0)}% de aciertos con ${godsMaduros.reduce((s,g)=>s+g.agreedTotal,0)} votos acumulados) — se pausa esta entrada hasta que mejore ese historial o aparezca otra confirmación más fuerte.`);
            stillWatching.push(thesis);
            continue;
          }
        } else if(godsMaduros.length>0 && escapeValvulaGods){
          const avgWinRate = godsMaduros.reduce((s,g)=>s+g.winRate,0)/godsMaduros.length;
          if(avgWinRate < 30) journal(thesis, `Los Dioses a favor (${godsMaduros.map(g=>g.name).join(', ')}) siguen con historial flojo (${avgWinRate.toFixed(0)}%), pero ya lleva ${horasEsperando.toFixed(1)}hs esperando — se libera una vez para que la cuenta genere un dato fresco y el promedio pueda recalcularse.`);
        }

        thesis.status = 'ACTIVE';
        // Datos que necesita la Biblioteca de tesis para poder filtrar y comparar después.
        // ═══ REGISTRO COMPLETO PARA MEDIR DESPUÉS ═══
        // Se guarda TODO lo que influyó en esta decisión, para poder responder más adelante
        // preguntas como "¿el score 8+ acierta más que el 7.6?" o "¿cuánto aporta cada Dios?".
        // Sin este registro, cualquier ajuste de pesos sería adivinar de nuevo.
        thesis.score15m = +Math.max(result15.longScore, result15.shortScore).toFixed(1);

        thesis.score = thesis.score4h ?? thesis.score15m; // el score 'oficial' es el que creó la tesis
        thesis.confianza = result15.confidence;
        thesis.dataQuality = result15.dataQuality?.score ?? null;
        thesis.marketPhase = detectMarketPhase(data15.candles)?.fase ?? null;
        // Qué caminos confirmaron la entrada. Se declara ACÁ, antes del primer uso: estaba
        // declarado ~180 líneas más abajo y el hito de confirmación lo usaba antes, lo que
        // lanzaba "Cannot access 'setupsActivos' before initialization" y tiraba abajo toda la
        // confirmación de esa moneda. Mismo tipo de error que tuvo priceNow.
        const setupsActivos = [
          bosAFavor && 'BOS', confluenceAFavor && 'Confluencia', bearTrapConfirmacion && 'Bear/Bull Trap',
          pullbackConfirmacion && 'Pullback', liquidityMagnetConfirmacion && 'Imán de liquidez',
          patronCompletoConfirmacion && 'Patrón completo', gatilloEstocastico && 'Gatillo Estocástico',
          fibConLiquidez && 'Fibonacci', entradaEnZona && 'Entrada en zona', macdEarlyAFavor && 'MACD temprano',
        ].filter(Boolean).join(' + ') || 'Confluencia general';

        thesis.registro = {
          // Los 6 componentes con su aporte real al score
          componentes: (result15.explainEngine?.componentes||[]).map(cp=>({ n:cp.nombre, aporte:cp.aporte, senal:cp.senal })),
          ajusteCalidad: result15.explainEngine?.ajusteCalidad?.efectoEnScore ?? null,
          // Contexto
          estocastico: result15.metrics?.lastStochK ?? null,
          rsi: result15.metrics?.lastRSI ?? null,
          adx: (()=>{ try{ return adx(data15.candles); }catch(e){ registrarFallo(`null#8`, e); return null; } })(),
          divergencia: result15.metrics?.divergencia?.tipo ?? null,
          triangulo: result15.metrics?.triangulo?.tipo ?? null,
          // Liquidez: si estaba a favor o en contra
          liquidezAFavor: (()=>{ try{
            const l = detectLiquidezPorHorizonte(data15.candles); if(!l) return null;
            const a = l.cercanaArriba, b = l.cercanaAbajo;
            if(!a || !b) return null;
            const fuerte = a.toques > b.toques ? 'arriba' : b.toques > a.toques ? 'abajo' : 'pareja';
            if(fuerte==='pareja') return 'pareja';
            return (thesis.dir==='LONG' && fuerte==='arriba') || (thesis.dir==='SHORT' && fuerte==='abajo') ? 'a favor' : 'en contra';
          }catch(e){ registrarFallo(`null#9`, e); return null; } })(),
          fuerzaVolumen: (()=>{ try{ const f = computeVolumeProbability(data15.candles,20); return f ? +f.probUp.toFixed(0) : null; }catch(e){ registrarFallo(`null#10`, e); return null; } })(),
          // Caminos que confirmaron
          caminos: setupsActivos,
          // Cuánto tardó desde la detección
          horasHastaConfirmar: +((Date.now()-thesis.detectedAt)/3600000).toFixed(1),
          // Si entró por válvula de escape (importante: son entradas de menor calidad)
          porValvulaEscape: horasEsperando >= 8,
          // ═══ DATOS DE GESTIÓN — para saber si 1R/1.6R/2.5R son los múltiplos correctos ═══
          // Sin esto no se puede responder: ¿las monedas chicas necesitan 3-9% de stop o 10-15%?
          // ¿los movimientos llegan a 2.5R o se quedan en 1.4R? Hoy esos números son una hipótesis.
          gestion: (()=>{
            const riesgo = Math.abs(entryPrice - setup.stop);
            if(riesgo <= 0) return null;
            return {
              stopPct: +(riesgo/entryPrice*100).toFixed(2),
              rTp1: +(Math.abs(setup.t1-entryPrice)/riesgo).toFixed(2),
              rTp2: +(Math.abs(setup.t2-entryPrice)/riesgo).toFixed(2),
              rTp3: +(Math.abs(setup.t3-entryPrice)/riesgo).toFixed(2),
              atrPct: result15.metrics?.lastATR!=null ? +(result15.metrics.lastATR/entryPrice*100).toFixed(2) : null,
              // Si el stop salió de un nivel estructural o del cálculo por ATR
              stopEstructural: setup.stopEstructural ?? null,
            };
          })(),
          // MFE/MAE: hasta dónde llegó a favor y en contra antes de cerrar. Se van actualizando
          // mientras la operación está abierta (en la fase de gestión).
          mfe: 0, mae: 0,
          // Señales estructurales que le dimos peso al score SIN medirlas. Registrarlas es la
          // única forma de saber después si aportan o si les dimos influencia por intuición.
          ifvg: (()=>{ try{ const l = detectIFVG(data15.candles); return l?.length ? l[0].rolNuevo : null; }catch(e){ registrarFallo(`null#11`, e); return null; } })(),
          imbalance: (()=>{ try{
            const fv = result15.structure?.fvgs || [];
            if(!fv.length) return null;
            const dentro = fv.find(g => entryPrice >= g.bottom*0.998 && entryPrice <= g.top*1.002);
            return dentro ? `dentro de imbalance ${dentro.type}` : `imbalance ${fv[0].type} cerca`;
          }catch(e){ registrarFallo(`null#12`, e); return null; } })(),
          rupturaTriangulo: (()=>{ try{
            const tri = detectTrianguloCompresion(data15.candles);
            if(!tri) return null;
            const rup = analizarRupturaCompresion(data15.candles, tri);
            return rup ? `${tri.tipo}/${rup.sesgo}` : tri.tipo;
          }catch(e){ registrarFallo(`null#13`, e); return null; } })(),
          // Qué dioses votaron a favor en el momento de entrar
          // Presión on-chain: se guarda como EVIDENCIA, no suma al score. Dentro de unas semanas
          // el Research Center va a poder decir si realmente predice algo.
          onChain: await (async()=>{ try{
            const oc = await fetchOnChainPressureCached(data15.contract, data15.network, thesis.dir);
            return oc ? { presion:oc.presion, direccion:oc.direccion, fuerza:oc.fuerza, acompana:oc.acompana } : null;
          }catch(e){ registrarFallo(`null#14`, e); return null; } })(),
          apalancamiento: await (async()=>{ try{
            const r = await fetchRatiosApalancamiento(thesis.symbol, data15.marketCap, data15.vol24hSpot);
            return r ? { oiSobreMcap:r.oiSobreMcap, futSobreSpot:r.futSobreSpot,
                         lsGlobal:r.lsGlobal, lsGrandes:r.lsPosicionesTop,
                         divergencia: r.divergencia ? r.divergencia.grandes : null } : null;
          }catch(e){ registrarFallo(`null#15`, e); return null; } })(),
          // Libro de órdenes y flujo real, para medir después si predicen algo
          libro: await (async()=>{ try{
            const l = await fetchLibroOrdenes(thesis.symbol, data15.source==='Bitunix'?'Bitunix':'Binance');
            return l ? { sesgo:l.sesgo, desbalance:l.desbalance, spreadPct:l.spreadPct, muros:l.muros.length } : null;
          }catch(e){ registrarFallo(`null#16`, e); return null; } })(),
          flujoOrdenes: (()=>{ try{
            const f = calcularPresionFlujo(data15.candles, 24);
            return f ? { pctComprador:f.pctComprador, sesgo:f.sesgo, cambio:f.cambio } : null;
          }catch(e){ registrarFallo(`null#17`, e); return null; } })(),
          // Wallet Intelligence: evidencia para medir después si predice algo
          wallets: await (async()=>{ try{
            const tr = await fetchTransferenciasTokenCached(data15.contract, data15.network, 24);
            if(!tr?.length) return null;
            const a = analizarTransferencias(tr.map(t=>({...t, valueUsd:t.cantidad*(data15.price||0)})), redFinal,
              // El umbral se escala al tamaño de la moneda: $5.000 fijos dejaban fuera casi
              // todos los movimientos reales de las monedas chicas, que son las que operás.
              { minUsd: umbralWallet(data15.marketCap) });
            const ev = construirEvidenciaOnChain(a, thesis.dir);
            return ev ? { direccion:ev.direccion, confianza:ev.confianza, acompana:ev.acompana,
                          entradaUsd:ev.entradaUsd, salidaUsd:ev.salidaUsd, walletsNuevas:ev.walletsNuevas } : null;
          }catch(e){ registrarFallo(`null#18`, e); return null; } })(),
          actividadAnomala: (()=>{ try{
            const a = detectActividadAnomala(data15.candles, { funding: data15.funding!=null?data15.funding*100:null });
            return a?.hayAlgo ? { nivel:a.nivel, puntaje:a.puntaje, tipos:a.señales.map(s=>s.tipo) } : null;
          }catch(e){ registrarFallo(`null#19`, e); return null; } })(),
          diosesAFavor: (result15.committee||[]).filter(g=>g.vote===thesis.dir).map(g=>g.name.replace(/^[^\s]+\s/,'')),
          // Cómo venían las operaciones parecidas ANTES de abrir esta (para comparar después)
          parecidasAlEntrar: (()=>{ try{
            const p = buscarTesisParecidas(acc.closedTrades||[], { dir: thesis.dir, tipoSetup: setupsActivos, score: thesis.score4h, tag: thesis.tag||'', symbol: thesis.symbol });
            return p?.encontradas ? { cantidad: p.encontradas, winRate: p.winRate } : null;
          }catch(e){ registrarFallo(`null#20`, e); return null; } })(),
        };
        hito(thesis, '🟢 Confirmada', `por ${setupsActivos || 'confluencia'}`);
        hito(thesis, '🚀 Entrada', `$${fmtPrecio(entryPrice)}`);
        thesis.entry = entryPrice; thesis.stop = setup.stop; thesis.tp1 = setup.t1; thesis.tp2 = setup.t2; thesis.tp3 = setup.t3; thesis.units = units; thesis.originalUnits = units;
        thesis.riskPct = riskPct; thesis.confirmedAt = Date.now(); thesis.partialTaken = false;
        // ═══ ESTADO ORIGINAL — NUNCA CAMBIA ═══
        // thesis.stop es MUTABLE: pasa a breakeven cuando se alcanza TP1. Por eso hace falta
        // guardar aparte el stop original y el riesgo original.
        // Sin esto, al auditar una operación cerrada se comparaba el mínimo de TODA la operación
        // contra el stop FINAL (el breakeven), y un retroceso anterior a TP1 aparecía como
        // "tocó el breakeven" aunque en ese momento el stop estuviera mucho más abajo.
        thesis.originalStop = setup.stop;
        thesis.originalRisk = Math.abs(entryPrice - setup.stop);
        thesis.entryAt = Date.now();
        // Historial de stops: cada tramo con el stop que estaba REALMENTE activo en ese momento
        thesis.stopHistory = [{ tipo:'ORIGINAL', precio:setup.stop, desde:Date.now(), hasta:null }];
        // Tipo de setup y hora del día, para poder desglosar estadísticas después (win rate por
        // tipo de setup, por moneda, por horario) — se guarda acá y viaja solo a closedTrades
        // porque los cierres usan {...thesis}.
        thesis.tipoSetup = patronCompletoConfirmacion ? 'Patrón completo' : bosAFavor ? 'BOS' : sfpConfirmacion ? 'SFP' : bearTrapConfirmacion ? 'Bear/Bull Trap' : ema50ShortConfirmacion ? 'EMA50+Estocástico' : liquidityMagnetConfirmacion ? 'Imán de liquidez' : pullbackConfirmacion ? 'Pullback' : confluenceAFavor ? 'Confluencia' : macdEarlyAFavor ? 'MACD temprano' : 'Confianza subió';
        thesis.horaConfirmacion = new Date(thesis.confirmedAt).getUTCHours();
        thesis.committeeSnapshot = result15.committee.map(c=>({name:c.name, vote:c.vote})); // para la memoria estadística por Dios
        const motivoConfirmacion = patronCompletoConfirmacion ? `Patrón completo ${thesis.dir==='LONG'?'Acumulación + Bear Trap':'Distribución + Bull Trap'} (rango testeado ${thesis.dir==='LONG'?result15.structure.accBearTrap.testPumpCount:result15.structure.distBullTrap.testDumpCount} veces antes de la barrida)` : bosAFavor ? 'BOS a favor detectado' : sfpConfirmacion ? (thesis.dir==='LONG' ? sfp.bullishNote : sfp.bearishNote) : bearTrapConfirmacion ? `${thesis.dir==='LONG'?'Bear Trap':'Bull Trap'} barrido y rechazado (liquidez tomada en contra del mercado, a favor de la tesis)` : ema50ShortConfirmacion ? `Precio cerca de la EMA50 en 4h (zona de rebote), en tendencia bajista, con el Estocástico en 15m cruzando hacia abajo desde sobrecompra — combo probado con backtest real (profit factor 1.0-2.33 en 3 períodos)` : liquidityMagnetConfirmacion ? `Imán de liquidez multi-timeframe (${htfNote})` : pullbackConfirmacion ? `Momentum Continuation: pullback a ${nearOB?'Order Block':nearEMA20?'EMA20':'EMA50'} dentro de una tendencia ya fuerte` : confluenceAFavor ? `Score de Confluencia (${thesis.dir==='LONG'?confluence.bullConfluence:confluence.bearConfluence}/5: MACD, Stochastic, velas fuertes, volumen, ADX)` : macdEarlyAFavor ? `MACD histograma achicándose (entrada temprana), confirmado con ADX ${confluence.adxVal?.toFixed(0)} (tendencia real) y Estocástico ${confluence.lastStoch?.toFixed(0)} alineado` : `la confianza del motor subió a ${result15.confidence}%`;
        journal(thesis, `Entrada CONFIRMADA en 15m (${motivoConfirmacion}). Entrada: $${fmtPrecio(entryPrice)}, Stop: $${fmtPrecio(setup.stop)}, TP1: $${fmtPrecio(setup.t1)}, TP2: $${fmtPrecio(setup.t2)}. ${reason}.`);
        if(!acc.tradesToday) acc.tradesToday = {date: todayKey(), count:0};
        acc.tradesToday.count++;

        const analyst = buildAnalystMode(data15, result15, setup, '15m');
        const rrTp1 = (Math.abs(setup.t1-entryPrice)/distance).toFixed(1);
        const rrTp2 = (Math.abs(setup.t2-entryPrice)/distance).toFixed(1);
        // El texto tiene que coincidir con lo que hace el gestor: el stop se ejecuta cuando el
        // precio TOCA el nivel, no cuando la vela cierra. Antes decía "cierre de vela" y eso no
        // era lo que pasaba en la práctica.
        const invalidacion = `El precio toca $${fmtPrecio(setup.stop)} (el stop se ejecuta al tocar, como en el exchange).`;

        // Datos reales adicionales para el relato numerado — solo lo que realmente se puede conseguir
        // gratis (estructura, OI, funding, flujo spot/futuros, ratio Long/Short de traders grandes).
        // NO se inventan wallets, vesting, flujo OTC ni liquidaciones: esos datos no están disponibles
        // sin una API paga, y no se van a simular como si lo estuvieran.
        const spotFutFlow = await fetchSpotFuturesFlow(thesis.symbol, '15m').catch(()=>null);
        const ratio = await fetchTopTraderRatio(thesis.symbol, '15m').catch(()=>null);
        const liqProfile = liqProfilePre; // ya lo calculamos antes, para el filtro de caza de liquidez
        const st = result15.structure;
        const mt = result15.metrics;

        // Mismo relato que armaba antes en una lista numerada (1️⃣2️⃣3️⃣...), ahora conectado como
        // una historia — mismos datos, mismo respaldo real, pero contado como lo haría un analista
        // explicando su lectura en voz alta, no como una lista de chequeo mecánica.
        const dirTxt = thesis.dir==='LONG' ? 'para arriba' : 'para abajo';
        const relato = [];
        relato.push(analystSummary(result15));

        // Pico de volumen real (no interpretado) — solo se menciona si el número mismo lo justifica
        // (5x+ el promedio), describiendo el hecho tal cual es, sin inventar "por qué" pasó.
        const volSpike = detectVolumeSpike(data15.candles);
        if(volSpike){
          relato.push(`📊 Ojo con esto: la última vela tuvo ${volSpike.multiplo.toFixed(1)}x el volumen promedio de las anteriores${volSpike.precioEstable ? ', mientras el precio se mantuvo bastante estable' : ''} — un volumen así de fuera de lo común suele preceder un movimiento más marcado, aunque no se puede saber con certeza para qué lado ni por qué exactamente pasó.`);
        }

        // Liquidez cercana vs de mayor plazo: la cercana es la que el precio busca primero.
        const liqHor = detectLiquidezPorHorizonte(data15.candles);
        if(liqHor){
          const partes = [];
          const cA = liqHor.cercanaArriba, cB = liqHor.cercanaAbajo;
          if(cA) partes.push(`arriba a ${cA.distPct.toFixed(1)}% (${cA.toques} toques${cA.consumida ? ', YA BARRIDA' : ', sin barrer'})`);
          if(cB) partes.push(`abajo a ${cB.distPct.toFixed(1)}% (${cB.toques} toques${cB.consumida ? ', YA BARRIDA' : ', sin barrer'})`);
          if(partes.length){
            relato.push(`💧 Liquidez cercana: ${partes.join(' y ')}. La que todavía no fue barrida es la que el precio suele ir a buscar primero.`);
          }
          const lA = liqHor.lejanaArriba, lB = liqHor.lejanaAbajo;
          if(lA || lB){
            const pl = [];
            if(lA) pl.push(`arriba a ${lA.distPct.toFixed(1)}%`);
            if(lB) pl.push(`abajo a ${lB.distPct.toFixed(1)}%`);
            relato.push(`🌊 Después, la liquidez de mayor plazo está ${pl.join(' y ')} — ese es el objetivo más grande una vez que se consume la cercana.`);
          }
        }

        // Actividad anómala: detecta que algo raro está pasando, sin identificar quién.
        // No reemplaza a Arkham (eso es de pago) pero sí deja ver las huellas de alguien grande.
        const anomalo = detectActividadAnomala(data15.candles, {
          funding: data15.funding != null ? data15.funding*100 : null,
          oiCambioPct: marketContext15?.oiTrend === 'RISING' ? 15 : marketContext15?.oiTrend === 'FALLING' ? -15 : null,
        });
        if(anomalo?.hayAlgo){
          relato.push(`${anomalo.nivel==='MUY ALTA'?'🚨':'⚠️'} <b>Actividad inusual (${anomalo.nivel.toLowerCase()})</b>: ${anomalo.detalle}`);
        }

        // ═══ WALLET INTELLIGENCE ═══
        // Mira las transferencias individuales del token: quién manda a dónde, si es un depósito
        // real a un exchange o plata moviéndose dentro del mismo exchange (que no cuenta).
        // Solo funciona si hay clave de Alchemy configurada; si no, esta parte se saltea sola.
        // El contrato casi nunca viene con los datos: solo GeckoTerminal lo devuelve, y esa es
        // la última fuente que se prueba. Se busca aparte para que las wallets y la actividad
        // DEX funcionen aunque las velas vengan de Binance o Bitunix.
        let contratoInfo = null;
        if(!data15.contract){
          contratoInfo = await buscarContratoToken(thesis.symbol).catch(()=>null);
        }
        const contratoFinal = data15.contract || contratoInfo?.contrato || null;
        const redFinal = data15.network || contratoInfo?.red || null;

        // ═══ DIAGNÓSTICO DE WALLET INTELLIGENCE ═══
        // Sin esto no había forma de saber si el análisis de wallets estaba funcionando: si no
        // aparecía la línea, podía ser porque la moneda no aplica o porque algo estaba roto.
        // Ahora el log de GitHub Actions dice exactamente qué pasó en cada moneda.
        try{
          const est = estadoWalletIntelligence(redFinal);
          if(!est.ok) console.log(`  🐋 ${thesis.symbol}: sin análisis de wallets — ${est.motivo}`);
          else console.log(`  🐋 ${thesis.symbol}: consultando wallets en ${redFinal} (${contratoFinal.slice(0,10)}...)`);
        }catch(e){ registrarFallo(`silencioso#2`, e); }

        const wallets = await (async()=>{
          try{
            const transfers = await fetchTransferenciasTokenCached(contratoFinal, redFinal, 24);
            if(!transfers?.length){
              console.log(`  🐋 ${thesis.symbol}: Alchemy respondió pero no hubo transferencias en 24h.`);
              return null;
            }
            // Diagnóstico detallado: sin esto, "no ve nada" puede ser cualquiera de cinco cosas
            // distintas y no hay forma de saber cuál.
            const umbral = umbralWallet(data15.marketCap);
            const conValor = transfers.map(t => ({ ...t, valueUsd: t.cantidad * (data15.price||0) }));
            const superanUmbral = conValor.filter(t => t.valueUsd >= umbral).length;
            console.log(`  🐋 ${thesis.symbol}: ${transfers.length} transferencias · umbral $${umbral.toFixed(0)} (mcap $${((data15.marketCap||0)/1e6).toFixed(1)}M) · ${superanUmbral} la superan`);
            if(superanUmbral === 0){
              const mayor = Math.max(0, ...conValor.map(t => t.valueUsd || 0));
              console.log(`     La más grande fue de $${mayor.toFixed(0)}: todas quedaron por debajo del umbral.`);
            }
            // ═══ EL CASO QUE FALTABA ═══
            // "12 superan el umbral" y aun así el panel sale vacío puede significar dos cosas
            // muy distintas: que no haya nada relevante, o que el CLASIFICADOR esté fallando
            // (por ejemplo si la red no coincide con la lista de exchanges conocidos).
            // Sin este dato las dos se veían iguales y no había forma de detectar el segundo.
            if(superanUmbral > 0){
              try{
                const prueba = analizarTransferencias(conValor, redFinal, { minUsd: umbral });
                const clasificadas = prueba?.movimientos?.filter(m => m.cuenta).length || 0;
                const conExchange = prueba?.movimientos?.filter(m => /EXCHANGE/i.test(m.tipoOrigen||'') || /EXCHANGE/i.test(m.tipoDestino||'')).length || 0;
                console.log(`     ${clasificadas} clasificadas · ${conExchange} involucran un exchange conocido`);
                if(clasificadas === 0){
                  console.log(`     ⚠️ Ninguna se pudo clasificar: revisar que la red "${redFinal}" esté en la lista de direcciones conocidas.`);
                } else if(conExchange === 0){
                  console.log(`     ℹ️ Ninguna involucra un exchange conocido: son movimientos entre wallets, que no indican acumulación ni distribución.`);
                }
              }catch(e){ console.log(`     ⚠️ El clasificador falló: ${e.message}`); }
            }
            // Las cantidades vienen en tokens: se pasan a dólares con el precio actual
            const conUsd = transfers.map(t => ({ ...t, valueUsd: t.cantidad * (data15.price||0) }));
            const analisis = analizarTransferencias(conUsd, redFinal, { minUsd: umbralWallet(data15.marketCap) });

            // ═══ ALERTA POR MOVIMIENTO GRANDE ═══
            // Si una transferencia sola es enorme para el tamaño de la moneda, va con su
            // propio mensaje. No es una señal de dirección: es que algo se movió y conviene
            // saberlo.
            try{
              for(const mov of (analisis?.movimientos || []).slice(0, 3)){
                const al = alertaMovimiento(mov, {
                  marketCap: data15.marketCap, volumen24h: data15.vol24h,
                  precio24hPct: data15.change24h, simbolo: thesis.symbol,
                  red: redFinal, contrato: contratoFinal,
                });
                if(!al) continue;
                // Una alerta por transferencia, sin repetir
                const claveAl = `onchain:${mov.hash || mov.desde + mov.hacia + mov.valueUsd}`;
                if(!state.alertasOnChain) state.alertasOnChain = {};
                if(state.alertasOnChain[claveAl]) continue;
                await sendTelegram(al.texto, { permitirRepetido: true });
                state.alertasOnChain[claveAl] = Date.now();
                console.log(`  🛰 Alerta on-chain: ${thesis.symbol} ${al.tipo} ${al.pctMcap}% del mcap`);
              }
              // Limpieza: las de más de 7 días ya no hacen falta
              for(const [k, t] of Object.entries(state.alertasOnChain || {})){
                if(Date.now() - t > 7*24*3600e3) delete state.alertasOnChain[k];
              }
            }catch(e){ /* si falla la alerta, el análisis de wallets sigue igual */ }
            return construirEvidenciaOnChain(analisis, thesis.dir);
          }catch(e){ registrarFallo(`null#21`, e); return null; }
        })();
        if(wallets){
          const ic = wallets.acompana === 'acompaña' ? '🟢' : wallets.acompana === 'contradice' ? '🔴' : '⚪';
          relato.push(`${ic} <b>Wallets</b>: ${wallets.resumen} ${wallets.razones.slice(0,3).join(' · ')}.`);
        }

        // ═══ LECTURA UNIFICADA DE MERCADO ═══
        // Se calcula acá, donde ya existen anomalo/wallets/onchain, y se usa después en el mensaje.
        // Junta liquidez multi-temporalidad + libro + flujo + wallets + on-chain en un solo veredicto.
        let lecturaMercado = null, liqMultiTF = null, libroOrdenes = null, matrizGrandes = null, decisionTomada = null;
        try{
          liqMultiTF = await liquidezMultiTF(thesis.symbol, data15.candles, entryPrice,
            data15.marketCap, data15.vol24h);
          libroOrdenes = await fetchLibroOrdenes(thesis.symbol, data15.source==='Bitunix'?'Bitunix':'Binance');
        }catch(e){ /* si falla, el mensaje sale sin esta sección */ }

        // Presión on-chain: qué está pasando en los pools de DEX de verdad
        const onchain = await fetchOnChainPressureCached(contratoFinal, redFinal, thesis.dir).catch(()=>null);
        if(onchain){
          const icono = onchain.acompana === 'acompaña' ? '🟢' : onchain.acompana === 'contradice' ? '🔴' : '⚪';
          const detalles = onchain.señales.filter(s=>s.alerta || s.sesgo!=='neutro')
            .map(s=>`${s.tipo}: ${s.valor}${s.alerta?` — ${s.alerta}`:''}`).join(' · ');
          relato.push(`${icono} <b>On-chain</b>: ${onchain.resumen}${detalles?` (${detalles})`:''}`);
        }

        // Ahora sí, con anomalo/wallets/onchain ya definidos, se arma el veredicto conjunto
        try{
          // ═══ PRECIO vs POSICIONAMIENTO DE LOS GRANDES ═══
          // Cuando el precio y los traders grandes van al mismo lado hay confirmación. Cuando
          // se separan, alguien está atrapado — y normalmente no son los grandes.
          try{
            // fetch directo: scan.js no tiene fetchJSON propia (esa vive en el motor).
            const res = await fetch(`https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=${thesis.symbol}USDT&period=1h&limit=6`);
            const hist = res.ok ? await res.json() : null;
            if(Array.isArray(hist) && hist.length >= 3){
              matrizGrandes = precioVsPosicionamiento(data15.candles,
                parseFloat(hist.at(-1).longShortRatio), parseFloat(hist[0].longShortRatio), thesis.dir);
            }
          }catch(e){ matrizGrandes = null; }

          lecturaMercado = lecturaUnificada({
            dir: thesis.dir, liqMulti: liqMultiTF, libro: libroOrdenes,
            flujo: calcularPresionFlujo(data15.candles, 24),
            wallets, onchain, anomalo, precio: entryPrice,
          });
        }catch(e){ /* si falla, el mensaje sale sin esta sección */ }

        // Índice de fuerza del volumen — es la misma línea naranja que ya se dibuja en la sección
        // Liquidez de la web: mide qué porcentaje del volumen reciente vino de velas alcistas vs
        // bajistas. La línea central marca el punto medio del rango donde el precio suele reaccionar.
        const fuerzaVol = computeVolumeProbability(data15.candles, 20);
        if(fuerzaVol){
          const dominante = fuerzaVol.probUp >= fuerzaVol.probDown ? 'compradora' : 'vendedora';
          const pct = Math.max(fuerzaVol.probUp, fuerzaVol.probDown);
          const aFavor = (thesis.dir==='LONG' && fuerzaVol.probUp > fuerzaVol.probDown) || (thesis.dir==='SHORT' && fuerzaVol.probDown > fuerzaVol.probUp);
          relato.push(`⚡ Índice de fuerza: el ${pct.toFixed(0)}% del volumen reciente es de presión ${dominante}${aFavor ? ', o sea a favor de esta operación' : ', que va en contra de esta operación'}. La línea central del rango está en $${fmtPrecio(fuerzaVol.centerPrice)} — ahí es donde el precio suele reaccionar más seguido.`);
        }

        // Modo reversión / lateral: explica por qué se opera contra la tendencia aparente.
        if(result15.reversionNota) relato.push(result15.reversionNota);

        // Entrada anticipada en zona: se entra donde el precio va a reaccionar, no después.
        if(entradaEnZona && zonaNota){
          relato.push(`🎯 Entrada anticipada: ${zonaNota}. En vez de esperar la vela de confirmación (que llega cuando parte del movimiento ya pasó), se entra en la zona donde el precio debería reaccionar.`);
        }

        // Fibonacci: si la entrada salió de la zona 0,5–0,618 confirmada con liquidez, se explica.
        if(fibConLiquidez && fibNota){
          relato.push(`📐 Sobre el Fibonacci: ${fibNota}. Esa es la zona donde los retrocesos suelen frenar y el precio retoma la dirección del swing.`);
        }
        // para un LONG ya lo habría bloqueado el filtro, pero puede haber uno chico que igual conviene mencionar.
        if(unlockRisk){
          relato.push(`🔓 Dato de oferta: hay un ${unlockRisk.descripcion}.${thesis.dir==='SHORT' ? ' Eso juega a favor de esta operación — es oferta nueva entrando al mercado.' : ' Es algo a tener en cuenta, aunque no llega al umbral de riesgo alto.'}`);
        }

        // Divergencia RSI+MACD y triángulo de compresión, calculados sobre las velas de 15m que sí
        // están disponibles acá (en este punto del código no hay acceso al análisis de 4h).
        const divergencia15 = detectDivergencia(data15.candles);
        if(divergencia15){
          const aFavor = (divergencia15.tipo==='alcista' && thesis.dir==='LONG') || (divergencia15.tipo==='bajista' && thesis.dir==='SHORT');
          relato.push(`📐 Hay una divergencia ${divergencia15.tipo}: ${divergencia15.descripcion}${aFavor ? ' — y apunta a favor de esta operación' : ', que va en contra de esta operación, así que es algo a tener en cuenta'}.`);
        }
        const triangulo15 = detectTrianguloCompresion(data15.candles);
        if(triangulo15){
          const ruptura = analizarRupturaCompresion(data15.candles, triangulo15);
          relato.push(`📊 Se está formando un ${triangulo15.descripcion}.${ruptura ? ` Mirando hacia dónde puede romper: ${ruptura.resumen}` : ''}`);
        }

        // Liquidez, con más detalle: los dos lados (no solo el de la dirección de la tesis), qué tan
        // lejos está cada nivel del precio actual, y unido con el mapa de volumen (antes eran 2
        // menciones sueltas y desconectadas).
        const priceNow15 = result15.metrics.price;
        const distPct = (nivel) => Math.abs(nivel-priceNow15)/priceNow15*100;
        const liqPartes = [];
        // Se mira dónde está el nivel DE VERDAD respecto al precio. Antes se asumía que eqHighs
        // estaba siempre arriba y eqLows siempre abajo, pero si el precio ya superó ese nivel queda
        // del otro lado — y el mensaje decía "arriba" sobre un nivel que estaba abajo (pasó real en
        // LISTA y CROSS: el bot informaba liquidez "arriba, a 0,6%" cuando el número era menor que
        // la entrada). Eso confunde la lectura y hace que el nivel no se tenga en cuenta como debe.
        if(st.eqHighs){
          const estaArriba = st.eqHighs > priceNow15;
          const esObjetivo = thesis.dir==='LONG' && estaArriba;
          const rol = estaArriba
            ? (esObjetivo ? ', y es justo hacia donde apunta esta operación' : ', un nivel a tener en cuenta como resistencia en el camino')
            : ' — el precio ya lo superó, así que ahora funciona como soporte por debajo';
          liqPartes.push(`${estaArriba?'arriba':'abajo'}, a un ${distPct(st.eqHighs).toFixed(1)}% del precio actual (~$${fmtPrecio(st.eqHighs)}), hay liquidez compradora acumulada — el precio ya tocó ese nivel ${st.eqHighsCount} veces sin romperlo del todo${rol}`);
        }
        if(st.eqLows){
          const estaAbajo = st.eqLows < priceNow15;
          const esObjetivo = thesis.dir==='SHORT' && estaAbajo;
          const rol = estaAbajo
            ? (esObjetivo ? ', y es justo hacia donde apunta esta operación' : ', un nivel a tener en cuenta como soporte en el camino')
            : ' — el precio ya lo perforó, así que ahora funciona como resistencia por encima';
          liqPartes.push(`${estaAbajo?'abajo':'arriba'}, a un ${distPct(st.eqLows).toFixed(1)}% del precio actual (~$${fmtPrecio(st.eqLows)}), hay liquidez vendedora acumulada (${st.eqLowsCount} toques previos)${rol}`);
        }
        if(liqPartes.length){
          relato.push(`En cuanto a liquidez: ${liqPartes.join('; y ')}. El mercado tiende a moverse hacia estas zonas antes de girar, porque ahí es donde se concentran los stops y las órdenes pendientes que el precio "atrae" como un imán.`);
        }
        relato.push(`Mirando el perfil de volumen completo, la concentración general está ${liqProfile.domUpPct>liqProfile.domDownPct?'más arriba':'más abajo'} del precio actual (${liqProfile.domUpPct.toFixed(0)}% arriba / ${liqProfile.domDownPct.toFixed(0)}% abajo)${liqProfile.pocAbove?`, con el bloque de mayor volumen negociado cerca de $${fmtPrecio(liqProfile.pocAbove.price)}`:''}${liqProfile.pocBelow?`${liqProfile.pocAbove?' y otro bloque grande':', con un bloque grande'} cerca de $${fmtPrecio(liqProfile.pocBelow.price)}`:''} — son zonas donde ya se negoció mucho volumen antes, así que el precio suele reaccionar (rebotar o frenarse) al volver a pasar por ahí.`);
        if(oiTrendData?.trend){
          relato.push(oiTrendData.trend==='RISING'
            ? 'Mientras tanto, está entrando capital nuevo apalancado (el Open Interest viene subiendo) — hay convicción real detrás del movimiento, no es solo ruido'
            : 'El Open Interest viene bajando, o sea que se está desarmando apalancamiento — el mercado se está \"limpiando\" antes de definir rumbo');
        }
        if(ratio){
          const posTxt = (ratio.ratio>1.3 && thesis.dir==='SHORT')
            ? `y el mercado está muy cargado de largos (${ratio.longPct.toFixed(0)}% long) — eso lo hace vulnerable a una purga justo en la dirección que buscamos`
            : (ratio.ratio<0.77 && thesis.dir==='LONG')
            ? `y el mercado está muy cargado de cortos (${ratio.shortPct.toFixed(0)}% short) — vulnerable a un short squeeze que empuje justo para donde apuntamos`
            : `aunque el posicionamiento de los traders grandes no muestra un sesgo extremo (${ratio.ratio.toFixed(2)}:1)`;
          relato.push(posTxt.charAt(0).toUpperCase()+posTxt.slice(1) + '.');
        }
        if(spotFutFlow){
          relato.push(spotFutFlow.leverageDriven
            ? `Ojo con esto: el movimiento viene más de apalancamiento en futuros (+${spotFutFlow.futChangePct.toFixed(0)}%) que de compra/venta real en spot (${spotFutFlow.spotChangePct>=0?'+':''}${spotFutFlow.spotChangePct.toFixed(0)}%) — no es demanda genuina todavía`
            : `El spot (${spotFutFlow.spotChangePct>=0?'+':''}${spotFutFlow.spotChangePct.toFixed(0)}%) y los futuros (${spotFutFlow.futChangePct>=0?'+':''}${spotFutFlow.futChangePct.toFixed(0)}%) vienen acompañando parejo, sin señal de apalancamiento excesivo`);
        }
        const fomcCheck = getFOMCWindow(24);
        if(fomcCheck.isNear){
          relato.push(fomcCheck.hoursUntil>0
            ? `Un detalle más para tener en cuenta: la Fed anuncia algo en ${fomcCheck.hoursUntil.toFixed(0)}hs, así que puede haber volatilidad extra fuera de lo puramente técnico`
            : `La Fed anunció hace ${Math.abs(fomcCheck.hoursUntil).toFixed(0)}hs, así que todavía puede haber volatilidad extra asentándose`);
        }
        const relatoCompleto = relato.join(' ');

        // Gráfico con los niveles marcados, antes del mensaje de texto con el detalle completo.
        const chartUrl = await buildChartUrl(data15.candles, entryPrice, setup.stop, setup.t1, setup.t2, thesis.dir, thesis.symbol, {
          zonas: detectZonasOfertaDemanda(data15.candles),
          niveles: detectNivelesEstructurales(data15.candles),
          triangulo: triangulo15,
          fuerza: computeVolumeProbability(data15.candles, 20),
          fib: result15.structure?.fib,
        });
        if(chartUrl){
          sendPromises.push(sendTelegramPhoto(chartUrl, `📈 ${thesis.symbol}${thesis.tag||''} ${thesis.dir} — Score ${Math.max(result15.longScore,result15.shortScore).toFixed(1)}/10`));
        }

        // Lectura de liquidez interpretada, no solo los números
        const lecturaLiq = lecturaDeLiquidez(data15.candles, result15.structure, thesis.dir, data4h?.candles);
        const DIV = '━━━━━━━━━━━━━━━━━━━━';
        // Qué caminos confirmaron: da contexto sobre la CALIDAD de la entrada

        const pct = (v) => ((v-entryPrice)/entryPrice*100);
        const confluenciaLineas = (result15.committee||[])
          .filter(g=>g.vote===thesis.dir).slice(0,4)
          .map(g=>`✅ ${g.name.replace(/^[^\s]+\s/,'')}`).join('\n');

        const chainLine = await chainLineFor(thesis.dir);
        const estr = estrategiaBloque(data15.candles, thesis.dir);
        const calidad = calidadSenal(Math.max(result15.longScore,result15.shortScore), estr, chainLine);
        const _largo = (
          // ═══ ENCABEZADO: LO QUE HAY QUE SABER DE UN VISTAZO ═══
          // Antes eran 5 líneas sueltas (score, confianza, setup, dirección, timeframe) que
          // había que leer una por una. Ahora la primera línea dice qué operación es y qué tan
          // fuerte, y los detalles van en una sola línea debajo.
          `${thesis.dir==='LONG'?'🟢':'🔴'} <b>${thesis.dir} — $${thesis.symbol}${thesis.tag||''}</b>  ` +
          `<b>${Math.max(result15.longScore,result15.shortScore).toFixed(1)}</b>/10\n` +
          `<i>Confianza ${result15.confidence}%` +
          (thesis.score4h ? ` · la tesis nació en 4h con ${thesis.score4h}/10` : '') +
          ` · ${setupsActivos}</i>\n` +
          `<b>Calidad de la señal: ${calidad.txt}</b>\n\n` +

          `${DIV}\n📌 <b>OPERACIÓN</b>\n` +
          `Entrada: <code>$${fmtPrecio(entryPrice)}</code>\n` +
          `Stop: <code>$${fmtPrecio(setup.stop)}</code> (${pct(setup.stop).toFixed(2)}%)\n` +
          `TP1: <code>$${fmtPrecio(setup.t1)}</code> (${pct(setup.t1)>=0?'+':''}${pct(setup.t1).toFixed(2)}%) · R:R ${rrTp1}\n` +
          `TP2: <code>$${fmtPrecio(setup.t2)}</code> (${pct(setup.t2)>=0?'+':''}${pct(setup.t2).toFixed(2)}%) · R:R ${rrTp2}\n` +

          `Riesgo: ${(riskPct*100).toFixed(1)}% del capital · Apalancamiento ${setup.leverage}\n` +
          `Gestión: se cierra el 100% en TP1\n` +
          chainLine + `\n` +
          estr.text + '\u0001' +

          // Todo el contexto de mercado en una sola sección, ya calculado arriba
          // ═══ ESTADO DE LA CINTA ═══
          // Equivale a la tabla informativa del indicador original: dice si la tendencia es
          // limpia o débil. Y muestra los niveles por volatilidad al lado de los que usa el bot,
          // para poder comparar después cuál habría rendido mejor.
          (() => {
            try{
              const k = calidadTendenciaCinta(data15.candles);
              if(!k) return '';
              const ic = k.limpia ? (k.direccion === thesis.dir ? '🟢' : '🔴') : '⚪';
              const donde = k.tocoLaCinta
                ? `El precio volvió a la zona de las medias hace ${k.velasDesdeElToque} vela(s).`
                : `El precio está a ${k.distanciaALaCinta}% de la cinta: no hubo retroceso.`;
              const nv = nivelesCintaATR(data15.candles, thesis.dir);
              const alt = nv
                ? `\n<i>Con niveles por volatilidad (ATR): stop $${nv.stop.toPrecision(6)} (${nv.stopPct}%) · TP1 R:R ${nv.rrTp1} · TP2 R:R ${nv.rrTp2}</i>`
                : '';
              return `${DIV}\n${ic} <b>CINTA DE MEDIAS</b> — ${k.estado}\n${k.motivo}\n${donde}${alt}\n\n`;
            }catch(e){ return ''; }
          })() +

          (matrizGrandes && matrizGrandes.cuadrante !== 'SIN DEFINIR'
            ? `${DIV}\n${matrizGrandes.alineado===true?'🟢':matrizGrandes.alineado===false?'🔴':'⚪'} <b>${matrizGrandes.cuadrante}</b>\n${matrizGrandes.texto}\n${matrizGrandes.aviso?`⚠️ ${matrizGrandes.aviso}\n`:''}\n` : '') +
          // ═══ LA TESIS, CRUZADA ═══
          // Va antes que el detalle: es la síntesis de todo lo que sigue. Cruza las capas en
          // vez de listarlas — dice "la estructura favorece LONG pero hay una pared vendedora
          // que puede frenarlo", no "estructura alcista" y por otro lado "pared vendedora".
          (() => {
            try{
              const s = sintetizarTesis({
                result: result15, setup,
                liquidez: lecturaLiq, libro: libroOrdenes,
                flujo: calcularPresionFlujo(data15.candles, 24),
                wallets, onchain, apalancamiento: null,
                compresion: (()=>{ try{ return detectTrianguloCompresion(data15.candles); }catch(e){ registrarFallo(`null#22`, e); return null; } })(),
          cinta: (()=>{ try{ return calidadTendenciaCinta(data15.candles); }catch(e){ registrarFallo(`null#23`, e); return null; } })(),
                matrizGrandes, fase: result15.marketPhase?.fase,
                detalles: (()=>{ try{
                  return detallesQueImportan({
                    candles: data15.candles, price: entryPrice,
                    marketCap: data15.marketCap, vol24hUsd: data15.vol24h,
                    atrPct: result15.metrics?.atrPct, dirTesis: thesis.dir });
                }catch(e){ return []; } })(),
                calendario: (()=>{ try{ return calendarioMacro(); }catch(e){ registrarFallo(`null#24`, e); return null; } })(),
                dirTesis: thesis.dir,
              });
              if(!s) return '';
              // ═══ LA DECISIÓN VA PRIMERO ═══
              // Antes el mensaje decía "tesis condicionada con 6 obstáculos" y quien lo leía
              // tenía que deducir qué hacer. Ahora lo dice: entrar, esperar (y a qué), entrar
              // reducido (y cuánto), o descartar (y por qué).
              // Los cuatro pasos, en orden: contexto → sesgo → fuerza → ubicación.
              // Sin esto la decisión no sabe si el movimiento tiene combustible ni si el
              // precio está en un lugar donde tenga sentido entrar.
              const pasos = (()=>{ try{
                return analizarPorPasos({
                  result: result15, candles: data15.candles, macro, btcRef: btcReference,
                  marketContext, liquidez: lecturaLiq, libro: libroOrdenes,
                  flujo: calcularPresionFlujo(data15.candles, 24),
                  derivados: data15.derivados, estructura: result15.structure,
                  atrPct: result15.metrics?.atrPct });
              }catch(e){ registrarFallo(`null#25`, e); return null; } })();

              // ═══ LA MEMORIA DEL SISTEMA ═══
              // El Research Center descubre patrones que rinden peor. Hasta ahora eso quedaba
              // en un panel; ahora la decisión lo consulta antes de entrar.
              const memoria = (()=>{ try{
                const rep = generarReporteResearch(acc.closedTrades || []);
                const k = calidadTendenciaCinta(data15.candles);
                return consultarMemoria(rep, {
                  'ADX al entrar': (() => { const v = result15.metrics?.adx;
                    return v == null ? null : v >= 40 ? 'tendencia muy fuerte (40+)' : v >= 25 ? 'tendencia real (25-40)'
                         : v >= 20 ? 'tendencia débil (20-25)' : 'sin tendencia (-20)'; })(),
                  'RSI al entrar': (() => { const v = result15.metrics?.rsi;
                    return v == null ? null : v >= 70 ? 'sobrecomprado (70+)' : v >= 55 ? 'alto (55-70)'
                         : v >= 45 ? 'neutro (45-55)' : v >= 30 ? 'bajo (30-45)' : 'sobrevendido (-30)'; })(),
                  'Volatilidad al entrar': (() => { const v = result15.metrics?.atrPct;
                    return v == null ? null : v >= 8 ? 'muy alta (8%+)' : v >= 4 ? 'alta (4-8%)'
                         : v >= 2 ? 'normal (2-4%)' : 'baja (-2%)'; })(),
                  'Cinta de medias': k == null ? null : (k.limpia ? (k.direccion === thesis.dir ? 'limpia y alineada' : 'limpia pero contraria') : 'plana o comprimida'),
                  'Horario (UTC)': `${new Date().getUTCHours()}h`,
                });
              }catch(e){ registrarFallo(`null#26`, e); return null; } })();

              const d = decidirQueHacer({
                pasos, memoria, divergencias: (()=>{ try{ return divergenciasFlujo(data15.candles, { oiValues: oiTrendData?.values || null, funding: data15.funding }); }catch(e){ return null; } })(),
                calidadDatos: result15.dataQuality?.score ?? null,
                posicionesAbiertas: (acc.theses || []).filter(t => t.entry).length,
                // No hay una constante de límite en el código: se usa 30 como referencia,
                // que es el orden de magnitud de posiciones que el bot llega a tener abiertas.
                maxPosiciones: 30,
                sintesis: s, result: result15, setup,
                liquidez: lecturaLiq, libro: libroOrdenes,
                compresion: (()=>{ try{ return detectTrianguloCompresion(data15.candles); }catch(e){ registrarFallo(`null#27`, e); return null; } })(),
                cinta: (()=>{ try{ return calidadTendenciaCinta(data15.candles); }catch(e){ registrarFallo(`null#28`, e); return null; } })(),
                apalancamiento: null,
                calendario: (()=>{ try{ return calendarioMacro(); }catch(e){ registrarFallo(`null#29`, e); return null; } })(),
                flujo: calcularPresionFlujo(data15.candles, 24),
                // El camino hasta el objetivo: si hay un muro en el medio, el TP no se alcanza
                // Con el libro adentro, el mapa distingue niveles reales de niveles inferidos
                obstaculos: (()=>{ try{
                  return mapaObstaculos(data15.candles, entryPrice, { libro: libroOrdenes });
                }catch(e){ registrarFallo(`null#30`, e); return null; } })(),
                // La evolución de la liquidez: si un muro se está armando en el camino,
                // el objetivo es cada vez menos alcanzable. Eso un corte estático no lo ve.
                calorTemporal: (()=>{ try{
                  return mapaCalorTemporal(data15.candles, { columnas: 40, filas: 50 });
                }catch(e){ registrarFallo(`null#31`, e); return null; } })(),
                retrocesoCinta: (()=>{ try{ return entradaRetrocesoCinta(data15.candles, result15.structure, thesis.dir, data4h?.candles); }catch(e){ registrarFallo(`null#32`, e); return null; } })(),
              });
              // ═══ LA DECISIÓN QUEDA EN EL REGISTRO ═══
              // El registro se arma más arriba, antes de calcular la decisión. Se agrega acá,
              // que es cuando existe. Sirve para medir después algo clave: ¿respetar la
              // decisión del motor rinde mejor que ignorarla? Una operación puede perder
              // habiendo sido buena decisión, y ganar habiendo sido mala.
              decisionTomada = d;
              if(thesis.registro){
                thesis.registro.decision = {
                  accion: d.accion, fuerza: d.fuerza, contexto: d.contexto, sesgo: d.sesgo,
                  tamanoSugerido: d.tamanoSugerido,
                  bloqueos: d.bloqueos?.length || 0,
                  esperas: d.esperas?.length || 0,
                  checklistPendiente: d.checklist?.length || 0,
                };
              }
              let out = `${DIV}\n${d.resumen}\n<i>${d.detalle}</i>\n`;
              // El checklist numerado: qué tiene que pasar, en orden, para poder entrar
              if(d.checklist?.length){
                out += `\n<b>Para entrar tiene que pasar:</b>\n` +
                  d.checklist.slice(0,3).map(x => `${x.n}. ${x.texto}`).join('\n') + `\n`;
              }
              if(d.invalidacion?.length){
                out += `\n<b>Invalidación:</b> ${d.invalidacion.join(' · ')}\n`;
              }
              // Los cuatro pasos, en una línea cada uno
              if(pasos){
                out += `\n<i>Contexto ${pasos.contexto.estado.toLowerCase()} · sesgo ${pasos.sesgo.direccion || 'sin definir'} · ` +
                  `fuerza ${pasos.fuerza.tiene ? 'sí' : 'no'} (${pasos.fuerza.proporcion}) · ` +
                  `ubicación ${pasos.ubicacion.buena ? 'buena' : 'mala'}</i>\n`;
              }
              out += `\n<b>TESIS</b> — ${s.veredicto}\n\n`;
              return out;
            }catch(e){ return ''; }
          })() +

          (lecturaMercado ? `${DIV}\n${lecturaMercado.texto}\n\n` : '') +
          (liqMultiTF ? (()=>{
            const fmt = v => v>=1 ? v.toFixed(4) : v.toPrecision(5);
            const l = [`${DIV}\n💧 <b>NIVELES</b> <i>(${liqMultiTF.temporalidades.join(' + ')})</i>`];
            const n1 = liqMultiTF.arriba[0], n2 = liqMultiTF.abajo[0];
            if(n1) l.push(`↑ $${fmt(n1.precio)} (${n1.distPct.toFixed(1)}%) — ${n1.tfs.join('+')}, ${n1.toques} toques${n1.consumida?' · ya barrido':''}`);
            if(n2) l.push(`↓ $${fmt(n2.precio)} (${n2.distPct.toFixed(1)}%) — ${n2.tfs.join('+')}, ${n2.toques} toques${n2.consumida?' · ya barrido':''}`);
            if(liqMultiTF.poc) l.push(`POC $${fmt(liqMultiTF.poc)}${liqMultiTF.dentroDelArea?' · precio dentro del área de valor':''}`);
            if(libroOrdenes?.muros?.length){
              const m = libroOrdenes.muros[0];
              l.push(`🧱 Muro de ${m.lado} en $${fmt(m.precio)} a ${m.distPct.toFixed(2)}% — $${(m.usd/1000).toFixed(0)}K puestos ahora`);
            }
            if(libroOrdenes?.alertaSpread) l.push(`⚠️ ${libroOrdenes.alertaSpread}`);
            return l.join('\n') + '\n\n';
          })() : '') +

          `${DIV}\n🧠 <b>CONFLUENCIA</b>\n${confluenciaLineas}\n\n` +

          // Timeline: los hitos de esta tesis, no el diario completo
          // Market Phase: en qué etapa del ciclo está. Un score de 8 en clímax no es lo mismo que
          // un score de 8 en expansión temprana.
          (()=>{ const fase = detectMarketPhase(data15.candles);
            if(!fase || fase.fase==='DESCONOCIDA') return '';
            const encaja = fase.favorable===thesis.dir ? '✅ la fase acompaña esta operación'
              : fase.favorable==='ninguna' ? '⚠️ fase de agotamiento — operar acá es a contramano'
              : `⚠️ la fase favorece ${fase.favorable}, no ${thesis.dir}`;
            return `${DIV}\n${fase.emoji} <b>FASE DEL MERCADO: ${fase.fase}</b>\n<i>${fase.motivo}</i>\n${encaja}\n\n`;
          })() +

          (thesis.timeline?.length ? `${DIV}\n⏱ <b>RECORRIDO</b>\n${timelineTexto(thesis)}\n\n` : '') +

          // Calidad de datos: cuánta confianza merecen los datos detrás de este score
          (result15.dataQuality?.score!=null ? `${DIV}\n🔌 <b>CALIDAD DE DATOS: ${result15.dataQuality.score}/100</b> (${result15.dataQuality.nivel})` +
            (result15.dataQuality.faltantes?.length ? `\n<i>Falta: ${result15.dataQuality.faltantes.join(', ')}</i>` : '') + `\n\n` : '') +

          // MEMORIA: cómo salieron las operaciones parecidas a esta. Es la pregunta más útil que
          // se puede hacer antes de abrir — y hasta ahora la función existía pero no se usaba.
          (()=>{ const par = buscarTesisParecidas(acc.closedTrades||[], {
              dir: thesis.dir, tipoSetup: thesis.tipoSetup,
              score: +Math.max(result15.longScore, result15.shortScore).toFixed(1),
              tag: thesis.tag||'', symbol: thesis.symbol });
            if(!par || !par.encontradas) return '';
            const icono = !par.suficienteMuestra ? '🔍' : par.winRate >= 55 ? '✅' : par.winRate <= 40 ? '⚠️' : '➖';
            return `${DIV}\n${icono} <b>OPERACIONES PARECIDAS</b>\n<i>${par.resumen}</i>\n\n`;
          })() +

          // ANALISTA: lectura en lenguaje natural de todo lo anterior. No es IA — es un narrador
          // por reglas que solo puede decir lo que está en los datos, así que nunca inventa.
          (()=>{ const ex = explicarAnalisis(result15, { marketPhase: detectMarketPhase(data15.candles) });
            return ex?.texto ? `${DIV}\n🗣 <b>LECTURA DEL ANALISTA</b>\n<i>${ex.texto}</i>\n\n` : '';
          })() +

          `${DIV}\n❌ Invalidación: ${invalidacion}\n` +
          `💰 Capital: ${acc.capital.toFixed(2)} USDT (cuenta #${acc.id})\n\n` +
          `⚠️ Solo educativo. DYOR y gestioná tu riesgo. 🛡️`
        );
        // ═══ MENSAJE CORTO + DETALLE PLEGABLE ═══
        // Primero llega una tarjeta que se lee en 5 segundos: qué operación es, qué tan buena es,
        // niveles y por qué. Todo lo demás (cinta, liquidez, fase, memoria, analista…) va en un
        // segundo mensaje plegado: se toca solo si se quiere profundizar.
        const _sc = Math.max(result15.longScore,result15.shortScore);
        const _det = (_largo.split('\u0001')[1] || '').trim();
        const _lado = thesis.dir==='LONG';
        const _cadena = (chainLine||'').replace(/^⛓ On-chain BTC \(ayer\): /,'').trim();
        const _fxC = _fxUlt[thesis.symbol] || {};
        const _conf = (result15.committee||[]).filter(g=>g.vote===thesis.dir).slice(0,4).map(g=>sinEmoji(g.name).replace(/^Dios\s+(de\s+)?/,'')).join(', ');
        const _card =
          `<b>${thesis.dir} · $${thesis.symbol}${thesis.tag||''}</b>  ·  ${_sc.toFixed(1)}/10\n` +
          `<i>Señal confirmada · ${sinEmoji(calidad.txt)}</i>\n\n` +
          `Entrada <code>$${fmtPrecio(entryPrice)}</code>\n` +
          `Stop <code>$${fmtPrecio(setup.stop)}</code> (${SGN(pct(setup.stop))})\n` +
          `TP1 <code>$${fmtPrecio(setup.t1)}</code> (${SGN(pct(setup.t1))}) · R:R ${rrTp1}\n` +
          `TP2 <code>$${fmtPrecio(setup.t2)}</code> (${SGN(pct(setup.t2))}) · R:R ${rrTp2}\n` +
          `Riesgo ${(riskPct*100).toFixed(1)}% del capital · ${setup.leverage}\n\n` +
          `<b>Estructura:</b> ${sinEmoji(estr.corto) || 'sin patrón'}\n` +
          (_conf ? `<b>Respaldo:</b> ${_conf}\n` : '') +
          (_cadena ? `<b>On-chain:</b> ${sinEmoji(_cadena.replace(/\n/g,' '))}\n` : '') +
          `\n` + datosVsTesis(thesis.dir, _fxC, data15.candles, lecturaLiq?.ladoFuerte) + `\n` + bloqueLiq(_fxC) +
          (estr.plan ? `<b>Plan de estrategia:</b> $${fmtPrecio(estr.plan.e)} → $${fmtPrecio(estr.plan.tp)} · stop $${fmtPrecio(estr.plan.sl)} · R:R 1:${estr.plan.rr.toFixed(1)}${estr.plan.rr<2?' (bajo)':''}\n\n` : '') +
          `Invalida: ${invalidacion}\n` +
          `Capital ${acc.capital.toFixed(2)} USDT · cuenta #${acc.id}\n` +
          `<i>Solo educativo. DYOR.</i>`;
        sendPromises.push(sendTelegram(_card, { permitirRepetido: true }));
        if(_det){
          // el detalle va plegado; se corta en límite de sección para no dejar etiquetas HTML abiertas
          let _d = _det; const LIM = 3600;
          if(_d.length > LIM){ const cut = _d.lastIndexOf('\n\n', LIM); _d = _d.slice(0, cut>500?cut:LIM) + '\n\n<i>… (detalle recortado)</i>'; }
          sendPromises.push(sendTelegram(`📎 <b>Detalle · ${thesis.symbol}${thesis.tag||''}</b>\n<blockquote expandable>${_d}</blockquote>`, { permitirRepetido: true }));
        }
        sendPromises.push(sendPushToAll(
          `${thesis.dir==='LONG'?'🟢':'🔴'} Señal: ${thesis.symbol} ${thesis.dir}`,
          `Entrada $${fmtPrecio(entryPrice)} · Score ${Math.max(result15.longScore,result15.shortScore).toFixed(1)}/10`, null, 'senal', thesis.symbol));
        stillWatching.push(thesis); // CRÍTICO: sin esto, la tesis recién confirmada se perdía al reemplazar acc.theses al final
      } else {
        journal(thesis, `Todavía esperando confirmación en 15m (no hay BOS a favor ni suba de confianza). Sigue observando.`);
        stillWatching.push(thesis);
      }
    }catch(e){
      // Un solo reintento: la mayoría de estos fallos son de red (rate limit, timeout puntual),
      // y sin reintento esa moneda se queda sin analizar hasta la próxima corrida.
      let recuperada = false;
      try{
        await new Promise(res=>setTimeout(res, 1200));
        const reintento = await fetchTokenData(thesis.symbol, '15m');
        if(reintento?.candles?.length){
          recuperada = true;
          console.log(`  [${thesis.symbol}] falló y se recuperó en el reintento — se revisa en la próxima corrida.`);
        }
      }catch(e2){ /* si el reintento también falla, se registra abajo */ }
      _cuenta.fallidas++;
      _cuenta.fallos.push(`${thesis.symbol}: ${e.message}`);
      if(!recuperada) console.error('Error confirmando', thesis.symbol, e.message);
      stillWatching.push(thesis);
    }
    await new Promise(res=>setTimeout(res, 300));
  }
  const _ok = _cuenta.total - _cuenta.fallidas - _cuenta.expiradas;
  console.log(`  → Fase 2: ${_cuenta.total} tesis en espera · ${_ok} analizadas · ${_cuenta.expiradas} expiradas · ${_cuenta.fallidas} con error`);
  if(_cuenta.fallidas > 0) console.log(`     Fallaron: ${_cuenta.fallos.slice(0,8).join(' | ')}${_cuenta.fallos.length>8?' …':''}`);
  acc.theses = stillWatching;
}

// ---------- Fase 3: gestionar tesis activas (TP/SL, breakeven) ----------
// Chequea el rango real (máximo/mínimo) de precio desde la última vez que se revisó esta tesis,
// no solo el precio del instante actual — así no se pierden mechas que tocan TP/SL entre corridas.
// ═══ RANGO DE PRECIO DESDE LA ENTRADA ═══
// BUG CORREGIDO (caso INX): antes esta función usaba
//     effectiveSince = Math.min(sinceTs, Date.now() - 6 horas)
// Math.min elige el MÁS VIEJO de los dos, así que una operación abierta hace 30 minutos igual
// miraba 6 horas hacia atrás. Cualquier mínimo ANTERIOR a la entrada contaba como si hubiera
// ocurrido durante la operación, y el bot cerraba por "stop tocado" sin que el precio hubiera
// bajado nunca después de entrar.
// La prueba de que era esto: el post-mortem de INX decía "retroceso máximo de 0R" — el MAE, que
// sí mide desde la entrada, nunca registró un movimiento en contra. Dos partes del mismo sistema
// midiendo lo mismo y dando resultados opuestos.
//
// Ahora la ventana NUNCA empieza antes de `entryTs`. El colchón por corridas atrasadas se
// mantiene, pero acotado a lo que pasó DESPUÉS de abrir la operación.
async function fetchPriceRange(symbol, sinceTs, entryTs){
  try{
    const d = await fetchTokenData(symbol, '15m');
    if(!d.candles || !d.candles.length) return null;

    const marginMs = 20*60*1000;          // margen para no perder la vela justo en el borde
    const minLookbackMs = 6*3600*1000;    // colchón: GitHub Actions a veces atrasa corridas
    let desde = Math.min(sinceTs, Date.now()-minLookbackMs) - marginMs;

    // El límite duro: nunca antes de que la operación existiera
    if(Number.isFinite(entryTs)) desde = Math.max(desde, entryTs);

    const relevant = d.candles.filter(c => c.t >= desde);
    // Si no hay velas posteriores todavía (operación muy reciente), se usa solo la última:
    // antes el fallback agarraba las últimas 24 velas, que es justo lo que causaba el problema.
    const scope = relevant.length ? relevant : d.candles.slice(-1);

    // La vela que CONTIENE la entrada incluye minutos previos a que se abriera la operación.
    // Su mínimo puede ser de antes de entrar, así que para esa vela se usa el precio de entrada
    // como referencia conservadora en lugar de su mínimo/máximo real.
    const velaEntrada = Number.isFinite(entryTs)
      ? scope.find(c => c.t <= entryTs && (c.t + 15*60*1000) > entryTs) : null;

    const highs = [], lows = [];
    for(const c of scope){
      if(velaEntrada && c.t === velaEntrada.t){
        // Solo se considera el tramo posterior a la entrada dentro de esa vela.
        // Sin el detalle minuto a minuto, lo correcto es no asumir nada: se usa el cierre.
        highs.push(Math.max(c.c, d.price ?? c.c));
        lows.push(Math.min(c.c, d.price ?? c.c));
      } else {
        highs.push(c.h); lows.push(c.l);
      }
    }
    if(!highs.length) return null;

    // high/low son las MECHAS: es lo que decide, porque un stop real se ejecuta al tocar.
    // maxClose/minClose se devuelven solo como dato de auditoría, para poder distinguir después
    // "el stop se tocó con una mecha y el precio volvió" de "la vela cerró del otro lado".
    // Esa distinción no cambia la decisión, pero sirve para saber si los stops quedan ajustados.
    const cierres = scope.map(v => v.c).filter(Number.isFinite);
    return {
      high: Math.max(...highs),
      low: Math.min(...lows),
      maxClose: cierres.length ? Math.max(...cierres) : null,
      minClose: cierres.length ? Math.min(...cierres) : null,
      last: d.price,
      // Datos de auditoría: para poder demostrar después qué se midió y desde cuándo
      desde, velas: scope.length, excluyoVelaEntrada: !!velaEntrada,
    };
  }catch(e){ registrarFallo(`null#33`, e); return null; }
}

async function manageActiveTheses(state){
  const acc = state.account;
  const stillOpen = [];
  for(const thesis of acc.theses){
    if(thesis.status !== 'ACTIVE'){ stillOpen.push(thesis); continue; }

    // Migración defensiva: tesis viejas (de antes del sistema de 50%-en-TP1) tenían un solo campo
    // `tp`, no `tp1`/`tp2`. Sin esto, `thesis.tp1` queda undefined para siempre y la tesis nunca
    // se cierra (exactamente lo que le pasó a WIF). Las tratamos como cierre completo en un solo TP.
    if(thesis.tp1==null && thesis.tp!=null){
      thesis.tp1 = thesis.tp; thesis.tp2 = thesis.tp; thesis.partialTaken = true;
      console.log(`⚠️ ${thesis.symbol}: tesis con esquema viejo (sin tp1/tp2) migrada a cierre completo en $${thesis.tp}.`);
    }
    // Migración defensiva para el nuevo esquema de 3 tramos (40/40/20): tesis confirmadas antes de
    // este cambio no tienen `originalUnits` ni `tp3` — se las trata como si el 100% restante fuera
    // "original" desde este momento, y si no tienen tp3, se cierran en 2 tramos como antes (sin romper
    // operaciones que ya estaban en curso).
    if(thesis.originalUnits==null) thesis.originalUnits = thesis.units;

    const sinceTs = thesis.lastCheckedAt || thesis.confirmedAt || thesis.detectedAt;
    // Se pasa el momento exacto de la entrada: la ventana de medición nunca puede empezar antes.
    const range = await fetchPriceRange(thesis.symbol, sinceTs, thesis.confirmedAt);
    const price = range?.last ?? null;

    // ═══ AUDITORÍA DE EJECUCIÓN ═══
    // Registra QUÉ se midió y desde cuándo, para poder demostrar después si el stop se tocó
    // de verdad o si fue un falso positivo. Sin esto había que mirar TradingView y adivinar.
    if(range && thesis.entry){
      thesis.auditoria = thesis.auditoria || { minDesdeEntrada: null, maxDesdeEntrada: null, eventos: [] };
      const a = thesis.auditoria;
      a.minDesdeEntrada = a.minDesdeEntrada == null ? range.low : Math.min(a.minDesdeEntrada, range.low);
      a.maxDesdeEntrada = a.maxDesdeEntrada == null ? range.high : Math.max(a.maxDesdeEntrada, range.high);
      a.ultimaMedicion = { ts: Date.now(), desde: range.desde, velas: range.velas, low: range.low, high: range.high, precio: range.last };
      a.slTocadoDesdeEntrada = thesis.dir==='LONG' ? a.minDesdeEntrada <= thesis.stop : a.maxDesdeEntrada >= thesis.stop;
      a.tp1TocadoDesdeEntrada = thesis.dir==='LONG' ? a.maxDesdeEntrada >= thesis.tp1 : a.minDesdeEntrada <= thesis.tp1;
      // Se guardan los últimos 20 eventos de precio, para reconstruir el recorrido
      if(range.last != null){
        a.eventos.push({ ts: Date.now(), precio: +range.last.toFixed(8) });
        if(a.eventos.length > 20) a.eventos = a.eventos.slice(-20);
      }
    }

    // ═══ MFE / MAE ═══
    // MFE = hasta dónde llegó a favor. MAE = hasta dónde llegó en contra.
    // Sirven para responder si los TP están bien puestos: si el MFE promedio es 1.4R, poner TP3
    // en 2.5R significa que casi nunca se alcanza. Y si el MAE promedio es 0.8R, un stop a 1R
    // está justo al borde de lo que el precio suele retroceder antes de girar.
    if(price!=null && thesis.entry && thesis.stop && thesis.registro){
      const riesgo = Math.abs(thesis.entry - thesis.stop);
      if(riesgo > 0){
        const aFavor = thesis.dir==='LONG' ? (price-thesis.entry)/riesgo : (thesis.entry-price)/riesgo;
        thesis.registro.mfe = Math.max(thesis.registro.mfe ?? 0, +aFavor.toFixed(2));
        thesis.registro.mae = Math.min(thesis.registro.mae ?? 0, +aFavor.toFixed(2));
      }
    }

    if(price==null){
      thesis.priceFailCount = (thesis.priceFailCount||0) + 1;
      console.log(`⚠️ No se pudo obtener precio de ${thesis.symbol} (falla #${thesis.priceFailCount} seguida).`);
      if(thesis.priceFailCount===3){ // se cuenta por corridas fallidas seguidas, no por horas — se adapta solo aunque la cadencia real de GitHub sea irregular
        sendPromises.push(sendTelegram(`⚠️ <b>TheHaton no puede leer el precio de ${thesis.symbol}${thesis.tag||''} hace 3 corridas seguidas.</b>\nLa posición sigue abierta pero no se puede chequear TP/SL. Revisá si el símbolo sigue existiendo en su fuente original (${thesis.source}).`));
      }
      stillOpen.push(thesis); continue;
    }
    thesis.priceFailCount = 0;
    const isReconciliation = !thesis.lastCheckedAt; // primera vez que se revisa con la lógica de rango nuevo
    thesis.lastCheckedAt = Date.now();


    // Liquidez tocada contra la tesis: barrieron los stops del lado contrario → tomar ganancias
    try{
      if(!thesis.lastLiqTapAt || Date.now()-thesis.lastLiqTapAt > 3*3600*1000){
        const lt = await liquidezTocada(thesis.symbol);
        if(lt && ((thesis.dir==='LONG' && lt.tipo==='TECHO') || (thesis.dir==='SHORT' && lt.tipo==='SUELO'))){
          thesis.lastLiqTapAt = Date.now();
          const pnlF = thesis.units * (price-thesis.entry) * (thesis.dir==='LONG'?1:-1);
          journal(thesis, `Liquidez tocada (${lt.tipo}) en ${lt.nivel}: aviso para tomar ganancias.`);
          sendPromises.push(sendTelegram(textoLiquidezTocada(lt, thesis.symbol+(thesis.tag||''), fmtPrecio)+`\n\nTu ${thesis.dir}: P&L flotante ${pnlF>=0?'+':''}${pnlF.toFixed(2)} USDT. Considerá cerrar parcial o subir el stop a break-even.`));
        }
      }
    }catch(e){}

    // Narración diaria: una vez cada 24h, vuelve a correr el motor completo sobre la tesis activa
    // y cuenta cómo va evolucionando (sigue en pie / se debilita / conviene cerrar el resto ya).
    const lastNarration = thesis.lastNarrationAt || thesis.confirmedAt || thesis.detectedAt;
    if(Date.now() - lastNarration > 24*3600*1000){
      // ═══ LA FECHA SE MARCA ANTES, NO DESPUÉS ═══
      // BUG CORREGIDO: la marca estaba al final del try. Si algo fallaba en el medio
      // (fetchTokenData con timeout, una moneda que no se encuentra), se saltaba al catch y
      // lastNarrationAt NUNCA se actualizaba. Entonces a los 30 minutos volvía a entrar acá,
      // y otra vez, y otra vez — el mismo mensaje cada media hora durante días.
      // Marcándola primero, aunque el intento falle no se reintenta hasta dentro de 24h.
      thesis.lastNarrationAt = Date.now();
      try{
        const d = await fetchTokenData(thesis.symbol, '4h');
        const macroN = await fetchMacroTrend(thesis.symbol).catch(()=>null);
        const resultN = computeScore(d, macroN, [], state.memory, {});
        const stillAligned = resultN.recommendation === thesis.dir;
        const bestN = Math.max(resultN.longScore, resultN.shortScore);
        const daysOpen = ((Date.now()-(thesis.confirmedAt||thesis.detectedAt))/(1000*60*60*24)).toFixed(1);
        const pnlFloat = thesis.units * (price-thesis.entry) * (thesis.dir==='LONG'?1:-1);

        let veredicto;
        if(stillAligned && bestN>=6.5) veredicto = `La tesis sigue en pie: el motor todavía confirma ${thesis.dir} (score ${bestN.toFixed(1)}/10). Se mantiene sin cambios.`;
        else if(stillAligned) veredicto = `La tesis se debilitó (score bajó a ${bestN.toFixed(1)}/10) pero todavía no se invalida del todo. Se sigue vigilando de cerca.`;
        else veredicto = `⚠️ El motor ya NO confirma ${thesis.dir} en esta moneda (ahora da ${resultN.recommendation}). La tesis original puede estar equivocada — revisar manualmente si conviene cerrar antes de que toque el stop.`;

        journal(thesis, `Actualización día ${daysOpen}: ${veredicto} P&L flotante: ${pnlFloat>=0?'+':''}${pnlFloat.toFixed(2)} USDT.`);
        if(stillAligned && bestN>=6.5) _narrDigest.push(`✅ ${thesis.symbol}${thesis.tag||''} ${thesis.dir} · día ${daysOpen} · ${pnlFloat>=0?'+':''}${pnlFloat.toFixed(2)} USDT · sigue ${bestN.toFixed(1)}/10`);
        else sendPromises.push(sendTelegram(
          `📅 <b>Actualización — ${thesis.symbol}${thesis.tag||''} ${thesis.dir} (día ${daysOpen})</b>\n\n` +
          `${veredicto}\n\nP&L flotante: ${pnlFloat>=0?'+':''}${pnlFloat.toFixed(2)} USDT\nPrecio actual: $${fmtPrecio(price)}`
        ));
      }catch(e){ console.error('Error en narración diaria de', thesis.symbol, e.message); }
    }

    // Cierre forzado: tesis viejas (>30 días) o huérfanas migradas, para que nunca quede algo invisible para siempre
    if(thesis.forceClose){
      const pnl = thesis.units * (price-thesis.entry) * (thesis.dir==='LONG'?1:-1);
      acc.capital = +(acc.capital+pnl).toFixed(4);
      journal(thesis, `Cierre forzado por antigüedad (más de ${MAX_DAYS_OPEN_LIMIT} días abierta sin resolver). Cerrada al precio actual $${fmtPrecio(price)} (${pnl>=0?'+':''}${pnl.toFixed(2)} USDT).`);
      cerrarOperacion(acc, thesis, price, pnl, 'antigüedad', sendPromises);
      sendPromises.push(sendTelegram(
        `⏰ <b>TheHaton cerró ${thesis.symbol}${thesis.tag||''} ${thesis.dir} por antigüedad</b>\n` +
        `Llevaba abierta demasiado tiempo sin tocar TP ni Stop. Resultado: ${pnl>=0?'GANÓ':'PERDIÓ'} (${pnl>=0?'+':''}${pnl.toFixed(2)} USDT)\nCapital actual: ${acc.capital.toFixed(2)} USDT`
      ), { permitirRepetido: true });
      continue;
    }

    // Etapa 1: todavía no tomó ninguna ganancia parcial -> vigila Stop y TP1 (con el rango real, no solo el precio actual)
    if(!thesis.partialTaken){
      let hitTP1=false, hitSL=false;
      // ═══ STOP POR MECHA (igual que un stop real en el exchange) ═══
      // REVERTIDO a propósito: había cambiado esto a "exigir cierre", y estaba mal.
      // Un stop puesto en el exchange se ejecuta cuando el PRECIO TOCA el nivel, no cuando la
      // vela cierra. Si el bot esperara el cierre, dejaría de reflejar lo que pasaría en la
      // cuenta real: mostraría operaciones vivas que en el exchange ya estarían cerradas.
      //
      // El bug de INX era OTRO: se cerró por stop sin que ninguna vela hubiera llegado al nivel,
      // porque la ventana de precios miraba hasta 6 horas ANTES de la entrada. Eso ya está
      // arreglado en fetchPriceRange, que ahora nunca mira antes de `entryTs`.
      if(thesis.dir==='LONG'){
        if(range.low <= thesis.stop) hitSL = true;
        else if(range.high >= thesis.tp1) hitTP1 = true;
      } else {
        if(range.high >= thesis.stop) hitSL = true;
        else if(range.low <= thesis.tp1) hitTP1 = true;
      }

      // ═══ EVIDENCIA OBLIGATORIA PARA CERRAR POR STOP ═══
      // No se acepta ningún "stop tocado" sin que el mínimo/máximo medido DESDE LA ENTRADA
      // haya cruzado el nivel de verdad. Es la lección de INX: el sistema afirmaba algo que
      // los datos no respaldaban.
      if(hitSL){
        const aud = thesis.auditoria;
        const cruzoDeVerdad = thesis.dir === 'LONG'
          ? (aud?.minDesdeEntrada != null ? aud.minDesdeEntrada <= thesis.stop : true)
          : (aud?.maxDesdeEntrada != null ? aud.maxDesdeEntrada >= thesis.stop : true);
        if(!cruzoDeVerdad){
          journal(thesis, `⚠️ El rango dice que tocó el stop ($${fmtPrecio(thesis.stop)}), pero el ${thesis.dir==='LONG'?'mínimo':'máximo'} medido desde la entrada es $${fmtPrecio(thesis.dir==='LONG'?aud.minDesdeEntrada:aud.maxDesdeEntrada)}, que no llega al nivel. No se cierra sin evidencia.`);
          hitSL = false;
        }
      }

      // ═══ VERIFICACIÓN CRUZADA ANTES DE CERRAR POR STOP ═══
      // El MFE/MAE mide desde la entrada de forma independiente. Si dice que el precio NUNCA fue
      // en contra pero el rango dice que tocó el stop, hay una contradicción: alguno de los dos
      // está mal. En ese caso no se cierra, se espera a la próxima corrida.
      // Esto es lo que habría evitado el cierre falso de INX, donde el post-mortem decía
      // "retroceso máximo de 0R" y aun así se cerró por stop.
      if(hitSL && thesis.registro && thesis.registro.mae === 0 && thesis.registro.mfe > 0.2){
        journal(thesis, `⚠️ Contradicción detectada: el rango de precios dice que tocó el stop ($${fmtPrecio(thesis.stop)}), pero el seguimiento desde la entrada registró 0 de retroceso y ${thesis.registro.mfe}R a favor. No se cierra: se vuelve a verificar en la próxima corrida.`);
        hitSL = false;
        thesis.contradiccionesStop = (thesis.contradiccionesStop||0) + 1;
        // Si se repite tres veces, es que el rango tiene razón y el MAE no se está actualizando
        if(thesis.contradiccionesStop >= 3){
          journal(thesis, `La contradicción se repitió 3 veces: se acepta el stop como válido.`);
          hitSL = true;
        }
      }

      if(hitTP1){
        // ═══ UN SOLO OBJETIVO: SE CIERRA TODO EN TP1 ═══
        // Por qué cambió: de las 10 operaciones que llegaron a TP1, las 10 murieron en
        // breakeven y NINGUNA llegó a TP2. El resto de la posición no aportaba nada —
        // siempre cerraba en cero— pero se llevaba el 40% de cada acierto.
        //
        // La cuenta con esos datos:
        //   60% en TP1 + breakeven → la ganadora rinde 0.69R → hace falta 59% de aciertos
        //   100% en TP1           → la ganadora rinde 1.15R → hace falta 47% de aciertos
        // El win rate observado es 53%: la diferencia entre perder y ganar está justo ahí.
        //
        // Se cierra en TP1 y no más lejos porque los datos muestran que el precio SÍ llega
        // a 1.15R pero NO a 1.8R. Alejar el objetivo sube lo que se gana por acierto, pero
        // baja cuántas veces se acierta — y ese segundo número todavía no lo sabemos.
        const pnl = thesis.units * (thesis.tp1-thesis.entry) * (thesis.dir==='LONG'?1:-1);
        acc.capital = +(acc.capital+pnl).toFixed(4);
        thesis.alcanzoTp1 = true;
        journal(thesis, `TP1 alcanzado ($${fmtPrecio(thesis.tp1)}): se cierra el 100% de la posición (+${pnl.toFixed(2)} USDT). Capital: ${acc.capital.toFixed(2)}.`);
        hito(thesis, '🎯 TP1 alcanzado', `cerrada completa +${pnl.toFixed(2)} USDT`);
        cerrarOperacion(acc, thesis, thesis.tp1, pnl, 'TP1', sendPromises);
        sendPromises.push(sendTelegram(
          (isReconciliation ? `🔎 ` : '') +
          `✅ <b>${thesis.symbol}${thesis.tag||''} ${thesis.dir}</b> · TP1 $${fmtPrecio(thesis.tp1)} · <b>+${pnl.toFixed(2)} USDT</b> · capital ${acc.capital.toFixed(2)}`
        , { permitirRepetido: true }));
        sendPromises.push(sendPushToAll(`✅ TP1: ${thesis.symbol}`, `+${pnl.toFixed(2)} USDT · cerrada completa`, null, 'cierre', thesis.symbol));
      } else if(hitSL){
        const pnl = thesis.units * (thesis.stop-thesis.entry) * (thesis.dir==='LONG'?1:-1);
        acc.capital = +(acc.capital+pnl).toFixed(4);
        journal(thesis, `Stop tocado antes de TP1 (${pnl>=0?'+':''}${pnl.toFixed(2)} USDT). Capital: ${acc.capital.toFixed(2)}.`);
        hito(thesis, '🛑 Cerrada por stop', `${pnl>=0?'+':''}${pnl.toFixed(2)} USDT`);
        cerrarOperacion(acc, thesis, thesis.stop, pnl, 'stop antes de TP1', sendPromises);
        sendPromises.push(sendTelegram(
          (isReconciliation ? `🔎 ` : '') +
          `🛑 <b>${thesis.symbol}${thesis.tag||''} ${thesis.dir}</b> · stop · <b>${pnl.toFixed(2)} USDT</b> · capital ${acc.capital.toFixed(2)}`
        , { permitirRepetido: true }));
        sendPromises.push(sendPushToAll(`🛑 Stop tocado: ${thesis.symbol}`, `${pnl.toFixed(2)} USDT`, null, 'cierre', thesis.symbol));
      } else {
        stillOpen.push(thesis);
      }
      continue;
    }

    // ═══ ETAPA 2: el 40% restante corre hacia TP2, o vuelve a breakeven ═══
    // Solo hay DOS objetivos: TP1 (60%) y TP2 (40% restante). TP3 se eliminó porque los datos
    // reales mostraron que casi nunca se alcanzaba: de las ganadoras registradas, ninguna pasó
    // de TP1 y el sobrante terminaba siempre en breakeven.
    //
    // ═══ EL ARREGLO DEL CASO PROM ═══
    // El breakeven se vigila con un rango que EMPIEZA cuando se activó, no desde la entrada.
    // Antes se comparaba el mínimo de toda la operación contra el stop actual (el breakeven),
    // así que un retroceso ANTERIOR a TP1 —cuando el stop todavía era el original, mucho más
    // abajo— se leía como "volvió a breakeven" y cerraba la posición sin motivo.
    // ═══ ETAPA 2 — SOLO PARA LAS OPERACIONES VIEJAS ═══
    // Desde el cambio a un solo objetivo, ninguna operación nueva llega acá: TP1 cierra el
    // 100% y la tesis se saca de la lista. Este bloque se mantiene para que las que ya
    // estaban abiertas con la lógica anterior (60% tomado, 40% corriendo hacia TP2) puedan
    // terminar bien en vez de quedar huérfanas para siempre.
    // Cuando no quede ninguna con partialTaken=true, este bloque se puede borrar entero.
    const beRange = thesis.breakEvenActivatedAt
      ? await fetchPriceRange(thesis.symbol, thesis.breakEvenActivatedAt, thesis.breakEvenActivatedAt)
      : null;

    // Auditoría del tramo posterior al breakeven, separada de la del tramo inicial
    if(beRange && thesis.auditoria){
      const a = thesis.auditoria;
      a.minDesdeBE = a.minDesdeBE == null ? beRange.low : Math.min(a.minDesdeBE, beRange.low);
      a.maxDesdeBE = a.maxDesdeBE == null ? beRange.high : Math.max(a.maxDesdeBE, beRange.high);
    }

    let hitTP2 = false, hitBE = false;
    if(thesis.dir === 'LONG'){
      // El breakeven solo cuenta con precios POSTERIORES a su activación
      if(beRange && beRange.low <= thesis.stop) hitBE = true;
      else if(range.high >= thesis.tp2) hitTP2 = true;
    } else {
      if(beRange && beRange.high >= thesis.stop) hitBE = true;
      else if(range.low <= thesis.tp2) hitTP2 = true;
    }

    // Si no hay rango posterior al breakeven todavía, no se puede afirmar que volvió: se espera.
    if(!beRange && thesis.breakEvenActivatedAt){
      journal(thesis, 'Todavía no hay velas posteriores a la activación del breakeven: no se puede verificar si volvió al punto de entrada. Se espera a la próxima corrida.');
      stillOpen.push(thesis);
      continue;
    }

    if(hitTP2){
      const pnl = thesis.units * (thesis.tp2-thesis.entry) * (thesis.dir==='LONG'?1:-1);
      acc.capital = +(acc.capital+pnl).toFixed(4);
      const totalPnl = (thesis.partialPnl||0) + pnl;
      thesis.tp2HitAt = Date.now();
      journal(thesis, `TP2 alcanzado ($${fmtPrecio(thesis.tp2)}): se cierra el 40% final (+${pnl.toFixed(2)} USDT). Resultado total de la operación: ${totalPnl>=0?'+':''}${totalPnl.toFixed(2)} USDT. Capital: ${acc.capital.toFixed(2)}.`);
      hito(thesis, '🎯 TP2 alcanzado', `cierre completo · ${totalPnl>=0?'+':''}${totalPnl.toFixed(2)} USDT`);
      cerrarOperacion(acc, thesis, thesis.tp2, totalPnl, 'TP2', sendPromises);
      sendPromises.push(sendTelegram(
        (isReconciliation ? `🔎 ` : '') +
        `🎯 <b>${thesis.symbol}${thesis.tag||''} ${thesis.dir}</b> · TP2 $${fmtPrecio(thesis.tp2)} · total <b>${totalPnl>=0?'+':''}${totalPnl.toFixed(2)} USDT</b> · capital ${acc.capital.toFixed(2)}`
      , { permitirRepetido: true }));
      sendPromises.push(sendPushToAll(`🎯 TP2 alcanzado: ${thesis.symbol}`, `Total: ${totalPnl>=0?'+':''}${totalPnl.toFixed(2)} USDT`, null, 'cierre', thesis.symbol));
      continue;
    }

    if(hitBE){
      const pnl = thesis.units * (thesis.stop-thesis.entry) * (thesis.dir==='LONG'?1:-1);
      acc.capital = +(acc.capital+pnl).toFixed(4);
      const totalPnl = (thesis.partialPnl||0) + pnl;
      journal(thesis, `Volvió al punto de entrada después de TP1: se cierra el 40% final (${pnl>=0?'+':''}${pnl.toFixed(2)} USDT). Resultado total: ${totalPnl>=0?'+':''}${totalPnl.toFixed(2)} USDT. Capital: ${acc.capital.toFixed(2)}.`);
      hito(thesis, '⚖️ Cerrada en breakeven', `${totalPnl>=0?'+':''}${totalPnl.toFixed(2)} USDT`);
      cerrarOperacion(acc, thesis, thesis.stop, totalPnl, 'breakeven tras TP1', sendPromises);
      sendPromises.push(sendTelegram(
        (isReconciliation ? `🔎 ` : '') +
        `⚖️ <b>${thesis.symbol}${thesis.tag||''} ${thesis.dir}</b> · breakeven tras TP1 · total <b>${totalPnl>=0?'+':''}${totalPnl.toFixed(2)} USDT</b> · capital ${acc.capital.toFixed(2)}`
      , { permitirRepetido: true }));
      sendPromises.push(sendPushToAll(`⚖️ Breakeven: ${thesis.symbol}`, `Total: ${totalPnl>=0?'+':''}${totalPnl.toFixed(2)} USDT`, null, 'cierre', thesis.symbol));
      continue;
    }

    stillOpen.push(thesis);
    continue;

  }
  acc.theses = stillOpen;

  if(acc.capital <= 0){
    const cerradasPrev = acc.closedTrades?.length || 0;
    const ganadorasPrev = (acc.closedTrades||[]).filter(t=>(t.pnlUsd??0)>0).length;
    sendPromises.push(sendTelegram(
      `💀 <b>TheHaton agotó la cuenta #${acc.id}</b>\n\n` +
      `Resumen de la cuenta que cierra:\n` +
      `· ${cerradasPrev} operaciones registradas (${ganadorasPrev} ganadoras, ${cerradasPrev-ganadorasPrev} perdedoras)\n` +
      `· ${acc.expiredTheses?.length || 0} tesis expiraron sin confirmar\n\n` +
      `Se abre la cuenta #${acc.id+1} con 100 USDT. El historial completo queda archivado y se puede seguir analizando en el panel Intelligence.`
    ), { permitirRepetido: true });
    state.accountHistory.push({ id:acc.id, finalCapital:acc.capital, closedTrades:acc.closedTrades,
      expiredTheses:acc.expiredTheses, closedAt:Date.now(),
      // Se guarda también cómo evolucionó el drawdown de esta cuenta
      historialDrawdown: state.historialDrawdown || [], picoCapital: acc.peakCapital });
    state.historialDrawdown = [];   // la cuenta nueva arranca con su propio registro
    state.account = { id:acc.id+1, capital:100, initialCapital:100, peakCapital:100, theses:[], closedTrades:[], expiredTheses:[], tradesToday:{date:null,count:0} };
  }
}

// ---------- Candidatos a escanear ----------
async function getTopBinancePairs(n){
  const r = await fetch('https://api.binance.com/api/v3/ticker/24hr');
  const all = await r.json();
  if(!Array.isArray(all)) return [];
  return all
    .filter(t => t.symbol.endsWith('USDT') && !t.symbol.includes('UP') && !t.symbol.includes('DOWN'))
    .sort((a,b) => parseFloat(b.quoteVolume) - parseFloat(a.quoteVolume))
    .slice(0, n)
    .map(t => t.symbol.replace('USDT',''));
}
async function getNewDexPools(){
  let pools = [];
  for(const net of DEX_NETWORKS){
    try{
      const r = await fetch(`https://api.geckoterminal.com/api/v2/networks/${net}/new_pools?page=1`);
      const data = await r.json();
      pools = pools.concat((data.data||[]).map(p=>({...p.attributes, network:net})));
    }catch(e){ registrarFallo(`silencioso#3`, e); }
    await new Promise(res=>setTimeout(res, 400));
  }
  return pools.filter(p=>{
    const liq = parseFloat(p.reserve_in_usd)||0;
    const tx1h = (p.transactions?.h1?.buys||0) + (p.transactions?.h1?.sells||0);
    return liq>=20000 && tx1h>=10;
  });
}

// Monedas de "cap chico" (~$20M-$100M): menos ojos de otros bots encima, más probabilidad de
// que una señal real de la Market Context Matrix todavía no esté arbitrada por el mercado.
// Listas reales de qué se puede operar — para no analizar monedas que después no se puedan tradear.
async function fetchBinanceFuturesSymbols(){
  try{
    const res = await fetch('https://fapi.binance.com/fapi/v1/exchangeInfo').then(r=>r.json());
    return new Set((res.symbols||[]).filter(s=>s.status==='TRADING' && s.quoteAsset==='USDT').map(s=>s.baseAsset));
  }catch(e){ console.error('Error trayendo símbolos de Binance Futures:', e.message); return null; }
}
async function fetchBitunixFuturesSymbols(){
  try{
    const res = await fetch('https://fapi.bitunix.com/api/v1/futures/market/trading_pairs').then(r=>r.json());
    const list = res?.data || res || [];
    return new Set(list.map(p => (p.symbol||p.base||'').toUpperCase().replace('USDT','')).filter(Boolean));
  }catch(e){ console.error('Error trayendo símbolos de Bitunix Futures:', e.message); return null; }
}

const MIDCAP_CACHE_HOURS = 24; // recalcular la lista de "qué se puede operar" solo 1 vez por día, no en cada corrida

async function getMidCapCandidates(state){
  const cache = state.midCapCache;
  const cacheAgeHours = cache ? (Date.now()-cache.updatedAt)/(3600*1000) : Infinity;
  if(cache && cacheAgeHours < MIDCAP_CACHE_HOURS){
    console.log(`Usando lista de cap chico ya filtrada (calculada hace ${cacheAgeHours.toFixed(1)}hs de ${MIDCAP_CACHE_HOURS}hs) — ${cache.symbols.length} monedas, sin recalcular de nuevo.`);
    return cache.symbols;
  }
  try{
    const pages = await Promise.all([1,2,3,4].map(p=>
      fetch(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${p}`).then(r=>r.json())
    ));
    const flat = pages.flatMap(p=>Array.isArray(p)?p:[]);
    const rawSymbols = flat
      .filter(c => c.market_cap >= 1_000_000 && c.market_cap <= 100_000_000)
      .map(c => c.symbol.toUpperCase())
      .filter(s => /^[A-Z0-9]{2,10}$/.test(s)); // descarta símbolos raros/wrapped con caracteres extraños

    // Cruce contra futuros reales de Binance y Bitunix: solo dejamos pasar lo que sí se puede operar.
    const [binanceSet, bitunixSet] = await Promise.all([fetchBinanceFuturesSymbols(), fetchBitunixFuturesSymbols()]);
    if(!binanceSet && !bitunixSet){
      console.error('⚠️ No se pudo traer ninguna lista de futuros (Binance ni Bitunix) — se sigue sin filtrar por esta vez, para no dejar de escanear del todo.');
      return cache ? cache.symbols : rawSymbols; // si había un cache previo, mejor eso que una lista sin filtrar
    }
    const tradeable = rawSymbols.filter(s => (binanceSet && binanceSet.has(s)) || (bitunixSet && bitunixSet.has(s)));
    console.log(`Filtro de futuros recalculado: ${rawSymbols.length} candidatas por cap → ${tradeable.length} realmente operables (Binance/Bitunix). Se guarda por ${MIDCAP_CACHE_HOURS}hs.`);
    state.midCapCache = { symbols: tradeable, updatedAt: Date.now() };
    return tradeable;
  }catch(e){
    console.error('Error trayendo monedas de cap chico:', e.message);
    return cache ? cache.symbols : []; // si falla el recálculo pero había un cache viejo, mejor usar ese que nada
  }
}

// ═══════════ TheHaton v2: estrategia nueva (rebote en niveles POC/VWAP/zona de valor/OI/liquidez), señales en papel ═══════════
const H2 = (() => {
const TD_KEY = process.env.TWELVEDATA_KEY || 'afd54daf55834d41ad0b535b16b9f3b4';
const MIN_PTS = +(process.env.HATON2_MIN_PTS || 3);      // puntos mínimos de calidad (0-4) para avisar
const MAX_OPEN = +(process.env.HATON2_MAX_OPEN || 4);
const MIN_RR = 1.5;
const MAX_RR = 4;

// ── Activos ────────────────────────────────────────────────────────────────
const ACTIVOS = [
  { n: 'BTC', s: 'BTCUSDT', k: 'c' }, { n: 'ETH', s: 'ETHUSDT', k: 'c' },
  { n: 'Oro', s: 'XAUUSDT', alt: 'PAXGUSDT', k: 'c' },
  { n: 'SOL', s: 'SOLUSDT', k: 'c' }, { n: 'BNB', s: 'BNBUSDT', k: 'c' }, { n: 'XRP', s: 'XRPUSDT', k: 'c' },
  { n: 'NVDA', s: 'NVDA', k: 's' }, { n: 'TSLA', s: 'TSLA', k: 's' }, { n: 'AAPL', s: 'AAPL', k: 's' },
];
if (process.env.HATON2_STOCKS === '0') for (let i = ACTIVOS.length - 1; i >= 0; i--) if (ACTIVOS[i].k === 's') ACTIVOS.splice(i, 1);

// ── Modos: qué temporalidad dispara y cuál manda el sesgo ───────────────────
const MODOS = {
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
async function klines(a, tf, limit = 300) {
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
function oiEntrada(c1h, oiRows) {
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
function flujo(c1h, spot1h, oiRows) {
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
function ema(vals, p) { const k = 2 / (p + 1); const out = []; let e = vals[0]; for (let i = 0; i < vals.length; i++) { e = i === 0 ? vals[0] : vals[i] * k + e * (1 - k); out.push(e); } return out; }
function atr(c, p = 14) { let a = 0, n = 0; for (let i = Math.max(1, c.length - p); i < c.length; i++) { a += Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c)); n++; } return n ? a / n : 0; }
function vwap(c) { let pv = 0, vv = 0; for (const k of c) { pv += (k.h + k.l + k.c) / 3 * k.v; vv += k.v; } return vv ? pv / vv : null; }
// POC: precio con más volumen negociado en el período
function perfil(c, bins = 60, area = 0.7) {
  if (!c || c.length < 6) return null;
  let lo = Infinity, hi = -Infinity; for (const k of c) { lo = Math.min(lo, k.l); hi = Math.max(hi, k.h); }
  if (!(hi > lo)) return null; const w = (hi - lo) / bins, arr = new Array(bins).fill(0);
  for (const k of c) { const a = Math.min(bins - 1, Math.floor((k.l - lo) / w)), b = Math.min(bins - 1, Math.floor((k.h - lo) / w)); const n = b - a + 1; for (let i = a; i <= b; i++) arr[i] += k.v / n; }
  let m = 0; for (let i = 1; i < bins; i++) if (arr[i] > arr[m]) m = i;
  const tot = arr.reduce((x, y) => x + y, 0); let a = m, b = m, acc = arr[m];
  while (acc < tot * area && (a > 0 || b < bins - 1)) { const up = b < bins - 1 ? arr[b + 1] : -1, dn = a > 0 ? arr[a - 1] : -1; if (up >= dn) { b++; acc += arr[b]; } else { a--; acc += arr[a]; } }
  return { poc: lo + (m + 0.5) * w, val: lo + a * w, vah: lo + (b + 1) * w };
}
function poc(c, bins = 60) {
  if (!c || c.length < 6) return null;
  let lo = Infinity, hi = -Infinity; for (const k of c) { lo = Math.min(lo, k.l); hi = Math.max(hi, k.h); }
  if (!(hi > lo)) return null; const w = (hi - lo) / bins, arr = new Array(bins).fill(0);
  for (const k of c) { const a = Math.min(bins - 1, Math.floor((k.l - lo) / w)), b = Math.min(bins - 1, Math.floor((k.h - lo) / w)); const n = b - a + 1; for (let i = a; i <= b; i++) arr[i] += k.v / n; }
  let m = 0; for (let i = 1; i < bins; i++) if (arr[i] > arr[m]) m = i; return lo + (m + 0.5) * w;
}
// volumen de 3 colores: compra / venta / neutro
function colorVol(k) { if (!k.v) return 'n'; const r = k.tb / k.v; return r >= 0.56 ? 'c' : r <= 0.44 ? 'v' : 'n'; }
const dayStart = t => Math.floor(t / 864e5) * 864e5;
const weekStart = t => { const d = dayStart(t); const dow = (new Date(d).getUTCDay() + 6) % 7; return d - dow * 864e5; };
const monthStart = t => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };

function niveles(h1, htf, extra = []) { // h1 = velas de 1h (≥ 720 ideal), htf = velas del timeframe de sesgo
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
function buscarSenal(modoKey, a, D, fund, off = 0) {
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
  const NV = modoKey === 'trend' ? 120 : 96, kc = tcFull.slice(-NV), e50 = ema(tcFull.map(k => k.c), 50).slice(-NV);
  const ctx = { tf: M.tf, sesgoTf: M.sesgo, sesgo2Tf: M.sesgo2, candles: kc, ema: e50, idx: kc.length - 1 - off, levels: Ls, touched, col, fund, d2: d2 === dir, v30: v30 ? (dir === 'L' ? px > v30.p : px < v30.p) : null, lt: D.lt && ((dir === 'L' && D.lt.tipo !== 'TECHO') || (dir === 'S' && D.lt.tipo === 'TECHO')) ? D.lt : null, flu: D.flu || null, A, hbDir: dir };
  return { modo: modoKey, activo: a.n, dir, entry, sl, tp, tpN, rr, pts, por, ts: Date.now(), candleT: last.t, ctx };
}

// ── Seguimiento de operaciones abiertas (papel) ────────────────────────────
function evaluar(tr, velas) {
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
const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const pcnt = (a, b) => ((a / b - 1) * 100);
const sg = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2) + '%';
function cuenta(S) { let eq = 1000; for (const t of S.cerradas.slice().sort((x, y) => (x.cierre || 0) - (y.cierre || 0))) eq += t.r * eq * 0.01; return eq; }
const dur = ms => { const m = Math.round(ms / 6e4); return m < 60 ? m + ' min' : m < 2880 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : (m / 1440).toFixed(1) + ' días'; };

// Explicación en prosa: por qué entra, en el orden en que importa (nivel → tendencia → flujo → contexto)
function explicar(s) {
  const c = s.ctx, L = s.dir === 'L', M = MODOS[s.modo], P = [];
  const niv = c.touched.map(x => `${x.n} (${fmt(x.p)})`).join(' y ');
  P.push(`El precio llegó a ${niv} y cerró con una vela de rechazo ${L ? 'alcista' : 'bajista'}: ${L ? 'los compradores defendieron' : 'los vendedores defendieron'} esa zona${c.touched.length > 1 ? ', donde coinciden varios niveles' : ''}.`);
  P.push(`La tendencia en ${M.sesgo} es ${L ? 'alcista' : 'bajista'} (el precio está ${L ? 'sobre' : 'bajo'} la EMA50 y ésta ${L ? 'sube' : 'baja'})${c.d2 ? `, y ${M.sesgo2} confirma` : ''}: se opera a favor de la tendencia, no contra ella.`);
  const f = [];
  f.push(c.col === (L ? 'c' : 'v') ? `El volumen de la vela fue ${L ? 'comprador' : 'vendedor'}` : 'El volumen no se opuso al rebote');
  if (c.flu && c.flu.sp != null) { const a = Math.sign(c.flu.fut), b = Math.sign(c.flu.sp), q = L ? 1 : -1; if (a === q && b === q) f.push(`futuros y spot ${L ? 'compran' : 'venden'} a la vez (48 h)`); else if (a === q && b === -q) f.push('los futuros empujan pero el spot no acompaña (señal más frágil)'); }
  if (c.fund != null) f.push(Math.abs(c.fund) < 0.03 ? 'el funding está neutro' : `el funding es ${c.fund > 0 ? 'positivo' : 'negativo'} (${c.fund.toFixed(3)}%)`);
  P.push(f.join('; ').replace(/^./, m => m.toUpperCase()) + '.');
  if (c.lt) P.push(`Además hubo un barrido de liquidez con caída del OI (${c.lt.oiCaida.toFixed(1)}%): los stops fueron la liquidez que alimentó el giro.`);
  if (s.por.some(x => /ballenas HL del mismo lado/.test(x))) P.push('Las ballenas de Hyperliquid están posicionadas del mismo lado.');
  else if (s.por.some(x => /ballenas HL en contra/.test(x))) P.push('Ojo: las ballenas de Hyperliquid están posicionadas en contra.');
  return P;
}
function captionEntrada(s, eq) {
  const M = MODOS[s.modo], L = s.dir === 'L', R = Math.abs(s.entry - s.sl);
  const cab = `<b>${L ? '▲ LONG' : '▼ SHORT'} · ${esc(s.activo)}</b> · ${M.nombre} (${M.tf})\nCalidad ${s.pts}/7 · sesgo en ${M.sesgo}\n\n`;
  const plan = `<b>Plan</b>\nEntrada  <code>${fmt(s.entry)}</code>\nStop  <code>${fmt(s.sl)}</code> (${sg(pcnt(s.sl, s.entry))})\nObjetivo  <code>${fmt(s.tp)}</code> (${sg(pcnt(s.tp, s.entry))}) · ${s.rr.toFixed(1)}R${s.tpN === '3R' ? '' : ' en ' + esc(s.tpN)}\nRiesgo en la cuenta de práctica: ${(eq * 0.01).toFixed(2)} USD (1%)\n\n`;
  const pie = `\n<i>Se invalida si ${L ? 'cierra bajo' : 'cierra sobre'} ${fmt(s.sl)}. Cuenta de práctica, no es asesoramiento.</i>`;
  const por = explicar(s); let cuerpo = '';
  for (let n = por.length; n >= 1; n--) { cuerpo = '<b>Por qué</b>\n' + por.slice(0, n).map(esc).join(' ') + '\n'; if ((cab + plan + cuerpo + pie).length <= 1000) break; }
  return cab + plan + cuerpo + pie;
}
function lcol(n) { return /^POC/.test(n) ? '#f5a524' : /^VA[HL]/.test(n) ? '#8b98a8' : /^VWAP/.test(n) ? '#4aa3ff' : /^EMA/.test(n) ? '#fb923c' : /^Liquidez/.test(n) ? '#a78bfa' : n === 'OI largos' ? '#2ee59a' : n === 'OI cortos' ? '#ff6b78' : '#8b98a8'; }
function graficoSenal(s) {
  const c = s.ctx, K = c.candles, n = K.length, W = 1280, H = 760, ml = 66, mr = 206, mt = 118, mb = 40, volH = 74, gap = 16, extra = 16;
  const pw = W - ml - mr, ph = H - mt - mb - volH - gap, L = s.dir === 'L', M = MODOS[s.modo];
  const UP = '#26c6a2', DN = '#ef5a6b', TXT = '#e6edf3', SUB = '#8b98a8', BG = '#0b0f17', xr = ml + pw;
  let lo = Math.min(...K.map(k => k.l), s.sl), hi = Math.max(...K.map(k => k.h), s.tp); const pad = (hi - lo) * 0.07; lo -= pad; hi += pad;
  const slot = pw / (n + extra), X = i => ml + (i + .5) * slot, Y = p => mt + (hi - p) / (hi - lo) * ph, bw = Math.max(2.2, slot * .64);
  const arg = t => new Date(t).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hour12: false });
  const dia = t => new Date(t).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit' });
  const nf = p => p >= 1000 ? p.toLocaleString('en-US', { maximumFractionDigits: 0 }) : p >= 10 ? p.toFixed(1) : p.toFixed(2);
  const ahora = new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  let o = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="DejaVu Sans, Arial, sans-serif">` +
    `<defs><linearGradient id="gU" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${UP}" stop-opacity=".26"/><stop offset="1" stop-color="${UP}" stop-opacity=".07"/></linearGradient><linearGradient id="gD" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${DN}" stop-opacity=".26"/><stop offset="1" stop-color="${DN}" stop-opacity=".07"/></linearGradient><clipPath id="cp"><rect x="${ml}" y="${mt}" width="${pw}" height="${ph}"/></clipPath></defs>` +
    `<rect width="${W}" height="${H}" fill="${BG}"/><rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="#0e1420"/>`;
  // encabezado
  const pill = (x, y, t, col, fill, w) => `<rect x="${x}" y="${y}" width="${w}" height="26" rx="13" fill="${fill}" stroke="${col}" stroke-width="1"/><text x="${x + w / 2}" y="${y + 17.5}" fill="${col}" font-size="13" font-weight="700" text-anchor="middle">${t}</text>`;
  o += `<text x="${ml}" y="48" fill="${TXT}" font-size="32" font-weight="700">${esc(s.activo)}</text>` + pill(ml + 14 + Math.max(60, s.activo.length * 24), 26, M.tf, SUB, '#121826', 56) + pill(ml + 14 + Math.max(60, s.activo.length * 24) + 66, 26, L ? 'LONG' : 'SHORT', '#0b0f17', L ? UP : DN, 78) +
    `<text x="${ml}" y="76" fill="${SUB}" font-size="14">${M.nombre} · sesgo ${M.sesgo} ${L ? 'alcista' : 'bajista'} · rebote en ${esc(c.touched.map(x => x.n).join(' + '))} · ${s.rr.toFixed(1)}R</text>` +
    `<text x="${W - 20}" y="40" fill="${SUB}" font-size="13" text-anchor="end">${ahora} (Argentina)</text>`;
  for (let i = 0; i < 7; i++) o += `<rect x="${W - 20 - (7 - i) * 18}" y="52" width="14" height="14" rx="3" fill="${i < s.pts ? (L ? UP : DN) : '#1b2333'}"/>`;
  o += `<text x="${W - 20}" y="86" fill="${SUB}" font-size="12" text-anchor="end">calidad ${s.pts} de 7</text>`;
  // grilla y escala de precio (izquierda)
  const raw = (hi - lo) / 6, mag = 10 ** Math.floor(Math.log10(raw)), stepP = [1, 2, 2.5, 5, 10].map(m => m * mag).find(m => m >= raw) || raw;
  for (let p = Math.ceil(lo / stepP) * stepP; p < hi; p += stepP) { const y = Y(p); o += `<line x1="${ml}" x2="${xr}" y1="${y}" y2="${y}" stroke="#18202f" stroke-width="1"/><text x="${ml - 8}" y="${y + 4}" fill="#6b7a8f" font-size="11.5" text-anchor="end">${nf(p)}</text>`; }
  // separadores de día
  for (let i = 1; i < n; i++) if (dia(K[i].t) !== dia(K[i - 1].t)) o += `<line x1="${X(i) - slot / 2}" x2="${X(i) - slot / 2}" y1="${mt}" y2="${H - mb - volH - gap + ph * 0 + volH + gap - 0}" stroke="#1d2638" stroke-dasharray="2 5"/><text x="${X(i)}" y="${H - 8}" fill="#6b7a8f" font-size="11" text-anchor="middle">${dia(K[i].t)}</text>`;
  // perfil de volumen por precio (a la izquierda del gráfico) con el POC resaltado
  { const B = 44, bins = new Array(B).fill(0); for (const k of K) { const bi = Math.min(B - 1, Math.max(0, Math.floor((k.c - lo) / (hi - lo) * B))); bins[bi] += k.v; } const mx = Math.max(...bins) || 1, bh = ph / B, im = bins.indexOf(mx);
    bins.forEach((v, i) => { const w = v / mx * pw * .15, y = Y(lo + (i + 1) * (hi - lo) / B); o += `<rect x="${ml}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${(bh - 1).toFixed(1)}" fill="${i === im ? '#f5a524' : '#8ea0b8'}" opacity="${i === im ? .42 : .16}"/>`; }); }
  // zona de valor semanal
  const vah = c.levels.find(x => x.n === 'VAH semanal'), val = c.levels.find(x => x.n === 'VAL semanal');
  if (vah && val) { const t = Math.min(vah.p, hi), b = Math.max(val.p, lo); if (t > b) o += `<rect x="${ml}" y="${Y(t)}" width="${pw}" height="${Y(b) - Y(t)}" fill="#8ea0b8" opacity=".08" clip-path="url(#cp)"/><text x="${xr - 8}" y="${Math.max(Y(t), mt) + 15}" fill="#8ea0b8" font-size="11.5" text-anchor="end" opacity=".9">zona de valor semanal</text>`; }
  // niveles
  const tocados = new Set(c.touched.map(x => x.n)), items = [];
  o += '<g clip-path="url(#cp)">';
  for (const l of c.levels) { if (l.p < lo || l.p > hi) continue; const col = lcol(l.n), t = tocados.has(l.n), solid = /^POC|^VWAP/.test(l.n); o += `<line x1="${ml}" x2="${xr}" y1="${Y(l.p)}" y2="${Y(l.p)}" stroke="${col}" stroke-width="${t ? 2.2 : 1.1}" stroke-dasharray="${solid ? '' : '7 6'}" opacity="${t ? 1 : .62}"/>`; items.push({ y: Y(l.p), txt: `${l.n}  ${nf(l.p)}`, col, strong: t }); }
  o += '</g>';
  // proyección objetivo / stop
  const xe = X(c.idx), upBox = L ? [s.tp, s.entry] : [s.entry, s.tp], dnBox = L ? [s.entry, s.sl] : [s.sl, s.entry];
  o += `<rect x="${xe}" y="${Y(upBox[0])}" width="${xr - xe}" height="${Y(upBox[1]) - Y(upBox[0])}" fill="url(#gU)"/><rect x="${xe}" y="${Y(dnBox[0])}" width="${xr - xe}" height="${Y(dnBox[1]) - Y(dnBox[0])}" fill="url(#gD)"/>`;
  o += `<text x="${xr - 10}" y="${L ? Y(s.tp) + 17 : Y(s.tp) - 7}" fill="${UP}" font-size="12.5" font-weight="700" text-anchor="end">Objetivo ${sg(pcnt(s.tp, s.entry))} · ${s.rr.toFixed(1)}R</text><text x="${xr - 10}" y="${(L ? Y(s.sl) + 17 : Y(s.sl) - 8)}" fill="${DN}" font-size="12.5" font-weight="700" text-anchor="end">Stop ${sg(pcnt(s.sl, s.entry))} · 1R</text>`;
  // velas
  K.forEach((k, i) => { const up = k.c >= k.o, cl = up ? UP : DN, x = X(i); o += `<line x1="${x}" x2="${x}" y1="${Y(k.h)}" y2="${Y(k.l)}" stroke="${cl}" stroke-width="1.3"/><rect x="${x - bw / 2}" y="${Y(Math.max(k.o, k.c))}" width="${bw}" height="${Math.max(1.2, Math.abs(Y(k.o) - Y(k.c)))}" fill="${cl}" rx=".6"/>`; });
  // EMA50 del gráfico
  o += `<path d="${c.ema.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ')}" fill="none" stroke="#fb923c" stroke-width="1.5" opacity=".8" clip-path="url(#cp)"/>`;
  // línea de tendencia
  const pv = []; for (let i = 3; i < n - 3; i++) { let ok = true; for (let j = 1; j <= 3; j++) { if (L ? !(K[i].l < K[i - j].l && K[i].l < K[i + j].l) : !(K[i].h > K[i - j].h && K[i].h > K[i + j].h)) { ok = false; break; } } if (ok) pv.push(i); }
  let tl = null, tlTxt = 'Tendencia';
  for (let a = pv.length - 1; a > 0 && !tl; a--) { const i2 = pv[a], i1 = pv[a - 1]; if (i2 - i1 < 6) continue; const y1 = L ? K[i1].l : K[i1].h, y2 = L ? K[i2].l : K[i2].h; if (L ? y2 > y1 : y2 < y1) tl = { i1, y1, i2, y2 }; }
  const tag = (x, y, t, col) => `<rect x="${x - 4}" y="${y - 14}" width="${t.length * 6.6 + 12}" height="19" rx="4" fill="#0b0f17" opacity=".85"/><text x="${x + 2}" y="${y}" fill="${col}" font-size="12" font-weight="600">${t}</text>`;
  if (tl) { const m = (tl.y2 - tl.y1) / (tl.i2 - tl.i1), iE = n - 1 + 8, yE = tl.y1 + m * (iE - tl.i1); tlTxt = L ? 'Mínimos crecientes' : 'Máximos decrecientes'; o += `<line x1="${X(tl.i1)}" y1="${Y(tl.y1)}" x2="${X(iE)}" y2="${Y(yE)}" stroke="${TXT}" stroke-width="1.7" stroke-dasharray="9 6" opacity=".9" clip-path="url(#cp)"/><circle cx="${X(tl.i1)}" cy="${Y(tl.y1)}" r="4.2" fill="${BG}" stroke="${TXT}" stroke-width="1.6"/><circle cx="${X(tl.i2)}" cy="${Y(tl.y2)}" r="4.2" fill="${BG}" stroke="${TXT}" stroke-width="1.6"/>` + tag(X(tl.i1), Y(tl.y1) + (L ? 26 : -12), 'Tendencia · ' + tlTxt, TXT); }
  else { const N = Math.min(n, 60), xs = [...Array(N).keys()], ys = K.slice(-N).map(k => k.c), mx = (N - 1) / 2, my = ys.reduce((p, q) => p + q, 0) / N; let nu = 0, de = 0; xs.forEach((x, i) => { nu += (x - mx) * (ys[i] - my); de += (x - mx) ** 2; }); const m = de ? nu / de : 0, y0 = my - m * mx, i0 = n - N; tlTxt = 'regresión de 60 velas'; o += `<line x1="${X(i0)}" y1="${Y(y0)}" x2="${X(n - 1 + 8)}" y2="${Y(y0 + m * (N - 1 + 8))}" stroke="${TXT}" stroke-width="1.7" stroke-dasharray="9 6" opacity=".85" clip-path="url(#cp)"/>` + tag(X(i0), Math.min(Math.max(Y(y0) + 26, mt + 20), mt + ph - 8), 'Tendencia · ' + tlTxt, TXT); }
  // líneas y etiquetas de entrada / objetivo / stop
  o += `<line x1="${xe}" x2="${xr}" y1="${Y(s.entry)}" y2="${Y(s.entry)}" stroke="${TXT}" stroke-width="1.8"/><line x1="${xe}" x2="${xr}" y1="${Y(s.tp)}" y2="${Y(s.tp)}" stroke="${UP}" stroke-width="1.8"/><line x1="${xe}" x2="${xr}" y1="${Y(s.sl)}" y2="${Y(s.sl)}" stroke="${DN}" stroke-width="1.8"/>`;
  items.push({ y: Y(s.tp), txt: `Objetivo  ${nf(s.tp)}`, col: UP, fill: UP, dark: 1 }, { y: Y(s.entry), txt: `Entrada  ${nf(s.entry)}`, col: TXT, fill: TXT, dark: 1 }, { y: Y(s.sl), txt: `Stop  ${nf(s.sl)}`, col: DN, fill: DN, dark: 1 });
  items.sort((a, b) => a.y - b.y); let last = -99;
  for (const it of items) { const ly = Math.max(it.y, last + 19); last = ly; const x0 = xr + 8, w = mr - 16; o += `<path d="M${xr} ${it.y} L${x0} ${ly}" stroke="${it.col}" stroke-width=".9" opacity=".55"/><rect x="${x0}" y="${ly - 9}" width="${w}" height="18" rx="4" fill="${it.fill || '#121826'}" stroke="${it.col}" stroke-width="1"/><text x="${x0 + 8}" y="${ly + 4.3}" fill="${it.dark ? '#0b0f17' : it.col}" font-size="11.5" font-weight="${it.strong || it.dark ? 700 : 500}">${esc(it.txt)}</text>`; }
  // marca de la señal
  const xs0 = X(c.idx), ys0 = L ? Y(K[c.idx].l) + 16 : Y(K[c.idx].h) - 16;
  o += `<path d="${L ? `M${xs0} ${ys0 - 9}l-7 12h14z` : `M${xs0} ${ys0 + 9}l-7 -12h14z`}" fill="${L ? UP : DN}"/><text x="${xs0}" y="${L ? ys0 + 20 : ys0 - 14}" fill="${TXT}" font-size="11.5" font-weight="700" text-anchor="middle">Señal</text>`;
  // volumen de 3 colores
  const vmax = Math.max(...K.map(k => k.v)) || 1, vy = H - mb - volH;
  o += `<line x1="${ml}" x2="${xr}" y1="${vy + volH}" y2="${vy + volH}" stroke="#18202f"/>`;
  K.forEach((k, i) => { const cc = colorVol(k), col = cc === 'c' ? UP : cc === 'v' ? DN : '#6b7686', h = Math.max(1.5, k.v / vmax * volH); o += `<rect x="${X(i) - bw / 2}" y="${vy + volH - h}" width="${bw}" height="${h}" fill="${col}" opacity=".9"/>`; });
  o += `<text x="${ml + 2}" y="${vy - 4}" fill="#6b7a8f" font-size="11">Volumen por vela: <tspan fill="${UP}">compra</tspan> · <tspan fill="${DN}">venta</tspan> · <tspan fill="#8ea0b8">neutro</tspan></text>`;
  const stp = Math.ceil(n / 8); for (let i = 0; i < n; i += stp) o += `<text x="${X(i)}" y="${H - 22}" fill="#6b7a8f" font-size="11.5" text-anchor="middle">${arg(K[i].t)}</text>`;
  // leyenda y marca
  o += `<g font-size="12"><text x="${ml}" y="${mt - 14}" fill="#fb923c">— EMA50 ${M.tf}</text><text x="${ml + 112}" y="${mt - 14}" fill="#f5a524">— POC</text><text x="${ml + 166}" y="${mt - 14}" fill="#4aa3ff">— VWAP</text><text x="${ml + 232}" y="${mt - 14}" fill="${TXT}">- - Tendencia</text><text x="${ml + 330}" y="${mt - 14}" fill="#8ea0b8">▭ zona de valor</text><text x="${ml + 440}" y="${mt - 14}" fill="#f5a524" opacity=".8">▮ perfil de volumen</text></g>` +
    `<text x="${xr}" y="${H - 8}" fill="#4a566a" font-size="11" text-anchor="end">TheHaton · cuenta de práctica · no es asesoramiento</text></svg>`;
  return o;
}
// ── Paneles de flujo (precio, ETH/BTC, OI, CVD futuros, CVD spot, liquidaciones, funding) con lectura automática ──
async function datosPaneles(sym, tf = '30m', n = 96) {
  const par = sym === 'ETH' ? 'BTC' : 'ETH', F = s => getJSON(`https://fapi.binance.com/fapi/v1/klines?symbol=${s}USDT&interval=${tf}&limit=${n}`).then(d => d.map(k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], tb: +k[9] }))).catch(() => null);
  const [K, P, S, OI, FU] = await Promise.all([F(sym), F(par),
    getJSON(`https://api.binance.com/api/v3/klines?symbol=${sym}USDT&interval=${tf}&limit=${n}`).then(d => d.map(k => ({ t: +k[0], v: +k[5], tb: +k[9] }))).catch(() => null),
    getJSON(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${sym}USDT&period=${tf}&limit=${n}`).then(d => d.map(r => ({ t: +r.timestamp, v: +r.sumOpenInterestValue }))).catch(() => null),
    getJSON(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${sym}USDT&limit=40`).then(d => d.map(r => ({ t: +r.fundingTime, v: +r.fundingRate * 100 }))).catch(() => null)]);
  if (!K || K.length < 40) return null;
  return { sym, par, tf, K, P, S, OI, FU };
}
function leerPaneles(D) {
  const { K, S, OI, FU } = D, n = K.length, ch = a => a[a.length - 1] / a[0] - 1;
  const cum = a => { let s = 0; return a.map(k => (s += 2 * k.tb - k.v)); };
  const cf = cum(K), cs = S && S.length >= n - 4 ? cum(S.slice(-n)) : null, N = [];
  const px = ch(K.map(k => k.c)) * 100, h = n >> 1;
  // liquidaciones estimadas: caída de OI en velas con rango grande (el dato real de liquidaciones no tiene histórico público)
  const liq = []; if (OI && OI.length >= n - 4) { const rg = K.map(k => (k.h - k.l) / k.c), m = rg.reduce((a, b) => a + b, 0) / n; OI.slice(-n).forEach((o, i, A) => { const kk = K[K.length - A.length + i], d = i ? o.v - A[i - 1].v : 0; liq.push({ t: kk.t, v: d < 0 && (kk.h - kk.l) / kk.c > m * 1.3 ? d : 0, s: kk.c >= kk.o ? 'cortos' : 'largos' }); }); }
  if (OI && OI.length > 10) { const o = ch(OI.map(x => x.v)) * 100;
    if (Math.abs(o) < 0.4) N.push(['oi', 'OI estable: no entra ni sale apalancamiento']); else if (o > 0 && px < -0.2) N.push(['oi', 'OI sube con precio cayendo = cortos entrando en mínimos']); else if (o > 0) N.push(['oi', 'OI sube con precio subiendo = suba con apalancamiento nuevo']); else if (px > 0.2) N.push(['oi', 'OI baja con precio subiendo = suba por cierre de cortos']); else N.push(['oi', 'OI baja con precio cayendo = limpieza de largos']); }
  const lo1 = Math.min(...K.slice(0, h).map(k => k.l)), lo2 = Math.min(...K.slice(h).map(k => k.l)), hi1 = Math.max(...K.slice(0, h).map(k => k.h)), hi2 = Math.max(...K.slice(h).map(k => k.h));
  const cmin1 = Math.min(...cf.slice(0, h)), cmin2 = Math.min(...cf.slice(h)), cmax1 = Math.max(...cf.slice(0, h)), cmax2 = Math.max(...cf.slice(h));
  N.push(['cf', lo2 < lo1 && cmin2 > cmin1 ? 'Divergencia alcista de CVD: el precio hace mínimo más bajo y las ventas pierden fuerza' : hi2 > hi1 && cmax2 < cmax1 ? 'Divergencia bajista de CVD: el precio hace máximo más alto sin compras que lo respalden' : 'Sin divergencias de CVD']);
  if (cs) { const a = Math.sign(cf[n - 1] - cf[n - 13]), b = Math.sign(cs[n - 1] - cs[n - 13]); N.push(['cs', a === b ? (a > 0 ? 'Spot y futuros compran juntos: flujo sano' : 'Spot y futuros venden juntos') : (b > 0 ? 'Spot compra y futuros venden: acumulación en spot' : 'Futuros compran y spot vende: suba frágil, impulsada por apalancamiento')]); }
  const rec = liq.slice(-6).reduce((a, b) => a + b.v, 0); const gr = liq.length ? Math.min(...liq.map(x => x.v)) : 0;
  if (liq.length) N.push(['liq', rec < gr * 0.5 && rec < 0 ? 'Inicio de liquidaciones en las últimas velas' : 'Sin liquidaciones fuertes recientes']);
  if (FU && FU.length) { const f = FU[FU.length - 1].v; N.push(['fu', f <= 0.003 ? 'Funding bajo o negativo: posicionamiento corto, combustible para un squeeze' : f >= 0.03 ? 'Funding alto: largos muy cargados, riesgo de barrida' : 'Funding neutro']); }
  return { N, cf, cs, liq };
}
function graficoPaneles(D, s) {
  const { K, P } = D, R = leerPaneles(D), nt = Object.fromEntries(R.N), n = K.length, W = 1280, ml = 20, mr = 110, pw = W - ml - mr;
  const hs = [310, 150, 120, 120, 120, 100, 100], gap = 6, top = 62; let H = top + hs.reduce((a, b) => a + b + gap, 0) + 30;
  const UP = '#26c6a2', DN = '#ef5a6b', SUB = '#8b98a8', TXT = '#e6edf3', xr = ml + pw, slot = pw / (n + 4), X = i => ml + (i + .5) * slot;
  const fm = v => v < 0 ? '−' + fm(-v) : v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : (+v).toFixed(Math.abs(v) < 10 ? 3 : 1);
  const arg = t => new Date(t).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hour12: false });
  let o = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="DejaVu Sans, Arial, sans-serif"><rect width="${W}" height="${H}" fill="#0b0f17"/>`;
  o += `<text x="${ml}" y="26" fill="${TXT}" font-size="20" font-weight="700">${D.sym}/USDT · ${D.tf} · panorama de flujo</text><text x="${ml}" y="46" fill="${SUB}" font-size="12.5">Precio, ${D.par}, interés abierto, CVD de futuros y spot, liquidaciones estimadas y funding, con la lectura de cada panel</text>`;
  let y = top;
  const pane = (h, titulo, val, fn, nota, rango) => { // rango [min,max]
    const [a, b] = rango, Y = v => y + 8 + (b - v) / ((b - a) || 1) * (h - 16);
    o += `<rect x="${ml}" y="${y}" width="${pw}" height="${h}" fill="#0f1420" stroke="#1d2535"/>`;
    for (let g = 0; g <= 2; g++) { const v = a + (b - a) * g / 2; o += `<line x1="${ml}" x2="${xr}" y1="${Y(v)}" y2="${Y(v)}" stroke="#18202f"/><text x="${xr + 8}" y="${Y(v) + 4}" fill="#5d6b80" font-size="11">${fm(v)}</text>`; }
    o += `<text x="${ml + 8}" y="${y + 17}" fill="${SUB}" font-size="12">${titulo}${val != null ? `  <tspan fill="${TXT}" font-weight="700">${val}</tspan>` : ''}</text>` + fn(Y);
    if (nota) o += `<text x="${xr - 10}" y="${y + h - 10}" fill="#6aa8ff" font-size="14" font-weight="700" text-anchor="end">${nota}</text>`; y += h + gap; };
  const line = (arr, Y, col) => `<polyline fill="none" stroke="${col}" stroke-width="2" points="${arr.map((v, i) => `${X(n - arr.length + i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ')}"/>`;
  const velas = (Kx, Y) => Kx.map((k, i) => { const up = k.c >= k.o, c = up ? UP : DN, w = Math.max(2, slot * .62); return `<line x1="${X(i)}" x2="${X(i)}" y1="${Y(k.h)}" y2="${Y(k.l)}" stroke="${c}"/><rect x="${X(i) - w / 2}" y="${Y(Math.max(k.o, k.c))}" width="${w}" height="${Math.max(1, Math.abs(Y(k.o) - Y(k.c)))}" fill="${c}"/>`; }).join('');
  const rg = Kx => [Math.min(...Kx.map(k => k.l)), Math.max(...Kx.map(k => k.h))];
  let r1 = rg(K); if (s) { r1 = [Math.min(r1[0], s.sl), Math.max(r1[1], s.tp)]; } const pd = (r1[1] - r1[0]) * .05; r1 = [r1[0] - pd, r1[1] + pd];
  pane(hs[0], `${D.sym}/USDT`, fm(K[n - 1].c), Y => velas(K, Y) + (s ? [[s.tp, UP, 'Objetivo'], [s.entry, '#e6edf3', 'Entrada'], [s.sl, DN, 'Stop']].map(([p, c, t]) => `<line x1="${ml}" x2="${xr}" y1="${Y(p)}" y2="${Y(p)}" stroke="${c}" stroke-dasharray="6 4" opacity=".8"/><text x="${xr - 6}" y="${Y(p) - 4}" fill="${c}" font-size="12" font-weight="700" text-anchor="end">${t} ${fm(p)}</text>`).join('') : ''), null, r1);
  if (P && P.length >= n - 4) { const Pk = P.slice(-n); pane(hs[1], `${D.par}/USDT`, fm(Pk[Pk.length - 1].c), Y => velas(Pk, Y), null, rg(Pk)); }
  const sr = a => { const m = Math.min(...a), M = Math.max(...a), p = (M - m) * .1 || 1; return [m - p, M + p]; };
  if (D.OI && D.OI.length > 10) { const a = D.OI.slice(-n).map(x => x.v); pane(hs[2], 'Interés abierto (USD)', fm(a[a.length - 1]), Y => line(a, Y, '#8fd3c8'), nt.oi, sr(a)); }
  pane(hs[3], 'CVD futuros', fm(R.cf[n - 1]), Y => line(R.cf, Y, '#f59e0b'), nt.cf, sr(R.cf));
  if (R.cs) pane(hs[4], 'CVD spot', fm(R.cs[n - 1]), Y => line(R.cs, Y, '#b4727f'), nt.cs, sr(R.cs));
  if (R.liq.length) { const mx = Math.max(1, ...R.liq.map(x => -x.v)); pane(hs[5], 'Liquidaciones estimadas (caída de OI en velas fuertes)', null, Y => R.liq.map((x, i) => x.v ? `<rect x="${X(i) - 2.5}" y="${Y(0)}" width="5" height="${Math.max(2, -x.v / mx * (hs[5] - 40))}" fill="${x.s === 'largos' ? DN : UP}" opacity=".9"/>` : '').join(''), nt.liq, [-mx, 0]); }
  if (D.FU && D.FU.length) { const a = D.FU, m = Math.min(0, ...a.map(f => f.v)), M = Math.max(0.01, ...a.map(f => f.v)); pane(hs[6], 'Funding (cada 8 h, %)', a[a.length - 1].v.toFixed(4) + '%', Y => a.map(f => { const i = K.findIndex(k => k.t >= f.t); if (i < 0) return ''; const w = Math.min(slot * 15, xr - X(i)); return `<rect x="${X(i)}" y="${Math.min(Y(f.v), Y(0))}" width="${w}" height="${Math.max(1.5, Math.abs(Y(f.v) - Y(0)))}" fill="${f.v >= 0 ? '#79c58a' : DN}" opacity=".85"/>`; }).join(''), nt.fu, [m, M]); }
  const st = Math.ceil(n / 8); for (let i = 0; i < n; i += st) o += `<text x="${X(i)}" y="${H - 12}" fill="#6b7a8f" font-size="11.5" text-anchor="middle">${arg(K[i].t)}</text>`;
  return o + '</svg>';
}
async function enviarPaneles(sym, s, titulo) {
  try { const D = await datosPaneles(sym); if (!D) return false; const R = leerPaneles(D); const png = await svgAPng(graficoPaneles(D, s)); if (!png) return false;
    const cap = `<b>${esc(titulo || sym + ' · panorama de flujo')}</b>\n` + R.N.map(x => '• ' + esc(x[1])).join('\n') + '\n<i>Liquidaciones: estimadas por caída de OI; no hay histórico público de liquidaciones reales.</i>';
    return await sendTelegramImagen(png, cap.slice(0, 1000)); } catch (e) { console.error('paneles:', e.message); return false; }
}
async function enviarEntrada(s, S) {
  const eq = cuenta(S), cap = captionEntrada(s, eq);
  let png = null; try { png = await svgAPng(graficoSenal(s)); } catch (e) { console.error('gráfico de señal:', e.message); }
  let ok = false; if (png && BOT_TOKEN && CHAT_ID) ok = await sendTelegramImagen(png, cap);
  if (!ok) await enviar(cap);
  if (['BTC', 'ETH', 'SOL', 'BNB', 'XRP'].includes(s.activo)) await enviarPaneles(s.activo, s, s.activo + ' · flujo detrás de la señal');
}
function msgCierre(t, ev, eq0, eq1) {
  const M = MODOS[t.modo], R = ev.r, L = t.dir === 'L', pnl = eq1 - eq0, salida = ev.salida;
  const tit = R > 0 ? 'Objetivo alcanzado' : R < 0 ? 'Stop ejecutado' : ev.motivo === 'break-even' ? 'Cerrada en break-even' : 'Cerrada por tiempo';
  return `<b>${L ? '▲' : '▼'} ${esc(t.activo)} ${L ? 'LONG' : 'SHORT'} · ${M.nombre}</b>\n<b>${tit}</b>: <b>${R > 0 ? '+' : ''}${R.toFixed(1)}R</b> (${pnl >= 0 ? '+' : '−'}${Math.abs(pnl).toFixed(2)} USD)\n` +
    `Entrada ${fmt(t.entry)} → salida ${fmt(salida)} · duró ${dur(Date.now() - t.ts)}\nCuenta de práctica: <b>${eq1.toFixed(2)} USD</b> (${sg(pcnt(eq1, 1000))})`;
}
// ── Estado ─────────────────────────────────────────────────────────────────
function estadisticas(cerr, desde = 0) {
  const o = {}; for (const t of cerr.filter(x => x.cierre >= desde)) { const m = (o[t.modo] ||= { n: 0, g: 0, p: 0, be: 0, R: 0 }); m.n++; m.R += t.r; if (t.r > 0) m.g++; else if (t.r < 0) m.p++; else m.be++; } return o;
}
function resumenSemanal(S) {
  const desde = Date.now() - 7 * 864e5, st = estadisticas(S.cerradas, desde), all = estadisticas(S.cerradas);
  const lin = (nombre, m) => m ? `${nombre}: ${m.n} op · ${m.g} ganadas / ${m.p} perdidas · <b>${m.R >= 0 ? '+' : ''}${m.R.toFixed(1)}R</b>` : `${nombre}: sin operaciones`;
  const tot = Object.values(all).reduce((s, m) => ({ n: s.n + m.n, R: s.R + m.R }), { n: 0, R: 0 });
  return `<b>Resumen semanal · TheHaton</b>\nCuenta de práctica: <b>${cuenta(S).toFixed(2)} USD</b> (${sg(pcnt(cuenta(S), 1000))})\n\n` + Object.keys(MODOS).map(k => lin(MODOS[k].nombre, st[k])).join('\n') + `\nAcumulado: ${tot.n} op · ${tot.R >= 0 ? '+' : ''}${tot.R.toFixed(1)}R`;
}

let BALL = undefined;
async function ballenas() { if (BALL === undefined) { try { BALL = await posicionesBallenas({ top: 40, minUsd: 1e6 }); } catch (e) { BALL = null; } } return BALL; }
async function netBallenas(nombre) { const b = await ballenas(); if (!b) return null; const key = nombre === 'Oro' ? 'ORO' : nombre; let net = 0; for (const p of Object.values(b)) if (p.a === key) net += p.lado === 'LONG' ? p.usd : -p.usd; return net; }

// ── Principal ──────────────────────────────────────────────────────────────
async function run(state) {
  const S = state.h2 = { abiertas: [], cerradas: [], visto: {}, enfriar: {}, semana: '', ...(state.h2 || {}) }; const now = Date.now(); const hace = (S.abiertas || []).length;
  const bajar = async a => { const D = {}; const tfs = a.k === 'c' ? ['5m', '15m', '1h', '4h', '1d'] : ['1h', '4h', '1d']; const lim = { '5m': 300, '15m': 300, '1h': 800, '4h': 300, '1d': 300 }; await Promise.all(tfs.map(async tf => { D[tf] = await klines(a, tf, lim[tf]); })); if (a.k === 'c' && D['1h']) { const par = a.s; const [lv, lt, oiR, spot] = await Promise.all([nivelesLiquidacion(a.s, D['1h']).catch(() => null), liquidezTocada(a.s).catch(() => null), getJSON(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${par}&period=1h&limit=500`).catch(() => null), getJSON(`https://api.binance.com/api/v3/klines?symbol=${par}&interval=1h&limit=48`).then(d => d.map(k => ({ t: +k[0], v: +k[5], tb: +k[9] }))).catch(() => null)]); const oe = oiEntrada(D['1h'], oiR); D.flu = flujo(D['1h'], spot, oiR); D.extra = []; if (lv && lv.longsAbajo) D.extra.push({ n: 'Liquidez longs', p: lv.longsAbajo.p }); if (lv && lv.shortsArriba) D.extra.push({ n: 'Liquidez shorts', p: lv.shortsArriba.p }); if (oe && oe.largos) D.extra.push({ n: 'OI largos', p: oe.largos }); if (oe && oe.cortos) D.extra.push({ n: 'OI cortos', p: oe.cortos }); D.lt = lt; } return D; };
  let bloqueoMacro = false; try { bloqueoMacro = calendarioMacro().proximos.some(e => (e.impacto === 'MUY ALTO' || e.impacto === 'ALTO') && e.horas < 2 && e.horas > -1); } catch (e) {}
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
        const eq0 = cuenta(S); ev.salida = ev.motivo === 'objetivo' ? t.tp : ev.motivo === 'stop' ? t.sl0 : ev.motivo === 'break-even' ? t.entry : D['1h'][D['1h'].length - 1].c;
        S.abiertas = S.abiertas.filter(x => x !== t); S.cerradas.push({ ...t, r: +ev.r.toFixed(2), motivo: ev.motivo, cierre: now, salida: ev.salida });
        if (ev.r < 0) S.enfriar[a.n] = now + 2 * 36e5;
        await enviar(msgCierre(t, ev, eq0, cuenta(S)));
      }
    }
    // 2) buscar señales nuevas (no con un dato macro fuerte cerca: desde 2 h antes hasta 1 h después)
    if (bloqueoMacro) continue;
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
      { const { ctx, ...liviana } = s; S.abiertas.push({ ...liviana, sl0: s.sl }); } await enviarEntrada(s, S);
    }
  }
  // 3) resumen semanal (domingo ~18 ART = 21 UTC), una sola vez
  const d = new Date(); const sem = d.toISOString().slice(0, 10);
  if (d.getUTCDay() === 0 && d.getUTCHours() >= 21 && S.semana !== sem) { S.semana = sem; await enviar(resumenSemanal(S)); }
  console.log(`haton2: abiertas ${hace}→${S.abiertas.length}, cerradas ${S.cerradas.length}`);
}


  // Contexto nuevo para el análisis diario: zonas de valor (zona gris), VWAP, OI por entrada, flujo futuros vs spot
  async function contexto(sym) {
    const a = { n: sym, s: sym + 'USDT', k: 'c' }, h1 = await klines(a, '1h', 800); if (!h1 || h1.length < 200) return null;
    const now = h1[h1.length - 1].t, px = h1[h1.length - 1].c, zonas = [];
    for (const [nm, ini] of [['día', dayStart(now)], ['semana', weekStart(now)], ['mes', monthStart(now)]]) { const pf = perfil(h1.filter(k => k.t >= ini)); if (pf) zonas.push({ nm, ...pf }); }
    const [oiR, spot] = await Promise.all([getJSON(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${a.s}&period=1h&limit=500`).catch(() => null), getJSON(`https://api.binance.com/api/v3/klines?symbol=${a.s}&interval=1h&limit=48`).then(d => d.map(k => ({ t: +k[0], v: +k[5], tb: +k[9] }))).catch(() => null)]);
    return { px, zonas, vwap7: vwap(h1.slice(-168)), vwap30: vwap(h1.slice(-720)), oe: oiEntrada(h1, oiR), flu: flujo(h1, spot, oiR) };
  }
  return { run, contexto, enviarPaneles, datosPaneles, leerPaneles, graficoPaneles, klines, perfil, colorVol, atr, fmt, esc, pcnt, sg };
})();

// ═══════════ NOTICIAS MACRO: aviso previo con gráfico + reacción posterior ═══════════
async function fredSerie(id){
  try{ const t = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}`, { signal: AbortSignal.timeout(12000) }).then(r => r.text());
    return t.trim().split('\n').slice(1).map(l => l.split(',')).filter(r => r[1] && r[1] !== '.').map(r => ({ d: r[0], v: +r[1] })); }catch(e){ return null; }
}
async function estadoFed(){
  const [up, lo, cpi, un, y10] = await Promise.all(['DFEDTARU','DFEDTARL','CPIAUCSL','UNRATE','DGS10'].map(fredSerie));
  const L = [];
  if(up && lo && up.length && lo.length){ const u = up.at(-1).v, l = lo.at(-1).v; let i = up.length - 1; while(i > 0 && up[i].v === u) i--; const dif = u - up[i].v, cuando = up[i + 1] ? up[i + 1].d : null;
    L.push(`Tasa ${l.toFixed(2)}–${u.toFixed(2)}%` + (dif && cuando ? ` (última variación ${dif > 0 ? '+' : '−'}${Math.abs(dif).toFixed(2)} pp el ${cuando})` : '')); }
  if(cpi && cpi.length > 13) L.push(`inflación ${((cpi.at(-1).v / cpi.at(-13).v - 1) * 100).toFixed(1)}% anual`);
  if(un && un.length) L.push(`desempleo ${un.at(-1).v.toFixed(1)}%`);
  if(y10 && y10.length) L.push(`bono a 10 años ${y10.at(-1).v.toFixed(2)}%`);
  return L.length ? L.join(' · ') : null;
}
const _dstUS = d => { const y = d.getUTCFullYear(), nth = (m, n) => { const f = new Date(Date.UTC(y, m, 1)).getUTCDay(); return 1 + ((7 - f) % 7) + (n - 1) * 7; }; return d >= Date.UTC(y, 2, nth(2, 2), 7) && d < Date.UTC(y, 10, nth(10, 1), 6); };
const FOMC_DEC = ['2026-01-28','2026-03-18','2026-04-29','2026-06-17','2026-07-29','2026-09-16','2026-10-28','2026-12-09','2027-01-27','2027-03-17','2027-04-28','2027-06-09','2027-07-28','2027-09-15','2027-10-27','2027-11-17'];
const fomcTs = f => Date.parse(f + (_dstUS(new Date(f + 'T12:00:00Z')) ? 'T18:00:00Z' : 'T19:00:00Z'));
async function reaccionBTC(ts){
  try{ const r = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1h&startTime=${ts - 36e5}&limit=27`, { signal: AbortSignal.timeout(12000) }); if(!r.ok) return null;
    const k = (await r.json()).map(x => ({ t: +x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4] })); if(k.length < 26) return null;
    const p0 = k[0].o, pe = k[1].o, hi = Math.max(...k.slice(1).map(x => x.h)), lo = Math.min(...k.slice(1).map(x => x.l));
    return { m1: (k[2].c / pe - 1) * 100, m24: (k[25].c / pe - 1) * 100, rango: (hi - lo) / pe * 100, pre: (pe / p0 - 1) * 100 }; }catch(e){ return null; }
}
const ESCENARIOS = [
  [/FOMC|tasas de la Fed/i, ['Recorta tasas o su tono anticipa recortes próximos', 'Mantiene las tasas y repite el mensaje anterior', 'Sube tasas o avisa que no habrá recortes por un tiempo']],
  [/Minutas/i, ['Los miembros discuten recortes o ven la inflación bajo control', 'Sin novedades respecto a la reunión', 'Varios piden mantener tasas altas o subirlas']],
  [/CPI|inflaci/i, ['Inflación menor a la esperada: la Fed gana margen para bajar tasas', 'En línea con lo esperado: casi no mueve', 'Inflación mayor a la esperada: la Fed se mantiene dura']],
  [/Empleo|NFP/i, ['Empleo algo más flojo de lo esperado, sin señales de recesión: abre la puerta a recortes', 'En línea con lo esperado', 'Empleo muy fuerte: la Fed mantiene tasas altas (o muy débil: miedo a recesión)']],
  [/PMI/i, ['Actividad mejor de lo esperado sin presión de precios', 'En línea', 'Actividad floja o precios que se aceleran']],
];
function graficoNoticia(d){
  const K = d.candles, n = K.length, W = 1280, H = 780, ml = 66, mr = 206, mt = 142, mb = 40, volH = 70, gap = 16;
  const extra = Math.max(10, Math.min(40, Math.ceil(d.horas) + 8)), pw = W - ml - mr, ph = H - mt - mb - volH - gap, xr = ml + pw;
  const UP = '#26c6a2', DN = '#ef5a6b', TXT = '#e6edf3', SUB = '#8b98a8', BG = '#0b0f17', AMB = '#f5a524';
  const px = K[n - 1].c, reg = d.rangoPct ? px * d.rangoPct / 200 : px * 0.015;
  let lo = Math.min(...K.map(k => k.l), px - reg), hi = Math.max(...K.map(k => k.h), px + reg); const pad = (hi - lo) * 0.07; lo -= pad; hi += pad;
  const slot = pw / (n + extra), X = i => ml + (i + .5) * slot, Y = p => mt + (hi - p) / (hi - lo) * ph, bw = Math.max(2, slot * .62), idxT = t => (t - K[0].t) / 36e5;
  const hh = t => new Date(t).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hour12: false });
  const dd = t => new Date(t).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit' });
  const nf = p => p >= 1000 ? p.toLocaleString('en-US', { maximumFractionDigits: 0 }) : p.toFixed(2);
  const e = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  let o = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="DejaVu Sans, Arial, sans-serif"><defs><clipPath id="cp"><rect x="${ml}" y="${mt}" width="${pw}" height="${ph}"/></clipPath></defs><rect width="${W}" height="${H}" fill="${BG}"/><rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="#0e1420"/>`;
  const pill = (x, y, t, col, fill, w) => `<rect x="${x}" y="${y}" width="${w}" height="26" rx="13" fill="${fill}" stroke="${col}"/><text x="${x + w / 2}" y="${y + 17.5}" fill="${col}" font-size="13" font-weight="700" text-anchor="middle">${t}</text>`;
  const imp = d.impacto === 'MUY ALTO' ? DN : AMB;
  o += `<text x="${ml}" y="48" fill="${TXT}" font-size="30" font-weight="700">BTC · 1h</text>` + pill(ml + 200, 26, 'IMPACTO ' + e(d.impacto), '#0b0f17', imp, 150) +
    `<text x="${ml}" y="78" fill="${TXT}" font-size="17" font-weight="600">${e(d.nombre)}</text><text x="${ml}" y="100" fill="${SUB}" font-size="13">${e(d.cuando)}${d.exacta ? '' : ' (fecha estimada)'}</text>` +
    `<text x="${W - 20}" y="40" fill="${SUB}" font-size="13" text-anchor="end">${e(d.faltan)}</text>`;
  const raw = (hi - lo) / 6, mag = 10 ** Math.floor(Math.log10(raw)), stp = [1, 2, 2.5, 5, 10].map(m => m * mag).find(m => m >= raw) || raw;
  for (let p = Math.ceil(lo / stp) * stp; p < hi; p += stp) o += `<line x1="${ml}" x2="${xr}" y1="${Y(p)}" y2="${Y(p)}" stroke="#18202f"/><text x="${ml - 8}" y="${Y(p) + 4}" fill="#6b7a8f" font-size="11.5" text-anchor="end">${nf(p)}</text>`;
  for (let i = 1; i < n; i++) if (dd(K[i].t) !== dd(K[i - 1].t)) o += `<line x1="${X(i) - slot / 2}" x2="${X(i) - slot / 2}" y1="${mt}" y2="${H - mb - 12}" stroke="#1d2638" stroke-dasharray="2 5"/><text x="${X(i)}" y="${H - 8}" fill="#6b7a8f" font-size="11" text-anchor="middle">${dd(K[i].t)}</text>`;
  const items = [];
  o += '<g clip-path="url(#cp)">';
  for (const l of d.levels) { if (l.p < lo || l.p > hi) continue; const c = /^POC/.test(l.n) ? AMB : '#8ea0b8'; o += `<line x1="${ml}" x2="${xr}" y1="${Y(l.p)}" y2="${Y(l.p)}" stroke="${c}" stroke-width="${/^POC/.test(l.n) ? 1.4 : 1}" stroke-dasharray="${/^POC/.test(l.n) ? '' : '7 6'}" opacity=".7"/>`; items.push({ y: Y(l.p), t: `${l.n}  ${nf(l.p)}`, c }); }
  o += '</g>';
  // eventos pasados del mismo tipo (con su reacción) y el evento que viene
  for (const [pi, p] of (d.pasados || []).entries()) { const i = idxT(p.ts); if (i < 0 || i > n) continue; const x = X(i), col = p.m24 >= 0 ? UP : DN; o += `<line x1="${x}" x2="${x}" y1="${mt}" y2="${mt + ph}" stroke="${col}" stroke-width="1.2" stroke-dasharray="4 5" opacity=".7"/><text x="${x + 5}" y="${mt + 16 + (pi % 2) * 16}" fill="${col}" font-size="11.5" font-weight="700">${dd(p.ts)} · ${p.m24 >= 0 ? '+' : '−'}${Math.abs(p.m24).toFixed(1)}% en 24 h</text>`; }
  const xe = X(idxT(d.ts)); o += `<rect x="${xe - slot}" y="${mt}" width="${slot * 2}" height="${ph}" fill="${imp}" opacity=".13"/><line x1="${xe}" x2="${xe}" y1="${mt}" y2="${mt + ph}" stroke="${imp}" stroke-width="2"/><text x="${xe - 8}" y="${mt + ph - 12}" fill="${imp}" font-size="13" font-weight="700" text-anchor="end">${e(d.corto)} · ${hh(d.ts)} (ARG)</text>`;
  // rango típico tras el evento
  const ry = [px + reg, px - reg]; o += ry.map(p => `<line x1="${xe}" x2="${xr}" y1="${Y(p)}" y2="${Y(p)}" stroke="${TXT}" stroke-width="1.3" stroke-dasharray="6 6" opacity=".75"/>`).join('') + `<rect x="${xe}" y="${Y(px + reg)}" width="${xr - xe}" height="${Y(px - reg) - Y(px + reg)}" fill="${TXT}" opacity=".05"/><text x="${xr - 8}" y="${Y(px + reg) + 17}" fill="${TXT}" font-size="12" text-anchor="end">Rango típico tras el dato ±${(d.rangoPct ? d.rangoPct / 2 : 1.5).toFixed(1)}% (${d.rangoPct ? 'promedio de eventos pasados' : 'estimado'})</text>`;
  K.forEach((k, i) => { const up = k.c >= k.o, c = up ? UP : DN, x = X(i); o += `<line x1="${x}" x2="${x}" y1="${Y(k.h)}" y2="${Y(k.l)}" stroke="${c}" stroke-width="1.3"/><rect x="${x - bw / 2}" y="${Y(Math.max(k.o, k.c))}" width="${bw}" height="${Math.max(1.2, Math.abs(Y(k.o) - Y(k.c)))}" fill="${c}" rx=".6"/>`; });
  o += `<line x1="${ml}" x2="${xe}" y1="${Y(px)}" y2="${Y(px)}" stroke="${TXT}" stroke-width="1" stroke-dasharray="2 4" opacity=".6"/>`;
  items.push({ y: Y(px), t: `Ahora  ${nf(px)}`, c: TXT, f: TXT, dk: 1 });
  items.sort((a, b) => a.y - b.y); let last = -99;
  for (const it of items) { const ly = Math.max(it.y, last + 19); last = ly; o += `<path d="M${xr} ${it.y} L${xr + 8} ${ly}" stroke="${it.c}" stroke-width=".9" opacity=".55"/><rect x="${xr + 8}" y="${ly - 9}" width="${mr - 16}" height="18" rx="4" fill="${it.f || '#121826'}" stroke="${it.c}"/><text x="${xr + 16}" y="${ly + 4.3}" fill="${it.dk ? '#0b0f17' : it.c}" font-size="11.5" font-weight="${it.dk ? 700 : 500}">${e(it.t)}</text>`; }
  const vm = Math.max(...K.map(k => k.v)) || 1, vy = H - mb - volH; o += `<line x1="${ml}" x2="${xr}" y1="${vy + volH}" y2="${vy + volH}" stroke="#18202f"/>`;
  K.forEach((k, i) => { const cc = d.colorVol(k), c = cc === 'c' ? UP : cc === 'v' ? DN : '#6b7686', h = Math.max(1.5, k.v / vm * volH); o += `<rect x="${X(i) - bw / 2}" y="${vy + volH - h}" width="${bw}" height="${h}" fill="${c}" opacity=".9"/>`; });
  const stp2 = Math.ceil(n / 8); for (let i = 0; i < n; i += stp2) o += `<text x="${X(i)}" y="${H - 22}" fill="#6b7a8f" font-size="11.5" text-anchor="middle">${hh(K[i].t)}</text>`;
  o += `<text x="${ml}" y="${vy - 4}" fill="#6b7a8f" font-size="11">Volumen por vela: <tspan fill="${UP}">compra</tspan> · <tspan fill="${DN}">venta</tspan> · <tspan fill="#8ea0b8">neutro</tspan></text><text x="${xr}" y="${H - 8}" fill="#4a566a" font-size="11" text-anchor="end">TheHaton · informativo, no es asesoramiento</text><text x="${ml}" y="${mt - 12}" fill="${SUB}" font-size="12">Franja = ventana de volatilidad del dato (±1 h) · líneas verde/rojo = eventos pasados del mismo tipo</text></svg>`;
  return o;
}
function evTs(ev){ const m = /(\d\d):(\d\d)/.exec(ev.hora); return Date.parse(ev.fecha + `T${m[1]}:${m[2]}:00Z`); }
const argTxt = ts => new Date(ts).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hour12: false }) + ' (hora Argentina)';
async function runNoticias(state){
  if(process.env.NOTICIAS_OFF === '1') return;
  state.noticias = state.noticias || { pre: {}, post: {} };
  let cal; try{ cal = calendarioMacro(); }catch(e){ return; }
  const IMPORTANTES = e => e.impacto === 'MUY ALTO' || e.impacto === 'ALTO';
  // ── Aviso previo: una sola vez por evento, cuando faltan 20 horas o menos ──
  const ev = (cal.proximos || []).find(e => IMPORTANTES(e) && e.horas > 0 && e.horas <= 20 && !state.noticias.pre[e.fecha + e.nombre]);
  if(ev){
    const clave = ev.fecha + ev.nombre; state.noticias.pre[clave] = Date.now();
    try{
      const ts = evTs(ev), esFomc = /FOMC/.test(ev.nombre);
      const [fed, h1] = await Promise.all([estadoFed(), H2.klines({ n: 'BTC', s: 'BTCUSDT', k: 'c' }, '1h', 800)]);
      if(!h1 || h1.length < 200) throw new Error('sin velas');
      // reacción en las últimas decisiones del mismo tipo (solo FOMC: fechas exactas)
      let pasados = [];
      if(esFomc){ const prev = FOMC_DEC.map(fomcTs).filter(t => t < Date.now() - 30 * 36e5).slice(-4); const R = await Promise.all(prev.map(reaccionBTC)); pasados = prev.map((t, i) => R[i] ? { ts: t, ...R[i] } : null).filter(Boolean); }
      const rangoPct = pasados.length >= 2 ? pasados.reduce((s, p) => s + p.rango, 0) / pasados.length : null;
      const now = h1[h1.length - 1].t, pr = (a, b) => H2.perfil(h1.filter(k => k.t >= a)), ds = Math.floor(now / 864e5) * 864e5, dow = (new Date(ds).getUTCDay() + 6) % 7;
      const levels = []; { const pw = pr(ds - dow * 864e5), pd = pr(ds); if(pw){ levels.push({ n: 'POC semanal', p: pw.poc }, { n: 'VAH semanal', p: pw.vah }, { n: 'VAL semanal', p: pw.val }); } if(pd) levels.push({ n: 'POC diario', p: pd.poc }); }
      const faltan = ev.horas < 1 ? 'en menos de 1 hora' : `faltan ${ev.horas.toFixed(0)} h`;
      const corto = esFomc ? 'FOMC' : /CPI/.test(ev.nombre) ? 'CPI' : /Empleo/.test(ev.nombre) ? 'NFP' : /Minutas/.test(ev.nombre) ? 'Minutas' : 'Dato';
      const svg = graficoNoticia({ candles: h1.slice(-120), ts, horas: ev.horas, nombre: ev.nombre, impacto: ev.impacto, exacta: ev.exacta, cuando: argTxt(ts), faltan, corto, levels, pasados, rangoPct, colorVol: H2.colorVol });
      const esc = H2.esc, sc = (ESCENARIOS.find(x => x[0].test(ev.nombre)) || [null, null])[1];
      const ctx = await (async () => { try{ const [f, r] = await Promise.all([fetchFundingTrend('BTC').catch(() => null), fetchTopTraderRatio('BTC', '1h').catch(() => null)]); const L = [`BTC $${fmtPrecio(h1.at(-1).c)}`]; if(f && f.values && f.values.length) L.push(`funding ${(f.values.at(-1) * 100).toFixed(3)}%`); if(r) L.push(`top traders ${r.longPct.toFixed(0)}% largos`); return L.join(' · '); }catch(e){ return null; } })();
      const partes = [
        [1, `<b>${esc(ev.nombre)}</b>\n${argTxt(ts)} · ${faltan} · impacto ${ev.impacto.toLowerCase()}${ev.exacta ? '' : ' (fecha estimada)'}\n`],
        [1, `<b>Qué es</b>\n${esc(ev.queEs || '')}\n`],
        [2, fed ? `<b>Cómo está la Fed</b>\n${esc(fed)}\n` : ''],
        [2, sc ? `<b>Qué puede salir</b>\n▲ Positivo para BTC: ${sc[0]}\n▬ Neutro: ${sc[1]}\n▼ Negativo: ${sc[2]}\n` : ''],
        [3, pasados.length ? `<b>Cómo reaccionó BTC antes</b>\nÚltimas ${pasados.length} decisiones (24 h): ${pasados.map(p => (p.m24 >= 0 ? '+' : '−') + Math.abs(p.m24).toFixed(1) + '%').join(' · ')}. Se movió en promedio ${rangoPct.toFixed(1)}% de punta a punta.\n` : ''],
        [4, ctx ? `<b>Hoy</b>\n${ctx}\n` : ''],
        [5, `<i>Con un dato fuerte cerca el bot no abre operaciones nuevas (desde 2 h antes hasta 1 h después). Informativo.</i>`],
      ];
      let cap = ''; for(let lim = 5; lim >= 1; lim--){ cap = partes.filter(p => p[0] <= lim && p[1]).map(p => p[1]).join('\n'); if(cap.length <= 1000) break; }
      const png = await svgAPng(svg);
      if(png && await sendTelegramImagen(png, cap)) console.log(`  Noticia macro enviada: ${ev.nombre}`); else { await sendTelegram(cap, { permitirRepetido: true }); }
      await H2.enviarPaneles('BTC', null, 'BTC · cómo llega el mercado al dato').catch(() => {});
    }catch(e){ console.log('  ⚠️ Noticia macro falló:', e.message); delete state.noticias.pre[clave]; }
  }
  // ── Reacción posterior: una vez, entre 2 y 14 h después de un evento muy importante ──
  const rp = cal.recienPasado;
  if(rp && !state.noticias.post[rp.fecha + rp.nombre]){
    const clave = rp.fecha + rp.nombre; state.noticias.post[clave] = Date.now();
    try{ const ts = evTs(rp);
      const k = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1h&startTime=${ts - 36e5}&limit=${Math.max(2, Math.min(16, Math.ceil((Date.now() - ts) / 36e5) + 1))}`).then(x => x.json());
      const o0 = +k[1][1], cN = +k[k.length - 1][4], hi = Math.max(...k.slice(1).map(x => +x[2])), lo = Math.min(...k.slice(1).map(x => +x[3])), mv = (cN / o0 - 1) * 100;
      const v = mv > 0.8 ? ['▲ Reacción positiva para BTC', 'subió'] : mv < -0.8 ? ['▼ Reacción negativa para BTC', 'cayó'] : ['▬ Reacción neutra', 'casi no se movió'];
      await sendTelegram(`<b>${H2.esc(rp.nombre)} · cómo reaccionó BTC</b>\n<b>${v[0]}</b>: ${v[1]} ${mv >= 0 ? '+' : '−'}${Math.abs(mv).toFixed(1)}% desde la hora del dato (máximo $${fmtPrecio(hi)}, mínimo $${fmtPrecio(lo)}).\n<i>Los primeros movimientos tras un dato suelen ser barridos de liquidez; la dirección real se confirma horas después.</i>`, { permitirRepetido: true });
    }catch(e){ delete state.noticias.post[clave]; console.log('  ⚠️ Reacción macro falló:', e.message); }
  }
}

function bloqueNuevo(c, nombres){
  if(!c) return '';
  const f = fmtPrecio, L = [];
  for(const z of c.zonas||[]) if(!nombres || nombres.includes(z.nm)) L.push(`Zona de valor ${z.nm}: $${f(z.val)}–$${f(z.vah)} · POC $${f(z.poc)}`);
  if(c.vwap7 && c.vwap30) L.push(`VWAP 7d $${f(c.vwap7)} · 30d $${f(c.vwap30)} (precio ${c.px > c.vwap30 ? 'sobre' : 'bajo'} el de 30d)`);
  if(c.oe && (c.oe.largos || c.oe.cortos)) L.push(`OI abierto por entrada: largos ≈ $${c.oe.largos ? f(c.oe.largos) : '—'} · cortos ≈ $${c.oe.cortos ? f(c.oe.cortos) : '—'}`);
  if(c.flu && c.flu.sp != null){ const a = Math.sign(c.flu.fut), b = Math.sign(c.flu.sp); L.push(a && a === b ? `Futuros y spot ${a > 0 ? 'compran' : 'venden'} a la vez (48 h)` : a > 0 && b < 0 ? 'Solo los futuros compran, el spot vende (48 h): suba apalancada' : a < 0 && b > 0 ? 'Los futuros venden y el spot compra (48 h): posible absorción' : 'Flujo mixto (48 h)'); }
  return L.length ? `<b>Zonas de valor y posicionamiento</b>\n${L.join('\n')}\n\n` : '';
}
async function main(){
  if(!BOT_TOKEN || !CHAT_ID){ console.error('Faltan TELEGRAM_BOT_TOKEN o TELEGRAM_CHAT_ID.'); process.exit(1); }
  const state = loadState();
  // Se cargan las huellas de mensajes ya enviados en corridas anteriores: sin esto el filtro
  // arranca vacío cada 30 minutos y el mismo aviso se manda una y otra vez.
  cargarHuellas(state);

  console.log('--- Fase 0: chequeando flujo de capital global (DeFiLlama) y referencia de BTC (4h, una sola vez) ---');
  const capitalFlow = await fetchCapitalFlowContext();
  const btcReference4h = await fetchBTCReference('4h').catch(()=>null);
  console.log('Capital flow:', capitalFlow, '| BTC 4h:', btcReference4h);

  console.log('--- Fase 0.5: chequeando si es apertura/cierre de Wall Street (análisis informativo de BTC) ---');
  await runMarketPulse(state, capitalFlow);
  await runAnalisisDiario(state, capitalFlow);
  await runLiquidezTocada(state);
  await runSqueeze(state);
  await runBallenas(state);
  await runSwingHTF(state);
  await runNoticias(state).catch(e=>console.error('Noticias:', e.message));
  await H2.run(state).catch(e=>console.error('TheHaton v2:', e.message));

  console.log('--- Fase 1: gestionando tesis ACTIVAS (TP/SL/breakeven) ---');
  await manageActiveTheses(state);
  if(_narrDigest.length){ sendPromises.push(sendTelegram('<b>Posiciones abiertas · todo en orden</b>\n'+_narrDigest.join('\n')+'\n\nLa tesis de cada una sigue confirmada por el motor. Sin cambios que hacer.')); _narrDigest = []; }

  // Se evalúan las señales sombra de hace 24hs antes de seguir
  await evaluarShadowSignals(state).catch(e=>console.error('Error evaluando sombras:', e.message));
  await evaluarShadowFx(state, fetchTokenData).catch(e=>console.error('Error evaluando ping-pong:', e.message));

  const TESIS_VIEJAS = process.env.TESIS_VIEJAS === '1';   // la estrategia vieja (14 especialistas) quedó reemplazada por la nueva (H2)
  if(TESIS_VIEJAS){
  console.log('--- Fase 2: confirmando tesis WATCHING en 15m (motor completo) ---');
  await confirmTheses(state, capitalFlow);

  console.log('--- Fase 3: escaneando Binance top', TOP_N_BINANCE, 'en busca de nuevas tesis ---');
  const pairs = ALLOWED_COINS.slice();
  const candidates = pairs.map(symbol=>({symbol, tag:''}));
  console.log('Universo operable:', pairs.join(', '));
  // ═══ PROTECCIÓN DEL GUARDADO ═══
  // Si la búsqueda de tesis falla, el proceso moría ANTES de saveState. Eso hacía que todo lo
  // hecho en esta corrida —cierres, TP1, breakeven— se perdiera, y en la próxima se volviera a
  // detectar y a avisar. Era la causa del mismo mensaje de cierre cada 30 minutos.
  // Ahora un error acá se registra pero no impide guardar lo que ya se hizo.
  try{
    await scanForTheses(state, candidates, capitalFlow, btcReference4h);
  }catch(e){
    console.error('❌ Error en la búsqueda de tesis nuevas:', e.message);
    console.error(e.stack?.split('\n').slice(0,4).join('\n'));
    sendPromises.push(sendTelegram(
      `⚠️ <b>Error en el escaneo</b>\n\nNo se pudieron buscar tesis nuevas en esta corrida: ${e.message}\n\n` +
      `Las operaciones abiertas se siguen gestionando normalmente y el estado se guardó igual.`
    ));
  }

  if(process.env.ALLOW_MIDCAPS==='1'){
  console.log('--- Fase 4: monedas de cap chico ($1M-$100M) para la Market Context Matrix ---');
  const midCaps = await getMidCapCandidates(state);
  console.log(midCaps.length, 'monedas de cap chico encontradas.');
  const eligibleMidCaps = midCaps.filter(s => !pairs.includes(s) && !CUSTOM_COINS.includes(s));
  // Rotación: en vez de mirar siempre las primeras 60 (y nunca las demás), usamos la hora
  // actual para ir rotando qué "tanda" se revisa — así con el tiempo se cubren todas.
  const BATCH_SIZE = 60; // subido de 40 a 60: sacamos la fase de DEX, así que hay más margen por corrida
  const totalBatches = Math.max(1, Math.ceil(eligibleMidCaps.length / BATCH_SIZE));
  const batchIndex = new Date().getUTCHours() % totalBatches;
  const offset = batchIndex * BATCH_SIZE;
  console.log(`Revisando tanda ${batchIndex+1}/${totalBatches} de monedas de cap chico (rotando por hora).`);
  const midCapCandidates = eligibleMidCaps
    .slice(offset, offset+BATCH_SIZE)
    .map(symbol=>({symbol, tag:' (cap chico)'}));
  await scanForTheses(state, midCapCandidates, capitalFlow, btcReference4h);
  } else console.log('--- Fase 4 omitida: el bot opera solo el universo grande (ALLOWED_COINS) ---');
  } else console.log('--- Fases 2-4 omitidas: las entradas las da la estrategia nueva (TheHaton v2). Para reactivar la vieja: TESIS_VIEJAS=1 ---');

  // allSettled, no all: con Promise.all, si UNA promesa se rechazaba se cancelaban todas las
  // demás y se perdían los mensajes de esa corrida entera.
  // ═══ RESUMEN DE FUENTES DE DATOS ═══
  // Al final de cada corrida se dice qué capas funcionaron y cuáles no. Sirve para saber de un
  // vistazo si algo dejó de andar, sin tener que leer todo el log línea por línea.
  try{
    const est = estadoWalletIntelligence('eth');
    console.log('');
    // ═══ CÓMO CERRÓ EL MERCADO DESPUÉS DEL DATO MACRO ═══
    // El calendario avisaba antes del evento y se olvidaba. Pero lo que importa es cómo
    // REACCIONÓ el mercado: la Fed puede subir tasas y el mercado subir igual. Este reporte
    // sale una sola vez por evento, entre 2 y 14 horas después.
    try{
      const cal = calendarioMacro();
      const ev = cal?.recienPasado;
      if(ev){
        const claveEv = `postmacro:${ev.fecha}:${ev.nombre}`;
        if(!state.eventosReportados) state.eventosReportados = {};
        if(!state.eventosReportados[claveEv]){
          const btc = await fetchTokenData('BTC', '1h').catch(()=>null);
          if(btc?.candles?.length >= 14){
            // Se compara el precio de ahora contra el de justo antes del evento
            const horasDesde = Math.abs(ev.horas);
            const idxAntes = Math.max(0, btc.candles.length - 1 - Math.round(horasDesde));
            const antes = btc.candles[idxAntes].c;
            const ahora = btc.candles.at(-1).c;
            const cambio = (ahora - antes) / antes * 100;
            const maxDesde = Math.max(...btc.candles.slice(idxAntes).map(v => v.h));
            const minDesde = Math.min(...btc.candles.slice(idxAntes).map(v => v.l));
            const rango = (maxDesde - minDesde) / antes * 100;

            const signo = cambio >= 0 ? '🟢' : '🔴';
            const dir = cambio >= 0 ? 'POSITIVO' : 'NEGATIVO';
            const lectura = Math.abs(cambio) < 0.4
              ? 'El mercado casi no se movió: el dato salió en línea con lo esperado.'
              : Math.abs(cambio) < 1.5
              ? `Reacción moderada${cambio >= 0 ? ' al alza' : ' a la baja'}.`
              : `Reacción fuerte${cambio >= 0 ? ' al alza' : ' a la baja'}: el dato sorprendió al mercado.`;
            const volatil = rango > Math.abs(cambio) * 2.5
              ? ` Hubo mucho vaivén (rango de ${rango.toFixed(1)}% contra un neto de ${Math.abs(cambio).toFixed(1)}%): el mercado tardó en decidirse.`
              : '';

            await sendTelegram(
              `${signo} <b>CIERRE POST-${ev.nombre.toUpperCase()}</b>\n\n` +
              `Resultado: <b>${dir}</b>\n` +
              `BTC ${cambio >= 0 ? '+' : ''}${cambio.toFixed(2)}% en las ${horasDesde.toFixed(0)}h desde el dato\n` +
              `Rango del período: ${rango.toFixed(1)}%\n\n` +
              `<i>${lectura}${volatil}</i>`,
              { permitirRepetido: true }
            );
            state.eventosReportados[claveEv] = Date.now();
            // Se limpian los reportes de más de 60 días para que el estado no crezca
            for(const [k, t] of Object.entries(state.eventosReportados)){
              if(Date.now() - t > 60*24*3600e3) delete state.eventosReportados[k];
            }
            console.log(`  📅 Reporte post-evento enviado: ${ev.nombre} → ${dir}`);
          }
        }
      }
    }catch(e){ console.log('  ⚠️ Reporte post-evento falló:', e.message); }

    // ═══ AGENDA DEL MES — EL DÍA 1 ═══
    // Una vez por mes se manda qué eventos vienen y cuántas reuniones de la Fed quedan.
    // No cambia todos los días, así que mandarlo más seguido sería ruido.
    try{
      const hoyD = new Date();
      const claveMes = hoyD.toISOString().slice(0,7);
      if(hoyD.getUTCDate() <= 2 && state.ultimaAgenda !== claveMes){
        const cal = calendarioMacro();
        if(cal?.proximos?.length){
          const delMes = cal.proximos.filter(e => e.fecha?.startsWith(claveMes));
          const lista = (delMes.length ? delMes : cal.proximos.slice(0,4)).map(e => {
            const d = Math.ceil((new Date(e.fecha + 'T12:00:00Z') - Date.now()) / 86400000);
            const cuando = d <= 0 ? 'hoy' : d === 1 ? 'mañana' : `en ${d} días`;
            return `${e.impacto === 'MUY ALTO' ? '🔴' : e.impacto === 'ALTO' ? '🟠' : '🟡'} ` +
                   `<b>${e.nombre}</b>\n   ${e.fecha} · ${cuando}${e.exacta ? '' : ' (estimada)'}`;
          }).join('\n');

          const f = cal.fomc;
          await sendTelegram(
            `📅 <b>AGENDA — ${hoyD.toLocaleDateString('es', {month:'long', year:'numeric', timeZone:'UTC'}).toUpperCase()}</b>\n\n` +
            lista + `\n\n` +
            `<b>Reserva Federal ${claveMes.slice(0,4)}</b>\n` +
            `${f.yaPasaron} de ${f.totalAnio} reuniones ya pasaron · quedan <b>${f.quedan}</b>\n` +
            (f.proxima ? `Próxima: ${f.proxima} (en ${f.diasParaLaProxima} días)${f.esLaUltima ? ' — <b>la última del año</b>' : ''}\n` : '') +
            `\n<i>Las fechas de la Fed son oficiales. Las de CPI y PMI son estimadas por el patrón habitual del mes.</i>`,
            { permitirRepetido: true }
          );
          state.ultimaAgenda = claveMes;
          console.log(`  📅 Agenda del mes enviada: ${delMes.length} eventos · ${f.quedan} FOMC restantes`);
        }
      }
    }catch(e){ console.log('  ⚠️ Agenda del mes falló:', e.message); }

    // ═══ INFORME ESTRUCTURAL DE BTC — LOS DOMINGOS ═══
    // La vela semanal cierra el domingo a las 00:00 UTC. Se corre después de ese cierre,
    // una vez por semana, porque es cuando hay información nueva: antes del cierre la vela
    // todavía puede cambiar y cualquier lectura es provisoria.
    try{
      const ahora = new Date();
      const esDomingo = ahora.getUTCDay() === 0;
      const semanaActual = (() => {
        const d = new Date(Date.UTC(ahora.getUTCFullYear(), ahora.getUTCMonth(), ahora.getUTCDate()));
        d.setUTCDate(d.getUTCDate() - d.getUTCDay());
        return d.toISOString().slice(0,10);
      })();
      if(esDomingo && state.ultimoInformeBTC !== semanaActual){
        const [mn, sm, h4] = await Promise.all([
          fetchTokenData('BTC', '1mo').catch(()=>null),
          fetchTokenData('BTC', '1w').catch(()=>null),
          fetchTokenData('BTC', '4h').catch(()=>null),
        ]);
        const eMen = mn?.candles?.length >= 20 ? estructuraMarcoGrande(mn.candles, 'mensual') : null;
        const eSem = sm?.candles?.length >= 20 ? estructuraMarcoGrande(sm.candles, 'semanal') : null;
        const e4h  = h4?.candles?.length >= 20 ? estructuraMarcoGrande(h4.candles, '4 horas') : null;
        const inf = informeEstructuraBTC({ mensual: eMen, semanal: eSem, cuatroH: e4h, precio: sm?.price });

        if(inf){
          const bloque = (m) => !m ? '' :
            `<b>${m.marco.toUpperCase()}</b> · ${m.estructura} · cierre $${fmtPrecio(m.cierre)} (${SGN(m.cambioPct)})` +
            (m.evento ? ` · <b>${sinEmoji(m.evento.tipo)}</b>` : '') + `\n<i>${sinEmoji(m.queRompe)}</i>\n\n`;
          let _lvS = ''; try{ const h1 = await fetchTokenData('BTC','1h').catch(()=>null); const lv = h1?.candles ? await nivelesLiquidacion('BTC', h1.candles) : null; _lvS = bloqueLiq({ liqV: null, liqLv: lv }); }catch(e){}
          let _balS = ''; try{ const p = state.ballenas && state.ballenas.pos; const l = p ? resumenBallenas(p, ['BTC'])[0] : null; if(l) _balS = `<b>Ballenas</b> · ${l}\n\n`; }catch(e){}

          let _nuevoS = ''; try{ _nuevoS = bloqueNuevo(await H2.contexto('BTC'), ['semana','mes']); }catch(e){}
          await sendTelegram(
            `<b>BTC · CIERRE SEMANAL</b>\n` +
            `<b>${sinEmoji(inf.veredicto)}</b>${sm?.price?` · $${fmtPrecio(sm.price)}`:''}\n\n` +
            `<b>Lo importante</b>\n${sinEmoji(inf.texto)}\n\n` +
            bloque(eSem) + bloque(eMen) + bloque(e4h) + _nuevoS + _balS + _lvS +
            `<i>Próximo informe: domingo, tras el cierre semanal.</i>`,
            { permitirRepetido: true }
          );
          state.ultimoInformeBTC = semanaActual;
          console.log(`  📅 Informe semanal de BTC enviado: ${inf.veredicto}`);
        }
      }
    }catch(e){ console.log('  ⚠️ Informe semanal BTC falló:', e.message); }

    // ═══ INFORME MENSUAL DE BTC — EL DÍA 1 ═══
    try{
      const ah = new Date(), mesKey = ah.toISOString().slice(0,7);
      if(ah.getUTCDate() === 1 && state.ultimoInformeMesBTC !== mesKey){
        const [mn, sm] = await Promise.all([fetchTokenData('BTC','1mo').catch(()=>null), fetchTokenData('BTC','1w').catch(()=>null)]);
        const eMen = mn?.candles?.length >= 20 ? estructuraMarcoGrande(mn.candles, 'mensual') : null;
        const eSem = sm?.candles?.length >= 20 ? estructuraMarcoGrande(sm.candles, 'semanal') : null;
        const inf = eMen ? informeEstructuraBTC({ mensual: eMen, semanal: eSem, cuatroH: null, precio: sm?.price || mn?.price }) : null;
        if(inf){
          const b = m => !m ? '' : `<b>${m.marco.toUpperCase()}</b> · ${m.estructura} · cierre $${fmtPrecio(m.cierre)} (${SGN(m.cambioPct)})${m.evento ? ' · <b>'+sinEmoji(m.evento.tipo)+'</b>' : ''}\n<i>${sinEmoji(m.queRompe)}</i>\n\n`;
          let _nuevoM = ''; try{ _nuevoM = bloqueNuevo(await H2.contexto('BTC'), ['mes']); }catch(e){}
          await sendTelegram(`<b>BTC · CIERRE MENSUAL</b>\n<b>${sinEmoji(inf.veredicto)}</b>\n\n<b>Lo importante</b>\n${sinEmoji(inf.texto)}\n\n` + b(eMen) + b(eSem) + _nuevoM + `<i>Próximo informe: el día 1 del mes que viene.</i>`, { permitirRepetido: true });
          state.ultimoInformeMesBTC = mesKey; console.log('  📅 Informe mensual de BTC enviado');
        }
      }
    }catch(e){ console.log('  ⚠️ Informe mensual BTC falló:', e.message); }

    // ═══ SCALP DIARIO — BTC Y ETH ═══
    // Las dos monedas con más profundidad de libro del mercado. Ahí el apalancamiento alto
    // no arruina la ejecución: en una moneda chica, 20x con un libro fino significa que la
    // orden se llena mucho peor que el precio que se ve.
    try{
      const hoy = new Date().toISOString().slice(0,10);
      if(state.ultimoScalpBTC !== hoy){
        // Se revisan las dos y se manda la que tenga mejor calidad. Dos alertas el mismo
        // día para operaciones parecidas es ruido; una buena vale más.
        const candidatas = [];
        for(const sym of ['BTC', 'ETH']){
          const [c15, c1h] = await Promise.all([
            fetchTokenData(sym, '15m').catch(()=>null),
            fetchTokenData(sym, '1h').catch(()=>null),
          ]);
          if(!(c15?.candles?.length >= 96)) continue;
          const sc = scalpDiario(c15.candles, c1h?.candles, { riesgoPct: 1 });
          if(sc) candidatas.push({ sym, sc });
        }

        const buenas = candidatas.filter(x => x.sc.hayEntrada && x.sc.calidad >= 0.6 && x.sc.stopSeguro);
        buenas.sort((a,b) => b.sc.calidad - a.sc.calidad);

        if(buenas.length){
          const { sym, sc } = buenas[0];
          const otra = buenas[1];
          await sendTelegram(
            `⚡ <b>SCALP ${sym} · ${sc.dir}</b>\n` +
            `<i>${sc.motivo}</i>\n\n` +
            `Entrada     <b>$${fmtPrecio(sc.entrada)}</b>\n` +
            `Stop        $${fmtPrecio(sc.stop)}  (−${sc.riesgoPct}%)\n` +
            `Objetivo    $${fmtPrecio(sc.objetivo)}  (+${sc.gananciaPct}% bruto · +${sc.gananciaPctNeta}% neto)\n` +
            (sc.stopAmpliado ? `<i>El stop se amplió porque el ATR real no alcanzaba a cubrir comisión + spread.</i>\n` : '') +
            `\n` +
            `Apalancamiento <b>${sc.apalancamiento}x</b> · R:R ${sc.rr}\n` +
            `Liquidación $${fmtPrecio(sc.liquidacion)} — el stop salta bastante antes\n\n` +
            `EMA50 $${fmtPrecio(sc.ema50)} · el precio está ${sc.distEma50 >= 0 ? '+' : ''}${sc.distEma50}% de ella` +
            `${sc.extendido ? ' (alejado: suele volver a buscarla)' : ''}\n` +
            `RSI ${sc.rsi} · volumen ${sc.conVolumen ? 'por encima del promedio' : 'normal'} · tendencia 1h ${sc.tendencia}\n\n` +
            `<i>El objetivo suele alcanzarse en unas ${sc.horasEstimadas}h. Con ${sc.apalancamiento}x, ` +
            `el ${sc.riesgoPct}% en contra es el 1% del capital.</i>` +
            (otra ? `\n\n<i>${otra.sym} también tiene entrada (${otra.sc.dir}, calidad ${(otra.sc.calidad*100).toFixed(0)}%), pero esta es la mejor de las dos.</i>` : ''),
            { permitirRepetido: true }
          );
          console.log(`  ⚡ Scalp ${sym}: ${sc.dir} ${sc.apalancamiento}x · calidad ${(sc.calidad*100).toFixed(0)}%`);
        } else {
          for(const { sym, sc } of candidatas){
            console.log(`  ⚡ Scalp ${sym}: sin entrada — ${(sc.motivo || '').slice(0,70)}`);
          }
        }
        if(candidatas.length) state.ultimoScalpBTC = hoy;
      }
    }catch(e){ console.log('  ⚠️ Scalp diario falló:', e.message); }

    // ═══ RESUMEN DE LA CORRIDA ═══
    // Todo lo que pasó, en un solo lugar. Antes había que leer 200 líneas de log para
    // saber si algo había fallado.
    console.log('');
    console.log('═══ RESUMEN DE ESTA CORRIDA ═══');
    console.log(resumenFallos());
    try{
      const act = (state.theses || []).filter(t => t.entry && !t.closedAt);
      const obs = (state.theses || []).filter(t => !t.entry && !t.closedAt);
      const cerradasHoy = (acc.closedTrades || []).filter(t =>
        t.closedAt && Date.now() - t.closedAt < 24*3600e3);
      console.log(`  📊 ${act.length} operación(es) abierta(s) · ${obs.length} en observación`);
      if(cerradasHoy.length){
        const g = cerradasHoy.filter(t => (t.pnlUsd || 0) > 0).length;
        const suma = cerradasHoy.reduce((s,t) => s + (t.pnlUsd || 0), 0);
        console.log(`  📈 ${cerradasHoy.length} cerrada(s) en 24h: ${g} ganadas · ${suma >= 0 ? '+' : ''}${suma.toFixed(2)} USDT`);
      }
      const total = (acc.closedTrades || []).length;
      if(total){
        const gan = (acc.closedTrades || []).filter(t => (t.pnlUsd || 0) > 0).length;
        console.log(`  🏛 Histórico: ${total} operaciones · ${(gan/total*100).toFixed(0)}% de acierto · capital ${acc.capital?.toFixed(2)} USDT`);
      } else {
        console.log(`  🏛 Todavía no hay operaciones cerradas: nada que medir aún.`);
      }
    }catch(e){ console.log('  (no se pudo armar el resumen:', e.message + ')'); }
    console.log('');

    console.log('═══ ESTADO DE LAS FUENTES ═══');
    console.log(`  🐋 Wallet Intelligence: ${est.ok ? 'clave configurada, funcionando' : est.motivo}`);
    console.log(`  📖 Libro de órdenes: sin clave, siempre disponible`);
    console.log(`  ⚡ Flujo comprador: real en Binance, estimado en OKX/Bybit/Bitunix`);
    console.log(`  📅 Calendario macro: fechas locales, sin API`);
    console.log('');
  }catch(e){ registrarFallo(`silencioso#4`, e); }

  const resultados = await Promise.allSettled(sendPromises);
  const fallidos = resultados.filter(r => r.status === 'rejected');
  if(fallidos.length){
    console.error(`  ⚠️ ${fallidos.length} de ${resultados.length} mensajes fallaron:`);
    fallidos.slice(0,3).forEach(r => console.error(`     ${r.reason?.message || r.reason}`));
  } else if(resultados.length){
    console.log(`  📨 ${resultados.length} mensaje(s) enviados correctamente.`);
  }
  saveState(state);
  // Desglose por estado: "47 tesis" no dice nada si no se sabe cuántas están esperando y cuántas
  // realmente abiertas. Con el bug de priceNow, TODAS quedaban atascadas en WATCHING y el número
  // total no lo dejaba ver.
  const _tesis = state.account.theses || [];
  const _watching = _tesis.filter(t => !t.entry).length;
  const _active = _tesis.filter(t => t.entry).length;
  console.log('--- Listo. Capital de TheHaton:', state.account.capital,
    `· Tesis: ${_tesis.length} (🟡 esperando confirmación: ${_watching} · 🟢 operaciones abiertas: ${_active}) ---`);
}

main().catch(e=>{ console.error('Error fatal:', e); process.exit(1); });
