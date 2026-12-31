'use strict';
const $ = id => document.getElementById(id);
const TF = { m1: 60, m5: 300, m15: 900, m30: 1800, h1: 3600, h4: 14400, d1: 86400 };
const TF_LABEL = { m1: 'M1', m5: 'M5', m15: 'M15', m30: 'M30', h1: 'H1', h4: 'H4', d1: 'D1' };
const TF_ORDER = Object.keys(TF);
const LS = { cfg: 'jev.cfg', acc: 'jev.acc', pending: 'jev.pending' };
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));

let cfg = Object.assign({ key: '', model: 'jev-latest', source: 'binance', symbol: 'PAXGUSDT', tf: 'm5', minConf: 0.55, size: 1, spread: 0.4, img: true, auto: false }, load(LS.cfg, {}));
const PRESETS = {
  binance: ['PAXGUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
  yahoo: ['EURUSD=X', 'GBPUSD=X', 'USDJPY=X', 'GC=F', 'SI=F', 'CL=F', '^GSPC', '^IXIC', 'AAPL', 'NVDA', 'TSLA', 'BTC-USD'],
  oanda: ['XAU_USD', 'XAG_USD', 'EUR_USD', 'GBP_USD', 'USD_JPY', 'AUD_USD', 'USD_CAD', 'NAS100_USD', 'SPX500_USD', 'BTC_USD'],
  twelvedata: ['XAU/USD', 'XAG/USD', 'EUR/USD', 'GBP/USD', 'USD/JPY', 'BTC/USD', 'AAPL'],
};
const SRC_NAME = { binance: 'Binance', yahoo: 'Yahoo Finance', oanda: 'OANDA Practice', twelvedata: 'Twelve Data' };
if (!PRESETS[cfg.source]) { cfg.source = 'binance'; cfg.symbol = 'PAXGUSDT'; }
cfg.dataKeys = cfg.dataKeys || { oanda: '', twelvedata: '' };
let acc = load(LS.acc, { balance: 10000, trades: [] });
let pending = load(LS.pending, null);
let candles = [], lastBarT = null, busy = false, lastPred = null, lastImg = null;

const fmt = (n, d = 2) => n == null || isNaN(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const px = n => fmt(n, Math.abs(n) < 1 ? 6 : Math.abs(n) < 10 ? 5 : Math.abs(n) < 1000 ? 3 : 2);
const srcLabel = (c = cfg) => `${c.symbol} · ${SRC_NAME[c.source]}`;
const money = n => (n < 0 ? '-$' : '$') + fmt(Math.abs(n));
const hhmm = t => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
function log(msg) {
  const el = $('log');
  el.textContent = `[${new Date().toLocaleTimeString('en-GB')}] ${msg}\n` + el.textContent.slice(0, 6000);
}

// ---------- indicators ----------
function ema(v, n) {
  const k = 2 / (n + 1), out = [];
  v.forEach((x, i) => out.push(i === 0 ? x : x * k + out[i - 1] * (1 - k)));
  return out;
}
function rsi(c, n = 14) {
  if (c.length <= n) return null;
  let g = 0, l = 0;
  for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; d >= 0 ? g += d : l -= d; }
  g /= n; l /= n;
  for (let i = n + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n;
  }
  return l === 0 ? 100 : 100 - 100 / (1 + g / l);
}
function atr(cs, n = 14) {
  const tr = cs.map((x, i) => i ? Math.max(x.h - x.l, Math.abs(x.h - cs[i - 1].c), Math.abs(x.l - cs[i - 1].c)) : x.h - x.l);
  return tr.slice(-n).reduce((a, b) => a + b, 0) / Math.min(n, tr.length);
}
function summarize(cs) {
  const c = cs.map(x => x.c), r = v => +v.toFixed(3);
  const e20 = ema(c, 20), e50 = ema(c, 50), e12 = ema(c, 12), e26 = ema(c, 26);
  const macd = e12.map((x, i) => x - e26[i]), sig = ema(macd, 9);
  const last = cs.at(-1), s20 = c.slice(-20), mean = s20.reduce((a, b) => a + b, 0) / s20.length;
  const sd = Math.sqrt(s20.reduce((a, b) => a + (b - mean) ** 2, 0) / s20.length);
  const hi = Math.max(...cs.slice(-50).map(x => x.h)), lo = Math.min(...cs.slice(-50).map(x => x.l));
  return {
    last_close: last.c, ema12: r(e12.at(-1)), ema20: r(e20.at(-1)), ema50: r(e50.at(-1)),
    trend: e20.at(-1) > e50.at(-1) ? 'up' : 'down',
    rsi14: rsi(c) && r(rsi(c)), macd: r(macd.at(-1)), macd_signal: r(sig.at(-1)), macd_hist: r(macd.at(-1) - sig.at(-1)),
    atr14: r(atr(cs)), bollinger_upper: r(mean + 2 * sd), bollinger_lower: r(mean - 2 * sd),
    range50_high: hi, range50_low: lo,
    last5_dirs: cs.slice(-5).map(x => x.c >= x.o ? 'up' : 'down').join(','),
    change_20_bars_pct: r((last.c / cs.at(-Math.min(21, cs.length)).c - 1) * 100),
  };
}

// ---------- chart ----------
function drawChart(canvas, cs, o = {}) {
  const W = canvas.width, H = canvas.height, ctx = canvas.getContext('2d'), S = o.scale || 1;
  ctx.fillStyle = '#0a0a0a'; ctx.fillRect(0, 0, W, H);
  const padR = 78 * S, padB = 28 * S, padT = 30 * S, pw = W - padR, ph = H - padB - padT;
  const lo0 = Math.min(...cs.map(x => x.l)), hi0 = Math.max(...cs.map(x => x.h)), m = (hi0 - lo0) * 0.06 || 1;
  const lo = lo0 - m, hi = hi0 + m, y = p => padT + (hi - p) / (hi - lo) * ph;
  const bw = pw / cs.length, x = i => i * bw + bw / 2;
  ctx.font = `${11 * S}px JetBrains Mono, monospace`; ctx.textBaseline = 'middle';
  for (let i = 0; i <= 6; i++) {
    const p = lo + (hi - lo) * i / 6, yy = y(p);
    ctx.strokeStyle = '#1c1c1c'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(pw, yy); ctx.stroke();
    ctx.fillStyle = '#8a8a8a'; ctx.fillText(px(p), pw + 8 * S, yy);
  }
  const step = Math.ceil(cs.length / 8);
  ctx.textAlign = 'center';
  cs.forEach((c, i) => { if (i % step === 0) { ctx.fillStyle = '#8a8a8a'; ctx.fillText(hhmm(c.t), x(i), H - padB / 2); } });
  ctx.textAlign = 'left';
  cs.forEach((c, i) => {
    const up = c.c >= c.o, col = up ? '#76b900' : '#ff4d4f';
    ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = Math.max(1, S);
    ctx.beginPath(); ctx.moveTo(x(i), y(c.h)); ctx.lineTo(x(i), y(c.l)); ctx.stroke();
    const top = y(Math.max(c.o, c.c)), h = Math.max(1, Math.abs(y(c.o) - y(c.c)));
    ctx.fillRect(x(i) - bw * 0.34, top, bw * 0.68, h);
  });
  if (cs.length > 25) {
    const closes = o.allClose || cs.map(c => c.c);
    const off = closes.length - cs.length;
    [[20, '#ffffff'], [50, '#f5a623']].forEach(([n, col]) => {
      const e = ema(closes, n).slice(off);
      ctx.strokeStyle = col; ctx.lineWidth = 1.3 * S; ctx.globalAlpha = .8; ctx.beginPath();
      e.forEach((v, i) => i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))); ctx.stroke(); ctx.globalAlpha = 1;
    });
  }
  ctx.fillStyle = '#fff'; ctx.font = `600 ${13 * S}px Barlow Semi Condensed, Arial`;
  ctx.fillText(o.title || '', 12 * S, 16 * S);
  ctx.font = `${11 * S}px JetBrains Mono, monospace`;
  ctx.fillStyle = '#fff'; ctx.fillText('EMA20', pw - 150 * S, 16 * S);
  ctx.fillStyle = '#f5a623'; ctx.fillText('EMA50', pw - 90 * S, 16 * S);
  if (o.entry) {
    const col = o.entryDir === 'up' ? '#76b900' : '#ff4d4f';
    ctx.setLineDash([6 * S, 4 * S]); ctx.strokeStyle = col; ctx.beginPath(); ctx.moveTo(0, y(o.entry)); ctx.lineTo(pw, y(o.entry)); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = col; ctx.fillRect(pw, y(o.entry) - 9 * S, padR, 18 * S);
    ctx.fillStyle = '#000'; ctx.fillText((o.entryDir === 'up' ? '▲ ' : '▼ ') + px(o.entry), pw + 4 * S, y(o.entry));
  }
  const lastC = cs.at(-1).c;
  ctx.fillStyle = '#fff'; ctx.fillRect(pw, y(lastC) - 9 * S, padR, 18 * S);
  ctx.fillStyle = '#000'; ctx.fillText(px(lastC), pw + 6 * S, y(lastC));
}

function render() {
  if (!candles.length) return;
  const cv = $('chart'), r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  cv.width = r.width * dpr; cv.height = r.height * dpr;
  const view = candles.slice(-90);
  drawChart(cv, view, {
    scale: dpr, title: `${srcLabel()} · ${TF_LABEL[cfg.tf]}`, allClose: candles.map(c => c.c),
    entry: pending && pending.tf === cfg.tf ? pending.entry : null, entryDir: pending?.dir,
  });
  const l = candles.at(-1), p = candles.at(-2) || l, ch = l.c - p.c;
  $('tkPrice').textContent = px(l.c);
  $('tkChg').textContent = `${ch >= 0 ? '+' : ''}${px(ch)} (${fmt(ch / p.c * 100)}%)`;
  $('tkChg').className = 'tk-chg ' + (ch >= 0 ? 'up' : 'dn');
  $('ohlc').textContent = `O ${px(l.o)}  H ${px(l.h)}  L ${px(l.l)}  C ${px(l.c)}`;
}

function chartImage(cs) {
  const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 675;
  const view = cs.slice(-80);
  drawChart(cv, view, { scale: 1.3, title: `${cfg.symbol} ${TF_LABEL[cfg.tf]} candlestick chart, last ${view.length} closed candles (white=EMA20, orange=EMA50)`, allClose: cs.map(c => c.c) });
  return cv.toDataURL('image/png').split(',')[1];
}

// ---------- data ----------
async function api(path, headers) {
  const r = await fetch(path, { headers }), j = await r.json();
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}
const getCandles = (tf, limit = 300, c = cfg) => api(`/api/candles?source=${c.source}&symbol=${encodeURIComponent(c.symbol)}&tf=${tf}&limit=${limit}`, { 'X-Data-Key': cfg.dataKeys[c.source] || '' });

async function refresh() {
  try {
    candles = await getCandles(cfg.tf);
    const l = candles.at(-1), stale = Date.now() - l.t > TF[cfg.tf] * 1000 * 3 + 120000;
    const m = $('mkt'); m.className = 'pill ' + (stale ? 'off' : 'live'); m.lastChild.textContent = stale ? 'MARKET CLOSED / STALE' : 'LIVE';
    await settle();
    if (lastBarT !== null && l.t !== lastBarT && !stale) {
      log(`New ${TF_LABEL[cfg.tf]} candle opened @ ${hhmm(l.t)}`);
      if (cfg.auto) predict(true);
    }
    lastBarT = l.t;
    render(); stats();
  } catch (e) {
    $('mkt').className = 'pill off'; $('mkt').lastChild.textContent = 'DATA ERROR'; log('Data error: ' + e.message);
  }
}

async function settle() {
  if (!pending) return;
  const l = candles.at(-1);
  let rows = candles;
  const pc = pending.symbol ? pending : { ...cfg, tf: pending.tf };
  if (pc.tf !== cfg.tf || pc.symbol !== cfg.symbol || pc.source !== cfg.source) rows = await getCandles(pc.tf, 300, pc);
  const last = rows.at(-1), bar = rows.find(c => c.t === pending.barT);
  if (!bar || last.t <= pending.barT) return;
  const exit = bar.c, dirMove = (exit - pending.entry) * (pending.dir === 'up' ? 1 : -1);
  const net = dirMove - (pending.spread || 0), win = net === 0 ? null : net > 0;
  const pnl = pending.traded ? net * pending.size : 0;
  acc.balance += pnl;
  acc.trades.unshift({ ...pending, exit, win, pnl, closedAt: Date.now() });
  acc.trades = acc.trades.slice(0, 500);
  log(`Settled ${pending.dir.toUpperCase()} → ${win === null ? 'FLAT' : win ? 'WIN' : 'LOSS'} (${money(pnl)})`);
  pending = null; save(LS.pending, null); save(LS.acc, acc);
  void l; renderHistory();
}

// ---------- JEV ----------
async function predict(auto = false) {
  if (busy) return;
  if (!cfg.key) { log('Enter your JEV API key first.'); $('fKey').focus(); return; }
  if (candles.length < 60) { log('Not enough candle data yet.'); return; }
  const cur = candles.at(-1);
  if (pending && pending.barT === cur.t) { if (!auto) log('Already predicted this candle.'); return; }
  busy = true; $('btnPredict').disabled = true; setState('THINKING…', true);
  try {
    const closed = candles.slice(0, -1);
    const ctxTfs = TF_ORDER.slice(TF_ORDER.indexOf(cfg.tf) + 1, TF_ORDER.indexOf(cfg.tf) + 4);
    const higher = {};
    await Promise.all(ctxTfs.map(async tf => { try { higher[TF_LABEL[tf]] = summarize((await getCandles(tf, 120)).slice(0, -1)); } catch { /* optional context */ } }));
    const tail = closed.slice(-60);
    const assetId = crypto.randomUUID();
    const wins = acc.trades.filter(t => t.win !== null).slice(0, 10);
    const state = {
      task: 'Forecast the direction of the candle that is currently forming for this instrument.',
      instrument: cfg.symbol, data_source: srcLabel(),
      timeframe: TF_LABEL[cfg.tf], now_utc: new Date().toISOString(),
      forming_candle: { opens_at_utc: new Date(cur.t).toISOString(), open: cur.o, current_price: cur.c, high_so_far: cur.h, low_so_far: cur.l },
      indicators_on_closed_candles: summarize(closed),
      higher_timeframes: higher,
      recent_closed_candles: { columns: ['time_utc', 'open', 'high', 'low', 'close', 'volume'], rows: tail.map(c => [new Date(c.t).toISOString().slice(5, 16), c.o, c.h, c.l, c.c, Math.round(c.v)]) },
      recent_own_results: wins.map(t => `${t.dir}:${t.win ? 'win' : 'loss'}`).join(' ') || 'none',
    };
    const images = cfg.img;
    if (images) state.chart_image = assetId;
    const body = {
      model: cfg.model, state,
      questions: {
        direction: { type: 'choice', instructions: `Will the ${TF_LABEL[cfg.tf]} candle that is currently forming close above its open (up) or below its open (down)? Use all indicators, multi-timeframe trend, candle structure${images ? ' and the chart image' : ''}.`, criteria: { up: 'The candle closes higher than it opened', down: 'The candle closes lower than it opened' } },
        trend_aligned: { type: 'noul', instructions: 'The trend on the selected and higher timeframes points clearly in one direction' },
        risk: { type: 'score', instructions: 'How risky and unpredictable is the next candle (news-like volatility, ranging chop, conflicting signals)?', criteria: ['Low', 'Medium', 'High'] },
      },
    };
    if (images) {
      lastImg = chartImage(closed);
      body.assets = { [assetId]: { type: 'image', format: 'png', data_base64: lastImg } };
      $('imgPrev').src = 'data:image/png;base64,' + lastImg;
    }
    const r = await fetch('/api/jev', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-JEV-Key': cfg.key, 'X-JEV-Images': String(images) }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || j.error || j.detail || `HTTP ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
    const a = j.answers, dir = a.direction.choice, prob = a.direction.probabilities?.[dir] ?? a.direction.confidence;
    const traded = prob >= cfg.minConf;
    lastPred = { dir, probs: a.direction.probabilities, conf: a.direction.confidence, aligned: a.trend_aligned?.noul, risk: a.risk, model: j.model, barT: cur.t };
    pending = { id: crypto.randomUUID(), barT: cur.t, tf: cfg.tf, source: cfg.source, symbol: cfg.symbol, dir, prob, entry: cur.c, size: cfg.size, spread: cfg.spread, traded, at: Date.now() };
    save(LS.pending, pending);
    showVerdict(); render();
    log(`JEV → ${dir.toUpperCase()} ${(prob * 100).toFixed(1)}% @ ${px(cur.c)} ${traded ? '(paper trade opened)' : '(below threshold, skipped)'} [${j.usage?.input_tokens ?? '?'} tok]`);
  } catch (e) { log('JEV error: ' + e.message); setState('ERROR'); }
  finally { busy = false; $('btnPredict').disabled = false; }
}

function setState(t, run) { const s = $('jevState'); s.textContent = t; s.className = 'tag' + (run ? ' run' : ''); }
function showVerdict() {
  const p = lastPred; if (!p) return;
  const up = p.dir === 'up', pu = p.probs?.up ?? (up ? p.conf : 1 - p.conf), pd = p.probs?.down ?? 1 - pu;
  $('verdict').className = 'verdict ' + (up ? 'up' : 'dn');
  $('vArrow').textContent = up ? '▲' : '▼'; $('vArrow').className = 'arrow ' + (up ? 'up' : 'dn');
  $('vDir').textContent = up ? 'BUY · NEXT CANDLE UP' : 'SELL · NEXT CANDLE DOWN';
  $('vSub').textContent = pending?.traded ? 'Paper trade open' : 'Below confidence threshold, no trade';
  $('pUp').style.width = pu * 100 + '%'; $('pDn').style.width = pd * 100 + '%';
  $('pUpT').textContent = (pu * 100).toFixed(1) + '%'; $('pDnT').textContent = (pd * 100).toFixed(1) + '%';
  $('vConf').textContent = p.conf != null ? (p.conf * 100).toFixed(0) + '%' : '—';
  $('vAlign').textContent = p.aligned != null ? (p.aligned * 100).toFixed(0) + '%' : '—';
  $('vRisk').textContent = p.risk?.legend?.[Math.round(p.risk.score)] ?? fmt(p.risk?.score, 1);
  $('vBar').textContent = TF_LABEL[cfg.tf] + ' @ ' + hhmm(p.barT);
  $('vModel').textContent = p.model;
  setState('ACTIVE', true);
}

// ---------- stats / history ----------
function stats() {
  const done = acc.trades.filter(t => t.win !== null), w = done.filter(t => t.win).length, l = done.length - w;
  const pnl = acc.balance - 10000;
  $('sBal').textContent = money(acc.balance);
  $('sPnl').textContent = money(pnl); $('sPnl').className = pnl >= 0 ? 'up' : 'dn';
  $('sAcc').textContent = done.length ? (w / done.length * 100).toFixed(1) + '%' : '—';
  $('sN').textContent = acc.trades.length; $('sWL').textContent = `${w} / ${l}`;
  let s = 0, k = done[0]?.win; for (const t of done) { if (t.win === k) s++; else break; }
  $('sStreak').textContent = done.length ? `${s} ${k ? 'W' : 'L'}` : '—';
}
function renderHistory() {
  $('hist').innerHTML = acc.trades.map(t => `<tr><td>${new Date(t.barT).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</td><td>${t.symbol || ''} ${TF_LABEL[t.tf]}</td>
  <td class="${t.dir === 'up' ? 'up' : 'dn'}">${t.dir === 'up' ? '▲ BUY' : '▼ SELL'}${t.traded ? '' : ' (skip)'}</td><td>${(t.prob * 100).toFixed(0)}%</td><td>${px(t.entry)}</td><td>${px(t.exit)}</td>
  <td class="${t.pnl >= 0 ? 'up' : 'dn'}">${t.traded ? money(t.pnl) : '—'}</td><td class="${t.win ? 'up' : t.win === false ? 'dn' : ''}">${t.win === null ? 'FLAT' : t.win ? 'WIN' : 'LOSS'}</td></tr>`).join('');
  stats();
}

// ---------- UI ----------
function buildTabs() {
  $('tfTabs').innerHTML = TF_ORDER.map(t => `<button data-tf="${t}" class="${t === cfg.tf ? 'on' : ''}">${TF_LABEL[t]}</button>`).join('');
  $('tfTabs').onclick = e => { const t = e.target.dataset.tf; if (t) { cfg.tf = t; $('fTf').value = t; persist(); buildTabs(); lastBarT = null; refresh(); } };
}
function persist() { save(LS.cfg, cfg); }
const needsKey = s => s === 'oanda' || s === 'twelvedata';
function syncSourceUI() {
  const s = $('fSource').value;
  $('symList').innerHTML = PRESETS[s].map(x => `<option value="${x}">`).join('');
  $('dataKeyWrap').style.display = needsKey(s) ? '' : 'none';
  $('fDataKey').value = cfg.dataKeys[s] || '';
  $('dataKeyLbl').textContent = s === 'oanda' ? 'OANDA Practice API token' : 'Twelve Data API key';
}
function applyAuto() { $('btnAuto').textContent = 'AUTO: ' + (cfg.auto ? 'ON' : 'OFF'); $('btnAuto').classList.toggle('on', cfg.auto); $('fAuto').checked = cfg.auto; }

async function init() {
  $('fTf').innerHTML = TF_ORDER.map(t => `<option value="${t}">${TF_LABEL[t]}</option>`).join('');
  const set = () => { $('fKey').value = cfg.key; $('fModel').value = cfg.model; $('fSource').value = cfg.source; $('fSymbol').value = cfg.symbol; $('fTf').value = cfg.tf; $('fConf').value = cfg.minConf; $('fSize').value = cfg.size; $('fSpread').value = cfg.spread; $('fImg').checked = cfg.img; applyAuto(); syncSourceUI(); };
  set(); buildTabs(); renderHistory();
  $('tkSym').textContent = srcLabel();
  $('btnSave').onclick = () => {
    const symbol = $('fSymbol').value.trim().toUpperCase();
    if (!/^[A-Z0-9=^.\-_/]{1,20}$/.test(symbol)) { log('Invalid symbol.'); return; }
    cfg = { ...cfg, key: $('fKey').value.trim(), model: $('fModel').value, source: $('fSource').value, symbol, tf: $('fTf').value, minConf: +$('fConf').value || 0.55, size: +$('fSize').value || 1, spread: Math.max(0, +$('fSpread').value || 0), img: $('fImg').checked, auto: $('fAuto').checked };
    if (needsKey(cfg.source)) cfg.dataKeys[cfg.source] = $('fDataKey').value.trim();
    persist(); applyAuto(); buildTabs(); lastBarT = null; candles = []; $('tkSym').textContent = srcLabel(); log('Settings saved.'); refresh();
  };
  $('btnKey').onclick = () => { $('settings').scrollIntoView(); $('fKey').focus(); };
  $('btnPredict').onclick = () => predict(false);
  $('btnAuto').onclick = () => { cfg.auto = !cfg.auto; persist(); applyAuto(); log('Auto-trade ' + (cfg.auto ? 'ON' : 'OFF')); if (cfg.auto) predict(true); };
  $('btnReset').onclick = () => { if (confirm('Reset paper account and history?')) { acc = { balance: 10000, trades: [] }; pending = null; save(LS.acc, acc); save(LS.pending, null); renderHistory(); } };
  window.addEventListener('resize', render);
  $('fSource').onchange = () => {
    const s = $('fSource').value;
    if (!PRESETS[s].includes($('fSymbol').value.trim().toUpperCase())) $('fSymbol').value = PRESETS[s][0];
    syncSourceUI();
  };
  await refresh();
  if (cfg.auto && !pending) predict(true);
  const loop = async () => { await refresh(); setTimeout(loop, cfg.source === 'twelvedata' ? 15000 : 4000); };
  setTimeout(loop, 4000);
  setInterval(() => {
    const l = candles.at(-1); if (!l) return;
    const s = Math.max(0, Math.round((l.t + TF[cfg.tf] * 1000 - Date.now()) / 1000));
    $('tkCd').textContent = s > TF[cfg.tf] ? '--:--' : `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }, 500);
}
init().catch(e => log('Init failed: ' + e.message));


