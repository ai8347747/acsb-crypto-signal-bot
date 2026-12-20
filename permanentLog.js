/**
 * Append-only local JSONL persistence for ACSB (AMTOLA CRYPTO SIGNALS BOT).
 * Never truncates, overwrites, or deletes historical records.
 *
 * Files written inside ./data/:
 *   - permanent_signals.jsonl   (every generated signal + indicator snapshot)
 *   - permanent_trades.jsonl    (every opened, updated, TP, SL, closed trade event)
 *   - permanent_postmortem.jsonl (every Failed Signal / Root Cause entry)
 *   - permanent_settings.jsonl  (indicator tuning & SUPER TEN settings snapshots)
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DATA_DIR = path.resolve(__dirname, 'data');
export const PERMANENT_SIGNALS_FILE = path.join(DATA_DIR, 'permanent_signals.jsonl');
export const PERMANENT_TRADES_FILE = path.join(DATA_DIR, 'permanent_trades.jsonl');
export const PERMANENT_POSTMORTEM_FILE = path.join(DATA_DIR, 'permanent_postmortem.jsonl');
export const PERMANENT_SETTINGS_FILE = path.join(DATA_DIR, 'permanent_settings.jsonl');
export const DEFAULT_TIMEZONE = 'Asia/Dhaka';

export function getDateKeyDhaka(ms = Date.now(), timeZone = DEFAULT_TIMEZONE) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date(ms));
    const y = parts.find((p) => p.type === 'year')?.value || '1970';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}-${m}-${d}`;
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

export function buildDeterministicId(symbol, timeframe, timestampMs) {
  const sym = String(symbol || 'UNKNOWN')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const tf = String(timeframe || '15m')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  const ts = Number.isFinite(Number(timestampMs)) && Number(timestampMs) > 0
    ? Math.floor(Number(timestampMs))
    : Date.now();
  return `${sym}_${tf}_${ts}`;
}

async function appendJsonLine(filePath, record) {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  const line = `${JSON.stringify(record)}\n`;
  await fsp.appendFile(filePath, line, { encoding: 'utf8', flag: 'a' });
}

function readJsonlSync(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  if (!raw.trim()) return [];
  const out = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {
      // Skip malformed partial line without destroying remaining history
    }
  }
  return out;
}

function enrichRecord(payload, eventType, fallbackIdPrefix = 'rec') {
  const nowMs = Date.now();
  const createdMs = Number(payload?.createdAtMs || payload?.openedAt || payload?.timestamp || nowMs);
  const createdIso = typeof payload?.created_at === 'string'
    ? payload.created_at
    : new Date(Number.isFinite(createdMs) && createdMs > 0 ? createdMs : nowMs).toISOString();
  const updatedIso = new Date(nowMs).toISOString();
  const docId =
    typeof payload?.doc_id === 'string' && payload.doc_id
      ? payload.doc_id
      : payload?.symbol
      ? buildDeterministicId(payload.symbol, payload.timeframe || '15m', createdMs)
      : `${fallbackIdPrefix}_${createdMs}`;
  const recordId =
    typeof payload?.id === 'string' && payload.id ? payload.id : docId;

  return {
    ...payload,
    id: recordId,
    doc_id: docId,
    event_type: eventType,
    created_at: createdIso,
    updated_at: updatedIso,
    date_key: getDateKeyDhaka(Number.isFinite(createdMs) && createdMs > 0 ? createdMs : nowMs),
    updated_date_key: getDateKeyDhaka(nowMs),
    archived: false
  };
}

export async function appendPermanentSignal(signal, eventType = 'SIGNAL_GENERATED') {
  try {
    const entry = enrichRecord(signal, eventType, 'sig');
    await appendJsonLine(PERMANENT_SIGNALS_FILE, entry);
    return entry;
  } catch (err) {
    console.error('[PermanentLog] appendPermanentSignal failed:', err?.message || err);
    return null;
  }
}

export async function appendPermanentTrade(trade, eventType = 'TRADE_UPDATE') {
  try {
    const entry = enrichRecord(trade, eventType, 'trd');
    await appendJsonLine(PERMANENT_TRADES_FILE, entry);
    return entry;
  } catch (err) {
    console.error('[PermanentLog] appendPermanentTrade failed:', err?.message || err);
    return null;
  }
}

export async function appendPermanentPostMortem(log, eventType = 'POSTMORTEM_LOG') {
  try {
    const entry = enrichRecord(log, eventType, 'pm');
    await appendJsonLine(PERMANENT_POSTMORTEM_FILE, entry);
    return entry;
  } catch (err) {
    console.error('[PermanentLog] appendPermanentPostMortem failed:', err?.message || err);
    return null;
  }
}

export async function appendPermanentSettings(settings, eventType = 'SETTINGS_SAVED') {
  try {
    const entry = enrichRecord(settings, eventType, 'cfg');
    await appendJsonLine(PERMANENT_SETTINGS_FILE, entry);
    return entry;
  } catch (err) {
    console.error('[PermanentLog] appendPermanentSettings failed:', err?.message || err);
    return null;
  }
}

/**
 * Idempotently seeds permanent_signals.jsonl & permanent_trades.jsonl from existing
 * data/signals-state.json on startup WITHOUT deleting or overwriting anything.
 */
export async function seedPermanentLogsFromState() {
  try {
    await fsp.mkdir(DATA_DIR, { recursive: true });
    const stateFile = path.join(DATA_DIR, 'signals-state.json');
    if (!fs.existsSync(stateFile)) return { seededSignals: 0, seededTrades: 0 };

    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const active = Array.isArray(parsed?.activeSignals) ? parsed.activeSignals : [];
    const closed = Array.isArray(parsed?.closedSignals) ? parsed.closedSignals : [];

    const existingSigIds = new Set(
      readJsonlSync(PERMANENT_SIGNALS_FILE).map((r) => String(r?.id || r?.doc_id || ''))
    );
    const existingTradeKeys = new Set(
      readJsonlSync(PERMANENT_TRADES_FILE).map((r) => `${r?.id || r?.doc_id}|${r?.status || ''}`)
    );

    let seededSignals = 0;
    let seededTrades = 0;

    for (const s of [...active, ...closed]) {
      if (!s || typeof s !== 'object') continue;
      const sid = String(s.id || '');
      if (sid && !existingSigIds.has(sid)) {
        await appendPermanentSignal(s, 'SEED_FROM_STATE');
        existingSigIds.add(sid);
        seededSignals += 1;
      }
      const tKey = `${sid}|${s.status || ''}`;
      if (sid && !existingTradeKeys.has(tKey)) {
        const isClosed = Boolean(s.stoppedOut || s.highestTpHit >= 8 || closed.includes(s));
        await appendPermanentTrade(
          { ...s, isClosedHistory: isClosed },
          isClosed ? 'SEED_TRADE_CLOSED' : 'SEED_TRADE_ACTIVE'
        );
        existingTradeKeys.add(tKey);
        seededTrades += 1;
      }
    }

    return { seededSignals, seededTrades };
  } catch (err) {
    console.error('[PermanentLog] seedPermanentLogsFromState failed:', err?.message || err);
    return { seededSignals: 0, seededTrades: 0 };
  }
}

export function getPermanentBackupStatus() {
  const signals = readJsonlSync(PERMANENT_SIGNALS_FILE);
  const trades = readJsonlSync(PERMANENT_TRADES_FILE);
  const postmortems = readJsonlSync(PERMANENT_POSTMORTEM_FILE);
  const settings = readJsonlSync(PERMANENT_SETTINGS_FILE);

  const uniqueSignalIds = new Set(signals.map((r) => r.id || r.doc_id).filter(Boolean));
  const uniqueTradeIds = new Set(trades.map((r) => r.id || r.doc_id).filter(Boolean));

  return {
    signalsLines: signals.length,
    uniqueSignals: uniqueSignalIds.size,
    tradesLines: trades.length,
    uniqueTrades: uniqueTradeIds.size,
    postmortemLines: postmortems.length,
    settingsSnapshots: settings.length,
    files: {
      signals: 'data/permanent_signals.jsonl',
      trades: 'data/permanent_trades.jsonl',
      postmortem: 'data/permanent_postmortem.jsonl',
      settings: 'data/permanent_settings.jsonl'
    }
  };
}

export function buildFullBackupBundle() {
  const signals = readJsonlSync(PERMANENT_SIGNALS_FILE);
  const trades = readJsonlSync(PERMANENT_TRADES_FILE);
  const postmortems = readJsonlSync(PERMANENT_POSTMORTEM_FILE);
  const settingsHistory = readJsonlSync(PERMANENT_SETTINGS_FILE);

  // Deduplicate latest state snapshot per trade ID while keeping full event log
  const latestTradesById = new Map();
  for (const t of trades) {
    const key = t?.id || t?.doc_id;
    if (key) latestTradesById.set(key, t);
  }

  let signalsState = null;
  let confluenceState = null;
  let portfolioSettings = null;
  try {
    const p = path.join(DATA_DIR, 'signals-state.json');
    if (fs.existsSync(p)) signalsState = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    // Ignore optional snapshot read failure
  }
  try {
    const p = path.join(DATA_DIR, 'confluence-state.json');
    if (fs.existsSync(p)) confluenceState = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    // Ignore optional snapshot read failure
  }
  try {
    const p = path.join(DATA_DIR, 'portfolio-settings.json');
    if (fs.existsSync(p)) portfolioSettings = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    // Ignore optional snapshot read failure
  }

  const nowMs = Date.now();
  return {
    exported_at: new Date(nowMs).toISOString(),
    date_key: getDateKeyDhaka(nowMs),
    time_zone: DEFAULT_TIMEZONE,
    project: 'AMTOLA CRYPTO SIGNALS BOT (ACSB)',
    append_only: true,
    counts: {
      signals_events: signals.length,
      trade_events: trades.length,
      unique_trades: latestTradesById.size,
      postmortem_logs: postmortems.length,
      settings_snapshots: settingsHistory.length
    },
    signals_history: signals,
    trades_portfolio: Array.from(latestTradesById.values()),
    trades_event_log: trades,
    postmortem_logs: postmortems,
    indicator_settings_history: settingsHistory,
    current_state: {
      signals_state: signalsState,
      confluence_state: confluenceState,
      portfolio_settings: portfolioSettings
    }
  };
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildTradesCsvExport() {
  const bundle = buildFullBackupBundle();
  const headers = [
    'id',
    'doc_id',
    'date_key',
    'created_at',
    'updated_at',
    'event_type',
    'symbol',
    'pair',
    'direction',
    'timeframe',
    'status',
    'entryPrice',
    'stopLossPrice',
    'leverageNum',
    'highestTpHit',
    'stoppedOut',
    'stoppedOutRoiPct',
    'score',
    'riskReward',
    'reasonBreakdown'
  ];

  const rows = [headers.join(',')];
  for (const t of bundle.trades_portfolio) {
    rows.push(headers.map((h) => escapeCsvCell(t[h])).join(','));
  }
  return rows.join('\n');
}
