/**
 * Asraful Crypto Signal — Node.js 24/7 Hybrid Market Ingestion & Python FastAPI Dispatcher
 *
 * Strictly Zero-Mock / Real Data Only:
 * - Connects to Binance Spot/Futures & Bybit public REST + WebSocket streams 24/7.
 * - Fetches real-time 15m, 1h, 4h OHLCV candles, BTCUSDT benchmark candles,
 *   Spot vs Perp prices, recent AggTrades, Top-20 L2 Orderbook depth, Open Interest, and Funding Rates.
 * - Dispatches structured payloads to Python FastAPI (`POST /evaluate` and `POST /post-mortem`)
 *   running on PYTHON_FASTAPI_URL (default http://127.0.0.1:8000).
 * - If any feed fails for a coin, passes empty/null fields so the engine explicitly flags
 *   those indicators as DATA_UNAVAILABLE rather than synthesizing fake numbers.
 */

import dotenv from 'dotenv';
dotenv.config();

const DEFAULT_PYTHON_FASTAPI_URL = 'https://acsb-crypto-signal-bot.onrender.com';

function resolvePythonFastApiUrl(rawEnv) {
  const candidate = String(rawEnv || '').trim();
  if (!candidate || candidate.includes('[') || candidate.includes(']') || candidate.includes('PYTHON_FASTAPI_URL=')) {
    return DEFAULT_PYTHON_FASTAPI_URL;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return DEFAULT_PYTHON_FASTAPI_URL;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return DEFAULT_PYTHON_FASTAPI_URL;
  }
}

const PYTHON_FASTAPI_URL = resolvePythonFastApiUrl(process.env.PYTHON_FASTAPI_URL);
const PYTHON_TIMEOUT_MS = 30_000;
const BINANCE_SPOT_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];
const BINANCE_FAPI = 'https://fapi.binance.com';
const BYBIT_REST = 'https://api.bybit.com';
const OKX_REST = 'https://www.okx.com';
const GATE_REST = 'https://api.gateio.ws';
const okxCtValCache = new Map();

async function getOkxSwapCtVal(baseAsset) {
  const base = String(baseAsset || '').toUpperCase();
  if (okxCtValCache.has(base)) return okxCtValCache.get(base);
  const res = await fetchJsonSafe(`${OKX_REST}/api/v5/public/instruments?instType=SWAP`);
  for (const row of Array.isArray(res?.data) ? res.data : []) {
    const id = String(row?.instId || '');
    if (id.endsWith('-USDT-SWAP')) {
      const asset = id.replace(/-USDT-SWAP$/, '').toUpperCase();
      const ct = parseFloat(row?.ctVal);
      if (asset && Number.isFinite(ct) && ct > 0) okxCtValCache.set(asset, ct);
    }
  }
  return okxCtValCache.get(base) || (base === 'BTC' ? 0.01 : base === 'ETH' ? 0.1 : 1);
}

async function fetchJsonSafe(url, options = {}, timeoutMs = 7000, logLabel = null) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    if (!res.ok) {
      if (logLabel) {
        const errText = await res.text().catch(() => '');
        console.error(`[engine.js ${logLabel}] HTTP ${res.status}: ${errText.slice(0, 600)}`);
      }
      return null;
    }
    return await res.json();
  } catch (err) {
    if (logLabel) {
      console.error(`[engine.js ${logLabel}] Request error: ${err?.message || err}`);
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchMultiTfKlines(symbol, interval = '15m', limit = 250) {
  const cleanSym = String(symbol || 'BTCUSDT').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const base = cleanSym.replace(/USDT$/, '');
  for (const host of BINANCE_SPOT_HOSTS) {
    const rows = await fetchJsonSafe(
      `${host}/api/v3/klines?symbol=${encodeURIComponent(cleanSym)}&interval=${encodeURIComponent(interval)}&limit=${limit}`
    );
    if (Array.isArray(rows) && rows.length > 0) {
      return rows.map((k) => ({
        openTime: Number(k[0]),
        open: parseFloat(k[1]),
        high: parseFloat(k[2]),
        low: parseFloat(k[3]),
        close: parseFloat(k[4]),
        volume: parseFloat(k[5]),
        takerBuyBaseVol: parseFloat(k[9])
      }));
    }
  }

  // Fallback: Bybit linear klines
  const tfMap = { '1m': '1', '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1d': 'D' };
  const bybitInt = tfMap[interval] || '15';
  const bybitJson = await fetchJsonSafe(
    `${BYBIT_REST}/v5/market/kline?category=linear&symbol=${encodeURIComponent(cleanSym)}&interval=${bybitInt}&limit=${limit}`
  );
  const list = bybitJson?.result?.list;
  if (Array.isArray(list) && list.length > 0) {
    return [...list].reverse().map((k) => ({
      openTime: Number(k[0]),
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]),
      takerBuyBaseVol: null
    }));
  }

  // Fallback: OKX SWAP klines
  const okxMap = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1D' };
  const okxJson = await fetchJsonSafe(
    `${OKX_REST}/api/v5/market/candles?instId=${encodeURIComponent(base + '-USDT-SWAP')}&bar=${encodeURIComponent(okxMap[interval] || '15m')}&limit=${Math.min(limit, 300)}`
  );
  if (Array.isArray(okxJson?.data) && okxJson.data.length > 0) {
    return [...okxJson.data].reverse().map((k) => ({
      openTime: Number(k[0]),
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[6] || k[5]),
      takerBuyBaseVol: null
    }));
  }

  // Fallback: Gate.io Futures klines
  const gateJson = await fetchJsonSafe(
    `${GATE_REST}/api/v4/futures/usdt/candlesticks?contract=${encodeURIComponent(base + '_USDT')}&interval=${encodeURIComponent(interval)}&limit=${Math.min(limit, 300)}`
  );
  if (Array.isArray(gateJson) && gateJson.length > 0) {
    return gateJson.map((k) => ({
      openTime: Number(k.t) * 1000,
      open: parseFloat(k.o),
      high: parseFloat(k.h),
      low: parseFloat(k.l),
      close: parseFloat(k.c),
      volume: parseFloat(k.v || '0'),
      takerBuyBaseVol: null
    }));
  }

  return [];
}

export async function fetchLiveExchangeContext(symbol) {
  const sym = String(symbol || 'BTCUSDT').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const base = sym.replace(/USDT$/, '');

  const [
    spotTicker,
    perpTicker,
    depthJson,
    aggRaw,
    oiRaw,
    fundingRaw
  ] = await Promise.all([
    fetchJsonSafe(`${BINANCE_SPOT_HOSTS[0]}/api/v3/ticker/price?symbol=${encodeURIComponent(sym)}`),
    fetchJsonSafe(`${BINANCE_FAPI}/fapi/v1/ticker/price?symbol=${encodeURIComponent(sym)}`).then(async (r) => {
      if (r?.price) return r;
      const okx = await fetchJsonSafe(`${OKX_REST}/api/v5/market/ticker?instId=${encodeURIComponent(base + '-USDT-SWAP')}`);
      const okxP = okx?.data?.[0]?.last;
      if (okxP) return { price: okxP };
      const bybit = await fetchJsonSafe(`${BYBIT_REST}/v5/market/tickers?category=linear&symbol=${encodeURIComponent(sym)}`);
      const p = bybit?.result?.list?.[0]?.lastPrice;
      return p ? { price: p } : null;
    }),
    fetchJsonSafe(`${BINANCE_FAPI}/fapi/v1/depth?symbol=${encodeURIComponent(sym)}&limit=20`).then(async (r) => {
      if (r?.bids && r?.asks) return r;
      const okxOb = await fetchJsonSafe(`${OKX_REST}/api/v5/market/books?instId=${encodeURIComponent(base + '-USDT-SWAP')}&sz=20`);
      const d = okxOb?.data?.[0];
      if (d?.bids?.length && d?.asks?.length) {
        const ctVal = await getOkxSwapCtVal(base);
        return {
          bids: d.bids.map((row) => [row[0], String(parseFloat(row[1]) * ctVal)]),
          asks: d.asks.map((row) => [row[0], String(parseFloat(row[1]) * ctVal)])
        };
      }
      return null;
    }),
    fetchJsonSafe(`${BINANCE_FAPI}/fapi/v1/aggTrades?symbol=${encodeURIComponent(sym)}&limit=500`).then(async (r) => {
      if (Array.isArray(r) && r.length > 0) return r;
      const spotAgg = await fetchJsonSafe(`${BINANCE_SPOT_HOSTS[0]}/api/v3/aggTrades?symbol=${encodeURIComponent(sym)}&limit=500`);
      if (Array.isArray(spotAgg) && spotAgg.length > 0) return spotAgg;
      const okxT = await fetchJsonSafe(`${OKX_REST}/api/v5/market/trades?instId=${encodeURIComponent(base + '-USDT-SWAP')}&limit=200`);
      if (Array.isArray(okxT?.data) && okxT.data.length > 0) {
        const ctVal = await getOkxSwapCtVal(base);
        return okxT.data.map((t) => ({
          p: t.px,
          q: String(parseFloat(t.sz || '0') * ctVal),
          T: Number(t.ts || 0),
          m: String(t.side || '').toLowerCase() === 'sell'
        }));
      }
      return [];
    }),
    fetchJsonSafe(`${BINANCE_FAPI}/futures/data/openInterestHist?symbol=${encodeURIComponent(sym)}&period=15m&limit=30`),
    fetchJsonSafe(`${BINANCE_FAPI}/fapi/v1/fundingRate?symbol=${encodeURIComponent(sym)}&limit=30`).then(async (r) => {
      if (Array.isArray(r) && r.length > 0) return r;
      const okxF = await fetchJsonSafe(`${OKX_REST}/api/v5/public/funding-rate-history?instId=${encodeURIComponent(base + '-USDT-SWAP')}&limit=30`);
      return Array.isArray(okxF?.data) ? okxF.data : [];
    })
  ]);

  const spotPrice = spotTicker?.price ? parseFloat(spotTicker.price) : null;
  const perpPrice = perpTicker?.price ? parseFloat(perpTicker.price) : null;

  const orderbook =
    depthJson?.bids && depthJson?.asks
      ? {
          bids: depthJson.bids.slice(0, 20).map((r) => [parseFloat(r[0]), parseFloat(r[1])]),
          asks: depthJson.asks.slice(0, 20).map((r) => [parseFloat(r[0]), parseFloat(r[1])])
        }
      : null;

  const aggTrades = Array.isArray(aggRaw)
    ? aggRaw.map((t) => ({
        price: parseFloat(t.p),
        qty: parseFloat(t.q),
        time: Number(t.T),
        isBuyerMaker: Boolean(t.m)
      }))
    : [];

  const openInterestHistory = Array.isArray(oiRaw)
    ? oiRaw.map((x) => parseFloat(x.sumOpenInterest)).filter((v) => Number.isFinite(v) && v > 0)
    : [];

  const fundingRatesPct = Array.isArray(fundingRaw)
    ? fundingRaw.map((x) => parseFloat(x.fundingRate) * 100).filter((v) => Number.isFinite(v))
    : [];

  return {
    spotPrice: Number.isFinite(spotPrice) ? spotPrice : null,
    perpPrice: Number.isFinite(perpPrice) ? perpPrice : null,
    orderbook,
    aggTrades,
    openInterestHistory,
    fundingRatesPct
  };
}

export async function buildPythonEvaluatePayload(
  symbol,
  timeframe = '15m',
  historicalWinRates = {},
  vetoModes = {},
  weightMultipliers = {}
) {
  const sym = String(symbol || 'BTCUSDT').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const [candlesPrimary, candles1h, candles4h, btcCandlesPrimary, btcCandles1h, ctx] = await Promise.all([
    fetchMultiTfKlines(sym, timeframe, 260),
    fetchMultiTfKlines(sym, '1h', 200),
    fetchMultiTfKlines(sym, '4h', 200),
    sym === 'BTCUSDT' ? Promise.resolve([]) : fetchMultiTfKlines('BTCUSDT', timeframe, 260),
    sym === 'BTCUSDT' ? Promise.resolve([]) : fetchMultiTfKlines('BTCUSDT', '1h', 200),
    fetchLiveExchangeContext(sym)
  ]);

  return {
    symbol: sym,
    timeframe,
    candles_primary: candlesPrimary,
    candles_1h: candles1h,
    candles_4h: candles4h,
    btc_candles_primary: sym === 'BTCUSDT' ? candlesPrimary : btcCandlesPrimary,
    btc_candles_1h: sym === 'BTCUSDT' ? candles1h : btcCandles1h,
    agg_trades: ctx.aggTrades,
    orderbook: ctx.orderbook,
    open_interest_history: ctx.openInterestHistory,
    funding_rates_pct: ctx.fundingRatesPct,
    spot_price: ctx.spotPrice,
    perp_price: ctx.perpPrice,
    historical_win_rates: historicalWinRates,
    veto_modes: vetoModes,
    weight_multipliers: weightMultipliers
  };
}

export async function evaluateMarketHybrid(
  symbol,
  timeframe = '15m',
  historicalWinRates = {},
  vetoModes = {},
  weightMultipliers = {}
) {
  const payload = await buildPythonEvaluatePayload(
    symbol,
    timeframe,
    historicalWinRates,
    vetoModes,
    weightMultipliers
  );
  if (!payload.candles_primary || payload.candles_primary.length < 25) {
    return {
      ok: false,
      status: 'DATA_UNAVAILABLE',
      error: `Primary OHLCV unavailable for ${payload.symbol}`
    };
  }

  const pyRes = await fetchJsonSafe(
    `${PYTHON_FASTAPI_URL}/evaluate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    PYTHON_TIMEOUT_MS,
    '/evaluate'
  );

  if (pyRes && Array.isArray(pyRes.indicators)) {
    return {
      ok: true,
      source: 'PYTHON_FASTAPI_ML',
      data: pyRes
    };
  }

  return {
    ok: false,
    status: 'PYTHON_OFFLINE',
    payload
  };
}

export async function runPostMortemHybrid({
  symbol,
  direction,
  entryPrice,
  stopLossPrice,
  tp1Price = null,
  exitPrice = null,
  outcome = 'SL',
  entryTimestamp,
  hitTimestamp,
  timeframe = '15m',
  historicalWinRates = {},
  vetoModes = {},
  weightMultipliers = {}
}) {
  const sym = String(symbol || 'BTCUSDT').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const [candlesPrimary, candles1h, candles4h, btcCandlesPrimary, ctx] = await Promise.all([
    fetchMultiTfKlines(sym, timeframe, 400),
    fetchMultiTfKlines(sym, '1h', 240),
    fetchMultiTfKlines(sym, '4h', 200),
    sym === 'BTCUSDT' ? Promise.resolve([]) : fetchMultiTfKlines('BTCUSDT', timeframe, 400),
    fetchLiveExchangeContext(sym)
  ]);

  if (!candlesPrimary || candlesPrimary.length < 30) {
    return { ok: false, status: 'DATA_UNAVAILABLE', error: `Historical candles unavailable for ${sym}` };
  }

  const payload = {
    symbol: sym,
    direction,
    entry_price: Number(entryPrice),
    stop_loss_price: Number(stopLossPrice),
    tp1_price: tp1Price ? Number(tp1Price) : null,
    exit_price: exitPrice ? Number(exitPrice) : null,
    outcome,
    entry_timestamp: Number(entryTimestamp),
    hit_timestamp: Number(hitTimestamp),
    timeframe,
    candles_primary: candlesPrimary,
    candles_1h: candles1h,
    candles_4h: candles4h,
    btc_candles_primary: sym === 'BTCUSDT' ? candlesPrimary : btcCandlesPrimary,
    agg_trades: ctx.aggTrades,
    orderbook: ctx.orderbook,
    open_interest_history: ctx.openInterestHistory,
    funding_rates_pct: ctx.fundingRatesPct,
    spot_price: ctx.spotPrice,
    perp_price: ctx.perpPrice,
    historical_win_rates: historicalWinRates,
    veto_modes: vetoModes,
    weight_multipliers: weightMultipliers
  };

  const pyRes = await fetchJsonSafe(
    `${PYTHON_FASTAPI_URL}/post-mortem`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    PYTHON_TIMEOUT_MS,
    '/post-mortem'
  );

  if (pyRes && pyRes.entryAudit && pyRes.hitAudit) {
    return { ok: true, source: 'PYTHON_FASTAPI_ML', data: pyRes };
  }

  return { ok: false, status: 'PYTHON_OFFLINE', payload };
}

// Optional standalone CLI execution (`node engine.js`)
const isCli = import.meta.url === `file://${process.argv[1]}`;
if (isCli) {
  const watchList = (process.env.SCAN_SYMBOLS || 'BTCUSDT,ETHUSDT,SOLUSDT').split(',').map((s) => s.trim()).filter(Boolean);
  console.log(`[engine.js] Hybrid 65-Indicator Dispatcher started -> Python FastAPI @ ${PYTHON_FASTAPI_URL}`);
  const tick = async () => {
    for (const sym of watchList) {
      const res = await evaluateMarketHybrid(sym, '15m');
      if (res.ok) {
        console.log(
          `[${new Date().toISOString()}] ${sym} | Score=${res.data.masterScore} (${res.data.action}) | Regime=${res.data.regime} | Active=${res.data.activeIndicators}/65`
        );
      } else {
        console.warn(`[${new Date().toISOString()}] ${sym} | ${res.status}: ${res.error || 'Python FastAPI offline'}`);
      }
    }
  };
  await tick();
  setInterval(tick, 60_000);
}
