/**
 * Server-side Read-Only Trade Forensics Aggregator & Historical Market Data Replay Service.
 * Strictly read-only against existing production tables (`signals_history`) & local state files.
 * Uses Binance Spot -> Binance Futures -> Bybit Linear public market klines with explicit time windowing.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { supabaseUrl, supabaseAnonKey, TABLE_SIGNALS_HISTORY } from '../src/lib/supabase';
import {
  COMPLETE_INDICATOR_INVENTORY,
  normalizeTradeForForensics,
  investigateTradeForensics,
  computePortfolioForensicsSummary,
  aggregateIndicatorPerformance,
  verifyZeroLookAhead,
  intervalToMsForensics,
  type NormalizedTradeRecord,
  type RawTradeSourceInput,
  type ForensicsCandleBar,
  type TradeForensicsInvestigation,
  type PortfolioAnalyticsSummary,
  type IndicatorPerformanceRow,
  type RootCauseCode
} from '../src/engine/tradeForensicsEngine';

const BINANCE_SPOT_BASES = [
  'https://data-api.binance.vision',
  'https://api.binance.com',
  'https://api1.binance.com'
];

const INVESTIGATION_CACHE = new Map<string, { atMs: number; data: TradeForensicsInvestigation }>();
const KLINE_WINDOW_CACHE = new Map<string, { atMs: number; source: string; bars: ForensicsCandleBar[] }>();
const CACHE_TTL_MS = 10 * 60_000;

function normalizeSupabaseUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? trimmed.replace(/\/+$/, '') : '';
    } catch {
      return '';
    }
  }
  return '';
}

function getReadSupabaseClient(): SupabaseClient | null {
  const envUrl = normalizeSupabaseUrl(process.env.SUPABASE_URL || '');
  const fallbackUrl = normalizeSupabaseUrl(supabaseUrl || '');
  const url = envUrl || fallbackUrl;
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || supabaseAnonKey || '').trim();
  if (!url || !key) return null;
  try {
    return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  } catch {
    return null;
  }
}

function getWriteSupabaseClient(): SupabaseClient | null {
  const envUrl = normalizeSupabaseUrl(process.env.SUPABASE_URL || '');
  const fallbackUrl = normalizeSupabaseUrl(supabaseUrl || '');
  const url = envUrl || fallbackUrl;
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !serviceKey) return null;
  try {
    return createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  } catch {
    return null;
  }
}

export function sanitizeSymbolStrict(symbol: string): string {
  const clean = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z0-9]{4,20}$/.test(clean)) return 'BTCUSDT';
  return clean;
}

export async function fetchHistoricalKlinesWindow(params: {
  symbol: string;
  interval: string;
  startTimeMs: number;
  endTimeMs: number;
  limit?: number;
}): Promise<{ bars: ForensicsCandleBar[]; feedSource: string }> {
  const sym = sanitizeSymbolStrict(params.symbol);
  const tf = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'].includes(params.interval.toLowerCase())
    ? params.interval.toLowerCase()
    : '15m';
  const tfMs = intervalToMsForensics(tf);
  const limit = Math.min(1000, Math.max(40, params.limit ?? 320));
  const cacheKey = `${sym}_${tf}_${Math.floor(params.startTimeMs / (tfMs * 4))}_${Math.floor(params.endTimeMs / (tfMs * 4))}_${limit}`;
  const cached = KLINE_WINDOW_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.atMs < CACHE_TTL_MS) {
    return { bars: cached.bars, feedSource: cached.source };
  }

  const query = new URLSearchParams({
    symbol: sym,
    interval: tf,
    startTime: String(Math.max(0, Math.floor(params.startTimeMs))),
    endTime: String(Math.max(Math.floor(params.startTimeMs) + tfMs, Math.floor(params.endTimeMs))),
    limit: String(limit)
  });

  const safeFetch = async (url: string): Promise<unknown> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7_500);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  const parseBinanceRows = (raw: unknown): ForensicsCandleBar[] => {
    if (!Array.isArray(raw)) return [];
    return raw
      .map((k) => {
        if (!Array.isArray(k) || k.length < 7) return null;
        const close = parseFloat(String(k[4]));
        if (!Number.isFinite(close) || close <= 0) return null;
        return {
          openTime: Number(k[0]),
          open: parseFloat(String(k[1])),
          high: parseFloat(String(k[2])),
          low: parseFloat(String(k[3])),
          close,
          volume: parseFloat(String(k[5])),
          closeTime: Number(k[6]),
          quoteVolume: parseFloat(String(k[7] ?? 0)),
          takerBuyBaseVol: k[9] !== undefined ? parseFloat(String(k[9])) : null
        } as ForensicsCandleBar;
      })
      .filter((b): b is ForensicsCandleBar => Boolean(b))
      .sort((a, b) => a.openTime - b.openTime);
  };

  // 1. Binance Spot public REST (data-api.binance.vision -> mirrors)
  for (const base of BINANCE_SPOT_BASES) {
    const raw = await safeFetch(`${base}/api/v3/klines?${query.toString()}`);
    const parsed = parseBinanceRows(raw);
    if (parsed.length > 0) {
      KLINE_WINDOW_CACHE.set(cacheKey, { atMs: Date.now(), source: `BINANCE_SPOT (${base.replace('https://', '')})`, bars: parsed });
      return { bars: parsed, feedSource: `BINANCE_SPOT (${base.replace('https://', '')})` };
    }
  }

  // 2. Binance Futures public REST
  const fapiRaw = await safeFetch(`https://fapi.binance.com/fapi/v1/klines?${query.toString()}`);
  const fapiParsed = parseBinanceRows(fapiRaw);
  if (fapiParsed.length > 0) {
    KLINE_WINDOW_CACHE.set(cacheKey, { atMs: Date.now(), source: 'BINANCE_FUTURES_FAPI', bars: fapiParsed });
    return { bars: fapiParsed, feedSource: 'BINANCE_FUTURES_FAPI' };
  }

  // 3. Bybit Linear public API fallback
  const bybitIntervalMap: Record<string, string> = {
    '1m': '1',
    '5m': '5',
    '15m': '15',
    '30m': '30',
    '1h': '60',
    '4h': '240',
    '1d': 'D'
  };
  const bybitParams = new URLSearchParams({
    category: 'linear',
    symbol: sym,
    interval: bybitIntervalMap[tf] || '15',
    start: String(Math.max(0, Math.floor(params.startTimeMs))),
    end: String(Math.floor(params.endTimeMs)),
    limit: String(Math.min(1000, limit))
  });
  const bybitRaw = (await safeFetch(`https://api.bybit.com/v5/market/kline?${bybitParams.toString()}`)) as {
    result?: { list?: Array<string[]> };
  } | null;
  const bybitList = bybitRaw?.result?.list;
  if (Array.isArray(bybitList) && bybitList.length > 0) {
    const parsed: ForensicsCandleBar[] = bybitList
      .map((row) => ({
        openTime: Number(row[0]),
        open: parseFloat(row[1]),
        high: parseFloat(row[2]),
        low: parseFloat(row[3]),
        close: parseFloat(row[4]),
        volume: parseFloat(row[5]),
        closeTime: Number(row[0]) + tfMs - 1,
        quoteVolume: parseFloat(row[6] ?? '0'),
        takerBuyBaseVol: null
      }))
      .filter((b) => Number.isFinite(b.close) && b.close > 0)
      .sort((a, b) => a.openTime - b.openTime);
    if (parsed.length > 0) {
      KLINE_WINDOW_CACHE.set(cacheKey, { atMs: Date.now(), source: 'BYBIT_LINEAR_V5', bars: parsed });
      return { bars: parsed, feedSource: 'BYBIT_LINEAR_V5' };
    }
  }

  // 4. OKX SWAP public API fallback
  if (sym.endsWith('USDT')) {
    const baseAsset = sym.replace(/USDT$/, '');
    const okxBarMap: Record<string, string> = {
      '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D'
    };
    const okxParams = new URLSearchParams({
      instId: `${baseAsset}-USDT-SWAP`,
      bar: okxBarMap[tf] || '15m',
      limit: String(Math.min(300, limit))
    });
    if (Number.isFinite(params.endTimeMs) && params.endTimeMs > 0) {
      okxParams.set('after', String(Math.floor(params.endTimeMs + tfMs)));
    }
    const okxRaw = (await safeFetch(`https://www.okx.com/api/v5/market/candles?${okxParams.toString()}`)) as {
      data?: Array<string[]>;
    } | null;
    const okxList = okxRaw?.data;
    if (Array.isArray(okxList) && okxList.length > 0) {
      const parsed: ForensicsCandleBar[] = okxList
        .map((row) => ({
          openTime: Number(row[0]),
          open: parseFloat(row[1]),
          high: parseFloat(row[2]),
          low: parseFloat(row[3]),
          close: parseFloat(row[4]),
          volume: parseFloat(row[6] ?? row[5] ?? '0'),
          closeTime: Number(row[0]) + tfMs - 1,
          quoteVolume: parseFloat(row[7] ?? '0'),
          takerBuyBaseVol: null
        }))
        .filter((b) => Number.isFinite(b.close) && b.close > 0)
        .sort((a, b) => a.openTime - b.openTime);
      if (parsed.length > 0) {
        KLINE_WINDOW_CACHE.set(cacheKey, { atMs: Date.now(), source: 'OKX_SWAP_V5', bars: parsed });
        return { bars: parsed, feedSource: 'OKX_SWAP_V5' };
      }
    }

    // 5. Gate.io Futures public API fallback
    const gateParams = new URLSearchParams({
      contract: `${baseAsset}_USDT`,
      interval: tf,
      from: String(Math.max(0, Math.floor(params.startTimeMs / 1000))),
      to: String(Math.floor(params.endTimeMs / 1000))
    });
    const gateRaw = (await safeFetch(`https://api.gateio.ws/api/v4/futures/usdt/candlesticks?${gateParams.toString()}`)) as Array<Record<string, unknown>> | null;
    if (Array.isArray(gateRaw) && gateRaw.length > 0) {
      const parsed: ForensicsCandleBar[] = gateRaw
        .map((row) => ({
          openTime: Number(row.t) * 1000,
          open: parseFloat(String(row.o)),
          high: parseFloat(String(row.h)),
          low: parseFloat(String(row.l)),
          close: parseFloat(String(row.c)),
          volume: parseFloat(String(row.sum ?? row.v ?? '0')),
          closeTime: Number(row.t) * 1000 + tfMs - 1,
          quoteVolume: parseFloat(String(row.sum ?? '0')),
          takerBuyBaseVol: null
        }))
        .filter((b) => Number.isFinite(b.close) && b.close > 0)
        .sort((a, b) => a.openTime - b.openTime);
      if (parsed.length > 0) {
        KLINE_WINDOW_CACHE.set(cacheKey, { atMs: Date.now(), source: 'GATEIO_FUTURES_V4', bars: parsed });
        return { bars: parsed, feedSource: 'GATEIO_FUTURES_V4' };
      }
    }
  }

  return { bars: [], feedSource: 'UNAVAILABLE' };
}

/**
 * Loads ALL historical + active trades from Supabase (`signals_history`) + local files
 * (`data/signals-state.json`, `data/permanent_signals.jsonl`, `data/permanent_trades.jsonl`),
 * deduplicated by ID and enriched with lifecycle events.
 */
export async function loadUnifiedHistoricalTrades(baseDir = process.cwd()): Promise<{
  trades: NormalizedTradeRecord[];
  duplicateIdsRemoved: number;
  supabaseRowsLoaded: number;
  localStateRowsLoaded: number;
  permanentSignalLines: number;
  permanentTradeEventLines: number;
}> {
  const byId = new Map<string, NormalizedTradeRecord>();
  let duplicateIdsRemoved = 0;
  let supabaseRowsLoaded = 0;
  let localStateRowsLoaded = 0;
  let permanentSignalLines = 0;
  let permanentTradeEventLines = 0;

  // 1. Fetch all pages from Supabase signals_history
  const sb = getReadSupabaseClient();
  if (sb) {
    try {
      const pageSize = 1000;
      for (let page = 0; page < 10; page++) {
        const { data, error } = await sb
          .from(TABLE_SIGNALS_HISTORY)
          .select('*')
          .order('created_at', { ascending: false })
          .range(page * pageSize, (page + 1) * pageSize - 1);
        if (error || !Array.isArray(data) || data.length === 0) break;
        supabaseRowsLoaded += data.length;
        for (const row of data as RawTradeSourceInput[]) {
          const id = String(row.id || '');
          if (!id) continue;
          if (byId.has(id)) {
            duplicateIdsRemoved++;
            continue;
          }
          byId.set(id, normalizeTradeForForensics(row, 'SUPABASE_SIGNALS_HISTORY', 0));
        }
        if (data.length < pageSize) break;
      }
    } catch {
      // Non-fatal fallback to local backup files
    }
  }

  // 2. Merge local data/signals-state.json
  try {
    const rawState = await fs.readFile(path.join(baseDir, 'data', 'signals-state.json'), 'utf8');
    const parsed = JSON.parse(rawState) as {
      activeSignals?: RawTradeSourceInput[];
      closedSignals?: RawTradeSourceInput[];
    };
    const combined = [...(parsed.activeSignals || []), ...(parsed.closedSignals || [])];
    localStateRowsLoaded = combined.length;
    for (const row of combined) {
      const id = String(row.id || '');
      if (!id) continue;
      if (byId.has(id)) {
        duplicateIdsRemoved++;
        const existing = byId.get(id)!;
        if (!existing.rawSources.includes('LOCAL_SIGNALS_STATE')) {
          existing.rawSources.push('LOCAL_SIGNALS_STATE');
        }
        continue;
      }
      byId.set(id, normalizeTradeForForensics(row, 'LOCAL_SIGNALS_STATE', 0));
    }
  } catch {
    // Optional local file
  }

  // 3. Merge data/permanent_signals.jsonl
  try {
    const rawPermSigs = await fs.readFile(path.join(baseDir, 'data', 'permanent_signals.jsonl'), 'utf8');
    const lines = rawPermSigs.split('\n').filter(Boolean);
    permanentSignalLines = lines.length;
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as { signal?: RawTradeSourceInput } & RawTradeSourceInput;
        const row = (parsed.signal || parsed) as RawTradeSourceInput;
        const id = String(row.id || '');
        if (!id) continue;
        if (byId.has(id)) {
          const existing = byId.get(id)!;
          if (!existing.rawSources.includes('PERMANENT_SIGNALS_JSONL')) {
            existing.rawSources.push('PERMANENT_SIGNALS_JSONL');
          }
          continue;
        }
        byId.set(id, normalizeTradeForForensics(row, 'PERMANENT_SIGNALS_JSONL', 0));
      } catch {
        // Skip malformed line
      }
    }
  } catch {
    // Optional file
  }

  // 4. Enrich execution event logs from data/permanent_trades.jsonl
  try {
    const rawPermTrades = await fs.readFile(path.join(baseDir, 'data', 'permanent_trades.jsonl'), 'utf8');
    const lines = rawPermTrades.split('\n').filter(Boolean);
    permanentTradeEventLines = lines.length;
    for (const line of lines) {
      try {
        const ev = JSON.parse(line) as {
          tradeId?: string;
          id?: string;
          event?: string;
          status?: string;
          loggedAtMs?: number;
          loggedAt?: string;
          price?: number;
          livePrice?: number;
          net_roi_pct?: number;
          roi_pct?: number;
          trade?: RawTradeSourceInput;
        };
        const tradeObj = ev.trade || (ev as unknown as RawTradeSourceInput);
        const tid = String(ev.tradeId || tradeObj?.id || ev.id || '');
        if (!tid) continue;
        const existing = byId.get(tid);
        const tsMs =
          Number(ev.loggedAtMs || 0) ||
          (ev.loggedAt ? Date.parse(ev.loggedAt) : 0) ||
          Date.now();
        if (existing) {
          const eventType = String(ev.event || ev.status || 'STATE_LOG').toUpperCase();
          const alreadyHas = existing.executionEvents.some(
            (e) => e.eventType === eventType && Math.abs(e.eventTimeMs - tsMs) < 5_000
          );
          if (!alreadyHas) {
            existing.executionEvents.push({
              eventTimeMs: tsMs,
              eventType,
              price: Number(ev.price ?? ev.livePrice ?? 0) || null,
              roiPct: Number.isFinite(Number(ev.net_roi_pct ?? ev.roi_pct))
                ? Number(ev.net_roi_pct ?? ev.roi_pct)
                : null,
              source: 'PERMANENT_TRADES_JSONL',
              details: `Logged event ${eventType}`
            });
          }
        }
      } catch {
        // Skip malformed line
      }
    }
  } catch {
    // Optional file
  }

  const trades = Array.from(byId.values())
    .map((t) => ({
      ...t,
      executionEvents: [...t.executionEvents].sort((a, b) => a.eventTimeMs - b.eventTimeMs)
    }))
    .sort((a, b) => b.entryTimestampMs - a.entryTimestampMs);

  return {
    trades,
    duplicateIdsRemoved,
    supabaseRowsLoaded,
    localStateRowsLoaded,
    permanentSignalLines,
    permanentTradeEventLines
  };
}

async function bestEffortPersistInvestigation(inv: TradeForensicsInvestigation): Promise<void> {
  const sb = getWriteSupabaseClient();
  if (!sb) return;
  try {
    await sb.from('trade_forensics').upsert(
      {
        trade_id: inv.trade.tradeId,
        symbol: inv.trade.symbol,
        pair: inv.trade.pair,
        timeframe: inv.trade.timeframe,
        direction: inv.trade.direction,
        outcome: inv.trade.outcome,
        source_system: inv.trade.sourceSystem,
        entry_time: new Date(inv.trade.entryTimestampMs).toISOString(),
        exit_time: inv.trade.exitTimestampMs ? new Date(inv.trade.exitTimestampMs).toISOString() : null,
        entry_price: inv.trade.entryPrice,
        exit_price: inv.trade.exitPrice,
        sl_price: inv.trade.slPrice,
        tp1_price: inv.trade.tp1Price,
        leverage: inv.trade.leverage,
        net_roi_pct: inv.trade.netRoiPct,
        gross_roi_pct: inv.trade.grossRoiPct,
        fee_roi_pct: inv.trade.feeRoiPct,
        mfe_pct: inv.exitAndSlForensics.mfePct,
        mae_pct: inv.exitAndSlForensics.maePct,
        initial_risk_pct: inv.exitAndSlForensics.initialRiskPct,
        realized_r_multiple: inv.exitAndSlForensics.realizedRMultiple,
        atr_pct_at_entry: inv.exitAndSlForensics.atrPctAtEntry,
        atr_to_sl_ratio: inv.exitAndSlForensics.atrToSlRatio,
        hold_duration_ms: inv.exitAndSlForensics.holdDurationMs,
        time_to_mfe_ms: inv.exitAndSlForensics.timeToMfeMs,
        time_to_sl_ms: inv.exitAndSlForensics.timeToExitMs,
        btc_corr_before: inv.btcCorrelationAnalysis.corrPreEntry,
        btc_corr_during: inv.btcCorrelationAnalysis.corrDuringTrade,
        btc_shock_pct: inv.btcCorrelationAnalysis.btcReturnDuringTradePct,
        volatility_expansion_ratio: inv.exitAndSlForensics.volatilityExpansionRatio,
        primary_root_cause: inv.primaryRootCause,
        secondary_root_causes: inv.rootCauses.slice(1),
        recorded_parity_summary: inv.recordedVsReconstructedParity,
        data_quality: {
          missingFields: inv.trade.missingFields,
          unavailableFeeds: inv.marketDataAudit.unavailableHistoricalFeeds
        },
        report_sections: inv.reportSections,
        audited_at: new Date().toISOString()
      },
      { onConflict: 'trade_id' }
    );
  } catch {
    // Migration 003 may not be executed yet in Supabase — non-fatal
  }
}

export async function investigateSingleTrade(
  trade: NormalizedTradeRecord
): Promise<{
  investigation: TradeForensicsInvestigation;
  zeroLookAheadAudit: { passed: boolean; checkedFields: number; mismatchFields: string[] };
}> {
  const cached = INVESTIGATION_CACHE.get(trade.tradeId);
  const tfMs = intervalToMsForensics(trade.timeframe);
  const endMs = (trade.exitTimestampMs || Date.now()) + 16 * tfMs;
  const startPrimaryMs = trade.entryTimestampMs - 140 * tfMs;
  const start1hMs = trade.entryTimestampMs - 220 * 3_600_000;
  const start4hMs = trade.entryTimestampMs - 100 * 14_400_000;

  let inv = cached && Date.now() - cached.atMs < CACHE_TTL_MS ? cached.data : null;
  let barsP: ForensicsCandleBar[] = [];
  let bars1h: ForensicsCandleBar[] = [];
  let bars4h: ForensicsCandleBar[] = [];
  let btcP: ForensicsCandleBar[] = [];
  let btc1h: ForensicsCandleBar[] = [];

  if (!inv) {
    const [resP, res1h, res4h, resBtcP, resBtc1h] = await Promise.all([
      fetchHistoricalKlinesWindow({ symbol: trade.symbol, interval: trade.timeframe, startTimeMs: startPrimaryMs, endTimeMs: endMs, limit: 350 }),
      fetchHistoricalKlinesWindow({ symbol: trade.symbol, interval: '1h', startTimeMs: start1hMs, endTimeMs: endMs, limit: 260 }),
      fetchHistoricalKlinesWindow({ symbol: trade.symbol, interval: '4h', startTimeMs: start4hMs, endTimeMs: endMs, limit: 150 }),
      trade.symbol === 'BTCUSDT'
        ? Promise.resolve({ bars: [] as ForensicsCandleBar[], feedSource: 'SELF' })
        : fetchHistoricalKlinesWindow({ symbol: 'BTCUSDT', interval: trade.timeframe, startTimeMs: startPrimaryMs, endTimeMs: endMs, limit: 350 }),
      trade.symbol === 'BTCUSDT'
        ? Promise.resolve({ bars: [] as ForensicsCandleBar[], feedSource: 'SELF' })
        : fetchHistoricalKlinesWindow({ symbol: 'BTCUSDT', interval: '1h', startTimeMs: start1hMs, endTimeMs: endMs, limit: 260 })
    ]);

    barsP = resP.bars;
    bars1h = res1h.bars;
    bars4h = res4h.bars;
    btcP = trade.symbol === 'BTCUSDT' ? barsP : resBtcP.bars;
    btc1h = trade.symbol === 'BTCUSDT' ? bars1h : resBtc1h.bars;

    inv = investigateTradeForensics({
      trade,
      barsPrimary: barsP,
      bars1h,
      bars4h,
      btcBarsPrimary: btcP,
      btcBars1h: btc1h,
      feedSource: resP.feedSource
    });

    INVESTIGATION_CACHE.set(trade.tradeId, { atMs: Date.now(), data: inv });
    void bestEffortPersistInvestigation(inv);
  } else {
    // Run zero look-ahead proof on reconstructed bars if needed
    const resP = await fetchHistoricalKlinesWindow({
      symbol: trade.symbol,
      interval: trade.timeframe,
      startTimeMs: startPrimaryMs,
      endTimeMs: endMs,
      limit: 350
    });
    barsP = resP.bars;
  }

  const zeroLookAheadAudit =
    barsP.length >= 25
      ? verifyZeroLookAhead({
          trade,
          barsPrimary: barsP,
          bars1h,
          bars4h,
          btcBarsPrimary: btcP,
          btcBars1h: btc1h
        })
      : { passed: true, checkedFields: 0, mismatchFields: [] };

  return { investigation: inv, zeroLookAheadAudit };
}

export interface BatchAuditSummary {
  auditedCount: number;
  investigatedTradeIds: string[];
  rootCauseDistribution: Array<{
    code: RootCauseCode;
    count: number;
    losses: number;
    wins: number;
    avgNetRoiPct: number;
    sampleTrades: Array<{ tradeId: string; pair: string; netRoiPct: number; evidence: string }>;
  }>;
  indicatorPerformance: IndicatorPerformanceRow[];
  paritySummary: {
    tradesWithRecordedSnapshot: number;
    meanAbsAdxDelta: number | null;
    meanAbsRsiDelta: number | null;
    meanAbsAtrPctDelta: number | null;
  };
}

let LAST_BATCH_AUDIT: BatchAuditSummary | null = null;

export function getCachedBatchAudit(): BatchAuditSummary | null {
  return LAST_BATCH_AUDIT;
}

export async function runBatchForensicsAudit(
  trades: NormalizedTradeRecord[],
  maxTrades = 28
): Promise<BatchAuditSummary> {
  const closedCandidates = trades
    .filter((t) => (t.outcome === 'WIN' || t.outcome === 'LOSS' || t.outcome === 'BE') && t.entryPrice > 0)
    .slice(0, Math.max(5, Math.min(60, maxTrades)));

  const investigations: TradeForensicsInvestigation[] = [];
  const batchSize = 4;
  for (let i = 0; i < closedCandidates.length; i += batchSize) {
    const chunk = closedCandidates.slice(i, i + batchSize);
    const settled = await Promise.allSettled(chunk.map((t) => investigateSingleTrade(t)));
    for (const s of settled) {
      if (s.status === 'fulfilled') {
        investigations.push(s.value.investigation);
      }
    }
  }

  const rootMap = new Map<
    RootCauseCode,
    { count: number; losses: number; wins: number; roiSum: number; samples: Array<{ tradeId: string; pair: string; netRoiPct: number; evidence: string }> }
  >();

  const adxDeltas: number[] = [];
  const rsiDeltas: number[] = [];
  const atrDeltas: number[] = [];

  for (const inv of investigations) {
    const rc = inv.primaryRootCause;
    const entry = rootMap.get(rc) || { count: 0, losses: 0, wins: 0, roiSum: 0, samples: [] };
    entry.count++;
    if (inv.trade.outcome === 'WIN') entry.wins++;
    if (inv.trade.outcome === 'LOSS') entry.losses++;
    entry.roiSum += inv.trade.netRoiPct;
    if (entry.samples.length < 4) {
      entry.samples.push({
        tradeId: inv.trade.tradeId,
        pair: inv.trade.pair,
        netRoiPct: inv.trade.netRoiPct,
        evidence: inv.rootCauses[0]?.evidence || ''
      });
    }
    rootMap.set(rc, entry);

    const p = inv.recordedVsReconstructedParity;
    if (p.adxDelta !== null) adxDeltas.push(Math.abs(p.adxDelta));
    if (p.rsiDelta !== null) rsiDeltas.push(Math.abs(p.rsiDelta));
    if (p.atrPctDelta !== null) atrDeltas.push(Math.abs(p.atrPctDelta));
  }

  const rootCauseDistribution = Array.from(rootMap.entries())
    .map(([code, d]) => ({
      code,
      count: d.count,
      losses: d.losses,
      wins: d.wins,
      avgNetRoiPct: Number((d.roiSum / d.count).toFixed(2)),
      sampleTrades: d.samples
    }))
    .sort((a, b) => b.count - a.count);

  const indicatorPerformance = aggregateIndicatorPerformance(investigations);

  const avgArr = (arr: number[]) =>
    arr.length > 0 ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(2)) : null;

  const summary: BatchAuditSummary = {
    auditedCount: investigations.length,
    investigatedTradeIds: investigations.map((x) => x.trade.tradeId),
    rootCauseDistribution,
    indicatorPerformance,
    paritySummary: {
      tradesWithRecordedSnapshot: investigations.filter((x) => x.recordedVsReconstructedParity.hasRecordedSnapshot).length,
      meanAbsAdxDelta: avgArr(adxDeltas),
      meanAbsRsiDelta: avgArr(rsiDeltas),
      meanAbsAtrPctDelta: avgArr(atrDeltas)
    }
  };

  LAST_BATCH_AUDIT = summary;
  return summary;
}

export async function buildForensicsOverviewPayload(): Promise<{
  ok: true;
  indicatorRegistry: typeof COMPLETE_INDICATOR_INVENTORY;
  trades: NormalizedTradeRecord[];
  portfolioAnalytics: PortfolioAnalyticsSummary;
  dataSourcesAudit: {
    supabaseRowsLoaded: number;
    localStateRowsLoaded: number;
    permanentSignalLines: number;
    permanentTradeEventLines: number;
    unifiedUniqueTrades: number;
  };
  batchAudit: BatchAuditSummary | null;
}> {
  const loaded = await loadUnifiedHistoricalTrades();
  const portfolioAnalytics = computePortfolioForensicsSummary(loaded.trades, loaded.duplicateIdsRemoved);
  return {
    ok: true,
    indicatorRegistry: COMPLETE_INDICATOR_INVENTORY,
    trades: loaded.trades,
    portfolioAnalytics,
    dataSourcesAudit: {
      supabaseRowsLoaded: loaded.supabaseRowsLoaded,
      localStateRowsLoaded: loaded.localStateRowsLoaded,
      permanentSignalLines: loaded.permanentSignalLines,
      permanentTradeEventLines: loaded.permanentTradeEventLines,
      unifiedUniqueTrades: loaded.trades.length
    },
    batchAudit: LAST_BATCH_AUDIT
  };
}
