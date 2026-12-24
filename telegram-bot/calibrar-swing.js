// Backtest del modo swing HTF con ~2.7 años de velas diarias de las 30 monedas más líquidas de Binance Futures.
// Uso: node telegram-bot/calibrar-swing.js
// Limitación honesta: Binance solo guarda ~30 días de OI y no da funding histórico en la misma llamada,
// así que acá el único apoyo que se puede medir es el CVD (flujo agresivo). Por eso se exige 1 apoyo en vez de 2.
// Para cada señal se mide qué toca primero, objetivo o stop, hasta 90 días. Si en el mismo día toca ambos, cuenta como stop.
import { evaluarSwingHTF, SWING_P } from './factores.js';

const get = async u => { const r = await fetch(u); if(!r.ok) throw new Error(r.status + ' ' + u); return r.json(); };
const tk = await get('https://fapi.binance.com/fapi/v1/ticker/24hr');
const syms = tk.filter(x => /USDT$/.test(x.symbol) && !/^(USDC|FDUSD|TUSD|BUSD)/.test(x.symbol)).sort((a, b) => +b.quoteVolume - +a.quoteVolume).slice(0, 30).map(x => x.symbol);
const datos = {};
for(const s of syms){ try{ const r = await get(`https://fapi.binance.com/fapi/v1/klines?symbol=${s}&interval=1d&limit=1000`);
  datos[s] = r.map(x => ({ t:+x[0], o:+x[1], h:+x[2], l:+x[3], c:+x[4], v:+x[7], delta: 2 * (+x[10]) - (+x[7]) })); }catch(e){ console.log(s + ': sin datos'); } }
console.log(Object.keys(datos).length + ' monedas, ' + Math.round(Object.values(datos).reduce((a, d) => a + d.length, 0) / Object.keys(datos).length) + ' velas c/u');

const HOR = 90;
let _sd = 12345; const rnd = () => (_sd = (_sd * 16807) % 2147483647) / 2147483647;
function resultado(k, i, s){
  for(let j = i + 1; j <= Math.min(k.length - 1, i + HOR); j++){
    const L = s.lado === 'LONG', stop = L ? k[j].l <= s.stop : k[j].h >= s.stop, obj = L ? k[j].h >= s.objetivo : k[j].l <= s.objetivo;
    if(stop) return -1;               // en R: pierde 1R
    if(obj) return s.rr;              // gana RR
  }
  const fin = k[Math.min(k.length - 1, i + HOR)].c, ret = (s.lado === 'LONG' ? fin / s.precio - 1 : s.precio / fin - 1) * 100;
  return Math.max(-1, Math.min(s.rr, ret / s.riesgo)); // cierre por tiempo, en R
}

function grilla(datos){
const filas = [];
for(const minPot of [10, 15, 20]) for(const mecha of [0.25, 0.35, 0.5]) for(const minRR of [2, 3, 4]) for(const ventana of [2, 3, 5]){
  const P = { ...SWING_P, minPot, mecha, minRR, ventana, minApoyos: 1 }; const R = [], Bz = [];
  for(const d of Object.values(datos)){ let ult = -99;
    for(let i = 90; i < d.length - 5; i++){ if(i - ult < 10) continue;
      const s = evaluarSwingHTF(d.slice(0, i + 1), null, null, P); if(!s) continue; ult = i; R.push(resultado(d, i, s));
      // base al azar: misma dirección, mismo riesgo y mismo objetivo, pero en un día cualquiera
      const j = 90 + Math.floor(rnd() * (d.length - 100)), c = d[j].c, L = s.lado === 'LONG';
      Bz.push(resultado(d, j, { lado: s.lado, precio: c, rr: s.rr, riesgo: s.riesgo, stop: L ? c * (1 - s.riesgo / 100) : c * (1 + s.riesgo / 100), objetivo: L ? c * (1 + s.potencial / 100) : c * (1 - s.potencial / 100) })); } }
  if(R.length >= 15){ const w = R.filter(x => x > 0).length / R.length, e = R.reduce((a, b) => a + b, 0) / R.length, eb = Bz.reduce((a, b) => a + b, 0) / Bz.length; filas.push({ minPot, mecha, minRR, ventana, n: R.length, w, e, eb, v: e - eb }); }
}
  return filas;
}
let filas = grilla(datos);

// Piso de ruido: lo mismo sobre historias BARAJADAS (se mezclan los días de cada moneda). Ahí no hay estructura real,
// así que cualquier "ventaja" que salga es puro azar de la prueba. Solo cuenta lo que supere ese piso.
function barajar(d){ const f = d.map((b, i) => i ? { o: b.o / d[i-1].c, h: b.h / d[i-1].c, l: b.l / d[i-1].c, c: b.c / d[i-1].c, v: b.v, delta: b.delta } : null).filter(Boolean);
  for(let i = f.length - 1; i > 0; i--){ const j = Math.floor(rnd() * (i + 1)); [f[i], f[j]] = [f[j], f[i]]; }
  let px = d[0].c; return f.map((q, i) => { const base = px; px = base * q.c; return { t: d[0].t + i * 864e5, o: base * q.o, h: base * q.h, l: base * q.l, c: px, v: q.v, delta: q.delta }; }); }
const ruido = {}; for(const [k, v] of Object.entries(datos)) ruido[k] = barajar(v);
const filasR = grilla(ruido); const piso = filasR.length ? Math.max(...filasR.map(f => f.v)) : 0;
filas.sort((a, b) => b.v - a.v);
const pct = x => (x * 100).toFixed(0) + '%';
console.log('\nMejores combinaciones por VENTAJA = expectativa de la señal menos la de entrar al azar con el mismo riesgo y objetivo (en R por operación):');
filas.slice(0, 10).forEach(f => console.log(`potencial≥${f.minPot}% · mecha ${f.mecha} · R:R≥${f.minRR} · ventana ${f.ventana}d → ${f.n} señales · aciertan ${pct(f.w)} · expectativa ${f.e.toFixed(2)}R · al azar ${f.eb.toFixed(2)}R · ventaja ${f.v >= 0 ? '+' : ''}${f.v.toFixed(2)}R`));
const act = filas.find(f => f.minPot === SWING_P.minPot && f.mecha === SWING_P.mecha && f.minRR === SWING_P.minRR && f.ventana === SWING_P.ventana);
console.log('\nLos actuales: ' + (act ? `${act.n} señales · aciertan ${pct(act.w)} · expectativa ${act.e.toFixed(2)}R · al azar ${act.eb.toFixed(2)}R · ventaja ${act.v.toFixed(2)}R` : 'menos de 15 señales en la muestra'));
const neg = filas.filter(f => f.v <= 0.05).length; console.log(`PISO DE RUIDO: con datos barajados la mejor combinación mostró +${piso.toFixed(2)}R de 'ventaja'. Solo es creíble una combinación que supere ${(piso + 0.1).toFixed(2)}R con 100+ señales.`);
console.log(`${neg} de ${filas.length} combinaciones no superan al azar por más de 0.05R.`);
console.log('Ojo: pocas señales por combinación, un solo ciclo de mercado y sin OI ni funding. Si ninguna combinación supera claramente al azar, el modo swing no debería usarse tal cual.');
