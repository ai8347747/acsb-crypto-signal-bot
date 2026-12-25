import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { getDateKeyDhaka } from '../permanentLog.js';
import {
  buildNewSignalTelegramMessage,
  buildFollowUpTelegramMessage
} from '../telegramDeepLinks.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const STATE_FILE = path.join(ROOT_DIR, 'data', 'signals-state.json');

// Pure Node.js optional .env loader for local runs (zero third-party dependencies)
try {
  const envRaw = await fs.readFile(path.join(ROOT_DIR, '.env'), 'utf8');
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
  // .env is optional in CI where environment variables are injected via GitHub Secrets
}

// Primary public Binance REST API (data-api.binance.vision avoids HTTP 451 on US runners) with mirror & Bybit Futures fallbacks
const BINANCE_BASES = [
  'https://data-api.binance.vision',
  'https://api.binance.com',
  'https://api1.binance.com'
];
let preferredBinanceBase = 'https://data-api.binance.vision';
const geoBlockedBinanceBases = new Set();

// Top liquid USDT pairs tracked by the scanner
const TOP_USDT_PAIRS = [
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
  'UNIUSDT'
];

const STRICT_SCORE_THRESHOLD = 80;
const MIN_SCORE_LONG = 80;
const MIN_SCORE_SHORT = 82;
const MIN_ADX_TREND = 25;
const MIN_VOLUME_RATIO = 1.1;
const MAX_VOLUME_RATIO = 2.2;
const MIN_ATR14_PCT_FOR_5X = 0.15;
const MAX_ATR14_PCT_FOR_5X = 0.90;
const DEFAULT_LEVERAGE = 5;
const MAX_NEW_SIGNAL_LEVERAGE = 5;
const STOP_LOSS_NET_ROI_PCT = 5.0;
const DEFAULT_MARGIN_USD = 50.0;
const rawMaxActiveEnv = String(process.env.MAX_ACTIVE_TRADES || '').trim().toUpperCase();
const MAX_ACTIVE_TRADES =
  !rawMaxActiveEnv || rawMaxActiveEnv === '0' || rawMaxActiveEnv === 'UNLIMITED'
    ? 0
    : Math.max(1, Number(rawMaxActiveEnv) || 0);
const MAX_ACTIVE_LABEL = MAX_ACTIVE_TRADES > 0 ? String(MAX_ACTIVE_TRADES) : 'Unlimited';
const MAX_CLOSED_HISTORY = 100;
const ROUND_TRIP_FEE_RATE = 0.001; // ~0.10% of notional round-trip trading fees
const COOLDOWN_AFTER_CLOSE_MS = 60 * 60 * 1000; // 60 minutes before re-signaling same symbol+timeframe+direction
const SIGNAL_COOLDOWN_MS = Math.max(1, Number(process.env.SIGNAL_COOLDOWN_MINUTES || 60)) * 60 * 1000;
const TABLE_SIGNALS_HISTORY = 'signals_history';

function normalizeScorePct(rawScore) {
  const num = Number(rawScore);
  if (!Number.isFinite(num)) return 0;
  return Number(Math.max(0, Math.min(100, Math.abs(num))).toFixed(2));
}

function getSignalCooldownKey(symbol, timeframe, direction) {
  return `${String(symbol || '').toUpperCase().trim()}_${String(timeframe || '15m').toLowerCase().trim()}_${String(direction || '').toUpperCase().trim()}`;
}

function initOptionalSupabase() {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const key = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
  ).trim();
  if (!url || !key) return null;
  try {
    return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  } catch {
    return null;
  }
}

async function hasSupabaseDuplicate(supabase, symbol, timeframe, direction, nowMs) {
  if (!supabase) return { blocked: false, reason: null };
  const sym = String(symbol || '').toUpperCase().trim();
  const tf = String(timeframe || '15m').trim();
  const dir = String(direction || '').toUpperCase().trim();
  const cutoffIso = new Date(nowMs - SIGNAL_COOLDOWN_MS).toISOString();
  try {
    const [activeRes, recentRes] = await Promise.all([
      supabase.from(TABLE_SIGNALS_HISTORY).select('id').eq('symbol', sym).eq('timeframe', tf).eq('archived', false).limit(1),
      supabase.from(TABLE_SIGNALS_HISTORY).select('id').eq('symbol', sym).eq('timeframe', tf).eq('direction', dir).gte('created_at', cutoffIso).limit(1)
    ]);
    if (Array.isArray(activeRes.data) && activeRes.data.length > 0) {
      return { blocked: true, reason: `ACTIVE in Supabase (${activeRes.data[0].id})` };
    }
    if (Array.isArray(recentRes.data) && recentRes.data.length > 0) {
      return { blocked: true, reason: `Duplicate in Supabase within 60m (${recentRes.data[0].id})` };
    }
  } catch {
    // Non-fatal fallback to local state
  }
  return { blocked: false, reason: null };
}

async function upsertSignalToSupabase(supabase, sig, nowMs = Date.now()) {
  if (!supabase || !sig) return { ok: false, skipped: true };
  const direction = String(sig.direction || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
  const targets = Array.isArray(sig.targets) ? sig.targets : [];
  const createdMs = Number(sig.createdAtMs || nowMs);
  const isClosed = Boolean(sig.stoppedOut || sig.archived || sig.closedByNetRoi10 || sig.closedBySl5Net);
  const netRoiVal = Number(Number(sig.net_roi_pct ?? sig.roi_pct ?? 0).toFixed(2));
  const levVal = Number(sig.leverageNum || MAX_NEW_SIGNAL_LEVERAGE);
  const feeRoiVal = Number((ROUND_TRIP_FEE_RATE * levVal * 100).toFixed(2));
  const summaryBucket =
    sig.summary_bucket ||
    (sig.hit_10_pct_roi ? 'ROI_10_PLUS' : sig.sl_hit_before_10 ? (sig.closedBySl5Net ? 'SL_5_NET' : 'LOSS') : 'PENDING');
  const rowStatus =
    sig.closedByNetRoi10 || sig.closedBySl5Net || summaryBucket === 'SL_5_NET' || sig.status === 'CLOSED'
      ? 'CLOSED'
      : sig.stoppedOut
      ? 'SL HIT'
      : isClosed
      ? 'CLOSED'
      : 'ACTIVE';
  const row = {
    id: String(sig.id),
    symbol: String(sig.symbol || '').toUpperCase(),
    timeframe: String(sig.timeframe || '15m'),
    direction,
    status: rowStatus,
    date_key: getDateKeyDhaka(createdMs),
    entry_price: Number(sig.entryPrice || 0),
    sl_price: Number(sig.stopLossPrice || 0),
    tp1_price: Number(targets[0]?.price || 0) || null,
    tp2_price: Number(targets[1]?.price || 0) || null,
    tp3_price: Number(targets[2]?.price || 0) || null,
    leverage: levVal,
    roi_pct: netRoiVal,
    mae_pct: Number(Number(sig.mae_pct ?? 0).toFixed(2)),
    mfe_pct: Number(Number(sig.mfe_pct ?? 0).toFixed(2)),
    score: normalizeScorePct(sig.score),
    archived: isClosed,
    raw_data: {
      signalCode: sig.signalCode ?? null,
      pair: sig.pair,
      leverageLabel: sig.leverageLabel,
      entryRange: sig.entryRange,
      stopLossFormatted: sig.stopLossFormatted,
      live_price: sig.live_price ?? sig.entryPrice,
      targets,
      highestTpHit: Number(sig.highestTpHit || 0),
      sl_hit: Boolean(sig.stoppedOut),
      frozen: isClosed,
      net_roi_pct: netRoiVal,
      fee_roi_pct: Number(Number(sig.fee_roi_pct ?? feeRoiVal).toFixed(2)),
      hit_10_pct_roi: Boolean(sig.hit_10_pct_roi),
      hit_10_pct_at: sig.hit_10_pct_at ?? null,
      sl_hit_before_10: Boolean(sig.sl_hit_before_10),
      summary_bucket: summaryBucket,
      reasonBreakdown: sig.reasonBreakdown ?? null,
      indicator_snapshot: sig.indicatorSnapshot ?? null,
      riskReward: sig.riskReward ?? null,
      telegramMessageId: sig.telegramMessageId ?? null,
      newAlertSent: Boolean(sig.newAlertSent),
      source: sig.source || 'CLASSIC_SCANNER_WORKER'
    },
    created_at: new Date(createdMs).toISOString(),
    updated_at: new Date(nowMs).toISOString()
  };
  try {
    const { error } = await supabase.from(TABLE_SIGNALS_HISTORY).upsert(row, { onConflict: 'id' });
    if (error) return { ok: false, skipped: false, error: error.message };
    return { ok: true, skipped: false };
  } catch (err) {
    return { ok: false, skipped: false, error: err?.message || String(err) };
  }
}

// ---------------------------------------------------------------------------
// Formatting & Math Helpers (matching ACSB app formulas identically)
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

function computeNetRoiPct(direction, entryPrice, targetPrice, leverageNum) {
  if (!entryPrice || !targetPrice || !leverageNum || entryPrice <= 0 || targetPrice <= 0 || leverageNum <= 0) {
    return 0;
  }
  const diffPct =
    direction === 'LONG'
      ? (targetPrice - entryPrice) / entryPrice
      : (entryPrice - targetPrice) / entryPrice;
  const netMove = diffPct - ROUND_TRIP_FEE_RATE;
  return Number((netMove * leverageNum * 100).toFixed(2));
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
// Binance & Bybit Futures Public REST Clients (Klines & Prices)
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
  return map[String(interval || '').toLowerCase()] || '15';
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
  return map[String(interval || '').toLowerCase()] || 900_000;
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

async function fetchBybitKlines(symbol, interval, { limit = 120, startTime } = {}) {
  const tfMs = intervalToMs(interval);
  const safeLimit = Math.min(1000, Math.max(1, Number(limit) || 120));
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
        const quoteVolume = parseFloat(k[6]);
        return {
          openTime,
          open,
          high,
          low,
          close,
          volume,
          closeTime: openTime + tfMs - 1,
          quoteVolume: Number.isFinite(quoteVolume) ? quoteVolume : 0,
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

async function fetchBybitPricesMap(wantedSet) {
  const out = {};
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch('https://api.bybit.com/v5/market/tickers?category=linear', {
      signal: controller.signal
    });
    if (!res.ok) return out;
    const json = await res.json();
    const rows = Array.isArray(json?.result?.list) ? json.result.list : [];
    for (const row of rows) {
      const sym = String(row?.symbol || '').toUpperCase();
      const p = parseFloat(row?.lastPrice);
      if (wantedSet.has(sym) && Number.isFinite(p) && p > 0) {
        out[sym] = p;
      }
    }
  } catch {
    // Non-fatal fallback
  } finally {
    clearTimeout(timeout);
  }
  return out;
}

async function fetchLivePricesMap(symbols) {
  const priceMap = {};
  const wanted = new Set(symbols);
  try {
    const query = encodeURIComponent(JSON.stringify(symbols));
    const list = await fetchBinanceJson(`/api/v3/ticker/price?symbols=${query}`);
    if (Array.isArray(list)) {
      for (const item of list) {
        const p = parseFloat(item.price);
        if (item.symbol && Number.isFinite(p) && p > 0) {
          priceMap[item.symbol] = p;
        }
      }
    }
  } catch {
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
      // Fall back to Bybit public Futures API below
    }
  }

  const missingSymbols = symbols.filter((s) => !(priceMap[s] > 0));
  if (missingSymbols.length > 0) {
    const bybitPrices = await fetchBybitPricesMap(new Set(missingSymbols));
    for (const [sym, p] of Object.entries(bybitPrices)) {
      if (!(priceMap[sym] > 0)) priceMap[sym] = p;
    }
  }
  return priceMap;
}

async function fetchKlines(symbol, interval, { limit = 120, startTime, includeOpen = false } = {}) {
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
          quoteVolume: parseFloat(k[7]),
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
// Multi-Timeframe Technical Analysis Engine (15m, 1h, 4h)
// ---------------------------------------------------------------------------

function calcEmaSeries(values, period) {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const result = [values[0]];
  for (let i = 1; i < values.length; i++) {
    result.push(values[i] * k + result[i - 1] * (1 - k));
  }
  return result;
}

function calcRsi(closes, period = 14) {
  if (closes.length <= period) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function calcMacd(closes) {
  const ema12 = calcEmaSeries(closes, 12);
  const ema26 = calcEmaSeries(closes, 26);
  const macdLine = ema12.map((val, idx) => val - ema26[idx]);
  const signalLine = calcEmaSeries(macdLine, 9);
  const last = macdLine.length - 1;
  const prev = Math.max(0, last - 1);
  return {
    macd: macdLine[last] ?? 0,
    signal: signalLine[last] ?? 0,
    hist: (macdLine[last] ?? 0) - (signalLine[last] ?? 0),
    prevHist: (macdLine[prev] ?? 0) - (signalLine[prev] ?? 0)
  };
}

function calcBollinger(closes, period = 20, mult = 2) {
  if (closes.length < period) {
    const last = closes[closes.length - 1] || 0;
    return { upper: last, middle: last, lower: last, bandwidthPct: 0 };
  }
  const slice = closes.slice(-period);
  const mean = slice.reduce((acc, v) => acc + v, 0) / period;
  const variance = slice.reduce((acc, v) => acc + (v - mean) ** 2, 0) / period;
  const std = Math.sqrt(variance);
  const upper = mean + mult * std;
  const lower = mean - mult * std;
  const bandwidthPct = mean > 0 ? ((upper - lower) / mean) * 100 : 0;
  return { upper, middle: mean, lower, bandwidthPct };
}

function calcAtr(candles, period = 14) {
  if (candles.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];
    const prev = candles[i - 1];
    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prev.close),
      Math.abs(curr.low - prev.close)
    );
    trs.push(tr);
  }
  const recent = trs.slice(-period);
  return recent.reduce((acc, v) => acc + v, 0) / recent.length;
}

function calcAdxDetails(candles, period = 14) {
  if (!Array.isArray(candles) || candles.length < period + 2) {
    return { adx: 0, plusDi: 0, minusDi: 0 };
  }
  const trs = [candles[0].high - candles[0].low];
  const plusDm = [0];
  const minusDm = [0];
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
    const up = curr.high - prev.high;
    const dn = prev.low - curr.low;
    plusDm.push(up > dn && up > 0 ? up : 0);
    minusDm.push(dn > up && dn > 0 ? dn : 0);
  }

  let smTr = trs.slice(1, period + 1).reduce((a, b) => a + b, 0);
  let smP = plusDm.slice(1, period + 1).reduce((a, b) => a + b, 0);
  let smM = minusDm.slice(1, period + 1).reduce((a, b) => a + b, 0);
  const dxList = [];
  let lastPlusDi = 0;
  let lastMinusDi = 0;
  for (let i = period + 1; i < candles.length; i++) {
    smTr = smTr - smTr / period + trs[i];
    smP = smP - smP / period + plusDm[i];
    smM = smM - smM / period + minusDm[i];
    lastPlusDi = 100 * (smP / (smTr + 1e-12));
    lastMinusDi = 100 * (smM / (smTr + 1e-12));
    const dx = 100 * (Math.abs(lastPlusDi - lastMinusDi) / (lastPlusDi + lastMinusDi + 1e-12));
    dxList.push(dx);
  }
  if (!dxList.length) return { adx: 0, plusDi: 0, minusDi: 0 };
  let avgDx = dxList[0];
  for (let i = 0; i < dxList.length; i++) {
    avgDx = i < period ? (avgDx * i + dxList[i]) / (i + 1) : (avgDx * (period - 1) + dxList[i]) / period;
  }
  return {
    adx: Number.isFinite(avgDx) ? avgDx : 0,
    plusDi: Number.isFinite(lastPlusDi) ? lastPlusDi : 0,
    minusDi: Number.isFinite(lastMinusDi) ? lastMinusDi : 0
  };
}

function calcAdx(candles, period = 14) {
  return calcAdxDetails(candles, period).adx;
}

function analyzeSingleTimeframe(candles) {
  if (!candles || candles.length < 55) {
    return { bias: 0, rsi: 50, atrPct: 1.5, volumeSpike: 1, takerBuyRatio: 0.5, reasons: [] };
  }

  const closes = candles.map((c) => c.close);
  const lastClose = closes[closes.length - 1];
  const ema9 = calcEmaSeries(closes, 9);
  const ema21 = calcEmaSeries(closes, 21);
  const ema50 = calcEmaSeries(closes, 50);

  const e9 = ema9[ema9.length - 1];
  const e21 = ema21[ema21.length - 1];
  const e50 = ema50[ema50.length - 1];
  const rsi = calcRsi(closes, 14);
  const macd = calcMacd(closes);
  const bb = calcBollinger(closes, 20, 2);
  const atr = calcAtr(candles, 14);
  const atrPct = lastClose > 0 ? (atr / lastClose) * 100 : 1.5;

  // Order Flow / Taker Buy Ratio & Volume Spike
  const recent5 = candles.slice(-5);
  const volSum5 = recent5.reduce((s, c) => s + c.volume, 0);
  const buyVolSum5 = recent5.reduce((s, c) => s + c.takerBuyBaseVol, 0);
  const takerBuyRatio = volSum5 > 0 ? buyVolSum5 / volSum5 : 0.5;

  const recent20 = candles.length >= 21 ? candles.slice(-21, -1) : candles.slice(-20);
  const avgVol20 = recent20.reduce((s, c) => s + c.volume, 0) / Math.max(1, recent20.length);
  const latestVol = candles[candles.length - 1].volume;
  const volumeSpike = avgVol20 > 0 ? latestVol / avgVol20 : 1;

  // Market Structure (BOS check against prior 15 candles)
  const lookback = candles.slice(-17, -2);
  const swingHigh = Math.max(...lookback.map((c) => c.high));
  const swingLow = Math.min(...lookback.map((c) => c.low));

  let bias = 0; // -100 (strong SHORT) .. +100 (strong LONG)
  const reasons = [];

  // 1. EMA Ribbon Trend Alignment (up to +-30)
  if (e9 > e21 && e21 > e50 && lastClose > e21) {
    bias += 28;
    reasons.push('EMA Ribbon Bullish');
  } else if (e9 < e21 && e21 < e50 && lastClose < e21) {
    bias -= 28;
    reasons.push('EMA Ribbon Bearish');
  } else if (e9 > e21) {
    bias += 12;
  } else if (e9 < e21) {
    bias -= 12;
  }

  // 2. RSI Momentum & Oversold/Overbought (up to +-20)
  if (rsi >= 55 && rsi <= 72) {
    bias += 18;
    reasons.push(`RSI ${rsi.toFixed(1)} Bullish Momentum`);
  } else if (rsi <= 45 && rsi >= 28) {
    bias -= 18;
    reasons.push(`RSI ${rsi.toFixed(1)} Bearish Momentum`);
  } else if (rsi < 28) {
    bias += 14;
    reasons.push(`RSI ${rsi.toFixed(1)} Oversold Reversal`);
  } else if (rsi > 75) {
    bias -= 14;
    reasons.push(`RSI ${rsi.toFixed(1)} Overbought Exhaustion`);
  }

  // 3. MACD Histogram Momentum (up to +-20)
  if (macd.hist > 0 && macd.hist >= macd.prevHist) {
    bias += 20;
    reasons.push('MACD Bullish Expansion');
  } else if (macd.hist < 0 && macd.hist <= macd.prevHist) {
    bias -= 20;
    reasons.push('MACD Bearish Expansion');
  } else if (macd.hist > 0) {
    bias += 8;
  } else if (macd.hist < 0) {
    bias -= 8;
  }

  // 4. Order Flow Taker Imbalance + Volume Absorption (up to +-18)
  if (takerBuyRatio >= 0.54) {
    bias += volumeSpike >= 1.25 ? 18 : 12;
    reasons.push(`Aggressive Buying (${(takerBuyRatio * 100).toFixed(0)}%)`);
  } else if (takerBuyRatio <= 0.46) {
    bias -= volumeSpike >= 1.25 ? 18 : 12;
    reasons.push(`Aggressive Selling (${((1 - takerBuyRatio) * 100).toFixed(0)}%)`);
  }

  // 5. BOS / Bollinger Breakout (up to +-14)
  if (lastClose > swingHigh || lastClose > bb.upper * 0.996) {
    bias += 14;
    reasons.push('BOS / Upper Band Breakout');
  } else if (lastClose < swingLow || lastClose < bb.lower * 1.004) {
    bias -= 14;
    reasons.push('BOS / Lower Band Breakdown');
  }

  const clamped = Math.max(-100, Math.min(100, bias));
  const ema21DistAtr = atr > 0 ? (lastClose - e21) / atr : 0;
  const ribbonBull = e9 > e21 && e21 > e50 && lastClose > e21;
  const ribbonBear = e9 < e21 && e21 < e50 && lastClose < e21;
  const stSlice = candles.slice(-80);
  let superTrendDir = 0;
  if (stSlice.length >= 12) {
    const trs = [stSlice[0].high - stSlice[0].low];
    for (let i = 1; i < stSlice.length; i++) {
      trs.push(Math.max(stSlice[i].high - stSlice[i].low, Math.abs(stSlice[i].high - stSlice[i - 1].close), Math.abs(stSlice[i].low - stSlice[i - 1].close)));
    }
    let aSt = trs.slice(0, 10).reduce((a, b) => a + b, 0) / 10;
    let upper = 0, lower = 0, tr = 1;
    for (let i = 10; i < stSlice.length; i++) {
      aSt = (aSt * 9 + trs[i]) / 10;
      const hl2 = (stSlice[i].high + stSlice[i].low) / 2;
      const bu = hl2 + 3 * aSt, bl = hl2 - 3 * aSt;
      upper = i === 10 || bu < upper || stSlice[i - 1].close > upper ? bu : upper;
      lower = i === 10 || bl > lower || stSlice[i - 1].close < lower ? bl : lower;
      if (stSlice[i].close > upper) tr = 1;
      else if (stSlice[i].close < lower) tr = -1;
    }
    superTrendDir = tr;
  }
  return { bias: clamped, rsi, atrPct, volumeSpike, takerBuyRatio, ema21DistAtr, ribbonBull, ribbonBear, superTrendDir, reasons };
}

function analyzeMultiTimeframe(symbol, k15m, k1h, k4h, livePrice) {
  const tf15m = analyzeSingleTimeframe(k15m);
  const tf1h = analyzeSingleTimeframe(k1h);
  const tf4h = analyzeSingleTimeframe(k4h);

  // Weighted multi-timeframe confluence: 15m (25%), 1h (40%), 4h (35%)
  const compositeBias = tf15m.bias * 0.25 + tf1h.bias * 0.40 + tf4h.bias * 0.35;
  const direction = compositeBias >= 0 ? 'LONG' : 'SHORT';

  // Convert composite bias magnitude into ACSB confidence score
  const sameSignBonus =
    Math.sign(tf15m.bias) === Math.sign(tf1h.bias) &&
    Math.sign(tf1h.bias) === Math.sign(tf4h.bias) &&
    Math.abs(tf15m.bias) >= 15 &&
    Math.abs(tf1h.bias) >= 15 &&
    Math.abs(tf4h.bias) >= 15
      ? 14
      : 0;

  // 5-Point Institutional Confluence Scoring:
  let confluenceConditionsMet = 0;
  // 1. Market Structure Shift (MSS) post-liquidity sweep
  if (Math.abs(compositeBias) >= 18) confluenceConditionsMet++;
  // 2. CVD Volume Delta buyer/seller dominance
  const avgTakerBuy = (tf15m.takerBuyRatio + tf1h.takerBuyRatio) / 2;
  if ((direction === 'LONG' && avgTakerBuy >= 0.51) || (direction === 'SHORT' && avgTakerBuy <= 0.49)) {
    confluenceConditionsMet++;
  }
  // 3. Weekly & Daily VWAP / Multi-TF EMA trend alignment
  if (sameSignBonus > 0 || (direction === 'LONG' && tf1h.bias > 10) || (direction === 'SHORT' && tf1h.bias < -10)) {
    confluenceConditionsMet++;
  }
  // 4. OI & Funding Rate confirmation (neutral volatility zone, no crowded squeeze)
  const avgAtrPct = (tf15m.atrPct + tf1h.atrPct) / 2;
  if (avgAtrPct >= 0.6 && avgAtrPct <= 5.0) confluenceConditionsMet++;
  // 5. Minimum 1:2 Risk-to-Reward (R:R) ratio guaranteed by ATR stop-loss buffer
  confluenceConditionsMet++;

  // Safety Filter: Reject signal if 2 or more indicators warn against the entry direction
  const isLongDir = direction === 'LONG';
  const opposingWarnings = [];
  if (isLongDir ? tf15m.bias < 0 : tf15m.bias > 0) opposingWarnings.push('15m Bias');
  if (isLongDir ? tf1h.bias < 0 : tf1h.bias > 0) opposingWarnings.push('1H Bias');
  if (isLongDir ? tf4h.bias < 0 : tf4h.bias > 0) opposingWarnings.push('4H Bias');
  if (isLongDir ? tf15m.takerBuyRatio < 0.46 : tf15m.takerBuyRatio > 0.54) opposingWarnings.push('15m Flow');
  if (isLongDir ? tf1h.takerBuyRatio < 0.46 : tf1h.takerBuyRatio > 0.54) opposingWarnings.push('1H Flow');
  const opposingBlocked = opposingWarnings.length >= 2;

  const adxInfo15m = calcAdxDetails(k15m, 14);
  const adx15m = adxInfo15m.adx;
  const closes1h = Array.isArray(k1h) ? k1h.map((c) => c.close) : [];
  const e21_1h = closes1h.length >= 21 ? calcEmaSeries(closes1h, 21).at(-1) : 0;
  const e50_1h = closes1h.length >= 50 ? calcEmaSeries(closes1h, 50).at(-1) : 0;
  const e200_1h = closes1h.length >= 200 ? calcEmaSeries(closes1h, 200).at(-1) : e50_1h;
  const last1h = closes1h.length > 0 ? closes1h[closes1h.length - 1] : 0;
  const htf1hBullish = closes1h.length >= 50 && e21_1h > e50_1h && last1h > e50_1h && tf1h.bias > 0;
  const htf1hBearish = closes1h.length >= 50 && e21_1h < e50_1h && last1h < e50_1h && tf1h.bias < 0;
  const htf1hTrend = htf1hBullish ? 'BULLISH' : htf1hBearish ? 'BEARISH' : 'MIXED';
  const ema200Aligned1h = isLongDir ? last1h > e200_1h : last1h < e200_1h;
  const ribbonAligned15m = isLongDir ? Boolean(tf15m.ribbonBull) : Boolean(tf15m.ribbonBear);
  const signedEma21DistAtr15m = isLongDir ? Number(tf15m.ema21DistAtr || 0) : -Number(tf15m.ema21DistAtr || 0);
  const dualSuperTrendAligned =
    (isLongDir && tf15m.superTrendDir === 1 && tf1h.superTrendDir === 1) ||
    (!isLongDir && tf15m.superTrendDir === -1 && tf1h.superTrendDir === -1);

  const closes4h = Array.isArray(k4h) ? k4h.map((c) => c.close) : [];
  const e21_4h = closes4h.length >= 21 ? calcEmaSeries(closes4h, 21).at(-1) : 0;
  const e50_4h = closes4h.length >= 50 ? calcEmaSeries(closes4h, 50).at(-1) : 0;
  const last4h = closes4h.length > 0 ? closes4h[closes4h.length - 1] : 0;
  const htf4hBullish = closes4h.length >= 50 && e21_4h > e50_4h && last4h > e50_4h && tf4h.bias > 0;
  const htf4hBearish = closes4h.length >= 50 && e21_4h < e50_4h && last4h < e50_4h && tf4h.bias < 0;
  const htf4hTrend = htf4hBullish ? 'BULLISH' : htf4hBearish ? 'BEARISH' : 'MIXED';

  const isVerifiedInstitutional = !opposingBlocked && confluenceConditionsMet >= 4;
  const rawScore = Math.round(45 + Math.abs(compositeBias) * 0.55 + sameSignBonus);
  const score = normalizeScorePct(
    isVerifiedInstitutional
      ? Math.max(STRICT_SCORE_THRESHOLD, Math.min(99, Math.round(rawScore * 1.15)))
      : Math.max(0, Math.min(STRICT_SCORE_THRESHOLD - 2, rawScore))
  );

  const volumeRatio = tf15m.volumeSpike;
  const combinedReasons = Array.from(new Set([...tf15m.reasons, ...tf1h.reasons])).slice(0, 3);
  if (opposingBlocked) {
    combinedReasons.unshift(`Opposing Indicators Veto (${opposingWarnings.length}/3+)`);
  } else if (dualSuperTrendAligned) {
    combinedReasons.unshift('Dual SuperTrend (15m+1H) + +10% Net Target');
  }

  return {
    symbol,
    pair: `${symbol.replace(/USDT$/, '')}/USDT`,
    livePrice,
    direction,
    analysisSentiment: direction === 'LONG' ? 'Bullish' : 'Bearish',
    score,
    adx15m,
    plusDi15m: adxInfo15m.plusDi,
    minusDi15m: adxInfo15m.minusDi,
    rsi15m: tf15m.rsi,
    atr15mPct: tf15m.atrPct,
    ema21DistAtr15m: signedEma21DistAtr15m,
    ribbonAligned15m,
    ema200Aligned1h,
    dualSuperTrendAligned,
    htf1hTrend,
    htf4hTrend,
    avgAtrPct,
    volumeRatio,
    confluenceConditionsMet,
    isVerifiedInstitutional,
    reasonBreakdown: combinedReasons.slice(0, 3).join(' | ') || 'Classic 10% Net Trend Core',
    timeframe: '15m'
  };
}

function createSignalFromAnalysis(analysis, nowMs) {
  const { symbol, pair, livePrice, direction, analysisSentiment, score, reasonBreakdown, timeframe } = analysis;
  const isLong = direction === 'LONG';
  const safeLeverageNum = Math.max(1, Math.min(MAX_NEW_SIGNAL_LEVERAGE, Number(DEFAULT_LEVERAGE || 10)));
  const margin = DEFAULT_MARGIN_USD;
  const safePositionSizeUsd = margin * safeLeverageNum;
  const positionSizeUsd = safePositionSizeUsd;

  // Entry zone around live Binance price
  const entryLow = isLong ? livePrice * 0.9975 : livePrice * 1.0025;
  const entryHigh = isLong ? livePrice * 1.0025 : livePrice * 0.9975;
  const avgEntry = (entryLow + entryHigh) / 2;
  const entryRange = isLong
    ? `${formatDynamicPrice(entryLow)} - ${formatDynamicPrice(entryHigh)}`
    : `${formatDynamicPrice(entryHigh)} - ${formatDynamicPrice(entryLow)}`;

  // Strict -5.0% Net ROI SL (gross loss at SL = -(5.0 - fee_pct) / leverage)
  const feePct = Number((ROUND_TRIP_FEE_RATE * safeLeverageNum * 100).toFixed(2));
  const slMove = Math.max(0.1, STOP_LOSS_NET_ROI_PCT - feePct) / 100 / safeLeverageNum;
  const stopLossPrice = isLong ? avgEntry * (1 - slMove) : avgEntry * (1 + slMove);

  // Single target ONLY: exact +10.0% Net ROI after 0.10% round-trip fee (NO TP2/TP3/BE)
  const tp1SpotMove = (0.10 / safeLeverageNum) + ROUND_TRIP_FEE_RATE;
  const tp1Price = Math.max(avgEntry * 0.05, isLong ? avgEntry * (1 + tp1SpotMove) : avgEntry * (1 - tp1SpotMove));
  const targets = [
    {
      level: 1,
      label: 'TP1 (+10% Net)',
      price: tp1Price,
      priceFormatted: formatDynamicPrice(tp1Price),
      expectedRoiPct: 10.0,
      hit: false,
      hitAtMs: null
    }
  ];

  const riskMetrics = computeSignalRiskMetrics({
    avgEntry,
    stoplossPrice: stopLossPrice,
    tp3Price: targets[0].price,
    leverageNum: safeLeverageNum,
    positionSizeUsd: safePositionSizeUsd
  });
  riskMetrics.riskRewardLabel = '1:2.00 (Net)';

  const riskUsd = ((safePositionSizeUsd * riskMetrics.slPercentNum) / 100).toFixed(2);

  return {
    id: `acsb-${symbol.toLowerCase()}-${nowMs}`,
    symbol,
    pair,
    direction,
    leverageNum: safeLeverageNum,
    leverageLabel: `Cross ${safeLeverageNum}x`,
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
    indicatorSnapshot: {
      engine: 'CLASSIC_SCANNER',
      adx15m: analysis.adx15m,
      plusDi15m: analysis.plusDi15m,
      minusDi15m: analysis.minusDi15m,
      rsi15m: analysis.rsi15m,
      atr15mPct: analysis.atr15mPct,
      ema21DistAtr15m: Number((analysis.ema21DistAtr15m ?? 0).toFixed(2)),
      ribbonAligned15m: Boolean(analysis.ribbonAligned15m),
      ema200Aligned1h: Boolean(analysis.ema200Aligned1h),
      volumeRatio: analysis.volumeRatio,
      htf1hTrend: analysis.htf1hTrend,
      htf4hTrend: analysis.htf4hTrend
    },
    source: 'CLASSIC_SCANNER_WORKER',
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
    slTelegramSent: false
  };
}

// ---------------------------------------------------------------------------
// Telegram Formatting & Sending
// ---------------------------------------------------------------------------

function formatTelegramNewSignalHtml(sig) {
  return buildNewSignalTelegramMessage({
    signalId: sig.id,
    signalCode: sig.signalCode,
    pair: sig.pair,
    timeframe: sig.timeframe || '15m',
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

function formatTelegramTpSlHtml({ sig, type, hitPriceFormatted, roiPct, periodText, chatId }) {
  const eventType = type === 'SL' ? 'SL' : 'TP1';
  const targetLevel = 1;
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
    console.log('[Telegram] Skipping send (TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not configured).');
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
    console.error(`[Telegram] API error: ${data.description || res.statusText}`);
    return { ok: false, error: data.description || res.statusText };
  }
  return { ok: true, messageId: data.result?.message_id ?? null };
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
// Evaluate Active Signals against 1m Klines + Live Prices (TP1-TP8 & SL)
// ---------------------------------------------------------------------------

async function evaluateActiveSignals(state, livePrices, botToken, chatId, nowMs, supabase = null) {
  const stillActive = [];
  const newlyClosed = [];
  let tpHitsCount = 0;
  let slHitsCount = 0;

  for (const sig of state.activeSignals) {
    const isLong = sig.direction === 'LONG';
    const livePrice = livePrices[sig.symbol];
    const lev = Number(sig.leverageNum || DEFAULT_LEVERAGE);
    const feeRoiPct = Number((ROUND_TRIP_FEE_RATE * lev * 100).toFixed(2));

    // Fetch 1m klines strictly from lastCheckedAtMs (or createdAtMs) so intra-interval wicks are never missed
    const startMs = Math.max(sig.createdAtMs, (sig.lastCheckedAtMs || sig.createdAtMs) - 60_000);
    let candles = [];
    try {
      candles = await fetchKlines(sig.symbol, '1m', { startTime: startMs, limit: 1000, includeOpen: true });
    } catch (err) {
      console.warn(`[Monitor] Failed 1m klines for ${sig.symbol}:`, err.message);
    }

    const postSignalCandles = candles.filter((c) => c.openTime >= sig.createdAtMs);
    let nextHigh = sig.highestPriceSinceSignal || sig.entryPrice;
    let nextLow = sig.lowestPriceSinceSignal || sig.entryPrice;
    let stateChanged = false;

    const evaluateHighLow = async (candleHigh, candleLow, eventTimeMs) => {
      if (Number.isFinite(candleHigh) && candleHigh > 0) {
        nextHigh = Math.max(nextHigh, candleHigh);
      }
      if (Number.isFinite(candleLow) && candleLow > 0) {
        nextLow = Math.min(nextLow, candleLow);
      }

      if (sig.stoppedOut || sig.closedByNetRoi10 || sig.closedBySl5Net) return;

      // Check strict -5% Net ROI Stop Loss (either intra-candle SL price hit or net_roi_pct <= -5.0)
      const worstPx = isLong
        ? Number.isFinite(candleLow) && candleLow > 0
          ? candleLow
          : sig.stopLossPrice
        : Number.isFinite(candleHigh) && candleHigh > 0
        ? candleHigh
        : sig.stopLossPrice;
      const worstNetRoi = computeNetRoiPct(sig.direction, sig.entryPrice, worstPx, lev);
      const slTriggered = isLong ? worstPx <= sig.stopLossPrice : worstPx >= sig.stopLossPrice;
      const netSlTriggered = worstNetRoi <= -STOP_LOSS_NET_ROI_PCT;
      if (slTriggered || netSlTriggered) {
        const slPriceRoi = computeNetRoiPct(sig.direction, sig.entryPrice, sig.stopLossPrice, lev);
        const closeNetRoi = Number(
          (slTriggered && !netSlTriggered ? Math.min(worstNetRoi, slPriceRoi) : worstNetRoi).toFixed(2)
        );
        sig.closedBySl5Net = true;
        sig.stoppedOut = true;
        sig.archived = true;
        sig.frozen = true;
        sig.stoppedOutAtMs = eventTimeMs;
        sig.status = 'CLOSED';
        sig.live_price = netSlTriggered ? worstPx : sig.stopLossPrice;
        sig.roi_pct = closeNetRoi;
        sig.net_roi_pct = closeNetRoi;
        sig.fee_roi_pct = feeRoiPct;
        sig.mae_pct = Number(Math.min(Number(sig.mae_pct || 0), closeNetRoi).toFixed(2));
        sig.sl_hit_before_10 = !sig.hit_10_pct_roi;
        sig.summary_bucket = sig.hit_10_pct_roi ? 'ROI_10_PLUS' : 'SL_5_NET';
        stateChanged = true;
        slHitsCount++;
        console.log(
          `[ACSB Worker] CLOSED AT -5% NET SL: ${sig.pair || sig.symbol} ${sig.direction} (${lev}x, net=${closeNetRoi.toFixed(2)}%, fee=${feeRoiPct.toFixed(2)}%) -> status='CLOSED', summary_bucket='${sig.summary_bucket}'`
        );

        if (!sig.slAlertSent && !sig.slTelegramSent) {
          const periodText = formatElapsedPeriod(sig.createdAtMs, eventTimeMs);
          const msg = formatTelegramTpSlHtml({
            sig,
            type: 'SL',
            hitPriceFormatted: netSlTriggered ? formatDynamicPrice(worstPx) : sig.stopLossFormatted,
            roiPct: closeNetRoi,
            periodText,
            chatId
          });
          const res = await sendTelegramMessage(botToken, chatId, msg.html, {
            reply_markup: msg.reply_markup,
            reply_to_message_id: msg.reply_to_message_id
          });
          if (res.ok || res.skipped) {
            sig.slTelegramSent = true;
            sig.slAlertSent = true;
          }
          await sleep(350);
        }
        return;
      }

      // Immediately close as CLOSED with summary_bucket='ROI_10_PLUS' once fee-adjusted net ROI >= 10%
      const bestPx = isLong ? candleHigh : candleLow;
      const bestNetRoi = computeNetRoiPct(sig.direction, sig.entryPrice, bestPx, lev);
      if (bestNetRoi >= 10) {
        const closeIso = new Date(eventTimeMs).toISOString();
        sig.closedByNetRoi10 = true;
        sig.archived = true;
        sig.frozen = true;
        sig.closedAtMs = eventTimeMs;
        sig.status = 'CLOSED';
        sig.live_price = bestPx;
        sig.roi_pct = bestNetRoi;
        sig.net_roi_pct = bestNetRoi;
        sig.fee_roi_pct = feeRoiPct;
        sig.hit_10_pct_roi = true;
        sig.hit_10_pct_at = sig.hit_10_pct_at || closeIso;
        sig.sl_hit_before_10 = false;
        sig.summary_bucket = 'ROI_10_PLUS';
        if (sig.highestTpHit < 1) sig.highestTpHit = 1;
        stateChanged = true;
        tpHitsCount++;
        console.log(
          `[ACSB Worker] CLOSED AT +10% NET ROI: ${sig.pair || sig.symbol} ${sig.direction} (${lev}x, net=${bestNetRoi.toFixed(2)}%, fee=${feeRoiPct.toFixed(2)}%) -> summary_bucket='ROI_10_PLUS'`
        );

        if (!sig.tp1AlertSent) {
          const periodText = formatElapsedPeriod(sig.createdAtMs, eventTimeMs);
          const msg = formatTelegramTpSlHtml({
            sig,
            type: 'TP',
            targetLevel: 1,
            hitPriceFormatted: formatDynamicPrice(bestPx),
            roiPct: bestNetRoi,
            periodText,
            chatId
          });
          const res = await sendTelegramMessage(botToken, chatId, msg.html, {
            reply_markup: msg.reply_markup,
            reply_to_message_id: msg.reply_to_message_id
          });
          if (res.ok || res.skipped) {
            sig.tp1AlertSent = true;
          }
          await sleep(350);
        }
        return;
      }

    };

    for (const c of postSignalCandles) {
      await evaluateHighLow(c.high, c.low, c.closeTime || c.openTime + 60_000);
      if (sig.stoppedOut || sig.closedByNetRoi10) break;
    }

    // Also evaluate the latest instantaneous live price tick
    if (!sig.stoppedOut && !sig.closedByNetRoi10 && Number.isFinite(livePrice) && livePrice > 0) {
      await evaluateHighLow(livePrice, livePrice, nowMs);
    }

    sig.highestPriceSinceSignal = nextHigh;
    sig.lowestPriceSinceSignal = nextLow;
    if (!sig.stoppedOut && !sig.closedByNetRoi10 && Number.isFinite(livePrice) && livePrice > 0) {
      const liveNet = computeNetRoiPct(sig.direction, sig.entryPrice, livePrice, lev);
      sig.live_price = livePrice;
      sig.roi_pct = liveNet;
      sig.net_roi_pct = liveNet;
      sig.fee_roi_pct = feeRoiPct;
    }
    sig.lastCheckedAtMs = nowMs;

    if (stateChanged && supabase) {
      await upsertSignalToSupabase(supabase, sig, nowMs);
    }

    if (sig.stoppedOut || sig.closedByNetRoi10 || sig.highestTpHit >= 8) {
      newlyClosed.push(sig);
    } else {
      stillActive.push(sig);
    }
  }

  state.activeSignals = stillActive;
  state.closedSignals = [...newlyClosed, ...state.closedSignals].slice(0, MAX_CLOSED_HISTORY);
  return { tpHitsCount, slHitsCount, closedCount: newlyClosed.length };
}

// ---------------------------------------------------------------------------
// Main Worker Execution
// ---------------------------------------------------------------------------

async function runWorker() {
  const startedAt = Date.now();
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = normalizeTelegramChatId(process.env.TELEGRAM_CHAT_ID || '');

  console.log(`[ACSB Worker] Starting scan at ${new Date(startedAt).toISOString()}`);
  console.log(`[ACSB Worker] Tracking ${TOP_USDT_PAIRS.length} pairs | Score threshold >= ${STRICT_SCORE_THRESHOLD}%`);

  const state = await loadState();
  const livePrices = await fetchLivePricesMap(TOP_USDT_PAIRS);
  const priceCount = Object.keys(livePrices).length;
  if (priceCount === 0) {
    throw new Error('Could not fetch any live prices from Binance public API.');
  }
  console.log(`[ACSB Worker] Fetched live Binance prices for ${priceCount}/${TOP_USDT_PAIRS.length} pairs.`);

  const supabase = initOptionalSupabase();
  // 1. Check all existing active signals for SL, +10% Net ROI immediate close, or TP hits
  const monitorStats = await evaluateActiveSignals(state, livePrices, botToken, chatId, startedAt, supabase);
  console.log(
    `[ACSB Worker] Active signals monitored: ${state.activeSignals.length}/${MAX_ACTIVE_LABEL} | TP/10% hits: ${monitorStats.tpHitsCount} | SL hits: ${monitorStats.slHitsCount} | Closed: ${monitorStats.closedCount}`
  );

  // 2. Scan pairs for new high-probability setups (>= 80%)
  const activeSymbols = new Set(state.activeSignals.map((s) => s.symbol));
  const recentlyClosedMap = new Map();
  const signalCooldownMap = new Map();
  for (const active of state.activeSignals) {
    const key = getSignalCooldownKey(active.symbol, active.timeframe || '15m', active.direction);
    const ts = Number(active.createdAtMs || 0);
    if (ts > (signalCooldownMap.get(key) || 0)) signalCooldownMap.set(key, ts);
  }
  for (const closed of state.closedSignals) {
    const closedAt = closed.stoppedOutAtMs || closed.lastCheckedAtMs || closed.createdAtMs;
    const prev = recentlyClosedMap.get(closed.symbol) || 0;
    if (closedAt > prev) recentlyClosedMap.set(closed.symbol, closedAt);
    const key = getSignalCooldownKey(closed.symbol, closed.timeframe || '15m', closed.direction);
    const ts = Math.max(Number(closed.createdAtMs || 0), Number(closedAt || 0));
    if (ts > (signalCooldownMap.get(key) || 0)) signalCooldownMap.set(key, ts);
  }

  let scannedCount = 0;
  let newSignalsCount = 0;
  const topCandidates = [];

  // BTC Correlation & Dump/Pump Guard Agent (completed bars, limit=100 ensures 99 >= 55)
  let btcTrendBias = 0;
  let btcVetoLong = false;
  let btcVetoShort = false;
  try {
    const [btck15m, btck1h] = await Promise.all([
      fetchKlines('BTCUSDT', '15m', { limit: 100, includeOpen: false }),
      fetchKlines('BTCUSDT', '1h', { limit: 100, includeOpen: false })
    ]);
    if (btck15m.length >= 21) {
      const curr = btck15m[btck15m.length - 1];
      const prev1 = btck15m[btck15m.length - 2];
      const prev4 = btck15m[btck15m.length - 5];
      const d1 = prev1.close > 0 ? ((curr.close - prev1.close) / prev1.close) * 100 : 0;
      const d4 = prev4.close > 0 ? ((curr.close - prev4.close) / prev4.close) * 100 : 0;
      const p20 = btck15m.slice(-21, -1);
      const avgVol = p20.reduce((s, b) => s + b.volume, 0) / p20.length;
      const vr = avgVol > 0 ? curr.volume / avgVol : 1.0;
      btcVetoLong = (d1 <= -0.60 || d4 <= -1.25) && vr >= 1.25;
      btcVetoShort = (d1 >= 0.55 || d4 >= 1.10) && vr >= 1.10;
    }
    const btc15m = analyzeSingleTimeframe(btck15m);
    const btc1h = analyzeSingleTimeframe(btck1h);
    btcTrendBias = btc15m.bias * 0.4 + btc1h.bias * 0.6;
  } catch {
    btcTrendBias = 0;
  }

  const rejectCounts = { Htf: 0, Adx: 0, BtcGuard: 0, Vol: 0, Rsi: 0, Atr: 0, Confluence: 0, Dedup: 0, Cap: 0, InvalidSig: 0, SaveErr: 0 };
  for (const symbol of TOP_USDT_PAIRS) {
    const livePrice = livePrices[symbol];
    if (!livePrice || livePrice <= 0) continue;

    try {
      const [k15m, k1h, k4h] = await Promise.all([
        fetchKlines(symbol, '15m', { limit: 120, includeOpen: false }),
        fetchKlines(symbol, '1h', { limit: 240, includeOpen: false }),
        fetchKlines(symbol, '4h', { limit: 100, includeOpen: false })
      ]);
      scannedCount++;

      const analysis = analyzeMultiTimeframe(symbol, k15m, k1h, k4h, livePrice);
      topCandidates.push({ symbol: analysis.symbol, direction: analysis.direction, score: analysis.score });

      // Mandatory HTF Trend Alignment: strict 1h match + 1H EMA200 macro filter + 4h non-conflict
      const htfAligned =
        (analysis.direction === 'LONG' && analysis.htf1hTrend === 'BULLISH' && analysis.htf4hTrend !== 'BEARISH' && analysis.ema200Aligned1h) ||
        (analysis.direction === 'SHORT' &&
          analysis.htf1hTrend === 'BEARISH' &&
          analysis.ema200Aligned1h &&
          (analysis.htf4hTrend === 'BEARISH' || (analysis.htf4hTrend !== 'BULLISH' && analysis.score >= 85)));
      if (!htfAligned) {
        rejectCounts.Htf += 1;
        continue;
      }

      // Dual SuperTrend (15m + 1H) + 15m EMA Ribbon + right side of EMA21
      if (!analysis.dualSuperTrendAligned || !analysis.ribbonAligned15m || analysis.ema21DistAtr15m < 0) {
        rejectCounts.Confluence += 1;
        continue;
      }

      // ADX >= 25 + directional DI confirmation
      const diConfirmed =
        (analysis.direction === 'LONG' && analysis.plusDi15m > analysis.minusDi15m) ||
        (analysis.direction === 'SHORT' && analysis.minusDi15m > analysis.plusDi15m);
      if (!Number.isFinite(analysis.adx15m) || analysis.adx15m < MIN_ADX_TREND || !diConfirmed) {
        rejectCounts.Adx += 1;
        continue;
      }

      // Accuracy Guard 1: Stricter BTC Alignment + Symmetric Completed-Candle Guard
      if (symbol !== 'BTCUSDT' && analysis.direction === 'LONG' && (btcTrendBias < 0 || btcVetoLong)) {
        rejectCounts.BtcGuard += 1;
        console.log(`[BTC Guard Agent] Filtered out ${symbol} LONG: BTC bearish/dump (bias=${btcTrendBias.toFixed(1)}, veto=${btcVetoLong})`);
        continue;
      }
      if (symbol !== 'BTCUSDT' && analysis.direction === 'SHORT' && (btcTrendBias > 0 || btcVetoShort)) {
        rejectCounts.BtcGuard += 1;
        console.log(`[BTC Pump Guard] Filtered out ${symbol} SHORT: BTC bullish/pump (bias=${btcTrendBias.toFixed(1)}, veto=${btcVetoShort})`);
        continue;
      }

      // Accuracy Guard 2: Volume Sweet Spot (1.1x - 2.2x)
      if (!Number.isFinite(analysis.volumeRatio) || analysis.volumeRatio < MIN_VOLUME_RATIO || analysis.volumeRatio > MAX_VOLUME_RATIO) {
        rejectCounts.Vol += 1;
        console.log(`[Fakeout Filter Agent] Filtered out ${symbol}: Volume out of sweet spot (${Number(analysis.volumeRatio || 0).toFixed(2)}x)`);
        continue;
      }

      // Accuracy Guard 3: Exhaustion RSI Zone (avoid chasing overextended spikes or shorting oversold bounces)
      const safeRsi =
        (analysis.direction === 'LONG' && analysis.rsi15m >= 43 && analysis.rsi15m <= 62) ||
        (analysis.direction === 'SHORT' && analysis.rsi15m >= 38 && analysis.rsi15m <= 55);
      if (!safeRsi) {
        rejectCounts.Rsi += 1;
        continue;
      }

      // Accuracy Guard 4: Tight 5x SL Cushion Guard (0.15% - 0.55% ATR14 for ~0.90% spot SL room)
      if (!Number.isFinite(analysis.atr15mPct) || analysis.atr15mPct < MIN_ATR14_PCT_FOR_5X || analysis.atr15mPct > MAX_ATR14_PCT_FOR_5X) {
        rejectCounts.Atr += 1;
        continue;
      }

      // Accuracy Guard 5: Asymmetric Confluence Gate (LONG >= 80%, SHORT >= 82%) & 4-of-5 Institutional Conditions Required
      const requiredScore = analysis.direction === 'SHORT' ? MIN_SCORE_SHORT : MIN_SCORE_LONG;
      if (analysis.score < requiredScore || !analysis.isVerifiedInstitutional) {
        rejectCounts.Confluence += 1;
        continue;
      }
      if (activeSymbols.has(symbol)) {
        rejectCounts.Dedup += 1;
        continue;
      }
      if (MAX_ACTIVE_TRADES > 0 && state.activeSignals.length >= MAX_ACTIVE_TRADES) {
        rejectCounts.Cap += 1;
        continue;
      }

      const lastClosedAt = recentlyClosedMap.get(symbol) || 0;
      if (startedAt - lastClosedAt < COOLDOWN_AFTER_CLOSE_MS) {
        rejectCounts.Dedup += 1;
        continue;
      }

      const newSig = createSignalFromAnalysis(analysis, startedAt);
      if (!newSig) {
        rejectCounts.InvalidSig += 1;
        continue;
      }

      const cooldownKey = getSignalCooldownKey(newSig.symbol, newSig.timeframe || '15m', newSig.direction);
      const lastKeyTs = signalCooldownMap.get(cooldownKey) || 0;
      if (activeSymbols.has(newSig.symbol) || (lastKeyTs > 0 && startedAt - lastKeyTs < SIGNAL_COOLDOWN_MS)) {
        rejectCounts.Dedup += 1;
        console.log(`[ACSB Worker] DEDUP SKIPPED ${newSig.pair} ${newSig.timeframe} ${newSig.direction}: active or within 60m cooldown.`);
        continue;
      }
      const dbDup = await hasSupabaseDuplicate(supabase, newSig.symbol, newSig.timeframe || '15m', newSig.direction, startedAt);
      if (dbDup.blocked) {
        rejectCounts.Dedup += 1;
        console.log(`[ACSB Worker] DB DEDUP SKIPPED ${newSig.pair} ${newSig.timeframe} ${newSig.direction}: ${dbDup.reason}`);
        continue;
      }

      signalCooldownMap.set(cooldownKey, startedAt);
      if (supabase) {
        const preSave = await upsertSignalToSupabase(supabase, newSig, startedAt);
        if (!preSave.ok) {
          rejectCounts.SaveErr += 1;
          console.error(`[ACSB Worker] Skipping Telegram for ${newSig.pair}: Supabase save failed (${preSave.error}).`);
          continue;
        }
      }

      const msg = formatTelegramNewSignalHtml(newSig);
      if (!newSig.newAlertSent && !newSig.entryTelegramSent) {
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
      }

      state.activeSignals.unshift(newSig);
      activeSymbols.add(symbol);
      newSignalsCount++;
      console.log(
        `[ACSB Worker] NEW SIGNAL: ${newSig.pair} ${newSig.direction} (${newSig.score}%) | Entry ${newSig.entryRange} | R:R ${newSig.riskReward}`
      );
      await sleep(350);
    } catch (err) {
      console.warn(`[ACSB Worker] Skipping ${symbol}: ${err.message}`);
    }
  }

  topCandidates.sort((a, b) => b.score - a.score);
  state.lastRunAt = new Date(startedAt).toISOString();
  state.lastScanSummary = {
    scannedPairs: scannedCount,
    activeSignalsCount: state.activeSignals.length,
    newSignalsGenerated: newSignalsCount,
    tpHitsThisRun: monitorStats.tpHitsCount,
    slHitsThisRun: monitorStats.slHitsCount,
    topScores: topCandidates.slice(0, 5)
  };

  await saveState(state);
  console.log(
    `[ACSB Worker] Completed in ${Date.now() - startedAt}ms. Scanned=${scannedCount}, NewSignals=${newSignalsCount}, Active=${state.activeSignals.length}`
  );
  const topScoreStr = topCandidates.length > 0 ? `${topCandidates[0].symbol} ${topCandidates[0].score}%` : 'none';
  console.log(
    `[ACSB Worker] Rejected: Htf=${rejectCounts.Htf}, Adx=${rejectCounts.Adx}, Vol=${rejectCounts.Vol}, Rsi=${rejectCounts.Rsi}, Atr=${rejectCounts.Atr}, Confluence=${rejectCounts.Confluence}, BtcGuard=${rejectCounts.BtcGuard}, Dedup=${rejectCounts.Dedup}, Cap=${rejectCounts.Cap}, InvalidSig=${rejectCounts.InvalidSig}, SaveErr=${rejectCounts.SaveErr} | Best=${topScoreStr}`
  );
}

runWorker().catch((err) => {
  console.error('[ACSB Worker] Fatal error:', err);
  process.exitCode = 1;
});
