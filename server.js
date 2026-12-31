// Zero-dependency server: static files + market data proxy + JEV proxy (avoids CORS, keeps key out of URLs)
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const JEV_URL = 'https://api.typesafe.ai/v1/systemone';
const UA = { 'User-Agent': 'Mozilla/5.0' };

const SOURCES = { binance: 'Binance', yahoo: 'Yahoo Finance' }; // yahoo: stocks, forex (EURUSD=X), indices (^GSPC), futures (GC=F), crypto (BTC-USD)
const SYMBOL_RE = /^[A-Za-z0-9=^.\-]{1,20}$/;
const YH_INTERVAL = { m1: ['1m', '5d'], m5: ['5m', '5d'], m15: ['15m', '1mo'], m30: ['30m', '1mo'], h1: ['60m', '3mo'], h4: ['60m', '6mo'], d1: ['1d', '2y'] };
const BN_INTERVAL = { m1: '1m', m5: '5m', m15: '15m', m30: '30m', h1: '1h', h4: '4h', d1: '1d' };

async function candles(source, symbol, tf, limit) {
  if (!SOURCES[source] || !BN_INTERVAL[tf]) throw new Error('bad source/interval');
  if (!SYMBOL_RE.test(symbol || '')) throw new Error('bad symbol');
  const s = { sym: symbol.toUpperCase() };
  if (source === 'binance') {
    const r = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${s.sym}&interval=${BN_INTERVAL[tf]}&limit=${limit}`);
    if (!r.ok) throw new Error(r.status === 400 ? 'Binance: unknown symbol ' + s.sym : 'Binance ' + r.status);
    return (await r.json()).map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
  }
  const [iv, range] = YH_INTERVAL[tf];
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s.sym)}?interval=${iv}&range=${range}`, { headers: UA });
  if (!r.ok) throw new Error(r.status === 404 ? 'Yahoo: unknown symbol ' + s.sym : 'Yahoo ' + r.status);
  const j = (await r.json()).chart.result?.[0];
  if (!j || !j.timestamp) throw new Error('No data (market closed?)');
  const q = j.indicators.quote[0];
  let out = [];
  j.timestamp.forEach((ts, i) => {
    if (q.close[i] == null || q.open[i] == null) return;
    out.push({ t: ts * 1000, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i], v: q.volume[i] || 0 });
  });
  if (tf === 'h4') out = aggregate(out, 4 * 3600e3);
  return out.slice(-limit);
}

function aggregate(rows, ms) {
  const m = new Map();
  for (const r of rows) {
    const k = Math.floor(r.t / ms) * ms;
    const a = m.get(k);
    if (!a) m.set(k, { ...r, t: k });
    else { a.h = Math.max(a.h, r.h); a.l = Math.min(a.l, r.l); a.c = r.c; a.v += r.v; }
  }
  return [...m.values()];
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

function body(req) {
  return new Promise((res, rej) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => res(Buffer.concat(chunks)));
    req.on('error', rej);
  });
}

const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/api/sources') return send(res, 200, SOURCES);
    if (u.pathname === '/api/candles') {
      const data = await candles(u.searchParams.get('source'), u.searchParams.get('symbol'), u.searchParams.get('tf'), Math.min(+u.searchParams.get('limit') || 200, 1000));
      return send(res, 200, data);
    }
    if (u.pathname === '/api/jev' && req.method === 'POST') {
      const key = req.headers['x-jev-key'];
      if (!key) return send(res, 401, { error: 'Missing JEV API key' });
      const hasImages = req.headers['x-jev-images'] === 'true';
      const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
      if (hasImages) headers['TypeSafe-Danger-Zone-Images'] = 'true';
      const raw = await body(req);
      let r, text;
      for (let attempt = 0; attempt < 3; attempt++) {
        r = await fetch(JEV_URL, { method: 'POST', headers, body: raw, signal: AbortSignal.timeout(60000) });
        text = await r.text();
        if (r.status !== 429 && r.status !== 529) break;
        await new Promise(s => setTimeout(s, 1000 * 2 ** attempt));
      }
      res.writeHead(r.status, { 'Content-Type': 'application/json' });
      return res.end(text);
    }
    const file = path.join(PUBLIC, u.pathname === '/' ? 'index.html' : path.normalize(u.pathname).replace(/^(\.\.[\\/])+/, ''));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    send(res, 502, { error: String(e.message || e) + (e.cause ? ' (' + (e.cause.code || e.cause.message) + ')' : '') });
  }
}).listen(PORT, () => console.log(`JEV Gold Trader → http://localhost:${PORT}`));


