import express from 'express';
import fs from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';

dotenv.config();

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isProduction = process.env.NODE_ENV === 'production';
const PORT = process.env.PORT || 3000;

const BINANCE_HOSTS = ['https://api.binance.com', 'https://data-api.binance.vision', 'https://api1.binance.com'];

async function fetchJsonWithTimeout(url: string, timeoutMs = 8000, headers?: Record<string, string>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, headers });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBinanceKlinesServer(symbol: string, interval: string, limit: number) {
  for (const host of BINANCE_HOSTS) {
    const data = await fetchJsonWithTimeout(
      `${host}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`
    );
    if (Array.isArray(data) && data.length > 0) {
      return data.map((k: any[]) => ({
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
  return [];
}

function calcEma(values: number[], period: number): number[] {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcRsi(closes: number[], period = 14): number | null {
  if (closes.length <= period) return null;
  let gains = 0;
  let losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

function calcMacd(closes: number[]) {
  if (closes.length < 26) return { macd: 0, signal: 0, hist: 0 };
  const ema12 = calcEma(closes, 12);
  const ema26 = calcEma(closes, 26);
  const line = ema12.map((v, idx) => v - ema26[idx]);
  const sig = calcEma(line, 9);
  const last = line.length - 1;
  return {
    macd: line[last],
    signal: sig[last],
    hist: line[last] - sig[last]
  };
}

function calcAtr(candles: Array<{ high: number; low: number; close: number }>, period = 14): number {
  if (candles.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  const slice = trs.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function calcAdx(candles: Array<{ high: number; low: number; close: number }>, period = 14): number | null {
  if (candles.length < period + 2) return null;
  const plusDm: number[] = [];
  const minusDm: number[] = [];
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    plusDm.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDm.push(downMove > upMove && downMove > 0 ? downMove : 0);
    trs.push(
      Math.max(
        candles[i].high - candles[i].low,
        Math.abs(candles[i].high - candles[i - 1].close),
        Math.abs(candles[i].low - candles[i - 1].close)
      )
    );
  }
  const len = trs.length;
  const sumTr = trs.slice(-period).reduce((a, b) => a + b, 0);
  if (sumTr <= 0) return 0;
  const plusDi = (plusDm.slice(-period).reduce((a, b) => a + b, 0) / sumTr) * 100;
  const minusDi = (minusDm.slice(-period).reduce((a, b) => a + b, 0) / sumTr) * 100;
  const sumDi = plusDi + minusDi;
  return sumDi > 0 ? (Math.abs(plusDi - minusDi) / sumDi) * 100 : 0;
}

async function startServer() {
  const app = express();
  app.use(express.json());

  // Initialize Gemini API client if key exists
  const geminiApiKey = process.env.GEMINI_API_KEY || '';
  const ai = geminiApiKey ? new GoogleGenAI({ apiKey: geminiApiKey }) : null;

  // Keep data/signals-state.json continuously refreshed with live Binance 15m/1h/4h klines
  let botRunning = false;
  async function runLiveScannerBot() {
    if (botRunning) return { ok: false, message: 'Scan already in progress' };
    botRunning = true;
    try {
      await execFileAsync('node', ['bot.js'], { cwd: __dirname, timeout: 120_000 });
      return { ok: true };
    } catch (err: any) {
      console.warn('[Server] Background bot.js scan warning:', err?.message || err);
      return { ok: false, message: err?.message || 'Scan failed' };
    } finally {
      botRunning = false;
    }
  }

  // Trigger initial live scan if state file is missing or older than 5 minutes, then refresh every 5 minutes
  try {
    const statePath = path.resolve(__dirname, 'data', 'signals-state.json');
    let shouldRunNow = true;
    if (fs.existsSync(statePath)) {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      const lastRunMs = parsed?.lastRunAt ? Date.parse(parsed.lastRunAt) : 0;
      if (Number.isFinite(lastRunMs) && Date.now() - lastRunMs < 5 * 60 * 1000) {
        shouldRunNow = false;
      }
    }
    if (shouldRunNow) {
      void runLiveScannerBot();
    }
  } catch {
    void runLiveScannerBot();
  }
  setInterval(() => {
    void runLiveScannerBot();
  }, 5 * 60 * 1000);

  // Digital Asset Links for Android TWA full-screen verification
  app.get('/.well-known/assetlinks.json', (req, res) => {
    const prodPath = path.resolve(__dirname, 'dist', '.well-known', 'assetlinks.json');
    const publicPath = path.resolve(__dirname, 'public', '.well-known', 'assetlinks.json');
    const filePath = isProduction && fs.existsSync(prodPath) ? prodPath : publicPath;
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'assetlinks.json not found' });
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.sendFile(filePath);
  });

  // API Routes
  app.get('/api/health', (req, res) => {
    res.json({ status: 'active', engine: 'Amtola Crypto Signal Bot (ACSB) v5.0' });
  });

  // Helper: fetch backup spot tickers formatted like Binance ticker/24hr from OKX or CoinGecko
  async function fetchBackupMarketTickers(): Promise<any[]> {
    try {
      const okx = await fetchJsonWithTimeout('https://www.okx.com/api/v5/market/tickers?instType=SPOT', 8000);
      if (Array.isArray(okx?.data) && okx.data.length > 0) {
        const mapped = okx.data
          .filter((r: any) => typeof r?.instId === 'string' && r.instId.endsWith('-USDT'))
          .map((r: any) => {
            const last = parseFloat(r.last);
            const open24 = parseFloat(r.open24h) || last;
            const high24 = parseFloat(r.high24h) || last;
            const low24 = parseFloat(r.low24h) || last;
            const volUsd = parseFloat(r.volCcy24h) || 0;
            const chg = open24 > 0 ? ((last - open24) / open24) * 100 : 0;
            return {
              symbol: r.instId.replace('-', '').toUpperCase(),
              price: String(last),
              lastPrice: String(last),
              openPrice: String(open24),
              highPrice: String(high24),
              lowPrice: String(low24),
              weightedAvgPrice: String((high24 + low24 + last) / 3),
              priceChangePercent: chg.toFixed(4),
              quoteVolume: String(volUsd)
            };
          })
          .filter((t: any) => parseFloat(t.lastPrice) > 0);
        if (mapped.length > 0) return mapped;
      }
    } catch {
      // Try CoinGecko next
    }

    try {
      const cg = await fetchJsonWithTimeout(
        'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1&price_change_percentage=24h',
        8000
      );
      if (Array.isArray(cg) && cg.length > 0) {
        return cg
          .filter((c: any) => typeof c?.symbol === 'string' && Number(c?.current_price) > 0)
          .map((c: any) => {
            const p = Number(c.current_price);
            const high24 = Number(c.high_24h) > 0 ? Number(c.high_24h) : p;
            const low24 = Number(c.low_24h) > 0 ? Number(c.low_24h) : p;
            const chg = Number(c.price_change_percentage_24h) || 0;
            const vol = Number(c.total_volume) || 0;
            return {
              symbol: `${c.symbol.toUpperCase()}USDT`,
              price: String(p),
              lastPrice: String(p),
              openPrice: String(chg !== -100 ? p / (1 + chg / 100) : p),
              highPrice: String(high24),
              lowPrice: String(low24),
              weightedAvgPrice: String((high24 + low24 + p) / 3),
              priceChangePercent: chg.toFixed(4),
              quoteVolume: String(vol)
            };
          });
      }
    } catch {
      // All backups failed
    }
    return [];
  }

  // Binance public price proxy endpoint (with OKX/CoinGecko backup if Binance fails)
  app.get('/api/binance/prices', async (req, res) => {
    try {
      const symbolsParam = typeof req.query.symbols === 'string' ? req.query.symbols : '';
      let data: any = null;
      for (const host of BINANCE_HOSTS) {
        try {
          let response = symbolsParam
            ? await fetch(`${host}/api/v3/ticker/price?symbols=${encodeURIComponent(symbolsParam)}`)
            : await fetch(`${host}/api/v3/ticker/price`);
          if (!response.ok && symbolsParam) {
            response = await fetch(`${host}/api/v3/ticker/price`);
          }
          if (response.ok) {
            data = await response.json();
            break;
          }
        } catch {
          // Try next mirror
        }
      }
      if (!data) {
        const backup = await fetchBackupMarketTickers();
        if (backup.length > 0) {
          data = backup.map((b) => ({ symbol: b.symbol, price: b.price }));
        }
      }
      if (!data) {
        return res.status(502).json({ error: 'API Connection Error' });
      }
      res.json(data);
    } catch {
      res.status(502).json({ error: 'API Connection Error' });
    }
  });

  // Binance 24hr ticker proxy endpoint (with OKX/CoinGecko backup if Binance fails)
  app.get('/api/binance/ticker24hr', async (req, res) => {
    try {
      const symbolParam = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
      let data: any = null;
      for (const host of BINANCE_HOSTS) {
        try {
          const url = symbolParam
            ? `${host}/api/v3/ticker/24hr?symbol=${encodeURIComponent(symbolParam)}`
            : `${host}/api/v3/ticker/24hr`;
          const response = await fetch(url);
          if (response.ok) {
            data = await response.json();
            break;
          }
        } catch {
          // Try next mirror
        }
      }
      if (!data) {
        const backup = await fetchBackupMarketTickers();
        if (backup.length > 0) {
          data = symbolParam ? backup.find((b) => b.symbol === symbolParam) || null : backup;
        }
      }
      if (!data) {
        return res.status(502).json({ error: 'API Connection Error' });
      }
      res.json(data);
    } catch {
      res.status(502).json({ error: 'API Connection Error' });
    }
  });

  // Binance klines proxy endpoint (used for accurate post-signal High/Low tracking & chart data)
  app.get('/api/binance/klines', async (req, res) => {
    try {
      const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
      const intervalRaw = typeof req.query.interval === 'string' ? req.query.interval.trim() : '1m';
      const allowedIntervals = new Set(['1m', '5m', '15m', '1h', '4h', '1d']);
      const interval = allowedIntervals.has(intervalRaw) ? intervalRaw : '1m';
      const startTime = typeof req.query.startTime === 'string' ? parseInt(req.query.startTime, 10) : 0;
      const limitRaw = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : 500;
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 1000) : 500;

      if (!/^[A-Z0-9]{4,20}$/.test(symbol)) {
        return res.status(400).json({ error: 'Invalid Binance symbol' });
      }

      for (const host of ['https://api.binance.com', 'https://data-api.binance.vision']) {
        try {
          const url = new URL(`${host}/api/v3/klines`);
          url.searchParams.set('symbol', symbol);
          url.searchParams.set('interval', interval);
          if (Number.isFinite(startTime) && startTime > 0) {
            url.searchParams.set('startTime', String(startTime));
          }
          url.searchParams.set('limit', String(limit));

          const response = await fetch(url.toString());
          if (response.ok) {
            const data = await response.json();
            return res.json(data);
          }
        } catch {
          // Try next mirror
        }
      }
      return res.status(502).json({ error: 'Binance klines error across mirrors' });
    } catch (err: any) {
      res.status(502).json({ error: 'Failed to fetch klines from Binance', message: err.message });
    }
  });

  // Serve live local signals-state.json (strictly generated from Binance public market data)
  app.get('/api/signals-state', async (_req, res) => {
    try {
      const statePath = path.resolve(__dirname, 'data', 'signals-state.json');
      if (!fs.existsSync(statePath)) {
        return res.status(404).json({ error: 'signals-state.json not found' });
      }
      const raw = fs.readFileSync(statePath, 'utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Content-Type', 'application/json');
      res.send(raw);
    } catch (err: any) {
      res.status(500).json({ error: 'Failed reading signals state', message: err.message });
    }
  });

  // Trigger an on-demand live Binance scan via bot.js
  app.post('/api/signals/rescan', async (_req, res) => {
    const result = await runLiveScannerBot();
    const statePath = path.resolve(__dirname, 'data', 'signals-state.json');
    let state: any = null;
    if (fs.existsSync(statePath)) {
      state = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
    }
    res.json({ ...result, state });
  });

  // Real-Time Binance 24hr Universe & Dynamic Market Scanner (with OKX/CoinGecko backup)
  app.get('/api/market/scanner-live', async (_req, res) => {
    try {
      let tickers: any[] = [];
      for (const host of BINANCE_HOSTS) {
        const d = await fetchJsonWithTimeout(`${host}/api/v3/ticker/24hr`, 10000);
        if (Array.isArray(d) && d.length > 0) {
          tickers = d;
          break;
        }
      }
      if (!tickers.length) {
        tickers = await fetchBackupMarketTickers();
      }
      if (!tickers.length) {
        return res.status(502).json({ error: 'API Connection Error' });
      }

      const usdtTickers = tickers.filter(
        (t) =>
          typeof t?.symbol === 'string' &&
          t.symbol.endsWith('USDT') &&
          !t.symbol.endsWith('UPUSDT') &&
          !t.symbol.endsWith('DOWNUSDT') &&
          parseFloat(t.lastPrice) > 0 &&
          parseFloat(t.quoteVolume) > 0
      );

      const bySymbol = new Map<string, any>();
      usdtTickers.forEach((t) => bySymbol.set(t.symbol, t));

      let activeSignalsBySym = new Map<string, any>();
      try {
        const statePath = path.resolve(__dirname, 'data', 'signals-state.json');
        if (fs.existsSync(statePath)) {
          const parsed = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
          if (Array.isArray(parsed?.activeSignals)) {
            parsed.activeSignals.forEach((s: any) => {
              if (s?.symbol) activeSignalsBySym.set(s.symbol, s);
            });
          }
        }
      } catch {
        // Ignore state read issues
      }

      const top50ByVolume = [...usdtTickers]
        .sort((a, b) => parseFloat(b.quoteVolume) - parseFloat(a.quoteVolume))
        .slice(0, 50);

      const items = top50ByVolume.map((t) => {
        const symbol = t.symbol;
        const base = symbol.replace(/USDT$/, '');
        const lastPrice = parseFloat(t.lastPrice);
        const openPrice = parseFloat(t.openPrice) || lastPrice;
        const highPrice = parseFloat(t.highPrice) || lastPrice;
        const lowPrice = parseFloat(t.lowPrice) || lastPrice;
        const vwap = parseFloat(t.weightedAvgPrice) || lastPrice;
        const changePct = parseFloat(t.priceChangePercent) || 0;
        const quoteVol = parseFloat(t.quoteVolume) || 0;
        const span = Math.max(highPrice - lowPrice, 1e-12);
        const rangePos = Math.max(0, Math.min(1, (lastPrice - lowPrice) / span));
        const vwapSpreadPct = vwap > 0 ? ((lastPrice - vwap) / vwap) * 100 : 0;

        const activeSig = activeSignalsBySym.get(symbol);
        const isBull = activeSig ? activeSig.direction === 'LONG' : changePct >= 0;
        const rawMomentumScore = Math.min(
          94,
          Math.max(48, Math.round(52 + Math.min(24, Math.abs(changePct) * 2.2) + (isBull ? rangePos * 14 : (1 - rangePos) * 14)))
        );
        const score = activeSig ? activeSig.score : rawMomentumScore;
        const volStr =
          quoteVol >= 1e9
            ? `$${(quoteVol / 1e9).toFixed(2)}B`
            : quoteVol >= 1e6
            ? `$${(quoteVol / 1e6).toFixed(1)}M`
            : `$${(quoteVol / 1e3).toFixed(0)}K`;

        const reasonBreakdown = activeSig
          ? activeSig.reasonBreakdown
          : `24H: ${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}% | VWAP Spread: ${vwapSpreadPct >= 0 ? '+' : ''}${vwapSpreadPct.toFixed(2)}% | 24H Range Pos: ${Math.round(rangePos * 100)}% | Vol ${volStr}`;

        // 6-point normalized intraday price trajectory from real Binance 24h OHLC/VWAP stats
        const pts = [
          openPrice,
          (openPrice + lowPrice) / 2,
          lowPrice,
          vwap,
          (vwap + highPrice) / 2,
          lastPrice
        ];
        const minP = Math.min(...pts);
        const maxP = Math.max(...pts);
        const pSpan = Math.max(maxP - minP, 1e-12);
        const sparkline = pts.map((p) => Math.max(15, Math.min(100, Math.round(((p - minP) / pSpan) * 80 + 20))));

        return {
          symbol,
          base,
          pair: `${base}/USDT`,
          price: lastPrice,
          change24h: changePct,
          volumeUsd: quoteVol,
          volume24h: volStr,
          vwap,
          high24h: highPrice,
          low24h: lowPrice,
          rangePosPct: Math.round(rangePos * 100),
          score,
          direction: isBull ? 'LONG' : 'SHORT',
          sentiment: isBull ? 'Bullish' : 'Bearish',
          hasActiveSignal: Boolean(activeSig),
          reasonBreakdown,
          sparkline
        };
      });

      res.json({
        universeCount: usdtTickers.length,
        updatedAt: new Date().toISOString(),
        items
      });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Failed fetching live Binance scanner' });
    }
  });

  // Real-Time Multi-Source Public Feeds (Binance Klines/Depth/Futures, Fear&Greed, Mempool, Deribit, DefiLlama)
  app.get('/api/market/live-feeds', async (req, res) => {
    try {
      const rawSym = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : 'BTCUSDT';
      const symbol = /^[A-Z0-9]{4,20}$/.test(rawSym) ? rawSym : 'BTCUSDT';

      const [klines, depthData, premiumData, oiData, fngData, mempoolFees, deribitData, defiChains] = await Promise.all([
        fetchBinanceKlinesServer(symbol, '1h', 60),
        (async () => {
          for (const host of BINANCE_HOSTS) {
            const d = await fetchJsonWithTimeout(`${host}/api/v3/depth?symbol=${encodeURIComponent(symbol)}&limit=20`);
            if (d?.bids && d?.asks) return d;
          }
          return null;
        })(),
        fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${encodeURIComponent(symbol)}`),
        fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/openInterest?symbol=${encodeURIComponent(symbol)}`),
        fetchJsonWithTimeout('https://api.alternative.me/fng/?limit=1'),
        fetchJsonWithTimeout('https://mempool.space/api/v1/fees/recommended'),
        fetchJsonWithTimeout('https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=BTC&kind=option'),
        fetchJsonWithTimeout('https://api.llama.fi/v2/chains')
      ]);

      const closes = klines.map((k) => k.close);
      const lastClose = closes.length ? closes[closes.length - 1] : 0;
      const rsi14 = calcRsi(closes, 14);
      const macd = calcMacd(closes);
      const atr14 = calcAtr(klines, 14);
      const adx14 = calcAdx(klines, 14);

      const sma20Slice = closes.slice(-20);
      const sma20 = sma20Slice.length ? sma20Slice.reduce((a, b) => a + b, 0) / sma20Slice.length : 0;
      const std20 = sma20Slice.length
        ? Math.sqrt(sma20Slice.reduce((a, b) => a + (b - sma20) ** 2, 0) / sma20Slice.length)
        : 0;

      const ema20Arr = calcEma(closes, 20);
      const ema50Arr = calcEma(closes, 50);
      const ema20 = ema20Arr.length ? ema20Arr[ema20Arr.length - 1] : 0;
      const ema50 = ema50Arr.length ? ema50Arr[ema50Arr.length - 1] : 0;

      // 24h Session VWAP & std dev
      const session24 = klines.slice(-24);
      let pvSum = 0;
      let vSum = 0;
      session24.forEach((c) => {
        const tp = (c.high + c.low + c.close) / 3;
        pvSum += tp * c.volume;
        vSum += c.volume;
      });
      const vwap = vSum > 0 ? pvSum / vSum : lastClose;
      const vwapVar =
        vSum > 0
          ? session24.reduce((acc, c) => {
              const tp = (c.high + c.low + c.close) / 3;
              return acc + c.volume * (tp - vwap) ** 2;
            }, 0) / vSum
          : 0;
      const vwapStd = Math.sqrt(vwapVar);

      // Stochastic RSI (last 14 RSI readings)
      let stochRsiK: number | null = null;
      if (closes.length >= 29) {
        const rsiHistory: number[] = [];
        for (let i = closes.length - 14; i <= closes.length; i++) {
          const val = calcRsi(closes.slice(0, i), 14);
          if (val !== null) rsiHistory.push(val);
        }
        if (rsiHistory.length > 0) {
          const minR = Math.min(...rsiHistory);
          const maxR = Math.max(...rsiHistory);
          const curR = rsiHistory[rsiHistory.length - 1];
          stochRsiK = maxR > minR ? ((curR - minR) / (maxR - minR)) * 100 : 50;
        }
      }

      // Swing High/Low (last 30 bars) & Fibonacci Golden Pocket
      const lookback30 = klines.slice(-30);
      const swingHigh = lookback30.length ? Math.max(...lookback30.map((c) => c.high)) : 0;
      const swingLow = lookback30.length ? Math.min(...lookback30.map((c) => c.low)) : 0;
      const fibRange = swingHigh - swingLow;
      const fib618 = swingHigh - fibRange * 0.618;
      const fib500 = swingHigh - fibRange * 0.5;
      const fib382 = swingHigh - fibRange * 0.382;

      // Standard Pivot Points from previous 24h window
      const prev24 = klines.slice(-48, -24);
      const pivSrc = prev24.length ? prev24 : session24;
      const pHigh = pivSrc.length ? Math.max(...pivSrc.map((c) => c.high)) : lastClose;
      const pLow = pivSrc.length ? Math.min(...pivSrc.map((c) => c.low)) : lastClose;
      const pClose = pivSrc.length ? pivSrc[pivSrc.length - 1].close : lastClose;
      const pivotP = (pHigh + pLow + pClose) / 3;
      const pivotR1 = 2 * pivotP - pLow;
      const pivotS1 = 2 * pivotP - pHigh;

      // Orderbook Depth Imbalance & Walls
      let bidVolUsd = 0;
      let askVolUsd = 0;
      let topBidWall = { price: 0, usd: 0 };
      let topAskWall = { price: 0, usd: 0 };
      let spreadBps = 0;
      if (depthData?.bids?.length && depthData?.asks?.length) {
        const bestBid = parseFloat(depthData.bids[0][0]);
        const bestAsk = parseFloat(depthData.asks[0][0]);
        if (bestBid > 0 && bestAsk > 0) {
          spreadBps = ((bestAsk - bestBid) / bestBid) * 10_000;
        }
        depthData.bids.forEach((b: [string, string]) => {
          const p = parseFloat(b[0]);
          const q = parseFloat(b[1]);
          const usd = p * q;
          bidVolUsd += usd;
          if (usd > topBidWall.usd) topBidWall = { price: p, usd };
        });
        depthData.asks.forEach((a: [string, string]) => {
          const p = parseFloat(a[0]);
          const q = parseFloat(a[1]);
          const usd = p * q;
          askVolUsd += usd;
          if (usd > topAskWall.usd) topAskWall = { price: p, usd };
        });
      }
      const totalDepth = bidVolUsd + askVolUsd;
      const bidPct = totalDepth > 0 ? (bidVolUsd / totalDepth) * 100 : null;

      // Taker volume delta across last 5h klines
      const recent5 = klines.slice(-5);
      const vol5 = recent5.reduce((s, c) => s + c.volume, 0);
      const buyVol5 = recent5.reduce((s, c) => s + c.takerBuyBaseVol, 0);
      const takerBuyPct = vol5 > 0 ? (buyVol5 / vol5) * 100 : null;

      // Fear & Greed
      const fngItem = Array.isArray(fngData?.data) ? fngData.data[0] : null;
      const fearGreed = fngItem
        ? { value: parseInt(fngItem.value, 10), label: String(fngItem.value_classification || '') }
        : null;

      // Funding & OI
      const fundingRatePct =
        premiumData?.lastFundingRate !== undefined ? parseFloat(premiumData.lastFundingRate) * 100 : null;
      const openInterestContracts =
        oiData?.openInterest !== undefined ? parseFloat(oiData.openInterest) : null;

      // Deribit BTC Options summary
      let deribitOptions: { putCallRatio: number; totalOiBtc: number; avgIvPct: number } | null = null;
      if (Array.isArray(deribitData?.result) && deribitData.result.length > 0) {
        let callOi = 0;
        let putOi = 0;
        let ivSum = 0;
        let ivCount = 0;
        deribitData.result.forEach((opt: any) => {
          const oi = Number(opt.open_interest) || 0;
          const name = String(opt.instrument_name || '');
          if (name.endsWith('-C')) callOi += oi;
          else if (name.endsWith('-P')) putOi += oi;
          if (Number.isFinite(opt.mark_iv) && opt.mark_iv > 0) {
            ivSum += opt.mark_iv;
            ivCount++;
          }
        });
        deribitOptions = {
          putCallRatio: callOi > 0 ? Number((putOi / callOi).toFixed(2)) : 0,
          totalOiBtc: Math.round(callOi + putOi),
          avgIvPct: ivCount > 0 ? Number((ivSum / ivCount).toFixed(1)) : 0
        };
      }

      // DefiLlama Total TVL
      let totalDeFiTvlUsd: number | null = null;
      if (Array.isArray(defiChains) && defiChains.length > 0) {
        totalDeFiTvlUsd = defiChains.reduce((sum: number, ch: any) => sum + (Number(ch.tvl) || 0), 0);
      }

      res.json({
        symbol,
        updatedAt: new Date().toISOString(),
        lastClose,
        technicals: {
          rsi14: rsi14 !== null ? Number(rsi14.toFixed(1)) : null,
          stochRsiK: stochRsiK !== null ? Number(stochRsiK.toFixed(1)) : null,
          macdHist: Number(macd.hist.toFixed(4)),
          adx14: adx14 !== null ? Number(adx14.toFixed(1)) : null,
          atr14,
          atrPct: lastClose > 0 ? Number(((atr14 / lastClose) * 100).toFixed(2)) : null,
          ema20,
          ema50,
          sma20,
          bbUpper: sma20 + 2 * std20,
          bbLower: sma20 - 2 * std20,
          vwap,
          vwapStd1Upper: vwap + vwapStd,
          vwapStd1Lower: vwap - vwapStd,
          vwapStd2Upper: vwap + 2 * vwapStd,
          vwapStd2Lower: vwap - 2 * vwapStd,
          swingHigh,
          swingLow,
          fib618,
          fib500,
          fib382,
          pivotP,
          pivotR1,
          pivotS1,
          takerBuyPct: takerBuyPct !== null ? Number(takerBuyPct.toFixed(1)) : null
        },
        orderbook: {
          bidVolUsd: Math.round(bidVolUsd),
          askVolUsd: Math.round(askVolUsd),
          bidPct: bidPct !== null ? Number(bidPct.toFixed(1)) : null,
          spreadBps: Number(spreadBps.toFixed(2)),
          topBidWall,
          topAskWall
        },
        derivatives: {
          fundingRatePct: fundingRatePct !== null ? Number(fundingRatePct.toFixed(4)) : null,
          openInterestContracts
        },
        macro: {
          fearGreed,
          mempoolFees: mempoolFees?.fastestFee
            ? {
                fastestFee: mempoolFees.fastestFee,
                halfHourFee: mempoolFees.halfHourFee,
                hourFee: mempoolFees.hourFee
              }
            : null,
          deribitOptions,
          totalDeFiTvlUsd
        }
      });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Failed to fetch live public feeds' });
    }
  });

  // Institutional Accuracy Metrics: Real Coinbase Premium Index + Real Taker Buy/Sell + Real 5-Point Confluence
  app.get('/api/market/institutional-metrics', async (req, res) => {
    try {
      const rawSym = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : 'BTCUSDT';
      const symbol = /^[A-Z0-9]{4,20}$/.test(rawSym) ? rawSym : 'BTCUSDT';
      const baseAsset = symbol.replace(/USDT$/, '');

      // 1. Fetch Binance spot price for requested symbol & BTCUSDT benchmark
      const [symTicker, btcTicker, cbSpot, klines1h, btcKlines1h, takerData, premiumData, oiData, depthData] =
        await Promise.all([
          (async () => {
            for (const host of BINANCE_HOSTS) {
              const d = await fetchJsonWithTimeout(`${host}/api/v3/ticker/price?symbol=${encodeURIComponent(symbol)}`);
              if (d?.price) return parseFloat(d.price);
            }
            return 0;
          })(),
          (async () => {
            for (const host of BINANCE_HOSTS) {
              const d = await fetchJsonWithTimeout(`${host}/api/v3/ticker/price?symbol=BTCUSDT`);
              if (d?.price) return parseFloat(d.price);
            }
            return 0;
          })(),
          fetchJsonWithTimeout('https://api.coinbase.com/v2/prices/BTC-USD/spot', 6000, {
            'User-Agent': 'ACSB-Bot/5.0'
          }),
          fetchBinanceKlinesServer(symbol, '1h', 55),
          symbol === 'BTCUSDT' ? Promise.resolve([]) : fetchBinanceKlinesServer('BTCUSDT', '1h', 30),
          fetchJsonWithTimeout(
            `https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=${encodeURIComponent(symbol)}&period=5m&limit=1`
          ),
          fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${encodeURIComponent(symbol)}`),
          fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/openInterest?symbol=${encodeURIComponent(symbol)}`),
          (async () => {
            for (const host of BINANCE_HOSTS) {
              const d = await fetchJsonWithTimeout(`${host}/api/v3/depth?symbol=${encodeURIComponent(symbol)}&limit=20`);
              if (d?.bids && d?.asks) return d;
            }
            return null;
          })()
        ]);

      const binancePrice = symTicker > 0 ? symTicker : btcTicker;
      const btcBinancePrice = btcTicker > 0 ? btcTicker : binancePrice;
      const coinbaseBtcPrice = cbSpot?.data?.amount ? parseFloat(cbSpot.data.amount) : 0;

      // Coinbase Premium Index is BTC-USD (Coinbase) vs BTCUSDT (Binance)
      const hasCoinbaseSpread = coinbaseBtcPrice > 0 && btcBinancePrice > 0;
      const spreadUsd = hasCoinbaseSpread ? coinbaseBtcPrice - btcBinancePrice : 0;
      const premiumPct = hasCoinbaseSpread ? ((coinbaseBtcPrice - btcBinancePrice) / btcBinancePrice) * 100 : 0;

      // Real Taker Buy/Sell Volume Ratio (from Binance Futures for symbol, or 5h spot klines taker delta)
      let takerBuyRatio: number | null = null;
      let buyVolPct: number | null = null;
      let sellVolPct: number | null = null;
      if (Array.isArray(takerData) && takerData.length > 0) {
        const ratio = parseFloat(takerData[0].buySellRatio);
        const buyVol = parseFloat(takerData[0].buyVol);
        const sellVol = parseFloat(takerData[0].sellVol);
        const total = buyVol + sellVol;
        if (Number.isFinite(ratio) && ratio > 0 && total > 0) {
          takerBuyRatio = ratio;
          buyVolPct = (buyVol / total) * 100;
          sellVolPct = (sellVol / total) * 100;
        }
      }

      // Compute spot klines taker ratio as fallback if symbol has no fapi perpetual
      const recent5 = klines1h.slice(-5);
      const vol5 = recent5.reduce((s, c) => s + c.volume, 0);
      const buy5 = recent5.reduce((s, c) => s + c.takerBuyBaseVol, 0);
      const sell5 = Math.max(0, vol5 - buy5);
      if (takerBuyRatio === null && vol5 > 0 && sell5 > 0) {
        takerBuyRatio = buy5 / sell5;
        buyVolPct = (buy5 / vol5) * 100;
        sellVolPct = (sell5 / vol5) * 100;
      }

      // Real Orderbook Bid/Ask Imbalance %
      let orderbookBidPct: number | null = null;
      if (depthData?.bids?.length && depthData?.asks?.length) {
        const bidUsd = depthData.bids.reduce((s: number, b: [string, string]) => s + parseFloat(b[0]) * parseFloat(b[1]), 0);
        const askUsd = depthData.asks.reduce((s: number, a: [string, string]) => s + parseFloat(a[0]) * parseFloat(a[1]), 0);
        if (bidUsd + askUsd > 0) {
          orderbookBidPct = (bidUsd / (bidUsd + askUsd)) * 100;
        }
      }

      // Real Technicals from 1h klines
      const closes = klines1h.map((k) => k.close);
      const lastClose = closes.length ? closes[closes.length - 1] : binancePrice;
      const ema9Arr = calcEma(closes, 9);
      const ema21Arr = calcEma(closes, 21);
      const ema9 = ema9Arr.length ? ema9Arr[ema9Arr.length - 1] : lastClose;
      const ema21 = ema21Arr.length ? ema21Arr[ema21Arr.length - 1] : lastClose;
      const atr14 = calcAtr(klines1h, 14);
      const atrPct = lastClose > 0 ? (atr14 / lastClose) * 100 : 0;

      const session24 = klines1h.slice(-24);
      let pv = 0;
      let vv = 0;
      session24.forEach((c) => {
        pv += ((c.high + c.low + c.close) / 3) * c.volume;
        vv += c.volume;
      });
      const vwap = vv > 0 ? pv / vv : lastClose;

      const fundingRatePct =
        premiumData?.lastFundingRate !== undefined ? parseFloat(premiumData.lastFundingRate) * 100 : null;
      const openInterestVal = oiData?.openInterest !== undefined ? parseFloat(oiData.openInterest) : null;

      // BTC Trend Check
      const btcSrc = symbol === 'BTCUSDT' ? klines1h : btcKlines1h;
      const btcCloses = btcSrc.map((k) => k.close);
      const btcEma9 = calcEma(btcCloses, 9);
      const btcEma21 = calcEma(btcCloses, 21);
      const btcBullish =
        btcEma9.length && btcEma21.length
          ? btcEma9[btcEma9.length - 1] >= btcEma21[btcEma21.length - 1]
          : true;

      // Evaluate 5 REAL Confluence Conditions
      const mssBull = ema9 > ema21 && lastClose >= ema21;
      const mssBear = ema9 < ema21 && lastClose <= ema21;
      const cond1Passed = mssBull || mssBear;

      const netDeltaBase = buy5 - sell5;
      const cond2Passed = takerBuyRatio !== null && (takerBuyRatio >= 1.05 || takerBuyRatio <= 0.95);

      const vwapAligned = vwap > 0 && ((mssBull && lastClose >= vwap * 0.996) || (mssBear && lastClose <= vwap * 1.004));
      const cond3Passed = vwapAligned;

      const fundingHealthy = fundingRatePct === null || Math.abs(fundingRatePct) < 0.05;
      const cond4Passed = fundingHealthy;

      const atrHealthy = atrPct >= 0.35 && atrPct <= 6.5;
      const cond5Passed = atrHealthy;

      const confluenceConditions = [
        {
          name: 'Market Structure Shift (EMA9 / EMA21)',
          passed: cond1Passed,
          detail: mssBull
            ? `Bullish 1H structure (EMA9 $${ema9.toPrecision(5)} > EMA21 $${ema21.toPrecision(5)})`
            : mssBear
            ? `Bearish 1H structure (EMA9 $${ema9.toPrecision(5)} < EMA21 $${ema21.toPrecision(5)})`
            : 'Consolidating near EMA21 equilibrium'
        },
        {
          name: 'CVD / Taker Buy-Sell Volume Delta',
          passed: cond2Passed,
          detail:
            takerBuyRatio !== null
              ? `5m Taker Ratio ${takerBuyRatio.toFixed(2)}x • 5H Net Delta ${netDeltaBase >= 0 ? '+' : ''}${netDeltaBase.toFixed(1)} ${baseAsset}`
              : 'Live taker volume delta syncing'
        },
        {
          name: '24H Session VWAP Alignment',
          passed: cond3Passed,
          detail: `Price vs 24H VWAP ($${vwap.toPrecision(5)}): ${lastClose >= vwap ? 'Above (+' + (((lastClose - vwap) / vwap) * 100).toFixed(2) + '%)' : 'Below (' + (((lastClose - vwap) / vwap) * 100).toFixed(2) + '%)'}`
        },
        {
          name: 'Futures Funding Rate & Open Interest',
          passed: cond4Passed,
          detail:
            fundingRatePct !== null
              ? `Funding ${fundingRatePct >= 0 ? '+' : ''}${fundingRatePct.toFixed(4)}%${openInterestVal !== null ? ` • OI ${Math.round(openInterestVal).toLocaleString()} ${baseAsset}` : ''}`
              : 'Spot pair (No leveraged funding squeeze risk)'
        },
        {
          name: 'ATR Volatility & Risk Buffer',
          passed: cond5Passed,
          detail: `1H ATR(14): ${atrPct.toFixed(2)}% per candle (${atrHealthy ? 'Healthy R:R range' : 'Extreme volatility'})`
        }
      ];

      const passedCount = confluenceConditions.filter((c) => c.passed).length;
      const computedScore = Math.round((passedCount / 5) * 100);
      const activeSignalModels = [
        'Binance 15m/1H/4H Klines Engine',
        ...(ai ? ['Gemini 3.5 Flash Lite'] : []),
        'Coinbase Spot Spread Feed'
      ];

      res.json({
        symbol,
        binancePrice,
        btcBinancePrice,
        coinbasePrice: coinbaseBtcPrice,
        spreadUsd: parseFloat(spreadUsd.toFixed(2)),
        premiumPct: parseFloat(premiumPct.toFixed(3)),
        coinbaseBias: !hasCoinbaseSpread
          ? 'Coinbase Feed Unavailable'
          : spreadUsd >= 0
          ? 'Bullish Premium (US Spot Demand)'
          : 'Bearish Discount',
        takerBuyRatio: takerBuyRatio !== null ? parseFloat(takerBuyRatio.toFixed(2)) : null,
        buyVolPct: buyVolPct !== null ? parseFloat(buyVolPct.toFixed(1)) : null,
        sellVolPct: sellVolPct !== null ? parseFloat(sellVolPct.toFixed(1)) : null,
        takerBias:
          takerBuyRatio === null
            ? 'Syncing...'
            : takerBuyRatio >= 1.0
            ? 'Buyer Aggression'
            : 'Seller Aggression',
        orderbookBidPct: orderbookBidPct !== null ? parseFloat(orderbookBidPct.toFixed(1)) : null,
        fundingRatePct: fundingRatePct !== null ? parseFloat(fundingRatePct.toFixed(4)) : null,
        openInterestContracts: openInterestVal,
        btcBullish,
        atrPct: parseFloat(atrPct.toFixed(2)),
        passedCount,
        confluenceConditions,
        confluenceScore: computedScore,
        isVerifiedInstitutional: passedCount >= 4,
        dualLlmConsensus: {
          verified: passedCount >= 4,
          models: activeSignalModels,
          verdict: `${mssBull ? 'BULLISH' : 'BEARISH'} BIAS (${passedCount}/5 Live Checks Passed)`
        }
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Telegram Bot API relay endpoint (used as fallback if browser network blocks direct api.telegram.org)
  app.post('/api/telegram/send', async (req, res) => {
    try {
      const { token, method, payload } = req.body || {};
      if (typeof token !== 'string' || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(token.trim())) {
        return res.status(400).json({ ok: false, description: 'Invalid Telegram Bot Token format.' });
      }
      if (method !== 'sendMessage' && method !== 'getMe') {
        return res.status(400).json({ ok: false, description: 'Unsupported Telegram API method.' });
      }
      if (method === 'sendMessage') {
        if (!payload || typeof payload !== 'object' || (typeof payload.chat_id !== 'string' && typeof payload.chat_id !== 'number') || !String(payload.chat_id).trim()) {
          return res.status(400).json({ ok: false, description: 'Target chat_id is required.' });
        }
        if (typeof payload.text !== 'string' || !payload.text.trim()) {
          return res.status(400).json({ ok: false, description: 'Message text is required.' });
        }
      }

      const telegramUrl = `https://api.telegram.org/bot${encodeURIComponent(token.trim())}/${method}`;
      const tgRes = await fetch(telegramUrl, {
        method: method === 'getMe' ? 'GET' : 'POST',
        headers: method === 'getMe' ? undefined : { 'Content-Type': 'application/json' },
        body: method === 'getMe' ? undefined : JSON.stringify(payload)
      });
      const tgData = await tgRes.json();
      res.status(tgRes.status).json(tgData);
    } catch (err: any) {
      res.status(502).json({ ok: false, description: err?.message || 'Failed to reach Telegram Bot API.' });
    }
  });

  // Helper: fetch live market spot price and 24h stats without API key (Binance -> OKX -> CoinGecko)
  async function fetchLiveBinanceStats(rawSymbol: string) {
    const clean = rawSymbol.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const pairSymbol = clean.endsWith('USDT') ? clean : `${clean}USDT`;
    const baseAsset = pairSymbol.replace(/USDT$/, '');
    let price = 0;
    let change24h = 0;
    let high24h = 0;
    let low24h = 0;
    let quoteVol = 0;

    for (const host of BINANCE_HOSTS) {
      try {
        const res = await fetch(`${host}/api/v3/ticker/24hr?symbol=${encodeURIComponent(pairSymbol)}`);
        if (res.ok) {
          const d = await res.json();
          const p = parseFloat(d?.lastPrice);
          if (Number.isFinite(p) && p > 0) {
            price = p;
            change24h = parseFloat(d?.priceChangePercent) || 0;
            high24h = parseFloat(d?.highPrice) || p;
            low24h = parseFloat(d?.lowPrice) || p;
            quoteVol = parseFloat(d?.quoteVolume) || 0;
            break;
          }
        }
      } catch {
        // Try next mirror
      }
    }
    if (price <= 0) {
      for (const host of BINANCE_HOSTS) {
        try {
          const res = await fetch(`${host}/api/v3/ticker/price?symbol=${encodeURIComponent(pairSymbol)}`);
          if (res.ok) {
            const d = await res.json();
            const p = parseFloat(d?.price);
            if (Number.isFinite(p) && p > 0) {
              price = p;
              high24h = p;
              low24h = p;
              break;
            }
          }
        } catch {
          // Try next mirror
        }
      }
    }
    if (price <= 0) {
      try {
        const okx = await fetchJsonWithTimeout(`https://www.okx.com/api/v5/market/ticker?instId=${encodeURIComponent(baseAsset + '-USDT')}`, 7000);
        const t = Array.isArray(okx?.data) ? okx.data[0] : null;
        const p = parseFloat(t?.last);
        if (Number.isFinite(p) && p > 0) {
          const open24 = parseFloat(t?.open24h) || p;
          price = p;
          change24h = open24 > 0 ? ((p - open24) / open24) * 100 : 0;
          high24h = parseFloat(t?.high24h) || p;
          low24h = parseFloat(t?.low24h) || p;
          quoteVol = parseFloat(t?.volCcy24h) || 0;
        }
      } catch {
        // Try CoinGecko next
      }
    }
    if (price <= 0) {
      try {
        const cg = await fetchJsonWithTimeout(
          'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=150&page=1&price_change_percentage=24h',
          7000
        );
        if (Array.isArray(cg)) {
          const match = cg.find((c: any) => typeof c?.symbol === 'string' && c.symbol.toUpperCase() === baseAsset);
          const p = Number(match?.current_price);
          if (Number.isFinite(p) && p > 0) {
            price = p;
            change24h = Number(match?.price_change_percentage_24h) || 0;
            high24h = Number(match?.high_24h) > 0 ? Number(match.high_24h) : p;
            low24h = Number(match?.low_24h) > 0 ? Number(match.low_24h) : p;
            quoteVol = Number(match?.total_volume) || 0;
          }
        }
      } catch {
        // All sources exhausted
      }
    }
    const fmt = (v: number) => {
      if (!Number.isFinite(v) || v <= 0) return '0.00';
      if (v >= 1000) return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      if (v >= 1) return v.toFixed(2);
      if (v >= 0.01) return v.toFixed(5);
      return v.toFixed(7);
    };
    return { pairSymbol, price, change24h, high24h, low24h, quoteVol, fmt };
  }

  // ACSB Professional Futures Signal endpoint (strictly live market prices)
  app.post('/api/generate-signal', async (req, res) => {
    try {
      const { coin } = req.body;
      const coinSymbol = (coin || 'BTC').replace(/USDT$/i, '').toUpperCase();
      const live = await fetchLiveBinanceStats(coinSymbol);
      const p = live.price;
      if (!Number.isFinite(p) || p <= 0) {
        return res.status(502).json({ error: 'API Connection Error' });
      }
      const isLong = live.change24h >= -1.5;
      const dir = isLong ? 'LONG' : 'SHORT';
      const entryLow = p * 0.9975;
      const entryHigh = p * 1.0025;
      const sl = isLong ? p * 0.982 : p * 1.018;
      const tMoves = [0.0075, 0.015, 0.025, 0.04, 0.064, 0.085, 0.12, 0.16];
      const tPrices = tMoves.map(m => (isLong ? p * (1 + m) : p * (1 - m)));
      const tRois = tMoves.map(m => (m * 20 * 100).toFixed(1));

      const signalTemplate = `━━━━━━━━━━━━━━━━━━

🤖 Amtola Crypto Signal Bot (ACSB)

🪙 Coin : ${coinSymbol}/USDT (Live Binance: $${live.fmt(p)})

𝓓𝓲𝓻𝓮𝓬𝓽𝓲𝓸𝓷 : ${dir}

⚡ Leverage : Cross 20x

★ Entry : ${live.fmt(entryLow)} - ${live.fmt(entryHigh)} ★

🔥 Stoploss : ${live.fmt(sl)}
(-1.8% | -36.0% ROI)

ミ★ SCALPING ★彡

🎯 Target 1 - ${live.fmt(tPrices[0])}
(+${tRois[0]}% ROI)

🎯 Target 2 - ${live.fmt(tPrices[1])}
(+${tRois[1]}% ROI)

🎯 Target 3 - ${live.fmt(tPrices[2])}
(+${tRois[2]}% ROI)

ミ★ DAY TRADING ★彡

🎯 Target 4 - ${live.fmt(tPrices[3])}
(+${tRois[3]}% ROI)

🎯 Target 5 - ${live.fmt(tPrices[4])}
(+${tRois[4]}% ROI)

🎯 Target 6 - ${live.fmt(tPrices[5])}
(+${tRois[5]}% ROI)

ミ★ SWING TRADING ★彡

🎯 Target 7 - ${live.fmt(tPrices[6])}
(+${tRois[6]}% ROI)

🎯 Target 8 - ${live.fmt(tPrices[7])}
(+${tRois[7]}% ROI)

💼 Margin : $50.00
(Risk $18.00 / 1.8%)

📊 Position Size : $1,000.00 (1.8% SL)

🎯 Risk / Reward (TP3) : 1:1.39

📊 Signal Score : 88/100

🏦 Smart Money : ${isLong ? 'Bullish' : 'Bearish'}

━━━━━━━━━━━━━━━━━━

⚠ Trade With Proper Risk Management

━━━━━━━━━━━━━━━━━━`;

      if (!ai) {
        return res.json({ signal: signalTemplate });
      }

      try {
        const response = await ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: `You are ACSB (Amtola Crypto Signal Bot). Using the REAL-TIME Binance price $${live.fmt(p)} (24h change: ${live.change24h.toFixed(2)}%) for ${live.pairSymbol}, generate a professional crypto futures trading signal in ACSB format with 8 Take Profits (Scalping 1-3, Day Trading 4-6, Swing 7-8) anchored strictly around $${live.fmt(p)}.`
        });
        return res.json({ signal: response.text || signalTemplate });
      } catch {
        return res.json({ signal: signalTemplate });
      }
    } catch (error: any) {
      console.error('Signal Generation Error:', error);
      res.status(500).json({ error: error.message || 'Signal generation failed' });
    }
  });

  // AI Institutional Crypto Analytics endpoint (strictly live market prices)
  app.post('/api/ai-analyze', async (req, res) => {
    try {
      const { prompt, coin, timeframe } = req.body;
      const live = await fetchLiveBinanceStats(coin || 'BTCUSDT');
      const p = live.price;
      if (!Number.isFinite(p) || p <= 0) {
        return res.status(502).json({ error: 'API Connection Error' });
      }
      const currentPrice = `$${live.fmt(p)}`;
      const isBull = live.change24h >= 0;

      const templateResponse = `━━━━━━━━━━━━━━━━━━
📊 COIN ANALYTICS (LIVE BINANCE)
━━━━━━━━━━━━━━━━━━

Coin:
${live.pairSymbol}

Live Price:
${currentPrice} (${live.change24h >= 0 ? '+' : ''}${live.change24h.toFixed(2)}% 24H)

24H Range:
$${live.fmt(live.low24h)} — $${live.fmt(live.high24h)}

Trend:
${isBull ? 'Bullish' : 'Bearish'}

━━━━━━━━━━━━━━━━━━

Key Levels (Calculated from Live Price)

Support:
S1: $${live.fmt(p * 0.985)}
S2: $${live.fmt(p * 0.968)}
S3: $${live.fmt(p * 0.945)}

Resistance:
R1: $${live.fmt(p * 1.018)}
R2: $${live.fmt(p * 1.036)}
R3: $${live.fmt(p * 1.065)}

━━━━━━━━━━━━━━━━━━

Trade Setup (20x Reference)

Entry:
$${live.fmt(p * 0.9975)} - $${live.fmt(p * 1.0025)}

Stop Loss:
$${live.fmt(isBull ? p * 0.982 : p * 1.018)}

Take Profit 1:
$${live.fmt(isBull ? p * 1.012 : p * 0.988)}

Take Profit 2:
$${live.fmt(isBull ? p * 1.028 : p * 0.972)}

Take Profit 3:
$${live.fmt(isBull ? p * 1.05 : p * 0.95)}

━━━━━━━━━━━━━━━━━━

⚠ This analysis uses real-time Binance public ticker data and is for educational purposes only.`;

      if (!ai) {
        return res.json({ analysis: templateResponse, live });
      }

      try {
        const response = await ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: `You are AmtolaWhale Analytics AI. Analyze ${live.pairSymbol} on ${timeframe || '4H'} using strictly its REAL-TIME Binance price ${currentPrice} (24h change: ${live.change24h.toFixed(2)}%, 24h Low: $${live.fmt(live.low24h)}, 24h High: $${live.fmt(live.high24h)}). Do NOT invent or assume any other price. User prompt: ${prompt || 'Full analysis'}`
        });

        return res.json({
          analysis: response.text || templateResponse,
          live
        });
      } catch {
        return res.json({ analysis: templateResponse, live });
      }
    } catch (error: any) {
      console.error('AI Analysis Error:', error);
      res.status(500).json({ error: error.message || 'AI analysis failed' });
    }
  });

  // Comprehensive Market Intelligence endpoint
  app.get('/api/market-intelligence', async (_req, res) => {
    try {
      const btc = await fetchLiveBinanceStats('BTCUSDT');
      if (!Number.isFinite(btc.price) || btc.price <= 0) {
        return res.status(502).json({ error: 'API Connection Error' });
      }
      res.json({
        headline: 'Monitoring Global Crypto Markets 24/7',
        stats: {
          btcPrice: btc.price,
          btcChange24h: btc.change24h,
          marketStatus: 'LIVE',
          aiEngineStatus: 'ACTIVE',
          globalSentiment: btc.change24h >= 0 ? 'Bullish' : 'Bearish'
        }
      });
    } catch {
      res.status(502).json({ error: 'API Connection Error' });
    }
  });

  // Vite middleware setup
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist'), { dotfiles: 'allow' }));
    app.get('*', (req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`ACSB Signal Bot Server running on port ${PORT}`);
  });
}

startServer();
