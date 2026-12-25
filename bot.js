import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps, getApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { createClient } from '@supabase/supabase-js';
import { appendPermanentSignal, appendPermanentTrade, getDateKeyDhaka } from './permanentLog.js';
import {
  buildNewSignalTelegramMessage,
  buildFollowUpTelegramMessage,
  buildAppSignalDeepLink
} from './telegramDeepLinks.js';

const FIREBASE_PROJECT_ID = 'acsb-crypto-bot';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STATE_FILE = path.join(__dirname, 'data', 'signals-state.json');

// Optional .env loader using built-in Node.js modules (zero browser APIs or extra deps)
try {
  const envRaw = await fs.readFile(path.join(__dirname, '.env'), 'utf8');
  for (const line of envRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
} catch {
  // Environment variables in GitHub Actions are provided directly via secrets/env
}

// Binance public REST endpoints (data-api.binance.vision avoids HTTP 451 on US runners) with mirror & Bybit Futures fallbacks
const BINANCE_BASES = [
  'https://data-api.binance.vision',
  'https://api.binance.com',
  'https://api1.binance.com'
];
let preferredBinanceBase = 'https://data-api.binance.vision';
const geoBlockedBinanceBases = new Set();

// Configured Top USDT pairs matching the frontend Dynamic Market Scanner
const CONFIGURED_USDT_PAIRS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'DOGEUSDT',
  'ADAUSDT',
  'SUIUSDT',
  'PEPEUSDT',
  'AVAXUSDT',
  'LINKUSDT',
  'NEARUSDT',
  'ATOMUSDT',
  'DOTUSDT',
  'APTUSDT',
  'ARBUSDT',
  'OPUSDT',
  'INJUSDT',
  'TAOUSDT',
  'RENDERUSDT',
  'TONUSDT',
  'TRXUSDT',
  'LTCUSDT',
  'BCHUSDT',
  'UNIUSDT',
  'ONDOUSDT',
  'AAVEUSDT',
  'WIFUSDT',
  'FETUSDT',
  'JUPUSDT',
  'SEIUSDT',
  'STXUSDT',
  'XLMUSDT',
  'HBARUSDT',
  'WLDUSDT',
  'CRVUSDT',
  'BONKUSDT',
  'ICPUSDT',
  'FLOKIUSDT',
  'GALAUSDT',
  'LDOUSDT',
  'TIAUSDT',
  'SANDUSDT',
  'AXSUSDT',
  'RUNEUSDT',
  'MANAUSDT',
  'ALGOUSDT',
  'SHIBUSDT',
  'FILUSDT',
  'VETUSDT'
];

const STRICT_SCORE_THRESHOLD = 85;
const MIN_CONFLUENCE_CONDITIONS = 4;
const rawMaxActiveEnv = String(process.env.MAX_ACTIVE_TRADES || process.env.MAX_ACTIVE_SIGNALS || '').trim().toUpperCase();
const MAX_ACTIVE_SIGNALS =
  !rawMaxActiveEnv || rawMaxActiveEnv === '0' || rawMaxActiveEnv === 'UNLIMITED'
    ? 0
    : Math.max(1, Number(rawMaxActiveEnv) || 0);
const DEFAULT_LEVERAGE = Math.min(5, Math.max(1, Number(process.env.MAX_LEVERAGE || 5)));
const DEFAULT_MARGIN_USD = 50.0;
const MAX_CLOSED_HISTORY = 100;
const COOLDOWN_AFTER_CLOSE_MS = 60 * 60 * 1000;
const SIGNAL_COOLDOWN_MS = Math.max(1, Number(process.env.SIGNAL_COOLDOWN_MINUTES || 60)) * 60 * 1000;
const TABLE_SIGNALS_HISTORY = 'signals_history';

function getSignalCooldownKey(symbol, timeframe, direction) {
  return `${String(symbol || '').toUpperCase().trim()}_${String(timeframe || '1H').toLowerCase().trim()}_${String(direction || '').toUpperCase().trim()}`;
}

function initOptionalSupabase() {
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) return null;
  try {
    return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  } catch (err) {
    console.warn('[ACSB Bot] Supabase init failed:', err?.message || err);
    return null;
  }
}

async function hasSupabaseDuplicate(supabase, symbol, timeframe, direction, nowMs) {
  if (!supabase) return { blocked: false, reason: null };
  const sym = String(symbol || '').toUpperCase().trim();
  const tf = String(timeframe || '1H').trim();
  const dir = String(direction || '').toUpperCase().trim();
  const cutoffIso = new Date(nowMs - SIGNAL_COOLDOWN_MS).toISOString();
  try {
    const [activeRes, recentRes] = await Promise.all([
      supabase.from(TABLE_SIGNALS_HISTORY).select('id').eq('symbol', sym).eq('timeframe', tf).eq('archived', false).limit(1),
      supabase.from(TABLE_SIGNALS_HISTORY).select('id, created_at').eq('symbol', sym).eq('timeframe', tf).eq('direction', dir).gte('created_at', cutoffIso).limit(1)
    ]);
    if (Array.isArray(activeRes.data) && activeRes.data.length > 0) {
      return { blocked: true, reason: `ACTIVE in Supabase (${activeRes.data[0].id})` };
    }
    if (Array.isArray(recentRes.data) && recentRes.data.length > 0) {
      return { blocked: true, reason: `Recent in Supabase within 60m (${recentRes.data[0].id})` };
    }
  } catch (err) {
    console.warn('[ACSB Bot] Supabase dedup check error:', err?.message || err);
  }
  return { blocked: false, reason: null };
}

async function upsertSignalToSupabase(supabase, sig, nowMs = Date.now()) {
  if (!supabase || !sig) return { ok: false, skipped: true };
  const direction = String(sig.direction || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
  const targets = Array.isArray(sig.targets) ? sig.targets : [];
  const createdMs = Number(sig.createdAtMs || nowMs);
  const row = {
    id: String(sig.id),
    symbol: String(sig.symbol || '').toUpperCase(),
    timeframe: String(sig.timeframe || '1H'),
    direction,
    status: sig.stoppedOut ? 'SL HIT' : sig.highestTpHit >= 2 ? 'TP2 HIT' : sig.highestTpHit === 1 ? 'TP1 HIT' : 'ACTIVE',
    date_key: getDateKeyDhaka(createdMs),
    entry_price: Number(sig.entryPrice || 0),
    sl_price: Number(sig.stopLossPrice || 0),
    tp1_price: Number(targets[0]?.price || 0) || null,
    tp2_price: Number(targets[1]?.price || 0) || null,
    tp3_price: Number(targets[2]?.price || 0) || null,
    leverage: Number(sig.leverageNum || DEFAULT_LEVERAGE),
    roi_pct: Number(sig.roi_pct || 0),
    mae_pct: Number(sig.mae_pct || 0),
    mfe_pct: Number(sig.mfe_pct || 0),
    score: Number(Number(sig.score || 0).toFixed(2)),
    archived: Boolean(sig.stoppedOut),
    raw_data: {
      signalCode: sig.signalCode ?? null,
      pair: sig.pair,
      leverageLabel: sig.leverageLabel,
      entryRange: sig.entryRange,
      stopLossFormatted: sig.stopLossFormatted,
      live_price: sig.entryPrice,
      targets,
      highestTpHit: Number(sig.highestTpHit || 0),
      sl_hit: Boolean(sig.stoppedOut),
      riskReward: sig.riskReward ?? null,
      analysisSentiment: sig.analysisSentiment ?? (direction === 'LONG' ? 'Bullish' : 'Bearish'),
      reasonBreakdown: sig.reasonBreakdown ?? null,
      telegramMessageId: sig.telegramMessageId ?? null,
      newAlertSent: Boolean(sig.newAlertSent),
      source: 'CLASSIC_SCANNER_WORKER'
    },
    created_at: new Date(createdMs).toISOString(),
    updated_at: new Date(nowMs).toISOString()
  };
  try {
    const { error } = await supabase.from(TABLE_SIGNALS_HISTORY).upsert(row, { onConflict: 'id' });
    if (error) {
      console.error(`[ACSB Bot] Supabase upsert failed (${row.id}):`, error.message);
      return { ok: false, skipped: false, error: error.message };
    }
    return { ok: true, skipped: false };
  } catch (err) {
    console.error(`[ACSB Bot] Supabase upsert exception (${row.id}):`, err?.message || err);
    return { ok: false, skipped: false, error: err?.message || String(err) };
  }
}

// ---------------------------------------------------------------------------
// Formatting & Risk Math (matches frontend SignalSyncContext & scannerData)
// ---------------------------------------------------------------------------

function formatDynamicPrice(p) {
  if (!Number.isFinite(p) || p <= 0) return '0.00';
  if (p >= 1000) {
    return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (p >= 1) return p.toFixed(2);
  if (p >= 0.01) return p.toFixed(5);
  return p.toFixed(7);
}

function computeLevelRoiPct(direction, entryPrice, targetPrice, leverageNum) {
  if (!entryPrice || !targetPrice || !leverageNum || entryPrice <= 0 || targetPrice <= 0 || leverageNum <= 0) {
    return 0;
  }
  const diffPct =
    direction === 'LONG'
      ? (targetPrice - entryPrice) / entryPrice
      : (entryPrice - targetPrice) / entryPrice;
  return diffPct * leverageNum * 100;
}

function computeSignalRiskMetrics({ avgEntry, stoplossPrice, tp3Price, leverageNum, positionSizeUsd }) {
  const slDist = Math.abs(stoplossPrice - avgEntry);
  const slPercentNum = avgEntry > 0 ? (slDist / avgEntry) * 100 : 0;
  const slPercentStr = slPercentNum.toFixed(1);
  const slRoiNum = avgEntry > 0 ? (slDist / avgEntry) * leverageNum * 100 : 0;
  const slRoiStr = slRoiNum.toFixed(1);

  const rewardDist = Math.abs(tp3Price - avgEntry);
  const rrRatioNum = slDist > 0 ? rewardDist / slDist : 0;
  const rrRatioStr = rrRatioNum.toFixed(2);

  return {
    slPercentNum,
    slPercentStr,
    slRoiNum,
    slRoiStr,
    stopLossDetail: `(-${slPercentStr}% | -${slRoiStr}% ROI)`,
    positionSizeLabel: `$${positionSizeUsd.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })} (${slPercentStr}% SL)`,
    riskRewardLabel: `1:${rrRatioStr}`
  };
}

function formatElapsedPeriod(createdAtMs, nowMs = Date.now()) {
  const diffSec = Math.max(0, Math.floor((nowMs - createdAtMs) / 1000));
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const minutes = Math.floor((diffSec % 3600) / 60);
  const seconds = diffSec % 60;

  if (days > 0) {
    return `${days} day${days > 1 ? 's' : ''} ${hours} hour${hours !== 1 ? 's' : ''}`;
  }
  if (hours > 0) {
    return `${hours}h ${minutes}m ${seconds.toString().padStart(2, '0')}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds.toString().padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function normalizeTelegramChatId(rawInput) {
  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) return '';
  if (/^-?\d+$/.test(trimmed)) return trimmed;
  if (trimmed.includes('t.me/')) {
    const afterDomain = trimmed.split('t.me/')[1] || '';
    const slug = afterDomain.split(/[/?#]/)[0].trim();
    if (!slug) return '';
    return slug.startsWith('@') ? slug : `@${slug}`;
  }
  return trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Binance & Bybit Futures Public REST Data Fetching (Node.js fetch)
// ---------------------------------------------------------------------------

function intervalToBybit(interval) {
  const map = {
    '1m': '1',
    '3m': '3',
    '5m': '5',
    '15m': '15',
    '30m': '30',
    '1h': '60',
    '2h': '120',
    '4h': '240',
    '6h': '360',
    '12h': '720',
    '1d': 'D',
    '1w': 'W'
  };
  return map[String(interval || '').toLowerCase()] || '60';
}

function intervalToMs(interval) {
  const map = {
    '1m': 60_000,
    '3m': 180_000,
    '5m': 300_000,
    '15m': 900_000,
    '30m': 1_800_000,
    '1h': 3_600_000,
    '2h': 7_200_000,
    '4h': 14_400_000,
    '6h': 21_600_000,
    '12h': 43_200_000,
    '1d': 86_400_000,
    '1w': 604_800_000
  };
  return map[String(interval || '').toLowerCase()] || 3_600_000;
}

async function fetchBinanceJson(endpointPath) {
  const available = BINANCE_BASES.filter((b) => !geoBlockedBinanceBases.has(b));
  const pool = available.length > 0 ? available : BINANCE_BASES;
  const orderedBases =
    preferredBinanceBase && pool.includes(preferredBinanceBase)
      ? [preferredBinanceBase, ...pool.filter((b) => b !== preferredBinanceBase)]
      : pool;

  let lastError = null;
  for (const base of orderedBases) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      const res = await fetch(`${base}${endpointPath}`, { signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) {
        if (res.status === 451) {
          geoBlockedBinanceBases.add(base);
          if (base === preferredBinanceBase) preferredBinanceBase = null;
        }
        lastError = new Error(`${base}${endpointPath} -> HTTP ${res.status}`);
        continue;
      }
      preferredBinanceBase = base;
      return await res.json();
    } catch (err) {
      if (base === preferredBinanceBase) {
        preferredBinanceBase = null;
      }
      lastError = err;
    }
  }
  throw lastError || new Error(`Failed to fetch ${endpointPath}`);
}

async function fetchBybitKlines(symbol, interval, { limit = 100, startTime } = {}) {
  const tfMs = intervalToMs(interval);
  const safeLimit = Math.min(1000, Math.max(1, Number(limit) || 100));
  const params = new URLSearchParams({
    category: 'linear',
    symbol: String(symbol || '').toUpperCase(),
    interval: intervalToBybit(interval),
    limit: String(safeLimit)
  });
  if (Number.isFinite(startTime) && startTime > 0) {
    const startMs = Math.floor(startTime);
    params.set('start', String(startMs));
    if (Date.now() - startMs > safeLimit * tfMs) {
      params.set('end', String(startMs + safeLimit * tfMs));
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const url = `https://api.bybit.com/v5/market/kline?${params.toString()}`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Bybit ${url} -> HTTP ${res.status}`);
    }
    const json = await res.json();
    const list = Array.isArray(json?.result?.list) ? json.result.list : [];
    if (list.length === 0) return [];
    const mapped = list
      .map((k) => {
        const openTime = Number(k[0]);
        const open = parseFloat(k[1]);
        const high = parseFloat(k[2]);
        const low = parseFloat(k[3]);
        const close = parseFloat(k[4]);
        const volume = parseFloat(k[5]);
        return {
          openTime,
          open,
          high,
          low,
          close,
          volume,
          closeTime: openTime + tfMs - 1,
          takerBuyBaseVol: close >= open ? volume * 0.52 : volume * 0.48
        };
      })
      .filter((b) => Number.isFinite(b.openTime) && Number.isFinite(b.close) && b.close > 0)
      .sort((a, b) => a.openTime - b.openTime);

    if (Number.isFinite(startTime) && startTime > 0) {
      return mapped.filter((b) => b.openTime >= Math.floor(startTime));
    }
    return mapped;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchLivePricesMap(symbols) {
  const priceMap = {};
  const wanted = new Set(symbols);

  try {
    const all = await fetchBinanceJson('/api/v3/ticker/price');
    if (Array.isArray(all)) {
      for (const item of all) {
        if (wanted.has(item.symbol)) {
          const p = parseFloat(item.price);
          if (Number.isFinite(p) && p > 0) {
            priceMap[item.symbol] = p;
          }
        }
      }
    }
  } catch {
    // Fall back to Bybit / OKX / CoinGecko public APIs below
  }

  const missingAfterBinance = symbols.filter((s) => !(priceMap[s] > 0));
  if (missingAfterBinance.length > 0) {
    try {
      const bybitRes = await fetch('https://api.bybit.com/v5/market/tickers?category=linear');
      if (bybitRes.ok) {
        const bybitJson = await bybitRes.json();
        const rows = Array.isArray(bybitJson?.result?.list) ? bybitJson.result.list : [];
        for (const row of rows) {
          const sym = String(row?.symbol || '').toUpperCase();
          const p = parseFloat(row?.lastPrice);
          if (wanted.has(sym) && !(priceMap[sym] > 0) && Number.isFinite(p) && p > 0) {
            priceMap[sym] = p;
          }
        }
      }
    } catch {
      // Try OKX next
    }
  }

  if (Object.keys(priceMap).length === 0) {
    try {
      const okxRes = await fetch('https://www.okx.com/api/v5/market/tickers?instType=SPOT');
      if (okxRes.ok) {
        const okxJson = await okxRes.json();
        const rows = Array.isArray(okxJson?.data) ? okxJson.data : [];
        for (const r of rows) {
          if (typeof r?.instId === 'string' && r.instId.endsWith('-USDT')) {
            const sym = r.instId.replace('-', '').toUpperCase();
            const p = parseFloat(r.last);
            if (wanted.has(sym) && Number.isFinite(p) && p > 0) {
              priceMap[sym] = p;
            }
          }
        }
      }
    } catch {
      // Try CoinGecko next
    }
  }

  if (Object.keys(priceMap).length === 0) {
    try {
      const cgRes = await fetch('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=150&page=1');
      if (cgRes.ok) {
        const cgList = await cgRes.json();
        if (Array.isArray(cgList)) {
          const byBase = new Map();
          for (const c of cgList) {
            const base = typeof c?.symbol === 'string' ? c.symbol.toUpperCase() : '';
            if (base && !byBase.has(base)) byBase.set(base, Number(c.current_price));
          }
          for (const sym of symbols) {
            const base = sym.replace(/USDT$/, '');
            const p = byBase.get(base);
            if (Number.isFinite(p) && p > 0) {
              priceMap[sym] = p;
            }
          }
        }
      }
    } catch {
      // Handled by caller
    }
  }

  return priceMap;
}

async function fetchKlines(symbol, interval, { limit = 100, startTime, includeOpen = false } = {}) {
  const params = new URLSearchParams({
    symbol,
    interval,
    limit: String(limit)
  });
  if (Number.isFinite(startTime) && startTime > 0) {
    params.set('startTime', String(Math.floor(startTime)));
  }

  let parsed = [];
  let binanceErr = null;
  try {
    const raw = await fetchBinanceJson(`/api/v3/klines?${params.toString()}`);
    if (Array.isArray(raw)) {
      parsed = raw
        .map((k) => ({
          openTime: Number(k[0]),
          open: parseFloat(k[1]),
          high: parseFloat(k[2]),
          low: parseFloat(k[3]),
          close: parseFloat(k[4]),
          volume: parseFloat(k[5]),
          closeTime: Number(k[6]),
          takerBuyBaseVol: parseFloat(k[9])
        }))
        .filter((b) => Number.isFinite(b.close) && b.close > 0);
    }
  } catch (err) {
    binanceErr = err;
  }

  if (parsed.length === 0) {
    try {
      parsed = await fetchBybitKlines(symbol, interval, { limit, startTime });
    } catch (bybitErr) {
      if (binanceErr) throw binanceErr;
      throw bybitErr;
    }
  }

  if (includeOpen || parsed.length <= 1) return parsed;
  const nowMs = Date.now();
  const closed = parsed.filter((b) => !Number.isFinite(b.closeTime) || b.closeTime <= nowMs);
  return closed.length < parsed.length ? closed : parsed.slice(0, -1);
}

// ---------------------------------------------------------------------------
// Higher-Timeframe (1H & 4H) Institutional Technical Analysis & ATR Risk Engine
// ---------------------------------------------------------------------------

function calcEmaSeries(values, period) {
  if (!values.length) return [];
  if (period <= 1) return [...values];
  const k = 2 / (period + 1);
  const result = new Array(values.length);

  if (values.length >= period) {
    let sma = 0;
    for (let i = 0; i < period; i++) {
      sma += values[i];
    }
    const seed = sma / period;
    for (let i = 0; i < period; i++) {
      result[i] = seed;
    }
    for (let i = period; i < values.length; i++) {
      result[i] = values[i] * k + result[i - 1] * (1 - k);
    }
    return result;
  }

  result[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    result[i] = values[i] * k + result[i - 1] * (1 - k);
  }
  return result;
}

function calcRsiSeries(closes, period = 14) {
  const series = new Array(closes.length).fill(null);
  if (closes.length <= period) return series;

  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  series[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    series[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return series;
}

function calcRsi(closes, period = 14) {
  const series = calcRsiSeries(closes, period);
  for (let i = series.length - 1; i >= 0; i--) {
    if (series[i] !== null) return series[i];
  }
  return 50;
}

function detectRsiDivergence(candles, rsiSeries, lookback = 24) {
  if (candles.length < lookback + 2) {
    return { bullishDivergence: false, bearishDivergence: false };
  }
  const start = candles.length - lookback;
  const mid = start + Math.floor(lookback / 2);

  let low1 = Infinity;
  let rsiLow1 = 50;
  let high1 = -Infinity;
  let rsiHigh1 = 50;
  for (let i = start; i < mid; i++) {
    const r = rsiSeries[i];
    if (r === null) continue;
    if (candles[i].low < low1) {
      low1 = candles[i].low;
      rsiLow1 = r;
    }
    if (candles[i].high > high1) {
      high1 = candles[i].high;
      rsiHigh1 = r;
    }
  }

  let low2 = Infinity;
  let rsiLow2 = 50;
  let high2 = -Infinity;
  let rsiHigh2 = 50;
  for (let i = mid; i < candles.length; i++) {
    const r = rsiSeries[i];
    if (r === null) continue;
    if (candles[i].low < low2) {
      low2 = candles[i].low;
      rsiLow2 = r;
    }
    if (candles[i].high > high2) {
      high2 = candles[i].high;
      rsiHigh2 = r;
    }
  }

  const bullishDivergence =
    Number.isFinite(low1) &&
    Number.isFinite(low2) &&
    low2 <= low1 * 1.002 &&
    rsiLow2 >= rsiLow1 + 2.5 &&
    rsiLow1 < 48;

  const bearishDivergence =
    Number.isFinite(high1) &&
    Number.isFinite(high2) &&
    high2 >= high1 * 0.998 &&
    rsiHigh2 <= rsiHigh1 - 2.5 &&
    rsiHigh1 > 52;

  return { bullishDivergence, bearishDivergence };
}

function calcMacd(closes) {
  if (closes.length < 35) {
    return { hist: 0, prevHist: 0, bullishCross: false, bearishCross: false };
  }
  const ema12 = calcEmaSeries(closes, 12);
  const ema26 = calcEmaSeries(closes, 26);
  const macdLine = ema12.map((val, idx) => val - ema26[idx]);
  const signalLine = calcEmaSeries(macdLine, 9);
  const histSeries = macdLine.map((val, idx) => val - signalLine[idx]);

  const last = histSeries.length - 1;
  const h0 = histSeries[last] ?? 0;
  const h1 = histSeries[Math.max(0, last - 1)] ?? 0;
  const h2 = histSeries[Math.max(0, last - 2)] ?? 0;
  const h3 = histSeries[Math.max(0, last - 3)] ?? 0;

  // Fresh bullish/bearish MACD histogram crossover within the last 1-3 higher-timeframe candles
  const bullishCross =
    (h1 <= 0 && h0 > 0) ||
    (h2 <= 0 && h1 > 0 && h0 >= h1) ||
    (h3 <= 0 && h2 > 0 && h1 > 0 && h0 >= h1);
  const bearishCross =
    (h1 >= 0 && h0 < 0) ||
    (h2 >= 0 && h1 < 0 && h0 <= h1) ||
    (h3 >= 0 && h2 < 0 && h1 < 0 && h0 <= h1);

  return {
    hist: h0,
    prevHist: h1,
    bullishCross,
    bearishCross
  };
}

function calcAtr(candles, period = 14) {
  if (candles.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];
    const prev = candles[i - 1];
    trs.push(
      Math.max(
        curr.high - curr.low,
        Math.abs(curr.high - prev.close),
        Math.abs(curr.low - prev.close)
      )
    );
  }
  if (trs.length <= period) {
    return trs.reduce((acc, v) => acc + v, 0) / trs.length;
  }
  // Wilder's smoothed ATR(14)
  let atr = trs.slice(0, period).reduce((acc, v) => acc + v, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

function analyzeHigherTimeframe(candles, timeframeMs, nowMs = Date.now()) {
  if (!candles || candles.length < 60) {
    return null;
  }

  const closes = candles.map((c) => c.close);
  const curr = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const prev3 = candles[Math.max(0, candles.length - 4)];
  const lastClose = curr.close;

  const ema50Series = calcEmaSeries(closes, 50);
  const ema200Series = calcEmaSeries(closes, Math.min(200, closes.length));
  const ema50 = ema50Series[ema50Series.length - 1];
  const ema200 = ema200Series[ema200Series.length - 1];
  const hasFullEma200 = closes.length >= 200;

  const rsiSeries = calcRsiSeries(closes, 14);
  const rsi = rsiSeries[rsiSeries.length - 1] ?? 50;
  const { bullishDivergence, bearishDivergence } = detectRsiDivergence(candles, rsiSeries, 24);
  const macd = calcMacd(closes);
  const atr = calcAtr(candles, 14);
  const atrPct = lastClose > 0 ? (atr / lastClose) * 100 : 1.5;

  // Volume spike vs 20-candle completed average (handles newly opened hourly candle via pacing)
  const completed20 = candles.slice(-21, -1);
  const avgVol20 = completed20.reduce((s, c) => s + c.volume, 0) / Math.max(1, completed20.length);
  const elapsedMs = Math.max(10 * 60_000, Math.min(timeframeMs, nowMs - curr.openTime));
  const pacedCurrVol = curr.volume * (timeframeMs / elapsedMs);
  const prevVolRatio = avgVol20 > 0 ? prev.volume / avgVol20 : 1;
  const currPacedRatio = avgVol20 > 0 ? pacedCurrVol / avgVol20 : 1;
  const volumeSpike = Math.max(prevVolRatio, currPacedRatio);

  const last24 = candles.slice(-24);
  const quoteVol24h = last24.reduce((s, c) => s + c.volume * c.close, 0);

  // Support / Resistance Bounce or Breakout (36-bar window prior to latest 2 candles)
  const srLookback = candles.slice(-38, -2);
  const resistance = srLookback.length ? Math.max(...srLookback.map((c) => c.high)) : lastClose;
  const support = srLookback.length ? Math.min(...srLookback.map((c) => c.low)) : lastClose;

  const longBreakout =
    (curr.close > resistance || prev.close > resistance) &&
    prev3.close <= resistance * 1.002;
  const longBounce =
    Math.min(curr.low, prev.low) <= Math.max(support * 1.008, ema50 * 1.005) &&
    curr.close > curr.open &&
    curr.close > support &&
    curr.close > ema50 * 0.998;

  const shortBreakdown =
    (curr.close < support || prev.close < support) &&
    prev3.close >= support * 0.998;
  const shortRejection =
    Math.max(curr.high, prev.high) >= Math.min(resistance * 0.992, ema50 * 0.995) &&
    curr.close < curr.open &&
    curr.close < resistance &&
    curr.close < ema50 * 1.002;

  return {
    lastClose,
    ema50,
    ema200,
    hasFullEma200,
    rsi,
    bullishDivergence,
    bearishDivergence,
    macd,
    atr,
    atrPct,
    volumeSpike,
    quoteVol24h,
    resistance,
    support,
    sr: {
      longBreakout,
      longBounce,
      shortBreakdown,
      shortRejection
    }
  };
}

function evaluateBtcMacroFilter(btck1h, btck4h, nowMs = Date.now()) {
  const btc1h = analyzeHigherTimeframe(btck1h, 3_600_000, nowMs);
  const btc4h = analyzeHigherTimeframe(btck4h, 14_400_000, nowMs);
  if (!btc1h) {
    return {
      btcClose: 0,
      btcEma50: 0,
      btcRsi14: 50,
      blockAltcoinLongs: false,
      blockAltcoinShorts: false,
      biasLabel: 'Neutral'
    };
  }

  const blockAltcoinLongs = btc1h.lastClose < btc1h.ema50 && btc1h.rsi < 45;
  const blockAltcoinShorts = btc1h.lastClose > btc1h.ema50 && btc1h.rsi > 55;
  const biasLabel = blockAltcoinLongs
    ? 'Bearish (Altcoin LONG Blocked)'
    : blockAltcoinShorts
    ? 'Bullish (Altcoin SHORT Blocked)'
    : btc1h.lastClose >= btc1h.ema50 && (!btc4h || btc4h.lastClose >= btc4h.ema50)
    ? 'Bullish Aligned'
    : btc1h.lastClose < btc1h.ema50 && (!btc4h || btc4h.lastClose < btc4h.ema50)
    ? 'Bearish Aligned'
    : 'Consolidating';

  return {
    btcClose: btc1h.lastClose,
    btcEma50: btc1h.ema50,
    btcRsi14: btc1h.rsi,
    blockAltcoinLongs,
    blockAltcoinShorts,
    biasLabel
  };
}

function evaluateDirectionConfluence(symbol, direction, tf1h, tf4h, btcMacro) {
  const isLong = direction === 'LONG';
  const btcBlocked =
    symbol !== 'BTCUSDT' &&
    ((isLong && btcMacro.blockAltcoinLongs) || (!isLong && btcMacro.blockAltcoinShorts));

  // (a) Price above/below EMA 50 & EMA 200 on 1H (+ 4H trend alignment)
  const condEma = isLong
    ? tf1h.lastClose > tf1h.ema50 &&
      tf1h.lastClose > tf1h.ema200 &&
      tf4h.lastClose >= tf4h.ema50 * 0.995
    : tf1h.lastClose < tf1h.ema50 &&
      tf1h.lastClose < tf1h.ema200 &&
      tf4h.lastClose <= tf4h.ema50 * 1.005;

  // (b) RSI divergence or healthy momentum (LONG 45-65, SHORT 35-55; avoid OB/OS traps)
  const isTrap = isLong ? tf1h.rsi > 70 || tf4h.rsi > 75 : tf1h.rsi < 30 || tf4h.rsi < 25;
  const condRsi = isLong
    ? ((tf1h.rsi >= 45 && tf1h.rsi <= 65) || (tf1h.bullishDivergence && tf1h.rsi < 68)) && tf4h.rsi <= 70
    : ((tf1h.rsi >= 35 && tf1h.rsi <= 55) || (tf1h.bearishDivergence && tf1h.rsi > 32)) && tf4h.rsi >= 30;

  // (c) MACD histogram crossover on 1H (+ 4H histogram support)
  const condMacd = isLong
    ? tf1h.macd.bullishCross && (tf4h.macd.hist >= tf4h.macd.prevHist || tf4h.macd.hist > 0)
    : tf1h.macd.bearishCross && (tf4h.macd.hist <= tf4h.macd.prevHist || tf4h.macd.hist < 0);

  // (d) 1H/24H volume spike >= 1.5x above average (and meaningful liquidity)
  const condVolume = tf1h.volumeSpike >= 1.5 && tf1h.quoteVol24h >= 5_000_000;

  // (e) Clear support/resistance bounce or breakout
  const condSr = isLong
    ? tf1h.sr.longBreakout || tf1h.sr.longBounce
    : tf1h.sr.shortBreakdown || tf1h.sr.shortRejection;

  const confluenceConditionsMet =
    (condEma ? 1 : 0) +
    (condRsi ? 1 : 0) +
    (condMacd ? 1 : 0) +
    (condVolume ? 1 : 0) +
    (condSr ? 1 : 0);

  // Higher-timeframe 4H alignment guard
  const htf4hAligned = isLong
    ? tf4h.lastClose > tf4h.ema50 && tf4h.rsi >= 42 && tf4h.rsi <= 70
    : tf4h.lastClose < tf4h.ema50 && tf4h.rsi >= 30 && tf4h.rsi <= 58;

  // Safety Filter: Reject signal if 4 or more indicators warn against the entry direction
  const opposingWarnings = [];
  if (isLong ? tf1h.lastClose < tf1h.ema50 : tf1h.lastClose > tf1h.ema50) opposingWarnings.push('1H EMA50');
  if (isLong ? tf1h.lastClose < tf1h.ema200 : tf1h.lastClose > tf1h.ema200) opposingWarnings.push('1H EMA200');
  if (isLong ? tf4h.lastClose < tf4h.ema50 : tf4h.lastClose > tf4h.ema50) opposingWarnings.push('4H EMA50');
  if (isLong ? tf1h.macd.hist < 0 : tf1h.macd.hist > 0) opposingWarnings.push('1H MACD');
  if (isLong ? tf4h.macd.hist < 0 : tf4h.macd.hist > 0) opposingWarnings.push('4H MACD');
  if (isLong ? tf1h.rsi > 70 || tf1h.rsi < 35 : tf1h.rsi < 30 || tf1h.rsi > 65) opposingWarnings.push('1H RSI');
  if (btcBlocked) opposingWarnings.push('BTC Macro');
  if (isLong ? (tf1h.sr.shortBreakdown || tf1h.sr.shortRejection) : (tf1h.sr.longBreakout || tf1h.sr.longBounce)) {
    opposingWarnings.push('S/R Structure');
  }
  const opposingBlocked = opposingWarnings.length >= 4;

  const isVerifiedInstitutional =
    !btcBlocked &&
    !isTrap &&
    !opposingBlocked &&
    htf4hAligned &&
    confluenceConditionsMet >= MIN_CONFLUENCE_CONDITIONS &&
    tf1h.atrPct >= 0.35 &&
    tf1h.atrPct <= 5.5;

  let score = 0;
  if (isVerifiedInstitutional) {
    const baseScore = confluenceConditionsMet === 5 ? 92 : 85;
    const volBonus = Math.min(4, Math.floor(Math.max(0, tf1h.volumeSpike - 1.5) * 2));
    const htfEma200Bonus =
      (isLong ? tf4h.lastClose > tf4h.ema200 : tf4h.lastClose < tf4h.ema200) ? 2 : 0;
    const divBonus =
      (isLong && tf1h.bullishDivergence) || (!isLong && tf1h.bearishDivergence) ? 1 : 0;
    score = Math.min(99, Math.max(STRICT_SCORE_THRESHOLD, baseScore + volBonus + htfEma200Bonus + divBonus));
  } else {
    score = Math.min(82, 38 + confluenceConditionsMet * 8 + (htf4hAligned ? 6 : 0));
  }

  const reasons = [`1H/4H Confluence (${confluenceConditionsMet}/5)`];
  if (condEma) reasons.push(isLong ? 'Above 1H EMA50 & EMA200' : 'Below 1H EMA50 & EMA200');
  if (condRsi) {
    reasons.push(
      (isLong && tf1h.bullishDivergence) || (!isLong && tf1h.bearishDivergence)
        ? `RSI ${tf1h.rsi.toFixed(1)} Divergence`
        : `RSI ${tf1h.rsi.toFixed(1)} Momentum`
    );
  }
  if (condMacd) reasons.push(isLong ? '1H MACD Bullish Cross' : '1H MACD Bearish Cross');
  if (condVolume) reasons.push(`Vol Spike ${tf1h.volumeSpike.toFixed(2)}x`);
  if (condSr) {
    reasons.push(
      isLong
        ? tf1h.sr.longBreakout
          ? 'Resistance Breakout'
          : 'Support Bounce'
        : tf1h.sr.shortBreakdown
        ? 'Support Breakdown'
        : 'Resistance Rejection'
    );
  }

  return {
    direction,
    score,
    confluenceConditionsMet,
    isVerifiedInstitutional,
    btcBlocked,
    isTrap,
    htf4hAligned,
    reasons
  };
}

function analyzeMultiTimeframe(symbol, k1h, k4h, livePrice, btcMacro, nowMs = Date.now()) {
  const tf1h = analyzeHigherTimeframe(k1h, 3_600_000, nowMs);
  const tf4h = analyzeHigherTimeframe(k4h, 14_400_000, nowMs);

  if (!tf1h || !tf4h) {
    return {
      symbol,
      pair: `${symbol.replace(/USDT$/, '')}/USDT`,
      livePrice,
      direction: 'LONG',
      analysisSentiment: 'Bullish',
      score: 0,
      atr1h: livePrice * 0.015,
      avgAtrPct: 1.5,
      volumeRatio: 1,
      confluenceConditionsMet: 0,
      isVerifiedInstitutional: false,
      btcBlocked: false,
      reasonBreakdown: 'Insufficient 1H/4H kline history',
      timeframe: '1H / 4H'
    };
  }

  const longEval = evaluateDirectionConfluence(symbol, 'LONG', tf1h, tf4h, btcMacro);
  const shortEval = evaluateDirectionConfluence(symbol, 'SHORT', tf1h, tf4h, btcMacro);

  const chosen =
    longEval.isVerifiedInstitutional && !shortEval.isVerifiedInstitutional
      ? longEval
      : shortEval.isVerifiedInstitutional && !longEval.isVerifiedInstitutional
      ? shortEval
      : longEval.score >= shortEval.score
      ? longEval
      : shortEval;

  return {
    symbol,
    pair: `${symbol.replace(/USDT$/, '')}/USDT`,
    livePrice,
    direction: chosen.direction,
    analysisSentiment: chosen.direction === 'LONG' ? 'Bullish' : 'Bearish',
    score: chosen.score,
    atr1h: tf1h.atr,
    avgAtrPct: tf1h.atrPct,
    volumeRatio: tf1h.volumeSpike,
    confluenceConditionsMet: chosen.confluenceConditionsMet,
    isVerifiedInstitutional: chosen.isVerifiedInstitutional,
    btcBlocked: chosen.btcBlocked,
    reasonBreakdown: chosen.reasons.slice(0, 4).join(' | '),
    timeframe: chosen.confluenceConditionsMet === 5 ? '4H' : '1H'
  };
}

function createSignalFromAnalysis(analysis, nowMs) {
  const { symbol, pair, livePrice, direction, analysisSentiment, score, atr1h, reasonBreakdown, timeframe } = analysis;
  const isLong = direction === 'LONG';
  const safeAtr1h = Number.isFinite(atr1h) && atr1h > 0 ? atr1h : livePrice * 0.012;

  const entryLow = isLong ? livePrice * 0.998 : livePrice * 1.002;
  const entryHigh = isLong ? livePrice * 1.002 : livePrice * 0.998;
  const avgEntry = (entryLow + entryHigh) / 2;
  const entryRange = isLong
    ? `${formatDynamicPrice(entryLow)} - ${formatDynamicPrice(entryHigh)}`
    : `${formatDynamicPrice(entryHigh)} - ${formatDynamicPrice(entryLow)}`;

  // 1H ATR-Based Smart Stop Loss = 2.0x ATR
  const slDistance = 2.0 * safeAtr1h;
  const stopLossPrice = isLong
    ? Math.max(avgEntry * 0.5, avgEntry - slDistance)
    : avgEntry + slDistance;
  // Dynamic Leverage Cap & SL Distance Guard (prevent liquidation before SL)
  const slDistancePct = avgEntry > 0 ? (Math.abs(avgEntry - stopLossPrice) / avgEntry) * 100 : 2.0;
  const maxSafeLeverage = slDistancePct > 0 ? Math.max(1, Math.floor(80 / slDistancePct)) : DEFAULT_LEVERAGE;
  if (slDistancePct > 10.0 || (slDistancePct > 3.5 && DEFAULT_LEVERAGE >= 15)) {
    return null;
  }
  const volLeverage = slDistancePct > 3.5 ? 10 : slDistancePct > 2.2 ? 15 : DEFAULT_LEVERAGE;
  const leverageNum = Math.max(1, Math.min(volLeverage, maxSafeLeverage));
  const margin = DEFAULT_MARGIN_USD;
  const positionSizeUsd = margin * leverageNum;

  // Exact leverage-based +10% ROI for TP1; keep TP2-TP8 ATR-based relative to strategy
  const tp1SpotMove = 0.10 / leverageNum;
  const atrMultipliers = [1.5, 3.0, 4.0, 5.0, 6.0, 7.5, 9.0, 11.0];
  const targets = atrMultipliers.map((mult, idx) => {
    const rawPrice =
      idx === 0
        ? isLong
          ? avgEntry * (1 + tp1SpotMove)
          : avgEntry * (1 - tp1SpotMove)
        : isLong
        ? avgEntry + safeAtr1h * mult
        : avgEntry - safeAtr1h * mult;
    const price = Math.max(avgEntry * 0.05, rawPrice);
    const roiPct = computeLevelRoiPct(direction, avgEntry, price, leverageNum);
    return {
      level: idx + 1,
      label: `TP${idx + 1}`,
      price,
      priceFormatted: formatDynamicPrice(price),
      expectedRoiPct: roiPct,
      hit: false,
      hitAtMs: null
    };
  });
  for (let i = 1; i < targets.length; i++) {
    const prev = targets[i - 1].price;
    const cur = targets[i].price;
    const ordered = isLong ? cur <= prev : cur >= prev;
    if (ordered) {
      const nextPrice = Math.max(avgEntry * 0.05, isLong ? prev * 1.005 : prev * 0.995);
      targets[i].price = nextPrice;
      targets[i].priceFormatted = formatDynamicPrice(nextPrice);
      targets[i].expectedRoiPct = computeLevelRoiPct(direction, avgEntry, nextPrice, leverageNum);
    }
  }

  const tp3Price = targets[2].price;
  const riskMetrics = computeSignalRiskMetrics({
    avgEntry,
    stoplossPrice: stopLossPrice,
    tp3Price,
    leverageNum,
    positionSizeUsd
  });

  const riskUsd = ((positionSizeUsd * riskMetrics.slPercentNum) / 100).toFixed(2);

  return {
    id: `acsb-${symbol.toLowerCase()}-${nowMs}`,
    symbol,
    pair,
    direction,
    leverageNum,
    leverageLabel: `Cross ${leverageNum}x`,
    entryPrice: avgEntry,
    entryRange,
    stopLossPrice,
    stopLossFormatted: formatDynamicPrice(stopLossPrice),
    stopLossDetail: riskMetrics.stopLossDetail,
    targets,
    margin,
    marginLabel: `$${margin.toFixed(2)} (Risk $${riskUsd} / ${riskMetrics.slPercentStr}%)`,
    positionSizeUsd,
    positionSizeLabel: riskMetrics.positionSizeLabel,
    riskReward: riskMetrics.riskRewardLabel,
    score,
    analysisSentiment,
    reasonBreakdown,
    timeframe,
    exchange: 'Binance / Bybit / OKX',
    createdAtMs: nowMs,
    lastCheckedAtMs: nowMs,
    highestPriceSinceSignal: livePrice,
    lowestPriceSinceSignal: livePrice,
    highestTpHit: 0,
    stoppedOut: false,
    stoppedOutAtMs: null,
    status: 'MONITORING',
    telegramMessageId: null,
    originalStopLossPrice: stopLossPrice,
    newAlertSent: false,
    tp1AlertSent: false,
    tp2AlertSent: false,
    slAlertSent: false,
    entryTelegramSent: false,
    slTelegramSent: false,
    slFcmSent: false
  };
}

// ---------------------------------------------------------------------------
// Telegram Bot API Formatting & Dispatch
// ---------------------------------------------------------------------------

function formatTelegramNewSignalHtml(sig) {
  return buildNewSignalTelegramMessage({
    signalId: sig.id,
    signalCode: sig.signalCode,
    pair: sig.pair,
    timeframe: sig.timeframe || '1H',
    direction: sig.direction,
    leverageNum: sig.leverageNum,
    entryRange: sig.entryRange,
    entryPrice: sig.entryPrice,
    stopLossFormatted: sig.stopLossFormatted,
    stopLossPrice: sig.stopLossPrice,
    stopLossDetail: sig.stopLossDetail,
    targets: sig.targets || [],
    score: sig.score,
    riskReward: sig.riskReward,
    analysisSentiment: sig.analysisSentiment,
    reasonBreakdown: sig.reasonBreakdown,
    marginLabel: sig.marginLabel,
    positionSizeLabel: sig.positionSizeLabel
  });
}

function formatTelegramTpSlHtml({ sig, type, targetLevel, hitPriceFormatted, roiPct, periodText, chatId }) {
  const eventType = type === 'SL' ? 'SL' : targetLevel === 2 ? 'TP2' : targetLevel === 1 ? 'TP1' : 'TP';
  return buildFollowUpTelegramMessage({
    signalId: sig.id,
    signalCode: sig.signalCode,
    eventType,
    targetLevel,
    pair: sig.pair,
    timeframe: sig.timeframe || '15m',
    direction: sig.direction,
    leverageNum: sig.leverageNum,
    entryPrice: sig.entryPrice,
    eventPriceFormatted: hitPriceFormatted,
    stopLossPrice: sig.stopLossPrice,
    stopLossFormatted: sig.stopLossFormatted,
    roiPct,
    periodText,
    chatId,
    telegramMessageId: sig.telegramMessageId,
    tab: type === 'SL' ? 'portfolio' : 'signals'
  });
}

async function sendTelegramMessage(token, chatId, htmlText, options = {}) {
  if (!token || !chatId) {
    console.log('[Telegram] Skipping send (TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not set).');
    return { ok: false, skipped: true };
  }

  const body = {
    chat_id: chatId,
    text: htmlText,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    disable_notification: true
  };
  if (options.reply_markup) {
    body.reply_markup = options.reply_markup;
  }
  if (Number.isFinite(Number(options.reply_to_message_id)) && Number(options.reply_to_message_id) > 0) {
    body.reply_to_message_id = Math.floor(Number(options.reply_to_message_id));
    body.allow_sending_without_reply = true;
  }

  const url = `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!data.ok) {
    throw new Error(`Telegram API error: ${data.description || res.statusText}`);
  }
  return { ok: true, messageId: data.result?.message_id ?? null };
}

// ---------------------------------------------------------------------------
// Firebase Admin SDK (Firestore fcm_tokens + FCM sendEachForMulticast)
// ---------------------------------------------------------------------------

function getFirebaseAdminServices() {
  try {
    let app;
    if (getApps().length) {
      app = getApp();
    } else {
      const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
      const rawCredentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();

      if (rawServiceAccount) {
        const serviceAccount = JSON.parse(rawServiceAccount);
        if (typeof serviceAccount.private_key === 'string' && !serviceAccount.private_key.includes('\n')) {
          serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
        }
        app = initializeApp({
          credential: cert(serviceAccount),
          projectId: serviceAccount.project_id || FIREBASE_PROJECT_ID
        });
      } else if (rawCredentialsPath) {
        app = initializeApp({ projectId: FIREBASE_PROJECT_ID });
      } else {
        console.log('[FCM] Skipping Firestore/FCM (FIREBASE_SERVICE_ACCOUNT not set).');
        return null;
      }
    }
    const db = getFirestore(app);
    const messaging = getMessaging(app);
    return { app, db, messaging };
  } catch (err) {
    console.warn(`[FCM] Firebase Admin initialization skipped: ${err?.message || err}`);
    return null;
  }
}

async function loadFcmTokensContext() {
  const admin = getFirebaseAdminServices();
  if (!admin) {
    return { admin: null, tokens: [], tokenDocRefs: new Map() };
  }

  try {
    const snapshot = await admin.db.collection('fcm_tokens').get();
    const tokenDocRefs = new Map();
    snapshot.forEach((docSnap) => {
      const data = docSnap.data();
      const token = typeof data?.token === 'string' ? data.token.trim() : '';
      if (token && data?.enabled !== false && !tokenDocRefs.has(token)) {
        tokenDocRefs.set(token, docSnap.ref);
      }
    });
    const tokens = Array.from(tokenDocRefs.keys());
    console.log(`[FCM] Loaded ${tokens.length} device token(s) from Firestore fcm_tokens.`);
    return { admin, tokens, tokenDocRefs };
  } catch (err) {
    console.warn(`[FCM] Unable to read Firestore fcm_tokens: ${err?.message || err}`);
    return { admin, tokens: [], tokenDocRefs: new Map() };
  }
}

async function sendFcmMulticastAlert(fcmContext, { title, body, type, tag, url = '/' }) {
  if (!fcmContext?.admin || !Array.isArray(fcmContext.tokens) || fcmContext.tokens.length === 0) {
    return { ok: false, skipped: true, successCount: 0 };
  }

  const { messaging } = fcmContext.admin;
  let totalSuccess = 0;
  let totalFailure = 0;
  const staleTokens = [];
  const notifTag = tag || `acsb-${type || 'alert'}-${Date.now()}`;

  for (let i = 0; i < fcmContext.tokens.length; i += 500) {
    const batch = fcmContext.tokens.slice(i, i + 500);
    try {
      const response = await messaging.sendEachForMulticast({
        tokens: batch,
        data: {
          title,
          body,
          type: type || 'signal',
          tag: notifTag,
          url
        },
        android: {
          priority: 'high',
          notification: {
            title,
            body,
            priority: 'max',
            sound: 'default'
          }
        },
        webpush: {
          headers: {
            Urgency: 'high',
            TTL: '86400'
          },
          fcmOptions: {
            link: url
          }
        }
      });

      totalSuccess += response.successCount;
      totalFailure += response.failureCount;

      response.responses.forEach((resp, idx) => {
        if (!resp.success) {
          const code = resp.error?.code || '';
          if (
            code === 'messaging/registration-token-not-registered' ||
            code === 'messaging/invalid-registration-token'
          ) {
            staleTokens.push(batch[idx]);
          }
        }
      });
    } catch (err) {
      console.error(`[FCM] sendEachForMulticast batch failed: ${err?.message || err}`);
    }
  }

  if (staleTokens.length > 0) {
    fcmContext.tokens = fcmContext.tokens.filter((t) => !staleTokens.includes(t));
    for (const badToken of staleTokens) {
      const ref = fcmContext.tokenDocRefs.get(badToken);
      if (ref) {
        try {
          await ref.delete();
        } catch {
          // Ignore if read-only Firestore IAM role
        }
        fcmContext.tokenDocRefs.delete(badToken);
      }
    }
  }

  console.log(`[FCM] Multicast (${type}): sent=${totalSuccess}, failed=${totalFailure}`);
  return { ok: totalSuccess > 0, successCount: totalSuccess, failureCount: totalFailure };
}

// ---------------------------------------------------------------------------
// State Persistence (data/signals-state.json)
// ---------------------------------------------------------------------------

async function loadState() {
  try {
    const raw = await fs.readFile(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      version: 1,
      lastRunAt: parsed.lastRunAt || null,
      lastScanSummary: parsed.lastScanSummary || null,
      activeSignals: Array.isArray(parsed.activeSignals) ? parsed.activeSignals : [],
      closedSignals: Array.isArray(parsed.closedSignals) ? parsed.closedSignals : []
    };
  } catch {
    return {
      version: 1,
      lastRunAt: null,
      lastScanSummary: null,
      activeSignals: [],
      closedSignals: []
    };
  }
}

async function saveState(state) {
  await fs.mkdir(path.dirname(STATE_FILE), { recursive: true });
  await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

// ---------------------------------------------------------------------------
// Active Signal TP1-TP8 & Stop Loss Tracking
// ---------------------------------------------------------------------------

async function evaluateActiveSignals(state, livePrices, botToken, chatId, fcmContext, nowMs) {
  const stillActive = [];
  const newlyClosed = [];
  let tpHitsCount = 0;
  let slHitsCount = 0;

  for (const sig of state.activeSignals) {
    const isLong = sig.direction === 'LONG';
    const livePrice = livePrices[sig.symbol];
    const startMs = Math.max(sig.createdAtMs, (sig.lastCheckedAtMs || sig.createdAtMs) - 60_000);

    let candles = [];
    try {
      candles = await fetchKlines(sig.symbol, '1m', { startTime: startMs, limit: 1000, includeOpen: true });
    } catch (err) {
      console.warn(`[Monitor] Failed 1m klines for ${sig.symbol}: ${err.message}`);
    }

    const postSignalCandles = candles.filter((c) => c.openTime >= sig.createdAtMs);
    let nextHigh = sig.highestPriceSinceSignal || sig.entryPrice;
    let nextLow = sig.lowestPriceSinceSignal || sig.entryPrice;

    const evaluateHighLow = async (candleHigh, candleLow, eventTimeMs) => {
      if (Number.isFinite(candleHigh) && candleHigh > 0) {
        nextHigh = Math.max(nextHigh, candleHigh);
      }
      if (Number.isFinite(candleLow) && candleLow > 0) {
        nextLow = Math.min(nextLow, candleLow);
      }

      if (sig.stoppedOut) return;

      const slTriggered = isLong ? candleLow <= sig.stopLossPrice : candleHigh >= sig.stopLossPrice;
      if (slTriggered) {
        sig.stoppedOut = true;
        sig.stoppedOutAtMs = eventTimeMs;
        sig.status = 'STOPPED OUT';
        slHitsCount++;

        const slAlreadySent = Boolean(sig.slAlertSent || sig.slTelegramSent);
        if (!slAlreadySent || !sig.slFcmSent) {
          const slRoi = computeLevelRoiPct(sig.direction, sig.entryPrice, sig.stopLossPrice, sig.leverageNum);
          const periodText = formatElapsedPeriod(sig.createdAtMs, eventTimeMs);

          if (!slAlreadySent) {
            const msg = formatTelegramTpSlHtml({
              sig,
              type: 'SL',
              hitPriceFormatted: sig.stopLossFormatted,
              roiPct: slRoi,
              periodText,
              chatId
            });
            try {
              const res = await sendTelegramMessage(botToken, chatId, msg.html, {
                reply_markup: msg.reply_markup,
                reply_to_message_id: msg.reply_to_message_id
              });
              if (res.ok || res.skipped) {
                sig.slTelegramSent = true;
                sig.slAlertSent = true;
              }
            } catch (err) {
              console.error(`[Telegram] SL alert failed for ${sig.pair}: ${err.message}`);
            }
          }

          if (!sig.slFcmSent) {
            await sendFcmMulticastAlert(fcmContext, {
              title: `🛑 STOP LOSS HIT: ${sig.pair}`,
              body: `${sig.direction} ${sig.leverageNum}x hit SL at $${sig.stopLossFormatted} (-${Math.abs(slRoi).toFixed(1)}% ROI • ${periodText})`,
              type: 'sl',
              tag: `acsb-sl-${sig.id}`,
              url: buildAppSignalDeepLink(sig.id, 'portfolio')
            });
            sig.slFcmSent = true;
          }

          await sleep(300);
        }
        return;
      }

      for (const tp of sig.targets) {
        if (tp.hit) continue;
        const reached = isLong ? candleHigh >= tp.price : candleLow <= tp.price;
        if (reached) {
          tp.hit = true;
          tp.hitAtMs = eventTimeMs;
          if (tp.level > sig.highestTpHit) {
            sig.highestTpHit = tp.level;
          }
          sig.status = `TP${sig.highestTpHit} HIT ✅`;
          tpHitsCount++;

          const exactRoi = computeLevelRoiPct(sig.direction, sig.entryPrice, tp.price, sig.leverageNum);
          const periodText = formatElapsedPeriod(sig.createdAtMs, eventTimeMs);

          const shouldSendTp =
            tp.level === 1
              ? !sig.tp1AlertSent
              : tp.level === 2
              ? !sig.tp2AlertSent
              : true;

          if (shouldSendTp) {
            const msg = formatTelegramTpSlHtml({
              sig,
              type: 'TP',
              targetLevel: tp.level,
              hitPriceFormatted: tp.priceFormatted,
              roiPct: exactRoi,
              periodText,
              chatId
            });
            try {
              const res = await sendTelegramMessage(botToken, chatId, msg.html, {
                reply_markup: msg.reply_markup,
                reply_to_message_id: msg.reply_to_message_id
              });
              if (res.ok || res.skipped) {
                if (tp.level === 1) sig.tp1AlertSent = true;
                if (tp.level === 2) sig.tp2AlertSent = true;
              }
            } catch (err) {
              console.error(`[Telegram] TP${tp.level} alert failed for ${sig.pair}: ${err.message}`);
            }
          }

          await sendFcmMulticastAlert(fcmContext, {
            title: `🎯 TP${tp.level} HIT: ${sig.pair} (+${Math.abs(exactRoi).toFixed(1)}% ROI)`,
            body: `${sig.direction} ${sig.leverageNum}x hit $${tp.priceFormatted} in ${periodText}`,
            type: 'tp',
            tag: `acsb-tp-${sig.id}-${tp.level}`,
            url: buildAppSignalDeepLink(sig.id, 'signals')
          });

          await sleep(300);
        }
      }
    };

    for (const c of postSignalCandles) {
      await evaluateHighLow(c.high, c.low, c.closeTime || c.openTime + 60_000);
      if (sig.stoppedOut || sig.highestTpHit >= 8) break;
    }

    if (!sig.stoppedOut && sig.highestTpHit < 8 && Number.isFinite(livePrice) && livePrice > 0) {
      await evaluateHighLow(livePrice, livePrice, nowMs);
    }

    sig.highestPriceSinceSignal = nextHigh;
    sig.lowestPriceSinceSignal = nextLow;
    sig.lastCheckedAtMs = nowMs;

    if (sig.stoppedOut || sig.highestTpHit >= 8) {
      newlyClosed.push(sig);
    } else {
      stillActive.push(sig);
    }
  }

  state.activeSignals = stillActive;
  // Append-only: never truncate historical closedSignals
  state.closedSignals = [...newlyClosed, ...state.closedSignals];
  for (const closedSig of newlyClosed) {
    await appendPermanentTrade(
      { ...closedSig, isClosedHistory: true },
      closedSig.stoppedOut ? 'TRADE_SL_CLOSED' : 'TRADE_TP_CLOSED'
    );
  }
  return { tpHitsCount, slHitsCount, closedCount: newlyClosed.length };
}

// ---------------------------------------------------------------------------
// Single Complete Scan Entrypoint
// ---------------------------------------------------------------------------

async function runBot() {
  const startedAt = Date.now();
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = normalizeTelegramChatId(process.env.TELEGRAM_CHAT_ID || '');

  console.log(`[ACSB Bot] Starting single scan at ${new Date(startedAt).toISOString()}`);

  const supabase = initOptionalSupabase();
  const state = await loadState();
  const [livePrices, fcmContext] = await Promise.all([
    fetchLivePricesMap(CONFIGURED_USDT_PAIRS),
    loadFcmTokensContext()
  ]);
  const availablePairs = CONFIGURED_USDT_PAIRS.filter((sym) => Number.isFinite(livePrices[sym]) && livePrices[sym] > 0);

  if (availablePairs.length === 0) {
    throw new Error('Critical error: Unable to fetch live USDT pair prices from Binance public API.');
  }

  console.log(`[ACSB Bot] Fetched live Binance prices for ${availablePairs.length}/${CONFIGURED_USDT_PAIRS.length} configured pairs.`);

  // 1. Evaluate active signals for TP1-TP8 and Stop Loss hits
  const monitorStats = await evaluateActiveSignals(state, livePrices, botToken, chatId, fcmContext, startedAt);

  state.activeSignals = state.activeSignals
    .filter((s) => (s.score || 0) >= STRICT_SCORE_THRESHOLD || (s.highestTpHit || 0) > 0)
    .sort((a, b) => {
      const scoreDiff = (b.score || 0) - (a.score || 0);
      if (scoreDiff !== 0) return scoreDiff;
      return (b.createdAtMs || 0) - (a.createdAtMs || 0);
    });
  if (MAX_ACTIVE_SIGNALS > 0) {
    state.activeSignals = state.activeSignals.slice(0, MAX_ACTIVE_SIGNALS);
  }

  // 2. Scan configured pairs strictly across 1H and 4H timeframes (zero noisy 1m/5m/15m generation)
  const activeSymbols = new Set(state.activeSignals.map((s) => s.symbol));
  const recentlyClosedMap = new Map();
  const signalCooldownMap = new Map(); // symbol_timeframe_direction -> latest timestamp ms
  for (const active of state.activeSignals) {
    const key = getSignalCooldownKey(active.symbol, active.timeframe || '1H', active.direction);
    const ts = Number(active.createdAtMs || 0);
    if (ts > (signalCooldownMap.get(key) || 0)) signalCooldownMap.set(key, ts);
  }
  for (const closed of state.closedSignals) {
    const closedAt = closed.stoppedOutAtMs || closed.lastCheckedAtMs || closed.createdAtMs;
    const prev = recentlyClosedMap.get(closed.symbol) || 0;
    if (closedAt > prev) recentlyClosedMap.set(closed.symbol, closedAt);
    const key = getSignalCooldownKey(closed.symbol, closed.timeframe || '1H', closed.direction);
    const ts = Math.max(Number(closed.createdAtMs || 0), Number(closedAt || 0));
    if (ts > (signalCooldownMap.get(key) || 0)) signalCooldownMap.set(key, ts);
  }

  let scannedCount = 0;
  let newSignalsCount = 0;
  const topCandidates = [];
  const verifiedSetups = [];

  // BTC/USDT Higher-Timeframe Macro Trend Guard (Check BTC 1H EMA50 & RSI14 first)
  let btcMacro = {
    btcClose: 0,
    btcEma50: 0,
    btcRsi14: 50,
    blockAltcoinLongs: false,
    blockAltcoinShorts: false,
    biasLabel: 'Neutral'
  };
  try {
    const [btck1h, btck4h] = await Promise.all([
      fetchKlines('BTCUSDT', '1h', { limit: 250 }),
      fetchKlines('BTCUSDT', '4h', { limit: 220 })
    ]);
    btcMacro = evaluateBtcMacroFilter(btck1h, btck4h, startedAt);
    console.log(
      `[BTC Macro Filter] 1H Close=$${btcMacro.btcClose.toFixed(2)} | EMA50=$${btcMacro.btcEma50.toFixed(2)} | RSI(14)=${btcMacro.btcRsi14.toFixed(1)} | ${btcMacro.biasLabel}`
    );
  } catch (err) {
    console.warn(`[BTC Macro Filter] Fallback neutral (BTC klines unavailable: ${err.message})`);
  }

  for (const symbol of availablePairs) {
    const livePrice = livePrices[symbol];
    try {
      const [k1h, k4h] = await Promise.all([
        fetchKlines(symbol, '1h', { limit: 250 }),
        fetchKlines(symbol, '4h', { limit: 220 })
      ]);
      scannedCount++;

      const analysis = analyzeMultiTimeframe(symbol, k1h, k4h, livePrice, btcMacro, startedAt);
      topCandidates.push({
        symbol: analysis.symbol,
        direction: analysis.direction,
        score: analysis.score,
        confluence: `${analysis.confluenceConditionsMet}/5`
      });

      if (analysis.btcBlocked) {
        console.log(`[BTC Guard] Blocked altcoin ${symbol} ${analysis.direction}: ${btcMacro.biasLabel}`);
        continue;
      }

      if (analysis.score < STRICT_SCORE_THRESHOLD || !analysis.isVerifiedInstitutional) {
        continue;
      }
      if (activeSymbols.has(symbol)) continue;

      const lastClosedAt = recentlyClosedMap.get(symbol) || 0;
      if (startedAt - lastClosedAt < COOLDOWN_AFTER_CLOSE_MS) continue;

      verifiedSetups.push(analysis);
    } catch (err) {
      console.warn(`[ACSB Bot] Skipping ${symbol}: ${err.message}`);
    }
  }

  // Rank qualifying 85%+ institutional setups and cap simultaneous active signals at MAX_ACTIVE_SIGNALS (50)
  verifiedSetups.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.confluenceConditionsMet !== a.confluenceConditionsMet) {
      return b.confluenceConditionsMet - a.confluenceConditionsMet;
    }
    return b.volumeRatio - a.volumeRatio;
  });

  const remainingSlots = MAX_ACTIVE_SIGNALS > 0
    ? Math.max(0, MAX_ACTIVE_SIGNALS - state.activeSignals.length)
    : verifiedSetups.length;
  const selectedSetups = verifiedSetups.slice(0, remainingSlots);

  for (const analysis of selectedSetups) {
    const newSig = createSignalFromAnalysis(analysis, startedAt);
    if (!newSig) continue;

    // Strict 60-minute deduplication by symbol + timeframe + direction (local state + Supabase)
    const cooldownKey = getSignalCooldownKey(newSig.symbol, newSig.timeframe || '1H', newSig.direction);
    const lastKeyTs = signalCooldownMap.get(cooldownKey) || 0;
    if (activeSymbols.has(newSig.symbol) || (lastKeyTs > 0 && startedAt - lastKeyTs < SIGNAL_COOLDOWN_MS)) {
      console.log(`[ACSB Bot] DEDUP SKIPPED ${newSig.pair} ${newSig.timeframe} ${newSig.direction}: active or within 60m cooldown.`);
      continue;
    }
    const dbDup = await hasSupabaseDuplicate(supabase, newSig.symbol, newSig.timeframe || '1H', newSig.direction, startedAt);
    if (dbDup.blocked) {
      console.log(`[ACSB Bot] DB DEDUP SKIPPED ${newSig.pair} ${newSig.timeframe} ${newSig.direction}: ${dbDup.reason}`);
      continue;
    }

    // Reserve cooldown & persist to Supabase BEFORE sending Telegram so DB matches Telegram
    signalCooldownMap.set(cooldownKey, startedAt);
    if (supabase) {
      const preSave = await upsertSignalToSupabase(supabase, newSig, startedAt);
      if (!preSave.ok) {
        console.error(`[ACSB Bot] Skipping Telegram for ${newSig.pair} because Supabase save failed.`);
        continue;
      }
    }

    const msg = formatTelegramNewSignalHtml(newSig);

    if (!newSig.newAlertSent && !newSig.entryTelegramSent) {
      try {
        const res = await sendTelegramMessage(botToken, chatId, msg.html, {
          reply_markup: msg.reply_markup
        });
        if (res.ok) {
          newSig.newAlertSent = true;
          newSig.entryTelegramSent = true;
          newSig.telegramMessageId = res.messageId ?? null;
          if (supabase) {
            await upsertSignalToSupabase(supabase, newSig, Date.now());
          }
        }
      } catch (err) {
        console.error(`[Telegram] Failed sending signal ${newSig.pair}: ${err.message}`);
      }
    }

    await sendFcmMulticastAlert(fcmContext, {
      title: `🚀 NEW SIGNAL: ${newSig.pair} (${newSig.direction} ${newSig.leverageNum}x)`,
      body: `Entry: ${newSig.entryRange} | TP1: $${newSig.targets[0]?.priceFormatted || 'N/A'} | SL: $${newSig.stopLossFormatted} | Score: ${newSig.score}%`,
      type: 'signal',
      tag: `acsb-signal-${newSig.id}`,
      url: buildAppSignalDeepLink(newSig.id, 'signals')
    });

    state.activeSignals.unshift(newSig);
    activeSymbols.add(newSig.symbol);
    await appendPermanentSignal(newSig, 'SIGNAL_GENERATED');
    await appendPermanentTrade({ ...newSig, isClosedHistory: false }, 'TRADE_OPENED');
    newSignalsCount++;
    console.log(
      `[ACSB Bot] Signal found & processed: ${newSig.pair} ${newSig.direction} (${newSig.score}%) | Entry ${newSig.entryRange} | SL $${newSig.stopLossFormatted} | R:R ${newSig.riskReward}`
    );
    await sleep(300);
  }

  if (newSignalsCount === 0) {
    console.log(
      MAX_ACTIVE_SIGNALS > 0 && remainingSlots === 0
        ? `Active signal cap reached (${state.activeSignals.length}/${MAX_ACTIVE_SIGNALS}) — no new signals added`
        : 'No 85%+ 1H/4H institutional setups found in this scan'
    );
  }

  topCandidates.sort((a, b) => b.score - a.score);
  state.lastRunAt = new Date(startedAt).toISOString();
  state.lastScanSummary = {
    scannedPairs: scannedCount,
    activeSignalsCount: state.activeSignals.length,
    maxActiveSignalsCap: MAX_ACTIVE_SIGNALS,
    newSignalsGenerated: newSignalsCount,
    tpHitsThisRun: monitorStats.tpHitsCount,
    slHitsThisRun: monitorStats.slHitsCount,
    btcMacroFilter: btcMacro,
    topScores: topCandidates.slice(0, 5)
  };

  await saveState(state);
  console.log(
    `[ACSB Bot] Scan finished in ${Date.now() - startedAt}ms. Scanned=${scannedCount}, NewSignals=${newSignalsCount}, TPHits=${monitorStats.tpHitsCount}, SLHits=${monitorStats.slHitsCount}`
  );
}

runBot()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('[ACSB Bot] Critical error:', err);
    process.exit(1);
  });
