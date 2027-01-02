#!/usr/bin/env node
/**
 * ACSB 24/7 Cloud Worker — CLASSIC SCANNER ONLY (GitHub Actions + Supabase PostgreSQL)
 *
 * Exclusively runs the Classic Multi-Timeframe Scanner (15m primary + 1H/4H MTF alignment,
 * EMA Ribbon 9/21/50 + 1H EMA200, Dual SuperTrend, ADX/DI, RSI, MACD, ATR, Volume Profile POC,
 * BTC Guard) with TRIAD_V2 finalist checks (DeltaRiver + Bookmap + CoinGlass).
 * SUPER TEN Engine (super_ten_engine.py / obi_engine.py) has been completely removed.
 *
 * Key Guarantees:
 *   - Completed candles only (drops unclosed forming bar before ALL indicator & BTC guard math).
 *   - Positive 0-100 normalized scores for both LONG and SHORT signals.
 *   - Symmetric BTC Dump/Pump Guard comparing a COMPLETED BTC bar's volume vs prior 20 completed bars.
 *   - Strict Risk Core: 5x max leverage, +5.5% Net ROI TP (ROI_10_PLUS), -8.0% Net ROI SL (SL_8_NET),
 *     with automatic +3.2% MFE -> +0.2% Net Breakeven Stop Protection (BE_LOCK).
 *   - Capacity: Unlimited simultaneous active trades (default MAX_ACTIVE_TRADES=0), no SL cooldown or circuit breaker.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import {
  appendPermanentSignal,
  appendPermanentTrade,
  getDateKeyDhaka
} from './permanentLog.js';
import {
  buildNewSignalTelegramMessage,
  buildFollowUpTelegramMessage
} from './telegramDeepLinks.js';
import {
  evaluateDeltaRiverBonusSafe,
  evaluateTriadFinalistSafe,
  fetchBybitFuturesSentimentFallback
} from './deltaRiverBonus.js';
import { renderDeltaRiverSignalPng } from './deltaRiverChartPng.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STATE_FILE = path.join(__dirname, 'data', 'signals-state.json');

// Lightweight optional .env loader (no external dependency required)
try {
  const envRaw = await fs.readFile(path.join(__dirname, '.env'), 'utf8');
  for (const line of envRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
} catch {
  // .env is optional (GitHub Actions injects Secrets directly into process.env)
}

const SUPABASE_URL = (
  process.env.SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  ''
).trim();
const SUPABASE_KEY = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  ''
).trim();
const SUPABASE_KEY_MODE = process.env.SUPABASE_SERVICE_ROLE_KEY
  ? 'SERVICE_ROLE'
  : process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY
  ? 'ANON_KEY'
  : process.env.SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY
  ? 'PUBLISHABLE_KEY'
  : 'MISSING';

const SINGLE_RUN = process.argv.includes('--single-run');
const ENTRY_TIMEFRAME = (process.env.SCAN_TIMEFRAME || '15m').trim();
const MAX_NEW_SIGNAL_LEVERAGE = 5;
const DEFAULT_LEVERAGE = Math.max(1, Math.min(MAX_NEW_SIGNAL_LEVERAGE, Number(process.env.DEFAULT_LEVERAGE || 5)));
const STOP_LOSS_NET_ROI_PCT = 25.0;
const TP1_NET_ROI_PCT = 12.0;
const BE_TRIGGER_NET_ROI_PCT = 7.0;
const BE_LOCK_NET_ROI_PCT = 0.5;
const MAX_SAME_DIR_PER_HOUR = 4;
const MAX_ACTIVE_AT_RISK_PER_DIR = 6;
const ROUND_TRIP_FEE_RATE = 0.001; // 0.10% notional round-trip trading fees
const DEFAULT_MARGIN_USD = 50.0;

// Classic Scanner Quality Thresholds (positive 0-100 scale for BOTH LONG and SHORT)
// Expert-tuned Dip/Rally Snapback for 5x leverage (+12.0% Net TP / +7.0%->+0.5% BE / -25.0% Net SL)
const SHADOW_MODE = false;
const SIGNAL_MODE = 'LIVE';
const STRICT_SCORE_THRESHOLD = 80;
const MIN_SCORE_LONG = 80;
const MIN_SCORE_SHORT = 80;
const MIN_ADX_TREND = 14;
const MAX_ADX_TREND = 42;
const MAX_LONG_EMA21_DIST_ATR = 2.2;
const MAX_SHORT_EMA21_DIST_ATR = 2.2;
const MIN_VOLUME_RATIO = 0.65;
const MAX_VOLUME_RATIO = 3.80;
const MIN_ATR14_PCT_FOR_5X = 0.25;
const MAX_ATR14_PCT_FOR_5X = 1.85; // Matched to -25% Net SL (-5.0% spot buffer) at 5x leverage
const MAX_PULLBACK_BODY_PCT = 1.90;
const MAX_RSI_PULLBACK_LONG = 47.0;
const MIN_RSI_PULLBACK_SHORT = 53.0;
const MIN_RSI_LONG = 30;
const MAX_RSI_LONG = 68;
const MIN_RSI_SHORT = 32;
const MAX_RSI_SHORT = 70;
const MIN_24H_QUOTE_VOL_USDT = Math.max(1_000_000, Number(process.env.MIN_24H_QUOTE_VOL_USDT || 5_000_000));
const MIN_SPOT_24H_QUOTE_VOL_USDT = Math.max(500_000, Number(process.env.MIN_SPOT_24H_QUOTE_VOL_USDT || 1_000_000));
// Standalone funding/L-S crowd veto (#31) delegated to CoinGlass inside evaluateTriadFinalistSafe()

// Active Capacity & Dedup (0 / 'UNLIMITED' = Unlimited simultaneous active trades)
const rawMaxActiveEnv = String(process.env.MAX_ACTIVE_TRADES || '').trim().toUpperCase();
const MAX_ACTIVE_TRADES =
  !rawMaxActiveEnv || rawMaxActiveEnv === '0' || rawMaxActiveEnv === 'UNLIMITED'
    ? 0
    : Math.max(1, Number(rawMaxActiveEnv) || 0);
const MAX_ACTIVE_LABEL = MAX_ACTIVE_TRADES > 0 ? String(MAX_ACTIVE_TRADES) : 'Unlimited';
const SIGNAL_COOLDOWN_MINUTES = Math.max(1, Number(process.env.SIGNAL_COOLDOWN_MINUTES || 60));
const SIGNAL_COOLDOWN_MS = SIGNAL_COOLDOWN_MINUTES * 60 * 1000;
const OPPOSITE_FLIP_COOLDOWN_MINUTES = Math.max(15, Math.min(180, Number(process.env.OPPOSITE_FLIP_COOLDOWN_MINUTES || 20)));
const OPPOSITE_FLIP_COOLDOWN_MS = OPPOSITE_FLIP_COOLDOWN_MINUTES * 60 * 1000;
const CONFLICT_RESOLUTION_MODE =
  String(process.env.CONFLICT_RESOLUTION_MODE || 'STRICT').trim().toUpperCase() === 'SCORE_MARGIN_15'
    ? 'SCORE_MARGIN_15'
    : 'STRICT'; // Option A (STRICT - Preferred) skips both if LONG & SHORT both fire
const CONFLICT_SCORE_MARGIN = Math.max(5, Number(process.env.CONFLICT_SCORE_MARGIN || 15));

const LOOP_INTERVAL_MS = 15_000;
const MAX_RUNTIME_MS = Math.max(60_000, Number(process.env.MAX_RUNTIME_MS || 5 * 60 * 60 * 1000));
const SHUTDOWN_GAP_MS = Math.max(0, Number(process.env.SHUTDOWN_GAP_MS ?? 15_000));
const HEARTBEAT_INTERVAL_HOURS = Math.max(0.05, Number(process.env.HEARTBEAT_INTERVAL_HOURS || 5));
const HEARTBEAT_INTERVAL_MS = Math.max(60_000, Math.round(HEARTBEAT_INTERVAL_HOURS * 3_600_000));
const RESPECT_NEXT_CRON = String(process.env.RESPECT_NEXT_CRON || '').trim().toLowerCase() === 'true';
const SCAN_BATCH_SIZE = Math.max(1, Math.min(16, Number(process.env.SCAN_BATCH_SIZE || 8)));
const SCAN_BATCH_DELAY_MS = Math.max(50, Number(process.env.SCAN_BATCH_DELAY_MS || 250));
const MAX_CLOSED_HISTORY = 150;
const TABLE_SIGNALS_HISTORY = 'signals_history';

// Emergency fallback list used ONLY if both Binance exchangeInfo and Bybit Linear fail
const TOP_USDT_PAIRS = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT',
  'DOGEUSDT', 'ADAUSDT', 'SUIUSDT', 'PEPEUSDT', 'AVAXUSDT',
  'LINKUSDT', 'NEARUSDT', 'ATOMUSDT', 'DOTUSDT', 'APTUSDT',
  'ARBUSDT', 'OPUSDT', 'INJUSDT', 'TAOUSDT', 'RENDERUSDT',
  'TONUSDT', 'TRXUSDT', 'LTCUSDT', 'BCHUSDT', 'UNIUSDT'
];

const PAIRS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const EXCLUDED_STABLECOINS = new Set([
  'USDC', 'FDUSD', 'TUSD', 'BUSD', 'DAI', 'USDP',
  'EUR', 'GBP', 'AUD', 'TRY', 'BRL', 'UAH', 'RUB',
  'USDT', 'EURI', 'AEUR', 'USDE', 'USD1', 'XUSD',
  'BFUSD', 'RLUSD', 'USDS', 'RWUSD', 'USDEB'
]);
const BINANCE_CRYPTO_B_WHITELIST = new Set(['BNB', 'DGB', 'TRB', 'CKB', 'SHIB', 'ARB', 'BB', 'YB']);
const EXCLUDED_STOCK_BASES = new Set([
  'SOXL', 'SOXS', 'TQQQ', 'SQQQ', 'SPY', 'QQQ', 'IWM', 'UVXY', 'TMF', 'SPXL', 'SPXS',
  'AAPL', 'NVDA', 'TSLA', 'MSFT', 'AMZN', 'GOOG', 'GOOGL', 'META', 'NFLX',
  'AMD', 'INTC', 'AVGO', 'MU', 'QCOM', 'ARM', 'TSM', 'ASML', 'SMCI', 'MRVL',
  'MSTR', 'COIN', 'PLTR', 'HOOD', 'ORCL', 'IBM', 'BABA', 'CRWD', 'DELL', 'PYPL',
  'GME', 'AMC', 'DJT', 'RDDT', 'JPM', 'BRKB', 'LLY', 'COST', 'AMGN', 'KBLAMINATES',
  'CRCL', 'SPCX', 'EWY', 'EWJ', 'EWT', 'EWZ', 'TENCENT', 'XIAOMI', 'BYD', 'MEITUAN',
  'COPPER', 'GOLD', 'SILVER', 'XAU', 'XAG', 'XAUT', 'PAXG', 'OIL', 'CRUDE', 'BRENT', 'WTI', 'NGAS',
  'MSTU', 'MSTX', 'NVDL', 'TSLL', 'TSLQ', 'BITX', 'CONL', 'CL', 'KORU', 'USAR', 'SNDK'
]);
const LEVERAGED_TOKEN_BASE_WHITELIST = new Set(['JUP', 'SYRUP']);
const LEVERAGED_TOKEN_RE = /(UP|DOWN|BULL|BEAR)$/;
const IGNORE_SYMBOLS = new Set(
  String(process.env.IGNORE_SYMBOLS || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
);
const pairsCache = { pairs: null, fetchedAtMs: 0, source: 'fallback' };

const BINANCE_BASES = [
  'https://data-api.binance.vision',
  'https://api.binance.com',
  'https://api1.binance.com'
];
let preferredBinanceBase = 'https://data-api.binance.vision';
const geoBlockedBinanceBases = new Set();
const spotInvalidSymbols = new Map(); // symbol -> expiresAtMs
const fapiInvalidSymbols = new Map(); // symbol -> expiresAtMs
let fapiGeoBlocked = false;
let bybitGeoBlocked = false;
let okxGeoBlocked = false;
let gateGeoBlocked = false;
let bitgetGeoBlocked = false;
const SPOT_INVALID_TTL_MS = 6 * 60 * 60 * 1000;
const MONITOR_WARN_COOLDOWN_MS = 10 * 60 * 1000;
const monitorWarnCooldownMap = new Map();

function initSupabase() {
  if (!SUPABASE_URL || !SUPABASE_KEY) return null;
  try {
    return createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Formatting & Math Helpers
// ---------------------------------------------------------------------------

function normalizeScorePct(rawScore) {
  const num = Number(rawScore);
  if (!Number.isFinite(num)) return 0;
  return Number(Math.max(0, Math.min(100, Math.abs(num))).toFixed(2));
}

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
  const slPercentStr = slPercentNum.toFixed(2);
  const slRoiNum = avgEntry > 0 ? (slDist / avgEntry) * leverageNum * 100 : 0;
  const slRoiStr = slRoiNum.toFixed(1);
  const rewardDist = Math.abs(tp3Price - avgEntry);
  const rrRatioNum = slDist > 0 ? rewardDist / slDist : 0;
  return {
    slPercentNum,
    slPercentStr,
    slRoiNum,
    slRoiStr,
    stopLossDetail: `(-${slPercentStr}% | -${slRoiStr}% gross)`,
    positionSizeLabel: `$${positionSizeUsd.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })} (${slPercentStr}% SL)`,
    riskRewardLabel: `1:${rrRatioNum.toFixed(2)}`
  };
}

function formatElapsedPeriod(createdAtMs, nowMs = Date.now()) {
  const diffSec = Math.max(0, Math.floor((nowMs - createdAtMs) / 1000));
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const minutes = Math.floor((diffSec % 3600) / 60);
  const seconds = diffSec % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds.toString().padStart(2, '0')}s`;
  return `${seconds}s`;
}

function normalizeTelegramChatId(rawInput) {
  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) return '';
  if (/^-?\d+$/.test(trimmed)) return trimmed;
  if (trimmed.includes('t.me/')) {
    const slug = (trimmed.split('t.me/')[1] || '').split(/[/?#]/)[0].trim();
    return slug ? (slug.startsWith('@') ? slug : `@${slug}`) : '';
  }
  return trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
}

function getSignalCooldownKey(symbol, timeframe, direction) {
  return `${String(symbol || '').toUpperCase().trim()}_${String(timeframe || '15m').toLowerCase().trim()}_${String(direction || '').toUpperCase().trim()}`;
}

let shutdownRequested = false;
let shutdownReason = '';
const sleepWaiters = new Set();

function sleep(ms) {
  if (shutdownRequested || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const entry = { timer: null, done: null };
    const done = () => {
      if (entry.timer) clearTimeout(entry.timer);
      sleepWaiters.delete(entry);
      resolve();
    };
    entry.done = done;
    entry.timer = setTimeout(done, ms);
    sleepWaiters.add(entry);
  });
}

function wakeAllSleeps() {
  for (const entry of Array.from(sleepWaiters)) {
    entry.done();
  }
}

function formatDurationMs(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function escapeHtmlText(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function getNextScheduledCronMs(fromMs) {
  const d = new Date(fromMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const hour = d.getUTCHours();
  const nextSlotHour = Math.floor(hour / 5) * 5 + 5;
  const candidate = nextSlotHour >= 24
    ? Date.UTC(year, month, day + 1, 0, 0, 0, 0)
    : Date.UTC(year, month, day, nextSlotHour, 0, 0, 0);
  if (candidate - fromMs < 10 * 60_000) {
    return getNextScheduledCronMs(candidate + 60_000);
  }
  return candidate;
}

// ---------------------------------------------------------------------------
// Binance Public REST Client (completed candles only by default)
// ---------------------------------------------------------------------------

async function fetchBinanceJson(endpointPath, { skipRetryOn400 = false, timeoutMs = 12_000 } = {}) {
  const candidates = BINANCE_BASES.filter((b) => !geoBlockedBinanceBases.has(b));
  const pool = candidates.length > 0 ? candidates : BINANCE_BASES;
  const orderedBases =
    preferredBinanceBase && pool.includes(preferredBinanceBase)
      ? [preferredBinanceBase, ...pool.filter((b) => b !== preferredBinanceBase)]
      : pool;

  let lastError = null;
  for (const base of orderedBases) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(`${base}${endpointPath}`, { signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) {
        if (res.status === 451) {
          geoBlockedBinanceBases.add(base);
          if (base === preferredBinanceBase) preferredBinanceBase = null;
        } else if (res.status === 400 && skipRetryOn400) {
          const err400 = new Error(`${base}${endpointPath} -> HTTP 400`);
          err400.status = 400;
          throw err400;
        } else if (res.status === 429 || res.status === 418) {
          await sleep(1_200);
        }
        const errHttp = new Error(`${base}${endpointPath} -> HTTP ${res.status}`);
        errHttp.status = res.status;
        lastError = errHttp;
        continue;
      }
      preferredBinanceBase = base;
      return await res.json();
    } catch (err) {
      if (err?.status === 400 && skipRetryOn400) {
        throw err;
      }
      if (base === preferredBinanceBase) preferredBinanceBase = null;
      lastError = err;
    }
  }
  throw lastError || new Error(`Failed to fetch ${endpointPath}`);
}

function isAllowedUsdtBaseAsset(baseAsset, { isBinanceSpot = false } = {}) {
  const base = String(baseAsset || '').toUpperCase().trim();
  if (!base) return false;
  if (EXCLUDED_STABLECOINS.has(base)) return false;
  if (EXCLUDED_STOCK_BASES.has(base)) return false;
  // Binance Spot tokenized equities/ETFs end with 'B' (SOXLB, NVDAB, AAPLB, TSLAB, etc.)
  if (isBinanceSpot && base.length >= 4 && base.endsWith('B') && !BINANCE_CRYPTO_B_WHITELIST.has(base)) {
    return false;
  }
  if (LEVERAGED_TOKEN_RE.test(base) && !LEVERAGED_TOKEN_BASE_WHITELIST.has(base)) return false;
  return true;
}

async function fetchBinanceFuturesJson(endpoint, { timeoutMs = 15_000 } = {}) {
  if (fapiGeoBlocked) {
    throw new Error('Binance Futures geo-blocked (cached)');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`https://fapi.binance.com${endpoint}`, {
      signal: controller.signal
    });
    if (!res.ok) {
      if (res.status === 451 || res.status === 403) {
        fapiGeoBlocked = true;
      }
      const err = new Error(`Binance Futures ${endpoint} -> HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

const UNIVERSE_MODE = String(process.env.UNIVERSE_MODE || 'auto').trim().toLowerCase();

async function fetchBinanceVisionSpotCandidates() {
  const [info, tickers24h] = await Promise.all([
    fetchBinanceJson('/api/v3/exchangeInfo', { timeoutMs: 15_000 }),
    fetchBinanceJson('/api/v3/ticker/24hr', { timeoutMs: 15_000 }).catch(() => null)
  ]);
  const rawSymbols = Array.isArray(info?.symbols) ? info.symbols : [];
  const quoteVolMap = new Map();
  if (Array.isArray(tickers24h)) {
    for (const t of tickers24h) {
      const sym = String(t?.symbol || '').toUpperCase().trim();
      const qv = parseFloat(t?.quoteVolume);
      if (sym && Number.isFinite(qv) && qv >= 0) quoteVolMap.set(sym, qv);
    }
  }
  const seen = new Set();
  const candidates = [];
  for (const s of rawSymbols) {
    if (s?.status !== 'TRADING' || s?.quoteAsset !== 'USDT' || s?.isSpotTradingAllowed === false) continue;
    const sym = String(s.symbol || '').toUpperCase().trim();
    const base = String(s.baseAsset || sym.replace(/USDT$/, '')).toUpperCase().trim();
    if (!/^[A-Z0-9]+USDT$/.test(sym)) continue;
    if (IGNORE_SYMBOLS.has(sym) || !isAllowedUsdtBaseAsset(base, { isBinanceSpot: true })) continue;
    if (!seen.has(sym)) {
      seen.add(sym);
      candidates.push({ sym, qv: quoteVolMap.get(sym) ?? 0 });
    }
  }
  let pairs = candidates.filter((c) => quoteVolMap.size === 0 || c.qv >= MIN_SPOT_24H_QUOTE_VOL_USDT);
  if (quoteVolMap.size > 0 && pairs.length < 25) {
    pairs = candidates.filter((c) => c.qv >= 500_000).sort((a, b) => b.qv - a.qv).slice(0, 80);
  }
  return pairs;
}

async function fetchBitgetFuturesCandidates() {
  if (bitgetGeoBlocked) return [];
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch('https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES', {
      signal: controller.signal
    });
    if (!res.ok) {
      if (res.status === 451 || res.status === 403) bitgetGeoBlocked = true;
      throw new Error(`Bitget tickers -> HTTP ${res.status}`);
    }
    const json = await res.json();
    const rows = Array.isArray(json?.data) ? json.data : [];
    const seen = new Set();
    const out = [];
    for (const row of rows) {
      const sym = String(row?.symbol || '').toUpperCase().trim();
      if (!/^[A-Z0-9]+USDT$/.test(sym)) continue;
      const base = sym.replace(/USDT$/, '');
      const lastPx = parseFloat(row?.lastPr);
      const qv = parseFloat(row?.usdtVolume || row?.quoteVolume || '0');
      if (!Number.isFinite(lastPx) || lastPx <= 0) continue;
      if (IGNORE_SYMBOLS.has(sym) || !isAllowedUsdtBaseAsset(base)) continue;
      if (!seen.has(sym) && qv >= MIN_24H_QUOTE_VOL_USDT) {
        seen.add(sym);
        out.push({ sym, qv: Number.isFinite(qv) ? qv : 0 });
      }
    }
    return out;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchBinanceBitgetMergedUniverse() {
  const [spotRes, bgRes] = await Promise.allSettled([
    fetchBinanceVisionSpotCandidates(),
    fetchBitgetFuturesCandidates()
  ]);
  const spotList = spotRes.status === 'fulfilled' ? spotRes.value : [];
  const bgList = bgRes.status === 'fulfilled' ? bgRes.value : [];
  const volMap = new Map();
  for (const item of spotList) {
    volMap.set(item.sym, Math.max(volMap.get(item.sym) || 0, item.qv));
  }
  for (const item of bgList) {
    volMap.set(item.sym, Math.max(volMap.get(item.sym) || 0, item.qv));
  }
  const merged = [...volMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([sym]) => sym);
  return {
    merged,
    binanceCount: spotList.length,
    bitgetCount: bgList.length
  };
}

async function getAllUsdtPairs() {
  const now = Date.now();
  const minCacheSize = 25;
  if (Array.isArray(pairsCache.pairs) && pairsCache.pairs.length >= minCacheSize && now - pairsCache.fetchedAtMs < PAIRS_CACHE_TTL_MS) {
    return pairsCache.pairs;
  }

  // 0. GitHub Actions / US Runner Fast Path: merged Binance Vision (unblocked) + Bitget USDT-FUTURES
  // Ensures full pair coverage & zero HTTP 451/403 delays when fapi.binance.com and api.bybit.com are blocked.
  if (UNIVERSE_MODE === 'binance_bitget' || UNIVERSE_MODE === 'binance-bitget' || (fapiGeoBlocked && bybitGeoBlocked)) {
    try {
      const { merged, binanceCount, bitgetCount } = await fetchBinanceBitgetMergedUniverse();
      if (merged.length >= 25) {
        pairsCache.pairs = merged;
        pairsCache.fetchedAtMs = Date.now();
        pairsCache.source = 'binance+bitget';
        workerMetrics.universeSize = merged.length;
        console.log(
          `[Classic Worker] Universe refreshed: ${merged.length} liquid USDT pairs (Binance Vision=${binanceCount} + Bitget Futures=${bitgetCount} merged)`
        );
        return merged;
      }
    } catch (err) {
      console.warn(`[Classic Worker] Merged Binance Vision + Bitget universe failed (${err?.message || err}); trying individual fallbacks...`);
    }
  }

  // 1. Primary: Binance Futures USDT Perpetuals (/fapi/v1/exchangeInfo + /fapi/v1/ticker/24hr)
  if (!fapiGeoBlocked && UNIVERSE_MODE !== 'binance_bitget' && UNIVERSE_MODE !== 'binance-bitget') {
    try {
      const [info, tickers24h] = await Promise.all([
        fetchBinanceFuturesJson('/fapi/v1/exchangeInfo', { timeoutMs: 15_000 }),
        fetchBinanceFuturesJson('/fapi/v1/ticker/24hr', { timeoutMs: 15_000 }).catch(() => null)
      ]);
      const rawSymbols = Array.isArray(info?.symbols) ? info.symbols : [];
      const quoteVolMap = new Map();
      if (Array.isArray(tickers24h)) {
        for (const t of tickers24h) {
          const sym = String(t?.symbol || '').toUpperCase().trim();
          const qv = parseFloat(t?.quoteVolume);
          if (sym && Number.isFinite(qv) && qv >= 0) quoteVolMap.set(sym, qv);
        }
      }
      const seen = new Set();
      const candidates = [];
      for (const s of rawSymbols) {
        if (s?.status !== 'TRADING' || s?.contractType !== 'PERPETUAL' || s?.quoteAsset !== 'USDT') continue;
        const sym = String(s.symbol || '').toUpperCase().trim();
        const base = String(s.baseAsset || sym.replace(/USDT$/, '')).toUpperCase().trim();
        if (!/^[A-Z0-9]+USDT$/.test(sym)) continue;
        if (IGNORE_SYMBOLS.has(sym) || !isAllowedUsdtBaseAsset(base)) continue;
        if (!seen.has(sym)) {
          seen.add(sym);
          candidates.push({ sym, qv: quoteVolMap.get(sym) ?? 0 });
        }
      }
      let futuresPairs = candidates
        .filter((c) => quoteVolMap.size === 0 || c.qv >= MIN_24H_QUOTE_VOL_USDT)
        .sort((a, b) => b.qv - a.qv)
        .map((c) => c.sym);

      // If overall futures market is very quiet (< 20 pairs >= $5M), step down to >= $2M top 60
      if (quoteVolMap.size > 0 && futuresPairs.length < 20) {
        futuresPairs = candidates
          .filter((c) => c.qv >= 2_000_000)
          .sort((a, b) => b.qv - a.qv)
          .slice(0, 60)
          .map((c) => c.sym);
      }

      if (futuresPairs.length >= 25) {
        pairsCache.pairs = futuresPairs;
        pairsCache.fetchedAtMs = Date.now();
        pairsCache.source = 'binance-futures';
        workerMetrics.universeSize = futuresPairs.length;
        console.log(
          `[Classic Worker] Universe refreshed: ${futuresPairs.length} liquid USDT perpetuals (Binance Futures >= $${(MIN_24H_QUOTE_VOL_USDT / 1e6).toFixed(1)}M 24h vol)`
        );
        return futuresPairs;
      }
    } catch (err) {
      console.warn(`[Classic Worker] Binance Futures exchangeInfo unavailable (${err?.message || err}); falling back to Bybit Linear...`);
    }
  }

  // 2. Fallback: Bybit Linear Tickers API (filter >= $5M 24h linear turnover)
  if (!bybitGeoBlocked) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const res = await fetch('https://api.bybit.com/v5/market/tickers?category=linear', {
          signal: controller.signal
        });
        if (!res.ok) {
          if (res.status === 451 || res.status === 403) bybitGeoBlocked = true;
          throw new Error(`Bybit tickers -> HTTP ${res.status}`);
        }
        const json = await res.json();
        const rows = Array.isArray(json?.result?.list) ? json.result.list : [];
        const seen = new Set();
        const bybitCandidates = [];
        for (const row of rows) {
          const sym = String(row?.symbol || '').toUpperCase().trim();
          const lastPx = parseFloat(row?.lastPrice);
          const turnover24h = parseFloat(row?.turnover24h || '0');
          if (!sym.endsWith('USDT') || sym.includes('-') || !/^[A-Z0-9]+USDT$/.test(sym)) continue;
          if (!Number.isFinite(lastPx) || lastPx <= 0) continue;
          const base = sym.replace(/USDT$/, '');
          if (IGNORE_SYMBOLS.has(sym) || !isAllowedUsdtBaseAsset(base)) continue;
          if (!seen.has(sym)) {
            seen.add(sym);
            bybitCandidates.push({ sym, qv: Number.isFinite(turnover24h) ? turnover24h : 0 });
          }
        }
        const bybitPairs = bybitCandidates
          .filter((c) => c.qv >= Math.max(MIN_24H_QUOTE_VOL_USDT, 5_000_000))
          .sort((a, b) => b.qv - a.qv)
          .map((c) => c.sym);
        if (bybitPairs.length >= 25) {
          pairsCache.pairs = bybitPairs;
          pairsCache.fetchedAtMs = Date.now();
          pairsCache.source = 'bybit';
          workerMetrics.universeSize = bybitPairs.length;
          console.log(`[Classic Worker] Universe refreshed: ${bybitPairs.length} liquid USDT perpetuals (Bybit Linear fallback)`);
          return bybitPairs;
        }
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      console.warn(`[Classic Worker] Bybit Linear universe fallback failed (${err?.message || err}); falling back to OKX SWAP...`);
    }
  }

  // 3. Fallback: OKX USDT-SWAP Perpetuals (global public API)
  if (!okxGeoBlocked) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const res = await fetch('https://www.okx.com/api/v5/market/tickers?instType=SWAP', {
          signal: controller.signal
        });
        if (!res.ok) {
          if (res.status === 451 || res.status === 403) okxGeoBlocked = true;
          throw new Error(`OKX tickers -> HTTP ${res.status}`);
        }
        const json = await res.json();
        const rows = Array.isArray(json?.data) ? json.data : [];
        const seen = new Set();
        const okxCandidates = [];
        for (const row of rows) {
          const instId = String(row?.instId || '').toUpperCase().trim();
          if (!instId.endsWith('-USDT-SWAP')) continue;
          const base = instId.replace(/-USDT-SWAP$/, '');
          const sym = `${base}USDT`;
          if (!/^[A-Z0-9]+USDT$/.test(sym)) continue;
          const lastPx = parseFloat(row?.last);
          const volCcy24h = parseFloat(row?.volCcy24h || '0');
          const estQuoteVol = Number.isFinite(lastPx) && Number.isFinite(volCcy24h) ? lastPx * volCcy24h : 0;
          if (!Number.isFinite(lastPx) || lastPx <= 0) continue;
          if (IGNORE_SYMBOLS.has(sym) || !isAllowedUsdtBaseAsset(base)) continue;
          if (!seen.has(sym)) {
            seen.add(sym);
            okxCandidates.push({ sym, qv: estQuoteVol });
          }
        }
        const okxPairs = okxCandidates
          .filter((c) => c.qv >= MIN_24H_QUOTE_VOL_USDT)
          .sort((a, b) => b.qv - a.qv)
          .map((c) => c.sym);
        if (okxPairs.length >= 25) {
          pairsCache.pairs = okxPairs;
          pairsCache.fetchedAtMs = Date.now();
          pairsCache.source = 'okx';
          workerMetrics.universeSize = okxPairs.length;
          console.log(
            `[Classic Worker] Universe refreshed: ${okxPairs.length} liquid USDT perpetuals (OKX SWAP fallback >= $${(MIN_24H_QUOTE_VOL_USDT / 1e6).toFixed(1)}M 24h vol)`
          );
          return okxPairs;
        }
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      console.warn(`[Classic Worker] OKX SWAP universe fallback failed (${err?.message || err}); falling back to Gate.io Futures...`);
    }
  }

  // 4. Fallback: Gate.io USDT Perpetuals
  if (!gateGeoBlocked) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const res = await fetch('https://api.gateio.ws/api/v4/futures/usdt/tickers', {
          signal: controller.signal
        });
        if (!res.ok) {
          if (res.status === 451 || res.status === 403) gateGeoBlocked = true;
          throw new Error(`Gate.io tickers -> HTTP ${res.status}`);
        }
        const rows = await res.json();
        const seen = new Set();
        const gateCandidates = [];
        for (const row of Array.isArray(rows) ? rows : []) {
          const contract = String(row?.contract || '').toUpperCase().trim();
          if (!contract.endsWith('_USDT')) continue;
          const base = contract.replace(/_USDT$/, '');
          const sym = `${base}USDT`;
          if (!/^[A-Z0-9]+USDT$/.test(sym)) continue;
          const lastPx = parseFloat(row?.last);
          const qv = parseFloat(row?.volume_24h_quote || row?.volume_24h_settle || '0');
          if (!Number.isFinite(lastPx) || lastPx <= 0) continue;
          if (IGNORE_SYMBOLS.has(sym) || !isAllowedUsdtBaseAsset(base)) continue;
          if (!seen.has(sym)) {
            seen.add(sym);
            gateCandidates.push({ sym, qv: Number.isFinite(qv) ? qv : 0 });
          }
        }
        const gatePairs = gateCandidates
          .filter((c) => c.qv >= MIN_24H_QUOTE_VOL_USDT)
          .sort((a, b) => b.qv - a.qv)
          .map((c) => c.sym);
        if (gatePairs.length >= 25) {
          pairsCache.pairs = gatePairs;
          pairsCache.fetchedAtMs = Date.now();
          pairsCache.source = 'gate';
          workerMetrics.universeSize = gatePairs.length;
          console.log(
            `[Classic Worker] Universe refreshed: ${gatePairs.length} liquid USDT perpetuals (Gate.io Futures fallback >= $${(MIN_24H_QUOTE_VOL_USDT / 1e6).toFixed(1)}M 24h vol)`
          );
          return gatePairs;
        }
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      console.warn(`[Classic Worker] Gate.io Futures universe fallback failed (${err?.message || err}); falling back to Bitget Futures...`);
    }
  }

  // 5. Fallback: Bitget USDT-FUTURES
  if (!bitgetGeoBlocked) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const res = await fetch('https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES', {
          signal: controller.signal
        });
        if (!res.ok) {
          if (res.status === 451 || res.status === 403) bitgetGeoBlocked = true;
          throw new Error(`Bitget tickers -> HTTP ${res.status}`);
        }
        const json = await res.json();
        const rows = Array.isArray(json?.data) ? json.data : [];
        const seen = new Set();
        const bgCandidates = [];
        for (const row of rows) {
          const sym = String(row?.symbol || '').toUpperCase().trim();
          if (!/^[A-Z0-9]+USDT$/.test(sym)) continue;
          const base = sym.replace(/USDT$/, '');
          const lastPx = parseFloat(row?.lastPr);
          const qv = parseFloat(row?.usdtVolume || row?.quoteVolume || '0');
          if (!Number.isFinite(lastPx) || lastPx <= 0) continue;
          if (IGNORE_SYMBOLS.has(sym) || !isAllowedUsdtBaseAsset(base)) continue;
          if (!seen.has(sym)) {
            seen.add(sym);
            bgCandidates.push({ sym, qv: Number.isFinite(qv) ? qv : 0 });
          }
        }
        const bgPairs = bgCandidates
          .filter((c) => c.qv >= MIN_24H_QUOTE_VOL_USDT)
          .sort((a, b) => b.qv - a.qv)
          .map((c) => c.sym);
        if (bgPairs.length >= 25) {
          pairsCache.pairs = bgPairs;
          pairsCache.fetchedAtMs = Date.now();
          pairsCache.source = 'bitget';
          workerMetrics.universeSize = bgPairs.length;
          console.log(
            `[Classic Worker] Universe refreshed: ${bgPairs.length} liquid USDT perpetuals (Bitget Futures fallback >= $${(MIN_24H_QUOTE_VOL_USDT / 1e6).toFixed(1)}M 24h vol)`
          );
          return bgPairs;
        }
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      console.warn(`[Classic Worker] Bitget Futures universe fallback failed (${err?.message || err}); falling back to Binance Spot...`);
    }
  }

  // 6. Fallback: Binance Vision Spot (always US-accessible; uses $1.0M floor for ~115+ clean crypto pairs & strips *B stock tokens)
  try {
    const [info, tickers24h] = await Promise.all([
      fetchBinanceJson('/api/v3/exchangeInfo', { timeoutMs: 15_000 }),
      fetchBinanceJson('/api/v3/ticker/24hr', { timeoutMs: 15_000 }).catch(() => null)
    ]);
    const rawSymbols = Array.isArray(info?.symbols) ? info.symbols : [];
    const quoteVolMap = new Map();
    if (Array.isArray(tickers24h)) {
      for (const t of tickers24h) {
        const sym = String(t?.symbol || '').toUpperCase().trim();
        const qv = parseFloat(t?.quoteVolume);
        if (sym && Number.isFinite(qv) && qv >= 0) quoteVolMap.set(sym, qv);
      }
    }
    const seen = new Set();
    const candidates = [];
    for (const s of rawSymbols) {
      if (s?.status !== 'TRADING' || s?.quoteAsset !== 'USDT' || s?.isSpotTradingAllowed === false) continue;
      const sym = String(s.symbol || '').toUpperCase().trim();
      const base = String(s.baseAsset || sym.replace(/USDT$/, '')).toUpperCase().trim();
      if (!/^[A-Z0-9]+USDT$/.test(sym)) continue;
      if (IGNORE_SYMBOLS.has(sym) || !isAllowedUsdtBaseAsset(base, { isBinanceSpot: true })) continue;
      if (!seen.has(sym)) {
        seen.add(sym);
        candidates.push({ sym, qv: quoteVolMap.get(sym) ?? 0 });
      }
    }
    let binancePairs = candidates
      .filter((c) => quoteVolMap.size === 0 || c.qv >= MIN_SPOT_24H_QUOTE_VOL_USDT)
      .sort((a, b) => b.qv - a.qv)
      .map((c) => c.sym);

    if (quoteVolMap.size > 0 && binancePairs.length < 25) {
      binancePairs = candidates
        .filter((c) => c.qv >= 500_000)
        .sort((a, b) => b.qv - a.qv)
        .slice(0, 80)
        .map((c) => c.sym);
    }

    if (binancePairs.length >= 25) {
      pairsCache.pairs = binancePairs;
      pairsCache.fetchedAtMs = Date.now();
      pairsCache.source = 'binance';
      workerMetrics.universeSize = binancePairs.length;
      console.log(
        `[Classic Worker] Universe refreshed: ${binancePairs.length} clean crypto USDT pairs (Binance Spot fallback >= $${(MIN_SPOT_24H_QUOTE_VOL_USDT / 1e6).toFixed(1)}M 24h vol)`
      );
      return binancePairs;
    }
  } catch (err) {
    console.warn(`[Classic Worker] Binance Spot universe fallback failed (${err?.message || err})`);
  }

  // 7. Final emergency fallback: preserve last valid cache if any, else hardcoded TOP_USDT_PAIRS
  if (Array.isArray(pairsCache.pairs) && pairsCache.pairs.length > 0) {
    workerMetrics.universeSize = pairsCache.pairs.length;
    return pairsCache.pairs;
  }
  const emergency = [...TOP_USDT_PAIRS];
  workerMetrics.universeSize = emergency.length;
  console.warn(`[Classic Worker] Using emergency fallback universe (${emergency.length} pairs)`);
  return emergency;
}

function intervalToBybit(interval) {
  switch (String(interval || '').trim()) {
    case '1m': return '1';
    case '3m': return '3';
    case '5m': return '5';
    case '15m': return '15';
    case '30m': return '30';
    case '1h': return '60';
    case '2h': return '120';
    case '4h': return '240';
    case '6h': return '360';
    case '12h': return '720';
    case '1d': return 'D';
    default: return '15';
  }
}

function intervalToMs(interval) {
  switch (String(interval || '').trim()) {
    case '1m': return 60_000;
    case '3m': return 180_000;
    case '5m': return 300_000;
    case '15m': return 900_000;
    case '30m': return 1_800_000;
    case '1h': return 3_600_000;
    case '2h': return 7_200_000;
    case '4h': return 14_400_000;
    case '6h': return 21_600_000;
    case '12h': return 43_200_000;
    case '1d': return 86_400_000;
    default: return 900_000;
  }
}

async function fetchBybitKlines(symbol, interval, { limit = 120, startTime } = {}) {
  if (bybitGeoBlocked) return [];
  const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 120));
  const tfMs = intervalToMs(interval);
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
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const url = `https://api.bybit.com/v5/market/kline?${params.toString()}`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      if (res.status === 451 || res.status === 403) {
        bybitGeoBlocked = true;
        return [];
      }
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

async function fetchBinanceFuturesKlines(symbol, interval, { limit = 120, startTime } = {}) {
  const upperSym = String(symbol || '').toUpperCase().trim();
  if (fapiGeoBlocked || (fapiInvalidSymbols.get(upperSym) || 0) > Date.now()) {
    return [];
  }
  const params = new URLSearchParams({
    symbol: upperSym,
    interval,
    limit: String(limit)
  });
  if (Number.isFinite(startTime) && startTime > 0) {
    params.set('startTime', String(Math.floor(startTime)));
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(`https://fapi.binance.com/fapi/v1/klines?${params.toString()}`, {
      signal: controller.signal
    });
    if (!res.ok) {
      if (res.status === 451 || res.status === 403) fapiGeoBlocked = true;
      if (res.status === 400) fapiInvalidSymbols.set(upperSym, Date.now() + SPOT_INVALID_TTL_MS);
      return [];
    }
    const raw = await res.json();
    if (!Array.isArray(raw)) return [];
    return raw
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
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

function intervalToOkx(interval) {
  switch (String(interval || '').trim()) {
    case '1m': return '1m';
    case '3m': return '3m';
    case '5m': return '5m';
    case '15m': return '15m';
    case '30m': return '30m';
    case '1h': return '1H';
    case '2h': return '2H';
    case '4h': return '4H';
    case '6h': return '6H';
    case '12h': return '12H';
    case '1d': return '1D';
    default: return '15m';
  }
}

function intervalToGate(interval) {
  switch (String(interval || '').trim()) {
    case '1m': return '1m';
    case '5m': return '5m';
    case '15m': return '15m';
    case '30m': return '30m';
    case '1h': return '1h';
    case '4h': return '4h';
    case '8h': return '8h';
    case '1d': return '1d';
    default: return '15m';
  }
}

async function fetchOkxKlines(symbol, interval, { limit = 120, startTime } = {}) {
  if (okxGeoBlocked) return [];
  const upperSym = String(symbol || '').toUpperCase().trim();
  if (!upperSym.endsWith('USDT')) return [];
  const base = upperSym.replace(/USDT$/, '');
  const instId = `${base}-USDT-SWAP`;
  const tfMs = intervalToMs(interval);
  const safeLimit = Math.max(1, Math.min(300, Number(limit) || 120));
  const params = new URLSearchParams({
    instId,
    bar: intervalToOkx(interval),
    limit: String(safeLimit)
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(`https://www.okx.com/api/v5/market/candles?${params.toString()}`, {
      signal: controller.signal
    });
    if (!res.ok) {
      if (res.status === 451 || res.status === 403) okxGeoBlocked = true;
      return [];
    }
    const json = await res.json();
    const rows = Array.isArray(json?.data) ? json.data : [];
    const mapped = rows
      .map((k) => {
        const openTime = Number(k[0]);
        const open = parseFloat(k[1]);
        const high = parseFloat(k[2]);
        const low = parseFloat(k[3]);
        const close = parseFloat(k[4]);
        const volume = parseFloat(k[6] || k[5]);
        const quoteVolume = parseFloat(k[7] || '0');
        return {
          openTime,
          open,
          high,
          low,
          close,
          volume: Number.isFinite(volume) ? volume : 0,
          closeTime: openTime + tfMs - 1,
          quoteVolume: Number.isFinite(quoteVolume) ? quoteVolume : 0,
          takerBuyBaseVol: close >= open ? (Number.isFinite(volume) ? volume * 0.52 : 0) : (Number.isFinite(volume) ? volume * 0.48 : 0)
        };
      })
      .filter((b) => Number.isFinite(b.openTime) && Number.isFinite(b.close) && b.close > 0)
      .sort((a, b) => a.openTime - b.openTime);
    if (Number.isFinite(startTime) && startTime > 0) {
      return mapped.filter((b) => b.openTime >= Math.floor(startTime));
    }
    return mapped;
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchGateKlines(symbol, interval, { limit = 120, startTime } = {}) {
  if (gateGeoBlocked) return [];
  const upperSym = String(symbol || '').toUpperCase().trim();
  if (!upperSym.endsWith('USDT')) return [];
  const base = upperSym.replace(/USDT$/, '');
  const contract = `${base}_USDT`;
  const tfMs = intervalToMs(interval);
  const safeLimit = Math.max(1, Math.min(2000, Number(limit) || 120));
  const params = new URLSearchParams({
    contract,
    interval: intervalToGate(interval),
    limit: String(safeLimit)
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(`https://api.gateio.ws/api/v4/futures/usdt/candlesticks?${params.toString()}`, {
      signal: controller.signal
    });
    if (!res.ok) {
      if (res.status === 451 || res.status === 403) gateGeoBlocked = true;
      return [];
    }
    const rows = await res.json();
    const mapped = (Array.isArray(rows) ? rows : [])
      .map((k) => {
        const openTime = Number(k.t) * 1000;
        const open = parseFloat(k.o);
        const high = parseFloat(k.h);
        const low = parseFloat(k.l);
        const close = parseFloat(k.c);
        const quoteVolume = parseFloat(k.sum || '0');
        const volume = close > 0 && Number.isFinite(quoteVolume) && quoteVolume > 0 ? quoteVolume / close : parseFloat(k.v || '0');
        return {
          openTime,
          open,
          high,
          low,
          close,
          volume: Number.isFinite(volume) ? volume : 0,
          closeTime: openTime + tfMs - 1,
          quoteVolume: Number.isFinite(quoteVolume) ? quoteVolume : 0,
          takerBuyBaseVol: close >= open ? (Number.isFinite(volume) ? volume * 0.52 : 0) : (Number.isFinite(volume) ? volume * 0.48 : 0)
        };
      })
      .filter((b) => Number.isFinite(b.openTime) && Number.isFinite(b.close) && b.close > 0)
      .sort((a, b) => a.openTime - b.openTime);
    if (Number.isFinite(startTime) && startTime > 0) {
      return mapped.filter((b) => b.openTime >= Math.floor(startTime));
    }
    return mapped;
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchBitgetKlines(symbol, interval, { limit = 120, startTime } = {}) {
  if (bitgetGeoBlocked) return [];
  const upperSym = String(symbol || '').toUpperCase().trim();
  if (!upperSym.endsWith('USDT')) return [];
  const tfMs = intervalToMs(interval);
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 120));
  const params = new URLSearchParams({
    productType: 'USDT-FUTURES',
    symbol: upperSym,
    granularity: intervalToOkx(interval),
    limit: String(safeLimit)
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(`https://api.bitget.com/api/v2/mix/market/candles?${params.toString()}`, {
      signal: controller.signal
    });
    if (!res.ok) {
      if (res.status === 451 || res.status === 403) bitgetGeoBlocked = true;
      return [];
    }
    const json = await res.json();
    const rows = Array.isArray(json?.data) ? json.data : [];
    const mapped = rows
      .map((k) => {
        const openTime = Number(k[0]);
        const open = parseFloat(k[1]);
        const high = parseFloat(k[2]);
        const low = parseFloat(k[3]);
        const close = parseFloat(k[4]);
        const volume = parseFloat(k[5]);
        const quoteVolume = parseFloat(k[6] || '0');
        return {
          openTime,
          open,
          high,
          low,
          close,
          volume: Number.isFinite(volume) ? volume : 0,
          closeTime: openTime + tfMs - 1,
          quoteVolume: Number.isFinite(quoteVolume) ? quoteVolume : 0,
          takerBuyBaseVol: close >= open ? (Number.isFinite(volume) ? volume * 0.52 : 0) : (Number.isFinite(volume) ? volume * 0.48 : 0)
        };
      })
      .filter((b) => Number.isFinite(b.openTime) && Number.isFinite(b.close) && b.close > 0)
      .sort((a, b) => a.openTime - b.openTime);
    if (Number.isFinite(startTime) && startTime > 0) {
      return mapped.filter((b) => b.openTime >= Math.floor(startTime));
    }
    return mapped;
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchBybitPricesMap(wantedSet) {
  const out = {};
  if (bybitGeoBlocked) return out;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch('https://api.bybit.com/v5/market/tickers?category=linear', {
      signal: controller.signal
    });
    if (!res.ok) {
      if (res.status === 451 || res.status === 403) bybitGeoBlocked = true;
      return out;
    }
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

async function fetchOkxPricesMap(wantedSet) {
  const out = {};
  if (okxGeoBlocked) return out;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch('https://www.okx.com/api/v5/market/tickers?instType=SWAP', {
      signal: controller.signal
    });
    if (!res.ok) {
      if (res.status === 451 || res.status === 403) okxGeoBlocked = true;
      return out;
    }
    const json = await res.json();
    for (const row of Array.isArray(json?.data) ? json.data : []) {
      const instId = String(row?.instId || '').toUpperCase();
      if (!instId.endsWith('-USDT-SWAP')) continue;
      const sym = `${instId.replace(/-USDT-SWAP$/, '')}USDT`;
      const p = parseFloat(row?.last);
      if (wantedSet.has(sym) && Number.isFinite(p) && p > 0) out[sym] = p;
    }
  } catch {
    // Non-fatal fallback
  } finally {
    clearTimeout(timeout);
  }
  return out;
}

async function fetchGatePricesMap(wantedSet) {
  const out = {};
  if (gateGeoBlocked) return out;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch('https://api.gateio.ws/api/v4/futures/usdt/tickers', {
      signal: controller.signal
    });
    if (!res.ok) {
      if (res.status === 451 || res.status === 403) gateGeoBlocked = true;
      return out;
    }
    const rows = await res.json();
    for (const row of Array.isArray(rows) ? rows : []) {
      const contract = String(row?.contract || '').toUpperCase();
      if (!contract.endsWith('_USDT')) continue;
      const sym = `${contract.replace(/_USDT$/, '')}USDT`;
      const p = parseFloat(row?.last);
      if (wantedSet.has(sym) && Number.isFinite(p) && p > 0) out[sym] = p;
    }
  } catch {
    // Non-fatal fallback
  } finally {
    clearTimeout(timeout);
  }
  return out;
}

async function fetchBitgetPricesMap(wantedSet) {
  const out = {};
  if (bitgetGeoBlocked) return out;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch('https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES', {
      signal: controller.signal
    });
    if (!res.ok) {
      if (res.status === 451 || res.status === 403) bitgetGeoBlocked = true;
      return out;
    }
    const json = await res.json();
    for (const row of Array.isArray(json?.data) ? json.data : []) {
      const sym = String(row?.symbol || '').toUpperCase();
      const p = parseFloat(row?.lastPr);
      if (wantedSet.has(sym) && Number.isFinite(p) && p > 0) out[sym] = p;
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
  if (!Array.isArray(symbols) || symbols.length === 0) return priceMap;
  const wanted = new Set(symbols);

  const fillFromSpot = async (needed) => {
    if (needed.length === 0) return;
    if (needed.length <= 40) {
      try {
        const query = encodeURIComponent(JSON.stringify(needed));
        const list = await fetchBinanceJson(`/api/v3/ticker/price?symbols=${query}`, { skipRetryOn400: true });
        if (Array.isArray(list)) {
          for (const item of list) {
            const p = parseFloat(item.price);
            if (item.symbol && Number.isFinite(p) && p > 0) priceMap[item.symbol] = p;
          }
        }
      } catch {
        // Fall through to full ticker fetch
      }
    }
    const stillMissing = needed.filter((s) => !(priceMap[s] > 0));
    if (stillMissing.length > 0) {
      try {
        const missingSet = new Set(stillMissing);
        const all = await fetchBinanceJson('/api/v3/ticker/price');
        if (Array.isArray(all)) {
          for (const item of all) {
            if (missingSet.has(item.symbol)) {
              const p = parseFloat(item.price);
              if (Number.isFinite(p) && p > 0) priceMap[item.symbol] = p;
            }
          }
        }
      } catch {
        // Non-fatal
      }
    }
  };

  const fillFromFutures = async (needed) => {
    if (fapiGeoBlocked || needed.length === 0) return;
    try {
      const neededSet = new Set(needed);
      const allFut = await fetchBinanceFuturesJson('/fapi/v1/ticker/price', { timeoutMs: 12_000 });
      if (Array.isArray(allFut)) {
        for (const item of allFut) {
          if (neededSet.has(item.symbol)) {
            const p = parseFloat(item.price);
            if (Number.isFinite(p) && p > 0) priceMap[item.symbol] = p;
          }
        }
      }
    } catch {
      // Non-fatal
    }
  };

  const fillFromMap = async (fn, needed) => {
    if (needed.length === 0) return;
    const map = await fn(new Set(needed));
    for (const [sym, p] of Object.entries(map)) {
      if (!(priceMap[sym] > 0)) priceMap[sym] = p;
    }
  };

  const steps =
    pairsCache.source === 'binance+bitget'
      ? [
          fillFromSpot,
          (m) => fillFromMap(fetchBitgetPricesMap, m),
          (m) => fillFromMap(fetchOkxPricesMap, m),
          (m) => fillFromMap(fetchGatePricesMap, m),
          fillFromFutures,
          (m) => fillFromMap(fetchBybitPricesMap, m)
        ]
      : pairsCache.source === 'okx'
      ? [
          (m) => fillFromMap(fetchOkxPricesMap, m),
          (m) => fillFromMap(fetchBitgetPricesMap, m),
          (m) => fillFromMap(fetchGatePricesMap, m),
          fillFromSpot,
          fillFromFutures,
          (m) => fillFromMap(fetchBybitPricesMap, m)
        ]
      : pairsCache.source === 'gate'
        ? [
            (m) => fillFromMap(fetchGatePricesMap, m),
            (m) => fillFromMap(fetchBitgetPricesMap, m),
            (m) => fillFromMap(fetchOkxPricesMap, m),
            fillFromSpot,
            fillFromFutures,
            (m) => fillFromMap(fetchBybitPricesMap, m)
          ]
        : pairsCache.source === 'bitget'
          ? [
              (m) => fillFromMap(fetchBitgetPricesMap, m),
              fillFromSpot,
              (m) => fillFromMap(fetchOkxPricesMap, m),
              (m) => fillFromMap(fetchGatePricesMap, m),
              fillFromFutures,
              (m) => fillFromMap(fetchBybitPricesMap, m)
            ]
          : pairsCache.source === 'binance'
            ? [
                fillFromSpot,
                (m) => fillFromMap(fetchBitgetPricesMap, m),
                (m) => fillFromMap(fetchOkxPricesMap, m),
                (m) => fillFromMap(fetchGatePricesMap, m),
                fillFromFutures,
                (m) => fillFromMap(fetchBybitPricesMap, m)
              ]
            : [
                fillFromFutures,
                (m) => fillFromMap(fetchBybitPricesMap, m),
                fillFromSpot,
                (m) => fillFromMap(fetchBitgetPricesMap, m),
                (m) => fillFromMap(fetchOkxPricesMap, m),
                (m) => fillFromMap(fetchGatePricesMap, m)
              ];

  for (const step of steps) {
    const missing = symbols.filter((s) => !(priceMap[s] > 0));
    if (missing.length === 0) break;
    await step(missing);
  }
  return priceMap;
}

/**
 * Fetches klines preferring the active universe source (Binance Futures -> Bybit Linear ->
 * OKX SWAP -> Gate.io Futures -> Bitget Futures -> Binance Vision Spot) with geo-block caching.
 * ALWAYS drops the still-forming unclosed candle (`bars.slice(0, -1)` / `closeTime > now`)
 * unless `includeOpen: true` is explicitly passed (used only for 1m intra-bar SL/TP wick monitoring).
 */
async function fetchKlines(symbol, interval, { limit = 120, startTime, includeOpen = false } = {}) {
  const upperSym = String(symbol || '').toUpperCase().trim();
  const params = new URLSearchParams({
    symbol: upperSym,
    interval,
    limit: String(limit)
  });
  if (Number.isFinite(startTime) && startTime > 0) {
    params.set('startTime', String(Math.floor(startTime)));
  }

  let parsed = [];
  let binanceErr = null;
  let bybitErr = null;

  const trySpot = async () => {
    const skipSpot = (spotInvalidSymbols.get(upperSym) || 0) > Date.now();
    if (skipSpot) return [];
    try {
      const raw = await fetchBinanceJson(`/api/v3/klines?${params.toString()}`, { skipRetryOn400: true });
      if (Array.isArray(raw)) {
        return raw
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
      if (err?.status === 400) {
        spotInvalidSymbols.set(upperSym, Date.now() + SPOT_INVALID_TTL_MS);
      }
    }
    return [];
  };

  const tryBybit = async () => {
    if (bybitGeoBlocked) return [];
    try {
      return await fetchBybitKlines(upperSym, interval, { limit, startTime });
    } catch (err) {
      bybitErr = err;
      return [];
    }
  };

  const tryFutures = async () => fetchBinanceFuturesKlines(upperSym, interval, { limit, startTime });
  const tryOkx = async () => fetchOkxKlines(upperSym, interval, { limit, startTime });
  const tryGate = async () => fetchGateKlines(upperSym, interval, { limit, startTime });
  const tryBitget = async () => fetchBitgetKlines(upperSym, interval, { limit, startTime });

  const order =
    pairsCache.source === 'binance+bitget'
      ? [trySpot, tryBitget, tryOkx, tryGate, tryBybit, tryFutures]
      : pairsCache.source === 'binance-futures' && !fapiGeoBlocked
      ? [tryFutures, trySpot, tryBitget, tryOkx, tryGate, tryBybit]
      : pairsCache.source === 'bybit' && !bybitGeoBlocked
        ? [tryBybit, trySpot, tryBitget, tryOkx, tryGate, tryFutures]
        : pairsCache.source === 'okx' && !okxGeoBlocked
          ? [tryOkx, trySpot, tryBitget, tryGate, tryBybit, tryFutures]
          : pairsCache.source === 'gate' && !gateGeoBlocked
            ? [tryGate, trySpot, tryBitget, tryOkx, tryBybit, tryFutures]
            : pairsCache.source === 'bitget' && !bitgetGeoBlocked
              ? [tryBitget, trySpot, tryOkx, tryGate, tryBybit, tryFutures]
              : [trySpot, tryBitget, tryOkx, tryGate, tryBybit, tryFutures];

  for (const fn of order) {
    if (parsed.length > 0) break;
    parsed = await fn();
  }

  if (parsed.length === 0 && bybitErr) {
    throw bybitErr;
  }
  if (parsed.length === 0 && binanceErr && binanceErr.status !== 400) {
    throw binanceErr;
  }

  if (includeOpen || parsed.length <= 1) return parsed;
  const nowMs = Date.now();
  const closed = parsed.filter((b) => !Number.isFinite(b.closeTime) || b.closeTime <= nowMs);
  return closed.length < parsed.length ? closed : parsed.slice(0, -1);
}

/**
 * Fetches live Binance Futures funding rate (%) and recent 15m Open Interest change (%).
 * Soft fail-open so spot-only pairs or transient network timeouts never block scanning.
 */
async function fetchFuturesSentiment(symbol) {
  const result = { fundingRatePct: null, oiChangePct: null, topLongShortRatio: null, source: 'BINANCE' };
  const safeFetchJson = async (url) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4_000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  };

  if (!fapiGeoBlocked) {
    try {
      const [prem, oiHist, topLs] = await Promise.all([
        safeFetchJson(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${encodeURIComponent(symbol)}`),
        safeFetchJson(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${encodeURIComponent(symbol)}&period=15m&limit=5`),
        safeFetchJson(`https://fapi.binance.com/futures/data/topLongShortAccountRatio?symbol=${encodeURIComponent(symbol)}&period=15m&limit=1`)
      ]);
      if (prem && prem.lastFundingRate !== undefined) {
        const fr = Number(prem.lastFundingRate);
        if (Number.isFinite(fr)) result.fundingRatePct = Number((fr * 100).toFixed(4));
      }
      if (Array.isArray(oiHist) && oiHist.length >= 2) {
        const firstOi = Number(oiHist[0]?.sumOpenInterestValue || oiHist[0]?.sumOpenInterest);
        const lastOi = Number(oiHist[oiHist.length - 1]?.sumOpenInterestValue || oiHist[oiHist.length - 1]?.sumOpenInterest);
        if (Number.isFinite(firstOi) && firstOi > 0 && Number.isFinite(lastOi)) {
          result.oiChangePct = Number((((lastOi - firstOi) / firstOi) * 100).toFixed(2));
        }
      }
      if (Array.isArray(topLs) && topLs.length > 0) {
        const ratio = Number(topLs[0]?.longShortRatio);
        if (Number.isFinite(ratio) && ratio > 0) {
          result.topLongShortRatio = Number(ratio.toFixed(3));
        }
      }
    } catch {
      // Non-fatal soft fail-open
    }
  }

  // Fallback 1: Bitget + OKX (both globally accessible from GitHub Actions US runners)
  if ((result.fundingRatePct === null || result.oiChangePct === null || result.topLongShortRatio === null) && (!bitgetGeoBlocked || !okxGeoBlocked)) {
    const base = String(symbol || '').toUpperCase().replace(/USDT$/, '');
    const okxSwapId = `${base}-USDT-SWAP`;
    const [bgFund, okxFund, okxOiH, okxLs] = await Promise.all([
      result.fundingRatePct === null && !bitgetGeoBlocked
        ? safeFetchJson(`https://api.bitget.com/api/v2/mix/market/current-fund-rate?productType=USDT-FUTURES&symbol=${encodeURIComponent(symbol)}`)
        : Promise.resolve(null),
      result.fundingRatePct === null && !okxGeoBlocked
        ? safeFetchJson(`https://www.okx.com/api/v5/public/funding-rate?instId=${encodeURIComponent(okxSwapId)}`)
        : Promise.resolve(null),
      result.oiChangePct === null && !okxGeoBlocked
        ? safeFetchJson(`https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history?ccy=${encodeURIComponent(base)}&period=15m&limit=6`)
        : Promise.resolve(null),
      result.topLongShortRatio === null && !okxGeoBlocked
        ? safeFetchJson(`https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${encodeURIComponent(base)}&period=5m`)
        : Promise.resolve(null)
    ]);
    let usedAlt = false;
    const bgFr = bgFund?.data?.[0]?.fundingRate;
    if (result.fundingRatePct === null && bgFr !== undefined && Number.isFinite(Number(bgFr))) {
      result.fundingRatePct = Number((Number(bgFr) * 100).toFixed(4));
      usedAlt = true;
    }
    const okxFr = okxFund?.data?.[0]?.fundingRate;
    if (result.fundingRatePct === null && okxFr !== undefined && Number.isFinite(Number(okxFr))) {
      result.fundingRatePct = Number((Number(okxFr) * 100).toFixed(4));
      usedAlt = true;
    }
    if (result.oiChangePct === null && Array.isArray(okxOiH?.data) && okxOiH.data.length >= 2) {
      const newest = Number(okxOiH.data[0]?.[3] || okxOiH.data[0]?.[2]);
      const oldest = Number(okxOiH.data[okxOiH.data.length - 1]?.[3] || okxOiH.data[okxOiH.data.length - 1]?.[2]);
      if (Number.isFinite(oldest) && oldest > 0 && Number.isFinite(newest)) {
        result.oiChangePct = Number((((newest - oldest) / oldest) * 100).toFixed(2));
        usedAlt = true;
      }
    }
    if (result.topLongShortRatio === null && Array.isArray(okxLs?.data) && okxLs.data[0]?.[1]) {
      const ratio = Number(okxLs.data[0][1]);
      if (Number.isFinite(ratio) && ratio > 0) {
        result.topLongShortRatio = Number(ratio.toFixed(3));
        usedAlt = true;
      }
    }
    if (usedAlt) {
      result.source = fapiGeoBlocked ? 'BITGET+OKX' : 'BINANCE+BITGET+OKX';
    }
  }

  // Fallback 2: Bybit (skipped cleanly if geo-blocked)
  if (!bybitGeoBlocked && (result.fundingRatePct === null || result.oiChangePct === null || result.topLongShortRatio === null)) {
    const bybit = await fetchBybitFuturesSentimentFallback(symbol, 4500);
    let usedBybit = false;
    if (result.fundingRatePct === null && bybit.fundingRatePct !== null) {
      result.fundingRatePct = bybit.fundingRatePct;
      usedBybit = true;
    }
    if (result.oiChangePct === null && bybit.oiChangePct !== null) {
      result.oiChangePct = bybit.oiChangePct;
      usedBybit = true;
    }
    if (result.topLongShortRatio === null && bybit.topLongShortRatio !== null) {
      result.topLongShortRatio = bybit.topLongShortRatio;
      usedBybit = true;
    }
    if (usedBybit) {
      result.source = result.source === 'BINANCE' ? 'BINANCE+BYBIT' : `${result.source}+BYBIT`;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Classic Multi-Timeframe Technical Analysis Engine (Completed Bars Only)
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

function calcRsiSeries(closes, period = 14) {
  if (!closes.length) return [];
  const out = new Array(closes.length).fill(50);
  if (closes.length <= period) return out;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function calcRsi(closes, period = 14) {
  const s = calcRsiSeries(closes, period);
  return s.length ? s[s.length - 1] : 50;
}

function computeShortTermCvd4(candles) {
  if (!Array.isArray(candles) || candles.length === 0) return 0;
  let cvd4 = 0;
  for (const b of candles.slice(-4)) {
    const vol = Number(b.volume || 0);
    const takerBuy = Number(b.takerBuyBaseVol || 0);
    const delta = takerBuy > 0 ? 2 * takerBuy - vol : b.close >= b.open ? vol * 0.12 : -vol * 0.12;
    cvd4 += delta;
  }
  return cvd4;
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

function calcAtr(candles, period = 14) {
  if (candles.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];
    const prev = candles[i - 1];
    trs.push(Math.max(curr.high - curr.low, Math.abs(curr.high - prev.close), Math.abs(curr.low - prev.close)));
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
    trs.push(Math.max(curr.high - curr.low, Math.abs(curr.high - prev.close), Math.abs(curr.low - prev.close)));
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
  if (!dxList.length) return { adx: 0, prevAdx: 0, adxRising: false, plusDi: 0, minusDi: 0 };
  let avgDx = dxList[0];
  let prevAvgDx = dxList[0];
  for (let i = 0; i < dxList.length; i++) {
    prevAvgDx = avgDx;
    avgDx = i < period ? (avgDx * i + dxList[i]) / (i + 1) : (avgDx * (period - 1) + dxList[i]) / period;
  }
  const finalAdx = Number.isFinite(avgDx) ? avgDx : 0;
  const finalPrev = Number.isFinite(prevAvgDx) ? prevAvgDx : finalAdx;
  return {
    adx: finalAdx,
    prevAdx: finalPrev,
    adxRising: finalAdx >= finalPrev,
    plusDi: Number.isFinite(lastPlusDi) ? lastPlusDi : 0,
    minusDi: Number.isFinite(lastMinusDi) ? lastMinusDi : 0
  };
}

/**
 * SuperTrend direction on completed bars (1 = BULLISH, -1 = BEARISH).
 * Replaces noisy Taker Flow / Bollinger chasing with volatility-adjusted trend structure.
 */
function calcSuperTrendDir(candles, period = 10, mult = 3.0) {
  if (!Array.isArray(candles) || candles.length < period + 2) return 0;
  const slice = candles.slice(-80);
  const trs = [slice[0].high - slice[0].low];
  for (let i = 1; i < slice.length; i++) {
    trs.push(
      Math.max(
        slice[i].high - slice[i].low,
        Math.abs(slice[i].high - slice[i - 1].close),
        Math.abs(slice[i].low - slice[i - 1].close)
      )
    );
  }
  let atrVal = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  let upper = 0;
  let lower = 0;
  let trend = 1;
  for (let i = period; i < slice.length; i++) {
    atrVal = (atrVal * (period - 1) + trs[i]) / period;
    const hl2 = (slice[i].high + slice[i].low) / 2;
    const bu = hl2 + mult * atrVal;
    const bl = hl2 - mult * atrVal;
    upper = i === period || bu < upper || slice[i - 1].close > upper ? bu : upper;
    lower = i === period || bl > lower || slice[i - 1].close < lower ? bl : lower;
    if (slice[i].close > upper) trend = 1;
    else if (slice[i].close < lower) trend = -1;
  }
  return trend;
}

/**
 * Evaluates BTC Dump/Pump Guard strictly on COMPLETED candles.
 * Compares the last completed BTC bar's volume against the prior 20 completed bars.
 */
function evaluateBtcCompletedGuard(btcCompleted15m, btcCompleted1h) {
  let btcTrendBias = 0;
  let vetoLong = false;
  let vetoShort = false;
  let drop1BarPct = 0;
  let drop4BarPct = 0;
  let volRatio = 1.0;

  if (Array.isArray(btcCompleted15m) && btcCompleted15m.length >= 21) {
    const curr = btcCompleted15m[btcCompleted15m.length - 1];
    const prev1 = btcCompleted15m[btcCompleted15m.length - 2];
    const prev4 = btcCompleted15m[btcCompleted15m.length - 5];
    drop1BarPct = prev1.close > 0 ? ((curr.close - prev1.close) / prev1.close) * 100 : 0;
    drop4BarPct = prev4.close > 0 ? ((curr.close - prev4.close) / prev4.close) * 100 : 0;

    const prior20 = btcCompleted15m.slice(-21, -1);
    const avgVol20 = prior20.reduce((sum, b) => sum + b.volume, 0) / prior20.length;
    volRatio = avgVol20 > 0 ? curr.volume / avgVol20 : 1.0;

    vetoLong = (drop1BarPct <= -0.60 || drop4BarPct <= -1.25) && volRatio >= 1.25;
    vetoShort = (drop1BarPct >= 0.55 || drop4BarPct >= 1.10) && volRatio >= 1.10;
  }

  if (Array.isArray(btcCompleted15m) && btcCompleted15m.length >= 55 && Array.isArray(btcCompleted1h) && btcCompleted1h.length >= 55) {
    const btc15m = analyzeSingleTimeframe(btcCompleted15m);
    const btc1h = analyzeSingleTimeframe(btcCompleted1h);
    btcTrendBias = btc15m.bias * 0.4 + btc1h.bias * 0.6;
  }

  return {
    btcTrendBias,
    vetoLong,
    vetoShort,
    drop1BarPct: Number(drop1BarPct.toFixed(3)),
    drop4BarPct: Number(drop4BarPct.toFixed(3)),
    volRatio: Number(volRatio.toFixed(2))
  };
}

function analyzeSingleTimeframe(candles) {
  if (!candles || candles.length < 55) {
    return {
      bias: 0,
      rsi: 50,
      prevRsi: 50,
      currBodyPct: 0,
      currBullReclaim: false,
      currBearReclaim: false,
      cvd4: 0,
      atrPct: 1.5,
      volumeSpike: 1,
      ema21DistAtr: 0,
      ribbonBull: false,
      ribbonBear: false,
      superTrendDir: 0,
      macdHist: 0,
      macdPrevHist: 0,
      reasons: []
    };
  }
  const closes = candles.map((c) => c.close);
  const lastClose = closes[closes.length - 1];
  const e9 = calcEmaSeries(closes, 9).at(-1);
  const e21 = calcEmaSeries(closes, 21).at(-1);
  const e50 = calcEmaSeries(closes, 50).at(-1);
  const rsiSeries = calcRsiSeries(closes, 14);
  const rsi = rsiSeries.at(-1) ?? 50;
  const prevRsi = rsiSeries.length >= 2 ? rsiSeries[rsiSeries.length - 2] : rsi;
  const currBar = candles[candles.length - 1];
  const prevBar = candles.length >= 2 ? candles[candles.length - 2] : currBar;
  const currBodyPct = currBar && currBar.open > 0 ? (Math.abs(currBar.close - currBar.open) / currBar.open) * 100 : 0;
  const currBullReclaim = Boolean(currBar && prevBar && currBar.close > currBar.open && currBar.close > prevBar.high);
  const currBearReclaim = Boolean(currBar && prevBar && currBar.close < currBar.open && currBar.close < prevBar.low);
  const cvd4 = computeShortTermCvd4(candles);
  const atr = calcAtr(candles, 14);
  const atrPct = lastClose > 0 ? (atr / lastClose) * 100 : 1.5;
  const superTrendDir = calcSuperTrendDir(candles, 10, 3.0);
  const macdInfo = calcMacd(closes);

  // Compare last COMPLETED candle's volume against the prior 20 COMPLETED candles (Median resists single-bar spike skew)
  const prior20 = candles.length >= 21 ? candles.slice(-21, -1) : candles.slice(-20);
  const prior20Vols = prior20.map((c) => c.volume).filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  const medVol20 =
    prior20Vols.length === 0
      ? 0
      : prior20Vols.length % 2 === 1
      ? prior20Vols[Math.floor(prior20Vols.length / 2)]
      : (prior20Vols[prior20Vols.length / 2 - 1] + prior20Vols[prior20Vols.length / 2]) / 2;
  const latestVol = candles[candles.length - 1].volume;
  const volumeSpike = medVol20 > 0 ? latestVol / medVol20 : 1;

  let bias = 0;
  const reasons = [];

  if (e9 > e21 && e21 > e50 && lastClose > e21) {
    bias += 40;
    reasons.push('EMA Ribbon Bullish');
  } else if (e9 < e21 && e21 < e50 && lastClose < e21) {
    bias -= 40;
    reasons.push('EMA Ribbon Bearish');
  } else if (e21 > e50 && lastClose > e50) {
    bias += 24;
  } else if (e21 < e50 && lastClose < e50) {
    bias -= 24;
  } else if (e9 > e21) {
    bias += 16;
  } else if (e9 < e21) {
    bias -= 16;
  }

  if (superTrendDir === 1) {
    bias += 30;
    reasons.push('SuperTrend Bullish');
  } else if (superTrendDir === -1) {
    bias -= 30;
    reasons.push('SuperTrend Bearish');
  }

  if (prevRsi <= MAX_RSI_PULLBACK_LONG && rsi > prevRsi && currBullReclaim) {
    bias += 20;
    reasons.push(`RSI ${prevRsi.toFixed(0)}→${rsi.toFixed(0)} Dip Curl`);
  } else if (prevRsi >= MIN_RSI_PULLBACK_SHORT && rsi < prevRsi && currBearReclaim) {
    bias -= 20;
    reasons.push(`RSI ${prevRsi.toFixed(0)}→${rsi.toFixed(0)} Rally Curl`);
  }

  if (macdInfo.hist >= macdInfo.prevHist) {
    bias += 10;
  } else {
    bias -= 10;
  }

  if (volumeSpike >= MIN_VOLUME_RATIO && volumeSpike <= MAX_VOLUME_RATIO) {
    reasons.push(`Vol ${volumeSpike.toFixed(2)}x`);
  }

  const ema21DistAtr = atr > 0 ? (lastClose - e21) / atr : 0;
  const ribbonBull = e21 > e50 && lastClose > e50;
  const ribbonBear = e21 < e50 && lastClose < e50;

  return {
    bias: Math.max(-100, Math.min(100, bias)),
    rsi,
    prevRsi,
    currBodyPct,
    currBullReclaim,
    currBearReclaim,
    cvd4,
    atrPct,
    volumeSpike,
    ema21DistAtr,
    ribbonBull,
    ribbonBear,
    superTrendDir,
    macdHist: macdInfo.hist,
    macdPrevHist: macdInfo.prevHist,
    reasons
  };
}

function evaluateDirectionCandidate(symbol, tf15m, tf1h, tf4h, k15m, k1h, k4h, livePrice, targetDirection) {
  const isLongDir = targetDirection === 'LONG';
  const sequenceUsed = isLongDir ? 'LONG_SEQUENCE' : 'SHORT_SEQUENCE';

  const closes1h = k1h.map((c) => c.close);
  const e21_1h = closes1h.length >= 21 ? calcEmaSeries(closes1h, 21).at(-1) : 0;
  const e50_1h = closes1h.length >= 50 ? calcEmaSeries(closes1h, 50).at(-1) : 0;
  const e200_1h = closes1h.length >= 200 ? calcEmaSeries(closes1h, 200).at(-1) : e50_1h;
  const last1h = closes1h.at(-1) || 0;
  const htf1hBullish = closes1h.length >= 50 && e21_1h > e50_1h && last1h > e50_1h;
  const htf1hBearish = closes1h.length >= 50 && e21_1h < e50_1h && last1h < e50_1h;
  const htf1hTrend = htf1hBullish ? 'BULLISH' : htf1hBearish ? 'BEARISH' : 'MIXED';
  const ema200Aligned1h = isLongDir ? last1h > e200_1h : last1h < e200_1h;

  const closes4h = k4h.map((c) => c.close);
  const e21_4h = closes4h.length >= 21 ? calcEmaSeries(closes4h, 21).at(-1) : 0;
  const e50_4h = closes4h.length >= 50 ? calcEmaSeries(closes4h, 50).at(-1) : 0;
  const last4h = closes4h.at(-1) || 0;
  const htf4hBullish = closes4h.length >= 50 && e21_4h > e50_4h && last4h > e50_4h;
  const htf4hBearish = closes4h.length >= 50 && e21_4h < e50_4h && last4h < e50_4h;
  const htf4hTrend = htf4hBullish ? 'BULLISH' : htf4hBearish ? 'BEARISH' : 'MIXED';
  const htf4hConfluence = isLongDir ? (closes4h.length >= 50 && e21_4h > e50_4h) : (closes4h.length >= 50 && e21_4h < e50_4h);

  const htfOk = isLongDir ? htf1hBullish : htf1hBearish;
  const pullbackSnapbackOk = isLongDir
    ? tf15m.prevRsi <= MAX_RSI_PULLBACK_LONG &&
      tf15m.rsi > tf15m.prevRsi &&
      tf15m.currBullReclaim &&
      tf15m.currBodyPct <= MAX_PULLBACK_BODY_PCT
    : tf15m.prevRsi >= MIN_RSI_PULLBACK_SHORT &&
      tf15m.rsi < tf15m.prevRsi &&
      tf15m.currBearReclaim &&
      tf15m.currBodyPct <= MAX_PULLBACK_BODY_PCT;
  const cvd4Aligned = isLongDir ? tf15m.cvd4 > 0 : tf15m.cvd4 < 0;
  const macdAligned = isLongDir
    ? tf15m.macdHist >= tf15m.macdPrevHist
    : tf15m.macdHist <= tf15m.macdPrevHist;

  const adxInfo15m = calcAdxDetails(k15m, 14);
  const signedEma21DistAtr15m = isLongDir ? tf15m.ema21DistAtr : -tf15m.ema21DistAtr;
  const ribbonAligned15m = isLongDir ? tf15m.ribbonBull : tf15m.ribbonBear;
  const dualSuperTrendAligned =
    (isLongDir && tf15m.superTrendDir === 1 && tf1h.superTrendDir === 1) ||
    (!isLongDir && tf15m.superTrendDir === -1 && tf1h.superTrendDir === -1);
  const adxExhausted = Number.isFinite(adxInfo15m.adx) && adxInfo15m.adx >= 42 && !adxInfo15m.adxRising;
  const adxHealthy = Number.isFinite(adxInfo15m.adx) && (adxInfo15m.adx >= 18 || (adxInfo15m.adx >= 15 && adxInfo15m.adxRising)) && !adxExhausted;
  const volSweetSpot = Number.isFinite(tf15m.volumeSpike) && tf15m.volumeSpike >= 0.95 && tf15m.volumeSpike <= 2.8;

  let confluenceConditionsMet = 0;
  if (htfOk) confluenceConditionsMet++;
  if (pullbackSnapbackOk) confluenceConditionsMet++;
  if (cvd4Aligned) confluenceConditionsMet++;
  if (tf15m.atrPct >= MIN_ATR14_PCT_FOR_5X && tf15m.atrPct <= MAX_ATR14_PCT_FOR_5X) confluenceConditionsMet++;
  if (tf15m.volumeSpike >= MIN_VOLUME_RATIO && tf15m.volumeSpike <= MAX_VOLUME_RATIO) confluenceConditionsMet++;

  const avgAtrPct = (tf15m.atrPct + tf1h.atrPct) / 2;
  const structuralOk = htfOk && pullbackSnapbackOk;
  const isVerifiedInstitutional = structuralOk && cvd4Aligned && adxHealthy;
  const diOrStAligned = isLongDir
    ? (ribbonAligned15m || tf15m.superTrendDir === 1 || adxInfo15m.plusDi >= adxInfo15m.minusDi)
    : (ribbonAligned15m || tf15m.superTrendDir === -1 || adxInfo15m.minusDi >= adxInfo15m.plusDi);
  // Rebalanced Base TA Score (max 90; counter-trend 15m setups no longer auto-score 90%)
  const rawScore = Math.round(
    36 +
      (htfOk ? 14 : 0) +
      (pullbackSnapbackOk ? 14 : 0) +
      (cvd4Aligned ? 4 : 0) +
      (htf4hConfluence ? 5 : 0) +
      (macdAligned ? 5 : 0) +
      (adxHealthy ? 4 : 0) +
      (volSweetSpot ? 4 : 0) +
      (diOrStAligned ? 4 : 0)
  );
  const score = normalizeScorePct(
    structuralOk
      ? Math.max(76, Math.min(90, rawScore))
      : Math.max(0, Math.min(72, rawScore))
  );

  // Compute 90-bar Volume Profile levels for telemetry & DeltaRiver context
  let vpPocPrice = 0;
  let vpVahPrice = 0;
  let vpValPrice = 0;
  const vpBars = Array.isArray(k15m) ? k15m.slice(-90) : [];
  if (vpBars.length >= 15) {
    const lo = Math.min(...vpBars.map((b) => b.low));
    const hi = Math.max(...vpBars.map((b) => b.high));
    const step = Math.max((hi - lo) / 24, 1e-12);
    const acc = Array.from({ length: 24 }, (_, idx) => ({ mid: lo + (idx + 0.5) * step, vol: 0 }));
    for (const b of vpBars) {
      const mid = (b.high + b.low + b.close) / 3;
      const idx = Math.max(0, Math.min(23, Math.floor((mid - lo) / step)));
      acc[idx].vol += Math.max(0, b.volume);
    }
    const totVol = acc.reduce((s, r) => s + r.vol, 0);
    if (totVol > 0) {
      let pocIdx = 0;
      for (let i = 1; i < acc.length; i++) if (acc[i].vol > acc[pocIdx].vol) pocIdx = i;
      let va = acc[pocIdx].vol;
      let lIdx = pocIdx;
      let hIdx = pocIdx;
      while (va < totVol * 0.7 && (lIdx > 0 || hIdx < acc.length - 1)) {
        const lv = lIdx > 0 ? acc[lIdx - 1].vol : -1;
        const hv = hIdx < acc.length - 1 ? acc[hIdx + 1].vol : -1;
        if (hv >= lv && hIdx < acc.length - 1) { hIdx++; va += hv; }
        else if (lIdx > 0) { lIdx--; va += lv; }
        else break;
      }
      vpPocPrice = acc[pocIdx].mid;
      vpVahPrice = lo + (hIdx + 1) * step;
      vpValPrice = lo + lIdx * step;
    }
  }

  const volumeRatio = tf15m.volumeSpike;
  const combinedReasons = [];
  if (htfOk) combinedReasons.push(`1H EMA21/50 ${isLongDir ? 'Uptrend' : 'Downtrend'}`);
  if (pullbackSnapbackOk) combinedReasons.push(`15m RSI(${tf15m.prevRsi.toFixed(0)}→${tf15m.rsi.toFixed(0)}) Reclaim`);
  if (cvd4Aligned) combinedReasons.push('4-Bar CVD Flow');

  return {
    symbol,
    pair: `${symbol.replace(/USDT$/, '')}/USDT`,
    livePrice,
    direction: targetDirection,
    sequenceUsed,
    analysisSentiment: isLongDir ? 'Bullish' : 'Bearish',
    score,
    adx15m: adxInfo15m.adx,
    adxPrev15m: adxInfo15m.prevAdx,
    adxRising15m: adxInfo15m.adxRising,
    adxExhausted,
    plusDi15m: adxInfo15m.plusDi,
    minusDi15m: adxInfo15m.minusDi,
    rsi15m: tf15m.rsi,
    prevRsi15m: tf15m.prevRsi,
    currBodyPct15m: tf15m.currBodyPct,
    pullbackSnapbackOk,
    cvd4Aligned,
    cvd4: tf15m.cvd4,
    atr15mPct: tf15m.atrPct,
    ema21DistAtr15m: signedEma21DistAtr15m,
    ribbonAligned15m,
    ema200Aligned1h,
    st15m: tf15m.superTrendDir,
    st1h: tf1h.superTrendDir,
    dualSuperTrendAligned,
    macdHist: tf15m.macdHist,
    macdPrevHist: tf15m.macdPrevHist,
    macdAligned,
    htf1hTrend,
    htf4hTrend,
    avgAtrPct,
    volumeRatio,
    vpPocPrice,
    vpVahPrice,
    vpValPrice,
    confluenceConditionsMet,
    isVerifiedInstitutional,
    reasonBreakdown: combinedReasons.slice(0, 3).join(' | ') || `${sequenceUsed} +12.0% Net Core`,
    timeframe: ENTRY_TIMEFRAME
  };
}

function evaluateLongSequence(symbol, k15m, k1h, k4h, livePrice, precomputed = null) {
  const tf15m = precomputed?.tf15m || analyzeSingleTimeframe(k15m);
  const tf1h = precomputed?.tf1h || analyzeSingleTimeframe(k1h);
  const tf4h = precomputed?.tf4h || analyzeSingleTimeframe(k4h);
  return evaluateDirectionCandidate(symbol, tf15m, tf1h, tf4h, k15m, k1h, k4h, livePrice, 'LONG');
}

function evaluateShortSequence(symbol, k15m, k1h, k4h, livePrice, precomputed = null) {
  const tf15m = precomputed?.tf15m || analyzeSingleTimeframe(k15m);
  const tf1h = precomputed?.tf1h || analyzeSingleTimeframe(k1h);
  const tf4h = precomputed?.tf4h || analyzeSingleTimeframe(k4h);
  return evaluateDirectionCandidate(symbol, tf15m, tf1h, tf4h, k15m, k1h, k4h, livePrice, 'SHORT');
}

function evaluateSpecialistGateSet(analysis, symbol, btcGuard, options = {}) {
  const allowTriadPromotion = Boolean(options?.allowTriadPromotion);

  // 1. 1H EMA21 > EMA50 & close > EMA50 (LONG) or inverse (SHORT)
  const htfAligned =
    (analysis.direction === 'LONG' && analysis.htf1hTrend === 'BULLISH') ||
    (analysis.direction === 'SHORT' && analysis.htf1hTrend === 'BEARISH');
  if (!htfAligned) return 'Htf';

  // 2. 15m Dip/Rally Snapback Reclaim (RSI curl <=47 LONG / >=53 SHORT + close > prevHigh / < prevLow + body <= 1.90%)
  if (!analysis.pullbackSnapbackOk) return 'Rsi';

  // Note: 4-bar candle cvd4 is kept as a +4 score bonus only (not a hard veto),
  // because live aggTrades DeltaRiver + Bookmap + CoinGlass verify real order flow.

  // 3. Completed BTC Dump/Pump Guard + Macro BTC Bias vs Counter-Trend 15m Guard
  if (symbol !== 'BTCUSDT' && analysis.direction === 'LONG' && btcGuard.vetoLong) {
    return 'BtcGuard';
  }
  if (symbol !== 'BTCUSDT' && analysis.direction === 'SHORT' && btcGuard.vetoShort) {
    return 'BtcGuard';
  }
  const btcBiasVal = Number(btcGuard?.btcTrendBias || 0);
  if (symbol !== 'BTCUSDT' && analysis.direction === 'LONG' && btcBiasVal <= -60 && (analysis.st15m !== 1 || !analysis.ribbonAligned15m)) {
    return 'BtcGuard';
  }
  if (symbol !== 'BTCUSDT' && analysis.direction === 'SHORT' && btcBiasVal >= 60 && (analysis.st15m !== -1 || !analysis.ribbonAligned15m)) {
    return 'BtcGuard';
  }

  // 4. Volume & ATR% Band (matched to -25% SL / +12% TP at 5x leverage)
  const minVol = allowTriadPromotion && analysis.pullbackSnapbackOk ? 0.55 : MIN_VOLUME_RATIO;
  if (!Number.isFinite(analysis.volumeRatio) || analysis.volumeRatio < minVol || analysis.volumeRatio > MAX_VOLUME_RATIO) {
    return 'Vol';
  }
  const maxAtrAllowed =
    allowTriadPromotion && analysis.pullbackSnapbackOk && analysis.score >= 86
      ? 2.10
      : MAX_ATR14_PCT_FOR_5X;
  if (!Number.isFinite(analysis.atr15mPct) || analysis.atr15mPct < MIN_ATR14_PCT_FOR_5X || analysis.atr15mPct > maxAtrAllowed) {
    return 'Atr';
  }

  // 5. Minimum ADX Trend & Directional Control (filters dead chop without lagging MACD hard vetoes)
  const adxVal = Number(analysis.adx15m);
  const adxHealthyForEntry = Number.isFinite(adxVal) && (adxVal >= 16 || (adxVal >= 14 && analysis.adxRising15m));
  if (!adxHealthyForEntry) return 'Adx';
  if (analysis.adxExhausted) return 'Exh';
  const plusDi = Number(analysis.plusDi15m || 0);
  const minusDi = Number(analysis.minusDi15m || 0);
  if (analysis.direction === 'LONG' && minusDi > plusDi * 1.25 && analysis.st15m !== 1 && !analysis.ribbonAligned15m) {
    return 'Adx';
  }
  if (analysis.direction === 'SHORT' && plusDi > minusDi * 1.25 && analysis.st15m !== -1 && !analysis.ribbonAligned15m) {
    return 'Adx';
  }
  // Note: MACD histogram is kept as a +5 score bonus only (lagging derivative removed as hard veto).

  const requiredScore = allowTriadPromotion ? 76 : (analysis.direction === 'SHORT' ? MIN_SCORE_SHORT : MIN_SCORE_LONG);
  if (analysis.score < requiredScore || (!allowTriadPromotion && !analysis.isVerifiedInstitutional && analysis.score < 84)) {
    return 'Confluence';
  }

  return null;
}

async function evaluateLongSpecialist(snapshot) {
  const { symbol, k15m, k1h, k4h, livePrice, tf15m, tf1h, tf4h, btcGuard } = snapshot;
  const candidate = evaluateLongSequence(symbol, k15m, k1h, k4h, livePrice, { tf15m, tf1h, tf4h });
  const rejectedReason = btcGuard ? evaluateSpecialistGateSet(candidate, symbol, btcGuard) : null;
  const triadNearMissOk =
    Boolean(btcGuard) &&
    candidate.pullbackSnapbackOk &&
    (rejectedReason === 'Vol' || rejectedReason === 'Confluence' || (rejectedReason === 'Atr' && Number(candidate.score) >= 88 && Number(candidate.atr15mPct) <= 1.45) || (rejectedReason === 'Macd' && Number(candidate.adx15m) >= 20)) &&
    evaluateSpecialistGateSet(candidate, symbol, btcGuard, { allowTriadPromotion: true }) === null;
  return { candidate, rejectedReason, triadNearMissOk, passed: rejectedReason === null };
}

async function evaluateShortSpecialist(snapshot) {
  const { symbol, k15m, k1h, k4h, livePrice, tf15m, tf1h, tf4h, btcGuard } = snapshot;
  const candidate = evaluateShortSequence(symbol, k15m, k1h, k4h, livePrice, { tf15m, tf1h, tf4h });
  const rejectedReason = btcGuard ? evaluateSpecialistGateSet(candidate, symbol, btcGuard) : null;
  const triadNearMissOk =
    Boolean(btcGuard) &&
    candidate.pullbackSnapbackOk &&
    (rejectedReason === 'Vol' || rejectedReason === 'Confluence' || (rejectedReason === 'Atr' && Number(candidate.score) >= 88 && Number(candidate.atr15mPct) <= 1.45) || (rejectedReason === 'Macd' && Number(candidate.adx15m) >= 20)) &&
    evaluateSpecialistGateSet(candidate, symbol, btcGuard, { allowTriadPromotion: true }) === null;
  return { candidate, rejectedReason, triadNearMissOk, passed: rejectedReason === null };
}

function resolveSameCycleSpecialistConflict(longSpec, shortSpec, mode = CONFLICT_RESOLUTION_MODE, scoreMargin = CONFLICT_SCORE_MARGIN) {
  if (longSpec.passed && shortSpec.passed) {
    const scoreDiff = Math.abs(longSpec.candidate.score - shortSpec.candidate.score);
    if (mode === 'SCORE_MARGIN_15' && scoreDiff >= scoreMargin) {
      const winner = longSpec.candidate.score >= shortSpec.candidate.score ? longSpec.candidate : shortSpec.candidate;
      return { conflictSkipped: false, badge: null, reason: null, winner };
    }
    return {
      conflictSkipped: true,
      badge: 'CONFLICT_SKIPPED',
      reason:
        mode === 'SCORE_MARGIN_15'
          ? `Both LONG (${longSpec.candidate.score}%) & SHORT (${shortSpec.candidate.score}%) passed with diff ${scoreDiff} < ${scoreMargin} — choppy/indecisive`
          : `Both LONG (${longSpec.candidate.score}%) & SHORT (${shortSpec.candidate.score}%) passed in same cycle — choppy/indecisive`,
      winner: null
    };
  }
  if (longSpec.passed) return { conflictSkipped: false, badge: null, reason: null, winner: longSpec.candidate };
  if (shortSpec.passed) return { conflictSkipped: false, badge: null, reason: null, winner: shortSpec.candidate };
  return { conflictSkipped: false, badge: null, reason: null, winner: null };
}

function analyzeMultiTimeframe(symbol, k15m, k1h, k4h, livePrice) {
  const tf15m = analyzeSingleTimeframe(k15m);
  const tf1h = analyzeSingleTimeframe(k1h);
  const tf4h = analyzeSingleTimeframe(k4h);
  const longCandidate = evaluateLongSequence(symbol, k15m, k1h, k4h, livePrice, { tf15m, tf1h, tf4h });
  const shortCandidate = evaluateShortSequence(symbol, k15m, k1h, k4h, livePrice, { tf15m, tf1h, tf4h });
  return longCandidate.score >= shortCandidate.score ? longCandidate : shortCandidate;
}

function createSignalFromAnalysis(analysis, nowMs, btcGuard, futuresSentiment = null, deltaRiverBonus = null) {
  const { symbol, pair, livePrice, direction, analysisSentiment, score, reasonBreakdown, timeframe } = analysis;
  const isLong = direction === 'LONG';
  const safeLeverageNum = Math.max(1, Math.min(MAX_NEW_SIGNAL_LEVERAGE, Number(DEFAULT_LEVERAGE || 5)));
  const margin = DEFAULT_MARGIN_USD;
  const positionSizeUsd = margin * safeLeverageNum;
  const baseScore = normalizeScorePct(score);
  const bonusPts = Math.max(0, Math.min(15, Number(deltaRiverBonus?.bonusPoints || 0)));
  const positiveScore = Math.min(100, Math.round(baseScore + bonusPts));

  const entryLow = isLong ? livePrice * 0.9975 : livePrice * 1.0025;
  const entryHigh = isLong ? livePrice * 1.0025 : livePrice * 0.9975;
  const avgEntry = (entryLow + entryHigh) / 2;
  const entryRange = isLong
    ? `${formatDynamicPrice(entryLow)} - ${formatDynamicPrice(entryHigh)}`
    : `${formatDynamicPrice(entryHigh)} - ${formatDynamicPrice(entryLow)}`;

  // Strict -25.0% Net ROI SL (gross loss = -(25.0 - fee_pct) / leverage) with +7.0% -> +0.5% BE Lock
  const feePct = Number((ROUND_TRIP_FEE_RATE * safeLeverageNum * 100).toFixed(2));
  const slMove = Math.max(0.2, STOP_LOSS_NET_ROI_PCT - feePct) / 100 / safeLeverageNum;
  const stopLossPrice = isLong ? avgEntry * (1 - slMove) : avgEntry * (1 + slMove);

  // Single target ONLY: exact +12.0% Net ROI after 0.10% round-trip fee
  const tp1SpotMove = (TP1_NET_ROI_PCT / 100 / safeLeverageNum) + ROUND_TRIP_FEE_RATE;
  const tp1Price = Math.max(avgEntry * 0.05, isLong ? avgEntry * (1 + tp1SpotMove) : avgEntry * (1 - tp1SpotMove));
  const targets = [
    {
      level: 1,
      label: `TP1 (+${TP1_NET_ROI_PCT.toFixed(1)}% Net)`,
      price: tp1Price,
      priceFormatted: formatDynamicPrice(tp1Price),
      expectedRoiPct: TP1_NET_ROI_PCT,
      hit: false,
      hitAtMs: null
    }
  ];

  const riskMetrics = computeSignalRiskMetrics({
    avgEntry,
    stoplossPrice: stopLossPrice,
    tp3Price: targets[0].price,
    leverageNum: safeLeverageNum,
    positionSizeUsd
  });
  riskMetrics.riskRewardLabel = `${(TP1_NET_ROI_PCT / STOP_LOSS_NET_ROI_PCT).toFixed(2)}:1 Net (BE)`;
  const riskUsd = ((positionSizeUsd * riskMetrics.slPercentNum) / 100).toFixed(2);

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
    baseScore,
    score: positiveScore,
    deltaRiverBonus: deltaRiverBonus
      ? {
          bonusPoints: bonusPts,
          maxBonus: 15,
          matchedTags: Array.isArray(deltaRiverBonus.matchedTags) ? deltaRiverBonus.matchedTags : [],
          feedMode: deltaRiverBonus.feedMode || 'TAKER',
          stale: Boolean(deltaRiverBonus.stale),
          tradesSource: deltaRiverBonus.tradesSource || 'TAKER',
          depthSource: deltaRiverBonus.depthSource || 'NONE',
          cvd: Number(deltaRiverBonus.cvd || 0),
          clusterDelta: Number(deltaRiverBonus.clusterDelta || 0),
          domImbalancePct: Number(deltaRiverBonus.domImbalancePct || 0),
          pocPrice: Number(deltaRiverBonus.volumeProfile?.pocPrice || 0),
          vahPrice: Number(deltaRiverBonus.volumeProfile?.vahPrice || 0),
          valPrice: Number(deltaRiverBonus.volumeProfile?.valPrice || 0),
          summaryLine: deltaRiverBonus.summaryLine || ''
        }
      : null,
    deltaRiverTags: Array.isArray(deltaRiverBonus?.matchedTags) ? deltaRiverBonus.matchedTags : [],
    shadowMode: SHADOW_MODE,
    signalMode: SIGNAL_MODE,
    autoExecution: false,
    analysisSentiment,
    reasonBreakdown,
    indicatorSnapshot: {
      engine: 'CLASSIC_SCANNER',
      sequenceUsed: analysis.sequenceUsed || (direction === 'LONG' ? 'LONG_SEQUENCE' : 'SHORT_SEQUENCE'),
      adx15m: Number(analysis.adx15m.toFixed(2)),
      adxPrev15m: Number((analysis.adxPrev15m ?? analysis.adx15m).toFixed(2)),
      adxRising15m: Boolean(analysis.adxRising15m),
      plusDi15m: Number(analysis.plusDi15m.toFixed(2)),
      minusDi15m: Number(analysis.minusDi15m.toFixed(2)),
      rsi15m: Number(analysis.rsi15m.toFixed(2)),
      atr15mPct: Number(analysis.atr15mPct.toFixed(3)),
      ema21DistAtr15m: Number((analysis.ema21DistAtr15m ?? 0).toFixed(2)),
      ribbonAligned15m: Boolean(analysis.ribbonAligned15m),
      ema200Aligned1h: Boolean(analysis.ema200Aligned1h),
      st15m: analysis.st15m ?? 0,
      st1h: analysis.st1h ?? 0,
      macdHist15m: Number((analysis.macdHist ?? 0).toFixed(6)),
      volumeRatio: Number(analysis.volumeRatio.toFixed(2)),
      htf1hTrend: analysis.htf1hTrend,
      htf4hTrend: analysis.htf4hTrend,
      btcTrendBias: Number((btcGuard?.btcTrendBias ?? 0).toFixed(2)),
      btcVolRatio: btcGuard?.volRatio ?? 1,
      btcDrop1BarPct: btcGuard?.drop1BarPct ?? 0,
      btcDrop4BarPct: btcGuard?.drop4BarPct ?? 0,
      fundingRatePct: futuresSentiment?.fundingRatePct ?? null,
      oiChangePct: futuresSentiment?.oiChangePct ?? null,
      topLongShortRatio: futuresSentiment?.topLongShortRatio ?? null
    },
    source: 'CLASSIC_SCANNER_WORKER',
    timeframe,
    exchange: 'Binance',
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
    beArmed: false,
    beStopPrice: null,
    beAlertSent: false,
    closedByBeLock: false,
    newAlertSent: false,
    tp1AlertSent: false,
    tp2AlertSent: false,
    slAlertSent: false,
    entryTelegramSent: false,
    slTelegramSent: false
  };
}

// ---------------------------------------------------------------------------
// Supabase Persistence & Deduplication
// ---------------------------------------------------------------------------

async function upsertSignalToSupabase(supabase, sig, nowMs = Date.now()) {
  if (!supabase || !sig) return { ok: false, skipped: true };
  const direction = String(sig.direction || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
  const targets = Array.isArray(sig.targets) ? sig.targets : [];
  const createdMs = Number(sig.createdAtMs || nowMs);
  const isClosed = Boolean(sig.stoppedOut || sig.archived || sig.closedByNetRoi10 || sig.closedByBeLock || sig.closedBySl5Net);
  const netRoiVal = Number(Number(sig.net_roi_pct ?? sig.roi_pct ?? 0).toFixed(2));
  const levVal = Math.max(1, Number(sig.leverageNum || MAX_NEW_SIGNAL_LEVERAGE));
  const feeRoiVal = Number((ROUND_TRIP_FEE_RATE * levVal * 100).toFixed(2));
  const positiveScore = normalizeScorePct(sig.score);
  const summaryBucket =
    sig.summary_bucket ||
    (sig.hit_10_pct_roi
      ? 'ROI_10_PLUS'
      : sig.closedByBeLock
      ? 'BE_LOCK'
      : sig.sl_hit_before_10
      ? (sig.closedBySl5Net ? 'SL_8_NET' : 'LOSS')
      : 'PENDING');
  const rowStatus =
    sig.closedByNetRoi10 || sig.closedByBeLock || sig.closedBySl5Net || summaryBucket === 'SL_8_NET' || summaryBucket === 'SL_5_NET' || summaryBucket === 'BE_LOCK' || sig.status === 'CLOSED'
      ? 'CLOSED'
      : sig.stoppedOut
      ? 'SL HIT'
      : isClosed
      ? 'CLOSED'
      : 'ACTIVE';

  const row = {
    id: String(sig.id),
    symbol: String(sig.symbol || '').toUpperCase(),
    timeframe: String(sig.timeframe || ENTRY_TIMEFRAME),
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
    score: positiveScore,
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
      beArmed: Boolean(sig.beArmed),
      beStopPrice: sig.beStopPrice ?? null,
      beAlertSent: Boolean(sig.beAlertSent),
      closedByBeLock: Boolean(sig.closedByBeLock),
      summary_bucket: summaryBucket,
      reasonBreakdown: sig.reasonBreakdown ?? null,
      indicator_snapshot: sig.indicatorSnapshot ?? null,
      riskReward: sig.riskReward ?? null,
      base_score: Number(sig.baseScore ?? positiveScore),
      engine_version: 'TRIAD_V2',
      delta_river_bonus: Number(sig.deltaRiverBonus?.bonusPoints ?? 0),
      triad_bonus_points: Number(sig.deltaRiverBonus?.triadBonusPoints ?? sig.deltaRiverBonus?.bonusPoints ?? 0),
      confirmed_pillars: Number(sig.deltaRiverBonus?.confirmedPillars ?? 0),
      bookmap_bonus: Number(sig.deltaRiverBonus?.bookmap?.bookmapBonusPoints ?? 0),
      coinglass_bonus: Number(sig.deltaRiverBonus?.coinglass?.bonusPoints ?? 0),
      triad_promoted: Boolean(sig.triadPromoted),
      delta_river_tags: Array.isArray(sig.deltaRiverTags) ? sig.deltaRiverTags : [],
      delta_river_feed_mode: sig.deltaRiverBonus?.feedMode ?? null,
      delta_river_stale: Boolean(sig.deltaRiverBonus?.stale),
      delta_river_summary: sig.deltaRiverBonus?.summaryLine ?? null,
      deltaRiverBonus: sig.deltaRiverBonus ?? null,
      shadow_mode: SHADOW_MODE,
      signal_mode: SIGNAL_MODE,
      auto_execution: false,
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

const TEST_OR_INVALID_ID_RE = /^test[-_]/i;

function isTestOrInvalidSignal(sigOrRow) {
  if (!sigOrRow || typeof sigOrRow !== 'object') return true;
  const id = String(sigOrRow.id || '').trim();
  const sym = String(sigOrRow.symbol || '').toUpperCase().trim();
  if (!sym || TEST_OR_INVALID_ID_RE.test(id) || sym === 'TESTUSDT' || /^TEST\d*USDT$/.test(sym)) {
    return true;
  }
  if (IGNORE_SYMBOLS.has(sym) || !/^[A-Z0-9]+USDT$/.test(sym)) {
    return true;
  }
  const entry = Number(sigOrRow.entryPrice ?? sigOrRow.entry_price ?? 0);
  if (!Number.isFinite(entry) || entry <= 0) {
    return true;
  }
  return false;
}

function isAlreadySettledRecord(rowOrSig) {
  if (!rowOrSig || typeof rowOrSig !== 'object') return false;
  const raw = rowOrSig.raw_data && typeof rowOrSig.raw_data === 'object' ? rowOrSig.raw_data : rowOrSig;
  const st = String(rowOrSig.status || '').toUpperCase().trim();
  const bucket = String(raw.summary_bucket || rowOrSig.summary_bucket || '').toUpperCase().trim();
  if (
    rowOrSig.archived === true ||
    raw.frozen === true ||
    rowOrSig.frozen === true ||
    raw.hit_10_pct_roi === true ||
    rowOrSig.hit_10_pct_roi === true ||
    raw.sl_hit_before_10 === true ||
    rowOrSig.sl_hit_before_10 === true ||
    raw.sl_hit === true ||
    rowOrSig.stoppedOut === true ||
    rowOrSig.closedByNetRoi10 === true ||
    rowOrSig.closedByBeLock === true ||
    raw.closedByBeLock === true ||
    rowOrSig.closedBySl5Net === true ||
    bucket === 'ROI_10_PLUS' ||
    bucket === 'ROI_5_PLUS' ||
    bucket === 'BE_LOCK' ||
    bucket === 'SL_8_NET' ||
    bucket === 'SL_5_NET' ||
    bucket === 'LOSS'
  ) {
    return true;
  }
  return (
    st === 'CLOSED' ||
    st === 'SL HIT' ||
    st === 'STOPPED OUT' ||
    /^TP\d+\s*HIT/.test(st) ||
    st === 'COMPLETED' ||
    st === 'EXPIRED'
  );
}

function warnMonitorThrottled(symbol, msg) {
  const sym = String(symbol || '').toUpperCase().trim() || 'UNKNOWN';
  const now = Date.now();
  const last = monitorWarnCooldownMap.get(sym) || 0;
  if (now - last >= MONITOR_WARN_COOLDOWN_MS) {
    monitorWarnCooldownMap.set(sym, now);
    console.warn(msg);
  }
}

function normalizeHydratedRow(row) {
  const raw = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
  const settled = isAlreadySettledRecord(row);
  const hit10 = Boolean(raw.hit_10_pct_roi || raw.summary_bucket === 'ROI_10_PLUS' || raw.summary_bucket === 'ROI_5_PLUS' || /^TP\d+\s*HIT/i.test(String(row.status || '')));
  const beClosed = Boolean(!hit10 && (raw.closedByBeLock || raw.summary_bucket === 'BE_LOCK'));
  const slHit = Boolean(!hit10 && !beClosed && (raw.sl_hit || raw.sl_hit_before_10 || raw.summary_bucket === 'SL_8_NET' || raw.summary_bucket === 'SL_5_NET' || raw.summary_bucket === 'LOSS' || String(row.status || '').toUpperCase() === 'SL HIT'));
  return {
    id: row.id,
    symbol: String(row.symbol || '').toUpperCase(),
    pair: raw.pair || `${String(row.symbol || '').replace(/USDT$/, '')}/USDT`,
    direction: String(row.direction || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG',
    leverageNum: Number(row.leverage || DEFAULT_LEVERAGE),
    leverageLabel: raw.leverageLabel || `Cross ${Number(row.leverage || DEFAULT_LEVERAGE)}x`,
    entryPrice: Number(row.entry_price || 0),
    entryRange: raw.entryRange || formatDynamicPrice(Number(row.entry_price || 0)),
    stopLossPrice: Number(row.sl_price || 0),
    stopLossFormatted: raw.stopLossFormatted || formatDynamicPrice(Number(row.sl_price || 0)),
    targets: Array.isArray(raw.targets) ? raw.targets : [],
    score: normalizeScorePct(row.score),
    reasonBreakdown: raw.reasonBreakdown || 'Classic MTF Confluence',
    indicatorSnapshot: raw.indicator_snapshot || null,
    source: raw.source || null,
    timeframe: row.timeframe || ENTRY_TIMEFRAME,
    createdAtMs: Date.parse(row.created_at) || Date.now(),
    lastCheckedAtMs: Date.parse(row.updated_at || row.created_at) || Date.now(),
    highestPriceSinceSignal: Number(raw.live_price || row.entry_price || 0),
    lowestPriceSinceSignal: Number(raw.live_price || row.entry_price || 0),
    highestTpHit: Number(raw.highestTpHit || (hit10 ? 1 : 0)),
    stoppedOut: slHit,
    closedByNetRoi10: hit10,
    closedByBeLock: beClosed,
    beArmed: Boolean(raw.beArmed || beClosed),
    beStopPrice: raw.beStopPrice ?? null,
    beAlertSent: Boolean(raw.beAlertSent || beClosed),
    closedBySl5Net: slHit && (raw.summary_bucket === 'SL_8_NET' || raw.summary_bucket === 'SL_5_NET'),
    hit_10_pct_roi: hit10,
    hit_10_pct_at: raw.hit_10_pct_at ?? null,
    sl_hit_before_10: slHit && !hit10,
    summary_bucket: raw.summary_bucket || (hit10 ? 'ROI_10_PLUS' : beClosed ? 'BE_LOCK' : slHit ? 'SL_8_NET' : 'PENDING'),
    archived: settled,
    frozen: settled,
    status: settled ? 'CLOSED' : 'ACTIVE',
    telegramMessageId: raw.telegramMessageId ?? null,
    newAlertSent: Boolean(raw.newAlertSent),
    tp1AlertSent: Boolean(raw.tp1AlertSent || hit10),
    tp2AlertSent: Boolean(raw.tp2AlertSent),
    slAlertSent: Boolean(raw.slAlertSent || slHit),
    mae_pct: Number(row.mae_pct || 0),
    mfe_pct: Number(row.mfe_pct || 0),
    net_roi_pct: Number(raw.net_roi_pct ?? row.roi_pct ?? 0),
    roi_pct: Number(row.roi_pct ?? raw.net_roi_pct ?? 0)
  };
}

function pushUniqueClosed(localState, closedSig) {
  if (!closedSig || !closedSig.id) return;
  if (!Array.isArray(localState.closedSignals)) localState.closedSignals = [];
  if (!localState.closedSignals.some((c) => c.id === closedSig.id)) {
    localState.closedSignals.unshift(closedSig);
    localState.closedSignals = localState.closedSignals.slice(0, MAX_CLOSED_HISTORY);
  }
}

async function hydrateActiveFromSupabase(supabase, localState) {
  // Always sanitize local activeSignals first (remove test/invalid or already-settled records)
  const cleanActive = [];
  for (const sig of localState.activeSignals || []) {
    if (isTestOrInvalidSignal(sig)) {
      warnMonitorThrottled(sig?.symbol || 'TEST', `[Classic Worker] Ignoring test/invalid signal ${sig?.id || ''} (${sig?.symbol || 'UNKNOWN'})`);
      continue;
    }
    if (isAlreadySettledRecord(sig)) {
      sig.archived = true;
      sig.frozen = true;
      sig.status = 'CLOSED';
      pushUniqueClosed(localState, sig);
      continue;
    }
    cleanActive.push(sig);
  }
  localState.activeSignals = cleanActive;

  if (!supabase) return;
  try {
    const { data, error } = await supabase
      .from(TABLE_SIGNALS_HISTORY)
      .select('id,symbol,timeframe,direction,status,entry_price,sl_price,leverage,roi_pct,mae_pct,mfe_pct,score,archived,raw_data,created_at,updated_at')
      .eq('archived', false)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error || !Array.isArray(data)) return;

    const existingIds = new Set(localState.activeSignals.map((s) => s.id));
    const settledInDbIds = new Set();

    for (const row of data) {
      if (isTestOrInvalidSignal(row)) {
        settledInDbIds.add(row.id);
        continue;
      }
      if (isAlreadySettledRecord(row)) {
        settledInDbIds.add(row.id);
        pushUniqueClosed(localState, normalizeHydratedRow(row));
        // Best-effort reconcile stuck archived=false rows that are already settled
        try {
          await supabase
            .from(TABLE_SIGNALS_HISTORY)
            .update({ archived: true, updated_at: new Date().toISOString() })
            .eq('id', row.id);
        } catch {
          // Non-fatal if RLS prevents update with anon key
        }
        continue;
      }
      if (existingIds.has(row.id)) continue;
      localState.activeSignals.push(normalizeHydratedRow(row));
      existingIds.add(row.id);
    }

    if (settledInDbIds.size > 0) {
      localState.activeSignals = localState.activeSignals.filter((s) => !settledInDbIds.has(s.id));
    }

    // Also reconcile any remaining local activeSignals against Supabase in case another process closed/archived them
    const remainingIds = localState.activeSignals.map((s) => s.id).filter(Boolean);
    if (remainingIds.length > 0) {
      const { data: checkRows } = await supabase
        .from(TABLE_SIGNALS_HISTORY)
        .select('id,symbol,timeframe,direction,status,entry_price,sl_price,leverage,roi_pct,mae_pct,mfe_pct,score,archived,raw_data,created_at,updated_at')
        .in('id', remainingIds);
      if (Array.isArray(checkRows) && checkRows.length > 0) {
        const closedIds = new Set();
        for (const row of checkRows) {
          if (isTestOrInvalidSignal(row) || isAlreadySettledRecord(row)) {
            closedIds.add(row.id);
            if (!isTestOrInvalidSignal(row)) {
              pushUniqueClosed(localState, normalizeHydratedRow(row));
            }
          }
        }
        if (closedIds.size > 0) {
          localState.activeSignals = localState.activeSignals.filter((s) => !closedIds.has(s.id));
        }
      }
    }

    // Hydrate recent closed trades from Supabase so fresh GitHub Actions runners retain accurate W/L stats & cooldowns
    const { data: closedRows, error: closedErr } = await supabase
      .from(TABLE_SIGNALS_HISTORY)
      .select('id,symbol,timeframe,direction,status,entry_price,sl_price,leverage,roi_pct,mae_pct,mfe_pct,score,archived,raw_data,created_at,updated_at')
      .eq('archived', true)
      .order('updated_at', { ascending: false })
      .limit(MAX_CLOSED_HISTORY);

    if (!closedErr && Array.isArray(closedRows) && closedRows.length > 0) {
      const existingClosedIds = new Set((localState.closedSignals || []).map((c) => c.id));
      for (const row of closedRows) {
        if (isTestOrInvalidSignal(row) || existingClosedIds.has(row.id)) continue;
        localState.closedSignals.push(normalizeHydratedRow(row));
        existingClosedIds.add(row.id);
      }
      localState.closedSignals.sort((a, b) => {
        const ta = Number(a.stoppedOutAtMs || a.closedAtMs || a.lastCheckedAtMs || a.createdAtMs || 0);
        const tb = Number(b.stoppedOutAtMs || b.closedAtMs || b.lastCheckedAtMs || b.createdAtMs || 0);
        return tb - ta;
      });
      localState.closedSignals = localState.closedSignals.slice(0, MAX_CLOSED_HISTORY);
    }
  } catch {
    // Non-fatal fallback to local state
  }
}

function resolveSupabaseRowClosedAtMs(row) {
  if (!row || typeof row !== 'object') return 0;
  const raw = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
  const candidates = [
    raw.stoppedOutAtMs,
    raw.closedAtMs,
    raw.hit_10_pct_at ? Date.parse(raw.hit_10_pct_at) : 0,
    row.updated_at ? Date.parse(row.updated_at) : 0,
    row.created_at ? Date.parse(row.created_at) : 0
  ];
  for (const val of candidates) {
    if (Number.isFinite(val) && val > 0) return val;
  }
  return 0;
}

async function checkSamePairMutualExclusionLock(supabase, symbol, timeframe, direction, nowMs) {
  if (!supabase) return { blocked: false, lockType: null, badge: null, reason: null };
  const sym = String(symbol || '').toUpperCase().trim();
  const tf = String(timeframe || ENTRY_TIMEFRAME).trim();
  const dir = String(direction || '').toUpperCase().trim() === 'SHORT' ? 'SHORT' : 'LONG';
  const cutoffIso = new Date(nowMs - SIGNAL_COOLDOWN_MS).toISOString();
  const flipCutoffIso = new Date(nowMs - OPPOSITE_FLIP_COOLDOWN_MS).toISOString();

  try {
    const [activeRes, flipRes, sameDirRecentRes] = await Promise.all([
      supabase
        .from(TABLE_SIGNALS_HISTORY)
        .select('id,symbol,direction,status,entry_price,archived,created_at,updated_at,raw_data')
        .eq('symbol', sym)
        .eq('archived', false)
        .limit(10),
      supabase
        .from(TABLE_SIGNALS_HISTORY)
        .select('id,symbol,direction,status,entry_price,archived,created_at,updated_at,raw_data')
        .eq('symbol', sym)
        .eq('archived', true)
        .gte('updated_at', flipCutoffIso)
        .order('updated_at', { ascending: false })
        .limit(6),
      supabase
        .from(TABLE_SIGNALS_HISTORY)
        .select('id,direction,created_at')
        .eq('symbol', sym)
        .eq('timeframe', tf)
        .eq('direction', dir)
        .gte('created_at', cutoffIso)
        .limit(1)
    ]);

    if (Array.isArray(activeRes.data)) {
      const openRows = activeRes.data.filter(
        (r) => !isTestOrInvalidSignal(r) && !isAlreadySettledRecord(r)
      );
      if (openRows.length > 0) {
        const openRow = openRows[0];
        const openDir = String(openRow.direction || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
        const badge = `BLOCKED: Active ${openDir}`;
        return {
          blocked: true,
          lockType: openDir !== dir ? 'DB_ACTIVE_OPPOSITE' : 'DB_ACTIVE_SAME',
          badge,
          activeDirection: openDir,
          reason: `${badge} in Supabase (${openRow.id})`
        };
      }
    }

    if (Array.isArray(flipRes.data)) {
      for (const closedRow of flipRes.data) {
        if (isTestOrInvalidSignal(closedRow)) continue;
        const closedDir = String(closedRow.direction || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
        if (closedDir === dir) continue;
        const closedMs = resolveSupabaseRowClosedAtMs(closedRow);
        if (closedMs > 0 && nowMs - closedMs < OPPOSITE_FLIP_COOLDOWN_MS) {
          const remMin = Math.max(1, Math.ceil((OPPOSITE_FLIP_COOLDOWN_MS - (nowMs - closedMs)) / 60_000));
          const badge = `LOCKED: Flip Cooldown (${remMin}m)`;
          return {
            blocked: true,
            lockType: 'DB_FLIP_COOLDOWN',
            badge,
            activeDirection: closedDir,
            reason: `Closed ${closedDir} ${Math.round((nowMs - closedMs) / 60_000)}m ago (< ${OPPOSITE_FLIP_COOLDOWN_MINUTES}m flip lock)`
          };
        }
      }
    }

    if (Array.isArray(sameDirRecentRes.data) && sameDirRecentRes.data.length > 0) {
      return {
        blocked: true,
        lockType: 'DB_SAME_DIR_COOLDOWN',
        badge: `COOLDOWN (${SIGNAL_COOLDOWN_MINUTES}m)`,
        activeDirection: dir,
        reason: `Duplicate ${dir} within ${SIGNAL_COOLDOWN_MINUTES}m (${sameDirRecentRes.data[0].id})`
      };
    }
  } catch {
    // Non-fatal
  }
  return { blocked: false, lockType: null, badge: null, reason: null };
}

async function hasSupabaseDuplicate(supabase, symbol, timeframe, direction, nowMs) {
  return checkSamePairMutualExclusionLock(supabase, symbol, timeframe, direction, nowMs);
}

// ---------------------------------------------------------------------------
// Telegram Messaging
// ---------------------------------------------------------------------------

function formatTelegramNewSignalHtml(sig) {
  const dr = sig.deltaRiverBonus;
  const extraLines = [];
  if (dr) {
    const tags = Array.isArray(dr.matchedTags) && dr.matchedTags.length > 0
      ? dr.matchedTags.join(', ')
      : 'None (neutral flow)';
    const triadPts = Number(dr.triadBonusPoints ?? dr.bonusPoints ?? 0);
    const pillarsTxt = Number(dr.confirmedPillars || 0) > 0 ? ` · ${dr.confirmedPillars}/3 DR+BM+CG` : '';
    extraLines.push(
      `🌊 <b>Triad Bonus:</b> +${triadPts} pts (${dr.feedMode}${pillarsTxt}) | Base ${sig.baseScore ?? sig.score}% → ${sig.score}%`,
      `📌 <b>Order Flow:</b> ${tags} | CVD ${Number(dr.cvd || 0).toFixed(1)} | DOM ${Number(dr.domImbalancePct || 0).toFixed(1)}%`
    );
  }
  return buildNewSignalTelegramMessage({
    signalId: sig.id,
    signalCode: sig.signalCode,
    pair: sig.pair,
    timeframe: sig.timeframe || ENTRY_TIMEFRAME,
    direction: sig.direction,
    leverageNum: sig.leverageNum,
    entryRange: sig.entryRange,
    entryPrice: sig.entryPrice,
    stopLossFormatted: sig.stopLossFormatted,
    stopLossPrice: sig.stopLossPrice,
    stopLossDetail: sig.stopLossDetail,
    targets: sig.targets || [],
    score: normalizeScorePct(sig.score),
    riskReward: sig.riskReward,
    analysisSentiment: sig.analysisSentiment,
    reasonBreakdown: sig.reasonBreakdown,
    marginLabel: sig.marginLabel,
    positionSizeLabel: sig.positionSizeLabel,
    extraLines
  });
}

function buildDeltaRiverCaptionHtml(sig) {
  const dr = sig.deltaRiverBonus;
  const dirIcon = sig.direction === 'LONG' ? '🟢 LONG' : '🔴 SHORT';
  const tp = sig.targets?.[0]?.priceFormatted || formatDynamicPrice(sig.targets?.[0]?.price || 0);
  const base = sig.baseScore ?? sig.score;
  const bonus = Number(dr?.triadBonusPoints ?? dr?.bonusPoints ?? 0);
  const pillarsTxt = Number(dr?.confirmedPillars || 0) > 0 ? ` · ${dr.confirmedPillars}/3 Triad` : '';
  const tags = Array.isArray(dr?.matchedTags) && dr.matchedTags.length > 0
    ? dr.matchedTags.join(', ')
    : 'Neutral';
  const pocLine = dr?.pocPrice > 0
    ? `POC $${formatDynamicPrice(dr.pocPrice)} | VAH $${formatDynamicPrice(dr.vahPrice)} | VAL $${formatDynamicPrice(dr.valPrice)}`
    : '';
  return [
    `🤖 <b>ACSB · ${sig.pair}</b> (${sig.timeframe || ENTRY_TIMEFRAME} • ${dirIcon} ${sig.leverageNum}x)`,
    `📊 <b>Confidence:</b> ${sig.score}% (Base ${base}% + Triad +${bonus} pts · ${dr?.feedMode || 'TAKER'}${pillarsTxt})`,
    `🌊 <b>Order Flow:</b> ${tags}`,
    pocLine ? `📐 ${pocLine}` : null,
    `📍 <b>Entry:</b> <code>${sig.entryRange}</code>`,
    `🎯 <b>TP (+${TP1_NET_ROI_PCT.toFixed(1)}% Net):</b> <code>$${tp}</code> | 🛡 <b>SL (-${STOP_LOSS_NET_ROI_PCT.toFixed(0)}% Net · +${BE_TRIGGER_NET_ROI_PCT.toFixed(1)}% BE):</b> <code>$${sig.stopLossFormatted}</code>`,
    SHADOW_MODE
      ? `<i>Shadow Mode: ON · Exchange Auto: OFF</i>`
      : `<i>LIVE SIGNAL MODE · Exchange Auto: OFF</i>`
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 990);
}

async function sendTelegramPhotoWithFallback(token, chatId, pngBuffer, captionHtml, options = {}) {
  if (!token || !chatId || !pngBuffer || pngBuffer.length === 0) {
    return { ok: false, skipped: true };
  }
  const timeoutMs = Math.max(4_000, Number(options.timeoutMs || 8_000));
  const relayUrl = String(process.env.DELTARIVER_TELEGRAM_PHOTO_RELAY_URL || '').trim();

  // 1. Optional HTTP relay (/api/deltariver/telegram-photo) if configured
  if (relayUrl) {
    const relayCtrl = new AbortController();
    const relayTimer = setTimeout(() => relayCtrl.abort(), timeoutMs);
    try {
      const r = await fetch(relayUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chatId,
          imageBase64: `data:image/png;base64,${pngBuffer.toString('base64')}`,
          caption: captionHtml,
          parse_mode: 'HTML',
          reply_markup: options.reply_markup || undefined,
          disable_notification: Boolean(options.disable_notification)
        }),
        signal: relayCtrl.signal
      });
      const rData = await r.json().catch(() => ({}));
      if (r.ok && rData?.ok) {
        return { ok: true, messageId: rData.result?.message_id ?? null, via: 'relay' };
      }
    } catch {
      // Fall through to direct Telegram Bot API sendPhoto
    } finally {
      clearTimeout(relayTimer);
    }
  }

  // 2. Direct Telegram Bot API sendPhoto (works cleanly in GitHub Actions)
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('disable_notification', options.disable_notification ? 'true' : 'false');
    form.append('caption', String(captionHtml || '').slice(0, 990));
    form.append('parse_mode', 'HTML');
    if (options.reply_markup) {
      form.append('reply_markup', JSON.stringify(options.reply_markup));
    }
    form.append('photo', new Blob([pngBuffer], { type: 'image/png' }), 'deltariver-signal.png');

    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendPhoto`, {
      method: 'POST',
      body: form,
      signal: controller.signal
    });
    const data = await res.json().catch(() => ({}));
    if (!data?.ok) {
      console.warn(`[Telegram Photo] API error: ${data?.description || res.statusText}`);
      return { ok: false, error: data?.description || res.statusText };
    }
    return { ok: true, messageId: data.result?.message_id ?? null, via: 'direct' };
  } catch (err) {
    const msg = err?.name === 'AbortError' ? 'Telegram sendPhoto timeout' : (err?.message || String(err));
    console.warn(`[Telegram Photo] Failed (falling back to text): ${msg}`);
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

function formatTelegramTpSlHtml({ sig, type, hitPriceFormatted, roiPct, periodText, chatId }) {
  const eventType = type === 'SL' ? 'SL' : type === 'BE' ? 'BE' : 'TP1';
  const targetLevel = 1;
  return buildFollowUpTelegramMessage({
    signalId: sig.id,
    signalCode: sig.signalCode,
    eventType,
    targetLevel,
    pair: sig.pair,
    timeframe: sig.timeframe || ENTRY_TIMEFRAME,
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
  if (!token || !chatId) return { ok: false, skipped: true };
  const body = {
    chat_id: chatId,
    text: htmlText,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    disable_notification: Boolean(options.disable_notification)
  };
  if (options.reply_markup) body.reply_markup = options.reply_markup;
  if (Number.isFinite(Number(options.reply_to_message_id)) && Number(options.reply_to_message_id) > 0) {
    body.reply_to_message_id = Math.floor(Number(options.reply_to_message_id));
    body.allow_sending_without_reply = true;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(3_000, Number(options.timeoutMs || 8_000)));
  try {
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const data = await res.json();
    if (!data.ok) {
      console.error(`[Telegram] API error: ${data.description || res.statusText}`);
      return { ok: false, error: data.description || res.statusText };
    }
    return { ok: true, messageId: data.result?.message_id ?? null };
  } catch (err) {
    const msg = err?.name === 'AbortError' ? 'Telegram request timeout' : (err?.message || String(err));
    console.error(`[Telegram] Request failed: ${msg}`);
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

const workerMetrics = {
  startedAtMs: Date.now(),
  totalPairsScanned: 0,
  universeSize: 0,
  totalSignalsGenerated: 0,
  errorCount: 0,
  lastHeartbeatAtMs: Date.now(),
  lastState: null,
  finalHeartbeatSent: false,
  finalHeartbeatPromise: null
};

function computeWorkerForwardStats(state) {
  const closed = Array.isArray(state?.closedSignals) ? state.closedSignals : [];
  let wins = 0;
  let losses = 0;
  let grossWin = 0;
  let grossLoss = 0;

  for (const sig of closed) {
    const isBeLock = sig?.closedByBeLock === true || sig?.summary_bucket === 'BE_LOCK';
    const isWin =
      !isBeLock &&
      (sig?.closedByNetRoi10 === true ||
        sig?.hit_10_pct_roi === true ||
        sig?.summary_bucket === 'ROI_10_PLUS' ||
        sig?.summary_bucket === 'ROI_5_PLUS');
    const isLoss =
      !isWin &&
      !isBeLock &&
      (sig?.closedBySl5Net === true ||
        sig?.stoppedOut === true ||
        sig?.sl_hit_before_10 === true ||
        sig?.summary_bucket === 'SL_8_NET' ||
        sig?.summary_bucket === 'SL_5_NET');
    const netVal = Number(sig?.net_roi_pct ?? sig?.roi_pct);
    if (isWin) {
      wins += 1;
      grossWin += Number.isFinite(netVal) && netVal > 0 ? netVal : TP1_NET_ROI_PCT;
    } else if (isBeLock) {
      grossWin += Number.isFinite(netVal) && netVal > 0 ? netVal : BE_LOCK_NET_ROI_PCT;
    } else if (isLoss) {
      losses += 1;
      grossLoss += Number.isFinite(netVal) && netVal < 0 ? Math.abs(netVal) : STOP_LOSS_NET_ROI_PCT;
    }
  }

  const decided = wins + losses;
  const winRatePct = decided > 0 ? (wins / decided) * 100 : 0;
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? grossWin : 0;
  return { wins, losses, winRatePct, profitFactor };
}

function buildHeartbeatHtml(state, options = {}) {
  const now = Date.now();
  const activeCount = Array.isArray(state?.activeSignals) ? state.activeSignals.length : 0;
  const perf = computeWorkerForwardStats(state);
  const intervalHours = Math.max(1, Math.round(HEARTBEAT_INTERVAL_HOURS));
  const reportTag = options.shutdownReason
    ? `${intervalHours}H Report · Final Shutdown (${escapeHtmlText(options.shutdownReason)})`
    : `${intervalHours}H Report`;
  const universeSize =
    Number(workerMetrics.universeSize || 0) ||
    (Array.isArray(pairsCache.pairs) ? pairsCache.pairs.length : 0) ||
    TOP_USDT_PAIRS.length;

  return [
    `💓 <b>ACSB Classic Scanner Heartbeat (${reportTag})</b>`,
    `• <b>Uptime:</b> ${formatDurationMs(now - workerMetrics.startedAtMs)}`,
    `• <b>Pairs Scanned (Total / Universe):</b> ${workerMetrics.totalPairsScanned.toLocaleString()} / ${universeSize}`,
    `• <b>Signals Generated:</b> ${workerMetrics.totalSignalsGenerated}`,
    `• <b>Active Trades / Cap:</b> ${activeCount} / ${MAX_ACTIVE_LABEL}`,
    `• <b>Active Cooldowns:</b> 0 pairs`,
    `• <b>Error Count:</b> ${workerMetrics.errorCount}`,
    `• <b>Forward-Test Win Rate:</b> ${perf.winRatePct.toFixed(1)}% (${perf.wins}W/${perf.losses}L) · <b>PF:</b> ${perf.profitFactor.toFixed(2)}`,
    `• <b>Risk Core:</b> ${DEFAULT_LEVERAGE}x · +${TP1_NET_ROI_PCT.toFixed(1)}% Net TP / +${BE_TRIGGER_NET_ROI_PCT.toFixed(1)}%→+${BE_LOCK_NET_ROI_PCT.toFixed(1)}% BE / -${STOP_LOSS_NET_ROI_PCT.toFixed(1)}% Net SL`
  ].join('\n');
}

async function maybeSendHeartbeat(botToken, chatId, state, options = {}) {
  const force = Boolean(options.force);
  const reason = String(options.shutdownReason || '').trim();
  const now = Date.now();

  if (!force && now - workerMetrics.lastHeartbeatAtMs < HEARTBEAT_INTERVAL_MS) {
    return false;
  }

  const effectiveState = state || workerMetrics.lastState || (await loadState().catch(() => null));
  const html = buildHeartbeatHtml(effectiveState, { shutdownReason: reason });
  const timeoutMs = Number(options.timeoutMs || (reason ? 4_500 : 8_000));
  const res = await sendTelegramMessage(botToken, chatId, html, { timeoutMs, disable_notification: true });
  if (res.ok) {
    workerMetrics.lastHeartbeatAtMs = now;
    if (effectiveState && typeof effectiveState === 'object') {
      effectiveState.lastHeartbeatAt = new Date(now).toISOString();
    }
    console.log(
      `[Classic Worker] Heartbeat sent (${reason ? `final:${reason}` : `${Math.round(HEARTBEAT_INTERVAL_HOURS)}H`})`
    );
  } else {
    console.warn(`[Classic Worker] Heartbeat skipped/failed: ${res.error || 'no Telegram credentials'}`);
  }
  return Boolean(res.ok);
}

async function sendFinalHeartbeatOnce(botToken, chatId, reason) {
  if (workerMetrics.finalHeartbeatPromise) {
    return workerMetrics.finalHeartbeatPromise;
  }
  workerMetrics.finalHeartbeatSent = true;
  workerMetrics.finalHeartbeatPromise = (async () => {
    try {
      const latestState = workerMetrics.lastState || (await loadState().catch(() => null));
      const savePromise =
        latestState && typeof latestState === 'object'
          ? saveState(latestState).catch(() => {})
          : Promise.resolve();
      const hbPromise = maybeSendHeartbeat(botToken, chatId, latestState, {
        force: true,
        shutdownReason: reason || 'SHUTDOWN',
        timeoutMs: 4_500
      });
      await Promise.allSettled([savePromise, hbPromise]);
      if (latestState && typeof latestState === 'object') {
        await saveState(latestState).catch(() => {});
      }
    } catch (err) {
      console.warn(`[Classic Worker] Final heartbeat error: ${err?.message || err}`);
    }
  })();
  return workerMetrics.finalHeartbeatPromise;
}

// ---------------------------------------------------------------------------
// Local State Load/Save
// ---------------------------------------------------------------------------

async function loadState() {
  try {
    const raw = await fs.readFile(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const state = {
      version: 2,
      engine: 'CLASSIC_SCANNER',
      lastRunAt: parsed.lastRunAt || null,
      lastScanSummary: parsed.lastScanSummary || null,
      activeSignals: Array.isArray(parsed.activeSignals) ? parsed.activeSignals : [],
      closedSignals: Array.isArray(parsed.closedSignals) ? parsed.closedSignals : []
    };
    const cleanActive = [];
    for (const sig of state.activeSignals) {
      if (isTestOrInvalidSignal(sig)) continue;
      if (isAlreadySettledRecord(sig)) {
        sig.archived = true;
        sig.frozen = true;
        sig.status = 'CLOSED';
        pushUniqueClosed(state, sig);
        continue;
      }
      cleanActive.push(sig);
    }
    state.activeSignals = cleanActive;
    return state;
  } catch {
    return {
      version: 2,
      engine: 'CLASSIC_SCANNER',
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
// Active Signal Monitoring (+5.5% Net ROI TP, +3.2%->+0.2% BE Lock, -8.0% Net ROI SL)
// ---------------------------------------------------------------------------

async function evaluateActiveSignals(state, livePrices, botToken, chatId, nowMs, supabase) {
  const stillActive = [];
  const newlyClosed = [];
  let tpHitsCount = 0;
  let slHitsCount = 0;

  for (const sig of state.activeSignals) {
    if (isTestOrInvalidSignal(sig)) {
      warnMonitorThrottled(sig?.symbol || 'TEST', `[Monitor] Skipping test/invalid signal ${sig?.id || ''} (${sig?.symbol || 'UNKNOWN'})`);
      continue;
    }
    if (isAlreadySettledRecord(sig)) {
      sig.archived = true;
      sig.frozen = true;
      sig.status = 'CLOSED';
      newlyClosed.push(sig);
      continue;
    }

    const isLong = sig.direction === 'LONG';
    const livePrice = livePrices[sig.symbol];
    const lev = Math.max(1, Number(sig.leverageNum || DEFAULT_LEVERAGE));
    const feeRoiPct = Number((ROUND_TRIP_FEE_RATE * lev * 100).toFixed(2));
    const startMs = Math.max(sig.createdAtMs, (sig.lastCheckedAtMs || sig.createdAtMs) - 60_000);

    let candles = [];
    let klineFetchSucceeded = false;
    try {
      // Include open 1m bar ONLY for high/low wick SL/TP monitoring
      candles = await fetchKlines(sig.symbol, '1m', { startTime: startMs, limit: 1000, includeOpen: true });
      klineFetchSucceeded = true;
    } catch (err) {
      warnMonitorThrottled(sig.symbol, `[Monitor] 1m klines failed for ${sig.symbol}: ${err.message}`);
    }

    const postSignalCandles = candles.filter((c) => c.openTime >= sig.createdAtMs);
    let nextHigh = sig.highestPriceSinceSignal || sig.entryPrice;
    let nextLow = sig.lowestPriceSinceSignal || sig.entryPrice;
    let stateChanged = false;

    const evaluateHighLow = async (candleHigh, candleLow, eventTimeMs) => {
      if (Number.isFinite(candleHigh) && candleHigh > 0) nextHigh = Math.max(nextHigh, candleHigh);
      if (Number.isFinite(candleLow) && candleLow > 0) nextLow = Math.min(nextLow, candleLow);
      if (sig.stoppedOut || sig.closedByNetRoi10 || sig.closedByBeLock || sig.closedBySl5Net) return;

      const bestPx = isLong ? candleHigh : candleLow;
      const bestNetRoi = computeNetRoiPct(sig.direction, sig.entryPrice, bestPx, lev);

      // 1. Check active Stop Loss (either BE Stop if armed, or -8.0% Net SL)
      const activeStopPrice = sig.beArmed && Number.isFinite(Number(sig.beStopPrice)) && Number(sig.beStopPrice) > 0
        ? Number(sig.beStopPrice)
        : sig.stopLossPrice;
      const worstPx = isLong
        ? Number.isFinite(candleLow) && candleLow > 0 ? candleLow : activeStopPrice
        : Number.isFinite(candleHigh) && candleHigh > 0 ? candleHigh : activeStopPrice;
      const worstNetRoi = computeNetRoiPct(sig.direction, sig.entryPrice, worstPx, lev);
      const slTriggered = isLong ? worstPx <= activeStopPrice : worstPx >= activeStopPrice;
      const netSlTriggered = !sig.beArmed && worstNetRoi <= -STOP_LOSS_NET_ROI_PCT;

      if (slTriggered || netSlTriggered) {
        if (sig.beArmed) {
          const lockPx = Number(sig.beStopPrice || sig.stopLossPrice);
          sig.closedByBeLock = true;
          sig.stoppedOut = false;
          sig.archived = true;
          sig.frozen = true;
          sig.closedAtMs = eventTimeMs;
          sig.status = 'CLOSED';
          sig.live_price = lockPx;
          sig.roi_pct = BE_LOCK_NET_ROI_PCT;
          sig.net_roi_pct = BE_LOCK_NET_ROI_PCT;
          sig.fee_roi_pct = feeRoiPct;
          sig.sl_hit_before_10 = false;
          sig.summary_bucket = 'BE_LOCK';
          stateChanged = true;
          console.log(
            `[Classic Worker] CLOSED AT BE LOCK (+${BE_LOCK_NET_ROI_PCT}% NET): ${sig.pair} ${sig.direction} (${lev}x)`
          );
          if (!sig.beAlertSent) {
            const msg = formatTelegramTpSlHtml({
              sig,
              type: 'BE',
              hitPriceFormatted: formatDynamicPrice(lockPx),
              roiPct: BE_LOCK_NET_ROI_PCT,
              periodText: formatElapsedPeriod(sig.createdAtMs, eventTimeMs),
              chatId
            });
            const res = await sendTelegramMessage(botToken, chatId, msg.html, {
              reply_markup: msg.reply_markup,
              reply_to_message_id: msg.reply_to_message_id
            });
            if (res.ok || res.skipped) sig.beAlertSent = true;
            await sleep(300);
          }
          return;
        }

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
        sig.summary_bucket = sig.hit_10_pct_roi ? 'ROI_10_PLUS' : 'SL_8_NET';
        stateChanged = true;
        slHitsCount++;
        console.log(
          `[Classic Worker] CLOSED AT -${STOP_LOSS_NET_ROI_PCT}% NET SL: ${sig.pair} ${sig.direction} (${lev}x, net=${closeNetRoi.toFixed(2)}%, fee=${feeRoiPct.toFixed(2)}%)`
        );

        if (!sig.slAlertSent && !sig.slTelegramSent) {
          const msg = formatTelegramTpSlHtml({
            sig,
            type: 'SL',
            hitPriceFormatted: netSlTriggered ? formatDynamicPrice(worstPx) : sig.stopLossFormatted,
            roiPct: closeNetRoi,
            periodText: formatElapsedPeriod(sig.createdAtMs, eventTimeMs),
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
          await sleep(300);
        }
        return;
      }

      // 2. Check +5.5% Net ROI TP1 Win
      if (bestNetRoi >= TP1_NET_ROI_PCT) {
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
        sig.mfe_pct = Number(Math.max(Number(sig.mfe_pct || 0), bestNetRoi).toFixed(2));
        sig.hit_10_pct_roi = true;
        sig.hit_10_pct_at = sig.hit_10_pct_at || closeIso;
        sig.sl_hit_before_10 = false;
        sig.summary_bucket = 'ROI_10_PLUS';
        if (sig.highestTpHit < 1) sig.highestTpHit = 1;
        stateChanged = true;
        tpHitsCount++;
        console.log(
          `[Classic Worker] CLOSED AT +${TP1_NET_ROI_PCT}% NET ROI: ${sig.pair} ${sig.direction} (${lev}x, net=${bestNetRoi.toFixed(2)}%, fee=${feeRoiPct.toFixed(2)}%)`
        );

        if (!sig.tp1AlertSent) {
          const msg = formatTelegramTpSlHtml({
            sig,
            type: 'TP',
            targetLevel: 1,
            hitPriceFormatted: formatDynamicPrice(bestPx),
            roiPct: bestNetRoi,
            periodText: formatElapsedPeriod(sig.createdAtMs, eventTimeMs),
            chatId
          });
          const res = await sendTelegramMessage(botToken, chatId, msg.html, {
            reply_markup: msg.reply_markup,
            reply_to_message_id: msg.reply_to_message_id
          });
          if (res.ok || res.skipped) sig.tp1AlertSent = true;
          await sleep(300);
        }
        return;
      }

      // 3. Arm Breakeven Protection when MFE reaches +3.2% Net ROI (lock +0.2% Net ROI after fees)
      if (!sig.beArmed && bestNetRoi >= BE_TRIGGER_NET_ROI_PCT) {
        const beSpotOffset = (BE_LOCK_NET_ROI_PCT / 100 / lev) + ROUND_TRIP_FEE_RATE;
        const beStop = isLong ? sig.entryPrice * (1 + beSpotOffset) : sig.entryPrice * (1 - beSpotOffset);
        sig.beArmed = true;
        sig.beStopPrice = beStop;
        sig.stopLossPrice = beStop;
        sig.stopLossFormatted = formatDynamicPrice(beStop);
        stateChanged = true;
        console.log(
          `[Classic Worker] BE ARMED (+${BE_TRIGGER_NET_ROI_PCT}%->+${BE_LOCK_NET_ROI_PCT}%): ${sig.pair} ${sig.direction} SL -> ${sig.stopLossFormatted}`
        );
        if (botToken && chatId) {
          const beArmedHtml = [
            `🛡️ <b>BE ARMED · ${escapeHtmlText(sig.pair)}</b> (${sig.direction} ${lev}x)`,
            `• Peak ROI reached <b>+${bestNetRoi.toFixed(2)}%</b>`,
            `• Stop-Loss locked at Breakeven: <code>$${sig.stopLossFormatted}</code> (+${BE_LOCK_NET_ROI_PCT.toFixed(1)}% Net)`,
            `• Entry: <code>$${formatDynamicPrice(sig.entryPrice)}</code>`
          ].join('\n');
          await sendTelegramMessage(botToken, chatId, beArmedHtml, {
            reply_to_message_id: sig.telegramMessageId || undefined,
            disable_notification: false
          }).catch(() => null);
        }
      }
    };

    for (const c of postSignalCandles) {
      await evaluateHighLow(c.high, c.low, c.closeTime || c.openTime + 60_000);
      if (sig.stoppedOut || sig.closedByNetRoi10 || sig.closedByBeLock) break;
    }

    if (!sig.stoppedOut && !sig.closedByNetRoi10 && !sig.closedByBeLock && Number.isFinite(livePrice) && livePrice > 0) {
      await evaluateHighLow(livePrice, livePrice, nowMs);
    }

    sig.highestPriceSinceSignal = nextHigh;
    sig.lowestPriceSinceSignal = nextLow;
    if (!sig.stoppedOut && !sig.closedByNetRoi10 && !sig.closedByBeLock && Number.isFinite(livePrice) && livePrice > 0) {
      const liveNet = computeNetRoiPct(sig.direction, sig.entryPrice, livePrice, lev);
      sig.live_price = livePrice;
      sig.roi_pct = liveNet;
      sig.net_roi_pct = liveNet;
      sig.fee_roi_pct = feeRoiPct;
      sig.mfe_pct = Number(Math.max(Number(sig.mfe_pct || 0), liveNet).toFixed(2));
      sig.mae_pct = Number(Math.min(Number(sig.mae_pct || 0), liveNet).toFixed(2));
    }
    if (klineFetchSucceeded || (Number.isFinite(livePrice) && livePrice > 0)) {
      sig.lastCheckedAtMs = nowMs;
    }

    const terminalClosed = Boolean(sig.stoppedOut || sig.closedByNetRoi10 || sig.closedByBeLock);
    if (stateChanged) {
      if (supabase) await upsertSignalToSupabase(supabase, sig, nowMs);
      if (terminalClosed) {
        await appendPermanentTrade({ ...sig, isClosedHistory: true }, 'CLASSIC_TRADE_CLOSED').catch(() => {});
      }
    }

    if (terminalClosed) {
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
// Single Scan Cycle (Classic Scanner Only)
// ---------------------------------------------------------------------------

async function runSingleScanCycle(supabase, botToken, chatId) {
  const startedAt = Date.now();
  const state = await loadState();
  await hydrateActiveFromSupabase(supabase, state);

  const activeUniverse = await getAllUsdtPairs();
  workerMetrics.universeSize = activeUniverse.length;

  const symSet = new Set(activeUniverse);
  state.activeSignals.forEach((s) => s.symbol && !isTestOrInvalidSignal(s) && symSet.add(s.symbol));
  const livePrices = await fetchLivePricesMap(Array.from(symSet));
  if (Object.keys(livePrices).length === 0) {
    throw new Error('Could not fetch live prices from Binance public REST API or Bybit fallback.');
  }

  // 1. Monitor active signals (+5.5% Net TP / +3.2%->+0.2% BE Lock / -8.0% Net SL)
  const monitorStats = await evaluateActiveSignals(state, livePrices, botToken, chatId, startedAt, supabase);

  console.log(
    `[Classic Worker] Active=${state.activeSignals.length}/${MAX_ACTIVE_LABEL} | TP=${monitorStats.tpHitsCount} SL=${monitorStats.slHitsCount}`
  );

  let scannedCount = 0;
  let newSignalsCount = 0;
  const topCandidates = [];
  const lockBlocks = [];
  const rejectCounts = {
    Htf: 0, Ribbon: 0, EmaDist: 0, VaBoundary: 0, PocSl: 0, Adx: 0, Exh: 0, Macd: 0, BtcGuard: 0, Vol: 0, Rsi: 0, Atr: 0,
    Funding: 0, Confluence: 0, ConflictSkipped: 0, MutexLock: 0, FlipCooldown: 0, DrVeto: 0, Slippage: 0, Dedup: 0, Cap: 0, SaveErr: 0
  };

  const evaluateSequenceGates = (analysis, symbol, btcGuard) =>
    evaluateSpecialistGateSet(analysis, symbol, btcGuard);

  {
    // 3. Completed-candle BTC Dump/Pump Guard + Live Forming-Bar BTC Guard
    let btcGuard = { btcTrendBias: 0, vetoLong: false, vetoShort: false, drop1BarPct: 0, drop4BarPct: 0, volRatio: 1.0, liveMovePct: 0 };
    let btcLastClosedClose = 0;
    try {
      const [btc15m, btc1h] = await Promise.all([
        fetchKlines('BTCUSDT', ENTRY_TIMEFRAME, { limit: 100, includeOpen: false }),
        fetchKlines('BTCUSDT', '1h', { limit: 100, includeOpen: false })
      ]);
      btcGuard = evaluateBtcCompletedGuard(btc15m, btc1h);
      const btcLive = livePrices['BTCUSDT'];
      const btcLastClosed = btc15m?.at(-1)?.close;
      if (Number.isFinite(btcLastClosed) && btcLastClosed > 0) {
        btcLastClosedClose = btcLastClosed;
      }
      const liveMovePct =
        Number.isFinite(btcLive) && btcLastClosedClose > 0
          ? ((btcLive - btcLastClosedClose) / btcLastClosedClose) * 100
          : 0;
      btcGuard.liveMovePct = Number(liveMovePct.toFixed(3));
      if (liveMovePct <= -0.35) btcGuard.vetoLong = true;
      if (liveMovePct >= 0.35) btcGuard.vetoShort = true;
      console.log(
        `[BTC Guard] Bias=${btcGuard.btcTrendBias.toFixed(1)} | 1b=${btcGuard.drop1BarPct}% 4b=${btcGuard.drop4BarPct}% Live=${btcGuard.liveMovePct}% Vol=${btcGuard.volRatio}x | VetoL=${btcGuard.vetoLong} VetoS=${btcGuard.vetoShort}`
      );
    } catch (err) {
      console.warn(`[BTC Guard] Unavailable (${err.message}); continuing neutral.`);
    }

    const activeDirectionBySymbol = new Map();
    const lastClosedBySymbol = new Map();
    const recentlyClosedMap = new Map();
    const signalCooldownMap = new Map();
    for (const a of state.activeSignals) {
      const activeDir = String(a.direction || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
      activeDirectionBySymbol.set(a.symbol, activeDir);
      const k = getSignalCooldownKey(a.symbol, a.timeframe || ENTRY_TIMEFRAME, activeDir);
      signalCooldownMap.set(k, Math.max(signalCooldownMap.get(k) || 0, Number(a.createdAtMs || 0)));
    }
    for (const c of state.closedSignals) {
      const closedAt = Number(c.stoppedOutAtMs || c.closedAtMs || c.lastCheckedAtMs || c.createdAtMs || 0);
      const closedDir = String(c.direction || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
      recentlyClosedMap.set(c.symbol, Math.max(recentlyClosedMap.get(c.symbol) || 0, closedAt));
      const prevClosed = lastClosedBySymbol.get(c.symbol);
      if (!prevClosed || closedAt > prevClosed.closedAtMs) {
        lastClosedBySymbol.set(c.symbol, { direction: closedDir, closedAtMs: closedAt });
      }
      const k = getSignalCooldownKey(c.symbol, c.timeframe || ENTRY_TIMEFRAME, closedDir);
      signalCooldownMap.set(k, Math.max(signalCooldownMap.get(k) || 0, closedAt));
    }

    // Scan dynamic 350+ USDT pair universe in small rate-safe batches with parallel LONG & SHORT Specialists + Mutual Exclusion Lock
    let triadPromoChecked = 0;
    const MAX_TRIAD_PROMOS_PER_CYCLE = 24;
    for (let i = 0; i < activeUniverse.length; i += SCAN_BATCH_SIZE) {
      if (shutdownRequested) break;
      const batch = activeUniverse.slice(i, i + SCAN_BATCH_SIZE);
      const results = await Promise.all(
        batch.map(async (symbol) => {
          const livePrice = livePrices[symbol];
          if (!livePrice || livePrice <= 0) return null;
          try {
            const [k15m, k1h, k4h] = await Promise.all([
              fetchKlines(symbol, ENTRY_TIMEFRAME, { limit: 120, includeOpen: false }),
              fetchKlines(symbol, '1h', { limit: 240, includeOpen: false }),
              fetchKlines(symbol, '4h', { limit: 100, includeOpen: false })
            ]);
            const tf15m = analyzeSingleTimeframe(k15m);
            const tf1h = analyzeSingleTimeframe(k1h);
            const tf4h = analyzeSingleTimeframe(k4h);
            const snapshot = { symbol, k15m, k1h, k4h, livePrice, tf15m, tf1h, tf4h, btcGuard };
            const [longSpec, shortSpec] = await Promise.all([
              evaluateLongSpecialist(snapshot),
              evaluateShortSpecialist(snapshot)
            ]);
            return { symbol, livePrice, k15m, longSpec, shortSpec };
          } catch (err) {
            console.warn(`[Classic Worker] Skip ${symbol}: ${err.message}`);
            return null;
          }
        })
      );

      for (const item of results) {
        if (!item) continue;
        scannedCount++;
        const { symbol, k15m, longSpec, shortSpec } = item;

        // 1. Same-Cycle Parallel Specialist Conflict Resolution (STRICT skips both as CONFLICT_SKIPPED)
        const resolution = resolveSameCycleSpecialistConflict(longSpec, shortSpec);
        if (resolution.conflictSkipped) {
          rejectCounts.ConflictSkipped++;
          const conflictScore = Math.max(longSpec.candidate.score, shortSpec.candidate.score);
          const pairName = longSpec.candidate.pair;
          lockBlocks.push({
            symbol,
            pair: pairName,
            direction: 'CONFLICT',
            badge: 'CONFLICT_SKIPPED',
            reason: resolution.reason,
            score: normalizeScorePct(conflictScore),
            blockedAtMs: Date.now()
          });
          console.log(`[Conflict Lock] CONFLICT_SKIPPED ${symbol}: ${resolution.reason} (no Telegram sent)`);
          continue;
        }

        if (!resolution.winner) {
          const primarySpec = longSpec.candidate.score >= shortSpec.candidate.score ? longSpec : shortSpec;
          topCandidates.push({
            symbol,
            direction: primarySpec.candidate.direction,
            sequenceUsed: primarySpec.candidate.sequenceUsed,
            score: normalizeScorePct(primarySpec.candidate.score)
          });
          // Triad Finalist Fast-Track: allow top structural near-misses (only missed score 74-79 or vol 0.90-1.09x)
          // to be evaluated by DeltaRiver + Bookmap + CoinGlass below before rejecting!
          const promoSpec =
            longSpec.triadNearMissOk && !shortSpec.triadNearMissOk
              ? longSpec
              : shortSpec.triadNearMissOk && !longSpec.triadNearMissOk
              ? shortSpec
              : null;
          if (!promoSpec) {
            if (primarySpec.rejectedReason && rejectCounts[primarySpec.rejectedReason] !== undefined) {
              rejectCounts[primarySpec.rejectedReason]++;
            }
            continue;
          }
          promoSpec.candidate._promotedViaTriad = true;
          promoSpec.candidate._promoOrigReject = promoSpec.rejectedReason;
          resolution.winner = promoSpec.candidate;
        }

        const analysis = resolution.winner;
        const promotedViaTriad = Boolean(analysis._promotedViaTriad);
        if (!promotedViaTriad) {
          topCandidates.push({
            symbol,
            direction: analysis.direction,
            sequenceUsed: analysis.sequenceUsed,
            score: normalizeScorePct(analysis.score)
          });
        }

        // 2. Active Position Mutual Exclusion Lock (In-Memory across ALL timeframes)
        const activeDir = activeDirectionBySymbol.get(symbol);
        if (activeDir) {
          const lockBadge = `BLOCKED: Active ${activeDir}`;
          rejectCounts.MutexLock++;
          lockBlocks.push({
            symbol,
            pair: analysis.pair,
            direction: analysis.direction,
            badge: lockBadge,
            reason: `Skipped ${analysis.direction} — active ${activeDir} position open on ${symbol}`,
            score: normalizeScorePct(analysis.score),
            blockedAtMs: Date.now()
          });
          console.log(`[Mutex Lock] ${symbol} ${analysis.direction} -> ${lockBadge} (no Telegram sent)`);
          continue;
        }

        if (MAX_ACTIVE_TRADES > 0 && state.activeSignals.length >= MAX_ACTIVE_TRADES) {
          rejectCounts.Cap++;
          continue;
        }

        // 2B. Correlated Same-Direction Burst Cap (max 2 opened/60m, max 3 active pre-BE in same direction)
        const dirActiveAtRisk = state.activeSignals.filter(
          (s) => s.direction === analysis.direction && !s.beArmed && !s.tp1Hit
        ).length;
        const dirRecentHour = [...state.activeSignals, ...state.closedSignals].filter(
          (s) => s.direction === analysis.direction && Number(s.createdAtMs || 0) >= startedAt - 60 * 60_000
        ).length;
        if (dirActiveAtRisk >= MAX_ACTIVE_AT_RISK_PER_DIR || dirRecentHour >= MAX_SAME_DIR_PER_HOUR) {
          rejectCounts.Cap++;
          lockBlocks.push({
            symbol,
            pair: analysis.pair,
            direction: analysis.direction,
            badge: `LOCKED: ${analysis.direction} Burst Cap`,
            reason: `Skipped ${analysis.direction} — burst cap reached (atRisk=${dirActiveAtRisk}/${MAX_ACTIVE_AT_RISK_PER_DIR}, last60m=${dirRecentHour}/${MAX_SAME_DIR_PER_HOUR})`,
            score: normalizeScorePct(analysis.score),
            blockedAtMs: Date.now()
          });
          console.log(`[Burst Cap] ${symbol} ${analysis.direction} blocked (atRisk=${dirActiveAtRisk}, last60m=${dirRecentHour})`);
          continue;
        }

        // 3. Opposite-Direction Flip Cooldown (20m post-close lock) & Same-Direction Cooldown
        const closedInfo = lastClosedBySymbol.get(symbol);
        if (closedInfo && closedInfo.closedAtMs > 0) {
          const elapsedSinceClose = startedAt - closedInfo.closedAtMs;
          if (closedInfo.direction !== analysis.direction && elapsedSinceClose < OPPOSITE_FLIP_COOLDOWN_MS) {
            const remMin = Math.max(1, Math.ceil((OPPOSITE_FLIP_COOLDOWN_MS - elapsedSinceClose) / 60_000));
            const lockBadge = `LOCKED: Flip Cooldown (${remMin}m)`;
            rejectCounts.FlipCooldown++;
            lockBlocks.push({
              symbol,
              pair: analysis.pair,
              direction: analysis.direction,
              badge: lockBadge,
              reason: `Blocked ${analysis.direction} flip — prior ${closedInfo.direction} closed ${Math.round(elapsedSinceClose / 60_000)}m ago`,
              score: normalizeScorePct(analysis.score),
              blockedAtMs: Date.now()
            });
            console.log(`[Flip Lock] ${symbol} ${analysis.direction} -> ${lockBadge} (no Telegram sent)`);
            continue;
          }
        }

        const lastClosedAt = recentlyClosedMap.get(symbol) || 0;
        if (lastClosedAt > 0 && startedAt - lastClosedAt < SIGNAL_COOLDOWN_MS) {
          rejectCounts.Dedup++;
          continue;
        }

        // Gate 10: Fetch Futures sentiment snapshot for metadata only; Funding/OI/Long-Short crowd vetoes are delegated to CoinGlass inside evaluateTriadFinalistSafe().
        const futuresSentiment = await fetchFuturesSentiment(symbol).catch(() => null);

        // Refresh fresh live ticker price for finalist (eliminates 30-90s scan-start stale price, slippage & mid-scan BTC dump)
        let freshPrice = item.livePrice;
        let freshBtcVeto = false;
        try {
          const freshMap = await fetchLivePricesMap([symbol, 'BTCUSDT']);
          if (freshMap[symbol] > 0) freshPrice = freshMap[symbol];
          if (freshMap['BTCUSDT'] > 0 && btcLastClosedClose > 0) {
            const freshBtcMovePct = ((freshMap['BTCUSDT'] - btcLastClosedClose) / btcLastClosedClose) * 100;
            if (analysis.direction === 'LONG' && freshBtcMovePct <= -0.55) {
              freshBtcVeto = true;
              console.log(`[BTC Live Guard] Skipped ${symbol} LONG: BTC dumping ${freshBtcMovePct.toFixed(2)}% on live forming bar`);
            } else if (analysis.direction === 'SHORT' && freshBtcMovePct >= 0.55) {
              freshBtcVeto = true;
              console.log(`[BTC Live Guard] Skipped ${symbol} SHORT: BTC pumping +${freshBtcMovePct.toFixed(2)}% on live forming bar`);
            }
          }
          if (!freshBtcVeto && symbol !== 'BTCUSDT' && freshPrice > 0) {
            const lastClosed15mClose = k15m.at(-1)?.close || freshPrice;
            const driftPct = lastClosed15mClose > 0 ? Math.abs(freshPrice - lastClosed15mClose) / lastClosed15mClose : 0;
            if (driftPct > 0.0080) {
              rejectCounts.Slippage++;
              console.log(`[Slippage Guard] Skipped ${symbol} ${analysis.direction}: live price drifted ${(driftPct * 100).toFixed(2)}% from 15m close`);
              continue;
            }
          }
        } catch {
          // Keep batch livePrice if fresh ticker fails
        }
        if (freshBtcVeto) {
          rejectCounts.BtcGuard++;
          continue;
        }
        analysis.livePrice = freshPrice;
        const vpReGate = evaluateSpecialistGateSet(analysis, symbol, btcGuard, {
          allowTriadPromotion: promotedViaTriad
        });
        if (vpReGate) {
          if (rejectCounts[vpReGate] !== undefined) rejectCounts[vpReGate]++;
          continue;
        }

        const emitNowMs = Date.now();
        const newSig = createSignalFromAnalysis(analysis, emitNowMs, btcGuard, futuresSentiment);
        const cooldownKey = getSignalCooldownKey(newSig.symbol, newSig.timeframe, newSig.direction);
        if ((signalCooldownMap.get(cooldownKey) || 0) > 0 && emitNowMs - signalCooldownMap.get(cooldownKey) < SIGNAL_COOLDOWN_MS) {
          rejectCounts.Dedup++;
          continue;
        }

        // 4. Database-Level Same-Pair Mutual Exclusion & Opposite Flip Cooldown Lock (Supabase)
        const dbLock = await checkSamePairMutualExclusionLock(
          supabase,
          newSig.symbol,
          newSig.timeframe,
          newSig.direction,
          emitNowMs
        );
        if (dbLock.blocked) {
          if (dbLock.lockType === 'DB_ACTIVE_OPPOSITE' || dbLock.lockType === 'DB_ACTIVE_SAME') {
            rejectCounts.MutexLock++;
            if (dbLock.activeDirection) activeDirectionBySymbol.set(symbol, dbLock.activeDirection);
          } else if (dbLock.lockType === 'DB_FLIP_COOLDOWN') {
            rejectCounts.FlipCooldown++;
          } else {
            rejectCounts.Dedup++;
          }
          lockBlocks.push({
            symbol,
            pair: newSig.pair,
            direction: newSig.direction,
            badge: dbLock.badge || 'BLOCKED: DB Lock',
            reason: dbLock.reason,
            score: normalizeScorePct(analysis.score),
            blockedAtMs: Date.now()
          });
          console.log(`[DB Mutex Lock] ${symbol} ${newSig.direction} -> ${dbLock.reason} (no Telegram sent)`);
          continue;
        }

        if (promotedViaTriad) {
          if (triadPromoChecked >= MAX_TRIAD_PROMOS_PER_CYCLE) {
            const origKey = analysis._promoOrigReject || 'Confluence';
            if (rejectCounts[origKey] !== undefined) rejectCounts[origKey]++;
            continue;
          }
          triadPromoChecked++;
        }

        // Unified Parallel Data Hub Finalist Step: DeltaRiver + Bookmap Global+ + CoinGlass Pro Triad Vetoes & Bonus
        const deltaRiverBonus = await evaluateTriadFinalistSafe({
          symbol: newSig.symbol,
          direction: newSig.direction,
          livePrice: freshPrice,
          klines: k15m,
          timeoutMs: 3500
        });
        if (deltaRiverBonus?.hardVeto) {
          rejectCounts.DrVeto++;
          const vetoBadge = `VETO: ${deltaRiverBonus.vetoCode || 'ORDER_FLOW'}`;
          lockBlocks.push({
            symbol,
            pair: newSig.pair,
            direction: newSig.direction,
            badge: vetoBadge,
            reason: deltaRiverBonus.vetoReason || `Triad hard veto blocked ${newSig.direction}`,
            score: normalizeScorePct(analysis.score),
            blockedAtMs: Date.now()
          });
          console.log(
            `[Triad Veto] ${symbol} ${newSig.direction} -> ${vetoBadge}: ${deltaRiverBonus.vetoReason || 'blocked'} (no Telegram sent)`
          );
          continue;
        }
        const triadBonusPts = Math.max(0, Math.min(20, Number(deltaRiverBonus?.triadBonusPoints ?? deltaRiverBonus?.bonusPoints ?? 0)));
        const bonusPts = Math.max(0, Math.min(15, Number(deltaRiverBonus?.bonusPoints || 0)));
        newSig.baseScore = normalizeScorePct(analysis.score);
        newSig.score = Math.min(100, Math.round(newSig.baseScore + triadBonusPts));

        // Mandatory TRIAD_V3 gate for ALL signals:
        // Must confirm >= 2 of 3 pillars (DeltaRiver / Bookmap / CoinGlass) and reach >=82% symmetric floor.
        const minFinalScore = 82;
        const confirmedPillars = Number(deltaRiverBonus?.confirmedPillars || 0);
        if (confirmedPillars < 2 || newSig.score < minFinalScore) {
          rejectCounts.DrVeto++;
          const vetoBadge = confirmedPillars < 2 ? `VETO: TRIAD_${confirmedPillars}_OF_3` : 'VETO: LOW_FINAL_SCORE';
          const vetoMsg =
            confirmedPillars < 2
              ? `Blocked ${newSig.direction}: Only ${confirmedPillars}/3 Triad pillars confirmed (DR/BM/CG)`
              : `Blocked ${newSig.direction}: Combined score ${newSig.score}% < ${minFinalScore}% floor`;
          lockBlocks.push({
            symbol,
            pair: newSig.pair,
            direction: newSig.direction,
            badge: vetoBadge,
            reason: vetoMsg,
            score: newSig.score,
            blockedAtMs: Date.now()
          });
          console.log(`[Triad Gate] ${symbol} ${newSig.direction} -> ${vetoBadge}: ${vetoMsg} (no Telegram sent)`);
          continue;
        }
        if (promotedViaTriad) {
          newSig.reasonBreakdown = `Triad (${confirmedPillars}/3 DR+BM+CG) | ${newSig.reasonBreakdown}`;
          console.log(
            `[Triad Promotion] Qualified ${symbol} ${newSig.direction}: Base ${newSig.baseScore}% + Triad +${triadBonusPts} = ${newSig.score}% (${confirmedPillars}/3 pillars)`
          );
        }

        newSig.deltaRiverBonus = {
          bonusPoints: bonusPts,
          triadBonusPoints: triadBonusPts,
          confirmedPillars,
          maxBonus: 15,
          matchedTags: Array.isArray(deltaRiverBonus.matchedTags) ? deltaRiverBonus.matchedTags : [],
          feedMode: deltaRiverBonus.feedMode || 'TAKER',
          stale: Boolean(deltaRiverBonus.stale),
          tradesSource: deltaRiverBonus.tradesSource || 'TAKER',
          depthSource: deltaRiverBonus.depthSource || 'NONE',
          cvd: Number(deltaRiverBonus.cvd || 0),
          cvdSlope: Number(deltaRiverBonus.cvdSlope || 0),
          clusterDelta: Number(deltaRiverBonus.clusterDelta || 0),
          domImbalancePct: Number(deltaRiverBonus.domImbalancePct || 0),
          stackedBuyImbalance: Boolean(deltaRiverBonus.stackedBuyImbalance),
          stackedSellImbalance: Boolean(deltaRiverBonus.stackedSellImbalance),
          hasBidWall: Boolean(deltaRiverBonus.hasBidWall),
          hasAskWall: Boolean(deltaRiverBonus.hasAskWall),
          unfinishedHighAuction: Boolean(deltaRiverBonus.unfinishedHighAuction),
          unfinishedLowAuction: Boolean(deltaRiverBonus.unfinishedLowAuction),
          buyingClimaxTrap: Boolean(deltaRiverBonus.buyingClimaxTrap),
          sellingClimaxTrap: Boolean(deltaRiverBonus.sellingClimaxTrap),
          nakedPocPrice: deltaRiverBonus.nakedPocPrice ?? null,
          nakedPocOpposing: Boolean(deltaRiverBonus.nakedPocOpposing),
          tapeVelocityTps: Number(deltaRiverBonus.tapeVelocityTps || 0),
          tapeSkewPct: Number(deltaRiverBonus.tapeSkewPct || 0),
          bookmap: deltaRiverBonus.bookmap || null,
          coinglass: deltaRiverBonus.coinglass || null,
          hardVeto: false,
          vetoCode: null,
          vetoReason: null,
          longConfirmed: Boolean(deltaRiverBonus.longConfirmed),
          shortConfirmed: Boolean(deltaRiverBonus.shortConfirmed),
          pocPrice: Number(deltaRiverBonus.volumeProfile?.pocPrice || 0),
          vahPrice: Number(deltaRiverBonus.volumeProfile?.vahPrice || 0),
          valPrice: Number(deltaRiverBonus.volumeProfile?.valPrice || 0),
          summaryLine: deltaRiverBonus.summaryLine || ''
        };
        newSig.deltaRiverTags = newSig.deltaRiverBonus.matchedTags;
        newSig.triadPromoted = promotedViaTriad;
        newSig.shadowMode = SHADOW_MODE;
        newSig.signalMode = SIGNAL_MODE;
        newSig.autoExecution = false;

        signalCooldownMap.set(cooldownKey, startedAt);
        if (supabase) {
          const preSave = await upsertSignalToSupabase(supabase, newSig, startedAt);
          if (!preSave.ok) {
            rejectCounts.SaveErr++;
            console.error(`[Classic Worker] Skip Telegram for ${newSig.pair}: Supabase error (${preSave.error})`);
            continue;
          }
        }

        await appendPermanentSignal(newSig, 'CLASSIC_SIGNAL_GENERATED').catch(() => {});
        const msg = formatTelegramNewSignalHtml(newSig);
        let tgRes = { ok: false, messageId: null };

        // Attempt automated DeltaRiver PNG chart screenshot via sendPhoto first
        try {
          const pngBuf = renderDeltaRiverSignalPng({
            pair: newSig.pair,
            symbol: newSig.symbol,
            timeframe: newSig.timeframe,
            direction: newSig.direction,
            leverage: newSig.leverageNum,
            entryPrice: newSig.entryPrice,
            tpPrice: newSig.targets?.[0]?.price || newSig.entryPrice,
            slPrice: newSig.stopLossPrice,
            baseScore: newSig.baseScore,
            finalScore: newSig.score,
            klines: k15m,
            deltaRiverBonus,
            shadowMode: SHADOW_MODE
          });
          const captionHtml = buildDeltaRiverCaptionHtml(newSig);
          tgRes = await sendTelegramPhotoWithFallback(botToken, chatId, pngBuf, captionHtml, {
            reply_markup: msg.reply_markup,
            timeoutMs: 8_000
          });
        } catch (pngErr) {
          console.warn(`[DeltaRiver PNG] Render skipped for ${newSig.pair}: ${pngErr?.message || pngErr}`);
        }

        // Safe text-only fallback so no signal is ever delayed or dropped
        if (!tgRes.ok) {
          tgRes = await sendTelegramMessage(botToken, chatId, msg.html, { reply_markup: msg.reply_markup });
        }

        if (tgRes.ok) {
          newSig.newAlertSent = true;
          newSig.entryTelegramSent = true;
          newSig.telegramMessageId = tgRes.messageId ?? null;
          if (supabase) await upsertSignalToSupabase(supabase, newSig, Date.now());
        }

        state.activeSignals.unshift(newSig);
        activeDirectionBySymbol.set(symbol, newSig.direction);
        newSignalsCount++;
        console.log(
          `[Classic Worker] NEW SIGNAL [TRIAD_V2]: ${newSig.pair} ${newSig.direction} (Base ${newSig.baseScore}% + Triad +${triadBonusPts} [${newSig.deltaRiverBonus.confirmedPillars}/3 DR+BM+CG] = ${newSig.score}%) | Entry ${newSig.entryRange} | 5x`
        );
        await sleep(300);
      }

      if (i + SCAN_BATCH_SIZE < activeUniverse.length) await sleep(SCAN_BATCH_DELAY_MS);
    }
  }

  workerMetrics.totalPairsScanned += scannedCount;
  workerMetrics.totalSignalsGenerated += newSignalsCount;
  workerMetrics.lastState = state;

  topCandidates.sort((a, b) => b.score - a.score);
  state.lastRunAt = new Date(startedAt).toISOString();
  state.lastScanSummary = {
    engine: 'CLASSIC_SCANNER',
    scannedPairs: scannedCount,
    universeSize: activeUniverse.length,
    activeSignalsCount: state.activeSignals.length,
    maxActiveTrades: MAX_ACTIVE_TRADES,
    newSignalsGenerated: newSignalsCount,
    tpHitsThisRun: monitorStats.tpHitsCount,
    slHitsThisRun: monitorStats.slHitsCount,
    conflictResolutionMode: CONFLICT_RESOLUTION_MODE,
    oppositeFlipCooldownMinutes: OPPOSITE_FLIP_COOLDOWN_MINUTES,
    conflictSkippedCount: rejectCounts.ConflictSkipped,
    mutexLockCount: rejectCounts.MutexLock + rejectCounts.FlipCooldown,
    lockBlocks: lockBlocks.slice(0, 40),
    topScores: topCandidates.slice(0, 5)
  };
  await maybeSendHeartbeat(botToken, chatId, state, { force: false });
  await saveState(state);

  const best = topCandidates[0] ? `${topCandidates[0].symbol} ${topCandidates[0].direction} ${topCandidates[0].score}%` : 'none';
  console.log(
    `[Classic Worker] Done in ${Date.now() - startedAt}ms | Scanned=${scannedCount} Universe=${activeUniverse.length} New=${newSignalsCount} Active=${state.activeSignals.length}/${MAX_ACTIVE_LABEL} | Best=${best} | Rej=${JSON.stringify(rejectCounts)}`
  );
}

async function main() {
  const supabase = initSupabase();
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = normalizeTelegramChatId(process.env.TELEGRAM_CHAT_ID || '');
  workerMetrics.startedAtMs = Date.now();
  workerMetrics.lastHeartbeatAtMs = workerMetrics.startedAtMs;

  console.log(
    `[Classic Worker] Booting TRIAD_V2 (DR+BM+CG) | Mode=${SIGNAL_MODE} (Shadow=${SHADOW_MODE}) | F3/F8 Dip/Rally Snapback | TP=+${TP1_NET_ROI_PCT}% / BE=+${BE_TRIGGER_NET_ROI_PCT}%->+${BE_LOCK_NET_ROI_PCT}% / SL=-${STOP_LOSS_NET_ROI_PCT}% | ATR=${MIN_ATR14_PCT_FOR_5X.toFixed(2)}-${MAX_ATR14_PCT_FOR_5X.toFixed(2)}% | BaseCap=90 | Supabase=${SUPABASE_KEY_MODE} | MaxActive=${MAX_ACTIVE_LABEL} | Lev=${DEFAULT_LEVERAGE}x | Heartbeat=${HEARTBEAT_INTERVAL_HOURS}h | Gap=${Math.round(SHUTDOWN_GAP_MS / 1000)}s`
  );

  let forceExitTimer = null;
  let deadlineTimer = null;

  const requestShutdown = (reason) => {
    if (shutdownRequested) return;
    shutdownRequested = true;
    shutdownReason = reason;
    console.log(`[Classic Worker] Shutdown requested (${reason}), flushing final heartbeat and exiting cleanly...`);
    wakeAllSleeps();
    if (!SINGLE_RUN && (reason === 'SIGINT' || reason === 'SIGTERM')) {
      forceExitTimer = setTimeout(async () => {
        await sendFinalHeartbeatOnce(botToken, chatId, reason);
        process.exit(0);
      }, 2_000);
      forceExitTimer.unref();
    }
  };

  process.on('SIGINT', () => requestShutdown('SIGINT'));
  process.on('SIGTERM', () => requestShutdown('SIGTERM'));

  if (SINGLE_RUN) {
    try {
      await runSingleScanCycle(supabase, botToken, chatId);
      if (shutdownRequested) {
        await sendFinalHeartbeatOnce(botToken, chatId, shutdownReason || 'SIGINT');
      }
    } finally {
      if (forceExitTimer) clearTimeout(forceExitTimer);
    }
    return;
  }

  const rawJobStart = Number(process.env.JOB_STARTED_AT_MS || 0);
  const anchorStartMs = Number.isFinite(rawJobStart) && rawJobStart > 0 ? rawJobStart : workerMetrics.startedAtMs;
  const runtimeDeadline = anchorStartMs + Math.max(5_000, MAX_RUNTIME_MS - SHUTDOWN_GAP_MS);
  const cronDeadline = RESPECT_NEXT_CRON
    ? Math.max(anchorStartMs + 5_000, getNextScheduledCronMs(anchorStartMs) - SHUTDOWN_GAP_MS)
    : runtimeDeadline;
  const deadline = Math.min(runtimeDeadline, cronDeadline);
  const remainingUntilDeadline = Math.max(1_000, deadline - Date.now());

  console.log(
    `[Classic Worker] Run window: ${(remainingUntilDeadline / 60_000).toFixed(1)}m until ${new Date(deadline).toISOString()} (${Math.round(SHUTDOWN_GAP_MS / 1000)}s pre-cron gap)`
  );

  deadlineTimer = setTimeout(() => {
    requestShutdown('WORKFLOW_END_15S_GAP');
  }, remainingUntilDeadline);
  deadlineTimer.unref();

  try {
    while (!shutdownRequested && Date.now() < deadline) {
      try {
        await runSingleScanCycle(supabase, botToken, chatId);
      } catch (err) {
        workerMetrics.errorCount += 1;
        console.error(`[Classic Worker] Cycle error: ${err?.message || err}`);
      }
      if (shutdownRequested || Date.now() + LOOP_INTERVAL_MS >= deadline) {
        if (!shutdownReason) shutdownReason = 'WORKFLOW_END_15S_GAP';
        break;
      }
      await sleep(LOOP_INTERVAL_MS);
    }

    await sendFinalHeartbeatOnce(botToken, chatId, shutdownReason || 'WORKFLOW_END_15S_GAP');
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (forceExitTimer) clearTimeout(forceExitTimer);
  }
}

export {
  evaluateLongSpecialist,
  evaluateShortSpecialist,
  resolveSameCycleSpecialistConflict,
  checkSamePairMutualExclusionLock
};

const isDirectExecution =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  main()
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      console.error('[Classic Worker] Fatal:', err);
      process.exit(1);
    });
}

