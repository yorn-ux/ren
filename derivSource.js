// Deriv public market data: free, no key, no account. Used for the Nasdaq 100 (US Tech 100).
// Deriv's quotes are close to other brokers' NAS100 / USTEC / NDQUSD prices, but not identical.
const SYMBOL_MAP = { US100: 'OTC_NDX' };
const GRANULARITY = { '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
const ENDPOINTS = [
  process.env.DERIV_WS_URL,
  'wss://api.derivws.com/trading/v1/options/ws/public',
  'wss://ws.derivws.com/websockets/v3?app_id=1089',
].filter(Boolean);

const isDerivSupported = pair => Object.prototype.hasOwnProperty.call(SYMBOL_MAP, pair);

// One connection per request: Ren asks rarely (candles are cached), so nothing has to be kept alive.
function request(url, payload) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.close(); } catch (e) {}
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('Deriv timeout')), 10000);
    socket.onopen = () => socket.send(JSON.stringify(payload));
    socket.onmessage = event => {
      let data;
      try { data = JSON.parse(event.data); } catch (e) { return finish(reject, new Error('Deriv sent an unreadable reply')); }
      if (data.error) return finish(reject, new Error(`Deriv error: ${data.error.message}`));
      finish(resolve, data);
    };
    socket.onerror = () => finish(reject, new Error('Deriv connection failed (fetch failed)'));
    socket.onclose = () => finish(reject, new Error('Deriv closed the connection (fetch failed)'));
  });
}

// end: 'latest' or an epoch time in seconds, to page back through history.
async function getDerivCandles(pair, interval = '1h', limit = 200, end = 'latest') {
  const payload = { ticks_history: SYMBOL_MAP[pair], style: 'candles', granularity: GRANULARITY[interval], count: limit, end: String(end) };
  let last;
  for (const url of ENDPOINTS) {
    try {
      const data = await request(url, payload);
      if (!Array.isArray(data.candles)) throw new Error('Deriv returned no candles');
      return data.candles.map(c => ({
        time: Number(c.epoch), open: Number(c.open), high: Number(c.high),
        low: Number(c.low), close: Number(c.close), volume: 0,
      }));
    } catch (e) { last = e; }
  }
  throw last;
}

module.exports = { isDerivSupported, getDerivCandles };
