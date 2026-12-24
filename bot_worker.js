#!/usr/bin/env node
/**
 * ACSB 24/7 Cloud Worker (GitHub Actions + Supabase PostgreSQL + super_ten_engine.py)
 *
 * Designed for continuous full-market scanning (all active USDT perpetual futures pairs,
 * 15s pause between cycles, clean exit before GitHub Actions timeout) or `--single-run`:
 *   node bot_worker.js
 *   node bot_worker.js --single-run
 *
 * Persistence in Supabase table `signals_history`:
 *   - Intermediate scan states stay strictly in memory.
 *   - Upserts to `signals_history` ONLY when a new actionable signal is emitted OR
 *     an active trade's status / TP / SL / ROI / MAE / MFE / archived state changes.
 *   - Enforces `direction` strictly as 'LONG' | 'SHORT'.
 *   - Enforces `status` strictly as 'PENDING' | 'ACTIVE' | 'TP1 HIT' | 'TP2 HIT' | 'SL HIT' | 'CLOSED'.
 *   - Immediately closes trade and freezes `mae_pct` / `mfe_pct` on SL hit.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { SuperTenBridge } from './superTenBridge.js';
import {
  appendPermanentSignal,
  appendPermanentTrade,
  appendPermanentPostMortem,
  appendPermanentSettings,
  getDateKeyDhaka
} from './permanentLog.js';
import {
  buildNewSignalTelegramMessage,
  buildFollowUpTelegramMessage,
  getAppBaseUrl
} from './telegramDeepLinks.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
const SUPABASE_SERVICE_ROLE_KEY = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  ''
).trim();
const SUPABASE_KEY_MODE = process.env.SUPABASE_SERVICE_ROLE_KEY
  ? 'SERVICE_ROLE'
  : process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY
  ? 'ANON_KEY'
  : 'MISSING';
const SINGLE_RUN = process.argv.includes('--single-run');
const ENTRY_TIMEFRAME = (process.env.SCAN_TIMEFRAME || '15m').trim();
const MAX_NEW_SIGNAL_LEVERAGE = 5;
const DEFAULT_LEVERAGE = Math.max(1, Math.min(MAX_NEW_SIGNAL_LEVERAGE, Number(process.env.DEFAULT_LEVERAGE || 5)));
const STOP_LOSS_NET_ROI_PCT = 5.0;
const MIN_SIGNAL_SCORE_PCT = 80;
const MIN_SCORE_LONG = 80;
const MIN_SCORE_SHORT = 82;
const MIN_ADX_TREND = 19;
const MIN_VOLUME_RATIO = 1.0;
const MAX_ATR14_PCT_FOR_5X = 1.35;
const MIN_ATR14_PCT_FOR_5X = 0.15;
const MAX_VWAP_Z_SCORE = 1.35;
const MAX_ST_DIST_ATR = 2.2;
const LOOP_INTERVAL_MS = 15_000;
const MAX_RUNTIME_MS = Math.max(60_000, Number(process.env.MAX_RUNTIME_MS || 5 * 60 * 60 * 1000));
const EXCHANGE_INFO_CACHE_TTL_MS = 30 * 60 * 1000;
const SCAN_BATCH_SIZE = Math.max(1, Math.min(8, Number(process.env.SCAN_BATCH_SIZE || 4)));
const SCAN_BATCH_DELAY_MS = Math.max(100, Number(process.env.SCAN_BATCH_DELAY_MS || 350));
const MAX_ACTIVE_TRADES = Math.max(1, Number(process.env.MAX_ACTIVE_TRADES || 50));
const SIGNAL_COOLDOWN_MINUTES = Math.max(1, Number(process.env.SIGNAL_COOLDOWN_MINUTES || 60));
const SIGNAL_COOLDOWN_MS = SIGNAL_COOLDOWN_MINUTES * 60 * 1000;

const DEFAULT_SYMBOLS = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT',
  'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'SUIUSDT',
  'TRXUSDT', 'DOTUSDT', 'LTCUSDT', 'BCHUSDT', 'NEARUSDT'
];

const BINANCE_REST_HOSTS = [
  'https://fapi.binance.com',
  'https://api.binance.com',
  'https://data-api.binance.vision'
];

const TABLE_SIGNALS_HISTORY = 'signals_history';
const TABLE_TRADES_PORTFOLIO = 'signals_history';
let tradesPortfolioTableAvailable = false;

// In-memory state preserved across loop cycles (minimizes database writes)
let cachedUniverseSymbols = [];
let cachedUniverseAtMs = 0;
let rateLimitPauseUntilMs = 0;
let stopRequested = false;
let stateHydrated = false;
const inMemoryCooldownMap = {};
const inMemorySymbolCooldownMs = new Map(); // key: `${SYMBOL}_${TF}_${DIRECTION}` -> timestamp ms
let inMemoryActiveTrades = [];
const lastPersistedTradeSignatures = new Map();

function getCooldownKey(symbol, timeframe, direction) {
  return `${String(symbol || '').toUpperCase().trim()}_${String(timeframe || '').toLowerCase().trim()}_${String(direction || '').toUpperCase().trim()}`;
}

function getActivePairTfKey(symbol, timeframe) {
  return `${String(symbol || '').toUpperCase().trim()}_${String(timeframe || '').toLowerCase().trim()}`;
}

function recordCooldownTimestamp(symbol, timeframe, direction, tsMs, dedupKey = null) {
  const safeTs = Number.isFinite(Number(tsMs)) && Number(tsMs) > 0 ? Number(tsMs) : Date.now();
  const cKey = getCooldownKey(symbol, timeframe, direction);
  const prev = inMemorySymbolCooldownMs.get(cKey) || 0;
  if (safeTs > prev) {
    inMemorySymbolCooldownMs.set(cKey, safeTs);
  }
  if (dedupKey) {
    inMemoryCooldownMap[dedupKey] = new Date(safeTs).toISOString();
  }
}

function isInMemoryCooldown(symbol, timeframe, direction, nowMs = Date.now()) {
  const cKey = getCooldownKey(symbol, timeframe, direction);
  const lastTs = inMemorySymbolCooldownMs.get(cKey) || 0;
  if (lastTs > 0 && nowMs - lastTs < SIGNAL_COOLDOWN_MS) {
    return { blocked: true, remainingMin: Math.ceil((SIGNAL_COOLDOWN_MS - (nowMs - lastTs)) / 60_000), key: cKey };
  }
  return { blocked: false, remainingMin: 0, key: cKey };
}

async function fetchAllActiveFuturesPairs() {
  const now = Date.now();
  if (cachedUniverseSymbols.length > 0 && now - cachedUniverseAtMs < EXCHANGE_INFO_CACHE_TTL_MS) {
    return cachedUniverseSymbols;
  }

  // Primary: ALL active USDT perpetual futures pairs from Binance Futures
  const fapiInfo = await fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/exchangeInfo', 10000);
  if (Array.isArray(fapiInfo?.symbols) && fapiInfo.symbols.length > 0) {
    const pairs = fapiInfo.symbols
      .filter(
        (s) =>
          s &&
          s.status === 'TRADING' &&
          s.contractType === 'PERPETUAL' &&
          s.quoteAsset === 'USDT' &&
          typeof s.symbol === 'string' &&
          /^[A-Z0-9]+USDT$/.test(s.symbol)
      )
      .map((s) => s.symbol);
    if (pairs.length > 0) {
      cachedUniverseSymbols = Array.from(new Set(pairs)).sort();
      cachedUniverseAtMs = now;
      console.log(`[Worker] Discovered ${cachedUniverseSymbols.length} active USDT perpetual futures pairs.`);
      return cachedUniverseSymbols;
    }
  }

  // Fallback: Binance Spot / Vision USDT trading pairs
  for (const host of ['https://api.binance.com', 'https://data-api.binance.vision']) {
    const info = await fetchJsonWithTimeout(`${host}/api/v3/exchangeInfo`, 10000);
    if (Array.isArray(info?.symbols) && info.symbols.length > 0) {
      const pairs = info.symbols
        .filter(
          (s) =>
            s &&
            s.status === 'TRADING' &&
            s.quoteAsset === 'USDT' &&
            s.isSpotTradingAllowed !== false &&
            typeof s.symbol === 'string' &&
            /^[A-Z0-9]+USDT$/.test(s.symbol)
        )
        .map((s) => s.symbol);
      if (pairs.length > 0) {
        cachedUniverseSymbols = Array.from(new Set(pairs)).sort();
        cachedUniverseAtMs = now;
        console.log(`[Worker] Futures exchangeInfo unavailable — loaded ${cachedUniverseSymbols.length} active USDT pairs via ${host}.`);
        return cachedUniverseSymbols;
      }
    }
  }

  return cachedUniverseSymbols.length > 0 ? cachedUniverseSymbols : DEFAULT_SYMBOLS;
}

async function resolveScanSymbols() {
  const raw = (process.env.SCAN_SYMBOLS || '').trim();
  const maxCap = Number(process.env.MAX_SCAN_SYMBOLS || 0);
  if (raw && raw.toUpperCase() !== 'ALL') {
    const list = raw
      .split(',')
      .map((s) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''))
      .filter(Boolean)
      .map((s) => (s.endsWith('USDT') ? s : `${s}USDT`));
    if (list.length > 0) {
      const unique = Array.from(new Set(list));
      return Number.isFinite(maxCap) && maxCap > 0 ? unique.slice(0, maxCap) : unique;
    }
  }
  const all = await fetchAllActiveFuturesPairs();
  return Number.isFinite(maxCap) && maxCap > 0 ? all.slice(0, maxCap) : all;
}

function formatPair(symbol) {
  const clean = String(symbol || '').toUpperCase();
  return clean.endsWith('USDT') ? `${clean.slice(0, -4)}/USDT` : clean;
}

function formatPrice(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1000) return n.toFixed(2);
  if (n >= 1) return n.toFixed(4);
  if (n >= 0.01) return n.toFixed(5);
  return n.toFixed(7);
}

function computeRoiPct(direction, entryPrice, targetPrice, leverageNum) {
  const ep = Number(entryPrice);
  const tp = Number(targetPrice);
  const lev = Number(leverageNum) > 0 ? Number(leverageNum) : 1;
  if (!Number.isFinite(ep) || ep <= 0 || !Number.isFinite(tp) || tp <= 0) return 0;
  const move = direction === 'LONG' ? (tp - ep) / ep : (ep - tp) / ep;
  return Number((move * lev * 100).toFixed(2));
}

const ROUND_TRIP_FEE_RATE = 0.001; // ~0.10% of notional round-trip trading fees

function computeRoundTripFeeRoiPct(leverageNum) {
  const lev = Number(leverageNum) > 0 ? Number(leverageNum) : 1;
  return Number((ROUND_TRIP_FEE_RATE * lev * 100).toFixed(2));
}

function computeNetRoiPct(direction, entryPrice, targetPrice, leverageNum) {
  const ep = Number(entryPrice);
  const tp = Number(targetPrice);
  const lev = Number(leverageNum) > 0 ? Number(leverageNum) : 1;
  if (!Number.isFinite(ep) || ep <= 0 || !Number.isFinite(tp) || tp <= 0) return 0;
  const move = direction === 'LONG' ? (tp - ep) / ep : (ep - tp) / ep;
  const netMove = move - ROUND_TRIP_FEE_RATE;
  return Number((netMove * lev * 100).toFixed(2));
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${totalSec}s`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Supabase (PostgreSQL) initialization & strict signals_history helpers
// ---------------------------------------------------------------------------

function normalizeDirection(val) {
  const s = String(val || '').toUpperCase().trim();
  if (s === 'LONG' || s === 'BUY') return 'LONG';
  if (s === 'SHORT' || s === 'SELL') return 'SHORT';
  return null;
}

function normalizeLifecycleStatus(val, { slHit = false, highestTpHit = 0, archived = false, entryHit = false } = {}) {
  if (slHit) return 'SL HIT';
  if (archived) return 'CLOSED';
  if (highestTpHit >= 2) return 'TP2 HIT';
  if (highestTpHit === 1) return 'TP1 HIT';
  const s = String(val || '').toUpperCase().trim();
  if (s === 'SL HIT' || s === 'SL_HIT' || s === 'STOPPED OUT') return 'SL HIT';
  if (s === 'CLOSED' || s === 'COMPLETED' || s === 'EXPIRED') return 'CLOSED';
  if (s.includes('TP2') || s.includes('TP3')) return 'TP2 HIT';
  if (s.includes('TP1')) return 'TP1 HIT';
  if (s === 'ACTIVE' || entryHit) return 'ACTIVE';
  return 'PENDING';
}

function initSupabaseClient() {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.warn('[Worker] SUPABASE_URL or Supabase key not set (checked SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY) — running in local JSONL fallback mode.');
    return null;
  }
  try {
    const client = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    console.log(`[Worker] Supabase client initialized (${SUPABASE_URL} | key=${SUPABASE_KEY_MODE}).`);
    return client;
  } catch (err) {
    console.warn('[Worker] Supabase init failed:', err?.message || err);
    return null;
  }
}

function resolveLockedMilestone(trade, { currentRoi = 0, mfePct = 0, highestTpHit = 0, slHit = false, nowIso = new Date().toISOString() } = {}) {
  const raw = trade?.raw_data && typeof trade.raw_data === 'object' ? trade.raw_data : {};
  const wasHit10 = Boolean(
    trade?.hit_10_pct_roi ||
      raw.hit_10_pct_roi ||
      trade?.summary_bucket === 'ROI_10_PLUS' ||
      raw.summary_bucket === 'ROI_10_PLUS' ||
      trade?.locked_status === 'WIN_10_ROI' ||
      Number(trade?.mfe_pct || 0) >= 10 ||
      Number(trade?.highestTpHit || 0) >= 1
  );
  const reached10Now = Number(currentRoi) >= 10 || Number(mfePct) >= 10;
  const hit_10_pct_roi = wasHit10 || reached10Now;
  const existingLockAt = trade?.hit_10_pct_at || raw.hit_10_pct_at || null;
  const hit_10_pct_at = hit_10_pct_roi ? existingLockAt || nowIso : null;
  const sl_hit_before_10 = hit_10_pct_roi ? false : Boolean(trade?.sl_hit_before_10 || raw.sl_hit_before_10 || slHit);
  const sl_after_10 = Boolean(hit_10_pct_roi && (trade?.sl_after_10 || raw.sl_after_10 || slHit));
  const isSl5Net = Boolean(
    trade?.closedBySl5Net ||
      trade?.summary_bucket === 'SL_5_NET' ||
      raw.summary_bucket === 'SL_5_NET' ||
      (sl_hit_before_10 && Number(currentRoi) <= -STOP_LOSS_NET_ROI_PCT)
  );
  const summary_bucket = hit_10_pct_roi
    ? 'ROI_10_PLUS'
    : sl_hit_before_10
    ? isSl5Net
      ? 'SL_5_NET'
      : 'LOSS'
    : 'PENDING';
  return {
    hit_10_pct_roi,
    hit_10_pct_at,
    sl_hit_before_10,
    sl_after_10,
    summary_bucket,
    justLocked10: hit_10_pct_roi && !wasHit10
  };
}

function buildTradeSignature(row) {
  return [
    row.status,
    row.archived ? 1 : 0,
    Number(row.sl_price || 0).toFixed(8),
    Number(row.roi_pct || 0).toFixed(2),
    Number(row.mae_pct || 0).toFixed(2),
    Number(row.mfe_pct || 0).toFixed(2),
    row.raw_data?.tp1_hit ? 1 : 0,
    row.raw_data?.tp2_hit ? 1 : 0,
    row.raw_data?.tp3_hit ? 1 : 0,
    row.raw_data?.sl_hit ? 1 : 0,
    row.raw_data?.hit_10_pct_roi ? 1 : 0,
    row.raw_data?.sl_hit_before_10 ? 1 : 0,
    row.raw_data?.sl_after_10 ? 1 : 0,
    row.raw_data?.summary_bucket || 'PENDING'
  ].join('|');
}

function buildSignalHistoryRow(tradeDoc) {
  const direction = normalizeDirection(tradeDoc.direction);
  if (!direction) return null;

  const targets = Array.isArray(tradeDoc.targets) ? tradeDoc.targets : [];
  const tp1Price = Number(targets[0]?.price ?? tradeDoc.tp1_price ?? 0) || null;
  const tp2Price = Number(targets[1]?.price ?? tradeDoc.tp2_price ?? 0) || null;
  const tp3Price = Number(targets[2]?.price ?? tradeDoc.tp3_price ?? 0) || null;
  const highestTpHit = Number(tradeDoc.highestTpHit || 0);
  const slHit = Boolean(tradeDoc.stoppedOut || tradeDoc.sl_hit);
  const archived = Boolean(tradeDoc.archived || slHit || tradeDoc.frozen);
  const closedAsNetBucket = Boolean(
    tradeDoc.closedByNetRoi10 ||
      tradeDoc.closedBySl5Net ||
      tradeDoc.summary_bucket === 'SL_5_NET' ||
      (tradeDoc.status === 'CLOSED' && tradeDoc.summary_bucket === 'ROI_10_PLUS')
  );
  const status = closedAsNetBucket
    ? 'CLOSED'
    : normalizeLifecycleStatus(tradeDoc.status, {
        slHit,
        highestTpHit,
        archived,
        entryHit: Boolean(tradeDoc.entryHit ?? true)
      });

  const nowIso = tradeDoc.updated_at || new Date().toISOString();
  const milestone = resolveLockedMilestone(tradeDoc, {
    currentRoi: Number(tradeDoc.net_roi_pct ?? tradeDoc.roi_pct ?? 0),
    mfePct: Number(tradeDoc.mfe_pct ?? 0),
    highestTpHit,
    slHit,
    nowIso
  });

  return {
    id: String(tradeDoc.id || tradeDoc.doc_id),
    symbol: String(tradeDoc.symbol || '').toUpperCase(),
    timeframe: String(tradeDoc.timeframe || ENTRY_TIMEFRAME),
    direction,
    status,
    date_key: String(tradeDoc.date_key || getDateKeyDhaka(Date.now())),
    entry_price: Number(tradeDoc.entryPrice ?? tradeDoc.entry_price ?? 0),
    sl_price: Number(tradeDoc.stopLossPrice ?? tradeDoc.sl_price ?? 0),
    tp1_price: tp1Price,
    tp2_price: tp2Price,
    tp3_price: tp3Price,
    leverage: Number(tradeDoc.leverageNum ?? tradeDoc.leverage ?? DEFAULT_LEVERAGE),
    roi_pct: Number(Number(tradeDoc.roi_pct ?? 0).toFixed(2)),
    mae_pct: Number(Number(tradeDoc.mae_pct ?? 0).toFixed(2)),
    mfe_pct: Number(Number(tradeDoc.mfe_pct ?? 0).toFixed(2)),
    score: Number(Number(tradeDoc.score ?? 0).toFixed(2)),
    archived,
    raw_data: {
      signalCode: tradeDoc.signalCode ?? null,
      dedup_key: tradeDoc.dedup_key ?? null,
      pair: tradeDoc.pair ?? formatPair(tradeDoc.symbol),
      leverageLabel: tradeDoc.leverageLabel ?? `Cross ${Number(tradeDoc.leverageNum ?? DEFAULT_LEVERAGE)}x`,
      entryRange: tradeDoc.entryRange ?? null,
      stopLossFormatted: tradeDoc.stopLossFormatted ?? null,
      originalStopLossPrice: tradeDoc.originalStopLossPrice ?? tradeDoc.stopLossPrice ?? null,
      live_price: tradeDoc.live_price ?? null,
      targets,
      highestTpHit,
      tp1_hit: Boolean(tradeDoc.tp1_hit || highestTpHit >= 1),
      tp2_hit: Boolean(tradeDoc.tp2_hit || highestTpHit >= 2),
      tp3_hit: Boolean(tradeDoc.tp3_hit || highestTpHit >= 3),
      sl_hit: slHit,
      stoppedOut: slHit,
      frozen: archived,
      hit_10_pct_roi: milestone.hit_10_pct_roi,
      hit_10_pct_at: milestone.hit_10_pct_at,
      sl_hit_before_10: milestone.sl_hit_before_10,
      sl_after_10: milestone.sl_after_10,
      summary_bucket: milestone.summary_bucket,
      net_roi_pct: Number(Number(tradeDoc.net_roi_pct ?? tradeDoc.roi_pct ?? 0).toFixed(2)),
      fee_roi_pct: Number(Number(tradeDoc.fee_roi_pct ?? computeRoundTripFeeRoiPct(tradeDoc.leverageNum ?? tradeDoc.leverage ?? DEFAULT_LEVERAGE)).toFixed(2)),
      riskReward: tradeDoc.riskReward ?? null,
      analysisSentiment: tradeDoc.analysisSentiment ?? (direction === 'LONG' ? 'Bullish' : 'Bearish'),
      reasonBreakdown: tradeDoc.reasonBreakdown ?? null,
      telegramMessageId: tradeDoc.telegramMessageId ?? null,
      newAlertSent: Boolean(tradeDoc.newAlertSent),
      tp1AlertSent: Boolean(tradeDoc.tp1AlertSent),
      tp2AlertSent: Boolean(tradeDoc.tp2AlertSent),
      slAlertSent: Boolean(tradeDoc.slAlertSent),
      super_ten_indicators: tradeDoc.super_ten_indicators ?? null,
      source: tradeDoc.source ?? 'GITHUB_ACTIONS_SUPER_TEN'
    },
    created_at: tradeDoc.created_at || new Date(tradeDoc.createdAtMs || Date.now()).toISOString(),
    updated_at: nowIso
  };
}

function buildTradesPortfolioRow(signalRow) {
  const raw = signalRow.raw_data || {};
  return {
    id: signalRow.id,
    symbol: signalRow.symbol,
    timeframe: signalRow.timeframe,
    direction: signalRow.direction,
    status: signalRow.status,
    date_key: signalRow.date_key,
    entry_price: signalRow.entry_price,
    sl_price: signalRow.sl_price,
    leverage: signalRow.leverage,
    roi_pct: signalRow.roi_pct,
    mae_pct: signalRow.mae_pct,
    mfe_pct: signalRow.mfe_pct,
    hit_10_pct_roi: Boolean(raw.hit_10_pct_roi),
    hit_10_pct_at: raw.hit_10_pct_at || null,
    sl_hit_before_10: Boolean(raw.sl_hit_before_10),
    summary_bucket: raw.summary_bucket || (raw.hit_10_pct_roi ? 'ROI_10_PLUS' : raw.sl_hit_before_10 ? 'LOSS' : 'PENDING'),
    archived: signalRow.archived,
    raw_data: raw,
    created_at: signalRow.created_at,
    updated_at: signalRow.updated_at
  };
}

async function upsertTradePortfolioSafe(_supabase, _signalRow) {
  // All milestone fields (summary_bucket, hit_10_pct_roi, hit_10_pct_at, sl_hit_before_10)
  // are persisted directly inside public.signals_history.raw_data.
  return;
}

function hydrateTradeFromRow(row) {
  const raw = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
  const direction = normalizeDirection(row.direction);
  if (!direction) return null;

  const builtTargets = Array.isArray(raw.targets) && raw.targets.length > 0
    ? raw.targets.map((t) => ({ ...t }))
    : [
        row.tp1_price ? { level: 1, label: 'TP1', price: Number(row.tp1_price), priceFormatted: formatPrice(row.tp1_price), expectedRoiPct: computeRoiPct(direction, row.entry_price, row.tp1_price, row.leverage), hit: Boolean(raw.tp1_hit) } : null,
        row.tp2_price ? { level: 2, label: 'TP2', price: Number(row.tp2_price), priceFormatted: formatPrice(row.tp2_price), expectedRoiPct: computeRoiPct(direction, row.entry_price, row.tp2_price, row.leverage), hit: Boolean(raw.tp2_hit) } : null,
        row.tp3_price ? { level: 3, label: 'TP3', price: Number(row.tp3_price), priceFormatted: formatPrice(row.tp3_price), expectedRoiPct: computeRoiPct(direction, row.entry_price, row.tp3_price, row.leverage), hit: Boolean(raw.tp3_hit) } : null
      ].filter(Boolean);

  const highestTpHit = Number(raw.highestTpHit ?? builtTargets.reduce((m, t) => (t.hit && t.level > m ? t.level : m), 0));
  const slHit = Boolean(raw.sl_hit || raw.stoppedOut || row.status === 'SL HIT');

  const trade = {
    id: row.id,
    doc_id: row.id,
    signalCode: raw.signalCode ?? undefined,
    dedup_key: raw.dedup_key ?? `${row.symbol}_${row.timeframe}_${direction}_${Date.parse(row.created_at) || 0}`,
    symbol: String(row.symbol || '').toUpperCase(),
    pair: raw.pair || formatPair(row.symbol),
    direction,
    timeframe: row.timeframe || ENTRY_TIMEFRAME,
    leverageNum: Number(row.leverage || DEFAULT_LEVERAGE),
    leverageLabel: raw.leverageLabel || `Cross ${Number(row.leverage || DEFAULT_LEVERAGE)}x`,
    entryPrice: Number(row.entry_price || 0),
    entryRange: raw.entryRange || `$${formatPrice(row.entry_price)}`,
    live_price: Number(raw.live_price || row.entry_price || 0),
    stopLossPrice: Number(row.sl_price || 0),
    stopLossFormatted: raw.stopLossFormatted || formatPrice(row.sl_price),
    originalStopLossPrice: Number(raw.originalStopLossPrice || row.sl_price || 0),
    targets: builtTargets,
    highestTpHit,
    stoppedOut: slHit,
    sl_hit: slHit,
    tp1_hit: Boolean(raw.tp1_hit || highestTpHit >= 1),
    tp2_hit: Boolean(raw.tp2_hit || highestTpHit >= 2),
    tp3_hit: Boolean(raw.tp3_hit || highestTpHit >= 3),
    roi_pct: Number(row.roi_pct || 0),
    mae_pct: Number(row.mae_pct || 0),
    mfe_pct: Number(row.mfe_pct || 0),
    score: Number(row.score || 0),
    ...resolveLockedMilestone(
      { ...row, raw_data: raw, highestTpHit, mfe_pct: Number(row.mfe_pct || 0) },
      { currentRoi: Number(row.roi_pct || 0), mfePct: Number(row.mfe_pct || 0), highestTpHit, slHit, nowIso: row.updated_at || new Date().toISOString() }
    ),
    status: row.status,
    status_label: row.status,
    raw_status: row.status,
    archived: Boolean(row.archived || slHit),
    frozen: Boolean(raw.frozen || row.archived || slHit),
    isClosedHistory: Boolean(row.archived || slHit),
    riskReward: raw.riskReward ?? null,
    analysisSentiment: raw.analysisSentiment || (direction === 'LONG' ? 'Bullish' : 'Bearish'),
    reasonBreakdown: raw.reasonBreakdown ?? null,
    telegramMessageId: raw.telegramMessageId ?? null,
    newAlertSent: Boolean(raw.newAlertSent ?? true),
    tp1AlertSent: Boolean(raw.tp1AlertSent),
    tp2AlertSent: Boolean(raw.tp2AlertSent),
    slAlertSent: Boolean(raw.slAlertSent),
    source: raw.source || 'GITHUB_ACTIONS_SUPER_TEN',
    createdAtMs: Date.parse(row.created_at || '') || Date.now(),
    created_at: row.created_at,
    updated_at: row.updated_at,
    date_key: row.date_key
  };

  lastPersistedTradeSignatures.set(row.id, buildTradeSignature(row));
  return trade;
}

async function upsertSignalHistoryIfChanged(supabase, tradeDoc, force = false) {
  const row = buildSignalHistoryRow(tradeDoc);
  if (!row) return false;
  const sig = buildTradeSignature(row);
  if (!force && lastPersistedTradeSignatures.get(row.id) === sig) {
    return false;
  }

  if (!supabase) {
    lastPersistedTradeSignatures.set(row.id, sig);
    return false;
  }

  try {
    const { error } = await supabase
      .from(TABLE_SIGNALS_HISTORY)
      .upsert(row, { onConflict: 'id' });
    if (error) {
      console.warn(`[Worker] Supabase upsert error (${row.id}):`, error.message);
      return false;
    }
    await upsertTradePortfolioSafe(supabase, row);
    lastPersistedTradeSignatures.set(row.id, sig);
    return true;
  } catch (err) {
    console.warn(`[Worker] Supabase upsert failed (${row.id}):`, err?.message || err);
    return false;
  }
}

async function upsertSignalHistoryWithRetry(supabase, tradeDoc, maxAttempts = 3) {
  const row = buildSignalHistoryRow(tradeDoc);
  if (!row) return { ok: false, reason: 'invalid_row' };
  const sig = buildTradeSignature(row);

  if (!supabase) {
    lastPersistedTradeSignatures.set(row.id, sig);
    return { ok: false, skipped: true, reason: 'supabase_unconfigured' };
  }

  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const { error } = await supabase
        .from(TABLE_SIGNALS_HISTORY)
        .upsert(row, { onConflict: 'id' });
      if (!error) {
        await upsertTradePortfolioSafe(supabase, row);
        lastPersistedTradeSignatures.set(row.id, sig);
        return { ok: true, row };
      }
      lastErr = error.message;
      console.warn(`[Worker] Supabase upsert attempt ${attempt}/${maxAttempts} failed (${row.id}):`, error.message);
    } catch (err) {
      lastErr = err?.message || String(err);
      console.warn(`[Worker] Supabase upsert exception attempt ${attempt}/${maxAttempts} (${row.id}):`, lastErr);
    }
    if (attempt < maxAttempts) {
      await sleep(400 * attempt);
    }
  }
  return { ok: false, skipped: false, reason: lastErr || 'unknown_error' };
}

async function hasRecentOrActiveSupabaseSignal(supabase, symbol, timeframe, direction, nowMs = Date.now()) {
  if (!supabase) return { blocked: false, reason: null };
  const sym = String(symbol || '').toUpperCase().trim();
  const tf = String(timeframe || '').trim();
  const dir = String(direction || '').toUpperCase().trim();
  const cutoffIso = new Date(nowMs - SIGNAL_COOLDOWN_MS).toISOString();

  try {
    const [activeRes, recentRes] = await Promise.all([
      supabase
        .from(TABLE_SIGNALS_HISTORY)
        .select('id, status, created_at')
        .eq('symbol', sym)
        .eq('timeframe', tf)
        .eq('archived', false)
        .limit(1),
      supabase
        .from(TABLE_SIGNALS_HISTORY)
        .select('id, direction, created_at')
        .eq('symbol', sym)
        .eq('timeframe', tf)
        .eq('direction', dir)
        .gte('created_at', cutoffIso)
        .order('created_at', { ascending: false })
        .limit(1)
    ]);

    if (activeRes.error) {
      console.warn(`[Worker] Supabase active dedup check warning (${sym} ${tf}):`, activeRes.error.message);
    } else if (Array.isArray(activeRes.data) && activeRes.data.length > 0) {
      return { blocked: true, reason: `ACTIVE signal exists (${activeRes.data[0].id})` };
    }

    if (recentRes.error) {
      console.warn(`[Worker] Supabase cooldown dedup check warning (${sym} ${tf} ${dir}):`, recentRes.error.message);
    } else if (Array.isArray(recentRes.data) && recentRes.data.length > 0) {
      const existingTs = Date.parse(recentRes.data[0].created_at || '') || nowMs;
      recordCooldownTimestamp(sym, tf, dir, existingTs);
      const minsAgo = Math.max(0, Math.round((nowMs - existingTs) / 60_000));
      return { blocked: true, reason: `Duplicate within ${SIGNAL_COOLDOWN_MINUTES}m (${recentRes.data[0].id}, ${minsAgo}m ago)` };
    }
  } catch (err) {
    console.warn(`[Worker] Supabase dedup check exception (${sym} ${tf} ${dir}):`, err?.message || err);
  }
  return { blocked: false, reason: null };
}

async function hydrateStateFromSupabase(supabase) {
  if (stateHydrated || !supabase) return;
  try {
    const cutoffIso = new Date(Date.now() - SIGNAL_COOLDOWN_MS).toISOString();
    const [activeRes, recentRes] = await Promise.all([
      supabase
        .from(TABLE_SIGNALS_HISTORY)
        .select('*')
        .eq('archived', false)
        .order('created_at', { ascending: false })
        .limit(100),
      supabase
        .from(TABLE_SIGNALS_HISTORY)
        .select('id, symbol, timeframe, direction, created_at, updated_at, raw_data')
        .gte('created_at', cutoffIso)
        .order('created_at', { ascending: false })
        .limit(200)
    ]);

    if (activeRes.error) {
      console.warn('[Worker] Supabase hydrate active trades error (will retry next cycle):', activeRes.error.message);
      return;
    }
    stateHydrated = true;

    const hydrated = [];
    for (const row of activeRes.data || []) {
      const trade = hydrateTradeFromRow(row);
      if (trade) {
        hydrated.push(trade);
        recordCooldownTimestamp(
          trade.symbol,
          trade.timeframe,
          trade.direction,
          Date.parse(trade.created_at || '') || trade.createdAtMs || Date.now(),
          trade.dedup_key
        );
      }
    }
    inMemoryActiveTrades = hydrated;

    // Seed 60-minute symbol+timeframe+direction cooldown even for recently closed signals
    let seededCooldowns = 0;
    if (!recentRes.error && Array.isArray(recentRes.data)) {
      for (const r of recentRes.data) {
        const tsMs = Date.parse(r.created_at || r.updated_at || '') || Date.now();
        const dedupKey = r.raw_data?.dedup_key || null;
        if (r.symbol && r.timeframe && r.direction) {
          recordCooldownTimestamp(r.symbol, r.timeframe, r.direction, tsMs, dedupKey);
          seededCooldowns += 1;
        }
      }
    }
    console.log(
      `[Worker] Hydrated ${hydrated.length} active trade(s) and ${seededCooldowns} recent cooldown entry(s) (${SIGNAL_COOLDOWN_MINUTES}m window) from Supabase.`
    );
  } catch (err) {
    console.warn('[Worker] Supabase hydrate exception:', err?.message || err);
  }
}

// ---------------------------------------------------------------------------
// Resilient Live Market Data Fetchers (Binance Futures -> Spot -> Vision Mirror)
// ---------------------------------------------------------------------------

async function fetchJsonWithTimeout(url, timeoutMs = 6000) {
  const waitMs = rateLimitPauseUntilMs - Date.now();
  if (waitMs > 0) {
    await sleep(Math.min(waitMs, 60_000));
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    if (res.status === 429 || res.status === 418) {
      const retryAfterSec = Number(res.headers.get('retry-after') || 0);
      const backoffMs =
        retryAfterSec > 0
          ? retryAfterSec * 1000
          : res.status === 418
          ? 120_000
          : 20_000;
      rateLimitPauseUntilMs = Math.max(rateLimitPauseUntilMs, Date.now() + backoffMs);
      console.warn(`[Worker] Exchange rate limit HTTP ${res.status} — backing off ${Math.round(backoffMs / 1000)}s`);
      return null;
    }
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseKlines(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((k) => Array.isArray(k) && k.length >= 6)
    .map((k) => ({
      time: Number(k[0]),
      openTime: Number(k[0]),
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]),
      closeTime: Number(k[6] || k[0]),
      takerBuyBase: Number(k[9] || 0)
    }))
    .filter((b) => Number.isFinite(b.close) && b.close > 0);
}

async function fetchKlines(symbol, interval, limit = 160) {
  for (const host of BINANCE_REST_HOSTS) {
    const prefix = host.includes('fapi.') ? '/fapi/v1/klines' : '/api/v3/klines';
    const url = `${host}${prefix}?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
    const raw = await fetchJsonWithTimeout(url, 6000);
    const parsed = parseKlines(raw);
    if (parsed.length >= 30) return parsed;
  }
  return [];
}

async function fetchOrderbookL2(symbol, limit = 20) {
  for (const host of BINANCE_REST_HOSTS) {
    const prefix = host.includes('fapi.') ? '/fapi/v1/depth' : '/api/v3/depth';
    const url = `${host}${prefix}?symbol=${encodeURIComponent(symbol)}&limit=${limit}`;
    const d = await fetchJsonWithTimeout(url, 5000);
    if (Array.isArray(d?.bids) && Array.isArray(d?.asks) && d.bids.length > 0 && d.asks.length > 0) {
      return {
        bids: d.bids.slice(0, limit).map((r) => [parseFloat(r[0]), parseFloat(r[1])]),
        asks: d.asks.slice(0, limit).map((r) => [parseFloat(r[0]), parseFloat(r[1])])
      };
    }
  }
  return { bids: [], asks: [] };
}

async function fetchLivePrices(symbols) {
  const map = {};
  for (const host of BINANCE_REST_HOSTS) {
    const prefix = host.includes('fapi.') ? '/fapi/v1/ticker/price' : '/api/v3/ticker/price';
    const raw = await fetchJsonWithTimeout(`${host}${prefix}`, 6000);
    if (Array.isArray(raw) && raw.length > 0) {
      const symSet = new Set(symbols);
      for (const row of raw) {
        if (row?.symbol && symSet.has(row.symbol)) {
          const p = parseFloat(row.price);
          if (Number.isFinite(p) && p > 0) map[row.symbol] = p;
        }
      }
      if (Object.keys(map).length > 0) return map;
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// Telegram Dispatch Helper (standardized ACSB header + dual deep links)
// ---------------------------------------------------------------------------

let telegramQueue = Promise.resolve();
let telegramLastSendAtMs = 0;
let telegramRetryAfterUntilMs = 0;
const MIN_TELEGRAM_INTERVAL_MS = 3100;

async function sendTelegram(html, options = {}) {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!token || !chatId) {
    return { ok: false, skipped: true, messageId: null };
  }

  const payload = {
    chat_id: chatId,
    text: html,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    disable_notification: true
  };
  if (options.reply_markup) payload.reply_markup = options.reply_markup;
  if (Number.isFinite(Number(options.reply_to_message_id)) && Number(options.reply_to_message_id) > 0) {
    payload.reply_to_message_id = Math.floor(Number(options.reply_to_message_id));
    payload.allow_sending_without_reply = true;
  }

  const execute = async () => {
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const cooldownLeftMs = telegramRetryAfterUntilMs - Date.now();
        if (cooldownLeftMs > 0) {
          if (cooldownLeftMs > 40000 || attempt > 0) {
            return { ok: false, skipped: false, messageId: null, error: `Rate-limited; retry after ${Math.ceil(cooldownLeftMs / 1000)}s` };
          }
          await sleep(cooldownLeftMs);
        }
        const gapMs = MIN_TELEGRAM_INTERVAL_MS - (Date.now() - telegramLastSendAtMs);
        if (gapMs > 0) await sleep(gapMs);

        telegramLastSendAtMs = Date.now();
        const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const json = await res.json().catch(() => null);
        if (res.status === 429) {
          const retryMatch = String(json?.description || '').match(/retry after\s+(\d+)/i);
          const retrySec = Number(json?.parameters?.retry_after) || Number(res.headers.get('retry-after')) || (retryMatch ? Number(retryMatch[1]) : 30);
          const backoffMs = (Math.max(1, Math.ceil(retrySec)) + 1) * 1000;
          telegramRetryAfterUntilMs = Math.max(telegramRetryAfterUntilMs, Date.now() + backoffMs);
          console.log(`[Telegram] Rate-limited (HTTP 429); backing off ${Math.ceil(backoffMs / 1000)}s.`);
          if (attempt === 0 && backoffMs <= 40000) continue;
          return { ok: false, skipped: false, messageId: null, error: json?.description || `HTTP 429` };
        }
        if (!res.ok || !json?.ok) {
          console.error(`[Telegram] Error HTTP ${res.status}: ${json?.description || res.statusText}`);
          return { ok: false, skipped: false, messageId: null, error: json?.description || res.statusText };
        }
        return { ok: true, skipped: false, messageId: Number(json?.result?.message_id) || null };
      }
      return { ok: false, skipped: false, messageId: null, error: 'Rate-limit retries exhausted' };
    } catch (err) {
      console.error('[Telegram] Network failure:', err?.message || err);
      return { ok: false, skipped: false, messageId: null, error: err?.message || String(err) };
    }
  };

  const p = telegramQueue.then(execute, execute);
  telegramQueue = p.then(() => undefined, () => undefined);
  return p;
}

// ---------------------------------------------------------------------------
// Core Single Scan Cycle
// ---------------------------------------------------------------------------

async function runSingleScanCycle(supabase, bridge, runStartedAtMs = Date.now()) {
  const startedAt = Date.now();
  const symbols = await resolveScanSymbols();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  const appBaseUrl = getAppBaseUrl();
  console.log(
    `[Worker] Starting scan cycle | Symbols=${symbols.length} | Batch=${SCAN_BATCH_SIZE} | TF=${ENTRY_TIMEFRAME} | AppURL=${appBaseUrl} | Supabase=${supabase ? 'CONNECTED' : 'LOCAL_JSONL'}`
  );

  // 1. Hydrate open trades once from Supabase, then maintain state strictly in memory
  await hydrateStateFromSupabase(supabase);
  const cooldownMap = inMemoryCooldownMap;
  const activeTrades = inMemoryActiveTrades;

  // 2. Fetch live prices & BTC benchmark candles
  const [livePrices, btcCandles] = await Promise.all([
    fetchLivePrices(symbols.includes('BTCUSDT') ? symbols : ['BTCUSDT', ...symbols]),
    fetchKlines('BTCUSDT', ENTRY_TIMEFRAME, 160)
  ]);

  let updatedTrades = 0;
  let newSignalsEmitted = 0;
  let snapshotsRecorded = 0;
  const latestDynWeights = {};
  const openOnlyTrades = activeTrades.filter(
    (t) =>
      !t.frozen &&
      !t.stoppedOut &&
      !t.archived &&
      !t.sl_hit &&
      t.status !== 'SL HIT' &&
      t.status !== 'CLOSED'
  );
  const activeSymbols = new Set(openOnlyTrades.map((t) => String(t.symbol || '').toUpperCase()));
  const activePairTfKeys = new Set(
    openOnlyTrades.map((t) => getActivePairTfKey(t.symbol, t.timeframe || ENTRY_TIMEFRAME))
  );
  let reservedOpenSlots = openOnlyTrades.length;

  // 3. Evaluate existing open trades for +10% Net TP / -5% Net SL / TP1 / TP2 / TP3 / MAE / MFE updates
  for (let idx = 0; idx < activeTrades.length; idx++) {
    const trade = activeTrades[idx];
    if (
      trade.frozen ||
      trade.stoppedOut ||
      trade.archived ||
      trade.sl_hit ||
      trade.status === 'SL HIT' ||
      trade.status === 'CLOSED' ||
      trade.status === 'STOPPED OUT'
    ) {
      continue;
    }
    const sym = String(trade.symbol || '').toUpperCase();
    const px = livePrices[sym];
    if (!Number.isFinite(px) || px <= 0) continue;

    const isLong = trade.direction === 'LONG';
    const entryPrice = Number(trade.entryPrice || 0);
    const stopLossPrice = Number(trade.stopLossPrice || 0);
    const lev = Number(trade.leverageNum || DEFAULT_LEVERAGE);
    const targets = Array.isArray(trade.targets) ? trade.targets.map((t) => ({ ...t })) : [];
    if (entryPrice <= 0 || stopLossPrice <= 0 || targets.length === 0) continue;

    let highestTpHit = Number(trade.highestTpHit || 0);
    const nextSl = stopLossPrice;
    let stoppedOut = Boolean(trade.stoppedOut);
    let status = trade.raw_status || trade.status || 'MONITORING';
    let archived = Boolean(trade.archived);
    let changed = false;

    const tp1AlertSent = Boolean(trade.tp1AlertSent);
    const tp2AlertSent = Boolean(trade.tp2AlertSent);
    const slAlertSent = Boolean(trade.slAlertSent);

    const nextFlags = {
      newAlertSent: Boolean(trade.newAlertSent ?? true),
      tp1AlertSent,
      tp2AlertSent,
      slAlertSent
    };

    const createdMs = Date.parse(trade.created_at || '') || Number(trade.createdAtMs || startedAt);
    const periodText = formatDuration(startedAt - createdMs);

    const feeRoiPct = computeRoundTripFeeRoiPct(lev);
    const liveNetRoi = computeNetRoiPct(trade.direction, entryPrice, px, lev);
    let closedByNetRoi10 = false;
    let closedBySl5Net = false;
    let slCloseRoi = null;

    // Check strict -5% Net ROI Stop Loss (either live net ROI <= -5.0% or SL price reached)
    const slHit = isLong ? px <= nextSl : px >= nextSl;
    const netSlHit = liveNetRoi <= -STOP_LOSS_NET_ROI_PCT;
    if ((slHit || netSlHit) && !stoppedOut) {
      closedBySl5Net = true;
      stoppedOut = true;
      archived = true;
      status = 'CLOSED';
      changed = true;
      const slPriceRoi = computeNetRoiPct(trade.direction, entryPrice, nextSl, lev);
      const slRoi = slHit && !netSlHit ? Math.min(liveNetRoi, slPriceRoi) : liveNetRoi;
      slCloseRoi = Number(slRoi.toFixed(2));
      console.log(
        `[Worker] CLOSED AT -5% NET SL: ${trade.pair || formatPair(sym)} ${trade.direction} (${lev}x, net=${slCloseRoi.toFixed(2)}%, fee=${feeRoiPct.toFixed(2)}%) -> status='CLOSED', summary_bucket='SL_5_NET'`
      );

      if (!nextFlags.slAlertSent) {
        const msg = buildFollowUpTelegramMessage({
          signalId: trade.id || trade.doc_id,
          signalCode: trade.signalCode,
          eventType: 'SL',
          pair: trade.pair || formatPair(sym),
          timeframe: trade.timeframe || ENTRY_TIMEFRAME,
          direction: trade.direction,
          leverageNum: lev,
          entryPrice,
          eventPrice: netSlHit ? px : nextSl,
          stopLossPrice: nextSl,
          roiPct: slCloseRoi,
          periodText,
          chatId,
          telegramMessageId: trade.telegramMessageId,
          tab: 'portfolio'
        });
        const res = await sendTelegram(msg.html, {
          reply_markup: msg.reply_markup,
          reply_to_message_id: msg.reply_to_message_id
        });
        if (res.ok || res.skipped) nextFlags.slAlertSent = true;
      }

      // Record post-mortem root cause (append-only)
      const pmDoc = {
        id: `pm-${trade.doc_id}-${startedAt}`,
        doc_id: `pm-${trade.doc_id}-${startedAt}`,
        indicatorId: 'ml_obi_dom',
        pair: trade.pair || formatPair(sym),
        symbol: sym,
        direction: trade.direction,
        timeframe: trade.timeframe || ENTRY_TIMEFRAME,
        entryPrice,
        stopLossPrice: nextSl,
        slRoiPct: slCloseRoi,
        timestamp: startedAt,
        rootCauseTag: 'STOP_LOSS_HIT',
        diagnosticNote: 'Live net ROI reached -5.0% Stop Loss threshold (including fees).',
        created_at: new Date(startedAt).toISOString(),
        updated_at: new Date(startedAt).toISOString(),
        date_key: getDateKeyDhaka(startedAt),
        archived: false
      };
      await appendPermanentPostMortem(pmDoc, 'WORKER_SL_POSTMORTEM');

      // Feed negative outcome back to SUPER TEN engine for dynamic weight tuning
      try {
        await bridge.recordOutcome(sym, 'ml_obi_dom', 0);
      } catch {
        // Non-fatal outcome update
      }
    } else if (liveNetRoi >= 10) {
      // Immediately close as CLOSED with summary_bucket='ROI_10_PLUS' as soon as net ROI >= 10% (do not wait for TP2/TP3)
      closedByNetRoi10 = true;
      archived = true;
      status = 'CLOSED';
      changed = true;
      if (highestTpHit < 1) highestTpHit = 1;
      for (const tp of targets) {
        if (Number(tp.level) === 1 && !tp.hit) {
          tp.hit = true;
          tp.hitAt = startedAt;
          tp.hitRoiPct = liveNetRoi;
        }
      }

      if (!nextFlags.tp1AlertSent) {
        const msg = buildFollowUpTelegramMessage({
          signalId: trade.id || trade.doc_id,
          signalCode: trade.signalCode,
          eventType: 'TP1',
          targetLevel: 1,
          pair: trade.pair || formatPair(sym),
          timeframe: trade.timeframe || ENTRY_TIMEFRAME,
          direction: trade.direction,
          leverageNum: lev,
          entryPrice,
          eventPrice: px,
          stopLossPrice: nextSl,
          roiPct: liveNetRoi,
          periodText,
          chatId,
          telegramMessageId: trade.telegramMessageId,
          tab: 'portfolio'
        });
        const res = await sendTelegram(msg.html, {
          reply_markup: msg.reply_markup,
          reply_to_message_id: msg.reply_to_message_id
        });
        if (res.ok || res.skipped) {
          nextFlags.tp1AlertSent = true;
        }
      }

      try {
        await bridge.recordOutcome(sym, 'ml_obi_dom', 1);
      } catch {
        // Non-fatal outcome update
      }
    } else {
      // Check TP1 / TP2 / TP3 (without prematurely closing before net ROI >= 10% unless final TP)
      for (const tp of targets) {
        if (tp.hit) continue;
        const targetPrice = Number(tp.price || 0);
        if (targetPrice <= 0) continue;
        const reached = isLong ? px >= targetPrice : px <= targetPrice;
        if (!reached) continue;

        const tpNetRoi = computeNetRoiPct(trade.direction, entryPrice, targetPrice, lev);
        if (Number(tp.level) === 1 && tpNetRoi < 10) {
          // Wait until fee-adjusted net ROI actually reaches >= 10%
          continue;
        }

        tp.hit = true;
        tp.hitAt = startedAt;
        tp.hitRoiPct = tpNetRoi;
        if (Number(tp.level || 1) > highestTpHit) highestTpHit = Number(tp.level || 1);
        status = highestTpHit >= 2 ? 'TP2 HIT' : 'TP1 HIT';
        changed = true;

        const isFinalTp = Number(tp.level) >= targets.length;
        if (isFinalTp) {
          archived = true;
        }

        const shouldSendTp =
          (Number(tp.level) === 1 && !nextFlags.tp1AlertSent) ||
          (Number(tp.level) === 2 && !nextFlags.tp2AlertSent) ||
          Number(tp.level) >= 3;

        if (shouldSendTp) {
          const msg = buildFollowUpTelegramMessage({
            signalId: trade.id || trade.doc_id,
            signalCode: trade.signalCode,
            eventType: Number(tp.level) === 2 ? 'TP2' : Number(tp.level) === 1 ? 'TP1' : 'TP3',
            targetLevel: Number(tp.level),
            pair: trade.pair || formatPair(sym),
            timeframe: trade.timeframe || ENTRY_TIMEFRAME,
            direction: trade.direction,
            leverageNum: lev,
            entryPrice,
            eventPrice: targetPrice,
            stopLossPrice: nextSl,
            roiPct: tpNetRoi,
            periodText,
            chatId,
            telegramMessageId: trade.telegramMessageId,
            tab: isFinalTp ? 'portfolio' : 'signals'
          });
          const res = await sendTelegram(msg.html, {
            reply_markup: msg.reply_markup,
            reply_to_message_id: msg.reply_to_message_id
          });
          if (res.ok || res.skipped) {
            if (Number(tp.level) === 1) nextFlags.tp1AlertSent = true;
            if (Number(tp.level) === 2) nextFlags.tp2AlertSent = true;
          }
        }

        try {
          await bridge.recordOutcome(sym, 'ml_obi_dom', 1);
        } catch {
          // Non-fatal outcome update
        }
      }
    }

    // Track live fee-adjusted net ROI / MAE / MFE in memory; upsert to Supabase ONLY if changed
    const currentRoi = slCloseRoi !== null
      ? slCloseRoi
      : stoppedOut
      ? computeNetRoiPct(trade.direction, entryPrice, nextSl, lev)
      : liveNetRoi;
    const slCapRoi = slCloseRoi !== null
      ? slCloseRoi
      : computeNetRoiPct(trade.direction, entryPrice, nextSl, lev);
    const prevMae = Number.isFinite(Number(trade.mae_pct)) ? Number(trade.mae_pct) : 0;
    const prevMfe = Number.isFinite(Number(trade.mfe_pct)) ? Number(trade.mfe_pct) : 0;
    // On SL hit, freeze MAE and MFE immediately
    const nextMae = Number(
      (stoppedOut ? Math.min(prevMae, currentRoi, slCapRoi) : Math.min(prevMae, currentRoi)).toFixed(2)
    );
    const nextMfe = Number(
      (
        stoppedOut
          ? prevMfe
          : Math.max(prevMfe, currentRoi, ...targets.filter((t) => t.hit).map((t) => Number(t.hitRoiPct || 0)))
      ).toFixed(2)
    );
    const maeChanged = Math.abs(nextMae - prevMae) >= 0.01;
    const mfeChanged = Math.abs(nextMfe - prevMfe) >= 0.01;
    const nowIsoEval = new Date(startedAt).toISOString();
    const milestone = resolveLockedMilestone(
      { ...trade, closedBySl5Net: closedBySl5Net || trade.closedBySl5Net },
      {
        currentRoi,
        mfePct: nextMfe,
        highestTpHit,
        slHit: stoppedOut,
        nowIso: nowIsoEval
      }
    );
    if (closedByNetRoi10) {
      console.log(
        `[Worker] CLOSED AT +10% NET ROI: ${trade.pair || sym} ${trade.direction} (${lev}x, net=${currentRoi.toFixed(2)}%, fee=${feeRoiPct.toFixed(2)}%) -> status='CLOSED', summary_bucket='ROI_10_PLUS'`
      );
    } else if (milestone.justLocked10) {
      changed = true;
      console.log(`[Worker] 10% ROI LOCKED: ${trade.pair || sym} ${trade.direction} (+${Math.max(currentRoi, nextMfe).toFixed(2)}% net ROI) -> summary_bucket='ROI_10_PLUS'`);
    } else if (stoppedOut && milestone.hit_10_pct_roi) {
      console.log(`[Worker] SL after 10% ROI: ${trade.pair || sym} remains permanently locked in ROI_10_PLUS.`);
    }

    if (changed || maeChanged || mfeChanged) {
      const nowIso = nowIsoEval;
      const lifecycleStatus = closedByNetRoi10 || closedBySl5Net
        ? 'CLOSED'
        : normalizeLifecycleStatus(status, {
            slHit: stoppedOut,
            highestTpHit,
            archived,
            entryHit: true
          });

      const updatedDoc = {
        ...trade,
        live_price: px,
        stopLossPrice: nextSl,
        stopLossFormatted: formatPrice(nextSl),
        targets,
        highestTpHit,
        tp1_hit: highestTpHit >= 1,
        tp2_hit: highestTpHit >= 2,
        tp3_hit: highestTpHit >= 3,
        sl_hit: stoppedOut,
        stoppedOut,
        closedByNetRoi10,
        closedBySl5Net,
        roi_pct: Number(currentRoi.toFixed(2)),
        net_roi_pct: Number(currentRoi.toFixed(2)),
        fee_roi_pct: feeRoiPct,
        mae_pct: nextMae,
        mfe_pct: nextMfe,
        hit_10_pct_roi: closedByNetRoi10 ? true : milestone.hit_10_pct_roi,
        hit_10_pct_at: closedByNetRoi10 ? (milestone.hit_10_pct_at || nowIso) : milestone.hit_10_pct_at,
        sl_hit_before_10: closedByNetRoi10 ? false : milestone.sl_hit_before_10,
        sl_after_10: milestone.sl_after_10,
        summary_bucket: closedByNetRoi10
          ? 'ROI_10_PLUS'
          : closedBySl5Net && !milestone.hit_10_pct_roi
          ? 'SL_5_NET'
          : milestone.summary_bucket,
        frozen: Boolean(stoppedOut || archived),
        status: lifecycleStatus,
        status_label: lifecycleStatus,
        raw_status: lifecycleStatus,
        isClosedHistory: archived,
        archived,
        ...nextFlags,
        updated_at: nowIso,
        updated_date_key: getDateKeyDhaka(startedAt)
      };

      activeTrades[idx] = updatedDoc;
      if (archived) {
        activeSymbols.delete(sym);
        activePairTfKeys.delete(getActivePairTfKey(sym, trade.timeframe || ENTRY_TIMEFRAME));
      }

      const persisted = await upsertSignalHistoryIfChanged(supabase, updatedDoc, changed);
      if (changed || persisted) {
        updatedTrades += 1;
        await appendPermanentTrade(updatedDoc, archived ? 'WORKER_TRADE_CLOSED' : 'WORKER_TRADE_UPDATE');
        await sleep(150);
      }
    }
  }
  // Prune archived/frozen trades from active in-memory array after persisting final closed state
  inMemoryActiveTrades = activeTrades.filter((t) => !t.archived && !t.frozen && !t.stoppedOut);

  // Precompute BTC 1-bar & 4-bar momentum to symmetrically guard altcoin SHORTs against BTC pumps
  let btc1BarPct = 0;
  let btc4BarPct = 0;
  if (Array.isArray(btcCandles) && btcCandles.length >= 6) {
    const btcCurr = Number(btcCandles[btcCandles.length - 1]?.close || 0);
    const btcPrev1 = Number(btcCandles[btcCandles.length - 2]?.close || 0);
    const btcPrev4 = Number(btcCandles[btcCandles.length - 5]?.close || 0);
    if (btcPrev1 > 0 && btcCurr > 0) btc1BarPct = ((btcCurr - btcPrev1) / btcPrev1) * 100;
    if (btcPrev4 > 0 && btcCurr > 0) btc4BarPct = ((btcCurr - btcPrev4) / btcPrev4) * 100;
  }

  // 4. Evaluate ALL symbols in small rate-limit-safe batches via super_ten_engine.py
  const cooldownUpdates = {};
  const rejectCounts = {
    HTF: 0,
    ADX: 0,
    Vol: 0,
    RSI: 0,
    ATR: 0,
    Confluence: 0,
    Agree: 0,
    Veto: 0,
    RR: 0,
    SL: 0,
    Opp: 0,
    Dedup: 0,
    Cap: 0,
    SaveErr: 0,
    NoData: 0
  };
  let adxChopTotal = 0;
  let bestCandidate = { symbol: '-', score: 0, status: 'NONE' };
  const vetoCounts = {
    VWAP: 0,
    ATR: 0,
    Vol: 0,
    RSI: 0,
    EMA: 0,
    MTF: 0,
    BTC: 0,
    Opp: 0,
    SL: 0
  };
  for (let i = 0; i < symbols.length; i += SCAN_BATCH_SIZE) {
    if (stopRequested || (!SINGLE_RUN && Date.now() - runStartedAtMs >= MAX_RUNTIME_MS)) {
      console.log(`[Worker] Shutdown window reached during scan (${i}/${symbols.length} scanned) — exiting cycle cleanly.`);
      break;
    }

    const batch = symbols.slice(i, i + SCAN_BATCH_SIZE);
    await Promise.all(batch.map(async (symbol) => {
    let slotReservedForSymbol = false;
    try {
      const [candlesPrimary, candles1h, candles4h, orderbook] = await Promise.all([
        fetchKlines(symbol, ENTRY_TIMEFRAME, 160),
        fetchKlines(symbol, '1h', 160),
        fetchKlines(symbol, '4h', 120),
        fetchOrderbookL2(symbol, 20)
      ]);
      if (candlesPrimary.length < 40) {
        rejectCounts.NoData += 1;
        return;
      }

      const latestCandle = candlesPrimary[candlesPrimary.length - 1];
      const candleTime = Number(latestCandle.openTime || startedAt);
      const btcRef = symbol === 'BTCUSDT' ? candlesPrimary : btcCandles;

      const superTen = await bridge.evaluateSnapshot(
        {
          symbol,
          candles_primary: candlesPrimary,
          candles_1h: candles1h,
          candles_4h: candles4h,
          btc_candles_primary: btcRef,
          agg_trades: [],
          orderbook,
          leverage: Math.min(MAX_NEW_SIGNAL_LEVERAGE, DEFAULT_LEVERAGE),
          ts: startedAt
        },
        8000
      );

      if (!superTen || !superTen.master) {
        rejectCounts.NoData += 1;
        return;
      }
      snapshotsRecorded += 1;

      // Capture dynamic weights emitted by super_ten_engine.py
      if (superTen.indicators && typeof superTen.indicators === 'object') {
        for (const [indId, indVal] of Object.entries(superTen.indicators)) {
          if (indVal && typeof indVal.dyn_weight === 'number') {
            latestDynWeights[indId] = indVal.dyn_weight;
          }
        }
      }

      const rawStatusLabel = String(superTen.master.status_label || superTen.status_label || 'PENDING').toUpperCase();
      const direction = String(superTen.master.direction || superTen.master.signal || superTen.direction || 'NEUTRAL').toUpperCase();
      const lifecycleStatusLabel =
        rawStatusLabel === 'LONG' || rawStatusLabel === 'SHORT'
          ? 'ACTIVE'
          : rawStatusLabel === 'NEUTRAL'
          ? 'PENDING'
          : rawStatusLabel;
      const vetoReasons = Array.isArray(superTen.master.veto_reasons) ? superTen.master.veto_reasons : [];
      if (vetoReasons.length > 0) {
        const hitRules = new Set();
        for (const r of vetoReasons) {
          const rs = String(r || '').toUpperCase();
          if (rs.includes('VWAP_STRETCH')) hitRules.add('VWAP');
          if (rs.includes('SUPERTREND_ATR_STRETCH')) hitRules.add('ATR');
          if (rs.includes('MIN_VOLUME_RATIO')) hitRules.add('Vol');
          if (rs.includes('RSI_SAFE_ZONE') || rs.includes('RSI_OVERBOUGHT') || rs.includes('RSI_OVERSOLD')) hitRules.add('RSI');
          if (rs.includes('EMA_RIBBON_CONFLICT')) hitRules.add('EMA');
          if (rs.includes('MTF_')) hitRules.add('MTF');
          if (rs.includes('BTC_DUMP_GUARD')) hitRules.add('BTC');
          if (rs.includes('OPPOSING_INDICATORS')) hitRules.add('Opp');
          if (rs.includes('SL_DISTANCE_TOO_WIDE')) hitRules.add('SL');
        }
        for (const key of hitRules) {
          vetoCounts[key] += 1;
        }
      }
      const docId = `${symbol}_${ENTRY_TIMEFRAME}_${candleTime}`;
      const dedupKey = `${symbol}_${ENTRY_TIMEFRAME}_${direction}_${candleTime}`;
      const nowIso = new Date(startedAt).toISOString();
      const dateKey = getDateKeyDhaka(candleTime);

      // Intermediate scan snapshots stay strictly in memory (NO Supabase write for NEUTRAL/VETOED/unchanged scans)
      const signalSnapshot = {
        id: docId,
        doc_id: docId,
        dedup_key: dedupKey,
        symbol,
        pair: formatPair(symbol),
        timeframe: ENTRY_TIMEFRAME,
        status: lifecycleStatusLabel,
        status_label: lifecycleStatusLabel,
        direction,
        master_score_pct: Number(superTen.master.score_pct || 0),
        agree_long: Number(superTen.master.agree_long || 0),
        agree_short: Number(superTen.master.agree_short || 0),
        directional_total: Number(superTen.master.directional_total || 0),
        veto_reasons: vetoReasons,
        risk: superTen.risk || null,
        super_ten_indicators: superTen.indicators || null,
        source: 'GITHUB_ACTIONS_SUPER_TEN',
        created_at: new Date(candleTime).toISOString(),
        updated_at: nowIso,
        date_key: dateKey,
        archived: false
      };

      await appendPermanentSignal(signalSnapshot, `SUPER_TEN_${lifecycleStatusLabel}`);

      const rawEntry = Number(superTen.risk?.entry ?? superTen.risk?.entry_price ?? latestCandle.close);
      const rawSl = Number(superTen.risk?.stop_loss ?? superTen.risk?.sl_price ?? 0);

      const isActionable =
        (lifecycleStatusLabel === 'ACTIVE' || rawStatusLabel === 'LONG' || rawStatusLabel === 'SHORT') &&
        (direction === 'LONG' || direction === 'SHORT') &&
        vetoReasons.length === 0 &&
        superTen.risk &&
        rawEntry > 0 &&
        rawSl > 0;

      const masterScorePct = Number(superTen.master.score_pct || 0);
      const absScorePct = Math.abs(masterScorePct);
      const thresholdPct = Number(superTen.master.threshold_pct ?? 65);
      const minAgree = Number(superTen.master.min_agree ?? 5);
      const bestAgree = Math.max(
        Number(superTen.master.agree_long || 0),
        Number(superTen.master.agree_short || 0)
      );
      const adxInd = superTen.indicators?.tr_adx;
      const adxVal = Number(adxInd?.adx ?? 0);
      const isAdxChop = adxInd?.regime_gate === 'CHOP_MASK' || (Number.isFinite(adxVal) && adxVal < MIN_ADX_TREND);
      if (isAdxChop) {
        adxChopTotal += 1;
      }
      const rawTp2ForRr = Number(superTen.risk?.tp2_price ?? superTen.risk?.tp2 ?? 0);
      const rawRr =
        rawEntry > 0 && rawSl > 0 && rawTp2ForRr > 0
          ? Math.abs(rawTp2ForRr - rawEntry) / Math.max(1e-9, Math.abs(rawEntry - rawSl))
          : 0;
      if (absScorePct > Math.abs(bestCandidate.score)) {
        bestCandidate = {
          symbol: formatPair(symbol),
          score: masterScorePct,
          status: lifecycleStatusLabel
        };
      }

      if (!isActionable) {
        if (vetoReasons.length > 0 || lifecycleStatusLabel === 'VETOED') {
          rejectCounts.Veto += 1;
        } else if (absScorePct < thresholdPct) {
          if (isAdxChop) {
            rejectCounts.ADX += 1;
          } else {
            rejectCounts.Confluence += 1;
          }
        } else if (bestAgree < minAgree) {
          rejectCounts.Agree += 1;
        } else if (rawRr > 0 && rawRr < 1.0) {
          rejectCounts.RR += 1;
        } else if (rawEntry <= 0 || rawSl <= 0) {
          rejectCounts.SL += 1;
        } else {
          rejectCounts.Confluence += 1;
        }
        return;
      }

      // Mandatory HTF (1h) Trend Alignment + 4h Non-Conflict (stricter 4h gate for SHORTs)
      const tf1hTrend = String(superTen.indicators?.smc_mtf_align?.tf_1h?.trend || 'NEUTRAL').toUpperCase();
      const tf4hTrend = String(superTen.indicators?.smc_mtf_align?.tf_4h?.trend || 'NEUTRAL').toUpperCase();
      const htfAligned =
        (direction === 'LONG' && tf1hTrend === 'BULLISH' && tf4hTrend !== 'BEARISH') ||
        (direction === 'SHORT' &&
          tf1hTrend === 'BEARISH' &&
          (tf4hTrend === 'BEARISH' || (tf4hTrend !== 'BULLISH' && absScorePct >= 85)));
      if (!htfAligned) {
        rejectCounts.HTF += 1;
        console.log(
          `[Worker] SKIPPED ${formatPair(symbol)} ${direction}: HTF mismatch (1h=${tf1hTrend}, 4h=${tf4hTrend}).`
        );
        return;
      }

      // Symmetric BTC Pump/Dump Guard (blocks alt LONG on BTC dump & alt SHORT on BTC pump)
      if (symbol !== 'BTCUSDT' && direction === 'LONG' && (btc1BarPct <= -0.6 || btc4BarPct <= -1.25)) {
        rejectCounts.Veto += 1;
        vetoCounts.BTC += 1;
        console.log(
          `[Worker] SKIPPED ${formatPair(symbol)} LONG: BTC Dump Guard active (1b=${btc1BarPct.toFixed(2)}%, 4b=${btc4BarPct.toFixed(2)}%).`
        );
        return;
      }
      if (symbol !== 'BTCUSDT' && direction === 'SHORT' && (btc1BarPct >= 0.55 || btc4BarPct >= 1.1)) {
        rejectCounts.Veto += 1;
        vetoCounts.BTC += 1;
        console.log(
          `[Worker] SKIPPED ${formatPair(symbol)} SHORT: BTC Pump Guard active (1b=${btc1BarPct.toFixed(2)}%, 4b=${btc4BarPct.toFixed(2)}%).`
        );
        return;
      }

      // ADX >= 19 + Directional DI confirmation so flat/choppy or counter-DI coins are skipped
      const plusDiVal = Number(adxInd?.plus_di ?? 0);
      const minusDiVal = Number(adxInd?.minus_di ?? 0);
      const diAligned = direction === 'LONG' ? plusDiVal > minusDiVal : minusDiVal > plusDiVal;
      if (!Number.isFinite(adxVal) || adxVal < MIN_ADX_TREND || !diAligned) {
        rejectCounts.ADX += 1;
        console.log(
          `[Worker] SKIPPED ${formatPair(symbol)} ${direction}: ADX=${Number.isFinite(adxVal) ? adxVal.toFixed(1) : '0.0'} (+DI=${plusDiVal.toFixed(1)}/-DI=${minusDiVal.toFixed(1)}).`
        );
        return;
      }

      // Volume Confirmation (>= 1.0x 20-bar average) to skip dead/low-liquidity fakeouts
      let volRatio15m = 1.0;
      if (candlesPrimary.length >= 22) {
        const prev20Vols = candlesPrimary.slice(-21, -1).map((c) => Number(c.volume || 0));
        const avgPrev20Vol = prev20Vols.reduce((a, b) => a + b, 0) / prev20Vols.length;
        const recentMaxVol = Math.max(
          Number(candlesPrimary[candlesPrimary.length - 1]?.volume || 0),
          Number(candlesPrimary[candlesPrimary.length - 2]?.volume || 0)
        );
        volRatio15m = avgPrev20Vol > 0 ? recentMaxVol / avgPrev20Vol : 0;
      }
      if (!Number.isFinite(volRatio15m) || volRatio15m < MIN_VOLUME_RATIO) {
        rejectCounts.Vol += 1;
        console.log(
          `[Worker] SKIPPED ${formatPair(symbol)} ${direction}: Low volume ratio ${volRatio15m.toFixed(2)}x < ${MIN_VOLUME_RATIO}x.`
        );
        return;
      }

      // Avoid chasing exhausted RSI extremes & anti-divergence check
      const rsiInd = superTen.indicators?.osc_rsi_14;
      const rsiVal = Number(rsiInd?.rsi ?? 50);
      const rsiDiv = String(rsiInd?.divergence || 'NONE').toUpperCase();
      const rsiSafe =
        (direction === 'LONG' && rsiVal >= 43 && rsiVal <= 62 && rsiDiv !== 'REGULAR_BEAR_DIV') ||
        (direction === 'SHORT' && rsiVal >= 38 && rsiVal <= 55 && rsiDiv !== 'REGULAR_BULL_DIV');
      if (!rsiSafe) {
        rejectCounts.RSI += 1;
        console.log(
          `[Worker] SKIPPED ${formatPair(symbol)} ${direction}: Exhausted/divergent RSI (${rsiVal.toFixed(1)}, div=${rsiDiv}).`
        );
        return;
      }

      // Prevent chasing late VWAP / Supertrend extensions
      const vwapZ = Math.abs(Number(superTen.indicators?.of_session_vwap?.z_score ?? 0));
      const stDistAtr = Math.abs(Number(superTen.indicators?.tr_supertrend?.distance_in_atr ?? 0));
      if (vwapZ > MAX_VWAP_Z_SCORE || stDistAtr > MAX_ST_DIST_ATR) {
        rejectCounts.Veto += 1;
        if (vwapZ > MAX_VWAP_Z_SCORE) vetoCounts.VWAP += 1;
        if (stDistAtr > MAX_ST_DIST_ATR) vetoCounts.ATR += 1;
        console.log(
          `[Worker] SKIPPED ${formatPair(symbol)} ${direction}: Extended entry (|VWAP Z|=${vwapZ.toFixed(2)}, ST_ATR=${stDistAtr.toFixed(2)}).`
        );
        return;
      }

      // Volatility Cushion Check for 5x SL (~0.90% room): reject hyper-noisy (>1.35% 15m ATR) or dead (<0.15% ATR) pairs
      const atr14Val = Number(superTen.risk?.atr14 ?? 0);
      const atr14Pct = rawEntry > 0 && atr14Val > 0 ? (atr14Val / rawEntry) * 100 : 0.6;
      if (atr14Pct > MAX_ATR14_PCT_FOR_5X || atr14Pct < MIN_ATR14_PCT_FOR_5X) {
        rejectCounts.ATR += 1;
        console.log(
          `[Worker] SKIPPED ${formatPair(symbol)} ${direction}: 15m ATR ${atr14Pct.toFixed(2)}% outside [${MIN_ATR14_PCT_FOR_5X}%, ${MAX_ATR14_PCT_FOR_5X}%] 5x SL cushion.`
        );
        return;
      }

      // Asymmetric Confluence Gate: LONG >= 80%, SHORT >= 82% (cuts historical <80% and weak SHORT losses)
      const requiredScore = direction === 'SHORT' ? MIN_SCORE_SHORT : MIN_SCORE_LONG;
      if (absScorePct < requiredScore) {
        rejectCounts.Confluence += 1;
        console.log(
          `[Worker] SKIPPED ${formatPair(symbol)} ${direction}: Score ${absScorePct.toFixed(1)}% < ${requiredScore}%.`
        );
        return;
      }

      // Dynamic Leverage Cap & SL Distance Guard (Risk Safety)
      const slDistancePct = Math.abs((rawSl - rawEntry) / rawEntry) * 100;
      const maxSafeLeverage = slDistancePct > 0 ? Math.max(1, Math.floor(80 / slDistancePct)) : 1;
      if (!Number.isFinite(slDistancePct) || slDistancePct <= 0 || slDistancePct > 10.0) {
        rejectCounts.SL += 1;
        console.log(
          `[Worker] SKIPPED ${formatPair(symbol)} ${direction}: SL distance ${slDistancePct.toFixed(2)}% exceeds safe limit.`
        );
        return;
      }

      // Safety filter: reject signal if 2 or more indicators warn against the entry direction
      const opposingDirCount =
        direction === 'LONG'
          ? Number(superTen.master.agree_short || 0)
          : Number(superTen.master.agree_long || 0);
      let opposingGuardCount = 0;
      if (superTen.indicators && typeof superTen.indicators === 'object') {
        const btcInd = superTen.indicators.ml_btc_dump_guard;
        const mtfInd = superTen.indicators.smc_mtf_align;
        const cvdInd = superTen.indicators.of_cvd;
        if (direction === 'LONG' && btcInd?.veto_long) opposingGuardCount += 1;
        if (direction === 'SHORT' && btcInd?.veto_short) opposingGuardCount += 1;
        if (direction === 'LONG' && mtfInd?.blocks_long) opposingGuardCount += 1;
        if (direction === 'SHORT' && mtfInd?.blocks_short) opposingGuardCount += 1;
        if (direction === 'SHORT' && Number(cvdInd?.vote ?? 0) === 1) opposingGuardCount += 1;
      }
      const totalOpposingCount = opposingDirCount + opposingGuardCount;
      if (totalOpposingCount >= 2) {
        rejectCounts.Opp += 1;
        console.log(
          `[Worker] SKIPPED ${formatPair(symbol)} ${direction}: ${totalOpposingCount} indicators warn against entry.`
        );
        return;
      }

      const emitNowMs = Date.now();
      const pairTfKey = getActivePairTfKey(symbol, ENTRY_TIMEFRAME);
      const cooldownKey = getCooldownKey(symbol, ENTRY_TIMEFRAME, direction);
      const memCooldown = isInMemoryCooldown(symbol, ENTRY_TIMEFRAME, direction, emitNowMs);

      if (cooldownMap[dedupKey] || memCooldown.blocked) {
        rejectCounts.Dedup += 1;
        if (memCooldown.blocked) {
          console.log(`[Worker] DEDUP SKIPPED ${formatPair(symbol)} ${ENTRY_TIMEFRAME} ${direction}: cooldown active (${memCooldown.remainingMin}m left).`);
        }
        return;
      }
      if (activeSymbols.has(symbol) || activePairTfKeys.has(pairTfKey)) {
        rejectCounts.Dedup += 1;
        console.log(`[Worker] DEDUP SKIPPED ${formatPair(symbol)} ${ENTRY_TIMEFRAME} ${direction}: ACTIVE trade already open.`);
        return;
      }
      if (reservedOpenSlots >= MAX_ACTIVE_TRADES) {
        rejectCounts.Cap += 1;
        return;
      }

      // Synchronously reserve slot & cooldown key before awaiting Supabase/Telegram I/O to avoid batch race conditions
      activeSymbols.add(symbol);
      activePairTfKeys.add(pairTfKey);
      reservedOpenSlots += 1;
      slotReservedForSymbol = true;
      const prevCooldownTs = inMemorySymbolCooldownMs.get(cooldownKey) || 0;
      recordCooldownTimestamp(symbol, ENTRY_TIMEFRAME, direction, emitNowMs, dedupKey);

      // Live Supabase dedup check (blocks duplicates across overlapping runners or new candle boundaries)
      const dbDedup = await hasRecentOrActiveSupabaseSignal(supabase, symbol, ENTRY_TIMEFRAME, direction, emitNowMs);
      if (dbDedup.blocked) {
        rejectCounts.Dedup += 1;
        console.log(`[Worker] DB DEDUP SKIPPED ${formatPair(symbol)} ${ENTRY_TIMEFRAME} ${direction}: ${dbDedup.reason}`);
        activeSymbols.delete(symbol);
        activePairTfKeys.delete(pairTfKey);
        reservedOpenSlots = Math.max(0, reservedOpenSlots - 1);
        slotReservedForSymbol = false;
        return;
      }

      const leverageNum = Math.max(1, Math.min(MAX_NEW_SIGNAL_LEVERAGE, DEFAULT_LEVERAGE, maxSafeLeverage));
      const entryPrice = rawEntry;
      // Enforce exact -5.0% Net ROI SL (gross loss at SL = -(5.0 - fee_pct) / leverage)
      const feePct = computeRoundTripFeeRoiPct(leverageNum);
      const slMove = Math.max(0.1, STOP_LOSS_NET_ROI_PCT - feePct) / 100 / leverageNum;
      const stopLossPrice =
        direction === 'LONG' ? entryPrice * (1 - slMove) : entryPrice * (1 + slMove);
      // TP1 equals exact +10.0% NET ROI after round-trip trading fees
      const tp1SpotMove = (0.10 / leverageNum) + ROUND_TRIP_FEE_RATE;
      const tp1 =
        direction === 'LONG'
          ? entryPrice * (1 + tp1SpotMove)
          : Math.max(entryPrice * 0.05, entryPrice * (1 - tp1SpotMove));
      const rawTp2 = Number(
        superTen.risk.tp2 ??
          superTen.risk.tp2_price ??
          (direction === 'LONG' ? entryPrice * 1.022 : entryPrice * 0.978)
      );
      const rawTp3 = Number(
        superTen.risk.tp3 ??
          superTen.risk.tp3_price ??
          (direction === 'LONG' ? entryPrice * 1.036 : entryPrice * 0.964)
      );
      const tp2 =
        direction === 'LONG'
          ? Math.max(rawTp2, tp1 * 1.005)
          : Math.max(entryPrice * 0.05, Math.min(rawTp2, tp1 * 0.995));
      const tp3 =
        direction === 'LONG'
          ? Math.max(rawTp3, tp2 * 1.008)
          : Math.max(entryPrice * 0.05, Math.min(rawTp3, tp2 * 0.992));

      const targets = [
        {
          level: 1,
          label: 'TP1',
          price: tp1,
          priceFormatted: formatPrice(tp1),
          expectedRoiPct: computeRoiPct(direction, entryPrice, tp1, leverageNum),
          hit: false
        },
        {
          level: 2,
          label: 'TP2',
          price: tp2,
          priceFormatted: formatPrice(tp2),
          expectedRoiPct: computeRoiPct(direction, entryPrice, tp2, leverageNum),
          hit: false
        },
        {
          level: 3,
          label: 'TP3',
          price: tp3,
          priceFormatted: formatPrice(tp3),
          expectedRoiPct: computeRoiPct(direction, entryPrice, tp3, leverageNum),
          hit: false
        }
      ];

      const riskReward = Number(Math.abs(tp2 - entryPrice) / Math.max(1e-9, Math.abs(entryPrice - stopLossPrice))).toFixed(2);
      const signalCode = `SIG-${String(candleTime).slice(-4)}`;

      const tgMsg = buildNewSignalTelegramMessage({
        signalId: docId,
        signalCode,
        pair: formatPair(symbol),
        timeframe: ENTRY_TIMEFRAME,
        direction,
        leverageNum,
        entryRange: `$${formatPrice(entryPrice)}`,
        entryPrice,
        stopLossFormatted: `$${formatPrice(stopLossPrice)}`,
        stopLossPrice,
        targets,
        score: Number(superTen.master.score_pct || 0),
        riskReward: `1:${riskReward}`,
        analysisSentiment: direction === 'LONG' ? 'Bullish' : 'Bearish',
        reasonBreakdown: `SUPER TEN (${superTen.master.agree_long}L/${superTen.master.agree_short}S of ${superTen.master.directional_total})`
      });

      const emittedIso = new Date(emitNowMs).toISOString();
      const emittedDateKey = getDateKeyDhaka(emitNowMs);

      const tradeDoc = {
        id: docId,
        doc_id: docId,
        signalCode,
        dedup_key: dedupKey,
        cooldown_key: cooldownKey,
        symbol,
        pair: formatPair(symbol),
        direction,
        timeframe: ENTRY_TIMEFRAME,
        leverageNum,
        leverageLabel: `Cross ${leverageNum}x`,
        entryPrice,
        entryRange: `$${formatPrice(entryPrice)}`,
        live_price: Number(livePrices[symbol] || entryPrice),
        stopLossPrice,
        stopLossFormatted: formatPrice(stopLossPrice),
        originalStopLossPrice: stopLossPrice,
        targets,
        highestTpHit: 0,
        stoppedOut: false,
        status: 'ACTIVE',
        status_label: 'ACTIVE',
        raw_status: 'ACTIVE',
        isClosedHistory: false,
        archived: false,
        frozen: false,
        tp1_hit: false,
        tp2_hit: false,
        tp3_hit: false,
        sl_hit: false,
        mae_pct: 0,
        mfe_pct: 0,
        roi_pct: 0,
        hit_10_pct_roi: false,
        hit_10_pct_at: null,
        sl_hit_before_10: false,
        sl_after_10: false,
        summary_bucket: 'PENDING',
        super_ten_indicators: superTen.indicators || null,
        score: Number(superTen.master.score_pct || 0),
        riskReward: `1:${riskReward}`,
        analysisSentiment: direction === 'LONG' ? 'Bullish' : 'Bearish',
        reasonBreakdown: `SUPER TEN Confluence ${Number(superTen.master.score_pct || 0).toFixed(1)}%`,
        telegramMessageId: null,
        newAlertSent: false,
        tp1AlertSent: false,
        tp2AlertSent: false,
        slAlertSent: false,
        source: 'GITHUB_ACTIONS_SUPER_TEN',
        createdAtMs: emitNowMs,
        created_at: emittedIso,
        updated_at: emittedIso,
        date_key: emittedDateKey
      };

      // Save to Supabase FIRST so Telegram and Portfolio Today's Pending never drift out of sync
      const preSaveRes = await upsertSignalHistoryWithRetry(supabase, tradeDoc, 3);
      if (supabase && !preSaveRes.ok) {
        rejectCounts.SaveErr += 1;
        console.error(
          `[Worker] CRITICAL: Supabase save failed for ${tradeDoc.pair} ${direction} (${docId}) — skipping Telegram send (${preSaveRes.reason}).`
        );
        if (prevCooldownTs > 0) {
          inMemorySymbolCooldownMs.set(cooldownKey, prevCooldownTs);
        } else {
          inMemorySymbolCooldownMs.delete(cooldownKey);
        }
        delete cooldownMap[dedupKey];
        activeSymbols.delete(symbol);
        activePairTfKeys.delete(pairTfKey);
        reservedOpenSlots = Math.max(0, reservedOpenSlots - 1);
        slotReservedForSymbol = false;
        return;
      }

      const tgRes = await sendTelegram(tgMsg.html, { reply_markup: tgMsg.reply_markup });
      tradeDoc.telegramMessageId = tgRes.messageId ?? null;
      tradeDoc.newAlertSent = Boolean(tgRes.ok);
      tradeDoc.updated_at = new Date().toISOString();

      await appendPermanentTrade(tradeDoc, 'WORKER_TRADE_OPENED');
      if (supabase && tgRes.ok) {
        await upsertSignalHistoryWithRetry(supabase, tradeDoc, 2);
      }
      slotReservedForSymbol = false;

      cooldownMap[dedupKey] = emittedIso;
      cooldownUpdates[cooldownKey] = emittedIso;
      inMemoryActiveTrades.push(tradeDoc);
      activeSymbols.add(symbol);
      activePairTfKeys.add(pairTfKey);
      newSignalsEmitted += 1;
      console.log(`[Worker] NEW SIGNAL emitted & synced: ${tradeDoc.pair} ${ENTRY_TIMEFRAME} ${direction} (${tradeDoc.score}%) | docId=${docId} | tg=${tgRes.ok ? 'SENT' : 'SKIPPED'}`);
      await sleep(300);
    } catch (err) {
      if (slotReservedForSymbol) {
        activeSymbols.delete(symbol);
        activePairTfKeys.delete(getActivePairTfKey(symbol, ENTRY_TIMEFRAME));
        reservedOpenSlots = Math.max(0, reservedOpenSlots - 1);
      }
      console.warn(`[Worker] Error processing ${symbol}:`, err?.message || err);
    }
    }));

    if (i + SCAN_BATCH_SIZE < symbols.length) {
      await sleep(SCAN_BATCH_DELAY_MS);
    }
  }

  // 5. Persist local JSONL snapshot of SUPER TEN dynamic weights (no unnecessary DB writes)
  const nowIso = new Date().toISOString();
  const dateKey = getDateKeyDhaka(Date.now());
  if (Object.keys(latestDynWeights).length > 0) {
    const weightsPayload = {
      doc_id: 'super_ten_weights',
      dyn_weights: latestDynWeights,
      updated_at: nowIso,
      created_at: nowIso,
      date_key: dateKey,
      source: 'GITHUB_ACTIONS_SUPER_TEN',
      archived: false
    };
    await appendPermanentSettings(weightsPayload, 'SUPER_TEN_DYN_WEIGHTS');
  }

  console.log(
    `[Worker] Scan complete in ${Date.now() - startedAt}ms | Evaluated=${snapshotsRecorded}/${symbols.length} | UpdatedTrades=${updatedTrades} | NewSignals=${newSignalsEmitted}`
  );
  console.log(
    `[Worker] Rejected: HTF=${rejectCounts.HTF}, ADX=${rejectCounts.ADX}(chop=${adxChopTotal}), Vol=${rejectCounts.Vol}, RSI=${rejectCounts.RSI}, ATR=${rejectCounts.ATR}, Confluence=${rejectCounts.Confluence}, Agree=${rejectCounts.Agree}, Veto=${rejectCounts.Veto}, RR=${rejectCounts.RR}, SL=${rejectCounts.SL}, Opp=${rejectCounts.Opp}, Dedup=${rejectCounts.Dedup}, Cap=${rejectCounts.Cap}, SaveErr=${rejectCounts.SaveErr}, NoData=${rejectCounts.NoData} | Best=${bestCandidate.symbol} ${bestCandidate.score.toFixed(1)}% (${bestCandidate.status})`
  );
  console.log(
    `[Worker] Vetoed: VWAP=${vetoCounts.VWAP}, ATR=${vetoCounts.ATR}, Vol=${vetoCounts.Vol}, RSI=${vetoCounts.RSI}, EMA=${vetoCounts.EMA}, MTF=${vetoCounts.MTF}, BTC=${vetoCounts.BTC}, Opp=${vetoCounts.Opp}, SL=${vetoCounts.SL}`
  );
}

async function main() {
  const runStartedAtMs = Date.now();
  const supabase = initSupabaseClient();
  const bridge = new SuperTenBridge({ autoStart: false });

  const handleShutdownSignal = (sig) => {
    console.log(`[Worker] Received ${sig} — finishing current step and exiting cleanly.`);
    stopRequested = true;
  };
  process.on('SIGINT', handleShutdownSignal);
  process.on('SIGTERM', handleShutdownSignal);

  try {
    if (SINGLE_RUN) {
      await runSingleScanCycle(supabase, bridge, runStartedAtMs);
      return;
    }

    console.log(
      `[Worker] Starting continuous full-market loop | Pause=15s | MaxRuntime=${Math.round(MAX_RUNTIME_MS / 60000)}m`
    );

    let cycle = 0;
    while (!stopRequested && Date.now() - runStartedAtMs < MAX_RUNTIME_MS) {
      cycle += 1;
      try {
        await runSingleScanCycle(supabase, bridge, runStartedAtMs);
      } catch (err) {
        console.warn(`[Worker] Cycle #${cycle} error (continuing loop):`, err?.message || err);
      }

      if (stopRequested || Date.now() - runStartedAtMs >= MAX_RUNTIME_MS) {
        break;
      }

      console.log(`[Worker] Cycle #${cycle} complete — pausing ${LOOP_INTERVAL_MS / 1000}s before next full scan...`);
      await new Promise((r) => setTimeout(r, LOOP_INTERVAL_MS));
    }

    console.log(
      `[Worker] Clean shutdown after ${cycle} cycles (${Math.round((Date.now() - runStartedAtMs) / 60000)}m elapsed).`
    );
  } finally {
    process.removeListener('SIGINT', handleShutdownSignal);
    process.removeListener('SIGTERM', handleShutdownSignal);
    bridge.close();
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('[Worker] Fatal error:', err?.message || err);
    process.exit(1);
  });
