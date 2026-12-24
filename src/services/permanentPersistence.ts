/**
 * Permanent, append-only dual-layer persistence for ACSB.
 * - Primary cloud store: Supabase PostgreSQL (`signals_history`) — soft-archive only.
 * - Secondary backup: Backend append-only JSONL logs (`/api/backup/append`).
 * - Offline resilience: localStorage cache + automatic reconnect sync queue.
 */
import {
  supabase,
  isSupabaseConfigured,
  TABLE_SIGNALS_HISTORY,
  normalizeSignalDirection,
  normalizeSignalStatus
} from '../lib/supabase';
import { DEFAULT_PORTFOLIO_TIMEZONE, getTimezoneDateKey, classifyTradeOutcome } from '../utils/tradeOutcome';

export const COLLECTION_SIGNALS_HISTORY = 'signals_history';
export const COLLECTION_TRADES_PORTFOLIO = 'signals_history';
export const COLLECTION_INDICATOR_SETTINGS = 'indicator_settings';
export const COLLECTION_POSTMORTEM_LOGS = 'postmortem_logs';

const LS_SIGNALS_KEY = 'acsb_perm_signals_v1';
const LS_TRADES_KEY = 'acsb_perm_trades_v1';
const LS_POSTMORTEM_KEY = 'acsb_perm_postmortem_v1';
const LS_SETTINGS_KEY = 'acsb_perm_settings_v1';
const LS_SYNC_QUEUE_KEY = 'acsb_perm_sync_queue_v1';

const MAX_LOCAL_CACHE_RECORDS = 500;
const MAX_QUEUE_SIZE = 200;

export interface PermanentBackupStatus {
  signalsLines: number;
  uniqueSignals: number;
  tradesLines: number;
  uniqueTrades: number;
  postmortemLines: number;
  settingsSnapshots: number;
  files?: {
    signals: string;
    trades: string;
    postmortem: string;
    settings: string;
  };
  offlineCached?: {
    signals: number;
    trades: number;
    postmortem: number;
    queuedWrites: number;
  };
}

interface PendingQueueEntry {
  collection: string;
  docId: string;
  data: Record<string, unknown>;
  queuedAt: string;
}

// In-memory deduplication to protect Firestore quota during live polling/price ticks
const writtenSignalSignatures = new Set<string>();
const writtenTradeSignatures = new Map<string, string>();
const writtenPostMortemIds = new Set<string>();
let lastSettingsSignature = '';
let onlineListenerRegistered = false;
let isFlushingQueue = false;

export function buildDeterministicDocId(symbol: string, timeframe = '15m', timestampMs?: number): string {
  const sym = String(symbol || 'UNKNOWN')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const tf = String(timeframe || '15m')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  const ts =
    typeof timestampMs === 'number' && Number.isFinite(timestampMs) && timestampMs > 0
      ? Math.floor(timestampMs)
      : Date.now();
  return `${sym}_${tf}_${ts}`;
}

function sanitizeForFirestore(value: unknown, depth = 0): unknown {
  if (depth > 6) return null;
  if (value === undefined) return null;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (Array.isArray(value)) {
    return value.slice(0, 150).map((item) => sanitizeForFirestore(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = sanitizeForFirestore(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

function readLocalArray(key: string): Record<string, unknown>[] {
  try {
    if (typeof window === 'undefined') return [];
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function upsertLocalRecord(key: string, docId: string, record: Record<string, unknown>): void {
  try {
    if (typeof window === 'undefined') return;
    const list = readLocalArray(key);
    const idx = list.findIndex((item) => item.doc_id === docId || (record.id && item.id === record.id));
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...record };
    } else {
      list.push(record);
    }
    // Keep newest bounded slice in browser localStorage only (backend JSONL & Firestore keep 100% forever)
    const bounded = list.length > MAX_LOCAL_CACHE_RECORDS ? list.slice(-MAX_LOCAL_CACHE_RECORDS) : list;
    window.localStorage.setItem(key, JSON.stringify(bounded));
  } catch {
    // Ignore localStorage quota failure
  }
}

function readSyncQueue(): PendingQueueEntry[] {
  try {
    if (typeof window === 'undefined') return [];
    const raw = window.localStorage.getItem(LS_SYNC_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeSyncQueue(queue: PendingQueueEntry[]): void {
  try {
    if (typeof window === 'undefined') return;
    const bounded = queue.length > MAX_QUEUE_SIZE ? queue.slice(-MAX_QUEUE_SIZE) : queue;
    window.localStorage.setItem(LS_SYNC_QUEUE_KEY, JSON.stringify(bounded));
  } catch {
    // Ignore quota failure
  }
}

function enqueueOfflineWrite(collection: string, docId: string, data: Record<string, unknown>): void {
  const queue = readSyncQueue();
  const idx = queue.findIndex((q) => q.collection === collection && q.docId === docId);
  const entry: PendingQueueEntry = {
    collection,
    docId,
    data,
    queuedAt: new Date().toISOString()
  };
  if (idx >= 0) {
    queue[idx] = entry;
  } else {
    queue.push(entry);
  }
  writeSyncQueue(queue);
}

async function appendToBackendLog(
  type: 'signal' | 'trade' | 'postmortem' | 'settings',
  payload: Record<string, unknown>,
  eventType: string
): Promise<boolean> {
  try {
    if (typeof window === 'undefined') return false;
    const res = await fetch('/api/backup/append', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, payload, eventType })
    });
    return res.ok;
  } catch {
    return false;
  }
}

function toSupabaseRow(data: Record<string, unknown>, docId: string): Record<string, unknown> | null {
  const direction = normalizeSignalDirection(data.direction);
  if (!direction) return null;
  const entryPrice = Number(data.entryPrice ?? data.entry_price ?? 0);
  const slPrice = Number(data.stopLossPrice ?? data.sl_price ?? 0);
  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(slPrice) || slPrice <= 0) {
    return null;
  }
  const targets = Array.isArray(data.targets) ? (data.targets as Array<Record<string, unknown>>) : [];
  const highestTpHit = Number(data.highestTpHit ?? 0);
  const slHit = Boolean(data.stoppedOut || data.sl_hit);
  const archived = Boolean(data.archived || data.isClosedHistory || slHit);
  const status = normalizeSignalStatus(data.status ?? data.status_label, {
    slHit,
    highestTpHit,
    archived,
    entryHit: Boolean(data.entryHit ?? true)
  });

  return {
    id: String(data.id || docId),
    symbol: String(data.symbol || '').toUpperCase(),
    timeframe: String(data.timeframe || '15m'),
    direction,
    status,
    date_key: String(data.date_key || getTimezoneDateKey(Date.now(), DEFAULT_PORTFOLIO_TIMEZONE)),
    entry_price: entryPrice,
    sl_price: slPrice,
    tp1_price: Number(targets[0]?.price ?? data.tp1_price ?? 0) || null,
    tp2_price: Number(targets[1]?.price ?? data.tp2_price ?? 0) || null,
    tp3_price: Number(targets[2]?.price ?? data.tp3_price ?? 0) || null,
    leverage: Number(data.leverageNum ?? data.leverage ?? 10),
    roi_pct: Number(data.display_roi_pct ?? data.roi_pct ?? 0),
    mae_pct: Number(data.mae_pct ?? 0),
    mfe_pct: Number(data.mfe_pct ?? 0),
    score: (() => {
      const n = Number(data.score ?? data.master_score_pct ?? 0);
      return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
    })(),
    archived,
    raw_data: sanitizeForFirestore(data) as Record<string, unknown>,
    created_at: typeof data.created_at === 'string' ? data.created_at : new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
}

async function writeFirestoreSafe(
  collection: string,
  docId: string,
  data: Record<string, unknown>
): Promise<boolean> {
  // Only mirror signals/trades to Supabase `signals_history`; settings/postmortem stay in local JSONL backup
  if (collection !== COLLECTION_SIGNALS_HISTORY && collection !== COLLECTION_TRADES_PORTFOLIO) {
    return true;
  }
  if (!isSupabaseConfigured || !supabase) {
    return false;
  }
  const row = toSupabaseRow(data, docId);
  if (!row) return false;
  try {
    const { error } = await supabase
      .from(TABLE_SIGNALS_HISTORY)
      .upsert(row, { onConflict: 'id' });
    if (error) {
      // RLS may intentionally restrict writes to service_role (bot_worker.js) — fail quietly without queue spam
      if (!/row-level security|permission denied|42501/i.test(error.message)) {
        enqueueOfflineWrite(collection, docId, data);
      }
      return false;
    }
    return true;
  } catch {
    enqueueOfflineWrite(collection, docId, data);
    return false;
  }
}

export async function flushPendingSyncQueue(): Promise<number> {
  if (isFlushingQueue || typeof window === 'undefined') return 0;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 0;
  if (!isSupabaseConfigured || !supabase) return 0;

  const queue = readSyncQueue();
  if (queue.length === 0) return 0;

  isFlushingQueue = true;
  let flushed = 0;
  const remaining: PendingQueueEntry[] = [];

  try {
    for (const item of queue) {
      if (item.collection !== COLLECTION_SIGNALS_HISTORY && item.collection !== COLLECTION_TRADES_PORTFOLIO) {
        continue;
      }
      const row = toSupabaseRow(item.data, item.docId);
      if (!row) continue;
      try {
        const { error } = await supabase
          .from(TABLE_SIGNALS_HISTORY)
          .upsert(row, { onConflict: 'id' });
        if (error) {
          if (!/row-level security|permission denied|42501/i.test(error.message)) {
            remaining.push(item);
          }
        } else {
          flushed += 1;
        }
      } catch {
        remaining.push(item);
      }
    }
    writeSyncQueue(remaining);
  } finally {
    isFlushingQueue = false;
  }

  return flushed;
}

export function ensureOnlineSyncListener(): void {
  if (onlineListenerRegistered || typeof window === 'undefined') return;
  onlineListenerRegistered = true;
  window.addEventListener('online', () => {
    void flushPendingSyncQueue();
  });
  // Attempt a single non-blocking replay on startup if anything was queued while offline
  setTimeout(() => {
    void flushPendingSyncQueue();
  }, 2500);
}

/**
 * Persists a generated signal snapshot (`LONG` / `SHORT` / `NEUTRAL` / `VETOED`)
 * with Super Ten indicator values and Master Confluence Score.
 */
export async function persistSignalHistory(
  signal: {
    symbol: string;
    timeframe?: string;
    statusLabel: string;
    direction?: string;
    scorePct: number;
    agreeLong?: number;
    agreeShort?: number;
    directionalTotal?: number;
    vetoReasons?: string[];
    timestampMs?: number;
    risk?: Record<string, unknown> | null;
    indicators?: Record<string, unknown> | null;
    source?: string;
  }
): Promise<boolean> {
  ensureOnlineSyncListener();
  const nowMs = signal.timestampMs && signal.timestampMs > 0 ? signal.timestampMs : Date.now();
  const timeframe = signal.timeframe || '15m';
  const dateKey = getTimezoneDateKey(nowMs, DEFAULT_PORTFOLIO_TIMEZONE);
  const dedupSig = `${signal.symbol}_${signal.statusLabel}_${Math.round(signal.scorePct)}_${dateKey}`;
  if (writtenSignalSignatures.has(dedupSig)) {
    return false;
  }
  writtenSignalSignatures.add(dedupSig);

  const docId = buildDeterministicDocId(signal.symbol, timeframe, nowMs);
  const createdIso = new Date(nowMs).toISOString();
  const record: Record<string, unknown> = {
    id: docId,
    doc_id: docId,
    symbol: String(signal.symbol || '').toUpperCase(),
    timeframe,
    status_label: signal.statusLabel,
    direction: signal.direction || signal.statusLabel,
    master_score_pct: Number.isFinite(signal.scorePct) ? Number(signal.scorePct) : 0,
    agree_long: signal.agreeLong ?? 0,
    agree_short: signal.agreeShort ?? 0,
    directional_total: signal.directionalTotal ?? 0,
    veto_reasons: Array.isArray(signal.vetoReasons) ? signal.vetoReasons : [],
    risk: signal.risk ?? null,
    super_ten_indicators: signal.indicators ?? null,
    source: signal.source || 'SUPER_TEN_LIVE',
    created_at: createdIso,
    updated_at: new Date().toISOString(),
    date_key: dateKey,
    archived: false
  };

  upsertLocalRecord(LS_SIGNALS_KEY, docId, record);
  const [okCloud] = await Promise.all([
    writeFirestoreSafe(COLLECTION_SIGNALS_HISTORY, docId, record),
    appendToBackendLog('signal', record, 'SUPER_TEN_SNAPSHOT')
  ]);
  return okCloud;
}

/**
 * Persists an opened, pending, TP, SL, or closed trade into `trades_portfolio`
 * with strict deduplication so unchanged price ticks do not spam Firestore writes.
 */
export async function persistTradePortfolio(
  trade: {
    id: string;
    symbol: string;
    pair: string;
    direction: 'LONG' | 'SHORT';
    timeframe?: string;
    entryPrice: number;
    stopLossPrice: number;
    leverageNum?: number;
    highestTpHit?: number;
    stoppedOut?: boolean;
    stoppedOutRoiPct?: number;
    status?: string;
    isClosedHistory?: boolean;
    closedRoiPct?: number;
    score?: number;
    riskReward?: string;
    reasonBreakdown?: string;
    createdAtMs?: number;
    lockedStatus?: 'WIN_10_ROI' | 'LOSS_SL';
    lockedAtMs?: number;
    lockedPrice?: number;
    lockedRoiPct?: number;
    hit10PctRoi?: boolean;
    hit10PctAt?: string | null;
    slHitBefore10?: boolean;
    summaryBucket?: 'PENDING' | 'ROI_10_PLUS' | 'LOSS' | 'SL_5_NET';
    targets?: Array<{
      level: number;
      label?: string;
      price?: number;
      expectedRoiPct?: number;
      hit?: boolean;
      hitAt?: number;
      hitRoiPct?: number;
    }>;
  },
  livePrice?: number
): Promise<boolean> {
  ensureOnlineSyncListener();
  if (!trade || !trade.id || !trade.symbol) return false;

  const outcome = classifyTradeOutcome(trade);
  const hit10 = Boolean(
    trade.hit10PctRoi ||
      trade.summaryBucket === 'ROI_10_PLUS' ||
      trade.lockedStatus === 'WIN_10_ROI' ||
      outcome.isTenPercentWin
  );
  const slBefore10 = hit10
    ? false
    : Boolean(
        trade.slHitBefore10 ||
          trade.summaryBucket === 'LOSS' ||
          trade.summaryBucket === 'SL_5_NET' ||
          trade.stoppedOut ||
          trade.lockedStatus === 'LOSS_SL'
      );
  const summaryBucket: 'PENDING' | 'ROI_10_PLUS' | 'LOSS' | 'SL_5_NET' = hit10
    ? 'ROI_10_PLUS'
    : slBefore10
    ? trade.summaryBucket === 'SL_5_NET'
      ? 'SL_5_NET'
      : 'LOSS'
    : 'PENDING';
  const dedupSignature = `${trade.status || ''}|${trade.lockedStatus || ''}|${summaryBucket}|${trade.highestTpHit || 0}|${trade.stoppedOut ? 1 : 0}|${trade.isClosedHistory ? 1 : 0}|${outcome.bucket}|${Math.round(outcome.displayRoiPct * 10)}`;
  if (writtenTradeSignatures.get(trade.id) === dedupSignature) {
    return false;
  }
  writtenTradeSignatures.set(trade.id, dedupSignature);

  const createdMs = trade.createdAtMs && trade.createdAtMs > 0 ? trade.createdAtMs : Date.now();
  const timeframe = trade.timeframe || '15m';
  const docId = trade.id.includes('_') ? trade.id : buildDeterministicDocId(trade.symbol, timeframe, createdMs);
  const dateKey = getTimezoneDateKey(createdMs, DEFAULT_PORTFOLIO_TIMEZONE);
  const nowIso = new Date().toISOString();

  const record: Record<string, unknown> = {
    id: trade.id,
    doc_id: docId,
    symbol: trade.symbol.toUpperCase(),
    pair: trade.pair,
    direction: trade.direction,
    timeframe,
    entryPrice: trade.entryPrice,
    stopLossPrice: trade.stopLossPrice,
    live_price: typeof livePrice === 'number' && livePrice > 0 ? livePrice : null,
    leverageNum: trade.leverageNum ?? 20,
    leverage: trade.leverageNum ?? 20,
    hit_10_pct_roi: hit10,
    hit_10_pct_at: hit10 ? trade.hit10PctAt || (trade.lockedAtMs ? new Date(trade.lockedAtMs).toISOString() : nowIso) : null,
    sl_hit_before_10: slBefore10,
    summary_bucket: summaryBucket,
    highestTpHit: trade.highestTpHit ?? 0,
    stoppedOut: Boolean(trade.stoppedOut),
    stoppedOutRoiPct: trade.stoppedOutRoiPct ?? null,
    locked_status: hit10 ? 'WIN_10_ROI' : slBefore10 ? 'LOSS_SL' : null,
    lockedStatus: hit10 ? 'WIN_10_ROI' : slBefore10 ? 'LOSS_SL' : null,
    lockedAtMs: trade.lockedAtMs ?? null,
    lockedPrice: trade.lockedPrice ?? null,
    lockedRoiPct: trade.lockedRoiPct ?? null,
    status: trade.isClosedHistory ? 'CLOSED' : trade.status || 'MONITORING',
    raw_status: trade.status || 'MONITORING',
    outcome_bucket: outcome.bucket,
    is_ten_percent_win: hit10,
    display_roi_pct: outcome.displayRoiPct,
    badge_text: outcome.badgeText,
    isClosedHistory: Boolean(trade.isClosedHistory),
    closedRoiPct: trade.closedRoiPct ?? null,
    score: trade.score ?? 0,
    riskReward: trade.riskReward ?? '',
    reasonBreakdown: trade.reasonBreakdown ?? '',
    targets: Array.isArray(trade.targets) ? trade.targets : [],
    created_at: new Date(createdMs).toISOString(),
    updated_at: nowIso,
    date_key: dateKey,
    archived: Boolean(trade.isClosedHistory)
  };

  upsertLocalRecord(LS_TRADES_KEY, docId, record);
  const [okCloud] = await Promise.all([
    writeFirestoreSafe(COLLECTION_TRADES_PORTFOLIO, docId, record),
    appendToBackendLog('trade', record, trade.isClosedHistory ? 'TRADE_CLOSED' : 'TRADE_STATE_UPDATE')
  ]);
  return okCloud;
}

/**
 * Mirrors saved indicator tuning parameters, SUPER TEN toggles, and dynamic weights
 * into `indicator_settings` + backend JSONL + localStorage.
 */
export async function persistIndicatorSettings(state: {
  version: number;
  regimeAutoPauseEnabled: boolean;
  indicators: unknown[];
  autoTuneLogs: unknown[];
  updatedAt: number;
}): Promise<boolean> {
  ensureOnlineSyncListener();
  const docId = 'global_terminal';
  const nowMs = state.updatedAt || Date.now();
  const sig = `${docId}_${state.updatedAt}_${state.indicators.length}_${state.regimeAutoPauseEnabled}`;
  if (lastSettingsSignature === sig) return false;
  lastSettingsSignature = sig;

  const dateKey = getTimezoneDateKey(nowMs, DEFAULT_PORTFOLIO_TIMEZONE);
  const record: Record<string, unknown> = {
    id: `${docId}_${nowMs}`,
    doc_id: docId,
    version: state.version,
    regimeAutoPauseEnabled: state.regimeAutoPauseEnabled,
    indicators: state.indicators,
    autoTuneLogs: state.autoTuneLogs,
    updatedAt: nowMs,
    created_at: new Date(nowMs).toISOString(),
    updated_at: new Date().toISOString(),
    date_key: dateKey,
    archived: false
  };

  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LS_SETTINGS_KEY, JSON.stringify(record));
    }
  } catch {
    // Ignore localStorage quota failure
  }

  const [okCloud] = await Promise.all([
    writeFirestoreSafe(COLLECTION_INDICATOR_SETTINGS, docId, record),
    appendToBackendLog('settings', record, 'INDICATOR_SETTINGS_SAVED')
  ]);
  return okCloud;
}

/**
 * Append-only persistence for Failed Signals & Root Cause post-mortem entries.
 */
export async function persistPostMortemLogs(
  entries: Array<{
    id: string;
    indicatorId: string;
    pair: string;
    symbol: string;
    direction: 'LONG' | 'SHORT';
    timeframe: string;
    entryPrice: number;
    stopLossPrice: number;
    slRoiPct: number;
    timestamp: number;
    rootCauseTag: string;
    diagnosticNote: string;
  }>
): Promise<number> {
  ensureOnlineSyncListener();
  if (!Array.isArray(entries) || entries.length === 0) return 0;

  let savedCount = 0;
  for (const entry of entries) {
    if (!entry?.id || writtenPostMortemIds.has(entry.id)) continue;
    writtenPostMortemIds.add(entry.id);

    const ts = entry.timestamp && entry.timestamp > 0 ? entry.timestamp : Date.now();
    const record: Record<string, unknown> = {
      ...entry,
      doc_id: entry.id,
      created_at: new Date(ts).toISOString(),
      updated_at: new Date().toISOString(),
      date_key: getTimezoneDateKey(ts, DEFAULT_PORTFOLIO_TIMEZONE),
      archived: false
    };

    upsertLocalRecord(LS_POSTMORTEM_KEY, entry.id, record);
    await Promise.all([
      writeFirestoreSafe(COLLECTION_POSTMORTEM_LOGS, entry.id, record),
      appendToBackendLog('postmortem', record, 'POSTMORTEM_LOG')
    ]);
    savedCount += 1;
  }

  return savedCount;
}

export function getOfflineBackupCounts(): {
  signals: number;
  trades: number;
  postmortem: number;
  queuedWrites: number;
} {
  return {
    signals: readLocalArray(LS_SIGNALS_KEY).length,
    trades: readLocalArray(LS_TRADES_KEY).length,
    postmortem: readLocalArray(LS_POSTMORTEM_KEY).length,
    queuedWrites: readSyncQueue().length
  };
}

export async function fetchBackupStatus(): Promise<PermanentBackupStatus> {
  const offlineCached = getOfflineBackupCounts();
  try {
    const res = await fetch('/api/backup/status');
    if (res.ok) {
      const json = (await res.json()) as PermanentBackupStatus;
      return {
        ...json,
        offlineCached
      };
    }
  } catch {
    // Fall back to local cache counts
  }
  return {
    signalsLines: offlineCached.signals,
    uniqueSignals: offlineCached.signals,
    tradesLines: offlineCached.trades,
    uniqueTrades: offlineCached.trades,
    postmortemLines: offlineCached.postmortem,
    settingsSnapshots: 0,
    offlineCached
  };
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function triggerFileDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Downloads a complete permanent backup in JSON or CSV format from `/api/backup/export`,
 * with automatic fallback to the browser's permanent localStorage cache if offline.
 */
export async function downloadFullBackup(format: 'json' | 'csv'): Promise<{ ok: boolean; source: 'server' | 'offline_cache'; filename: string }> {
  const dateKey = getTimezoneDateKey(Date.now(), DEFAULT_PORTFOLIO_TIMEZONE);
  const filename = `acsb-full-backup-${dateKey}.${format}`;

  try {
    const res = await fetch(`/api/backup/export?format=${format}`);
    if (res.ok) {
      const text = await res.text();
      triggerFileDownload(
        text,
        filename,
        format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8'
      );
      return { ok: true, source: 'server', filename };
    }
  } catch {
    // Offline fallback below
  }

  // Fallback directly from cached permanent localStorage records
  const signals = readLocalArray(LS_SIGNALS_KEY);
  const trades = readLocalArray(LS_TRADES_KEY);
  const postmortems = readLocalArray(LS_POSTMORTEM_KEY);
  let settings: unknown = null;
  try {
    const raw = window.localStorage.getItem(LS_SETTINGS_KEY);
    if (raw) settings = JSON.parse(raw);
  } catch {
    // Ignore parse failure
  }

  if (format === 'json') {
    const bundle = {
      exported_at: new Date().toISOString(),
      date_key: dateKey,
      time_zone: DEFAULT_PORTFOLIO_TIMEZONE,
      project: 'AMTOLA CRYPTO SIGNALS BOT (ACSB)',
      append_only: true,
      source: 'offline_cache',
      signals_history: signals,
      trades_portfolio: trades,
      postmortem_logs: postmortems,
      indicator_settings: settings
    };
    triggerFileDownload(JSON.stringify(bundle, null, 2), filename, 'application/json;charset=utf-8');
    return { ok: true, source: 'offline_cache', filename };
  }

  const headers = [
    'id',
    'doc_id',
    'date_key',
    'created_at',
    'updated_at',
    'symbol',
    'pair',
    'direction',
    'timeframe',
    'status',
    'outcome_bucket',
    'display_roi_pct',
    'entryPrice',
    'stopLossPrice',
    'leverageNum',
    'highestTpHit',
    'stoppedOut',
    'score',
    'riskReward'
  ];
  const rows = [headers.join(',')];
  for (const t of trades) {
    rows.push(headers.map((h) => escapeCsvCell(t[h])).join(','));
  }
  triggerFileDownload(rows.join('\n'), filename, 'text/csv;charset=utf-8');
  return { ok: true, source: 'offline_cache', filename };
}
