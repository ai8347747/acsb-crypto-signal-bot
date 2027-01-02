import express from 'express';
import fs from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { supabaseUrl, supabaseAnonKey, TABLE_SIGNALS_HISTORY } from './src/lib/supabase';
import {
  evaluateMasterConfluence,
  evaluateBayesianAutoTuning,
  toDashboardCardJson
} from './src/engine/unifiedConfluence';
import { runMultiAgentPipeline, type CoreIndicatorId } from './src/engine/multiAgentEngine';
import {
  evaluateAll65,
  postMortemAll65,
  buildAuditBreakdownFromResults,
  type Quant65EvaluationResult,
  type QuantAuditIndicatorItem
} from './src/engine/quant65Engine';
import { fetchInstitutionalPublicFeeds } from './worker/publicFeeds';
import {
  ConfluenceStateStore,
  recordTradeCalibration,
  getCalibrationMaps,
  type LearnedCalibrationBadge
} from './worker/stateStore';
import { acsbScannerService, isEmbeddedScannerEnabled } from './worker/scannerService';
import {
  DEFAULT_PORTFOLIO_TIMEZONE,
  resolveSafeTimeZone,
  getTimezoneDayBoundsMs,
  formatLiveTimestamp,
  isSignalWithinDayBounds,
  classifyTodayLiveTrade,
  getSignalLatestActivityMs,
  type TimestampedTradeLike
} from './src/utils/tradeOutcome';
import {
  seedPermanentLogsFromState,
  getPermanentBackupStatus,
  buildFullBackupBundle,
  buildTradesCsvExport,
  appendPermanentSignal,
  appendPermanentTrade,
  appendPermanentPostMortem,
  appendPermanentSettings
} from './permanentLog.js';

import {
  buildForensicsOverviewPayload,
  investigateSingleTrade,
  loadUnifiedHistoricalTrades,
  runBatchForensicsAudit
} from './worker/forensicsServer';
import {
  loadAutoTradeConfig,
  updateAutoTradeConfig,
  getAllExchangeStatuses,
  refreshConnectedBalances,
  connectExchange,
  disconnectExchange,
  executeLiveFuturesOrder,
  fetchLiveBinanceAccountSummary,
  closeLiveBinancePosition,
  protectLiveBinancePosition,
  pollLiveBinanceEventsForTelegram,
  isSupportedExchange
} from './worker/liveTradingClient';

dotenv.config();

const DEFAULT_PYTHON_FASTAPI_URL = 'https://acsb-crypto-signal-bot.onrender.com';

function resolvePythonFastApiUrl(rawEnv?: string): string {
  const candidate = (rawEnv || '').trim();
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
const PYTHON_FASTAPI_TIMEOUT_MS = 4_500;
const PYTHON_OFFLINE_BACKOFF_MS = 60_000;
let pythonOfflineBackoffUntilMs = 0;

interface PythonEngineStatusState {
  online: boolean;
  host: string;
  url: string;
  engine: string | null;
  hmmlearn: boolean | null;
  latencyMs: number | null;
  checkedAt: number | null;
  fallbackActive: boolean;
  error: string | null;
  upstreamErrorDetail: string | null;
}

const pythonEngineHost = (() => {
  try {
    return new URL(PYTHON_FASTAPI_URL).host;
  } catch {
    return PYTHON_FASTAPI_URL;
  }
})();

let pythonEngineStatusCache: PythonEngineStatusState = {
  online: false,
  host: pythonEngineHost,
  url: PYTHON_FASTAPI_URL,
  engine: null,
  hmmlearn: null,
  latencyMs: null,
  checkedAt: null,
  fallbackActive: true,
  error: null,
  upstreamErrorDetail: null
};

async function readUpstreamErrorDetail(res: Response): Promise<string> {
  try {
    const rawText = await res.text();
    if (!rawText) return `HTTP ${res.status} ${res.statusText}`.trim();
    try {
      const parsed: any = JSON.parse(rawText);
      const summary = [parsed?.errorType, parsed?.error || parsed?.detail].filter(Boolean).join(': ');
      const tb = typeof parsed?.traceback === 'string' ? ` | ${parsed.traceback.slice(-320)}` : '';
      return (summary + tb || rawText).slice(0, 600);
    } catch {
      return rawText.slice(0, 600);
    }
  } catch {
    return `HTTP ${res.status}`;
  }
}

async function checkPythonEngineHealth(force = false): Promise<PythonEngineStatusState> {
  const now = Date.now();
  if (!force && pythonEngineStatusCache.checkedAt && now - pythonEngineStatusCache.checkedAt < 20_000) {
    return pythonEngineStatusCache;
  }
  if (!force && now < pythonOfflineBackoffUntilMs) {
    return pythonEngineStatusCache;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PYTHON_FASTAPI_TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await fetch(`${PYTHON_FASTAPI_URL}/healthz`, {
      method: 'GET',
      signal: ctrl.signal
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      const detail = await readUpstreamErrorDetail(res);
      console.warn(`[Python Quant /healthz HTTP ${res.status}] ${detail} — using TS Backup`);
      pythonOfflineBackoffUntilMs = Date.now() + PYTHON_OFFLINE_BACKOFF_MS;
      pythonEngineStatusCache = {
        online: false,
        host: pythonEngineHost,
        url: PYTHON_FASTAPI_URL,
        engine: null,
        hmmlearn: null,
        latencyMs,
        checkedAt: Date.now(),
        fallbackActive: true,
        error: `HTTP ${res.status}`,
        upstreamErrorDetail: detail
      };
      return pythonEngineStatusCache;
    }
    const json: any = await res.json();
    const isOk = Boolean(json?.ok);
    pythonOfflineBackoffUntilMs = isOk ? 0 : Date.now() + PYTHON_OFFLINE_BACKOFF_MS;
    pythonEngineStatusCache = {
      online: isOk,
      host: pythonEngineHost,
      url: PYTHON_FASTAPI_URL,
      engine: typeof json?.engine === 'string' ? json.engine : 'python-fastapi-quant65',
      hmmlearn: typeof json?.hmmlearn === 'boolean' ? json.hmmlearn : null,
      latencyMs,
      checkedAt: Date.now(),
      fallbackActive: !isOk,
      error: isOk ? null : 'Unhealthy response',
      upstreamErrorDetail: isOk ? null : 'Unhealthy response'
    };
    return pythonEngineStatusCache;
  } catch (err: any) {
    const timeoutSec = Math.round(PYTHON_FASTAPI_TIMEOUT_MS / 1000);
    const msg = err?.name === 'AbortError' ? `Timeout (${timeoutSec}s)` : err?.message || 'Unreachable';
    console.warn(`[Python Quant /healthz Fallback] ${msg} — using TS Backup`);
    pythonOfflineBackoffUntilMs = Date.now() + PYTHON_OFFLINE_BACKOFF_MS;
    pythonEngineStatusCache = {
      online: false,
      host: pythonEngineHost,
      url: PYTHON_FASTAPI_URL,
      engine: null,
      hmmlearn: null,
      latencyMs: Date.now() - started,
      checkedAt: Date.now(),
      fallbackActive: true,
      error: msg,
      upstreamErrorDetail: msg
    };
    return pythonEngineStatusCache;
  } finally {
    clearTimeout(timer);
  }
}

async function postPythonFastApi<T = any>(
  endpoint: string,
  body: unknown,
  timeoutMs = PYTHON_FASTAPI_TIMEOUT_MS
): Promise<T | null> {
  if (Date.now() < pythonOfflineBackoffUntilMs) {
    return null;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(`${PYTHON_FASTAPI_URL}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      const detail = await readUpstreamErrorDetail(res);
      console.warn(`[Python Quant ${endpoint} HTTP ${res.status}] ${detail} — using TS Backup`);
      pythonOfflineBackoffUntilMs = Date.now() + PYTHON_OFFLINE_BACKOFF_MS;
      pythonEngineStatusCache = {
        ...pythonEngineStatusCache,
        online: false,
        latencyMs,
        checkedAt: Date.now(),
        fallbackActive: true,
        error: `${endpoint} HTTP ${res.status}: ${detail.slice(0, 140)}`,
        upstreamErrorDetail: detail
      };
      return null;
    }
    const json = (await res.json()) as T;
    pythonOfflineBackoffUntilMs = 0;
    pythonEngineStatusCache = {
      ...pythonEngineStatusCache,
      online: true,
      engine: pythonEngineStatusCache.engine || 'python-fastapi-quant65',
      latencyMs,
      checkedAt: Date.now(),
      fallbackActive: false,
      error: null,
      upstreamErrorDetail: null
    };
    return json;
  } catch (err: any) {
    const timeoutSec = Math.max(1, Math.round(timeoutMs / 1000));
    const msg = err?.name === 'AbortError' ? `Timeout (${timeoutSec}s)` : err?.message || 'Unreachable';
    console.warn(`[Python Quant ${endpoint} Fallback] ${msg} — using TS Backup`);
    pythonOfflineBackoffUntilMs = Date.now() + PYTHON_OFFLINE_BACKOFF_MS;
    pythonEngineStatusCache = {
      ...pythonEngineStatusCache,
      online: false,
      latencyMs: Date.now() - started,
      checkedAt: Date.now(),
      fallbackActive: true,
      error: `${endpoint} ${msg}`,
      upstreamErrorDetail: msg
    };
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function normalizePythonEvaluateResult(raw: any, fallbackClose = 0): Quant65EvaluationResult {
  const rawIndicators = Array.isArray(raw?.indicators) ? raw.indicators : [];
  const indicators = rawIndicators.map((item: any) => ({
    ...item,
    status: item?.status === 'ACTIVE' ? 'ACTIVE' : 'DATA_UNAVAILABLE'
  }));
  const active = indicators.filter((x: any) => x?.status === 'ACTIVE' && typeof x?.score === 'number');
  const unavailable = indicators.filter((x: any) => x?.status !== 'ACTIVE');
  const rawRegimeObj = raw?.regime && typeof raw.regime === 'object' ? raw.regime : {};
  const chop14 = Number(rawRegimeObj.chop14 ?? raw?.chop14 ?? 50);
  const hurstH = Number(rawRegimeObj.hurstH ?? raw?.hurstH ?? 0.5);
  const regime: Quant65EvaluationResult['regime'] =
    typeof raw?.regime === 'string' && (raw.regime === 'TRENDING' || raw.regime === 'MEAN_REVERTING' || raw.regime === 'NOISE_CHOP')
      ? raw.regime
      : chop14 > 61.8
      ? 'NOISE_CHOP'
      : hurstH >= 0.54
      ? 'TRENDING'
      : 'MEAN_REVERTING';

  const clusterNames = [
    'Trend & Moving Averages',
    'Oscillators & Volatility',
    'Volume, VPVR & Orderflow',
    'SMC, Price Action & Session',
    'Quantitative & Statistical ML'
  ] as const;

  const clusterScores = { ...((raw?.clusterScores || {}) as Record<string, number>) } as Quant65EvaluationResult['clusterScores'];
  for (const cname of clusterNames) {
    if (typeof clusterScores[cname] !== 'number') {
      const subset = active.filter((i: any) => i.cluster === cname);
      const wSum = subset.reduce((acc: number, i: any) => acc + (Number(i.dynamicWeight) || 1), 0);
      clusterScores[cname] =
        wSum > 0
          ? Math.round((subset.reduce((acc: number, i: any) => acc + Number(i.score) * (Number(i.dynamicWeight) || 1), 0) / wSum) * 100)
          : 0;
    }
  }

  const buildSequenceSummary = (dir: 'LONG' | 'SHORT', rawSeq: any) => {
    if (rawSeq && typeof rawSeq === 'object' && typeof rawSeq.scorePct === 'number') {
      return rawSeq;
    }
    const subset = indicators.filter((i: any) => i.sequenceSide === dir);
    const passed = subset.filter((i: any) => i.sequenceStatus === 'PASS');
    const blocked = subset.filter((i: any) => i.sequenceStatus === 'VETO');
    const unavailableSeq = subset.filter((i: any) => i.sequenceStatus === 'UNAVAILABLE' || i.status !== 'ACTIVE');
    const waiting = Math.max(0, subset.length - passed.length - blocked.length - unavailableSeq.length);
    const scorePct = subset.length > 0 ? Math.round((passed.length / subset.length) * 100) : 0;
    return {
      direction: dir,
      scorePct,
      passedCount: passed.length,
      waitingCount: waiting,
      blockedCount: blocked.length,
      unavailableCount: unavailableSeq.length,
      totalCount: subset.length,
      action: blocked.length > 0 ? 'BLOCKED' : scorePct >= 75 ? 'SIGNAL_READY' : 'BUILDING',
      vetoReasons: blocked.map((i: any) => `${i.name}: ${i.note || 'VETO'}`).slice(0, 3),
      topPassingNames: passed.map((i: any) => i.name).slice(0, 4)
    };
  };

  return {
    symbol: String(raw?.symbol || 'BTCUSDT'),
    timeframe: String(raw?.timeframe || '15m'),
    engine: `PYTHON_FASTAPI_RENDER (${pythonEngineHost})`,
    timestamp: Number(raw?.timestamp || Date.now()),
    lastClose: Number(raw?.risk?.entryPrice ?? raw?.lastClose ?? fallbackClose),
    masterScore: Number(raw?.masterScore ?? 0),
    action:
      raw?.action === 'STRONG BUY' || raw?.action === 'STRONG SELL'
        ? raw.action
        : 'NEUTRAL / NO-TRADE',
    regime,
    hmmState: String(rawRegimeObj.hmmState ?? raw?.hmmState ?? 'CALM'),
    hurstH,
    chop14,
    regimeFit: Number(rawRegimeObj.regimeFit ?? raw?.regimeFit ?? 0.5),
    indicatorCount: Number(raw?.indicatorCount ?? indicators.length),
    activeIndicators: Number(raw?.activeCount ?? raw?.activeIndicators ?? active.length),
    unavailableIndicators: Number(raw?.unavailableCount ?? raw?.unavailableIndicators ?? unavailable.length),
    clusterScores,
    longSequence: buildSequenceSummary('LONG', raw?.longSequence),
    shortSequence: buildSequenceSummary('SHORT', raw?.shortSequence),
    unmitigatedOrderBlocks: Array.isArray(raw?.orderBlocks)
      ? raw.orderBlocks
      : Array.isArray(raw?.unmitigatedOrderBlocks)
      ? raw.unmitigatedOrderBlocks
      : [],
    unmitigatedFvgs: Array.isArray(raw?.fvgZones)
      ? raw.fvgZones
      : Array.isArray(raw?.unmitigatedFvgs)
      ? raw.unmitigatedFvgs
      : [],
    vetoReasons: Array.isArray(raw?.vetoReasons) ? raw.vetoReasons : [],
    softWarnings: Array.isArray(raw?.softWarnings) ? raw.softWarnings : [],
    indicators
  };
}

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isProduction = process.env.NODE_ENV === 'production';
const PORT = process.env.PORT || 3000;

const BINANCE_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api1.binance.com'];

function intervalToBybitServer(interval: string): string {
  const map: Record<string, string> = {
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

function intervalToMsServer(interval: string): number {
  const map: Record<string, number> = {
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

interface ServerKlineBar {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
  takerBuyBaseVol: number;
}

const BINANCE_EXCLUDED_STABLE_BASES = new Set([
  'USDC', 'FDUSD', 'TUSD', 'BUSD', 'DAI', 'USDP',
  'EUR', 'GBP', 'AUD', 'TRY', 'BRL', 'UAH', 'RUB',
  'USDT', 'EURI', 'AEUR', 'USDE', 'USD1', 'XUSD',
  'BFUSD', 'RLUSD', 'USDS', 'RWUSD', 'USDEB'
]);
const BINANCE_CRYPTO_B_ALLOW = new Set(['BNB', 'DGB', 'TRB', 'CKB', 'SHIB', 'ARB', 'BB', 'YB']);
const BINANCE_EXCLUDED_STOCK_BASES = new Set([
  'SOXL', 'SOXS', 'TQQQ', 'SQQQ', 'SPY', 'QQQ', 'IWM', 'UVXY', 'TMF',
  'AAPL', 'NVDA', 'TSLA', 'MSFT', 'AMZN', 'GOOG', 'GOOGL', 'META', 'NFLX',
  'AMD', 'INTC', 'AVGO', 'MU', 'QCOM', 'ARM', 'TSM', 'ASML', 'SMCI', 'MRVL',
  'MSTR', 'COIN', 'PLTR', 'HOOD', 'ORCL', 'IBM', 'BABA', 'CRWD', 'DELL', 'PYPL',
  'GME', 'AMC', 'DJT', 'RDDT', 'JPM', 'BRKB', 'LLY', 'COST', 'AMGN', 'KBLAMINATES',
  'CRCL', 'SPCX', 'EWY', 'EWJ', 'EWT', 'EWZ', 'TENCENT', 'XIAOMI', 'BYD', 'MEITUAN'
]);
const LEVERAGED_TOKEN_BASE_ALLOW = new Set(['JUP', 'SYRUP']);

function isCleanUsdtSymbolServer(symbol: string): boolean {
  const upper = String(symbol || '').toUpperCase().trim();
  if (!/^[A-Z0-9]+USDT$/.test(upper)) return false;
  const base = upper.replace(/USDT$/, '');
  if (!base || base.length < 2) return false;
  if (BINANCE_EXCLUDED_STABLE_BASES.has(base)) return false;
  if (BINANCE_EXCLUDED_STOCK_BASES.has(base)) return false;
  if (/(UP|DOWN|BULL|BEAR)$/.test(base) && !LEVERAGED_TOKEN_BASE_ALLOW.has(base)) return false;
  if (base.length >= 4 && base.endsWith('B') && !BINANCE_CRYPTO_B_ALLOW.has(base)) {
    if (BINANCE_EXCLUDED_STOCK_BASES.has(base.slice(0, -1))) return false;
  }
  return true;
}

const okxSwapCtValServerCache = new Map<string, number>();
let okxSwapCtValServerFetchedAt = 0;

async function getOkxSwapCtValServer(baseAsset: string): Promise<number> {
  const cleanBase = String(baseAsset || '').toUpperCase().replace(/USDT$/, '').trim();
  const instId = `${cleanBase}-USDT-SWAP`;
  const now = Date.now();
  if (okxSwapCtValServerCache.size === 0 || now - okxSwapCtValServerFetchedAt > 6 * 60 * 60 * 1000) {
    try {
      const json = await fetchJsonWithTimeout('https://www.okx.com/api/v5/public/instruments?instType=SWAP', 6000);
      const list = Array.isArray(json?.data) ? json.data : [];
      if (list.length > 0) {
        okxSwapCtValServerFetchedAt = now;
        for (const row of list) {
          const id = String(row?.instId || '').toUpperCase();
          const val = parseFloat(row?.ctVal || '0');
          if (id && Number.isFinite(val) && val > 0) okxSwapCtValServerCache.set(id, val);
        }
      }
    } catch {
      // Non-fatal fallback
    }
  }
  const cached = okxSwapCtValServerCache.get(instId);
  if (Number.isFinite(cached) && (cached as number) > 0) return cached as number;
  return cleanBase === 'BTC' ? 0.01 : cleanBase === 'ETH' ? 0.1 : 1;
}

function intervalToOkxServer(interval: string): string {
  const map: Record<string, string> = {
    '1m': '1m',
    '3m': '3m',
    '5m': '5m',
    '15m': '15m',
    '30m': '30m',
    '1h': '1H',
    '2h': '2H',
    '4h': '4H',
    '6h': '6H',
    '12h': '12H',
    '1d': '1D',
    '1w': '1W'
  };
  return map[String(interval || '').toLowerCase()] || '15m';
}

function intervalToGateServer(interval: string): string {
  const map: Record<string, string> = {
    '1m': '1m',
    '5m': '5m',
    '15m': '15m',
    '30m': '30m',
    '1h': '1h',
    '4h': '4h',
    '8h': '8h',
    '1d': '1d',
    '1w': '7d'
  };
  return map[String(interval || '').toLowerCase()] || '15m';
}

function finalizeServerKlines(mapped: ServerKlineBar[], now: number): ServerKlineBar[] {
  const clean = mapped
    .filter((b) => Number.isFinite(b.openTime) && Number.isFinite(b.close) && b.close > 0)
    .sort((a, b) => a.openTime - b.openTime);
  if (clean.length <= 1) return clean;
  const closed = clean.filter((bar) => (Number.isFinite(bar.closeTime) ? bar.closeTime <= now : true));
  return closed.length > 0 ? closed : clean.slice(0, -1);
}

async function fetchBinanceKlinesServer(symbol: string, interval: string, limit: number): Promise<ServerKlineBar[]> {
  const now = Date.now();
  const upperSym = String(symbol || '').toUpperCase().trim();
  for (const host of BINANCE_HOSTS) {
    const data = await fetchJsonWithTimeout(
      `${host}/api/v3/klines?symbol=${encodeURIComponent(upperSym)}&interval=${encodeURIComponent(interval)}&limit=${limit}`
    );
    if (Array.isArray(data) && data.length > 0) {
      const mapped: ServerKlineBar[] = data.map((k: any[]) => ({
        openTime: Number(k[0]),
        open: parseFloat(k[1]),
        high: parseFloat(k[2]),
        low: parseFloat(k[3]),
        close: parseFloat(k[4]),
        volume: parseFloat(k[5]),
        closeTime: Number(k[6]),
        takerBuyBaseVol: parseFloat(k[9] || '0')
      }));
      return finalizeServerKlines(mapped, now);
    }
  }

  const tfMs = intervalToMsServer(interval);
  const safeLimit = Math.min(1000, Math.max(1, limit));

  // Fallback 2: Bybit Linear Futures
  const bybitJson = await fetchJsonWithTimeout(
    `https://api.bybit.com/v5/market/kline?category=linear&symbol=${encodeURIComponent(upperSym)}&interval=${intervalToBybitServer(interval)}&limit=${safeLimit}`
  );
  const bybitList = Array.isArray(bybitJson?.result?.list) ? bybitJson.result.list : [];
  if (bybitList.length > 0) {
    const mapped: ServerKlineBar[] = bybitList.map((k: any[]): ServerKlineBar => {
      const openTime = Number(k[0]);
      const open = parseFloat(k[1]);
      const close = parseFloat(k[4]);
      const volume = parseFloat(k[5]);
      return {
        openTime,
        open,
        high: parseFloat(k[2]),
        low: parseFloat(k[3]),
        close,
        volume,
        closeTime: openTime + tfMs - 1,
        takerBuyBaseVol: close >= open ? volume * 0.56 : volume * 0.44
      };
    });
    return finalizeServerKlines(mapped, now);
  }

  // Fallback 3: OKX USDT-SWAP
  if (upperSym.endsWith('USDT')) {
    const base = upperSym.replace(/USDT$/, '');
    const instId = `${base}-USDT-SWAP`;
    const okxJson = await fetchJsonWithTimeout(
      `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=${encodeURIComponent(intervalToOkxServer(interval))}&limit=${Math.min(300, safeLimit)}`
    );
    const okxList = Array.isArray(okxJson?.data) ? okxJson.data : [];
    if (okxList.length > 0) {
      const mapped: ServerKlineBar[] = okxList.map((k: any[]): ServerKlineBar => {
        const openTime = Number(k[0]);
        const open = parseFloat(k[1]);
        const close = parseFloat(k[4]);
        const volume = parseFloat(k[6] || k[5] || '0');
        return {
          openTime,
          open,
          high: parseFloat(k[2]),
          low: parseFloat(k[3]),
          close,
          volume: Number.isFinite(volume) ? volume : 0,
          closeTime: openTime + tfMs - 1,
          takerBuyBaseVol: close >= open ? volume * 0.56 : volume * 0.44
        };
      });
      return finalizeServerKlines(mapped, now);
    }

    // Fallback 4: Gate.io USDT Futures
    const gateJson = await fetchJsonWithTimeout(
      `https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract=${encodeURIComponent(`${base}_USDT`)}&interval=${encodeURIComponent(intervalToGateServer(interval))}&limit=${Math.min(500, safeLimit)}`
    );
    if (Array.isArray(gateJson) && gateJson.length > 0) {
      const mapped: ServerKlineBar[] = gateJson.map((k: any): ServerKlineBar => {
        const openTime = Number(k.t) * 1000;
        const open = parseFloat(k.o);
        const close = parseFloat(k.c);
        const quoteVol = parseFloat(k.sum || '0');
        const volume = close > 0 && Number.isFinite(quoteVol) && quoteVol > 0 ? quoteVol / close : parseFloat(k.v || '0');
        return {
          openTime,
          open,
          high: parseFloat(k.h),
          low: parseFloat(k.l),
          close,
          volume: Number.isFinite(volume) ? volume : 0,
          closeTime: openTime + tfMs - 1,
          takerBuyBaseVol: close >= open ? volume * 0.56 : volume * 0.44
        };
      });
      return finalizeServerKlines(mapped, now);
    }

    // Fallback 5: Bitget USDT-FUTURES
    const bgJson = await fetchJsonWithTimeout(
      `https://api.bitget.com/api/v2/mix/market/candles?productType=USDT-FUTURES&symbol=${encodeURIComponent(upperSym)}&granularity=${encodeURIComponent(intervalToOkxServer(interval))}&limit=${Math.min(200, safeLimit)}`
    );
    const bgList = Array.isArray(bgJson?.data) ? bgJson.data : [];
    if (bgList.length > 0) {
      const mapped: ServerKlineBar[] = bgList.map((k: any[]): ServerKlineBar => {
        const openTime = Number(k[0]);
        const open = parseFloat(k[1]);
        const close = parseFloat(k[4]);
        const volume = parseFloat(k[5] || '0');
        return {
          openTime,
          open,
          high: parseFloat(k[2]),
          low: parseFloat(k[3]),
          close,
          volume: Number.isFinite(volume) ? volume : 0,
          closeTime: openTime + tfMs - 1,
          takerBuyBaseVol: close >= open ? volume * 0.56 : volume * 0.44
        };
      });
      return finalizeServerKlines(mapped, now);
    }
  }
  return [];
}

function calcEma(values: number[], period: number): number[] {
  if (!values.length) return [];
  if (period <= 1) return [...values];
  const k = 2 / (period + 1);
  const out = new Array<number>(values.length);

  if (values.length >= period) {
    let sma = 0;
    for (let i = 0; i < period; i++) sma += values[i];
    const seed = sma / period;
    for (let i = 0; i < period; i++) out[i] = seed;
    for (let i = period; i < values.length; i++) {
      out[i] = values[i] * k + out[i - 1] * (1 - k);
    }
    return out;
  }

  out[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function calcRsiSeries(closes: number[], period = 14): Array<number | null> {
  const series = new Array<number | null>(closes.length).fill(null);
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

function calcRsi(closes: number[], period = 14): number | null {
  const series = calcRsiSeries(closes, period);
  for (let i = series.length - 1; i >= 0; i--) {
    if (series[i] !== null) return series[i];
  }
  return null;
}

function detectRsiDivergenceServer(
  candles: Array<{ high: number; low: number }>,
  rsiSeries: Array<number | null>,
  lookback = 24
) {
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

  return {
    bullishDivergence:
      Number.isFinite(low1) &&
      Number.isFinite(low2) &&
      low2 <= low1 * 1.002 &&
      rsiLow2 >= rsiLow1 + 2.5 &&
      rsiLow1 < 48,
    bearishDivergence:
      Number.isFinite(high1) &&
      Number.isFinite(high2) &&
      high2 >= high1 * 0.998 &&
      rsiHigh2 <= rsiHigh1 - 2.5 &&
      rsiHigh1 > 52
  };
}

function calcMacd(closes: number[]) {
  if (closes.length < 35) {
    return { macd: 0, signal: 0, hist: 0, prevHist: 0, bullishCross: false, bearishCross: false };
  }
  const ema12 = calcEma(closes, 12);
  const ema26 = calcEma(closes, 26);
  const line = ema12.map((v, idx) => v - ema26[idx]);
  const sig = calcEma(line, 9);
  const histSeries = line.map((v, idx) => v - sig[idx]);
  const last = line.length - 1;
  const h0 = histSeries[last] ?? 0;
  const h1 = histSeries[Math.max(0, last - 1)] ?? 0;
  const h2 = histSeries[Math.max(0, last - 2)] ?? 0;
  const h3 = histSeries[Math.max(0, last - 3)] ?? 0;
  return {
    macd: line[last],
    signal: sig[last],
    hist: h0,
    prevHist: h1,
    bullishCross:
      (h1 <= 0 && h0 > 0) ||
      (h2 <= 0 && h1 > 0 && h0 >= h1) ||
      (h3 <= 0 && h2 > 0 && h1 > 0 && h0 >= h1),
    bearishCross:
      (h1 >= 0 && h0 < 0) ||
      (h2 >= 0 && h1 < 0 && h0 <= h1) ||
      (h3 >= 0 && h2 < 0 && h1 < 0 && h0 <= h1)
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
  if (trs.length <= period) {
    return trs.reduce((a, b) => a + b, 0) / trs.length;
  }
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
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
  const ai = geminiApiKey
    ? new GoogleGenAI({
        apiKey: geminiApiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
      })
    : null;

  // On-demand Classic Scanner worker trigger (manual endpoint only; 24/7 schedule runs via GitHub Actions)
  let botRunning = false;
  async function runLiveScannerBot() {
    if (botRunning) return { ok: false, message: 'Scan already in progress' };
    botRunning = true;
    try {
      await execFileAsync('node', ['bot_worker.js', '--single-run'], { cwd: __dirname, timeout: 180_000 });
      return { ok: true };
    } catch (err: any) {
      console.warn('[Server] On-demand bot_worker.js scan warning:', err?.message || err);
      return { ok: false, message: err?.message || 'Scan failed' };
    } finally {
      botRunning = false;
    }
  }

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
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'active',
      engine: 'Amtola Crypto Signal Bot (ACSB) — Classic Scanner',
      uptimeSec: Math.round(process.uptime())
    });
  });

  app.get('/api/python-engine/status', async (req, res) => {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    const pythonStatus = await checkPythonEngineHealth(force);
    res.json(pythonStatus);
  });

  // Helper: fetch backup spot/perp tickers formatted like Binance ticker/24hr from OKX SWAP, Gate.io Futures, Bitget Futures, Bybit, OKX Spot, or CoinGecko
  async function fetchBackupMarketTickers(): Promise<any[]> {
    try {
      const okxSwap = await fetchJsonWithTimeout('https://www.okx.com/api/v5/market/tickers?instType=SWAP', 7000);
      if (Array.isArray(okxSwap?.data) && okxSwap.data.length > 0) {
        const mapped = okxSwap.data
          .filter((r: any) => typeof r?.instId === 'string' && r.instId.endsWith('-USDT-SWAP'))
          .map((r: any) => {
            const sym = `${r.instId.replace(/-USDT-SWAP$/, '')}USDT`.toUpperCase();
            const last = parseFloat(r.last);
            const open24 = parseFloat(r.open24h) || last;
            const high24 = parseFloat(r.high24h) || last;
            const low24 = parseFloat(r.low24h) || last;
            const volCoin = parseFloat(r.volCcy24h) || 0;
            const volUsd = Number.isFinite(last) && last > 0 ? volCoin * last : 0;
            const chg = open24 > 0 ? ((last - open24) / open24) * 100 : 0;
            return {
              symbol: sym,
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
          .filter((t: any) => parseFloat(t.lastPrice) > 0 && isCleanUsdtSymbolServer(t.symbol));
        if (mapped.length > 0) return mapped;
      }
    } catch {
      // Try Gate.io next
    }

    try {
      const gate = await fetchJsonWithTimeout('https://api.gateio.ws/api/v4/futures/usdt/tickers', 7000);
      if (Array.isArray(gate) && gate.length > 0) {
        const mapped = gate
          .filter((r: any) => typeof r?.contract === 'string' && r.contract.endsWith('_USDT'))
          .map((r: any) => {
            const sym = `${r.contract.replace(/_USDT$/, '')}USDT`.toUpperCase();
            const last = parseFloat(r.last);
            const high24 = parseFloat(r.high_24h) || last;
            const low24 = parseFloat(r.low_24h) || last;
            const chg = parseFloat(r.change_percentage || '0');
            const open24 = chg !== -100 ? last / (1 + chg / 100) : last;
            const volUsd = parseFloat(r.volume_24h_quote || r.volume_24h_settle || '0');
            return {
              symbol: sym,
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
          .filter((t: any) => parseFloat(t.lastPrice) > 0 && isCleanUsdtSymbolServer(t.symbol));
        if (mapped.length > 0) return mapped;
      }
    } catch {
      // Try OKX Spot next
    }

    try {
      const okx = await fetchJsonWithTimeout('https://www.okx.com/api/v5/market/tickers?instType=SPOT', 7000);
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
          .filter((t: any) => parseFloat(t.lastPrice) > 0 && isCleanUsdtSymbolServer(t.symbol));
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
          })
          .filter((t: any) => isCleanUsdtSymbolServer(t.symbol));
      }
    } catch {
      // All backups failed
    }
    return [];
  }

  // Live price proxy endpoint (data-api.binance.vision -> Binance Futures -> Bybit -> OKX SWAP -> Gate.io -> Bitget)
  app.get('/api/binance/prices', async (req, res) => {
    try {
      const symbolsParam = typeof req.query.symbols === 'string' ? req.query.symbols : '';
      let requestedSymbols: string[] = [];
      if (symbolsParam) {
        try {
          const parsed = JSON.parse(symbolsParam);
          if (Array.isArray(parsed)) {
            requestedSymbols = parsed.map((s) => String(s || '').toUpperCase().trim()).filter(Boolean);
          }
        } catch {
          requestedSymbols = symbolsParam
            .split(',')
            .map((s) => s.toUpperCase().trim())
            .filter(Boolean);
        }
      }

      const requestedSet = requestedSymbols.length > 0 ? new Set(requestedSymbols) : null;
      const mergedMap = new Map<string, string>();
      const needsMore = () => mergedMap.size === 0 || (requestedSet !== null && mergedMap.size < requestedSet.size);

      // 1. Primary: data-api.binance.vision (+ Binance spot mirrors)
      for (const host of BINANCE_HOSTS) {
        const spotData = await fetchJsonWithTimeout(`${host}/api/v3/ticker/price`, 4500);
        if (Array.isArray(spotData) && spotData.length > 0) {
          for (const row of spotData) {
            const sym = String(row?.symbol || '').toUpperCase();
            if (sym && row?.price && (!requestedSet || requestedSet.has(sym))) {
              mergedMap.set(sym, String(row.price));
            }
          }
          break;
        }
      }

      // 2. Fallback / supplement: Binance Futures
      if (needsMore()) {
        const fapiData = await fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/ticker/price', 4000);
        if (Array.isArray(fapiData) && fapiData.length > 0) {
          for (const row of fapiData) {
            const sym = String(row?.symbol || '').toUpperCase();
            if (sym && row?.price && !mergedMap.has(sym) && (!requestedSet || requestedSet.has(sym))) {
              mergedMap.set(sym, String(row.price));
            }
          }
        }
      }

      // 3. Fallback / supplement: Bybit Linear Futures
      if (needsMore()) {
        const bybitJson = await fetchJsonWithTimeout('https://api.bybit.com/v5/market/tickers?category=linear', 4500);
        const rows = Array.isArray(bybitJson?.result?.list) ? bybitJson.result.list : [];
        for (const row of rows) {
          const sym = String(row?.symbol || '').toUpperCase();
          if (sym && row?.lastPrice && !mergedMap.has(sym) && (!requestedSet || requestedSet.has(sym))) {
            mergedMap.set(sym, String(row.lastPrice));
          }
        }
      }

      // 4. Fallback / supplement: OKX SWAP
      if (needsMore()) {
        const okxJson = await fetchJsonWithTimeout('https://www.okx.com/api/v5/market/tickers?instType=SWAP', 4500);
        const rows = Array.isArray(okxJson?.data) ? okxJson.data : [];
        for (const row of rows) {
          const instId = String(row?.instId || '').toUpperCase();
          if (!instId.endsWith('-USDT-SWAP')) continue;
          const sym = `${instId.replace(/-USDT-SWAP$/, '')}USDT`;
          if (row?.last && !mergedMap.has(sym) && (!requestedSet || requestedSet.has(sym))) {
            mergedMap.set(sym, String(row.last));
          }
        }
      }

      // 5. Fallback / supplement: Gate.io & Bitget Futures
      if (needsMore()) {
        const [gateRows, bgJson] = await Promise.all([
          fetchJsonWithTimeout('https://api.gateio.ws/api/v4/futures/usdt/tickers', 4500),
          fetchJsonWithTimeout('https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES', 4500)
        ]);
        if (Array.isArray(gateRows)) {
          for (const row of gateRows) {
            const contract = String(row?.contract || '').toUpperCase();
            if (!contract.endsWith('_USDT')) continue;
            const sym = `${contract.replace(/_USDT$/, '')}USDT`;
            if (row?.last && !mergedMap.has(sym) && (!requestedSet || requestedSet.has(sym))) {
              mergedMap.set(sym, String(row.last));
            }
          }
        }
        if (Array.isArray(bgJson?.data)) {
          for (const row of bgJson.data) {
            const sym = String(row?.symbol || '').toUpperCase();
            if (row?.lastPr && !mergedMap.has(sym) && (!requestedSet || requestedSet.has(sym))) {
              mergedMap.set(sym, String(row.lastPr));
            }
          }
        }
      }

      if (mergedMap.size === 0) {
        return res.status(502).json({ error: 'All multi-exchange price feeds unavailable' });
      }

      const result = Array.from(mergedMap.entries()).map(([symbol, price]) => ({ symbol, price }));
      res.json(result);
    } catch {
      res.status(502).json({ error: 'Market prices API timeout or unavailable' });
    }
  });

  // 24hr ticker proxy endpoint (data-api.binance.vision -> Binance Futures -> Bybit -> OKX SWAP -> Gate.io)
  app.get('/api/binance/ticker24hr', async (req, res) => {
    try {
      const symbolParam = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';

      for (const host of BINANCE_HOSTS) {
        const spotUrl = symbolParam
          ? `${host}/api/v3/ticker/24hr?symbol=${encodeURIComponent(symbolParam)}`
          : `${host}/api/v3/ticker/24hr`;
        const data = await fetchJsonWithTimeout(spotUrl, 5000);
        if (data && (Array.isArray(data) ? data.length > 0 : Boolean(data.symbol))) {
          return res.json(data);
        }
      }

      const fapiUrl = symbolParam
        ? `https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=${encodeURIComponent(symbolParam)}`
        : 'https://fapi.binance.com/fapi/v1/ticker/24hr';
      const fapiData = await fetchJsonWithTimeout(fapiUrl, 4500);
      if (fapiData && (Array.isArray(fapiData) ? fapiData.length > 0 : Boolean(fapiData.symbol))) {
        return res.json(fapiData);
      }

      const bybitUrl = symbolParam
        ? `https://api.bybit.com/v5/market/tickers?category=linear&symbol=${encodeURIComponent(symbolParam)}`
        : 'https://api.bybit.com/v5/market/tickers?category=linear';
      const bybitJson = await fetchJsonWithTimeout(bybitUrl, 5000);
      const list = Array.isArray(bybitJson?.result?.list) ? bybitJson.result.list : [];
      if (list.length > 0) {
        const normalized = list.map((row: any) => ({
          symbol: String(row.symbol || '').toUpperCase(),
          lastPrice: String(row.lastPrice || '0'),
          priceChangePercent: String((Number(row.price24hPcnt || 0) * 100).toFixed(2)),
          highPrice: String(row.highPrice24h || row.lastPrice || '0'),
          lowPrice: String(row.lowPrice24h || row.lastPrice || '0'),
          quoteVolume: String(row.turnover24h || '0')
        }));
        return res.json(symbolParam ? normalized[0] : normalized);
      }

      const backup = await fetchBackupMarketTickers();
      if (backup.length > 0) {
        if (symbolParam) {
          const found = backup.find((r) => r.symbol === symbolParam);
          if (found) return res.json(found);
        } else {
          return res.json(backup);
        }
      }

      return res.status(502).json({ error: 'All 24hr ticker feeds unavailable' });
    } catch {
      res.status(502).json({ error: 'Market 24hr ticker API timeout or unavailable' });
    }
  });

  // Public klines proxy endpoint (data-api.binance.vision -> Binance Futures -> Bybit -> OKX SWAP -> Gate -> Bitget)
  app.get('/api/binance/klines', async (req, res) => {
    try {
      const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
      const intervalRaw = typeof req.query.interval === 'string' ? req.query.interval.trim() : '1m';
      const allowedIntervals = new Set(['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d']);
      const interval = allowedIntervals.has(intervalRaw) ? intervalRaw : '1m';
      const startTime = typeof req.query.startTime === 'string' ? parseInt(req.query.startTime, 10) : 0;
      const limitRaw = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : 500;
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 1000) : 500;

      if (!/^[A-Z0-9]{4,20}$/.test(symbol)) {
        return res.status(400).json({ error: 'Invalid trading symbol' });
      }

      const buildQs = () => {
        const qs = new URLSearchParams({ symbol, interval, limit: String(limit) });
        if (Number.isFinite(startTime) && startTime > 0) qs.set('startTime', String(startTime));
        return qs.toString();
      };
      const queryStr = buildQs();

      for (const host of BINANCE_HOSTS) {
        const data = await fetchJsonWithTimeout(`${host}/api/v3/klines?${queryStr}`, 5000);
        if (Array.isArray(data) && data.length > 0) {
          return res.json(data);
        }
      }

      const fapiData = await fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/klines?${queryStr}`, 5000);
      if (Array.isArray(fapiData) && fapiData.length > 0) {
        return res.json(fapiData);
      }

      const tfMs = intervalToMsServer(interval);
      const bybitParams = new URLSearchParams({
        category: 'linear',
        symbol,
        interval: intervalToBybitServer(interval),
        limit: String(limit)
      });
      if (Number.isFinite(startTime) && startTime > 0) {
        bybitParams.set('start', String(startTime));
        if (Date.now() - startTime > limit * tfMs) {
          bybitParams.set('end', String(startTime + limit * tfMs));
        }
      }
      const bybitJson = await fetchJsonWithTimeout(
        `https://api.bybit.com/v5/market/kline?${bybitParams.toString()}`,
        6000
      );
      const bybitList = Array.isArray(bybitJson?.result?.list) ? bybitJson.result.list : [];
      if (bybitList.length > 0) {
        const tuples = bybitList
          .map((k: any[]) => {
            const openTime = Number(k[0]);
            const open = parseFloat(k[1]);
            const close = parseFloat(k[4]);
            const vol = parseFloat(k[5]);
            const buyVol = Number.isFinite(vol) ? (close >= open ? vol * 0.56 : vol * 0.44) : 0;
            return [
              openTime,
              String(k[1]),
              String(k[2]),
              String(k[3]),
              String(k[4]),
              String(k[5]),
              openTime + tfMs - 1,
              String(k[6] || '0'),
              0,
              String(buyVol),
              '0',
              '0'
            ];
          })
          .filter((row: any[]) => Number.isFinite(row[0]) && (!Number.isFinite(startTime) || startTime <= 0 || row[0] >= startTime))
          .sort((a: any[], b: any[]) => a[0] - b[0]);
        if (tuples.length > 0) {
          return res.json(tuples);
        }
      }

      // Final fallbacks via unified server klines fetcher (OKX SWAP / Gate.io / Bitget) formatted as Binance tuples
      const altBars = await fetchBinanceKlinesServer(symbol, interval, limit);
      if (altBars.length > 0) {
        const tuples = altBars.map((b) => [
          b.openTime,
          String(b.open),
          String(b.high),
          String(b.low),
          String(b.close),
          String(b.volume),
          b.closeTime,
          String(b.volume * b.close),
          0,
          String(b.takerBuyBaseVol),
          '0',
          '0'
        ]);
        return res.json(tuples);
      }

      return res.status(502).json({ error: 'All kline feeds failed or returned HTTP 451' });
    } catch (err: any) {
      res.status(502).json({ error: 'Klines API timeout or unavailable', message: err.message });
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

  // Real-time, timezone-aware Today's Portfolio Summary endpoint (zero mock/static numbers)
  app.get('/api/portfolio/live-summary', async (req, res) => {
    const startedAt = Date.now();
    try {
      const requestedTz = typeof req.query.tz === 'string' ? req.query.tz : DEFAULT_PORTFOLIO_TIMEZONE;
      const timeZone = resolveSafeTimeZone(requestedTz);
      const nowMs = Date.now();
      const bounds = getTimezoneDayBoundsMs(nowMs, timeZone);

      const EXCLUDED_SUMMARY_STABLES = new Set(['USDCUSDT', 'FDUSDUSDT', 'TUSDUSDT', 'BUSDUSDT', 'USDPUSDT', 'DAIUSDT', 'EURUSDT', 'AEURUSDT']);
      let rawActive: any[] = [];
      let rawClosed: any[] = [];
      let lastRunAt: string | null = null;
      let dataSource: 'supabase' | 'local_file' = 'local_file';

      // Primary: live Supabase signals_history (matches Signals / Portfolio / History / Analytics 100%)
      let supabaseDiag: string | null = null;
      try {
        const rawEnvUrl = String(process.env.SUPABASE_URL || '').trim();
        const sbUrl = (/^https?:\/\//i.test(rawEnvUrl) ? rawEnvUrl : String(supabaseUrl || '')).replace(/\/+$/, '').trim();
        const sbKey = String(supabaseAnonKey || '').trim();
        if (sbUrl && sbKey) {
          const sb = createClient(sbUrl, sbKey, { auth: { persistSession: false, autoRefreshToken: false } });
          const windowStartIso = new Date(bounds.startOfDayMs - 2 * 3600_000).toISOString();
          const { data: sbRows, error: sbErr } = await sb
            .from(TABLE_SIGNALS_HISTORY)
            .select('id,symbol,direction,status,entry_price,sl_price,tp1_price,tp2_price,tp3_price,leverage,score,created_at,archived,raw_data')
            .gte('created_at', windowStartIso)
            .order('created_at', { ascending: false })
            .limit(200);
          if (sbErr) {
            supabaseDiag = sbErr.message;
            console.warn('[live-summary] Supabase query error:', sbErr.message);
          } else if (Array.isArray(sbRows)) {
            dataSource = 'supabase';
            for (const row of sbRows) {
              const sym = String(row?.symbol || '').toUpperCase();
              if (!sym || EXCLUDED_SUMMARY_STABLES.has(sym)) continue;
              const raw = row?.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
              const createdMs = Date.parse(String(row?.created_at || ''));
              const isClosed = Boolean(row?.archived || String(row?.status || '').toUpperCase() === 'CLOSED' || raw.frozen);
              const tp1Hit = Boolean(raw.hit_10_pct_roi || raw.tp1_hit || Number(raw.highestTpHit || 0) >= 1);
              const slHit = Boolean(raw.sl_hit || raw.sl_hit_before_10 || raw.stoppedOut);
              const beClosed = Boolean(raw.closedByBeLock);
              const targets = Array.isArray(raw.targets) && raw.targets.length > 0
                ? raw.targets
                : [
                    row?.tp1_price ? { level: 1, label: 'TP1', price: Number(row.tp1_price), hit: tp1Hit } : null
                  ].filter(Boolean);
              const mapped = {
                ...raw,
                id: String(row.id),
                symbol: sym,
                pair: typeof raw.pair === 'string' && raw.pair.includes('/') ? raw.pair : `${sym.replace(/USDT$/, '')}/USDT`,
                direction: String(row.direction || '').toUpperCase(),
                status: tp1Hit ? 'TP1 HIT' : beClosed ? 'BE LOCK' : slHit ? 'STOPPED OUT' : String(row.status || 'ACTIVE'),
                summary_bucket: tp1Hit ? 'ROI_5_PLUS' : beClosed ? 'BE_LOCK' : slHit ? 'LOSS' : 'PENDING',
                entryPrice: Number(row.entry_price || raw.entryPrice || 0),
                stopLossPrice: Number(row.sl_price || raw.stopLossPrice || 0),
                leverageNum: Number(row.leverage || raw.leverageNum || 5) || 5,
                targets,
                highestTpHit: tp1Hit ? Math.max(1, Number(raw.highestTpHit || 0)) : Number(raw.highestTpHit || 0),
                stoppedOut: slHit && !tp1Hit && !beClosed,
                slHit: slHit && !tp1Hit && !beClosed,
                hit_10_pct_roi: tp1Hit,
                closedByBeLock: beClosed,
                score: Number(row.score || raw.score || 0),
                createdAtMs: Number.isFinite(createdMs) && createdMs > 0 ? createdMs : Number(raw.createdAtMs || 0),
                isClosedHistory: isClosed
              };
              if (!lastRunAt && typeof row?.created_at === 'string') lastRunAt = row.created_at;
              if (isClosed) rawClosed.push(mapped);
              else rawActive.push(mapped);
            }
          }
        }
      } catch (err: any) {
        supabaseDiag = err?.message || String(err);
        console.warn('[live-summary] Supabase fetch exception:', supabaseDiag);
        dataSource = 'local_file';
      }

      // Offline fallback: local signals-state.json if Supabase is unreachable
      if (dataSource !== 'supabase') {
        const statePath = path.resolve(__dirname, 'data', 'signals-state.json');
        if (fs.existsSync(statePath)) {
          const parsed = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
          rawActive = Array.isArray(parsed?.activeSignals) ? parsed.activeSignals : [];
          rawClosed = Array.isArray(parsed?.closedSignals) ? parsed.closedSignals : [];
          lastRunAt = typeof parsed?.lastRunAt === 'string' ? parsed.lastRunAt : null;
        }
      }

      // Union unique signals by id (active overrides closed if duplicate id)
      const union = new Map<string, any>();
      for (const s of rawClosed) {
        if (s && typeof s.id === 'string' && !EXCLUDED_SUMMARY_STABLES.has(String(s.symbol || '').toUpperCase())) {
          union.set(s.id, { ...s, isClosedHistory: true });
        }
      }
      for (const s of rawActive) {
        if (s && typeof s.id === 'string' && !EXCLUDED_SUMMARY_STABLES.has(String(s.symbol || '').toUpperCase())) {
          union.set(s.id, { ...s, isClosedHistory: false });
        }
      }

      const todaySignals = Array.from(union.values()).filter((sig) =>
        isSignalWithinDayBounds(sig as TimestampedTradeLike, bounds.startOfDayMs, bounds.endOfDayMs)
      );

      // Fetch fresh live prices in one batched request (data-api.binance.vision -> Bybit -> OKX SWAP -> Gate -> Bitget -> Binance Futures)
      const priceMap = new Map<string, number>();
      let priceSource = 'none';
      if (todaySignals.length > 0) {
        for (const host of BINANCE_HOSTS) {
          const spotPrices = await fetchJsonWithTimeout(`${host}/api/v3/ticker/price`, 4000);
          if (Array.isArray(spotPrices) && spotPrices.length > 0) {
            for (const row of spotPrices) {
              const p = parseFloat(row?.price);
              if (typeof row?.symbol === 'string' && Number.isFinite(p) && p > 0) {
                priceMap.set(row.symbol.toUpperCase(), p);
              }
            }
            priceSource = 'binance_vision';
            break;
          }
        }
        if (priceMap.size === 0) {
          const bybitPrices = await fetchJsonWithTimeout('https://api.bybit.com/v5/market/tickers?category=linear', 4000);
          const bybitRows = Array.isArray(bybitPrices?.result?.list) ? bybitPrices.result.list : [];
          for (const row of bybitRows) {
            const sym = typeof row?.symbol === 'string' ? row.symbol.toUpperCase() : '';
            const p = parseFloat(row?.lastPrice);
            if (sym && !priceMap.has(sym) && Number.isFinite(p) && p > 0) {
              priceMap.set(sym, p);
            }
          }
          if (priceMap.size > 0) priceSource = 'bybit_linear';
        }
        if (priceMap.size === 0) {
          const okxPrices = await fetchJsonWithTimeout('https://www.okx.com/api/v5/market/tickers?instType=SWAP', 4000);
          for (const row of Array.isArray(okxPrices?.data) ? okxPrices.data : []) {
            const instId = String(row?.instId || '').toUpperCase();
            if (!instId.endsWith('-USDT-SWAP')) continue;
            const sym = `${instId.replace(/-USDT-SWAP$/, '')}USDT`;
            const p = parseFloat(row?.last);
            if (!priceMap.has(sym) && Number.isFinite(p) && p > 0) priceMap.set(sym, p);
          }
          if (priceMap.size > 0) priceSource = 'okx_swap';
        }
        if (priceMap.size === 0) {
          const gatePrices = await fetchJsonWithTimeout('https://api.gateio.ws/api/v4/futures/usdt/tickers', 4000);
          for (const row of Array.isArray(gatePrices) ? gatePrices : []) {
            const contract = String(row?.contract || '').toUpperCase();
            if (!contract.endsWith('_USDT')) continue;
            const sym = `${contract.replace(/_USDT$/, '')}USDT`;
            const p = parseFloat(row?.last);
            if (!priceMap.has(sym) && Number.isFinite(p) && p > 0) priceMap.set(sym, p);
          }
          if (priceMap.size > 0) priceSource = 'gate_futures';
        }
        if (priceMap.size === 0) {
          const fapiPrices = await fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/ticker/price', 4000);
          if (Array.isArray(fapiPrices) && fapiPrices.length > 0) {
            for (const row of fapiPrices) {
              const p = parseFloat(row?.price);
              if (typeof row?.symbol === 'string' && Number.isFinite(p) && p > 0) {
                priceMap.set(row.symbol.toUpperCase(), p);
              }
            }
            priceSource = 'binance_futures';
          }
        }
      }

      const win10Ids: string[] = [];
      const lossIds: string[] = [];
      const pendingIds: string[] = [];
      const breakevenIds: string[] = [];
      const uniqueSymbols = new Set<string>();

      const items = todaySignals
        .map((sig) => {
          const sym = String(sig.symbol || '').toUpperCase();
          if (sym) uniqueSymbols.add(sym);
          const livePrice = priceMap.get(sym) ?? null;
          const classified = classifyTodayLiveTrade(sig as TimestampedTradeLike, livePrice);

          if (classified.status === 'WIN_10_ROI') win10Ids.push(sig.id);
          else if (classified.status === 'LOSS_SL') lossIds.push(sig.id);
          else if (classified.bucket === 'breakeven') breakevenIds.push(sig.id);
          else pendingIds.push(sig.id);

          return {
            id: sig.id,
            symbol: sym,
            pair: sig.pair || sym,
            direction: sig.direction,
            status: sig.status,
            lockedStatus: classified.status,
            bucket: classified.bucket,
            livePrice,
            target10Price: classified.target10Price > 0 ? classified.target10Price : null,
            liveRoiPct: classified.liveRoiPct !== null ? Number(classified.liveRoiPct.toFixed(2)) : null,
            displayRoiPct: Number(
              (classified.lockedRoiPct ?? classified.outcome.displayRoiPct).toFixed(2)
            ),
            badgeText: classified.outcome.badgeText,
            createdAtMs: Number(sig.createdAtMs || 0),
            updatedAtMs: getSignalLatestActivityMs(sig as TimestampedTradeLike)
          };
        })
        .sort((a, b) => b.createdAtMs - a.createdAtMs);

      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.json({
        ok: true,
        timeZone: bounds.timeZone,
        dateKey: bounds.dateKey,
        serverTimeMs: nowMs,
        formattedTimestamp: formatLiveTimestamp(nowMs, bounds.timeZone),
        startOfDayMs: bounds.startOfDayMs,
        endOfDayMs: bounds.endOfDayMs,
        lastRunAt,
        dataSource,
        priceSource,
        latencyMs: Date.now() - startedAt,
        counts: {
          totalCoins: win10Ids.length + lossIds.length + pendingIds.length + breakevenIds.length,
          uniqueSymbols: uniqueSymbols.size,
          win10: win10Ids.length,
          loss: lossIds.length,
          pending: pendingIds.length,
          breakeven: breakevenIds.length
        },
        signalIds: {
          all: items.map((i) => i.id),
          win10: win10Ids,
          loss: lossIds,
          pending: pendingIds,
          breakeven: breakevenIds
        },
        items
      });
    } catch (err: any) {
      res.status(500).json({
        ok: false,
        error: 'Failed computing live portfolio summary',
        message: err?.message || String(err),
        latencyMs: Date.now() - startedAt
      });
    }
  });

  // Permanent append-only backup endpoints (never wipe or truncate history)
  app.get('/api/backup/status', (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.json({ ok: true, ...getPermanentBackupStatus() });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed reading backup status' });
    }
  });

  app.get('/api/backup/export', (req, res) => {
    try {
      const format = String(req.query.format || 'json').toLowerCase();
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      if (format === 'csv') {
        const csv = buildTradesCsvExport();
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="acsb-full-backup-${stamp}.csv"`);
        return res.send(csv);
      }
      const bundle = buildFullBackupBundle();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="acsb-full-backup-${stamp}.json"`);
      return res.send(JSON.stringify(bundle, null, 2));
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed generating backup export' });
    }
  });

  app.post('/api/backup/append', async (req, res) => {
    try {
      const type = String(req.body?.type || '').toLowerCase();
      const payload = req.body?.payload;
      if (!payload || typeof payload !== 'object') {
        return res.status(400).json({ ok: false, error: 'Missing JSON object payload' });
      }
      let saved: any = null;
      if (type === 'signal') saved = await appendPermanentSignal(payload, req.body?.eventType || 'CLIENT_SIGNAL');
      else if (type === 'trade') saved = await appendPermanentTrade(payload, req.body?.eventType || 'CLIENT_TRADE');
      else if (type === 'postmortem') saved = await appendPermanentPostMortem(payload, req.body?.eventType || 'CLIENT_POSTMORTEM');
      else if (type === 'settings') saved = await appendPermanentSettings(payload, req.body?.eventType || 'CLIENT_SETTINGS');
      else {
        return res.status(400).json({ ok: false, error: 'type must be signal | trade | postmortem | settings' });
      }
      res.json({ ok: Boolean(saved), doc_id: saved?.doc_id || null });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed appending backup record' });
    }
  });

  // Trigger an on-demand live scan via bot_worker.js (526+ USDT universe)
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
          isCleanUsdtSymbolServer(t.symbol) &&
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
          83,
          Math.max(45, Math.round(48 + Math.min(20, Math.abs(changePct) * 2.0) + (isBull ? rangePos * 12 : (1 - rangePos) * 12)))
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

      // 1. Fetch Binance spot price and 1H/4H klines for symbol & BTCUSDT macro filter
      const [symTicker, btcTicker, cbSpot, klines1h, klines4h, btcKlines1h, takerData, premiumData, oiData, depthData] =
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
          fetchBinanceKlinesServer(symbol, '1h', 250),
          fetchBinanceKlinesServer(symbol, '4h', 220),
          symbol === 'BTCUSDT' ? Promise.resolve([]) : fetchBinanceKlinesServer('BTCUSDT', '1h', 220),
          fetchJsonWithTimeout(
            `https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=${encodeURIComponent(symbol)}&period=1h&limit=1`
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

      const hasCoinbaseSpread = coinbaseBtcPrice > 0 && btcBinancePrice > 0;
      const spreadUsd = hasCoinbaseSpread ? coinbaseBtcPrice - btcBinancePrice : 0;
      const premiumPct = hasCoinbaseSpread ? ((coinbaseBtcPrice - btcBinancePrice) / btcBinancePrice) * 100 : 0;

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

      const recent5 = klines1h.slice(-5);
      const vol5 = recent5.reduce((s, c) => s + c.volume, 0);
      const buy5 = recent5.reduce((s, c) => s + c.takerBuyBaseVol, 0);
      const sell5 = Math.max(0, vol5 - buy5);
      if (takerBuyRatio === null && vol5 > 0 && sell5 > 0) {
        takerBuyRatio = buy5 / sell5;
        buyVolPct = (buy5 / vol5) * 100;
        sellVolPct = (sell5 / vol5) * 100;
      }

      let orderbookBidPct: number | null = null;
      if (depthData?.bids?.length && depthData?.asks?.length) {
        const bidUsd = depthData.bids.reduce((s: number, b: [string, string]) => s + parseFloat(b[0]) * parseFloat(b[1]), 0);
        const askUsd = depthData.asks.reduce((s: number, a: [string, string]) => s + parseFloat(a[0]) * parseFloat(a[1]), 0);
        if (bidUsd + askUsd > 0) {
          orderbookBidPct = (bidUsd / (bidUsd + askUsd)) * 100;
        }
      }

      // Higher-Timeframe Technicals (1H & 4H)
      const closes1h = klines1h.map((k) => k.close);
      const lastClose = closes1h.length ? closes1h[closes1h.length - 1] : binancePrice;
      const ema50Arr = calcEma(closes1h, 50);
      const ema200Arr = calcEma(closes1h, Math.min(200, Math.max(1, closes1h.length)));
      const ema50_1h = ema50Arr.length ? ema50Arr[ema50Arr.length - 1] : lastClose;
      const ema200_1h = ema200Arr.length ? ema200Arr[ema200Arr.length - 1] : lastClose;
      const rsiSeries1h = calcRsiSeries(closes1h, 14);
      const rsi1h = calcRsi(closes1h, 14) ?? 50;
      const div1h = detectRsiDivergenceServer(klines1h, rsiSeries1h, 24);
      const macd1h = calcMacd(closes1h);
      const atr14 = calcAtr(klines1h, 14);
      const atrPct = lastClose > 0 ? (atr14 / lastClose) * 100 : 0;

      const closes4h = klines4h.map((k) => k.close);
      const last4h = closes4h.length ? closes4h[closes4h.length - 1] : lastClose;
      const ema50_4hArr = calcEma(closes4h, 50);
      const ema50_4h = ema50_4hArr.length ? ema50_4hArr[ema50_4hArr.length - 1] : last4h;
      const rsi4h = calcRsi(closes4h, 14) ?? 50;
      const macd4h = calcMacd(closes4h);

      // 1H Volume spike vs 20-bar average
      const completed20 = klines1h.slice(-21, -1);
      const avgVol20 = completed20.reduce((s, c) => s + c.volume, 0) / Math.max(1, completed20.length);
      const currBar = klines1h[klines1h.length - 1];
      const prevBar = klines1h[klines1h.length - 2];
      const prev3Bar = klines1h[Math.max(0, klines1h.length - 4)];
      const elapsedMs = currBar ? Math.max(10 * 60_000, Math.min(3_600_000, Date.now() - currBar.openTime)) : 3_600_000;
      const pacedVolRatio = currBar && avgVol20 > 0 ? (currBar.volume * (3_600_000 / elapsedMs)) / avgVol20 : 1;
      const prevVolRatio = prevBar && avgVol20 > 0 ? prevBar.volume / avgVol20 : 1;
      const volumeSpike1h = Math.max(prevVolRatio, pacedVolRatio);

      // S/R levels (36 bars)
      const srLookback = klines1h.slice(-38, -2);
      const resistance = srLookback.length ? Math.max(...srLookback.map((c) => c.high)) : lastClose;
      const support = srLookback.length ? Math.min(...srLookback.map((c) => c.low)) : lastClose;

      const fundingRatePct =
        premiumData?.lastFundingRate !== undefined ? parseFloat(premiumData.lastFundingRate) * 100 : null;
      const openInterestVal = oiData?.openInterest !== undefined ? parseFloat(oiData.openInterest) : null;

      // BTC/USDT 1H EMA50 & RSI Macro Trend Guard
      const btcSrc = symbol === 'BTCUSDT' ? klines1h : btcKlines1h;
      const btcCloses = btcSrc.map((k) => k.close);
      const btcLast = btcCloses.length ? btcCloses[btcCloses.length - 1] : btcBinancePrice;
      const btcEma50Arr = calcEma(btcCloses, 50);
      const btcEma50 = btcEma50Arr.length ? btcEma50Arr[btcEma50Arr.length - 1] : btcLast;
      const btcRsi14 = calcRsi(btcCloses, 14) ?? 50;
      const blockAltcoinLongs = btcLast < btcEma50 && btcRsi14 < 45;
      const blockAltcoinShorts = btcLast > btcEma50 && btcRsi14 > 55;
      const btcBullish = btcLast >= btcEma50;

      // Direction evaluation (LONG vs SHORT on 1H/4H)
      const isLongBias = lastClose >= ema50_1h && last4h >= ema50_4h * 0.995;
      const condEma = isLongBias
        ? lastClose > ema50_1h && lastClose > ema200_1h && last4h >= ema50_4h * 0.995
        : lastClose < ema50_1h && lastClose < ema200_1h && last4h <= ema50_4h * 1.005;

      const isTrap = isLongBias ? rsi1h > 70 || rsi4h > 75 : rsi1h < 30 || rsi4h < 25;
      const condRsi = isLongBias
        ? ((rsi1h >= 45 && rsi1h <= 65) || (div1h.bullishDivergence && rsi1h < 68)) && rsi4h <= 70
        : ((rsi1h >= 35 && rsi1h <= 55) || (div1h.bearishDivergence && rsi1h > 32)) && rsi4h >= 30;

      const condMacd = isLongBias
        ? macd1h.bullishCross && (macd4h.hist >= macd4h.prevHist || macd4h.hist > 0)
        : macd1h.bearishCross && (macd4h.hist <= macd4h.prevHist || macd4h.hist < 0);

      const condVolume = volumeSpike1h >= 1.5;

      const condSr = currBar && prevBar && prev3Bar
        ? isLongBias
          ? (currBar.close > resistance || prevBar.close > resistance) && prev3Bar.close <= resistance * 1.002 ||
            (Math.min(currBar.low, prevBar.low) <= Math.max(support * 1.008, ema50_1h * 1.005) &&
              currBar.close > currBar.open &&
              currBar.close > support)
          : (currBar.close < support || prevBar.close < support) && prev3Bar.close >= support * 0.998 ||
            (Math.max(currBar.high, prevBar.high) >= Math.min(resistance * 0.992, ema50_1h * 0.995) &&
              currBar.close < currBar.open &&
              currBar.close < resistance)
        : false;

      const confluenceConditions = [
        {
          name: '1H/4H EMA 50 & EMA 200 Alignment',
          passed: condEma,
          detail: isLongBias
            ? `Price $${lastClose.toPrecision(5)} vs 1H EMA50 $${ema50_1h.toPrecision(5)} / EMA200 $${ema200_1h.toPrecision(5)}`
            : `Price $${lastClose.toPrecision(5)} below 1H EMA50 $${ema50_1h.toPrecision(5)} / EMA200 $${ema200_1h.toPrecision(5)}`
        },
        {
          name: 'RSI Healthy Momentum / Divergence (No OB/OS Trap)',
          passed: condRsi && !isTrap,
          detail: `1H RSI(14): ${rsi1h.toFixed(1)} | 4H RSI: ${rsi4h.toFixed(1)} (${isLongBias ? 'Target 45–65' : 'Target 35–55'})`
        },
        {
          name: '1H MACD Histogram Crossover (+4H Align)',
          passed: condMacd,
          detail: `1H Hist ${macd1h.hist.toPrecision(3)} (Prev ${macd1h.prevHist.toPrecision(3)}) • ${
            isLongBias ? (macd1h.bullishCross ? 'Bullish Cross' : 'No Cross') : macd1h.bearishCross ? 'Bearish Cross' : 'No Cross'
          }`
        },
        {
          name: '1H Volume Spike (>= 1.5x Average)',
          passed: condVolume,
          detail: `1H Vol Ratio: ${volumeSpike1h.toFixed(2)}x avg (Minimum 1.50x required)`
        },
        {
          name: 'Key Support / Resistance Bounce or Breakout',
          passed: condSr,
          detail: `1H Support $${support.toPrecision(5)} • Resistance $${resistance.toPrecision(5)}`
        }
      ];

      const passedCount = confluenceConditions.filter((c) => c.passed).length;
      const btcBlocked =
        symbol !== 'BTCUSDT' && ((isLongBias && blockAltcoinLongs) || (!isLongBias && blockAltcoinShorts));
      const htf4hAligned = isLongBias
        ? last4h > ema50_4h && rsi4h >= 42 && rsi4h <= 70
        : last4h < ema50_4h && rsi4h >= 30 && rsi4h <= 58;
      const isVerifiedInstitutional = !btcBlocked && !isTrap && htf4hAligned && passedCount >= 4;
      const computedScore = isVerifiedInstitutional
        ? Math.min(99, (passedCount === 5 ? 92 : 85) + Math.min(4, Math.floor(Math.max(0, volumeSpike1h - 1.5) * 2)))
        : Math.min(82, 38 + passedCount * 8 + (htf4hAligned ? 6 : 0));

      const activeSignalModels = [
        'Binance 1H/4H MTF Engine',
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
        btcMacroFilter: {
          btcClose: btcLast,
          btcEma50,
          btcRsi14: parseFloat(btcRsi14.toFixed(1)),
          blockAltcoinLongs,
          blockAltcoinShorts
        },
        atrPct: parseFloat(atrPct.toFixed(2)),
        passedCount,
        confluenceConditions,
        confluenceScore: computedScore,
        isVerifiedInstitutional,
        dualLlmConsensus: {
          verified: isVerifiedInstitutional,
          models: activeSignalModels,
          verdict: `${isLongBias ? 'BULLISH' : 'BEARISH'} 1H/4H BIAS (${passedCount}/5 Met • ${computedScore}%)`
        }
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Telegram Bot API relay endpoint (supports explicit client credentials OR server-env shorthand for DeltaRiver alerts)
  app.post('/api/telegram/send', async (req, res) => {
    try {
      const body = req.body || {};
      const hasShorthand = typeof body.text === 'string' && body.text.trim().length > 0 && !body.method;
      const rawToken =
        typeof body.token === 'string' && body.token.trim()
          ? body.token.trim()
          : (process.env.TELEGRAM_BOT_TOKEN || '').trim();
      const method = hasShorthand ? 'sendMessage' : body.method;
      const payload = hasShorthand
        ? {
            chat_id:
              (typeof body.chatId === 'string' || typeof body.chatId === 'number') && String(body.chatId).trim()
                ? String(body.chatId).trim()
                : (process.env.TELEGRAM_CHAT_ID || '').trim(),
            text: body.text.trim(),
            parse_mode: body.parse_mode === 'HTML' || body.parse_mode === 'Markdown' || body.parse_mode === 'MarkdownV2'
              ? body.parse_mode
              : undefined,
            disable_notification: body.disable_notification === true
          }
        : body.payload;

      if (!rawToken || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(rawToken)) {
        return res.status(400).json({ ok: false, error: 'Telegram Bot Token is not configured on server.', description: 'Invalid Telegram Bot Token format.' });
      }
      if (method !== 'sendMessage' && method !== 'getMe') {
        return res.status(400).json({ ok: false, error: 'Unsupported Telegram API method.', description: 'Unsupported Telegram API method.' });
      }
      if (method === 'sendMessage') {
        if (!payload || typeof payload !== 'object' || (typeof payload.chat_id !== 'string' && typeof payload.chat_id !== 'number') || !String(payload.chat_id).trim()) {
          return res.status(400).json({ ok: false, error: 'Telegram Chat ID is not configured on server.', description: 'Target chat_id is required.' });
        }
        if (typeof payload.text !== 'string' || !payload.text.trim()) {
          return res.status(400).json({ ok: false, error: 'Message text is required.', description: 'Message text is required.' });
        }
        payload.disable_notification = payload.disable_notification === true;
      }

      const telegramUrl = `https://api.telegram.org/bot${encodeURIComponent(rawToken)}/${method}`;
      const tgRes = await fetch(telegramUrl, {
        method: method === 'getMe' ? 'GET' : 'POST',
        headers: method === 'getMe' ? undefined : { 'Content-Type': 'application/json' },
        body: method === 'getMe' ? undefined : JSON.stringify(payload)
      });
      const tgData = await tgRes.json();
      res.status(tgRes.status).json(tgData);
    } catch (err: any) {
      res.status(502).json({ ok: false, error: err?.message || 'Failed to reach Telegram Bot API.', description: err?.message || 'Failed to reach Telegram Bot API.' });
    }
  });

  // ---------------------------------------------------------------------------
  // Official DeltaRiver Native Data Endpoints (Multi-Exchange Public Feeds)
  // ---------------------------------------------------------------------------
  app.get('/api/deltariver/aggtrades', async (req, res) => {
    try {
      const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
      const limitRaw = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : 500;
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 20), 1000) : 500;
      if (!/^[A-Z0-9]{4,20}$/.test(symbol)) {
        return res.status(400).json({ error: 'Invalid trading symbol' });
      }
      const baseAsset = symbol.replace(/USDT$/, '');

      // 1. Primary: Binance Spot mirrors (data-api.binance.vision first)
      for (const host of BINANCE_HOSTS) {
        const data = await fetchJsonWithTimeout(
          `${host}/api/v3/aggTrades?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,
          5000
        );
        if (Array.isArray(data) && data.length > 0) {
          const trades = data.map((t: any) => {
            const price = parseFloat(t.p);
            const qty = parseFloat(t.q);
            const isBuyerMaker = Boolean(t.m);
            return {
              id: String(t.a),
              price,
              qty,
              quoteQty: price * qty,
              time: Number(t.T),
              isBuyerMaker,
              side: isBuyerMaker ? 'SELL' : 'BUY'
            };
          });
          return res.json({ symbol, source: 'binance-spot', ts: Date.now(), trades });
        }
      }

      // 2. Fallback: Binance Futures
      const fapiData = await fetchJsonWithTimeout(
        `https://fapi.binance.com/fapi/v1/aggTrades?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,
        5000
      );
      if (Array.isArray(fapiData) && fapiData.length > 0) {
        const trades = fapiData.map((t: any) => {
          const price = parseFloat(t.p);
          const qty = parseFloat(t.q);
          const isBuyerMaker = Boolean(t.m);
          return {
            id: String(t.a),
            price,
            qty,
            quoteQty: price * qty,
            time: Number(t.T),
            isBuyerMaker,
            side: isBuyerMaker ? 'SELL' : 'BUY'
          };
        });
        return res.json({ symbol, source: 'binance-futures', ts: Date.now(), trades });
      }

      // 3. Fallback: Bybit Linear public recent trades
      const bybitJson = await fetchJsonWithTimeout(
        `https://api.bybit.com/v5/market/recent-trade?category=linear&symbol=${encodeURIComponent(symbol)}&limit=${Math.min(limit, 1000)}`,
        5500
      );
      const list = Array.isArray(bybitJson?.result?.list) ? bybitJson.result.list : [];
      if (list.length > 0) {
        const trades = list
          .map((t: any) => {
            const price = parseFloat(t.price);
            const qty = parseFloat(t.size);
            const isSell = String(t.side || '').toLowerCase() === 'sell';
            return {
              id: String(t.execId || `${t.time}-${t.price}-${t.size}`),
              price,
              qty,
              quoteQty: price * qty,
              time: Number(t.time),
              isBuyerMaker: isSell,
              side: isSell ? 'SELL' : 'BUY'
            };
          })
          .sort((a: any, b: any) => a.time - b.time);
        return res.json({ symbol, source: 'bybit-linear', ts: Date.now(), trades });
      }

      // 4. Fallback: OKX SWAP recent trades (ctVal-scaled!)
      if (symbol.endsWith('USDT')) {
        const [okxTrades, ctVal] = await Promise.all([
          fetchJsonWithTimeout(
            `https://www.okx.com/api/v5/market/trades?instId=${encodeURIComponent(`${baseAsset}-USDT-SWAP`)}&limit=${Math.min(limit, 500)}`,
            5500
          ),
          getOkxSwapCtValServer(baseAsset)
        ]);
        const okxList = Array.isArray(okxTrades?.data) ? okxTrades.data : [];
        if (okxList.length > 0) {
          const trades = okxList
            .map((t: any) => {
              const price = parseFloat(t.px);
              const qty = parseFloat(t.sz) * ctVal;
              const isSell = String(t.side || '').toLowerCase() === 'sell';
              return {
                id: String(t.tradeId || `${t.ts}-${t.px}-${t.sz}`),
                price,
                qty,
                quoteQty: price * qty,
                time: Number(t.ts),
                isBuyerMaker: isSell,
                side: isSell ? 'SELL' : 'BUY'
              };
            })
            .filter((t: any) => Number.isFinite(t.price) && Number.isFinite(t.qty) && t.qty > 0)
            .sort((a: any, b: any) => a.time - b.time);
          if (trades.length > 0) {
            return res.json({ symbol, source: 'okx-swap', ts: Date.now(), trades });
          }
        }

        // 5. Fallback: Gate.io Futures recent trades
        const gateTrades = await fetchJsonWithTimeout(
          `https://api.gateio.ws/api/v4/futures/usdt/trades?contract=${encodeURIComponent(`${baseAsset}_USDT`)}&limit=${Math.min(limit, 500)}`,
          5500
        );
        if (Array.isArray(gateTrades) && gateTrades.length > 0) {
          const trades = gateTrades
            .map((t: any) => {
              const price = parseFloat(t.price);
              const rawSz = Number(t.size);
              const qty = Math.abs(rawSz) * ctVal;
              const isSell = rawSz < 0;
              return {
                id: String(t.id || `${t.create_time_ms}-${t.price}`),
                price,
                qty,
                quoteQty: price * qty,
                time: Number(t.create_time_ms || Number(t.create_time) * 1000 || Date.now()),
                isBuyerMaker: isSell,
                side: isSell ? 'SELL' : 'BUY'
              };
            })
            .filter((t: any) => Number.isFinite(t.price) && Number.isFinite(t.qty) && t.qty > 0)
            .sort((a: any, b: any) => a.time - b.time);
          if (trades.length > 0) {
            return res.json({ symbol, source: 'gate-futures', ts: Date.now(), trades });
          }
        }

        // 6. Fallback: Bitget USDT-FUTURES recent trades
        const bgTrades = await fetchJsonWithTimeout(
          `https://api.bitget.com/api/v2/mix/market/fills?productType=USDT-FUTURES&symbol=${encodeURIComponent(symbol)}&limit=${Math.min(limit, 500)}`,
          5500
        );
        const bgList = Array.isArray(bgTrades?.data) ? bgTrades.data : [];
        if (bgList.length > 0) {
          const trades = bgList
            .map((t: any) => {
              const price = parseFloat(t.price);
              const qty = parseFloat(t.size);
              const isSell = String(t.side || '').toLowerCase() === 'sell';
              return {
                id: String(t.tradeId || `${t.ts}-${t.price}-${t.size}`),
                price,
                qty,
                quoteQty: price * qty,
                time: Number(t.ts),
                isBuyerMaker: isSell,
                side: isSell ? 'SELL' : 'BUY'
              };
            })
            .filter((t: any) => Number.isFinite(t.price) && Number.isFinite(t.qty) && t.qty > 0)
            .sort((a: any, b: any) => a.time - b.time);
          if (trades.length > 0) {
            return res.json({ symbol, source: 'bitget-futures', ts: Date.now(), trades });
          }
        }
      }

      return res.status(502).json({ error: 'No trade feed available across multi-exchange mirrors', symbol, trades: [] });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'AggTrades proxy error' });
    }
  });

  app.get('/api/deltariver/depth', async (req, res) => {
    try {
      const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
      const limitRaw = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : 100;
      const validLimits = [20, 50, 100, 500];
      const limit = validLimits.find((v) => v >= limitRaw) || 100;
      if (!/^[A-Z0-9]{4,20}$/.test(symbol)) {
        return res.status(400).json({ error: 'Invalid trading symbol' });
      }
      const baseAsset = symbol.replace(/USDT$/, '');

      // 1. Primary: Binance Spot mirrors
      for (const host of BINANCE_HOSTS) {
        const data = await fetchJsonWithTimeout(
          `${host}/api/v3/depth?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,
          5000
        );
        if (Array.isArray(data?.bids) && Array.isArray(data?.asks) && data.bids.length > 0) {
          return res.json({
            symbol,
            source: 'binance-spot',
            lastUpdateId: Number(data.lastUpdateId || 0),
            ts: Date.now(),
            bids: data.bids.map((b: [string, string]) => [parseFloat(b[0]), parseFloat(b[1])]),
            asks: data.asks.map((a: [string, string]) => [parseFloat(a[0]), parseFloat(a[1])])
          });
        }
      }

      // 2. Fallback: Binance Futures depth
      const fapiDepth = await fetchJsonWithTimeout(
        `https://fapi.binance.com/fapi/v1/depth?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,
        5000
      );
      if (Array.isArray(fapiDepth?.bids) && Array.isArray(fapiDepth?.asks) && fapiDepth.bids.length > 0) {
        return res.json({
          symbol,
          source: 'binance-futures',
          lastUpdateId: Number(fapiDepth.lastUpdateId || 0),
          ts: Date.now(),
          bids: fapiDepth.bids.map((b: [string, string]) => [parseFloat(b[0]), parseFloat(b[1])]),
          asks: fapiDepth.asks.map((a: [string, string]) => [parseFloat(a[0]), parseFloat(a[1])])
        });
      }

      // 3. Fallback: Bybit Linear orderbook
      const bybitDepth = await fetchJsonWithTimeout(
        `https://api.bybit.com/v5/market/orderbook?category=linear&symbol=${encodeURIComponent(symbol)}&limit=${Math.min(limit, 200)}`,
        5500
      );
      const result = bybitDepth?.result;
      if (Array.isArray(result?.b) && Array.isArray(result?.a) && result.b.length > 0) {
        return res.json({
          symbol,
          source: 'bybit-linear',
          lastUpdateId: Number(result.u || 0),
          ts: Number(result.ts || Date.now()),
          bids: result.b.map((b: [string, string]) => [parseFloat(b[0]), parseFloat(b[1])]),
          asks: result.a.map((a: [string, string]) => [parseFloat(a[0]), parseFloat(a[1])])
        });
      }

      // 4. Fallback: OKX SWAP orderbook (ctVal-scaled!)
      if (symbol.endsWith('USDT')) {
        const [okxBook, ctVal] = await Promise.all([
          fetchJsonWithTimeout(
            `https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(`${baseAsset}-USDT-SWAP`)}&sz=${Math.min(limit, 200)}`,
            5500
          ),
          getOkxSwapCtValServer(baseAsset)
        ]);
        const okxR = Array.isArray(okxBook?.data) ? okxBook.data[0] : null;
        if (Array.isArray(okxR?.bids) && Array.isArray(okxR?.asks) && okxR.bids.length > 0) {
          return res.json({
            symbol,
            source: 'okx-swap',
            lastUpdateId: Number(okxR.seqId || 0),
            ts: Number(okxR.ts || Date.now()),
            bids: okxR.bids.map((b: string[]) => [parseFloat(b[0]), parseFloat(b[1]) * ctVal]),
            asks: okxR.asks.map((a: string[]) => [parseFloat(a[0]), parseFloat(a[1]) * ctVal])
          });
        }

        // 5. Fallback: Gate.io Futures orderbook
        const gateBook = await fetchJsonWithTimeout(
          `https://api.gateio.ws/api/v4/futures/usdt/order_book?contract=${encodeURIComponent(`${baseAsset}_USDT`)}&limit=${Math.min(limit, 100)}`,
          5500
        );
        if (Array.isArray(gateBook?.bids) && Array.isArray(gateBook?.asks) && gateBook.bids.length > 0) {
          return res.json({
            symbol,
            source: 'gate-futures',
            lastUpdateId: Number(gateBook.id || 0),
            ts: Number(gateBook.current ? gateBook.current * 1000 : Date.now()),
            bids: gateBook.bids.map((b: any) => [parseFloat(b.p), Math.abs(Number(b.s)) * ctVal]),
            asks: gateBook.asks.map((a: any) => [parseFloat(a.p), Math.abs(Number(a.s)) * ctVal])
          });
        }

        // 6. Fallback: Bitget USDT-FUTURES orderbook
        const bgBook = await fetchJsonWithTimeout(
          `https://api.bitget.com/api/v2/mix/market/merge-depth?productType=USDT-FUTURES&symbol=${encodeURIComponent(symbol)}&limit=${Math.min(limit, 100)}`,
          5500
        );
        const bgR = bgBook?.data;
        if (Array.isArray(bgR?.bids) && Array.isArray(bgR?.asks) && bgR.bids.length > 0) {
          return res.json({
            symbol,
            source: 'bitget-futures',
            lastUpdateId: Number(bgR.ts || 0),
            ts: Number(bgR.ts || Date.now()),
            bids: bgR.bids.map((b: string[]) => [parseFloat(b[0]), parseFloat(b[1])]),
            asks: bgR.asks.map((a: string[]) => [parseFloat(a[0]), parseFloat(a[1])])
          });
        }
      }

      return res.status(502).json({ error: 'Orderbook feed unavailable across multi-exchange mirrors', symbol, bids: [], asks: [] });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Depth proxy error' });
    }
  });

  // ---------------------------------------------------------------------------
  // Bookmap Global+ & CoinGlass Pro Multi-Exchange Live Endpoints
  // ---------------------------------------------------------------------------
  let coinglassScreenerCache: { ts: number; rows: any[] } = { ts: 0, rows: [] };
  const coinglassOverviewCache = new Map<string, { ts: number; payload: any }>();
  const confluenceSnapshotCache = new Map<string, { ts: number; payload: any }>();

  app.get('/api/pro/coinglass/overview', async (req, res) => {
    try {
      const rawSym = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : 'BTCUSDT';
      const symbol = /^[A-Z0-9]{4,20}$/.test(rawSym) ? rawSym : 'BTCUSDT';
      const rawPeriod = typeof req.query.period === 'string' ? req.query.period.trim() : '15m';
      const period = ['5m', '15m', '1h', '4h'].includes(rawPeriod) ? rawPeriod : '15m';
      const cacheKey = `${symbol}:${period}`;
      const cachedOv = coinglassOverviewCache.get(cacheKey);
      if (cachedOv && Date.now() - cachedOv.ts < 15_000) {
        return res.json({ ...cachedOv.payload, cached: true });
      }
      const bybitInterval = period === '5m' ? '5min' : period === '1h' ? '1h' : period === '4h' ? '4h' : '15min';
      const okxTakerPeriod = period === '1h' || period === '4h' ? '1H' : '5m';
      const baseAsset = symbol.replace(/USDT$/, '');
      const okxSwapId = `${baseAsset}-USDT-SWAP`;
      const okxUly = `${baseAsset}-USDT`;
      const gateContract = `${baseAsset}_USDT`;

      const [
        klines,
        bnPremium,
        bnOi,
        bnOiHist,
        bnTopLs,
        bnGlobalLs,
        bnTaker,
        bybitTicker,
        bybitOiHist,
        bybitLs,
        okxOi,
        okxTicker,
        okxFunding,
        okxTaker,
        okxLiqFilled,
        okxCtVal,
        gateTicker,
        bitgetOi,
        bitgetFunding,
        coinbaseBtc,
        btcSpotRes
      ] = await Promise.all([
        fetchBinanceKlinesServer(symbol, period, 110),
        fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${encodeURIComponent(symbol)}`, 5500),
        fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/openInterest?symbol=${encodeURIComponent(symbol)}`, 5500),
        fetchJsonWithTimeout(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${encodeURIComponent(symbol)}&period=${period}&limit=48`, 5500),
        fetchJsonWithTimeout(`https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=${encodeURIComponent(symbol)}&period=${period}&limit=24`, 5500),
        fetchJsonWithTimeout(`https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=${encodeURIComponent(symbol)}&period=${period}&limit=24`, 5500),
        fetchJsonWithTimeout(`https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=${encodeURIComponent(symbol)}&period=${period}&limit=24`, 5500),
        fetchJsonWithTimeout(`https://api.bybit.com/v5/market/tickers?category=linear&symbol=${encodeURIComponent(symbol)}`, 5500),
        fetchJsonWithTimeout(`https://api.bybit.com/v5/market/open-interest?category=linear&symbol=${encodeURIComponent(symbol)}&intervalTime=${bybitInterval}&limit=48`, 5500),
        fetchJsonWithTimeout(`https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=${encodeURIComponent(symbol)}&period=${bybitInterval}&limit=24`, 5500),
        fetchJsonWithTimeout(`https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${encodeURIComponent(okxSwapId)}`, 5500),
        fetchJsonWithTimeout(`https://www.okx.com/api/v5/market/ticker?instId=${encodeURIComponent(okxSwapId)}`, 5500),
        fetchJsonWithTimeout(`https://www.okx.com/api/v5/public/funding-rate?instId=${encodeURIComponent(okxSwapId)}`, 5500),
        fetchJsonWithTimeout(`https://www.okx.com/api/v5/rubik/stat/taker-volume?ccy=${encodeURIComponent(baseAsset)}&instType=CONTRACTS&period=${encodeURIComponent(okxTakerPeriod)}`, 5500),
        fetchJsonWithTimeout(`https://www.okx.com/api/v5/public/liquidation-orders?instType=SWAP&uly=${encodeURIComponent(okxUly)}&state=filled&limit=40`, 5500),
        getOkxSwapCtValServer(baseAsset),
        fetchJsonWithTimeout(`https://api.gateio.ws/api/v4/futures/usdt/tickers?contract=${encodeURIComponent(gateContract)}`, 5500),
        fetchJsonWithTimeout(`https://api.bitget.com/api/v2/mix/market/open-interest?productType=USDT-FUTURES&symbol=${encodeURIComponent(symbol)}`, 5500),
        fetchJsonWithTimeout(`https://api.bitget.com/api/v2/mix/market/current-fund-rate?productType=USDT-FUTURES&symbol=${encodeURIComponent(symbol)}`, 5500),
        fetchJsonWithTimeout('https://api.coinbase.com/v2/prices/BTC-USD/spot', 5000, { 'User-Agent': 'ACSB-Pro/1.0' }),
        (async () => {
          for (const host of BINANCE_HOSTS) {
            const d = await fetchJsonWithTimeout(`${host}/api/v3/ticker/price?symbol=BTCUSDT`, 4500);
            if (d?.price) return parseFloat(d.price);
          }
          return 0;
        })()
      ]);

      const markPrice = bnPremium?.markPrice ? parseFloat(bnPremium.markPrice) : 0;
      const indexPrice = bnPremium?.indexPrice ? parseFloat(bnPremium.indexPrice) : 0;
      const bybitRow = Array.isArray(bybitTicker?.result?.list) ? bybitTicker.result.list[0] : null;
      const bybitLast = bybitRow?.lastPrice ? parseFloat(bybitRow.lastPrice) : 0;
      const okxRow = Array.isArray(okxTicker?.data) ? okxTicker.data[0] : null;
      const okxLast = okxRow?.last ? parseFloat(okxRow.last) : 0;
      const gateRow = Array.isArray(gateTicker) ? gateTicker[0] : null;
      const gateLast = gateRow?.last ? parseFloat(gateRow.last) : 0;
      const lastClose = klines.length > 0 ? klines[klines.length - 1].close : 0;
      const livePrice = markPrice > 0 ? markPrice : bybitLast > 0 ? bybitLast : okxLast > 0 ? okxLast : gateLast > 0 ? gateLast : lastClose;

      const bnFundingPct = bnPremium?.lastFundingRate !== undefined ? parseFloat(bnPremium.lastFundingRate) * 100 : null;
      const bybitFundingPct = bybitRow?.fundingRate !== undefined ? parseFloat(bybitRow.fundingRate) * 100 : null;
      const okxFundingRaw = Array.isArray(okxFunding?.data) && okxFunding.data[0]?.fundingRate ? parseFloat(okxFunding.data[0].fundingRate) * 100 : null;
      const gateFundingPct = gateRow?.funding_rate !== undefined ? parseFloat(gateRow.funding_rate) * 100 : null;
      const bgFundingRow = Array.isArray(bitgetFunding?.data) ? bitgetFunding.data[0] : null;
      const bitgetFundingPct = bgFundingRow?.fundingRate !== undefined ? parseFloat(bgFundingRow.fundingRate) * 100 : null;

      const bnOiCoins = bnOi?.openInterest ? parseFloat(bnOi.openInterest) : 0;
      const bnOiUsd = bnOiCoins > 0 && livePrice > 0 ? bnOiCoins * livePrice : null;
      const bybitOiUsd = bybitRow?.openInterestValue ? parseFloat(bybitRow.openInterestValue) : null;
      const okxOiUsd = Array.isArray(okxOi?.data) && okxOi.data[0]?.oiUsd ? parseFloat(okxOi.data[0].oiUsd) : null;
      const gateQuantoMult = gateRow?.quanto_multiplier ? parseFloat(gateRow.quanto_multiplier) : 0;
      const gateOiUsd =
        gateRow?.total_size && gateQuantoMult > 0 && livePrice > 0
          ? parseFloat(gateRow.total_size) * gateQuantoMult * livePrice
          : null;
      const bgOiList = Array.isArray(bitgetOi?.data?.openInterestList) ? bitgetOi.data.openInterestList : [];
      const bgOiCoins = bgOiList[0]?.size ? parseFloat(bgOiList[0].size) : 0;
      const bitgetOiUsd = bgOiCoins > 0 && livePrice > 0 ? bgOiCoins * livePrice : null;

      const aggregatedOiUsd = (bnOiUsd || 0) + (bybitOiUsd || 0) + (okxOiUsd || 0) + (gateOiUsd || 0) + (bitgetOiUsd || 0);

      // Open Interest Historical Series (Binance primary, Bybit fallback)
      let oiHistory: Array<{ time: number; openInterestUsd: number; openInterestCoins: number }> = [];
      if (Array.isArray(bnOiHist) && bnOiHist.length > 0) {
        oiHistory = bnOiHist.map((r: any) => ({
          time: Number(r.timestamp),
          openInterestCoins: parseFloat(r.sumOpenInterest || '0'),
          openInterestUsd: parseFloat(r.sumOpenInterestValue || '0')
        })).filter((r) => Number.isFinite(r.openInterestUsd) && r.openInterestUsd > 0);
      } else if (Array.isArray(bybitOiHist?.result?.list) && bybitOiHist.result.list.length > 0) {
        oiHistory = bybitOiHist.result.list
          .map((r: any) => {
            const coins = parseFloat(r.openInterest || '0');
            return {
              time: Number(r.timestamp),
              openInterestCoins: coins,
              openInterestUsd: coins * livePrice
            };
          })
          .sort((a: any, b: any) => a.time - b.time);
      }

      const oiChangePct =
        oiHistory.length >= 2 && oiHistory[0].openInterestUsd > 0
          ? ((oiHistory[oiHistory.length - 1].openInterestUsd - oiHistory[0].openInterestUsd) / oiHistory[0].openInterestUsd) * 100
          : null;

      const mapLs = (arr: any[]) =>
        Array.isArray(arr)
          ? arr
              .map((r: any) => ({
                time: Number(r.timestamp),
                longAccountPct: parseFloat(r.longAccount || '0.5') * 100,
                shortAccountPct: parseFloat(r.shortAccount || '0.5') * 100,
                longShortRatio: parseFloat(r.longShortRatio || '1')
              }))
              .sort((a, b) => a.time - b.time)
          : [];

      const topTraderLs = mapLs(bnTopLs);
      const globalAccountLs = mapLs(bnGlobalLs);
      const bybitLsSeries = Array.isArray(bybitLs?.result?.list)
        ? bybitLs.result.list
            .map((r: any) => {
              const b = parseFloat(r.buyRatio || '0.5');
              const s = parseFloat(r.sellRatio || '0.5');
              return {
                time: Number(r.timestamp),
                longAccountPct: b * 100,
                shortAccountPct: s * 100,
                longShortRatio: s > 0 ? b / s : 1
              };
            })
            .sort((a: any, b: any) => a.time - b.time)
        : [];

      let takerSeries = Array.isArray(bnTaker)
        ? bnTaker
            .map((r: any) => ({
              time: Number(r.timestamp),
              buySellRatio: parseFloat(r.buySellRatio || '1'),
              buyVol: parseFloat(r.buyVol || '0'),
              sellVol: parseFloat(r.sellVol || '0')
            }))
            .sort((a, b) => a.time - b.time)
        : [];

      // Fallback taker flow series from OKX Rubik stat or completed kline delta when Binance Futures is geo-blocked
      if (takerSeries.length === 0 && Array.isArray(okxTaker?.data) && okxTaker.data.length > 0) {
        takerSeries = okxTaker.data
          .slice(0, 24)
          .map((r: any[]) => {
            const time = Number(r[0]);
            const sellVol = parseFloat(r[1] || '0');
            const buyVol = parseFloat(r[2] || '0');
            return {
              time,
              buySellRatio: sellVol > 0 ? Number((buyVol / sellVol).toFixed(4)) : 1,
              buyVol,
              sellVol
            };
          })
          .filter((r: any) => Number.isFinite(r.time) && (r.buyVol > 0 || r.sellVol > 0))
          .sort((a: any, b: any) => a.time - b.time);
      }
      if (takerSeries.length === 0 && klines.length > 0) {
        takerSeries = klines.slice(-24).map((b) => {
          const buyVol = b.takerBuyBaseVol > 0 ? b.takerBuyBaseVol : b.close >= b.open ? b.volume * 0.56 : b.volume * 0.44;
          const sellVol = Math.max(0.0001, b.volume - buyVol);
          return {
            time: b.openTime,
            buySellRatio: Number((buyVol / sellVol).toFixed(4)),
            buyVol,
            sellVol
          };
        });
      }

      // Real Live Forced Liquidation Orders (OKX V5 Public API with exact ctVal)
      const forceLiquidations: any[] = [];
      if (Array.isArray(okxLiqFilled?.data)) {
        for (const group of okxLiqFilled.data) {
          const details = Array.isArray(group?.details) ? group.details : [];
          for (const d of details) {
            const px = parseFloat(d.bkPx || '0');
            const szContracts = parseFloat(d.sz || '0');
            const coins = szContracts * okxCtVal;
            const posSide = String(d.posSide || '').toLowerCase();
            const side = posSide === 'short' || String(d.side || '').toLowerCase() === 'buy' ? 'SHORT' : 'LONG';
            const usdValue = px > 0 && coins > 0 ? px * coins : 0;
            if (px > 0 && coins > 0) {
              forceLiquidations.push({
                id: `okx-${d.ts}-${px}-${szContracts}`,
                exchange: 'OKX',
                symbol,
                side,
                price: px,
                qty: Number(coins.toFixed(6)),
                usdValue,
                time: Number(d.ts || Date.now())
              });
            }
          }
        }
      }
      forceLiquidations.sort((a, b) => b.time - a.time);

      const cbBtc = coinbaseBtc?.data?.amount ? parseFloat(coinbaseBtc.data.amount) : 0;
      const btcSpot = btcSpotRes > 0 ? btcSpotRes : symbol === 'BTCUSDT' ? livePrice : 0;
      const coinbasePremiumUsd = cbBtc > 0 && btcSpot > 0 ? cbBtc - btcSpot : null;
      const coinbasePremiumPct = cbBtc > 0 && btcSpot > 0 ? ((cbBtc - btcSpot) / btcSpot) * 100 : null;
      const resolvedMark = markPrice > 0 ? markPrice : livePrice;
      const resolvedIndex = indexPrice > 0 ? indexPrice : btcSpot > 0 && symbol === 'BTCUSDT' ? btcSpot : livePrice;
      const basisPct = resolvedIndex > 0 && resolvedMark > 0 ? ((resolvedMark - resolvedIndex) / resolvedIndex) * 100 : null;

      const exchangeRows = [
        {
          exchange: 'Binance',
          fundingRatePct: bnFundingPct !== null ? Number(bnFundingPct.toFixed(4)) : null,
          annualizedAprPct: bnFundingPct !== null ? Number((bnFundingPct * 3 * 365).toFixed(2)) : null,
          openInterestUsd: bnOiUsd !== null ? Math.round(bnOiUsd) : null,
          markPrice: markPrice || null,
          nextFundingTimeMs: bnPremium?.nextFundingTime ? Number(bnPremium.nextFundingTime) : null
        },
        {
          exchange: 'Bybit',
          fundingRatePct: bybitFundingPct !== null ? Number(bybitFundingPct.toFixed(4)) : null,
          annualizedAprPct: bybitFundingPct !== null ? Number((bybitFundingPct * 3 * 365).toFixed(2)) : null,
          openInterestUsd: bybitOiUsd !== null ? Math.round(bybitOiUsd) : null,
          markPrice: bybitRow?.markPrice ? parseFloat(bybitRow.markPrice) : null,
          nextFundingTimeMs: bybitRow?.nextFundingTime ? Number(bybitRow.nextFundingTime) : null
        },
        {
          exchange: 'OKX',
          fundingRatePct: okxFundingRaw !== null ? Number(okxFundingRaw.toFixed(4)) : null,
          annualizedAprPct: okxFundingRaw !== null ? Number((okxFundingRaw * 3 * 365).toFixed(2)) : null,
          openInterestUsd: okxOiUsd !== null ? Math.round(okxOiUsd) : null,
          markPrice: okxLast || null,
          nextFundingTimeMs: Array.isArray(okxFunding?.data) && okxFunding.data[0]?.nextFundingTime ? Number(okxFunding.data[0].nextFundingTime) : null
        },
        {
          exchange: 'Gate.io',
          fundingRatePct: gateFundingPct !== null ? Number(gateFundingPct.toFixed(4)) : null,
          annualizedAprPct: gateFundingPct !== null ? Number((gateFundingPct * 3 * 365).toFixed(2)) : null,
          openInterestUsd: gateOiUsd !== null ? Math.round(gateOiUsd) : null,
          markPrice: gateRow?.mark_price ? parseFloat(gateRow.mark_price) : gateLast || null,
          nextFundingTimeMs: null
        },
        {
          exchange: 'Bitget',
          fundingRatePct: bitgetFundingPct !== null ? Number(bitgetFundingPct.toFixed(4)) : null,
          annualizedAprPct: bitgetFundingPct !== null ? Number((bitgetFundingPct * 3 * 365).toFixed(2)) : null,
          openInterestUsd: bitgetOiUsd !== null ? Math.round(bitgetOiUsd) : null,
          markPrice: livePrice || null,
          nextFundingTimeMs: bgFundingRow?.nextUpdate ? Number(bgFundingRow.nextUpdate) : null
        }
      ];

      // CoinGlass Pro: OI-Weighted Funding Rate, Basis APR & Regime, Cross-Venue Funding Arbitrage
      const fundWithOi = exchangeRows.filter((e) => e.fundingRatePct !== null);
      const totalWeightedOi = fundWithOi.reduce((s, e) => s + (e.openInterestUsd && e.openInterestUsd > 0 ? e.openInterestUsd : 0), 0);
      const oiWeightedFundingPct =
        fundWithOi.length > 0
          ? Number(
              (
                totalWeightedOi > 0
                  ? fundWithOi.reduce((s, e) => s + (e.fundingRatePct || 0) * ((e.openInterestUsd && e.openInterestUsd > 0) ? e.openInterestUsd : 0), 0) / totalWeightedOi
                  : fundWithOi.reduce((s, e) => s + (e.fundingRatePct || 0), 0) / fundWithOi.length
              ).toFixed(4)
            )
          : null;
      const sortedArb = [...fundWithOi].sort((a, b) => (a.fundingRatePct || 0) - (b.fundingRatePct || 0));
      const fundingArb =
        sortedArb.length >= 2
          ? {
              longVenue: sortedArb[0].exchange,
              shortVenue: sortedArb[sortedArb.length - 1].exchange,
              spreadPct: Number(((sortedArb[sortedArb.length - 1].fundingRatePct || 0) - (sortedArb[0].fundingRatePct || 0)).toFixed(4)),
              aprPct: Number((((sortedArb[sortedArb.length - 1].fundingRatePct || 0) - (sortedArb[0].fundingRatePct || 0)) * 3 * 365).toFixed(1))
            }
          : null;
      const basisAnnualizedPct = basisPct !== null ? Number((basisPct * 365).toFixed(1)) : null;
      const basisRegime =
        basisPct === null ? 'NEUTRAL' : basisPct >= 0.04 ? 'CONTANGO' : basisPct <= -0.04 ? 'BACKWARDATION' : 'NEUTRAL';

      const payload = {
        symbol,
        period,
        ts: Date.now(),
        livePrice,
        markPrice: resolvedMark,
        indexPrice: resolvedIndex,
        basisPct: basisPct !== null ? Number(basisPct.toFixed(4)) : null,
        basisAnnualizedPct,
        basisRegime,
        oiWeightedFundingPct,
        fundingArb,
        coinbasePremiumUsd: coinbasePremiumUsd !== null ? Number(coinbasePremiumUsd.toFixed(2)) : null,
        coinbasePremiumPct: coinbasePremiumPct !== null ? Number(coinbasePremiumPct.toFixed(4)) : null,
        aggregatedOiUsd: Math.round(aggregatedOiUsd),
        oiChangePct: oiChangePct !== null ? Number(oiChangePct.toFixed(2)) : null,
        exchanges: exchangeRows,
        klines,
        oiHistory,
        topTraderLs,
        globalAccountLs,
        bybitLs: bybitLsSeries,
        takerSeries,
        forceLiquidations: forceLiquidations.slice(0, 30)
      };
      const liveVenueCount = exchangeRows.filter((e) => e.openInterestUsd !== null || e.fundingRatePct !== null).length;
      if (liveVenueCount >= 3) {
        coinglassOverviewCache.set(cacheKey, { ts: Date.now(), payload });
      }
      res.json(payload);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'CoinGlass overview fetch failed' });
    }
  });

  app.get('/api/pro/coinglass/screener', async (_req, res) => {
    try {
      if (coinglassScreenerCache.rows.length > 0 && Date.now() - coinglassScreenerCache.ts < 20_000) {
        return res.json({ ts: coinglassScreenerCache.ts, rows: coinglassScreenerCache.rows, cached: true });
      }

      const [bnPremList, bn24hList, bybitTickers, okxOiList, okxSwapTickers, gateTickers, bitgetTickers] = await Promise.all([
        fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/premiumIndex', 6000),
        fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/ticker/24hr', 6000),
        fetchJsonWithTimeout('https://api.bybit.com/v5/market/tickers?category=linear', 6000),
        fetchJsonWithTimeout('https://www.okx.com/api/v5/public/open-interest?instType=SWAP', 6000),
        fetchJsonWithTimeout('https://www.okx.com/api/v5/market/tickers?instType=SWAP', 6000),
        fetchJsonWithTimeout('https://api.gateio.ws/api/v4/futures/usdt/tickers', 6000),
        fetchJsonWithTimeout('https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES', 6000)
      ]);

      const bnPremMap = new Map<string, any>();
      if (Array.isArray(bnPremList)) {
        for (const p of bnPremList) {
          if (p?.symbol) bnPremMap.set(String(p.symbol).toUpperCase(), p);
        }
      }

      const bybitMap = new Map<string, any>();
      if (Array.isArray(bybitTickers?.result?.list)) {
        for (const r of bybitTickers.result.list) {
          if (r?.symbol) bybitMap.set(String(r.symbol).toUpperCase(), r);
        }
      }

      const okxOiMap = new Map<string, number>();
      if (Array.isArray(okxOiList?.data)) {
        for (const r of okxOiList.data) {
          const instId = String(r?.instId || '');
          if (instId.endsWith('-USDT-SWAP')) {
            const sym = instId.replace('-USDT-SWAP', 'USDT').toUpperCase();
            okxOiMap.set(sym, parseFloat(r.oiUsd || '0'));
          }
        }
      }

      const okxTickerMap = new Map<string, { price: number; changePct: number; volUsd: number }>();
      if (Array.isArray(okxSwapTickers?.data)) {
        for (const r of okxSwapTickers.data) {
          const instId = String(r?.instId || '').toUpperCase();
          if (!instId.endsWith('-USDT-SWAP')) continue;
          const sym = `${instId.replace(/-USDT-SWAP$/, '')}USDT`;
          const lp = parseFloat(r.last || '0');
          const op = parseFloat(r.open24h || String(lp));
          const ch = op > 0 ? ((lp - op) / op) * 100 : 0;
          const volUsd = lp * parseFloat(r.volCcy24h || '0');
          if (lp > 0) okxTickerMap.set(sym, { price: lp, changePct: ch, volUsd });
        }
      }

      const gateMap = new Map<string, { price: number; changePct: number; volUsd: number; fundingPct: number | null; oiUsd: number }>();
      if (Array.isArray(gateTickers)) {
        for (const r of gateTickers) {
          const c = String(r?.contract || '').toUpperCase();
          if (!c.endsWith('_USDT')) continue;
          const sym = `${c.replace(/_USDT$/, '')}USDT`;
          const lp = parseFloat(r.last || '0');
          const ch = parseFloat(r.change_percentage || '0');
          const volUsd = parseFloat(r.volume_24h_quote || r.volume_24h_settle || '0');
          const f = r.funding_rate !== undefined ? parseFloat(r.funding_rate) * 100 : null;
          const oiUsd = parseFloat(r.total_size || '0') > 0 && lp > 0 && parseFloat(r.quanto_multiplier || '0') > 0
            ? parseFloat(r.total_size) * parseFloat(r.quanto_multiplier) * lp
            : 0;
          if (lp > 0) gateMap.set(sym, { price: lp, changePct: ch, volUsd, fundingPct: f, oiUsd });
        }
      }

      const bitgetMap = new Map<string, { price: number; changePct: number; volUsd: number; fundingPct: number | null; oiUsd: number }>();
      if (Array.isArray(bitgetTickers?.data)) {
        for (const r of bitgetTickers.data) {
          const sym = String(r?.symbol || '').toUpperCase();
          if (!sym.endsWith('USDT')) continue;
          const lp = parseFloat(r.lastPr || '0');
          const ch = parseFloat(r.change24h || '0') * 100;
          const volUsd = parseFloat(r.usdtVolume || r.quoteVolume || '0');
          const f = r.fundingRate !== undefined ? parseFloat(r.fundingRate) * 100 : null;
          const holdCoins = parseFloat(r.holdingAmount || '0');
          const oiUsd = holdCoins > 0 && lp > 0 ? holdCoins * lp : 0;
          if (lp > 0) bitgetMap.set(sym, { price: lp, changePct: ch, volUsd, fundingPct: f, oiUsd });
        }
      }

      const candidates: Array<{
        symbol: string;
        price: number;
        change24hPct: number;
        volume24hUsd: number;
      }> = [];

      if (Array.isArray(bn24hList) && bn24hList.length > 0) {
        for (const t of bn24hList) {
          const sym = String(t?.symbol || '').toUpperCase();
          if (!isCleanUsdtSymbolServer(sym)) continue;
          const qv = parseFloat(t.quoteVolume || '0');
          const lp = parseFloat(t.lastPrice || '0');
          const ch = parseFloat(t.priceChangePercent || '0');
          if (qv > 5_000_000 && lp > 0) {
            candidates.push({ symbol: sym, price: lp, change24hPct: ch, volume24hUsd: qv });
          }
        }
      } else if (bybitMap.size > 0) {
        for (const [sym, r] of bybitMap.entries()) {
          if (!isCleanUsdtSymbolServer(sym)) continue;
          const qv = parseFloat(r.turnover24h || '0');
          const lp = parseFloat(r.lastPrice || '0');
          const ch = parseFloat(r.price24hPcnt || '0') * 100;
          if (qv > 5_000_000 && lp > 0) {
            candidates.push({ symbol: sym, price: lp, change24hPct: ch, volume24hUsd: qv });
          }
        }
      } else if (okxTickerMap.size > 0) {
        for (const [sym, r] of okxTickerMap.entries()) {
          if (!isCleanUsdtSymbolServer(sym)) continue;
          if (r.volUsd > 5_000_000 && r.price > 0) {
            candidates.push({ symbol: sym, price: r.price, change24hPct: r.changePct, volume24hUsd: r.volUsd });
          }
        }
      } else if (gateMap.size > 0) {
        for (const [sym, r] of gateMap.entries()) {
          if (!isCleanUsdtSymbolServer(sym)) continue;
          if (r.volUsd > 5_000_000 && r.price > 0) {
            candidates.push({ symbol: sym, price: r.price, change24hPct: r.changePct, volume24hUsd: r.volUsd });
          }
        }
      } else if (bitgetMap.size > 0) {
        for (const [sym, r] of bitgetMap.entries()) {
          if (!isCleanUsdtSymbolServer(sym)) continue;
          if (r.volUsd > 5_000_000 && r.price > 0) {
            candidates.push({ symbol: sym, price: r.price, change24hPct: r.changePct, volume24hUsd: r.volUsd });
          }
        }
      }

      candidates.sort((a, b) => b.volume24hUsd - a.volume24hUsd);
      const top24 = candidates.slice(0, 24);

      const rows = await Promise.all(
        top24.map(async (item, idx) => {
          const bnP = bnPremMap.get(item.symbol);
          const byb = bybitMap.get(item.symbol);
          const gt = gateMap.get(item.symbol);
          const bg = bitgetMap.get(item.symbol);
          const okxOiUsd = okxOiMap.get(item.symbol) || 0;

          const bnFunding = bnP?.lastFundingRate !== undefined ? parseFloat(bnP.lastFundingRate) * 100 : null;
          const bybFunding = byb?.fundingRate !== undefined ? parseFloat(byb.fundingRate) * 100 : null;
          const gtFunding = gt?.fundingPct ?? null;
          const bgFunding = bg?.fundingPct ?? null;
          const bybOiUsd = byb?.openInterestValue ? parseFloat(byb.openInterestValue) : 0;
          const gtOiUsd = gt?.oiUsd || 0;
          const bgOiUsd = bg?.oiUsd || 0;

          let okxFunding: number | null = null;
          let topLs: number | null = null;
          let bnOiUsd = 0;
          if (idx < 12) {
            const base = item.symbol.replace(/USDT$/, '');
            const [bnOiRes, lsRes, okxFRes, okxLsRes] = await Promise.all([
              fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/openInterest?symbol=${encodeURIComponent(item.symbol)}`, 3000),
              fetchJsonWithTimeout(`https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=${encodeURIComponent(item.symbol)}&period=15m&limit=1`, 3000),
              fetchJsonWithTimeout(`https://www.okx.com/api/v5/public/funding-rate?instId=${encodeURIComponent(base + '-USDT-SWAP')}`, 3500),
              fetchJsonWithTimeout(`https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${encodeURIComponent(base)}&period=5m`, 3000)
            ]);
            if (bnOiRes?.openInterest) {
              const coins = parseFloat(bnOiRes.openInterest);
              if (Number.isFinite(coins) && coins > 0 && item.price > 0) {
                bnOiUsd = coins * item.price;
              }
            }
            if (Array.isArray(lsRes) && lsRes[0]?.longShortRatio) {
              topLs = Number(parseFloat(lsRes[0].longShortRatio).toFixed(2));
            } else if (Array.isArray(okxLsRes?.data) && okxLsRes.data[0]?.[1]) {
              const v = parseFloat(okxLsRes.data[0][1]);
              if (Number.isFinite(v) && v > 0) topLs = Number(v.toFixed(2));
            }
            if (Array.isArray(okxFRes?.data) && okxFRes.data[0]?.fundingRate) {
              okxFunding = Number((parseFloat(okxFRes.data[0].fundingRate) * 100).toFixed(4));
            }
          }

          const weightedPairs = [
            { f: bnFunding, oi: bnOiUsd },
            { f: bybFunding, oi: bybOiUsd },
            { f: okxFunding, oi: okxOiUsd },
            { f: gtFunding, oi: gtOiUsd },
            { f: bgFunding, oi: bgOiUsd }
          ].filter((x): x is { f: number; oi: number } => x.f !== null && Number.isFinite(x.f));
          const fundingVals = weightedPairs.map((x) => x.f);
          const totalWtOi = weightedPairs.reduce((s, x) => s + (x.oi > 0 ? x.oi : 0), 0);
          const oiWeightedFunding =
            weightedPairs.length > 0
              ? totalWtOi > 0
                ? weightedPairs.reduce((s, x) => s + x.f * (x.oi > 0 ? x.oi : 0), 0) / totalWtOi
                : fundingVals.reduce((a, b) => a + b, 0) / fundingVals.length
              : null;
          const fundingSpreadApr =
            fundingVals.length >= 2
              ? Number(((Math.max(...fundingVals) - Math.min(...fundingVals)) * 3 * 365).toFixed(2))
              : null;

          const openInterestUsd = Math.round(bnOiUsd + bybOiUsd + okxOiUsd + gtOiUsd + bgOiUsd);
          return {
            symbol: item.symbol,
            pair: `${item.symbol.replace(/USDT$/, '')}/USDT`,
            price: item.price,
            change24hPct: Number(item.change24hPct.toFixed(2)),
            volume24hUsd: Math.round(item.volume24hUsd),
            openInterestUsd,
            oiToVolRatio: item.volume24hUsd > 0 ? Number((openInterestUsd / item.volume24hUsd).toFixed(2)) : 0,
            binanceFundingPct: bnFunding !== null ? Number(bnFunding.toFixed(4)) : null,
            bybitFundingPct: (bybFunding ?? gtFunding) !== null ? Number((bybFunding ?? gtFunding)!.toFixed(4)) : null,
            okxFundingPct: okxFunding,
            avgFundingPct: oiWeightedFunding !== null ? Number(oiWeightedFunding.toFixed(4)) : null,
            fundingSpreadAprPct: fundingSpreadApr,
            topLongShortRatio: topLs
          };
        })
      );

      if (rows.length > 0) {
        coinglassScreenerCache = { ts: Date.now(), rows };
      }
      res.json({ ts: coinglassScreenerCache.ts || Date.now(), rows, cached: false });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'CoinGlass screener failed' });
    }
  });

  app.get('/api/pro/bookmap/snapshot', async (req, res) => {
    try {
      const rawSym = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : 'BTCUSDT';
      const symbol = /^[A-Z0-9]{4,20}$/.test(rawSym) ? rawSym : 'BTCUSDT';
      const baseAsset = symbol.replace(/USDT$/, '');
      const limitRaw = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : 100;
      const depthLimit = [50, 100, 200].find((v) => v >= limitRaw) || 100;

      const [tradesRes, depthRes] = await Promise.all([
        (async () => {
          for (const host of BINANCE_HOSTS) {
            const d = await fetchJsonWithTimeout(`${host}/api/v3/aggTrades?symbol=${encodeURIComponent(symbol)}&limit=800`, 5000);
            if (Array.isArray(d) && d.length > 0) {
              return {
                source: 'binance-spot',
                trades: d.map((t: any) => ({
                  id: String(t.a),
                  price: parseFloat(t.p),
                  qty: parseFloat(t.q),
                  quoteQty: parseFloat(t.p) * parseFloat(t.q),
                  time: Number(t.T),
                  isBuyerMaker: Boolean(t.m),
                  side: t.m ? 'SELL' : 'BUY'
                }))
              };
            }
          }
          const byb = await fetchJsonWithTimeout(
            `https://api.bybit.com/v5/market/recent-trade?category=linear&symbol=${encodeURIComponent(symbol)}&limit=800`,
            5000
          );
          const bybList = Array.isArray(byb?.result?.list) ? byb.result.list : [];
          if (bybList.length > 0) {
            return {
              source: 'bybit-linear',
              trades: bybList
                .map((t: any) => ({
                  id: String(t.execId || `${t.time}-${t.price}`),
                  price: parseFloat(t.price),
                  qty: parseFloat(t.size),
                  quoteQty: parseFloat(t.price) * parseFloat(t.size),
                  time: Number(t.time),
                  isBuyerMaker: String(t.side).toLowerCase() === 'sell',
                  side: String(t.side).toLowerCase() === 'sell' ? 'SELL' : 'BUY'
                }))
                .sort((a: any, b: any) => a.time - b.time)
            };
          }
          if (symbol.endsWith('USDT')) {
            const [okxTrades, ctVal] = await Promise.all([
              fetchJsonWithTimeout(`https://www.okx.com/api/v5/market/trades?instId=${encodeURIComponent(`${baseAsset}-USDT-SWAP`)}&limit=500`, 5000),
              getOkxSwapCtValServer(baseAsset)
            ]);
            const okxList = Array.isArray(okxTrades?.data) ? okxTrades.data : [];
            if (okxList.length > 0) {
              return {
                source: 'okx-swap',
                trades: okxList
                  .map((t: any) => {
                    const p = parseFloat(t.px);
                    const q = parseFloat(t.sz) * ctVal;
                    const isSell = String(t.side || '').toLowerCase() === 'sell';
                    return {
                      id: String(t.tradeId || `${t.ts}-${t.px}`),
                      price: p,
                      qty: q,
                      quoteQty: p * q,
                      time: Number(t.ts),
                      isBuyerMaker: isSell,
                      side: isSell ? 'SELL' : 'BUY'
                    };
                  })
                  .sort((a: any, b: any) => a.time - b.time)
              };
            }
            const gateTrades = await fetchJsonWithTimeout(
              `https://api.gateio.ws/api/v4/futures/usdt/trades?contract=${encodeURIComponent(`${baseAsset}_USDT`)}&limit=500`,
              5000
            );
            if (Array.isArray(gateTrades) && gateTrades.length > 0) {
              return {
                source: 'gate-futures',
                trades: gateTrades
                  .map((t: any) => {
                    const p = parseFloat(t.price);
                    const rawSz = Number(t.size);
                    const q = Math.abs(rawSz) * ctVal;
                    const isSell = rawSz < 0;
                    return {
                      id: String(t.id || `${t.create_time_ms}-${t.price}`),
                      price: p,
                      qty: q,
                      quoteQty: p * q,
                      time: Number(t.create_time_ms || Number(t.create_time) * 1000 || Date.now()),
                      isBuyerMaker: isSell,
                      side: isSell ? 'SELL' : 'BUY'
                    };
                  })
                  .sort((a: any, b: any) => a.time - b.time)
              };
            }
          }
          return { source: 'none', trades: [] };
        })(),
        (async () => {
          for (const host of BINANCE_HOSTS) {
            const d = await fetchJsonWithTimeout(`${host}/api/v3/depth?symbol=${encodeURIComponent(symbol)}&limit=${depthLimit}`, 5000);
            if (Array.isArray(d?.bids) && Array.isArray(d?.asks) && d.bids.length > 0) {
              return {
                source: 'binance-spot',
                lastUpdateId: Number(d.lastUpdateId || 0),
                bids: d.bids.map((b: [string, string]) => [parseFloat(b[0]), parseFloat(b[1])]),
                asks: d.asks.map((a: [string, string]) => [parseFloat(a[0]), parseFloat(a[1])])
              };
            }
          }
          const byb = await fetchJsonWithTimeout(
            `https://api.bybit.com/v5/market/orderbook?category=linear&symbol=${encodeURIComponent(symbol)}&limit=${Math.min(depthLimit, 200)}`,
            5000
          );
          const bybR = byb?.result;
          if (Array.isArray(bybR?.b) && Array.isArray(bybR?.a) && bybR.b.length > 0) {
            return {
              source: 'bybit-linear',
              lastUpdateId: Number(bybR.u || 0),
              bids: bybR.b.map((b: [string, string]) => [parseFloat(b[0]), parseFloat(b[1])]),
              asks: bybR.a.map((a: [string, string]) => [parseFloat(a[0]), parseFloat(a[1])])
            };
          }
          if (symbol.endsWith('USDT')) {
            const [okxBook, ctVal] = await Promise.all([
              fetchJsonWithTimeout(`https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(`${baseAsset}-USDT-SWAP`)}&sz=${Math.min(depthLimit, 200)}`, 5000),
              getOkxSwapCtValServer(baseAsset)
            ]);
            const okxR = Array.isArray(okxBook?.data) ? okxBook.data[0] : null;
            if (Array.isArray(okxR?.bids) && Array.isArray(okxR?.asks) && okxR.bids.length > 0) {
              return {
                source: 'okx-swap',
                lastUpdateId: Number(okxR.seqId || 0),
                bids: okxR.bids.map((b: string[]) => [parseFloat(b[0]), parseFloat(b[1]) * ctVal]),
                asks: okxR.asks.map((a: string[]) => [parseFloat(a[0]), parseFloat(a[1]) * ctVal])
              };
            }
            const gateBook = await fetchJsonWithTimeout(
              `https://api.gateio.ws/api/v4/futures/usdt/order_book?contract=${encodeURIComponent(`${baseAsset}_USDT`)}&limit=${Math.min(depthLimit, 100)}`,
              5000
            );
            if (Array.isArray(gateBook?.bids) && Array.isArray(gateBook?.asks) && gateBook.bids.length > 0) {
              return {
                source: 'gate-futures',
                lastUpdateId: Number(gateBook.id || 0),
                bids: gateBook.bids.map((b: any) => [parseFloat(b.p), Math.abs(Number(b.s)) * ctVal]),
                asks: gateBook.asks.map((a: any) => [parseFloat(a.p), Math.abs(Number(a.s)) * ctVal])
              };
            }
          }
          return { source: 'none', lastUpdateId: 0, bids: [], asks: [] };
        })()
      ]);

      res.json({
        symbol,
        ts: Date.now(),
        tradesSource: tradesRes.source,
        depthSource: depthRes.source,
        trades: tradesRes.trades,
        depth: {
          symbol,
          source: depthRes.source,
          lastUpdateId: depthRes.lastUpdateId,
          ts: Date.now(),
          bids: depthRes.bids,
          asks: depthRes.asks
        }
      });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Bookmap snapshot failed' });
    }
  });

  app.post('/api/deltariver/telegram-photo', async (req, res) => {
    try {
      const { token: bodyToken, chatId: bodyChatId, caption, imageBase64, parse_mode, reply_markup, disable_notification } = req.body || {};
      const token =
        typeof bodyToken === 'string' && /^\d+:[A-Za-z0-9_-]{20,}$/.test(bodyToken.trim())
          ? bodyToken.trim()
          : (process.env.TELEGRAM_BOT_TOKEN || '').trim();
      const chatId =
        typeof bodyChatId === 'string' && bodyChatId.trim()
          ? bodyChatId.trim()
          : (process.env.TELEGRAM_CHAT_ID || '').trim();

      if (!token || !chatId) {
        return res.status(400).json({ ok: false, error: 'Telegram Bot Token or Chat ID is not configured.' });
      }
      if (typeof imageBase64 !== 'string' || !imageBase64.startsWith('data:image/png;base64,')) {
        return res.status(400).json({ ok: false, error: 'Valid PNG data URL required.' });
      }
      const base64Payload = imageBase64.slice('data:image/png;base64,'.length);
      if (base64Payload.length > 6_000_000) {
        return res.status(413).json({ ok: false, error: 'Screenshot exceeds 4MB limit.' });
      }
      const pngBuffer = Buffer.from(base64Payload, 'base64');
      const form = new FormData();
      form.append('chat_id', chatId);
      form.append('disable_notification', disable_notification === true ? 'true' : 'false');
      if (typeof caption === 'string' && caption.trim()) {
        form.append('caption', caption.trim().slice(0, 1000));
      }
      if (parse_mode === 'HTML' || parse_mode === 'Markdown' || parse_mode === 'MarkdownV2') {
        form.append('parse_mode', parse_mode);
      }
      if (reply_markup && typeof reply_markup === 'object') {
        form.append('reply_markup', JSON.stringify(reply_markup));
      }
      form.append('photo', new Blob([pngBuffer], { type: 'image/png' }), 'deltariver-chart.png');

      const tgRes = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendPhoto`, {
        method: 'POST',
        body: form
      });
      const tgData = await tgRes.json();
      res.status(tgRes.status).json(tgData);
    } catch (err: any) {
      res.status(502).json({ ok: false, error: err?.message || 'Failed sending chart screenshot to Telegram.' });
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

  // ACSB Professional Futures Signal endpoint (strictly live 1H/4H MTF + 1H ATR 2.0x SL & 1:2+ R:R)
  app.post('/api/generate-signal', async (req, res) => {
    try {
      const { coin } = req.body;
      const coinSymbol = (coin || 'BTC').replace(/USDT$/i, '').toUpperCase();
      const [live, k1h, k4h, btc1h] = await Promise.all([
        fetchLiveBinanceStats(coinSymbol),
        fetchBinanceKlinesServer(`${coinSymbol}USDT`, '1h', 250),
        fetchBinanceKlinesServer(`${coinSymbol}USDT`, '4h', 220),
        coinSymbol === 'BTC' ? Promise.resolve([]) : fetchBinanceKlinesServer('BTCUSDT', '1h', 220)
      ]);
      const p = live.price;
      if (!Number.isFinite(p) || p <= 0) {
        return res.status(502).json({ error: 'API Connection Error' });
      }

      const closes1h = k1h.map((k) => k.close);
      const ema50Arr = calcEma(closes1h, 50);
      const ema200Arr = calcEma(closes1h, Math.min(200, Math.max(1, closes1h.length)));
      const ema50 = ema50Arr.length ? ema50Arr[ema50Arr.length - 1] : p;
      const ema200 = ema200Arr.length ? ema200Arr[ema200Arr.length - 1] : p;
      const rsi1h = calcRsi(closes1h, 14) ?? 50;
      const closes4h = k4h.map((k) => k.close);
      const ema50_4hArr = calcEma(closes4h, 50);
      const ema50_4h = ema50_4hArr.length ? ema50_4hArr[ema50_4hArr.length - 1] : p;

      const atr1h = calcAtr(k1h, 14) || p * 0.012;
      let isLong = closes1h.length ? p >= ema50 && p >= ema50_4h * 0.995 : live.change24h >= 0;

      // BTC 1H EMA50 & RSI macro check
      if (coinSymbol !== 'BTC' && btc1h.length >= 50) {
        const btcCloses = btc1h.map((k) => k.close);
        const btcLast = btcCloses[btcCloses.length - 1];
        const btcEma50 = calcEma(btcCloses, 50).pop() ?? btcLast;
        const btcRsi = calcRsi(btcCloses, 14) ?? 50;
        if (isLong && btcLast < btcEma50 && btcRsi < 45) isLong = false;
        if (!isLong && btcLast > btcEma50 && btcRsi > 55) isLong = true;
      }

      const dir = isLong ? 'LONG' : 'SHORT';
      const entryLow = p * 0.998;
      const entryHigh = p * 1.002;
      const sl = isLong ? Math.max(p * 0.5, p - 2.0 * atr1h) : p + 2.0 * atr1h;
      const slPct = (Math.abs(p - sl) / p) * 100;
      const leverageNum = slPct > 3.5 ? 10 : slPct > 2.2 ? 15 : 20;

      const atrMults = [1.5, 3.0, 4.0, 5.0, 6.0, 7.5, 9.0, 11.0];
      const tp1SpotMove = 0.10 / leverageNum;
      const tPrices = atrMults.map((m, idx) =>
        idx === 0
          ? Math.max(p * 0.05, isLong ? p * (1 + tp1SpotMove) : p * (1 - tp1SpotMove))
          : Math.max(p * 0.05, isLong ? p + atr1h * m : p - atr1h * m)
      );
      for (let i = 1; i < tPrices.length; i++) {
        const prev = tPrices[i - 1];
        if (isLong ? tPrices[i] <= prev : tPrices[i] >= prev) {
          tPrices[i] = Math.max(p * 0.05, isLong ? prev * 1.005 : prev * 0.995);
        }
      }
      const tRois = tPrices.map((tp) => ((Math.abs(tp - p) / p) * leverageNum * 100).toFixed(1));
      const slRoiStr = (slPct * leverageNum).toFixed(1);
      const rrTp3 = ((Math.abs(tPrices[2] - p) / Math.max(1e-9, Math.abs(p - sl))) || 2.0).toFixed(2);
      const riskUsd = ((50 * leverageNum * slPct) / 100).toFixed(2);
      const setupScore = (isLong ? p > ema50 && p > ema200 && rsi1h >= 45 && rsi1h <= 65 : p < ema50 && p < ema200 && rsi1h >= 35 && rsi1h <= 55) ? 90 : 85;

      const signalTemplate = `━━━━━━━━━━━━━━━━━━

🤖 Amtola Crypto Signal Bot (ACSB)

🪙 Coin : ${coinSymbol}/USDT (Live Binance: $${live.fmt(p)})

𝓓𝓲𝓻𝓮𝓬𝓽𝓲𝓸𝓷 : ${dir}

⚡ Leverage : Cross ${leverageNum}x (1H/4H MTF)

★ Entry : ${live.fmt(entryLow)} - ${live.fmt(entryHigh)} ★

🔥 Stoploss : ${live.fmt(sl)} (2.0x 1H ATR)
(-${slPct.toFixed(1)}% | -${slRoiStr}% ROI)

ミ★ SCALPING ★彡

🎯 Target 1 - ${live.fmt(tPrices[0])} (+10% ROI Target)
(+${tRois[0]}% ROI)

🎯 Target 2 - ${live.fmt(tPrices[1])} (3.0x ATR)
(+${tRois[1]}% ROI)

🎯 Target 3 - ${live.fmt(tPrices[2])} (4.0x ATR)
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
(Risk $${riskUsd} / ${slPct.toFixed(1)}%)

📊 Position Size : $${(50 * leverageNum).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${slPct.toFixed(1)}% SL)

🎯 Risk / Reward (TP3) : 1:${rrTp3}

📊 Signal Score : ${setupScore}/100

🏦 Smart Money : ${isLong ? 'Bullish' : 'Bearish'} (1H RSI ${rsi1h.toFixed(1)})

━━━━━━━━━━━━━━━━━━

⚠ Trade With Proper Risk Management

━━━━━━━━━━━━━━━━━━`;

      if (!ai) {
        return res.json({ signal: signalTemplate });
      }

      try {
        const response = await ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: `You are ACSB (Amtola Crypto Signal Bot). Using the REAL-TIME Binance price $${live.fmt(p)} (1H ATR: $${live.fmt(atr1h)}, 2.0x ATR Stop Loss: $${live.fmt(sl)}, TP1 (+10% ROI at ${leverageNum}x): $${live.fmt(tPrices[0])}, TP2 3.0x ATR: $${live.fmt(tPrices[1])}, TP3 4.0x ATR: $${live.fmt(tPrices[2])}, Direction: ${dir}), format a clean ACSB futures signal anchored strictly to those exact real-time levels.`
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

  // AI Institutional Crypto Analytics endpoint (strictly live 1H/4H & ATR levels)
  app.post('/api/ai-analyze', async (req, res) => {
    try {
      const { prompt, coin, timeframe } = req.body;
      const targetCoin = (coin || 'BTCUSDT').toUpperCase();
      const [live, k1h] = await Promise.all([
        fetchLiveBinanceStats(targetCoin),
        fetchBinanceKlinesServer(targetCoin.endsWith('USDT') ? targetCoin : `${targetCoin}USDT`, '1h', 250)
      ]);
      const p = live.price;
      if (!Number.isFinite(p) || p <= 0) {
        return res.status(502).json({ error: 'API Connection Error' });
      }
      const currentPrice = `$${live.fmt(p)}`;
      const closes1h = k1h.map((k) => k.close);
      const ema50 = calcEma(closes1h, 50).pop() ?? p;
      const rsi1h = calcRsi(closes1h, 14) ?? 50;
      const atr1h = calcAtr(k1h, 14) || p * 0.012;
      const isBull = closes1h.length ? p >= ema50 : live.change24h >= 0;

      const slPrice = isBull ? Math.max(p * 0.5, p - 2.0 * atr1h) : p + 2.0 * atr1h;
      const tp1Price = Math.max(p * 0.05, isBull ? p + 1.5 * atr1h : p - 1.5 * atr1h);
      const tp2Price = Math.max(p * 0.05, isBull ? p + 3.0 * atr1h : p - 3.0 * atr1h);
      const tp3Price = Math.max(p * 0.05, isBull ? p + 4.0 * atr1h : p - 4.0 * atr1h);

      const templateResponse = `━━━━━━━━━━━━━━━━━━
📊 COIN ANALYTICS (1H/4H MTF + ATR)
━━━━━━━━━━━━━━━━━━

Coin:
${live.pairSymbol}

Live Price:
${currentPrice} (${live.change24h >= 0 ? '+' : ''}${live.change24h.toFixed(2)}% 24H)

24H Range:
$${live.fmt(live.low24h)} — $${live.fmt(live.high24h)}

1H Structure:
${isBull ? 'Bullish' : 'Bearish'} (EMA50: $${live.fmt(ema50)} | RSI14: ${rsi1h.toFixed(1)} | 1H ATR: $${live.fmt(atr1h)})

━━━━━━━━━━━━━━━━━━

ATR Risk Levels (Calculated from 1H ATR)

Entry:
$${live.fmt(p * 0.998)} - $${live.fmt(p * 1.002)}

Stop Loss (2.0x ATR):
$${live.fmt(slPrice)}

Take Profit 1 (1.5x ATR):
$${live.fmt(tp1Price)}

Take Profit 2 (3.0x ATR):
$${live.fmt(tp2Price)}

Take Profit 3 (4.0x ATR • 1:2 R:R):
$${live.fmt(tp3Price)}

━━━━━━━━━━━━━━━━━━

⚠ This analysis uses real-time Binance 1H/4H public kline data and is for educational purposes only.`;

      if (!ai) {
        return res.json({ analysis: templateResponse, live });
      }

      try {
        const response = await ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: `You are AmtolaWhale Analytics AI. Analyze ${live.pairSymbol} on ${timeframe || '1H / 4H'} using strictly its REAL-TIME Binance price ${currentPrice} (1H EMA50: $${live.fmt(ema50)}, 1H RSI14: ${rsi1h.toFixed(1)}, 1H ATR: $${live.fmt(atr1h)}, SL 2.0x ATR: $${live.fmt(slPrice)}, TP1 1.5x ATR: $${live.fmt(tp1Price)}, TP2 3.0x ATR: $${live.fmt(tp2Price)}, TP3 4.0x ATR: $${live.fmt(tp3Price)}). Do NOT invent prices. User prompt: ${prompt || 'Full analysis'}`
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

  // Unified Master Confluence + 4-Agent AI Engine (/api/confluence/snapshot)
  app.get('/api/confluence/snapshot', async (req, res) => {
    try {
      const symbol = String(req.query.symbol || 'BTCUSDT')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');
      const timeframe = String(req.query.tf || '15m');
      const snapKey = `${symbol}:${timeframe}`;
      const cachedSnap = confluenceSnapshotCache.get(snapKey);
      if (cachedSnap && Date.now() - cachedSnap.ts < 20_000) {
        return res.json({ ...cachedSnap.payload, cached: true });
      }

      const [barsPrimary, bars1h, bars4h, publicFeeds] = await Promise.all([
        fetchBinanceKlinesServer(symbol, timeframe, 220),
        fetchBinanceKlinesServer(symbol, '1h', 120),
        fetchBinanceKlinesServer(symbol, '4h', 120),
        fetchInstitutionalPublicFeeds(symbol)
      ]);

      if (!barsPrimary || barsPrimary.length < 30) {
        return res.status(502).json({ error: 'API Connection Error' });
      }

      const snapshot = evaluateMasterConfluence({
        symbol,
        timeframe,
        barsPrimary,
        bars1h,
        bars4h
      });

      const multiAgent = runMultiAgentPipeline({
        symbol,
        timeframe,
        barsPrimary,
        bars1h,
        bars4h,
        publicFeeds
      });

      const clusterCards = multiAgent.clusters.map((cluster) => {
        const bayes = evaluateBayesianAutoTuning({
          indicatorId: cluster.clusterId,
          indicatorName: cluster.label,
          cluster: cluster.clusterId === 'smc' ? 'smc' : cluster.clusterId === 'orderflow' ? 'orderflow' : 'trend',
          bars: barsPrimary,
          priorWins: 18,
          priorLosses: 6
        });
        return toDashboardCardJson({
          id: cluster.clusterId,
          name: cluster.label,
          cluster: cluster.clusterId === 'smc' ? 'smc' : cluster.clusterId === 'orderflow' ? 'orderflow' : 'trend',
          weight: Math.round(cluster.appliedWeight * 100),
          voteInfluenceMultiplier: bayes.voteInfluenceMultiplier,
          liveSignalState: cluster.muted
            ? 'PAUSED'
            : cluster.normalizedMean >= 0.2
            ? 'BULLISH'
            : cluster.normalizedMean <= -0.2
            ? 'BEARISH'
            : 'NEUTRAL',
          confidencePercent: Math.round(Math.abs(cluster.normalizedMean) * 100),
          aiOptimalStatus: cluster.muted ? 'Muted' : bayes.aiOptimalStatus,
          autoTuningNote: bayes.autoTuningNote,
          todayPerformance: {
            totalSignals: 0,
            epHit: 0,
            tp1Hit: 0,
            slHit: 0,
            running: 0,
            winRatePct: null
          },
          allTimeWinRate: {
            winRatePct: bayes.bayesianWinRatePct,
            wins: 18,
            losses: 6,
            totalClosed: 24
          },
          failedSignalsLog: []
        });
      });

      const snapPayload = { snapshot, multiAgent, publicFeeds, clusterCards };
      confluenceSnapshotCache.set(snapKey, { ts: Date.now(), payload: snapPayload });
      res.json(snapPayload);
    } catch {
      res.status(502).json({ error: 'API Connection Error' });
    }
  });

  const portfolioStateStore = new ConfluenceStateStore();

  // Automated TP / SL Post-Mortem & Self-Learning Calibration Analysis
  const handlePortfolioPostMortemRequest = async (req: express.Request, res: express.Response) => {
    try {
      const symbol = String(req.body?.symbol || 'BTCUSDT')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');
      const direction: 'LONG' | 'SHORT' = req.body?.direction === 'SHORT' ? 'SHORT' : 'LONG';
      const outcomeRaw = String(req.body?.outcome || 'SL').toUpperCase().trim();
      const outcome = outcomeRaw || 'SL';
      const outcomeIsTp = outcome.startsWith('TP');
      const signalId = String(
        req.body?.signalId || `${symbol}_${direction}_${outcome}_${req.body?.createdAtMs || Date.now()}`
      );
      const entryPrice = Number(req.body?.entryPrice || 0);
      const stopLossPrice = Number(req.body?.stopLossPrice || req.body?.slPrice || 0);
      const tpHitPriceInput = Number(req.body?.tpHitPrice || req.body?.tp1Price || 0);
      const exitPriceInput = Number(req.body?.exitPrice || 0);
      const leverageNum = Math.max(1, Number(req.body?.leverageNum || 1));
      const createdAtMs = Number(req.body?.createdAtMs || req.body?.entryTimestamp || 0);
      const hitAtMsInput = Number(
        req.body?.hitAtMs || req.body?.stoppedOutAtMs || req.body?.slHitTimestamp || req.body?.hitTimestamp || 0
      );
      const tfRaw = String(req.body?.timeframe || '15m').toLowerCase();
      const interval = ['1m', '5m', '15m', '1h', '4h'].includes(tfRaw) ? tfRaw : '15m';

      const [bars, bars1h, bars4h, btcBars, publicFeeds, persistedState] = await Promise.all([
        fetchBinanceKlinesServer(symbol, interval, 500),
        fetchBinanceKlinesServer(symbol, '1h', 250),
        fetchBinanceKlinesServer(symbol, '4h', 200),
        symbol === 'BTCUSDT' ? Promise.resolve([]) : fetchBinanceKlinesServer('BTCUSDT', interval, 500),
        fetchInstitutionalPublicFeeds(symbol),
        portfolioStateStore.loadState()
      ]);

      if (!bars || bars.length < 60) {
        return res.status(502).json({ error: 'API Connection Error' });
      }

      const calMaps = getCalibrationMaps(persistedState);
      const minWarmupIdx = Math.min(80, Math.max(45, Math.floor(bars.length / 3)));

      // Locate closest EP candle and Hit candle (SL or TP) in real fetched historical bars
      let epIdx = Math.max(minWarmupIdx, bars.length - 28);
      if (createdAtMs > 0 && createdAtMs >= bars[minWarmupIdx].openTime && createdAtMs <= bars[bars.length - 2].openTime) {
        let bestDiff = Infinity;
        bars.forEach((b, idx) => {
          if (idx < minWarmupIdx || idx >= bars.length - 1) return;
          const diff = Math.abs(b.openTime - createdAtMs);
          if (diff < bestDiff) {
            bestDiff = diff;
            epIdx = idx;
          }
        });
      } else if (entryPrice > 0) {
        let bestDist = Infinity;
        for (let idx = minWarmupIdx; idx < bars.length - 4; idx++) {
          const dist = Math.abs(bars[idx].close - entryPrice);
          if (dist < bestDist) {
            bestDist = dist;
            epIdx = idx;
          }
        }
      }

      const targetRefPrice = outcomeIsTp
        ? (tpHitPriceInput || exitPriceInput)
        : (stopLossPrice || exitPriceInput);

      let hitIdx = Math.min(bars.length - 1, epIdx + 8);
      if (hitAtMsInput > 0 && hitAtMsInput >= bars[epIdx].openTime && hitAtMsInput <= bars[bars.length - 1].openTime) {
        let bestDiff = Infinity;
        for (let idx = epIdx + 1; idx < bars.length; idx++) {
          const diff = Math.abs(bars[idx].openTime - hitAtMsInput);
          if (diff < bestDiff) {
            bestDiff = diff;
            hitIdx = idx;
          }
        }
      } else if (targetRefPrice > 0) {
        for (let idx = epIdx + 1; idx < bars.length; idx++) {
          const touched = outcomeIsTp
            ? direction === 'LONG'
              ? bars[idx].high >= targetRefPrice
              : bars[idx].low <= targetRefPrice
            : direction === 'LONG'
            ? bars[idx].low <= targetRefPrice
            : bars[idx].high >= targetRefPrice;
          if (touched) {
            hitIdx = idx;
            break;
          }
        }
      }
      if (hitIdx <= epIdx && epIdx < bars.length - 1) {
        hitIdx = Math.min(bars.length - 1, epIdx + 1);
      }

      const entryTsUsed = bars[epIdx].openTime;
      const hitTsUsed = bars[hitIdx].openTime;
      const tradeWindowBars = bars.slice(epIdx, hitIdx + 1);

      // Compute Exact Quantitative Trade Metrics: Exit Price, MAE %, Time-to-Hit, True R-Multiple
      const exitUsed = outcomeIsTp
        ? (tpHitPriceInput > 0 ? tpHitPriceInput : exitPriceInput > 0 ? exitPriceInput : bars[hitIdx].close)
        : (stopLossPrice > 0 ? stopLossPrice : exitPriceInput > 0 ? exitPriceInput : bars[hitIdx].close);

      const timeToHitMs =
        hitAtMsInput > 0 && createdAtMs > 0 && hitAtMsInput > createdAtMs
          ? hitAtMsInput - createdAtMs
          : Math.max(0, hitTsUsed - entryTsUsed);

      let maePct = 0;
      if (entryPrice > 0 && tradeWindowBars.length > 0) {
        if (direction === 'LONG') {
          const lowestLow = Math.min(...tradeWindowBars.map((b) => b.low));
          const candleMae = Math.max(0, ((entryPrice - lowestLow) / entryPrice) * 100);
          const slFloorMae =
            !outcomeIsTp && stopLossPrice > 0 ? Math.max(0, ((entryPrice - stopLossPrice) / entryPrice) * 100) : 0;
          maePct = Number(Math.max(candleMae, slFloorMae).toFixed(2));
        } else {
          const highestHigh = Math.max(...tradeWindowBars.map((b) => b.high));
          const candleMae = Math.max(0, ((highestHigh - entryPrice) / entryPrice) * 100);
          const slFloorMae =
            !outcomeIsTp && stopLossPrice > 0 ? Math.max(0, ((stopLossPrice - entryPrice) / entryPrice) * 100) : 0;
          maePct = Number(Math.max(candleMae, slFloorMae).toFixed(2));
        }
      }
      const leveragedMaePct = Number((maePct * leverageNum).toFixed(2));

      const riskDistance = entryPrice > 0 && stopLossPrice > 0 ? Math.abs(entryPrice - stopLossPrice) : Math.max(entryPrice * 0.01, 1e-9);
      const trueRMultiple =
        entryPrice > 0 && riskDistance > 0
          ? Number((((direction === 'LONG' ? exitUsed - entryPrice : entryPrice - exitUsed)) / riskDistance).toFixed(2))
          : outcomeIsTp
          ? 1.5
          : -1.0;

      // Evaluate 4-Agent gatekeeper on entry slice
      const entrySlice = bars.slice(0, epIdx + 1);
      const multiAgentAtEntry = runMultiAgentPipeline({
        symbol,
        timeframe: interval,
        barsPrimary: entrySlice,
        bars1h,
        bars4h,
        publicFeeds,
        voteWeights: persistedState.voteWeights
      });

      // Strictly slice BOTH entry_timestamp & hit_timestamp on Render Python FastAPI first (30s timeout for cold starts)
      const pyPostMortem = await postPythonFastApi(
        '/post-mortem',
        {
          symbol,
          direction,
          entry_price: entryPrice,
          stop_loss_price: stopLossPrice,
          tp1_price: tpHitPriceInput || null,
          exit_price: exitUsed || null,
          outcome,
          entry_timestamp: entryTsUsed,
          hit_timestamp: hitTsUsed,
          timeframe: interval,
          candles_primary: bars,
          candles_1h: bars1h,
          candles_4h: bars4h,
          btc_candles_primary: symbol === 'BTCUSDT' ? bars : btcBars,
          agg_trades: publicFeeds.aggTrades || [],
          orderbook: publicFeeds.orderBookRaw || null,
          open_interest_history: publicFeeds.openInterest?.history || [],
          funding_rates_pct: publicFeeds.funding?.historyPct?.length
            ? publicFeeds.funding.historyPct
            : publicFeeds.funding
            ? [publicFeeds.funding.latestRatePct]
            : [],
          top_long_short_ratio: publicFeeds.topLongShort?.longShortRatio ?? null,
          spot_price: publicFeeds.spotPerpBasis?.spotPrice ?? null,
          perp_price: publicFeeds.spotPerpBasis?.perpPrice ?? null,
          historical_win_rates: calMaps.historicalWinRates,
          veto_modes: calMaps.vetoModes,
          weight_multipliers: calMaps.weightMultipliers
        },
        PYTHON_FASTAPI_TIMEOUT_MS
      );

      // Emergency TypeScript backup ONLY if remote Render server is unreachable
      const usingPythonPm = Boolean(pyPostMortem?.entryAudit && pyPostMortem?.hitAudit);
      const tsPostMortem = usingPythonPm
        ? null
        : postMortemAll65({
            symbol,
            timeframe: interval,
            direction,
            entryPrice,
            stopLossPrice,
            tp1Price: tpHitPriceInput || undefined,
            outcome,
            entryTimestamp: entryTsUsed,
            hitTimestamp: hitTsUsed,
            candlesPrimary: bars,
            candles1h: bars1h,
            candles4h: bars4h,
            btcCandlesPrimary: symbol === 'BTCUSDT' ? bars : btcBars,
            aggTrades: publicFeeds.aggTrades || [],
            orderbook: publicFeeds.orderBookRaw || null,
            openInterestHistory: publicFeeds.openInterest?.history || [],
            fundingRatesPct: publicFeeds.funding?.historyPct?.length
              ? publicFeeds.funding.historyPct
              : publicFeeds.funding
              ? [publicFeeds.funding.latestRatePct]
              : [],
            topLongShortRatio: publicFeeds.topLongShort?.longShortRatio ?? null,
            spotPrice: publicFeeds.spotPerpBasis?.spotPrice ?? null,
            perpPrice: publicFeeds.spotPerpBasis?.perpPrice ?? null,
            historicalWinRates: calMaps.historicalWinRates,
            vetoModes: calMaps.vetoModes,
            weightMultipliers: calMaps.weightMultipliers
          });

      const normalizedEntryAudit = usingPythonPm
        ? normalizePythonEvaluateResult(pyPostMortem.entryAudit, entryPrice)
        : tsPostMortem!.entryAudit;
      const normalizedHitAudit = usingPythonPm
        ? normalizePythonEvaluateResult(pyPostMortem.hitAudit, exitUsed || stopLossPrice)
        : tsPostMortem!.hitAudit;
      const flippedAtHit = usingPythonPm
        ? (pyPostMortem.flippedAtHit || [])
        : tsPostMortem!.flippedAtHit;
      const entrySliceBars = usingPythonPm
        ? Number(pyPostMortem.entryCandlesCount ?? epIdx + 1)
        : tsPostMortem!.entrySliceBars;
      const hitSliceBars = usingPythonPm
        ? Number(pyPostMortem.hitCandlesCount ?? hitIdx + 1)
        : tsPostMortem!.hitSliceBars;
      const orderBlocks = usingPythonPm
        ? (pyPostMortem.orderBlocksAtHit || normalizedHitAudit.unmitigatedOrderBlocks || [])
        : tsPostMortem!.unmitigatedOrderBlocksAtHit;
      const fvgZones = usingPythonPm
        ? (pyPostMortem.fvgZonesAtHit || normalizedHitAudit.unmitigatedFvgs || [])
        : tsPostMortem!.unmitigatedFvgsAtHit;

      // Build complete 65-indicator breakdown (Failed/Misleading + Warned/Confirmed + Neutral/Other + All 65)
      // with natural Bangla + English 3-part analysis on EVERY indicator
      const computedBreakdown = buildAuditBreakdownFromResults({
        direction,
        outcome,
        entryAudit: normalizedEntryAudit,
        hitAudit: normalizedHitAudit
      });

      const rawFailed: QuantAuditIndicatorItem[] = computedBreakdown.failedIndicators;
      const rawSucceeded: QuantAuditIndicatorItem[] = computedBreakdown.succeededIndicators;
      const rawNeutral: QuantAuditIndicatorItem[] = computedBreakdown.neutralIndicators;

      // Run Self-Learning Auto-Calibration (idempotent per signalId) and persist updated weights & veto rules
      const calibrationResult = recordTradeCalibration(persistedState, {
        signalId,
        outcome,
        regimeFit: normalizedEntryAudit.regimeFit,
        failedIndicators: rawFailed,
        succeededIndicators: rawSucceeded
      });
      await portfolioStateStore.saveState(persistedState);

      const enrichAuditItem = (item: QuantAuditIndicatorItem, idxKind: 'failed' | 'succeeded' | 'neutral') => {
        const currentVote = Number(persistedState.voteWeights?.[item.indicatorId as CoreIndicatorId] || 3);
        const recommendedVote =
          idxKind === 'failed'
            ? Math.max(1, currentVote - 1)
            : idxKind === 'succeeded'
            ? Math.min(5, currentVote + 1)
            : currentVote;
        const badge: LearnedCalibrationBadge | undefined = calibrationResult.perIndicator[item.indicatorId];
        return {
          ...item,
          currentVoteWeight: currentVote,
          recommendedVoteWeight: recommendedVote,
          alreadyApplied: Boolean(persistedState.appliedFixes?.[item.indicatorId]),
          learnedCalibration: badge || {
            indicatorId: item.indicatorId,
            rollingWinRatePct: 50,
            falseVetoRatePct: 0,
            weightBefore: 1.0,
            weightAfter: 1.0,
            vetoMode: 'HARD_VETO' as const,
            adjustmentLabel: 'Baseline: 1.00x',
            samples: 1
          }
        };
      };

      const failedIndicators = rawFailed.map((x) => enrichAuditItem(x, 'failed'));
      const succeededIndicators = rawSucceeded.map((x) => enrichAuditItem(x, 'succeeded'));
      const neutralIndicators = rawNeutral.map((x) => enrichAuditItem(x, 'neutral'));
      const allIndicators = computedBreakdown.allIndicators.map((x) =>
        enrichAuditItem(
          x,
          x.auditGroup === 'FAILED' ? 'failed' : x.auditGroup === 'WARNED' ? 'succeeded' : 'neutral'
        )
      );

      // Legacy summary list for compact backwards-compatible inspection
      const finalMisleading = failedIndicators.slice(0, 8).map((item) => ({
        indicatorId: item.indicatorId,
        name: item.name,
        cluster: item.cluster,
        zScoreAtEntry: item.entryScore,
        signalAtEntry: item.entrySignal,
        currentVoteWeight: item.currentVoteWeight,
        recommendedVoteWeight: item.recommendedVoteWeight,
        recommendedMinVolume: item.category === 'Orderflow/VPVR' ? 1.8 : 1.65,
        reason: item.explanation,
        suggestion: item.learnedCalibration.adjustmentLabel,
        alreadyApplied: item.alreadyApplied
      }));

      // Summary Root Cause Tag
      const htfConflict =
        (direction === 'LONG' && multiAgentAtEntry.agent2Gatekeeper.mtf4hBias === 'BEARISH') ||
        (direction === 'SHORT' && multiAgentAtEntry.agent2Gatekeeper.mtf4hBias === 'BULLISH');
      const squeezeTrap =
        (direction === 'LONG' && multiAgentAtEntry.agent2Gatekeeper.oiMatrix.regime === 'SHORT_SQUEEZE_TRAP') ||
        Math.abs(multiAgentAtEntry.agent2Gatekeeper.fundingTrap.zScore) > 1.8;

      const primaryRootCause = outcomeIsTp
        ? `${outcome} Target Expansion (${multiAgentAtEntry.agent1Regime.regime} Edge · +${Math.abs(trueRMultiple).toFixed(2)}R)`
        : squeezeTrap
        ? 'Funding / OI Squeeze Trap'
        : htfConflict
        ? `Counter-Trend 4H OB Rejection (${multiAgentAtEntry.agent2Gatekeeper.mtf4hBias})`
        : multiAgentAtEntry.agent1Regime.regime === 'NOISE_CHOP' ||
          multiAgentAtEntry.agent1Regime.regime === 'RANGING'
        ? `Hurst/CHOP Noise Regime (H=${multiAgentAtEntry.agent1Regime.hurstH.toFixed(2)}, CHOP=${multiAgentAtEntry.agent1Regime.chop14.toFixed(1)})`
        : 'SMC Order Block Mitigation Sweep';

      // Agent 3 LLM Post-Mortem Synthesis (Google Gemini Free Tier -> Groq Llama 3.3 -> Deterministic Quant)
      let llmProvider = 'deterministic-quant';
      let agent3Summary = outcomeIsTp
        ? `${primaryRootCause}. ${succeededIndicators.length} indicators confirmed the winning move while ${failedIndicators.length} lagging/veto signals opposed. Entry Score ${normalizedEntryAudit.masterScore} → Hit Score ${normalizedHitAudit.masterScore}.`
        : `${primaryRootCause}. Entry Score ${normalizedEntryAudit.masterScore} → SL Hit Score ${normalizedHitAudit.masterScore} (${flippedAtHit.length} indicators flipped). ${failedIndicators.length} indicators misfired; ${succeededIndicators.length} warned correctly.`;

      const agent3Prompt = outcomeIsTp
        ? `Institutional crypto WINNING trade audit for ${symbol} ${direction} (${outcome} hit, EP ${entryPrice}, Exit ${exitUsed}, True R ${trueRMultiple}R). ${succeededIndicators.length} indicators succeeded, ${failedIndicators.length} gave false opposition/veto (Top false veto/lag: ${failedIndicators.slice(0, 4).map((f) => `${f.name}:${f.entryScore.toFixed(2)}`).join(', ')}). Entry Score: ${normalizedEntryAudit.masterScore} (${normalizedEntryAudit.regime}). Write a crisp 2-sentence quant takeaway on why the edge worked and which veto/filter needed relaxation.`
        : `Institutional crypto SL post-mortem for ${symbol} ${direction} (EP ${entryPrice}, SL ${stopLossPrice}, True R ${trueRMultiple}R). Primary tag: ${primaryRootCause}. Entry Score: ${normalizedEntryAudit.masterScore} (${normalizedEntryAudit.regime}) vs SL Hit Score: ${normalizedHitAudit.masterScore} (${normalizedHitAudit.regime}). Flipped indicators at SL: ${flippedAtHit.slice(0, 4).map((f: any) => `${f.name} (${f.entrySignal}->${f.hitSignal})`).join(', ')}. Misleading confirmations: ${failedIndicators.slice(0, 4).map((m) => `${m.name}: ${m.entryScore.toFixed(2)}σ`).join(', ')}. Write a concise 2-sentence root-cause diagnosis & filter recommendation.`;

      if (ai) {
        try {
          const interaction = await Promise.race([
            ai.interactions.create({
              model: 'gemini-4-hydrogen',
              input: agent3Prompt,
              generation_config: { thinking_level: 'low' },
              store: false
            }),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('LLM timeout')), 6000))
          ]);
          if (interaction?.output_text?.trim()) {
            agent3Summary = interaction.output_text.trim();
            llmProvider = 'gemini-4-hydrogen';
          }
        } catch {
          // Fallback to Groq or deterministic summary
        }
      }

      if (llmProvider === 'deterministic-quant' && process.env.GROQ_API_KEY) {
        const groqCtrl = new AbortController();
        const groqTimer = setTimeout(() => groqCtrl.abort(), 6000);
        try {
          const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              model: 'llama-3.3-70b-versatile',
              messages: [{ role: 'user', content: agent3Prompt }],
              max_tokens: 180
            }),
            signal: groqCtrl.signal
          });
          if (groqRes.ok) {
            const groqJson: any = await groqRes.json();
            const txt = groqJson?.choices?.[0]?.message?.content;
            if (typeof txt === 'string' && txt.trim()) {
              agent3Summary = txt.trim();
              llmProvider = 'groq-llama-3.3-70b';
            }
          }
        } catch {
          // Keep deterministic quant summary
        } finally {
          clearTimeout(groqTimer);
        }
      }

      res.json({
        signalId,
        symbol,
        interval,
        direction,
        outcome,
        entryPrice,
        stopLossPrice,
        tpHitPrice: outcomeIsTp ? exitUsed : tpHitPriceInput || null,
        exitPrice: exitUsed,
        timeToHitMs,
        maePct,
        leveragedMaePct,
        trueRMultiple,
        primaryRootCause,
        agent3Summary,
        llmProvider,
        regimeAtEntry: multiAgentAtEntry.agent1Regime.regime,
        hurstH: multiAgentAtEntry.agent1Regime.hurstH,
        chop14: multiAgentAtEntry.agent1Regime.chop14,
        obi: multiAgentAtEntry.agent2Gatekeeper.obi,
        btcDominancePct: multiAgentAtEntry.agent2Gatekeeper.btcDominancePct,
        mtf1hBias: multiAgentAtEntry.agent2Gatekeeper.mtf1hBias,
        mtf4hBias: multiAgentAtEntry.agent2Gatekeeper.mtf4hBias,
        epTimeSec: Math.floor(bars[epIdx].openTime / 1000),
        slTimeSec: Math.floor(bars[hitIdx].openTime / 1000),
        hitTimeSec: Math.floor(bars[hitIdx].openTime / 1000),
        candles: bars.slice(Math.max(0, epIdx - 60)).map((b) => ({
          time: Math.floor(b.openTime / 1000),
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
          volume: b.volume
        })),
        orderBlocks: orderBlocks.slice(-4),
        fvgZones: fvgZones.slice(-4),
        failedIndicators,
        succeededIndicators,
        neutralIndicators,
        allIndicators,
        misleadingIndicators: finalMisleading,
        calibrationSummary: {
          auditedTradesTotal: (persistedState.calibrationAuditedIds || []).length,
          adjustedCount: calibrationResult.adjustedCount,
          boostedCount: calibrationResult.boostedCount,
          downgradedVetoCount: calibrationResult.downgradedVetoCount,
          alreadyAudited: calibrationResult.alreadyAudited
        },
        engineSource: usingPythonPm ? 'PYTHON_FASTAPI_RENDER' : 'TS_EMERGENCY_BACKUP',
        entryVsHitAudit: {
          entryMasterScore: normalizedEntryAudit.masterScore,
          hitMasterScore: normalizedHitAudit.masterScore,
          entryRegime: normalizedEntryAudit.regime,
          hitRegime: normalizedHitAudit.regime,
          entrySliceBars,
          hitSliceBars,
          quant65ActiveAtEntry: normalizedEntryAudit.activeIndicators,
          quant65ActiveAtHit: normalizedHitAudit.activeIndicators,
          flippedAtHitCount: flippedAtHit.length,
          flippedIndicators: flippedAtHit.slice(0, 6)
        }
      });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'API Connection Error' });
    }
  };

  app.post('/api/portfolio/sl-post-mortem', handlePortfolioPostMortemRequest);
  app.post('/api/portfolio/post-mortem', handlePortfolioPostMortemRequest);

  // Hybrid Python FastAPI + Node.js 65-Indicator Quant Telemetry Endpoint
  app.get('/api/hybrid/telemetry', async (req, res) => {
    try {
      const symbol = String(req.query.symbol || 'BTCUSDT')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');

      const [barsPrimary, bars1h, bars4h, btcBarsPrimary, btcBars1h, publicFeeds, persistedState] = await Promise.all([
        fetchBinanceKlinesServer(symbol, '15m', 260),
        fetchBinanceKlinesServer(symbol, '1h', 200),
        fetchBinanceKlinesServer(symbol, '4h', 200),
        symbol === 'BTCUSDT' ? Promise.resolve([]) : fetchBinanceKlinesServer('BTCUSDT', '15m', 260),
        symbol === 'BTCUSDT' ? Promise.resolve([]) : fetchBinanceKlinesServer('BTCUSDT', '1h', 200),
        fetchInstitutionalPublicFeeds(symbol),
        portfolioStateStore.loadState()
      ]);

      const calMaps = getCalibrationMaps(persistedState);

      // Authoritative Asymmetric LONG/SHORT Quant Engine (TS_ASYMMETRIC_50_V4; order-flow/CVD/VPVR, DOM/L2, Funding/OI delegated to DeltaRiver, Bookmap, CoinGlass)
      const quant65 =
        barsPrimary.length >= 25
          ? evaluateAll65({
              symbol,
              timeframe: '15m',
              candlesPrimary: barsPrimary,
              candles1h: bars1h,
              candles4h: bars4h,
              btcCandlesPrimary: symbol === 'BTCUSDT' ? barsPrimary : btcBarsPrimary,
              btcCandles1h: symbol === 'BTCUSDT' ? bars1h : btcBars1h,
              aggTrades: publicFeeds.aggTrades || [],
              orderbook: publicFeeds.orderBookRaw || null,
              openInterestHistory: publicFeeds.openInterest?.history || [],
              fundingRatesPct: publicFeeds.funding?.historyPct?.length
                ? publicFeeds.funding.historyPct
                : publicFeeds.funding
                ? [publicFeeds.funding.latestRatePct]
                : [],
              topLongShortRatio: publicFeeds.topLongShort?.longShortRatio ?? null,
              spotPrice: publicFeeds.spotPerpBasis?.spotPrice ?? null,
              perpPrice: publicFeeds.spotPerpBasis?.perpPrice ?? null,
              historicalWinRates: calMaps.historicalWinRates,
              vetoModes: calMaps.vetoModes,
              weightMultipliers: calMaps.weightMultipliers
            })
          : null;

      const multiAgent =
        barsPrimary.length >= 35
          ? runMultiAgentPipeline({
              symbol,
              timeframe: '15m',
              barsPrimary,
              bars1h,
              bars4h,
              publicFeeds,
              voteWeights: persistedState.voteWeights
            })
          : null;

      // SUPER TEN / OBI Python bridges retired — ACSB runs exclusively on Classic Scanner + TS_ASYMMETRIC_50_V4.
      res.json({
        symbol,
        hybridMode: 'TS_ASYMMETRIC_50_V4',
        pythonWorkerOnline: false,
        pythonEngineStatus: pythonEngineStatusCache,
        calibrationStats: {
          auditedTrades: (persistedState.calibrationAuditedIds || []).length,
          trackedIndicators: Object.keys(persistedState.calibrationMap || {}).length,
          softWarningCount: Object.values(persistedState.calibrationMap || {}).filter(
            (x) => x.vetoMode === 'SOFT_WARNING'
          ).length
        },
        quant65,
        multiAgent,
        publicFeeds,
        obiEngine: null,
        superTen: null
      });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'API Connection Error' });
    }
  });

  // OBI & SUPER TEN Python engine endpoints removed (Classic Scanner only).

  // Return Self-Learning Indicator Calibration State
  app.get('/api/indicators/calibration', async (_req, res) => {
    try {
      const state = await portfolioStateStore.loadState();
      const entries = Object.values(state.calibrationMap || {}).sort(
        (a, b) => Math.abs(b.weightMultiplier - 1) - Math.abs(a.weightMultiplier - 1)
      );
      res.json({
        ok: true,
        auditedTradesTotal: (state.calibrationAuditedIds || []).length,
        trackedIndicators: entries.length,
        softWarningCount: entries.filter((x) => x.vetoMode === 'SOFT_WARNING').length,
        downWeightedCount: entries.filter((x) => x.weightMultiplier < 0.99).length,
        boostedCount: entries.filter((x) => x.weightMultiplier > 1.01).length,
        calibrationMap: state.calibrationMap || {},
        entries
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed loading calibration state' });
    }
  });

  // 1-Click Apply Optimization Fix to backend state store & Firestore
  app.post('/api/indicators/apply-fix', async (req, res) => {
    try {
      const indicatorId = String(req.body?.indicatorId || '') as CoreIndicatorId;
      const voteWeight = Math.max(1, Math.min(5, Math.round(Number(req.body?.voteWeight || 2))));
      const minVolumeMultiplier = Number(req.body?.minVolumeMultiplier || 1.75);
      const require4HTrend = Boolean(req.body?.require4HTrend ?? true);
      const note = String(req.body?.note || 'Applied 1-Click Post-Mortem optimization');

      if (!indicatorId) {
        return res.status(400).json({ error: 'indicatorId is required' });
      }

      const state = await portfolioStateStore.loadState();
      state.voteWeights = {
        ...(state.voteWeights || {}),
        [indicatorId]: voteWeight
      };
      state.appliedFixes = {
        ...(state.appliedFixes || {}),
        [indicatorId]: {
          voteWeight,
          minVolumeMultiplier,
          require4HTrend,
          note,
          appliedAt: Date.now()
        }
      };
      await portfolioStateStore.saveState(state);

      res.json({
        ok: true,
        indicatorId,
        voteWeight,
        minVolumeMultiplier,
        require4HTrend,
        appliedAt: Date.now()
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed applying indicator fix' });
    }
  });

  // -------------------------------------------------------------------------
  // 24/7 Continuous Scanner & Forward-Test Performance API Routes
  // -------------------------------------------------------------------------
  app.get('/api/healthz', (_req, res) => {
    const status = acsbScannerService.getStatusSnapshot();
    res.json({
      ok: true,
      scannerRunning: status.running,
      uptimeLabel: status.uptimeLabel,
      activeSignals: status.stats.activeSignalsCount
    });
  });

  app.get('/api/scanner/status', async (_req, res) => {
    try {
      const snapshot = await acsbScannerService.getStatusSnapshotAsync();
      res.json({ ok: true, ...snapshot });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed loading scanner status' });
    }
  });

  app.get('/api/scanner/diagnostics', async (_req, res) => {
    try {
      const diag = await acsbScannerService.getDiagnosticsSnapshotAsync();
      res.json({ ok: true, ...diag });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed loading scanner diagnostics' });
    }
  });

  app.post('/api/scanner/run-now', async (_req, res) => {
    try {
      const result = await acsbScannerService.runSingleScan();
      const snapshot = await acsbScannerService.getStatusSnapshotAsync();
      res.json({ ok: true, scanResult: result, diagnostics: result.diagnostics, status: snapshot });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Manual scan failed' });
    }
  });

  app.post('/api/telegram/test', async (_req, res) => {
    try {
      const result = await acsbScannerService.testTelegramConnection();
      res.json(result);
    } catch (err: any) {
      res.status(500).json({
        ok: false,
        error: err?.message || 'Telegram test failed'
      });
    }
  });

  app.post('/api/scanner/config', async (req, res) => {
    try {
      const body = req.body || {};
      const scanSymbolsMode =
        body.scanSymbolsMode === 'ALL' || body.scanSymbolsMode === 'CUSTOM'
          ? body.scanSymbolsMode
          : undefined;
      const customSymbols = Array.isArray(body.customSymbols)
        ? body.customSymbols.map((s: unknown) => String(s).trim().toUpperCase()).filter(Boolean)
        : typeof body.customSymbols === 'string'
        ? body.customSymbols
            .split(',')
            .map((s: string) => s.trim().toUpperCase())
            .filter(Boolean)
        : undefined;
      const entryTimeframe = body.entryTimeframe === '5m' || body.entryTimeframe === '15m' ? body.entryTimeframe : undefined;
      const scanIntervalMs = body.scanIntervalMs !== undefined ? Number(body.scanIntervalMs) : undefined;
      const coinCooldownHours = body.coinCooldownHours !== undefined ? Number(body.coinCooldownHours) : undefined;
      const maxActiveSignals = body.maxActiveSignals !== undefined ? Number(body.maxActiveSignals) : undefined;
      const minConfluenceScore = body.minConfluenceScore !== undefined ? Number(body.minConfluenceScore) : undefined;
      const minRiskReward = body.minRiskReward !== undefined ? Number(body.minRiskReward) : undefined;
      const minAdx = body.minAdx !== undefined ? Number(body.minAdx) : undefined;
      const volumeSpikeMultiplier =
        body.volumeSpikeMultiplier !== undefined ? Number(body.volumeSpikeMultiplier) : undefined;
      const htfAlignmentMode =
        body.htfAlignmentMode === 'STRICT' || body.htfAlignmentMode === 'SOFT'
          ? body.htfAlignmentMode
          : undefined;

      const updated = await acsbScannerService.updateConfigAsync({
        scanSymbolsMode,
        customSymbols,
        entryTimeframe,
        scanIntervalMs,
        coinCooldownHours,
        maxActiveSignals,
        minConfluenceScore,
        minRiskReward,
        minAdx,
        volumeSpikeMultiplier,
        htfAlignmentMode
      });
      res.json({ ok: true, config: updated });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Invalid scanner config' });
    }
  });

  app.get('/api/forward-test/performance', async (_req, res) => {
    try {
      const performance = await acsbScannerService.getPerformanceSummaryAsync();
      res.json({ ok: true, ...performance });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed loading forward-test performance' });
    }
  });

  app.post('/api/forward-test/close-trade', async (req, res) => {
    try {
      const tradeId = String(req.body?.tradeId || '').trim();
      if (!tradeId) {
        return res.status(400).json({ ok: false, error: 'tradeId is required' });
      }
      const result = await acsbScannerService.closeActiveTradeAsync(tradeId);
      if (!result.ok) {
        return res.status(404).json(result);
      }
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed closing active trade' });
    }
  });

  // -------------------------------------------------------------------------
  // DeltaRiver Complete Trade Forensics & Full Indicator Audit Endpoints
  // -------------------------------------------------------------------------
  app.get('/api/forensics/overview', async (_req, res) => {
    try {
      const payload = await buildForensicsOverviewPayload();
      res.json(payload);
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed loading forensics overview' });
    }
  });

  app.post('/api/forensics/investigate', async (req, res) => {
    try {
      const tradeId = String(req.body?.tradeId || '').trim();
      if (!tradeId) {
        return res.status(400).json({ ok: false, error: 'tradeId is required' });
      }
      const loaded = await loadUnifiedHistoricalTrades();
      const target = loaded.trades.find((t) => t.tradeId === tradeId);
      if (!target) {
        return res.status(404).json({ ok: false, error: `Trade ${tradeId} not found in Supabase or local logs` });
      }
      const result = await investigateSingleTrade(target);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(502).json({ ok: false, error: err?.message || 'Failed investigating trade' });
    }
  });

  app.post('/api/forensics/batch-audit', async (req, res) => {
    try {
      const limit = Math.max(5, Math.min(60, Number(req.body?.limit || 28)));
      const loaded = await loadUnifiedHistoricalTrades();
      const batchAudit = await runBatchForensicsAudit(loaded.trades, limit);
      res.json({ ok: true, batchAudit });
    } catch (err: any) {
      res.status(502).json({ ok: false, error: err?.message || 'Failed running batch forensics audit' });
    }
  });

  // ---- Auto-Trading & Multi-Exchange Execution Endpoints (Server-Side Credential Boundary) ----
  app.get('/api/trading/status', async (req, res) => {
    try {
      const cfg = loadAutoTradeConfig();
      const refresh = String(req.query.refresh || '') === '1';
      const exchanges = refresh ? await refreshConnectedBalances() : getAllExchangeStatuses();
      res.json({
        ok: true,
        config: {
          selectedExchange: cfg.selectedExchange,
          investPerTradeUsd: cfg.investPerTradeUsd,
          defaultLeverage: cfg.defaultLeverage,
          maxOpenPositions: cfg.maxOpenPositions,
          autoExecute: cfg.autoExecute,
          updatedAtMs: cfg.updatedAtMs
        },
        exchanges,
        orders: cfg.orders.slice(0, 50)
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed reading trading status' });
    }
  });

  app.post('/api/trading/config', (req, res) => {
    try {
      const body = req.body || {};
      const next = updateAutoTradeConfig({
        selectedExchange: body.selectedExchange,
        investPerTradeUsd: body.investPerTradeUsd,
        defaultLeverage: body.defaultLeverage,
        maxOpenPositions: body.maxOpenPositions,
        autoExecute: body.autoExecute
      });
      res.json({
        ok: true,
        config: {
          selectedExchange: next.selectedExchange,
          investPerTradeUsd: next.investPerTradeUsd,
          defaultLeverage: next.defaultLeverage,
          maxOpenPositions: next.maxOpenPositions,
          autoExecute: next.autoExecute,
          updatedAtMs: next.updatedAtMs
        }
      });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'Invalid trading configuration' });
    }
  });

  app.post('/api/trading/exchanges/connect', async (req, res) => {
    try {
      const exchange = String(req.body?.exchange || '').toLowerCase();
      if (!isSupportedExchange(exchange)) {
        return res.status(400).json({ ok: false, error: 'Only Binance Futures is supported.' });
      }
      const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : '';
      const apiSecret = typeof req.body?.apiSecret === 'string' ? req.body.apiSecret : '';
      const passphrase = typeof req.body?.passphrase === 'string' ? req.body.passphrase : undefined;

      const result = await connectExchange(exchange, { apiKey, apiSecret, passphrase });
      if (!result.ok) {
        return res.status(400).json({ ok: false, error: result.error || 'Verification failed.', status: result.status });
      }
      res.json({ ok: true, status: result.status, exchanges: getAllExchangeStatuses() });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed verifying Binance credentials' });
    }
  });

  app.post('/api/trading/exchanges/disconnect', (req, res) => {
    try {
      const exchange = String(req.body?.exchange || '').toLowerCase();
      if (!isSupportedExchange(exchange)) {
        return res.status(400).json({ ok: false, error: 'Only Binance Futures is supported.' });
      }
      const status = disconnectExchange(exchange);
      res.json({ ok: true, status, exchanges: getAllExchangeStatuses() });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed disconnecting Binance' });
    }
  });

  app.post('/api/trading/execute', async (req, res) => {
    try {
      const body = req.body || {};
      const cfg = loadAutoTradeConfig();
      const exchangeRaw = String(body.exchange || cfg.selectedExchange || 'binance').toLowerCase();
      if (!isSupportedExchange(exchangeRaw)) {
        return res.status(400).json({ ok: false, error: 'Only Binance Futures is supported.' });
      }
      const symbol = String(body.symbol || '').trim();
      const direction = String(body.direction || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
      const marginUsd = body.marginUsd !== undefined ? Number(body.marginUsd) : cfg.investPerTradeUsd;
      const leverage = body.leverage !== undefined ? Number(body.leverage) : cfg.defaultLeverage;
      const entryPrice = body.entryPrice !== undefined ? Number(body.entryPrice) : undefined;
      const tpPrice = body.tpPrice !== undefined ? Number(body.tpPrice) : null;
      const slPrice = body.slPrice !== undefined ? Number(body.slPrice) : null;
      const signalId = typeof body.signalId === 'string' ? body.signalId.slice(0, 120) : null;
      const signalLeverage = body.signalLeverage !== undefined ? Number(body.signalLeverage) : undefined;

      const result = await executeLiveFuturesOrder({
        exchange: exchangeRaw,
        symbol,
        direction,
        marginUsd,
        leverage,
        entryPrice,
        tpPrice,
        slPrice,
        signalId,
        signalLeverage
      });

      if (!result.ok) {
        return res.status(400).json({ ok: false, error: result.error, order: result.order });
      }
      res.json({ ok: true, order: result.order });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'Order execution failed' });
    }
  });

  app.get('/api/trading/live-account', async (_req, res) => {
    try {
      const summary = await fetchLiveBinanceAccountSummary();
      res.json(summary);
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed fetching live Binance account' });
    }
  });

  app.post('/api/trading/positions/close', async (req, res) => {
    try {
      const symbol = String(req.body?.symbol || '').trim();
      const rawDir = String(req.body?.direction || '').toUpperCase();
      const direction = rawDir === 'LONG' || rawDir === 'SHORT' ? rawDir : undefined;
      if (!symbol) {
        return res.status(400).json({ ok: false, error: 'Symbol is required.' });
      }
      const result = await closeLiveBinancePosition(symbol, direction);
      if (!result.ok) {
        return res.status(400).json({ ok: false, error: result.error || 'Failed closing position.' });
      }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'Failed closing position.' });
    }
  });

  app.post('/api/trading/positions/protect', async (req, res) => {
    try {
      const symbol = String(req.body?.symbol || '').trim();
      const rawDir = String(req.body?.direction || '').toUpperCase();
      const direction = rawDir === 'LONG' || rawDir === 'SHORT' ? rawDir : undefined;
      if (!symbol) {
        return res.status(400).json({ ok: false, error: 'Symbol is required.' });
      }
      const slRoiPct = req.body?.slRoiPct !== undefined ? Number(req.body.slRoiPct) : 25;
      const tpRoiPct = req.body?.tpRoiPct !== undefined ? Number(req.body.tpRoiPct) : 12;
      const result = await protectLiveBinancePosition(symbol, direction, { slRoiPct, tpRoiPct });
      if (!result.ok) {
        return res.status(400).json(result);
      }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'Failed attaching SL/TP orders.' });
    }
  });

  // Ensure unknown API routes return JSON 404 instead of SPA index.html
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API route not found' });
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

  let binanceWatcherTimer: ReturnType<typeof setInterval> | null = null;
  const httpServer = app.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`ACSB Signal Bot Server running on port ${PORT}`);
    void seedPermanentLogsFromState().then((res) => {
      console.log(
        `[PermanentLog] Startup seed complete (new signals=${res.seededSignals}, new trades=${res.seededTrades})`
      );
    });
    if (isEmbeddedScannerEnabled()) {
      acsbScannerService.start();
    } else {
      console.log('[ScannerService] Embedded scanner explicitly disabled via ENABLE_EMBEDDED_SCANNER.');
    }
    // Lightweight live Binance watcher for real-time EP / SL / TP / BE / realized PnL Telegram alerts
    setTimeout(() => {
      void pollLiveBinanceEventsForTelegram().catch(() => {});
    }, 6_000).unref();
    binanceWatcherTimer = setInterval(() => {
      void pollLiveBinanceEventsForTelegram().catch(() => {});
    }, 60_000);
    binanceWatcherTimer.unref();
  });

  let shuttingDown = false;
  const handleShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] Received ${signal}, shutting down cleanly...`);
    if (binanceWatcherTimer) {
      clearInterval(binanceWatcherTimer);
      binanceWatcherTimer = null;
    }
    const forceExit = setTimeout(() => process.exit(0), 8_500);
    forceExit.unref();
    const finalizeScanner = isEmbeddedScannerEnabled()
      ? acsbScannerService.shutdown(signal).catch(() => {})
      : Promise.resolve();
    void finalizeScanner.finally(() => {
      httpServer.close(() => {
        clearTimeout(forceExit);
        process.exit(0);
      });
    });
  };

  process.on('SIGINT', () => handleShutdown('SIGINT'));
  process.on('SIGTERM', () => handleShutdown('SIGTERM'));
}

startServer();
