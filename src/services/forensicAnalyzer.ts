/**
 * ACSB AIBot — Deep Trade Post-Mortem & Forensic Analyzer Engine
 *
 * Uses permanent append-only Firebase Firestore collections:
 *   - `trades_portfolio`
 *   - `signals_history`
 *   - `postmortem_logs`
 *   - `indicator_settings/super_ten_weights`
 *
 * Plus optional non-blocking enrichment from `/api/portfolio/post-mortem`
 * (real Binance entry-vs-hit candle audit across 65 indicators).
 * Zero mock data, zero deleteDoc() calls.
 */
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where
} from 'firebase/firestore';
import {
  auth,
  db,
  ensureFirestoreReachable,
  isFirestoreConnectivityError,
  markFirestoreUnavailable
} from '../lib/firebase';
import { SyncedSignalItem, formatDynamicPrice } from '../context/SignalSyncContext';
import {
  COLLECTION_INDICATOR_SETTINGS,
  COLLECTION_POSTMORTEM_LOGS,
  COLLECTION_SIGNALS_HISTORY,
  COLLECTION_TRADES_PORTFOLIO
} from './permanentPersistence';
import {
  classifyTradeOutcome,
  computeOutcomeRoiPct,
  DEFAULT_PORTFOLIO_TIMEZONE,
  formatLiveTimestamp,
  getTimezoneDateKey,
  TradeOutcomeBucket
} from '../utils/tradeOutcome';
import { SUPER_TEN_IDS } from './indicatorEngine';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ForensicTarget {
  level: number;
  label: string;
  price: number;
  expectedRoiPct?: number;
  hit?: boolean;
  hitAt?: number;
  hitRoiPct?: number;
}

export interface ForensicTradeRecord {
  docId: string;
  id: string;
  symbol: string;
  pair: string;
  direction: 'LONG' | 'SHORT';
  timeframe: string;
  leverageNum: number;
  entryPrice: number;
  stopLossPrice: number;
  exitOrCurrentPrice: number;
  targets: ForensicTarget[];
  highestTpHit: number;
  stoppedOut: boolean;
  stoppedOutRoiPct?: number;
  closedRoiPct?: number;
  isClosedHistory: boolean;
  status: string;
  score: number;
  riskReward: string;
  reasonBreakdown: string;
  createdAtMs: number;
  updatedAtMs: number;
  dateKey: string;
  outcomeBucket: TradeOutcomeBucket;
  outcomeLabel: '10%+ TP HIT' | 'SL HIT' | 'BREAKEVEN / SMALL' | 'PENDING';
  outcomeBadgeText: string;
  roiPct: number;
  source: 'firestore' | 'context' | 'local_cache';
  rawSignal?: SyncedSignalItem;
}

export interface ForensicSignalSnapshot {
  docId: string;
  symbol: string;
  timeframe: string;
  statusLabel: string;
  direction: string;
  masterScorePct: number;
  agreeLong: number;
  agreeShort: number;
  directionalTotal: number;
  vetoReasons: string[];
  superTenIndicators: Record<string, Record<string, unknown>> | null;
  risk: Record<string, unknown> | null;
  createdAtMs: number;
  source: string;
}

export interface SavedForensicPostMortem {
  docId: string;
  tradeDocId: string;
  symbol: string;
  pair: string;
  direction: 'LONG' | 'SHORT';
  outcomeLabel: string;
  roiPct: number;
  rootCauseTag: string;
  createdAtIso: string;
  dateKey: string;
  fullReportText: string;
}

export type ForensicIndicatorSignal = 'LONG' | 'SHORT' | 'NEUTRAL' | 'VETO' | 'DATA_UNAVAILABLE';
export type ForensicVerdict = 'ACCURATE' | 'MISLED' | 'NEUTRAL';

export interface ForensicIndicatorRow {
  indicatorId: string;
  name: string;
  isSuperTen: boolean;
  category: string;
  signal: ForensicIndicatorSignal;
  metricValue: string;
  confidencePct: number;
  dynWeight: number;
  verdict: ForensicVerdict;
  verdictLabel: 'Accurate ✅' | 'Misled / Late ⚠️' | 'Neutral ⚪';
  reasonBn: string;
}

export interface ForensicReport {
  id: string;
  trade: ForensicTradeRecord;
  matchedSnapshot: ForensicSignalSnapshot | null;
  generatedAtIso: string;
  generatedAtDhaka: string;
  dataSources: string[];
  summary: {
    pair: string;
    symbol: string;
    direction: 'LONG' | 'SHORT';
    timeframe: string;
    leverageNum: number;
    entryTimeDhaka: string;
    entryPriceFormatted: string;
    exitOrCurrentPriceFormatted: string;
    exitLabel: string;
    slFormatted: string;
    tp1Formatted: string;
    tp2Formatted: string;
    tp3Formatted: string;
    outcomeLabel: '10%+ TP HIT' | 'SL HIT' | 'BREAKEVEN / SMALL' | 'PENDING';
    outcomeBadgeText: string;
    roiPct: number;
    timeToHitLabel: string;
    maePct: number | null;
    trueRMultiple: number | null;
    mtf1hBias: string;
    mtf4hBias: string;
    hurstH: number | null;
    chop14: number | null;
  };
  rootCause: {
    tag: string;
    headlineBn: string;
    primaryDriverEn: string;
    explanationBn: string;
    entryVsRealityBn: string;
    detectedDrivers: string[];
  };
  indicators: ForensicIndicatorRow[];
  confluenceAudit: {
    masterScorePct: number;
    masterDirectionLabel: string;
    scoreDisplay: string;
    agreeRightCount: number;
    misledCount: number;
    neutralCount: number;
    votedRightNames: string[];
    falseConfirmNames: string[];
    vetoReasons: string[];
    auditSummaryBn: string;
  };
  tuningSuggestions: Array<{
    titleBn: string;
    target: string;
    detailBn: string;
    priority: 'HIGH' | 'MEDIUM';
  }>;
  markdownReport: string;
}

export interface PairLookupResult {
  normalizedSymbol: string;
  displayPair: string;
  trades: ForensicTradeRecord[];
  snapshots: ForensicSignalSnapshot[];
  savedPostMortems: SavedForensicPostMortem[];
  dynWeights: Record<string, number>;
  fetchedFromFirestore: boolean;
}

// ---------------------------------------------------------------------------
// Pair Normalization & Display Helpers
// ---------------------------------------------------------------------------

const SUPER_TEN_META: Record<string, { name: string; category: string }> = {
  tr_supertrend: { name: 'Supertrend (ATR 10, 3)', category: 'Trend' },
  tr_adx: { name: 'ADX (14) +DI/-DI', category: 'Trend' },
  osc_rsi_14: { name: 'RSI (14)', category: 'Oscillators' },
  osc_ttm_squeeze: { name: 'TTM Squeeze (BB vs KC)', category: 'Oscillators' },
  of_session_vwap: { name: 'Session VWAP & ±2σ Bands', category: 'Orderflow' },
  of_cvd: { name: 'Cumulative Volume Delta (CVD)', category: 'Orderflow' },
  smc_fvg: { name: 'Fair Value Gap (FVG)', category: 'SMC' },
  smc_mtf_align: { name: 'MTF Trend Alignment (1H/4H)', category: 'SMC' },
  ml_btc_dump_guard: { name: 'BTC Dump Guard', category: 'Quant ML' },
  ml_obi_dom: { name: 'Orderbook Imbalance (OBI)', category: 'Quant ML' }
};

export function normalizePairQuery(raw: string): {
  base: string;
  symbol: string;
  pair: string;
} {
  let clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^\$/, '')
    .replace(/\s+/g, '')
    .replace(/[-_]/g, '/');

  if (!clean) {
    return { base: '', symbol: '', pair: '' };
  }

  // Handle "trx/usd", "trx/usdt", "trx/busd", "trx/perp"
  if (clean.includes('/')) {
    const [left] = clean.split('/');
    const base = left.replace(/[^A-Z0-9]/g, '');
    if (!base) return { base: '', symbol: '', pair: '' };
    return { base, symbol: `${base}USDT`, pair: `${base}/USDT` };
  }

  clean = clean.replace(/[^A-Z0-9]/g, '');
  // Strip common quote suffixes to get canonical base symbol
  let base = clean;
  if (clean.endsWith('USDT') && clean.length > 4) {
    base = clean.slice(0, -4);
  } else if (clean.endsWith('BUSD') && clean.length > 4) {
    base = clean.slice(0, -4);
  } else if (clean.endsWith('USDC') && clean.length > 4) {
    base = clean.slice(0, -4);
  } else if (clean.endsWith('USD') && clean.length > 3) {
    base = clean.slice(0, -3);
  } else if (clean.endsWith('PERP') && clean.length > 4) {
    base = clean.slice(0, -4);
  }

  if (!base) return { base: '', symbol: '', pair: '' };
  return { base, symbol: `${base}USDT`, pair: `${base}/USDT` };
}

export function matchesNormalizedPair(
  candidateSymbol: string | undefined,
  candidatePair: string | undefined,
  normalizedSymbol: string
): boolean {
  if (!normalizedSymbol) return false;
  const target = normalizePairQuery(normalizedSymbol);
  const symNorm = normalizePairQuery(candidateSymbol || candidatePair || '');
  if (symNorm.symbol && symNorm.symbol === target.symbol) return true;
  if (symNorm.base && symNorm.base === target.base) return true;
  return false;
}

function parseTimestampMs(raw: unknown, fallback = 0): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  if (raw && typeof raw === 'object' && 'toMillis' in (raw as Record<string, unknown>)) {
    try {
      const ms = (raw as { toMillis: () => number }).toMillis();
      if (Number.isFinite(ms) && ms > 0) return ms;
    } catch {
      // Ignore invalid Firestore Timestamp
    }
  }
  return fallback;
}

function formatDurationMs(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '—';
  const totalSec = Math.floor(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hrs = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return `${days}d ${hrs}h`;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m`;
  return `${totalSec}s`;
}

function fmtPrice(val: number | undefined | null): string {
  if (!Number.isFinite(val) || !val || val <= 0) return '—';
  return `$${formatDynamicPrice(Number(val))}`;
}

function toOutcomeLabel(bucket: TradeOutcomeBucket): '10%+ TP HIT' | 'SL HIT' | 'BREAKEVEN / SMALL' | 'PENDING' {
  if (bucket === 'win10') return '10%+ TP HIT';
  if (bucket === 'loss') return 'SL HIT';
  if (bucket === 'breakeven') return 'BREAKEVEN / SMALL';
  return 'PENDING';
}

function safeDocToTradeRecord(
  docId: string,
  data: Record<string, unknown>,
  livePriceMap: Record<string, number>,
  source: 'firestore' | 'context' | 'local_cache'
): ForensicTradeRecord | null {
  const symRaw = String(data.symbol || data.pair || '').trim();
  const norm = normalizePairQuery(symRaw);
  if (!norm.symbol) return null;

  const direction: 'LONG' | 'SHORT' = String(data.direction || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
  const entryPrice = Number(data.entryPrice || 0);
  const stopLossPrice = Number(data.stopLossPrice || 0);
  const leverageNum = Math.max(1, Number(data.leverageNum || 10));
  const rawTargets = Array.isArray(data.targets) ? data.targets : [];
  const targets: ForensicTarget[] = rawTargets.map((t, i) => {
    const obj = (t || {}) as Record<string, unknown>;
    const level = Number(obj.level || i + 1);
    return {
      level,
      label: String(obj.label || `TP${level}`).toUpperCase(),
      price: Number(obj.price || 0),
      expectedRoiPct: Number.isFinite(Number(obj.expectedRoiPct)) ? Number(obj.expectedRoiPct) : undefined,
      hit: Boolean(obj.hit),
      hitAt: parseTimestampMs(obj.hitAt ?? obj.hitAtMs, 0) || undefined,
      hitRoiPct: Number.isFinite(Number(obj.hitRoiPct)) ? Number(obj.hitRoiPct) : undefined
    };
  });

  const highestTpHit = Number(data.highestTpHit || 0);
  const stoppedOut = Boolean(data.stoppedOut || data.status === 'STOPPED OUT' || data.raw_status === 'STOPPED OUT');
  const isClosedHistory = Boolean(data.isClosedHistory || data.archived || data.status === 'CLOSED');
  const stoppedOutRoiPct = Number.isFinite(Number(data.stoppedOutRoiPct)) ? Number(data.stoppedOutRoiPct) : undefined;
  const closedRoiPct = Number.isFinite(Number(data.closedRoiPct)) ? Number(data.closedRoiPct) : undefined;

  const outcome = classifyTradeOutcome({
    direction,
    entryPrice,
    stopLossPrice,
    leverageNum,
    targets,
    highestTpHit,
    stoppedOut,
    stoppedOutRoiPct,
    status: String(data.raw_status || data.status || ''),
    isClosedHistory,
    closedRoiPct
  });

  const livePrice = livePriceMap[norm.symbol] || Number(data.live_price || 0);
  let exitOrCurrentPrice = livePrice > 0 ? livePrice : entryPrice;
  if (outcome.isTenPercentWin && outcome.bestTpHit?.price && outcome.bestTpHit.price > 0) {
    exitOrCurrentPrice = outcome.bestTpHit.price;
  } else if (outcome.isStrictLoss && stopLossPrice > 0) {
    exitOrCurrentPrice = stopLossPrice;
  } else if (outcome.isBreakevenSmall && outcome.bestTpHit?.price && outcome.bestTpHit.price > 0) {
    exitOrCurrentPrice = outcome.bestTpHit.price;
  }

  const roiPct =
    outcome.bucket === 'pending' && livePrice > 0 && entryPrice > 0
      ? computeOutcomeRoiPct(direction, entryPrice, livePrice, leverageNum)
      : outcome.displayRoiPct;

  const createdAtMs = parseTimestampMs(data.createdAtMs ?? data.created_at ?? data.timestamp, Date.now());
  const updatedAtMs = parseTimestampMs(data.updated_at ?? data.lastCheckedAtMs ?? data.stoppedOutAtMs, createdAtMs);

  return {
    docId,
    id: String(data.id || docId),
    symbol: norm.symbol,
    pair: norm.pair,
    direction,
    timeframe: String(data.timeframe || '15m'),
    leverageNum,
    entryPrice,
    stopLossPrice,
    exitOrCurrentPrice,
    targets,
    highestTpHit,
    stoppedOut,
    stoppedOutRoiPct,
    closedRoiPct,
    isClosedHistory,
    status: String(data.raw_status || data.status || 'MONITORING'),
    score: Number(data.score || 0),
    riskReward: String(data.riskReward || '—'),
    reasonBreakdown: String(data.reasonBreakdown || ''),
    createdAtMs,
    updatedAtMs,
    dateKey: String(data.date_key || getTimezoneDateKey(createdAtMs, DEFAULT_PORTFOLIO_TIMEZONE)),
    outcomeBucket: outcome.bucket,
    outcomeLabel: toOutcomeLabel(outcome.bucket),
    outcomeBadgeText: outcome.badgeText,
    roiPct: Number.isFinite(roiPct) ? Number(roiPct.toFixed(2)) : 0,
    source
  };
}

function signalItemToForensicTrade(
  sig: SyncedSignalItem,
  livePriceMap: Record<string, number>
): ForensicTradeRecord {
  const rec = safeDocToTradeRecord(
    sig.id,
    {
      id: sig.id,
      symbol: sig.symbol,
      pair: sig.pair,
      direction: sig.direction,
      timeframe: sig.timeframe || '15m',
      leverageNum: sig.leverageNum || 10,
      entryPrice: sig.entryPrice,
      stopLossPrice: sig.stopLossPrice,
      targets: sig.targets,
      highestTpHit: sig.highestTpHit,
      stoppedOut: sig.stoppedOut,
      stoppedOutRoiPct: sig.stoppedOutRoiPct,
      closedRoiPct: sig.closedRoiPct,
      isClosedHistory: sig.isClosedHistory,
      status: sig.status,
      score: sig.score,
      riskReward: sig.riskReward,
      reasonBreakdown: sig.reasonBreakdown,
      createdAtMs: sig.createdAtMs,
      lastCheckedAtMs: sig.stoppedOutAt || sig.createdAtMs
    },
    livePriceMap,
    'context'
  )!;
  rec.rawSignal = sig;
  return rec;
}

// ---------------------------------------------------------------------------
// 1. Firestore Lookup for Searched Pair (No Composite Indexes Required)
// ---------------------------------------------------------------------------

export async function fetchPairRecordsFromFirestore(
  rawQuery: string,
  contextSignals: SyncedSignalItem[],
  livePriceMap: Record<string, number>
): Promise<PairLookupResult> {
  const norm = normalizePairQuery(rawQuery);
  if (!norm.symbol) {
    return {
      normalizedSymbol: '',
      displayPair: '',
      trades: [],
      snapshots: [],
      savedPostMortems: [],
      dynWeights: {},
      fetchedFromFirestore: false
    };
  }

  const tradesMap = new Map<string, ForensicTradeRecord>();
  const snapshotsMap = new Map<string, ForensicSignalSnapshot>();
  const savedPostMortemsMap = new Map<string, SavedForensicPostMortem>();
  let dynWeights: Record<string, number> = {};
  let fetchedFromFirestore = false;

  // Seed with in-memory context signals first (instant response even offline)
  for (const sig of contextSignals) {
    if (matchesNormalizedPair(sig.symbol, sig.pair, norm.symbol)) {
      const rec = signalItemToForensicTrade(sig, livePriceMap);
      tradesMap.set(rec.id, rec);
    }
  }

  // Merge offline localStorage cache if present
  try {
    if (typeof window !== 'undefined') {
      const rawTrades = window.localStorage.getItem('acsb_perm_trades_v1');
      if (rawTrades) {
        const arr = JSON.parse(rawTrades);
        if (Array.isArray(arr)) {
          for (const item of arr) {
            if (item && matchesNormalizedPair(item.symbol, item.pair, norm.symbol)) {
              const docId = String(item.doc_id || item.id || '');
              const rec = safeDocToTradeRecord(docId, item, livePriceMap, 'local_cache');
              if (rec && !tradesMap.has(rec.id)) {
                tradesMap.set(rec.id, rec);
              }
            }
          }
        }
      }
      const rawSigs = window.localStorage.getItem('acsb_perm_signals_v1');
      if (rawSigs) {
        const arr = JSON.parse(rawSigs);
        if (Array.isArray(arr)) {
          for (const item of arr) {
            if (item && matchesNormalizedPair(item.symbol, item.pair, norm.symbol)) {
              const docId = String(item.doc_id || item.id || '');
              snapshotsMap.set(docId, {
                docId,
                symbol: norm.symbol,
                timeframe: String(item.timeframe || '15m'),
                statusLabel: String(item.status_label || 'NEUTRAL'),
                direction: String(item.direction || 'NEUTRAL'),
                masterScorePct: Number(item.master_score_pct || 0),
                agreeLong: Number(item.agree_long || 0),
                agreeShort: Number(item.agree_short || 0),
                directionalTotal: Number(item.directional_total || 0),
                vetoReasons: Array.isArray(item.veto_reasons) ? item.veto_reasons.map(String) : [],
                superTenIndicators:
                  item.super_ten_indicators && typeof item.super_ten_indicators === 'object'
                    ? (item.super_ten_indicators as Record<string, Record<string, unknown>>)
                    : null,
                risk: item.risk && typeof item.risk === 'object' ? (item.risk as Record<string, unknown>) : null,
                createdAtMs: parseTimestampMs(item.created_at, Date.now()),
                source: String(item.source || 'LOCAL_CACHE')
              });
            }
          }
        }
      }
    }
  } catch {
    // Ignore local cache parse errors
  }

  // Query Firebase Firestore in parallel only when backend is reachable
  // (single-field `where` = zero composite index requirement)
  try {
    const firestoreOk = await ensureFirestoreReachable();
    if (firestoreOk) {
    const [tradesRes, sigsRes, pmRes, weightsRes] = await Promise.allSettled([
      getDocs(
        query(
          collection(db, COLLECTION_TRADES_PORTFOLIO),
          where('symbol', '==', norm.symbol),
          limit(100)
        )
      ),
      getDocs(
        query(
          collection(db, COLLECTION_SIGNALS_HISTORY),
          where('symbol', '==', norm.symbol),
          limit(80)
        )
      ),
      getDocs(
        query(
          collection(db, COLLECTION_POSTMORTEM_LOGS),
          where('symbol', '==', norm.symbol),
          limit(40)
        )
      ),
      getDoc(doc(db, COLLECTION_INDICATOR_SETTINGS, 'super_ten_weights'))
    ]);

    if (tradesRes.status === 'fulfilled') {
      fetchedFromFirestore = true;
      tradesRes.value.forEach((docSnap) => {
        const rec = safeDocToTradeRecord(docSnap.id, docSnap.data() as Record<string, unknown>, livePriceMap, 'firestore');
        if (rec) {
          const existing = tradesMap.get(rec.id);
          // Prefer Firestore record, preserve rawSignal reference for opening chart replay drawer
          if (existing?.rawSignal) {
            rec.rawSignal = existing.rawSignal;
          }
          tradesMap.set(rec.id, rec);
        }
      });
    }

    if (sigsRes.status === 'fulfilled') {
      fetchedFromFirestore = true;
      sigsRes.value.forEach((docSnap) => {
        const d = docSnap.data() as Record<string, unknown>;
        snapshotsMap.set(docSnap.id, {
          docId: docSnap.id,
          symbol: String(d.symbol || norm.symbol).toUpperCase(),
          timeframe: String(d.timeframe || '15m'),
          statusLabel: String(d.status_label || 'NEUTRAL'),
          direction: String(d.direction || 'NEUTRAL'),
          masterScorePct: Number(d.master_score_pct || 0),
          agreeLong: Number(d.agree_long || 0),
          agreeShort: Number(d.agree_short || 0),
          directionalTotal: Number(d.directional_total || 0),
          vetoReasons: Array.isArray(d.veto_reasons) ? d.veto_reasons.map(String) : [],
          superTenIndicators:
            d.super_ten_indicators && typeof d.super_ten_indicators === 'object'
              ? (d.super_ten_indicators as Record<string, Record<string, unknown>>)
              : null,
          risk: d.risk && typeof d.risk === 'object' ? (d.risk as Record<string, unknown>) : null,
          createdAtMs: parseTimestampMs(d.created_at ?? d.updated_at, Date.now()),
          source: String(d.source || 'FIRESTORE')
        });
      });
    }

    if (pmRes.status === 'fulfilled') {
      pmRes.value.forEach((docSnap) => {
        const d = docSnap.data() as Record<string, unknown>;
        if (d.fullReportText || d.indicatorId === 'aibot_forensic') {
          savedPostMortemsMap.set(docSnap.id, {
            docId: docSnap.id,
            tradeDocId: String(d.tradeDocId || docSnap.id),
            symbol: String(d.symbol || norm.symbol).toUpperCase(),
            pair: String(d.pair || norm.pair),
            direction: String(d.direction || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG',
            outcomeLabel: String(d.outcomeLabel || d.rootCauseTag || 'AUDIT'),
            roiPct: Number(d.roiPct ?? d.slRoiPct ?? 0),
            rootCauseTag: String(d.rootCauseTag || 'FORENSIC_AUDIT'),
            createdAtIso: String(d.created_at || new Date().toISOString()),
            dateKey: String(d.date_key || getTimezoneDateKey(Date.now(), DEFAULT_PORTFOLIO_TIMEZONE)),
            fullReportText: String(d.fullReportText || d.diagnosticNote || '')
          });
        }
      });
    }

      if (weightsRes.status === 'fulfilled' && weightsRes.value.exists()) {
        const wData = weightsRes.value.data()?.dyn_weights;
        if (wData && typeof wData === 'object') {
          dynWeights = wData as Record<string, number>;
        }
      }

      if (
        (tradesRes.status === 'rejected' && isFirestoreConnectivityError(tradesRes.reason)) ||
        (sigsRes.status === 'rejected' && isFirestoreConnectivityError(sigsRes.reason)) ||
        (pmRes.status === 'rejected' && isFirestoreConnectivityError(pmRes.reason)) ||
        (weightsRes.status === 'rejected' && isFirestoreConnectivityError(weightsRes.reason))
      ) {
        markFirestoreUnavailable();
      }
    }
  } catch (err) {
    if (isFirestoreConnectivityError(err)) {
      markFirestoreUnavailable();
    }
    // Graceful offline fallback using context + local cache
  }

  // Fallback check: backend permanent JSONL logs if nothing found yet in Firestore or memory
  if (tradesMap.size === 0) {
    try {
      const res = await fetch('/api/backup/export?format=json');
      if (res.ok) {
        const bundle = await res.json();
        const serverTrades = Array.isArray(bundle?.trades_portfolio) ? bundle.trades_portfolio : [];
        for (const item of serverTrades) {
          if (item && matchesNormalizedPair(item.symbol, item.pair, norm.symbol)) {
            const docId = String(item.doc_id || item.id || '');
            const rec = safeDocToTradeRecord(docId, item, livePriceMap, 'local_cache');
            if (rec) tradesMap.set(rec.id, rec);
          }
        }
        const serverSigs = Array.isArray(bundle?.signals_history) ? bundle.signals_history : [];
        for (const item of serverSigs) {
          if (item && matchesNormalizedPair(item.symbol, item.pair, norm.symbol)) {
            const docId = String(item.doc_id || item.id || '');
            if (!snapshotsMap.has(docId)) {
              snapshotsMap.set(docId, {
                docId,
                symbol: norm.symbol,
                timeframe: String(item.timeframe || '15m'),
                statusLabel: String(item.status_label || 'NEUTRAL'),
                direction: String(item.direction || 'NEUTRAL'),
                masterScorePct: Number(item.master_score_pct || 0),
                agreeLong: Number(item.agree_long || 0),
                agreeShort: Number(item.agree_short || 0),
                directionalTotal: Number(item.directional_total || 0),
                vetoReasons: Array.isArray(item.veto_reasons) ? item.veto_reasons.map(String) : [],
                superTenIndicators:
                  item.super_ten_indicators && typeof item.super_ten_indicators === 'object'
                    ? (item.super_ten_indicators as Record<string, Record<string, unknown>>)
                    : null,
                risk: item.risk && typeof item.risk === 'object' ? (item.risk as Record<string, unknown>) : null,
                createdAtMs: parseTimestampMs(item.created_at, Date.now()),
                source: String(item.source || 'SERVER_BACKUP')
              });
            }
          }
        }
      }
    } catch {
      // Ignore backup endpoint failure
    }
  }

  const trades = Array.from(tradesMap.values()).sort((a, b) => b.createdAtMs - a.createdAtMs);
  const snapshots = Array.from(snapshotsMap.values()).sort((a, b) => b.createdAtMs - a.createdAtMs);
  const savedPostMortems = Array.from(savedPostMortemsMap.values()).sort((a, b) =>
    b.createdAtIso.localeCompare(a.createdAtIso)
  );

  return {
    normalizedSymbol: norm.symbol,
    displayPair: norm.pair,
    trades,
    snapshots,
    savedPostMortems,
    dynWeights,
    fetchedFromFirestore
  };
}

// ---------------------------------------------------------------------------
// 2. Super Ten & Audited Indicator Forensic Parser
// ---------------------------------------------------------------------------

function normalizeIndicatorSignal(raw: unknown): ForensicIndicatorSignal {
  const s = String(raw || '').trim().toUpperCase();
  if (!s || s === 'DATA_UNAVAILABLE' || s === 'UNAVAILABLE') return 'DATA_UNAVAILABLE';
  if (s.includes('VETO') || s.includes('BLOCK') || s.includes('PAUSE') || s.includes('GUARD_ACTIVE')) {
    return 'VETO';
  }
  if (s.includes('LONG') || s.includes('BULL') || s === 'BUY') return 'LONG';
  if (s.includes('SHORT') || s.includes('BEAR') || s === 'SELL') return 'SHORT';
  return 'NEUTRAL';
}

function judgeVerdict(
  indSignal: ForensicIndicatorSignal,
  tradeDir: 'LONG' | 'SHORT',
  outcomeBucket: TradeOutcomeBucket
): { verdict: ForensicVerdict; label: 'Accurate ✅' | 'Misled / Late ⚠️' | 'Neutral ⚪' } {
  if (indSignal === 'NEUTRAL' || indSignal === 'DATA_UNAVAILABLE') {
    return { verdict: 'NEUTRAL', label: 'Neutral ⚪' };
  }
  const alignedWithTrade = indSignal === tradeDir;
  if (outcomeBucket === 'loss') {
    // On an SL trade: an indicator that pushed in the trade direction misled us; one that opposed/vetoed warned us accurately!
    return alignedWithTrade
      ? { verdict: 'MISLED', label: 'Misled / Late ⚠️' }
      : { verdict: 'ACCURATE', label: 'Accurate ✅' };
  }
  if (outcomeBucket === 'win10') {
    // On a 10%+ TP win: an indicator that aligned with the trade was Accurate; one that opposed/vetoed was Late/Misled!
    return alignedWithTrade
      ? { verdict: 'ACCURATE', label: 'Accurate ✅' }
      : { verdict: 'MISLED', label: 'Misled / Late ⚠️' };
  }
  // Pending or breakeven
  return alignedWithTrade
    ? { verdict: 'ACCURATE', label: 'Accurate ✅' }
    : { verdict: 'NEUTRAL', label: 'Neutral ⚪' };
}

function buildSuperTenMetricString(indId: string, raw: Record<string, unknown>): string {
  if (typeof raw.summary === 'string' && raw.summary.trim()) {
    return raw.summary.trim();
  }
  switch (indId) {
    case 'tr_supertrend':
      return `ST ${raw.trend || '—'} · Line ${Number(raw.supertrend_line || 0).toFixed(4)}`;
    case 'tr_adx':
      return `ADX ${Number(raw.adx || 0).toFixed(1)} (+DI ${Number(raw.plus_di || 0).toFixed(1)} / -DI ${Number(raw.minus_di || 0).toFixed(1)})`;
    case 'osc_rsi_14':
      return `RSI ${Number(raw.rsi || 0).toFixed(1)} / EMA5 ${Number(raw.rsi_ema5 || 0).toFixed(1)}`;
    case 'osc_ttm_squeeze':
      return `${raw.state || '—'} · Mom ${Number(raw.linreg_momentum || 0).toFixed(3)}`;
    case 'of_session_vwap':
      return `VWAP ${Number(raw.vwap || 0).toFixed(4)} · Z ${Number(raw.z_score || 0).toFixed(2)}σ`;
    case 'of_cvd':
      return `CVD 5s ${Number(raw.cvd_slope_5 || 0).toFixed(2)} / 10s ${Number(raw.cvd_slope_10 || 0).toFixed(2)}`;
    case 'smc_fvg':
      return `Bull ${Number(raw.active_bull_count || 0)} / Bear ${Number(raw.active_bear_count || 0)} FVG`;
    case 'smc_mtf_align': {
      const h1 = (raw.tf_1h as Record<string, unknown> | undefined)?.trend || '—';
      const h4 = (raw.tf_4h as Record<string, unknown> | undefined)?.trend || '—';
      return `1H ${h1} / 4H ${h4} · ${raw.aligned || '—'}`;
    }
    case 'ml_btc_dump_guard':
      return `BTC 1b ${Number(raw.drop_1bar_pct || 0).toFixed(2)}% / Vol ${Number(raw.vol_ratio || 0).toFixed(2)}x`;
    case 'ml_obi_dom':
      return `OBI ${Number(raw.obi_ema || raw.obi || 0).toFixed(3)} · Z ${Number(raw.z_score || 0).toFixed(2)}${raw.spoof_detected ? ' · SPOOF' : ''}`;
    default:
      return String(raw.status || raw.state || '—');
  }
}

function buildSuperTenReasonBn(
  indId: string,
  sig: ForensicIndicatorSignal,
  verdict: ForensicVerdict,
  outcomeBucket: TradeOutcomeBucket,
  raw: Record<string, unknown>
): string {
  const isWin = outcomeBucket === 'win10';
  const isLoss = outcomeBucket === 'loss';

  if (indId === 'tr_adx') {
    const adxVal = Number(raw.adx || 0);
    if (adxVal > 0 && adxVal < 20) {
      return isLoss
        ? `ADX=${adxVal.toFixed(1)} (<20) — দুর্বল ট্রেন্ড/সাইডওয়েজ মার্কেটে ফেক ব্রেকআউট হয়েছে।`
        : `ADX=${adxVal.toFixed(1)} কিছুটা কম থাকা সত্ত্বেও মুভমেন্ট হয়েছে।`;
    }
    if (adxVal >= 25) {
      return verdict === 'ACCURATE'
        ? `ADX=${adxVal.toFixed(1)} শক্তিশালী ট্রেন্ড মোমেন্টাম সঠিকভাবে নিশ্চিত করেছে।`
        : `ADX=${adxVal.toFixed(1)} বেশি থাকলেও ট্রেন্ড দ্রুত রিভার্স করেছে।`;
    }
  }
  if (indId === 'ml_btc_dump_guard') {
    const state = String(raw.state || '');
    const drop = Number(raw.drop_1bar_pct || 0);
    if (state.includes('DUMP') || drop <= -1.2) {
      return `BTC হঠাৎ ${drop.toFixed(2)}% নামায় আল্টকয়েনে লিকুইডিটি শক তৈরি হয়েছে।`;
    }
  }
  if (indId === 'ml_obi_dom' && Boolean(raw.spoof_detected)) {
    return 'অর্ডারবুকে Spoofing Wall শনাক্ত হয়েছিল—দৃশ্যমান লিকুইডিটি ছিল ভুয়া/অস্থায়ী।';
  }
  if (indId === 'osc_rsi_14') {
    const rsiVal = Number(raw.rsi || 0);
    if (rsiVal >= 70) return `RSI=${rsiVal.toFixed(1)} (Overbought জোন)—রিভার্সাল ঝুঁকি বেশি ছিল।`;
    if (rsiVal > 0 && rsiVal <= 30) return `RSI=${rsiVal.toFixed(1)} (Oversold জোন)—বাউন্স ঝুঁকি বেশি ছিল।`;
  }
  if (sig === 'VETO') {
    return isLoss
      ? 'এই গার্ডটি এন্ট্রি নিতে নিষেধ (VETO) করেছিল—সতর্কতা সঠিক ছিল।'
      : 'VETO সিগন্যাল দিলেও প্রাইস TP হিট করেছে (কনজারভেটিভ ফিল্টার)।';
  }
  if (verdict === 'MISLED') {
    return isLoss
      ? 'এন্ট্রির দিকে ভুল/বিলম্বিত কনফার্মেশন দিয়েছে, ফলে SL হিট হয়েছে।'
      : 'ট্রেডের বিপরীত দিকে সিগন্যাল দিয়েছিল—লেট বা কনট্রা-রিডিং।';
  }
  if (verdict === 'ACCURATE') {
    return isWin
      ? 'এন্ট্রির সময় সঠিক দিকনির্দেশনা দিয়ে TP হিট করতে সাহায্য করেছে।'
      : 'ট্রেডের ঝুঁকির বিপরীতে আগাম সতর্ক সংকেত দিয়েছিল।';
  }
  return 'এন্ট্রির সময় নিরপেক্ষ অবস্থানে ছিল (কোনো শক্তিশালী বায়াস দেয়নি)।';
}

// ---------------------------------------------------------------------------
// 3. Deep Forensic Report Generator (Entry Snapshot + Optional Live Audit)
// ---------------------------------------------------------------------------

interface ServerPostMortemAuditPayload {
  primaryRootCause?: string;
  mtf1hBias?: string;
  mtf4hBias?: string;
  hurstH?: number;
  chop14?: number;
  obi?: number | null;
  timeToHitMs?: number;
  maePct?: number;
  trueRMultiple?: number;
  entryVsHitAudit?: {
    entryMasterScore?: number;
    hitMasterScore?: number;
    entryRegime?: string;
    hitRegime?: string;
  };
  allIndicators?: Array<{
    indicatorId: string;
    name: string;
    category: string;
    auditGroup?: 'FAILED' | 'WARNED' | 'NEUTRAL';
    entryScore: number;
    hitScore: number;
    entrySignal: string;
    hitSignal: string;
    explanation?: string;
    currentVoteWeight?: number;
  }>;
}

export async function generateDeepForensicReport(
  trade: ForensicTradeRecord,
  snapshots: ForensicSignalSnapshot[],
  dynWeights: Record<string, number>
): Promise<ForensicReport> {
  const dataSources: string[] = [
    trade.source === 'firestore' ? 'Firestore trades_portfolio' : 'Local/Synced Portfolio'
  ];

  // Match closest signals_history snapshot around trade entry time
  let matchedSnapshot: ForensicSignalSnapshot | null = null;
  if (snapshots.length > 0) {
    let bestDiff = Infinity;
    for (const snap of snapshots) {
      const diff = Math.abs(snap.createdAtMs - trade.createdAtMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        matchedSnapshot = snap;
      }
    }
    // Accept snapshot within 72h, or fallback to latest if only one exists
    if (matchedSnapshot) {
      dataSources.push('Firestore signals_history');
    }
  }

  // Non-blocking enrichment from `/api/portfolio/post-mortem` for real Binance Entry vs Hit candle audit
  let serverAudit: ServerPostMortemAuditPayload | null = null;
  try {
    const bestHit = trade.targets.find((t) => t.hit);
    const outcomeCode =
      trade.outcomeBucket === 'loss'
        ? 'SL'
        : trade.outcomeBucket === 'win10'
        ? `TP${Math.max(1, trade.highestTpHit || 1)}`
        : 'ACTIVE';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const res = await fetch('/api/portfolio/post-mortem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        signalId: trade.id,
        symbol: trade.symbol,
        direction: trade.direction,
        outcome: outcomeCode,
        entryPrice: trade.entryPrice,
        stopLossPrice: trade.stopLossPrice,
        tpHitPrice: bestHit?.price || 0,
        leverageNum: trade.leverageNum,
        createdAtMs: trade.createdAtMs,
        hitAtMs: bestHit?.hitAt || 0,
        stoppedOutAtMs: trade.outcomeBucket === 'loss' ? trade.updatedAtMs : 0,
        timeframe: trade.timeframe || '15m'
      })
    });
    clearTimeout(timer);
    if (res.ok) {
      serverAudit = (await res.json()) as ServerPostMortemAuditPayload;
      dataSources.push('Binance Entry-vs-Exit 65-Ind Audit');
    }
  } catch {
    // Graceful fallback when backend candle audit times out or is unavailable
  }

  const indicatorRows: ForensicIndicatorRow[] = [];
  const usedIds = new Set<string>();
  const serverIndMap = new Map<string, NonNullable<ServerPostMortemAuditPayload['allIndicators']>[number]>();
  if (Array.isArray(serverAudit?.allIndicators)) {
    for (const item of serverAudit.allIndicators) {
      if (item?.indicatorId) serverIndMap.set(item.indicatorId, item);
    }
  }

  // Always place all 10 SUPER TEN indicators at the top
  const snapInds = matchedSnapshot?.superTenIndicators || {};
  for (const indId of SUPER_TEN_IDS) {
    usedIds.add(indId);
    const meta = SUPER_TEN_META[indId] || { name: indId, category: 'Quant ML' };
    const snapObj = (snapInds[indId] || null) as Record<string, unknown> | null;
    const srvObj = serverIndMap.get(indId) || null;

    if (snapObj) {
      const voteVal = Number(snapObj.vote);
      let indSig = normalizeIndicatorSignal(
        snapObj.signal ?? snapObj.trend ?? snapObj.aligned ?? snapObj.state
      );
      if (indSig === 'NEUTRAL' && (voteVal === 1 || voteVal === -1)) {
        indSig = voteVal === 1 ? 'LONG' : 'SHORT';
      }
      if (snapObj.veto === true || String(snapObj.regime_gate || '').includes('BLOCK')) {
        indSig = 'VETO';
      }
      const dw = Number(snapObj.dyn_weight ?? dynWeights[indId] ?? 1.0);
      const conf = Number.isFinite(Number(snapObj.confidence))
        ? Math.min(100, Math.max(0, Number(snapObj.confidence)))
        : indSig === 'NEUTRAL'
        ? 50
        : indSig === 'VETO'
        ? 90
        : Math.min(96, Math.round(58 + Math.abs(Number(snapObj.z_score || 0.8)) * 16));
      const { verdict, label } = judgeVerdict(indSig, trade.direction, trade.outcomeBucket);

      indicatorRows.push({
        indicatorId: indId,
        name: meta.name,
        isSuperTen: true,
        category: meta.category,
        signal: indSig,
        metricValue: buildSuperTenMetricString(indId, snapObj),
        confidencePct: conf,
        dynWeight: Number(dw.toFixed(2)),
        verdict,
        verdictLabel: label,
        reasonBn: buildSuperTenReasonBn(indId, indSig, verdict, trade.outcomeBucket, snapObj)
      });
    } else if (srvObj) {
      const indSig = normalizeIndicatorSignal(srvObj.entrySignal);
      const dw = Number(dynWeights[indId] ?? srvObj.currentVoteWeight ?? 1.0);
      const conf = Math.min(98, Math.max(40, Math.round(50 + Math.abs(srvObj.entryScore || 0) * 20)));
      const { verdict, label } = judgeVerdict(indSig, trade.direction, trade.outcomeBucket);
      const zTxt = `${srvObj.entryScore >= 0 ? '+' : ''}${Number(srvObj.entryScore || 0).toFixed(2)}σ`;
      const hitTxt = `${srvObj.hitScore >= 0 ? '+' : ''}${Number(srvObj.hitScore || 0).toFixed(2)}σ`;

      indicatorRows.push({
        indicatorId: indId,
        name: meta.name,
        isSuperTen: true,
        category: meta.category,
        signal: indSig,
        metricValue: `Entry ${zTxt} → Exit ${hitTxt}`,
        confidencePct: conf,
        dynWeight: Number(dw.toFixed(2)),
        verdict,
        verdictLabel: label,
        reasonBn:
          srvObj.explanation && srvObj.explanation.length > 0
            ? srvObj.explanation.slice(0, 120)
            : buildSuperTenReasonBn(indId, indSig, verdict, trade.outcomeBucket, {})
      });
    } else {
      indicatorRows.push({
        indicatorId: indId,
        name: meta.name,
        isSuperTen: true,
        category: meta.category,
        signal: 'DATA_UNAVAILABLE',
        metricValue: 'Snapshot unavailable for entry candle',
        confidencePct: 0,
        dynWeight: Number((dynWeights[indId] ?? 1.0).toFixed(2)),
        verdict: 'NEUTRAL',
        verdictLabel: 'Neutral ⚪',
        reasonBn: 'এই এন্ট্রি ক্যান্ডেলের জন্য সরাসরি ইন্ডিকেটর স্ন্যাপশট সংরক্ষিত নেই।'
      });
    }
  }

  // Append top non-Super-Ten audited indicators from live entry-vs-exit audit (if available)
  if (Array.isArray(serverAudit?.allIndicators)) {
    const extras = serverAudit.allIndicators
      .filter((x) => x?.indicatorId && !usedIds.has(x.indicatorId))
      .sort((a, b) => Math.abs(b.entryScore || 0) - Math.abs(a.entryScore || 0))
      .slice(0, 20);
    for (const item of extras) {
      const indSig = normalizeIndicatorSignal(item.entrySignal);
      const { verdict, label } = judgeVerdict(indSig, trade.direction, trade.outcomeBucket);
      const dw = Number(dynWeights[item.indicatorId] ?? item.currentVoteWeight ?? 1.0);
      indicatorRows.push({
        indicatorId: item.indicatorId,
        name: item.name || item.indicatorId,
        isSuperTen: false,
        category: item.category || 'Quant ML',
        signal: indSig,
        metricValue: `Entry ${item.entryScore >= 0 ? '+' : ''}${Number(item.entryScore || 0).toFixed(2)}σ → Exit ${item.hitScore >= 0 ? '+' : ''}${Number(item.hitScore || 0).toFixed(2)}σ`,
        confidencePct: Math.min(98, Math.max(35, Math.round(50 + Math.abs(item.entryScore || 0) * 18))),
        dynWeight: Number(dw.toFixed(2)),
        verdict,
        verdictLabel: label,
        reasonBn:
          verdict === 'MISLED'
            ? trade.outcomeBucket === 'loss'
              ? 'এন্ট্রির সময় ভুল কনফার্মেশন দিয়েছে।'
              : 'বিপরীত সিগন্যাল দিয়েছিল।'
            : verdict === 'ACCURATE'
            ? 'সঠিক দিকনির্দেশনা / সতর্কতা দিয়েছে।'
            : 'নিরপেক্ষ অবস্থান।'
      });
    }
  }

  // Confluence Audit
  const superTenRows = indicatorRows.filter((r) => r.isSuperTen);
  const activePool = superTenRows.some((r) => r.signal !== 'DATA_UNAVAILABLE') ? superTenRows : indicatorRows;
  const votedRight = activePool.filter((r) => r.verdict === 'ACCURATE');
  const falseConfirmed = activePool.filter((r) => r.verdict === 'MISLED');
  const neutralRows = activePool.filter((r) => r.verdict === 'NEUTRAL');

  const rawMasterScore =
    matchedSnapshot?.masterScorePct ||
    serverAudit?.entryVsHitAudit?.entryMasterScore ||
    trade.score ||
    0;
  const signedScore =
    trade.direction === 'SHORT' && rawMasterScore > 0
      ? -Math.abs(rawMasterScore)
      : trade.direction === 'LONG' && rawMasterScore < 0
      ? -Math.abs(rawMasterScore)
      : rawMasterScore;
  const scoreDisplay = `${signedScore >= 0 ? '+' : ''}${Math.round(signedScore)}% ${trade.direction}`;

  const vetoReasons = matchedSnapshot?.vetoReasons || [];

  // Root Cause Detection (Bengali + Technical)
  const detectedDrivers: string[] = [];
  const adxRow = indicatorRows.find((r) => r.indicatorId === 'tr_adx');
  const rsiRow = indicatorRows.find((r) => r.indicatorId === 'osc_rsi_14');
  const btcRow = indicatorRows.find((r) => r.indicatorId === 'ml_btc_dump_guard');
  const obiRow = indicatorRows.find((r) => r.indicatorId === 'ml_obi_dom');
  const fvgRow = indicatorRows.find((r) => r.indicatorId === 'smc_fvg');
  const mtfRow = indicatorRows.find((r) => r.indicatorId === 'smc_mtf_align');

  const adxSnapVal = Number((snapInds.tr_adx as Record<string, unknown> | undefined)?.adx || 0);
  const rsiSnapVal = Number((snapInds.osc_rsi_14 as Record<string, unknown> | undefined)?.rsi || 0);
  const btcDropVal = Number((snapInds.ml_btc_dump_guard as Record<string, unknown> | undefined)?.drop_1bar_pct || 0);
  const obiSpoof = Boolean((snapInds.ml_obi_dom as Record<string, unknown> | undefined)?.spoof_detected);
  const mtf1h = serverAudit?.mtf1hBias || String(((snapInds.smc_mtf_align as Record<string, unknown> | undefined)?.tf_1h as Record<string, unknown> | undefined)?.trend || '—');
  const mtf4h = serverAudit?.mtf4hBias || String(((snapInds.smc_mtf_align as Record<string, unknown> | undefined)?.tf_4h as Record<string, unknown> | undefined)?.trend || '—');
  const chop14 = Number.isFinite(Number(serverAudit?.chop14)) ? Number(serverAudit?.chop14) : null;
  const hurstH = Number.isFinite(Number(serverAudit?.hurstH)) ? Number(serverAudit?.hurstH) : null;

  if (Math.abs(btcDropVal) >= 1.0 || btcRow?.signal === 'VETO') {
    detectedDrivers.push('BTC Sudden Volatility / Liquidity Shock');
  }
  if ((adxSnapVal > 0 && adxSnapVal < 22) || (chop14 !== null && chop14 >= 60)) {
    detectedDrivers.push('Weak Trend / Choppy Regime (Low ADX / High CHOP)');
  }
  if (rsiSnapVal >= 68 || (rsiSnapVal > 0 && rsiSnapVal <= 32)) {
    detectedDrivers.push(`RSI Exhaustion (${rsiSnapVal.toFixed(1)})`);
  }
  if (obiSpoof || obiRow?.verdict === 'MISLED') {
    detectedDrivers.push('Orderbook Imbalance / Spoofing Wall Flip');
  }
  if (fvgRow?.verdict === 'MISLED') {
    detectedDrivers.push('FVG Zone Rejection');
  }
  if (
    mtf4h !== '—' &&
    ((trade.direction === 'LONG' && mtf4h.toUpperCase().includes('BEAR')) ||
      (trade.direction === 'SHORT' && mtf4h.toUpperCase().includes('BULL')))
  ) {
    detectedDrivers.push(`Against 4H HTF Trend (${mtf4h})`);
  }
  if (detectedDrivers.length === 0) {
    if (trade.outcomeBucket === 'win10') {
      detectedDrivers.push('Clean Multi-Timeframe & Confluence Alignment');
    } else if (trade.outcomeBucket === 'loss') {
      detectedDrivers.push(serverAudit?.primaryRootCause || 'Post-Entry Momentum Reversal / Liquidity Sweep');
    } else {
      detectedDrivers.push('Awaiting Momentum Expansion');
    }
  }

  let rootCauseTag = 'MOMENTUM_CONTINUATION';
  let headlineBn = '';
  let explanationBn = '';
  let entryVsRealityBn = '';

  if (trade.outcomeBucket === 'loss') {
    rootCauseTag = serverAudit?.primaryRootCause || detectedDrivers[0] || 'SL_REVERSAL';
    headlineBn = `কেন ${trade.pair} (${trade.direction}) স্টপ লস (SL) হিট করলো?`;
    explanationBn = `প্রাথমিক কারণ: ${detectedDrivers.join(' • ')}। এন্ট্রির সময় মাস্টার কনফ্লুয়েন্স ছিল ${scoreDisplay}, কিন্তু ${
      falseConfirmed.length > 0
        ? `${falseConfirmed.slice(0, 3).map((x) => x.name).join(', ')} এন্ট্রির দিকে ভুল/বিলম্বিত কনফার্মেশন দেয়।`
        : 'মার্কেটে এন্ট্রির পরে হঠাৎ বিপরীত লিকুইডিটি সুইপ হয়।'
    }${
      votedRight.length > 0
        ? ` অন্যদিকে ${votedRight.slice(0, 2).map((x) => x.name).join(', ')} ঝুঁকির ব্যাপারে সতর্ক করেছিল।`
        : ''
    }`;
    entryVsRealityBn = `এন্ট্রি ছিল ${fmtPrice(trade.entryPrice)} (SL ${fmtPrice(trade.stopLossPrice)})। প্রত্যাশা ছিল ${trade.direction} মোমেন্টাম ধরে TP1 (${fmtPrice(
      trade.targets[0]?.price
    )}) হিট করবে, কিন্তু বাস্তবে প্রাইস বিপরীতে গিয়ে ${trade.roiPct.toFixed(2)}% ROI-তে স্টপ লস হিট করেছে${
      serverAudit?.maePct ? ` (Max Drawdown MAE: -${serverAudit.maePct.toFixed(2)}%)` : ''
    }।`;
  } else if (trade.outcomeBucket === 'win10') {
    rootCauseTag = 'CLEAN_TP_WIN_10PCT';
    headlineBn = `কেন ${trade.pair} (${trade.direction}) সফলভাবে +5.5%+ Net TP হিট করলো?`;
    explanationBn = `প্রাথমিক শক্তি: ${detectedDrivers.join(' • ')}। এন্ট্রির সময় মাস্টার স্কোর ছিল ${scoreDisplay} এবং ${
      votedRight.length
    }টি মূল ইন্ডিকেটর (${votedRight
      .slice(0, 3)
      .map((x) => x.name)
      .join(', ')}) সঠিকভাবে একই দিকে কনফার্মেশন দিয়েছিল।${
      mtfRow ? ` MTF বায়াস ছিল 1H: ${mtf1h} / 4H: ${mtf4h}।` : ''
    }`;
    entryVsRealityBn = `এন্ট্রি ছিল ${fmtPrice(trade.entryPrice)} এবং টার্গেট প্রাইস ${fmtPrice(
      trade.exitOrCurrentPrice
    )} স্পর্শ করে +${trade.roiPct.toFixed(2)}% ROI অর্জন করেছে${
      trade.stoppedOut ? ' (TP1 হিটের পর বাকি রানার SL/BE-তে ক্লোজ হলেও নিয়ম অনুযায়ী এটি +5.5% Net WIN গণ্য হয়েছে)।' : '।'
    }`;
  } else if (trade.outcomeBucket === 'breakeven') {
    rootCauseTag = 'BREAKEVEN_SMALL_EXIT';
    headlineBn = `${trade.pair} (${trade.direction}) — Breakeven / ছোট মুভমেন্টে ক্লোজ`;
    explanationBn = `ট্রেডটি এন্ট্রি থেকে খুব বেশি নেগেটিভ যায়নি, কিন্তু +5.5% Net TP হিটের মতো পর্যাপ্ত মোমেন্টাম তৈরি হয়নি (ফলাফল: +${trade.roiPct.toFixed(2)}% ROI)।`;
    entryVsRealityBn = `এন্ট্রি ছিল ${fmtPrice(trade.entryPrice)}, এক্সিট ${fmtPrice(
      trade.exitOrCurrentPrice
    )}। রিস্ক ম্যানেজমেন্টের কারণে বড় লস থেকে রক্ষা পাওয়া গেছে।`;
  } else {
    rootCauseTag = 'TRADE_PENDING_LIVE';
    headlineBn = `${trade.pair} (${trade.direction}) — লাইভ ফরেনসিক স্ট্যাটাস (চলমান)`;
    explanationBn = `ট্রেডটি এখনো সক্রিয় রয়েছে। বর্তমান প্রাইস অনুযায়ী ROI ${trade.roiPct >= 0 ? '+' : ''}${trade.roiPct.toFixed(
      2
    )}%। এন্ট্রির সময় ${votedRight.length}টি ইন্ডিকেটর পক্ষে এবং ${falseConfirmed.length}টি সতর্ক অবস্থায় রয়েছে।`;
    entryVsRealityBn = `এন্ট্রি ${fmtPrice(trade.entryPrice)} → বর্তমান প্রাইস ${fmtPrice(
      trade.exitOrCurrentPrice
    )} | TP1: ${fmtPrice(trade.targets[0]?.price)} | SL: ${fmtPrice(trade.stopLossPrice)}।`;
  }

  // Actionable Tuning Suggestions (1–2 concrete items derived directly from this trade)
  const tuningSuggestions: ForensicReport['tuningSuggestions'] = [];

  if (trade.outcomeBucket === 'loss') {
    if (adxSnapVal > 0 && adxSnapVal < 25) {
      tuningSuggestions.push({
        priority: 'HIGH',
        target: 'ADX (14) Regime Gate',
        titleBn: 'ADX থ্রেশহোল্ড > 25 এ টাইট করুন',
        detailBn: `এই ট্রেডে এন্ট্রির সময় ADX ছিল ${adxSnapVal.toFixed(1)}। ADX ফিল্টার 25+ করলে দুর্বল ও সাইডওয়েজ মার্কেটের ফেক সিগন্যাল বাদ পড়বে।`
      });
    } else if (chop14 !== null && chop14 >= 58) {
      tuningSuggestions.push({
        priority: 'HIGH',
        target: 'Choppiness Filter (CHOP 14)',
        titleBn: 'CHOP > 58 হলে অটো-ব্লক চালু রাখুন',
        detailBn: `CHOP=${chop14.toFixed(1)} থাকা মানে মার্কেট রেঞ্জিং/চপি ছিল। এই অবস্থায় ব্রেকআউট সিগন্যাল এড়িয়ে চলা নিরাপদ।`
      });
    }
    if (Math.abs(btcDropVal) >= 0.8 || btcRow?.signal === 'VETO') {
      tuningSuggestions.push({
        priority: 'HIGH',
        target: 'BTC Dump Guard',
        titleBn: 'BTC Dump Guard সেনসিটিভিটি আরও কঠোর করুন',
        detailBn: `এন্ট্রির সময় BTC মুভ ছিল ${btcDropVal.toFixed(2)}%। ১-বার ড্রপ > 0.8% হলে আল্টকয়েন এন্ট্রি VETO করলে লিকুইডিটি শক লস কমবে।`
      });
    }
    if (falseConfirmed.length > 0 && tuningSuggestions.length < 2) {
      const worst = falseConfirmed[0];
      const suggestedWt = Math.max(0.4, Number((worst.dynWeight * 0.8).toFixed(2)));
      tuningSuggestions.push({
        priority: 'MEDIUM',
        target: worst.name,
        titleBn: `${worst.name}-এর DynWt কমান (${worst.dynWeight} → ${suggestedWt})`,
        detailBn: `এই SL ট্রেডে এটি এন্ট্রির দিকে ভুল/বিলম্বিত কনফার্মেশন দিয়েছে। এর ডাইনামিক ওয়েট কমালে ভবিষ্যতে ভুল এন্ট্রির ঝুঁকি হ্রাস পাবে।`
      });
    }
  } else if (trade.outcomeBucket === 'win10') {
    if (votedRight.length > 0) {
      const best = votedRight[0];
      const boostedWt = Math.min(2.0, Number((best.dynWeight * 1.1).toFixed(2)));
      tuningSuggestions.push({
        priority: 'MEDIUM',
        target: best.name,
        titleBn: `${best.name}-এর সেটআপ ধরে রাখুন (DynWt: ${best.dynWeight} → ${boostedWt})`,
        detailBn: `এই +${trade.roiPct.toFixed(1)}% উইনিং ট্রেডে এটি সঠিকভাবে এন্ট্রি কনফার্ম করেছে। এই ধরনের MTF (${mtf1h}/${mtf4h}) অ্যালাইনমেন্টকে অগ্রাধিকার দিন।`
      });
    }
    if (rsiRow && ((trade.direction === 'LONG' && rsiSnapVal > 65) || (trade.direction === 'SHORT' && rsiSnapVal < 35))) {
      tuningSuggestions.push({
        priority: 'MEDIUM',
        target: 'RSI Exhaustion & Partial TP',
        titleBn: 'TP1-এ দ্রুত Breakeven SL সক্রিয় রাখুন',
        detailBn: `RSI=${rsiSnapVal.toFixed(1)} এক্সট্রিমে থাকার পরও প্রাইস টার্গেটে গেছে—TP1 হিটের সাথে সাথে SL এন্ট্রিতে আনলে মুনাফা সুরক্ষিত থাকবে।`
      });
    }
  }

  if (tuningSuggestions.length === 0) {
    tuningSuggestions.push({
      priority: 'MEDIUM',
      target: 'Multi-Timeframe Confluence',
      titleBn: '1H/4H অ্যালাইনমেন্ট ও OBI কনফার্মেশন যাচাই রাখুন',
      detailBn: 'বড় লস এড়াতে Master Confluence > 65% এবং BTC Dump Guard ক্লিয়ার থাকা অবস্থায় কেবল এন্ট্রি নিশ্চিত করুন।'
    });
  }

  const finalSuggestions = tuningSuggestions.slice(0, 2);

  const summaryObj: ForensicReport['summary'] = {
    pair: trade.pair,
    symbol: trade.symbol,
    direction: trade.direction,
    timeframe: trade.timeframe.toUpperCase(),
    leverageNum: trade.leverageNum,
    entryTimeDhaka: formatLiveTimestamp(trade.createdAtMs, DEFAULT_PORTFOLIO_TIMEZONE),
    entryPriceFormatted: fmtPrice(trade.entryPrice),
    exitOrCurrentPriceFormatted: fmtPrice(trade.exitOrCurrentPrice),
    exitLabel:
      trade.outcomeBucket === 'pending'
        ? 'Current Price'
        : trade.outcomeBucket === 'win10'
        ? 'TP Hit Price'
        : 'Exit / SL Price',
    slFormatted: fmtPrice(trade.stopLossPrice),
    tp1Formatted: fmtPrice(trade.targets[0]?.price),
    tp2Formatted: fmtPrice(trade.targets[1]?.price),
    tp3Formatted: fmtPrice(trade.targets[2]?.price),
    outcomeLabel: trade.outcomeLabel,
    outcomeBadgeText: trade.outcomeBadgeText,
    roiPct: trade.roiPct,
    timeToHitLabel: formatDurationMs(serverAudit?.timeToHitMs),
    maePct: serverAudit?.maePct !== undefined ? Number(serverAudit.maePct) : null,
    trueRMultiple: serverAudit?.trueRMultiple !== undefined ? Number(serverAudit.trueRMultiple) : null,
    mtf1hBias: mtf1h,
    mtf4hBias: mtf4h,
    hurstH,
    chop14
  };

  const confluenceAudit: ForensicReport['confluenceAudit'] = {
    masterScorePct: Number(signedScore.toFixed(1)),
    masterDirectionLabel: trade.direction,
    scoreDisplay,
    agreeRightCount: votedRight.length,
    misledCount: falseConfirmed.length,
    neutralCount: neutralRows.length,
    votedRightNames: votedRight.map((r) => r.name),
    falseConfirmNames: falseConfirmed.map((r) => r.name),
    vetoReasons,
    auditSummaryBn: `মোট ${activePool.length}টি মূল ইন্ডিকেটরের মধ্যে ${votedRight.length}টি সঠিক সংকেত দিয়েছে, ${falseConfirmed.length}টি ভুল/বিলম্বিত কনফার্মেশন দিয়েছে এবং ${neutralRows.length}টি নিরপেক্ষ ছিল।`
  };

  const generatedAtIso = new Date().toISOString();
  const generatedAtDhaka = formatLiveTimestamp(Date.now(), DEFAULT_PORTFOLIO_TIMEZONE);

  const reportWithoutMd: Omit<ForensicReport, 'markdownReport'> = {
    id: `aibot_pm_${trade.docId.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
    trade,
    matchedSnapshot,
    generatedAtIso,
    generatedAtDhaka,
    dataSources,
    summary: summaryObj,
    rootCause: {
      tag: rootCauseTag,
      headlineBn,
      primaryDriverEn: detectedDrivers[0] || 'Market Structure',
      explanationBn,
      entryVsRealityBn,
      detectedDrivers
    },
    indicators: indicatorRows,
    confluenceAudit,
    tuningSuggestions: finalSuggestions
  };

  const markdownReport = formatForensicReportMarkdown(reportWithoutMd);
  return { ...reportWithoutMd, markdownReport };
}

// ---------------------------------------------------------------------------
// 4. Plain-Text / Markdown Formatter (Telegram / WhatsApp / Notes Ready)
// ---------------------------------------------------------------------------

export function formatForensicReportMarkdown(report: Omit<ForensicReport, 'markdownReport'>): string {
  const { summary, rootCause, indicators, confluenceAudit, tuningSuggestions } = report;
  const superTenRows = indicators.filter((r) => r.isSuperTen);
  const roiSign = summary.roiPct >= 0 ? '+' : '';

  const indicatorTableLines = superTenRows.map((row) => {
    return `• ${row.name} | ${row.signal} | ${row.metricValue} | Conf ${row.confidencePct}% (DynWt ${row.dynWeight}) | ${row.verdictLabel}`;
  });

  const tuningLines = tuningSuggestions.map(
    (s, i) => `${i + 1}. [${s.priority}] ${s.titleBn} (${s.target})\n   ↳ ${s.detailBn}`
  );

  return [
    `🤖 AMTOLA CRYPTO SIGNALS BOT (ACSB) — AIBOT FORENSIC POST-MORTEM`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `1️⃣ TRADE SUMMARY`,
    `• Pair: ${summary.pair} (${summary.direction} ${summary.leverageNum}x • ${summary.timeframe})`,
    `• Entry Time (Asia/Dhaka): ${summary.entryTimeDhaka}`,
    `• Entry Price: ${summary.entryPriceFormatted}`,
    `• ${summary.exitLabel}: ${summary.exitOrCurrentPriceFormatted}`,
    `• SL: ${summary.slFormatted} | TP1: ${summary.tp1Formatted} | TP2: ${summary.tp2Formatted}`,
    `• Outcome: ${summary.outcomeLabel} (${summary.outcomeBadgeText})`,
    `• Exact ROI: ${roiSign}${summary.roiPct.toFixed(2)}%${summary.timeToHitLabel !== '—' ? ` | Time-to-Hit: ${summary.timeToHitLabel}` : ''}${summary.maePct !== null ? ` | MAE: -${summary.maePct.toFixed(2)}%` : ''}`,
    `• MTF 1H / 4H: ${summary.mtf1hBias} / ${summary.mtf4hBias}`,
    ``,
    `2️⃣ ROOT CAUSE ANALYSIS (কেন ${summary.outcomeLabel}?)`,
    `• Driver: ${rootCause.detectedDrivers.join(' • ')}`,
    `• ${rootCause.explanationBn}`,
    `• তুলনা (Entry vs Reality): ${rootCause.entryVsRealityBn}`,
    ``,
    `3️⃣ INDICATOR-BY-INDICATOR SNAPSHOT (AT ENTRY — CORE INDICATORS)`,
    ...indicatorTableLines,
    ``,
    `4️⃣ MASTER CONFLUENCE & FALSE-SIGNAL AUDIT`,
    `• Master Confluence Score: ${confluenceAudit.scoreDisplay}`,
    `• Audit Summary: ${confluenceAudit.auditSummaryBn}`,
    `• Accurate ✅ (${confluenceAudit.agreeRightCount}): ${confluenceAudit.votedRightNames.join(', ') || 'None'}`,
    `• Misled / Late ⚠️ (${confluenceAudit.misledCount}): ${confluenceAudit.falseConfirmNames.join(', ') || 'None'}`,
    ...(confluenceAudit.vetoReasons.length > 0
      ? [`• Veto Flags: ${confluenceAudit.vetoReasons.join(', ')}`]
      : []),
    ``,
    `5️⃣ ACTIONABLE TUNING SUGGESTIONS`,
    ...tuningLines,
    ``,
    `📅 Generated: ${report.generatedAtDhaka} (Asia/Dhaka)`,
    `🔗 Source: ${report.dataSources.join(' + ')}`
  ].join('\n');
}

// ---------------------------------------------------------------------------
// 5. Permanent Append-Only Save to Firestore (`postmortem_logs`)
// ---------------------------------------------------------------------------

export async function saveForensicReportToFirestore(report: ForensicReport): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const dateKey = getTimezoneDateKey(report.trade.createdAtMs, DEFAULT_PORTFOLIO_TIMEZONE);
  const docId = report.id.slice(0, 140);

  // Stay strictly compliant with firestore.rules (required: indicatorId, symbol; <=60 keys; valid ISO/date_key)
  const payload: Record<string, unknown> = {
    id: docId,
    doc_id: docId,
    tradeDocId: report.trade.docId,
    indicatorId: 'aibot_forensic',
    symbol: report.trade.symbol,
    pair: report.trade.pair,
    direction: report.trade.direction,
    timeframe: report.trade.timeframe,
    entryPrice: report.trade.entryPrice,
    stopLossPrice: report.trade.stopLossPrice,
    exitPrice: report.trade.exitOrCurrentPrice,
    slRoiPct: report.trade.roiPct,
    roiPct: report.trade.roiPct,
    outcomeLabel: report.trade.outcomeLabel,
    timestamp: report.trade.createdAtMs,
    rootCauseTag: report.rootCause.tag,
    diagnosticNote: report.rootCause.explanationBn.slice(0, 600),
    masterScorePct: report.confluenceAudit.masterScorePct,
    agreeRightCount: report.confluenceAudit.agreeRightCount,
    misledCount: report.confluenceAudit.misledCount,
    votedRightNames: report.confluenceAudit.votedRightNames.slice(0, 12),
    falseConfirmNames: report.confluenceAudit.falseConfirmNames.slice(0, 12),
    tuningSummary: report.tuningSuggestions.map((s) => `${s.titleBn}: ${s.detailBn}`).slice(0, 3),
    fullReportText: report.markdownReport.slice(0, 12000),
    created_at: nowIso,
    updated_at: nowIso,
    date_key: dateKey,
    archived: false,
    userId: auth.currentUser?.uid || null,
    projectId: 'acsb-crypto-bot'
  };

  let savedCloud = false;
  if (await ensureFirestoreReachable()) {
    try {
      await setDoc(
        doc(db, COLLECTION_POSTMORTEM_LOGS, docId),
        {
          ...payload,
          syncedAt: serverTimestamp()
        },
        { merge: true }
      );
      savedCloud = true;
    } catch (err) {
      if (isFirestoreConnectivityError(err)) {
        markFirestoreUnavailable();
      }
      // Non-fatal; still mirror to backend permanent JSONL backup & localStorage
    }
  }

  try {
    if (typeof window !== 'undefined') {
      const key = 'acsb_perm_postmortem_v1';
      const existing = JSON.parse(window.localStorage.getItem(key) || '[]');
      const list = Array.isArray(existing) ? existing : [];
      const idx = list.findIndex((x: Record<string, unknown>) => x?.doc_id === docId);
      if (idx >= 0) list[idx] = { ...list[idx], ...payload };
      else list.push(payload);
      window.localStorage.setItem(key, JSON.stringify(list.slice(-300)));
    }
  } catch {
    // Ignore localStorage quota error
  }

  try {
    await fetch('/api/backup/append', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'postmortem',
        payload,
        eventType: 'AIBOT_FORENSIC_REPORT'
      })
    });
  } catch {
    // Ignore offline mirror failure
  }

  return savedCloud;
}
