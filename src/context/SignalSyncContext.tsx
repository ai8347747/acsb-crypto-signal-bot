import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { ScannedCoin, AcsbSignal, TOP_50_SCANNED_COINS, computeSignalRiskMetrics } from '../data/scannerData';
import { useBinancePrices, PriceTick } from '../hooks/useBinancePrices';
import {
  verifyAndTestTelegramConnection,
  sendTelegramHtmlMessage,
  formatTelegramSignalHtml,
  formatTelegramTpSlAlertHtml,
  normalizeTelegramChatId,
  buildAppSignalDeepLink,
  buildTelegramPostUrl,
  buildNewSignalInlineKeyboard,
  buildFollowUpInlineKeyboard,
  BOT_BRAND_NAME,
  TelegramSendResult
} from '../services/telegramApi';
import {
  showMobileSystemNotification,
  getPriceAlerts,
  savePriceAlerts,
  hasDailySummaryTriggeredToday,
  markDailySummaryTriggeredToday
} from '../services/notifications';
import {
  classifyTradeOutcome,
  classifyTodayLiveTrade,
  computeTenPercentTargetPrice,
  getBestTpHit,
  DEFAULT_PORTFOLIO_TIMEZONE,
  getTimezoneDateKey,
  getTimezoneDayBoundsMs,
  isSignalWithinDayBounds,
  getSignalLatestActivityMs
} from '../utils/tradeOutcome';
import { persistTradePortfolio, ensureOnlineSyncListener, COLLECTION_TRADES_PORTFOLIO } from '../services/permanentPersistence';
import { collection, onSnapshot, query, limit } from 'firebase/firestore';
import { db } from '../lib/firebase';

export type SyncedTradeStatus =
  | 'MONITORING'
  | 'ACTIVE'
  | 'AUTO-TRACKED'
  | 'TP1 HIT ✅'
  | 'TP2 HIT ✅'
  | 'TP3 HIT ✅'
  | 'TP4 HIT ✅'
  | 'TP5 HIT ✅'
  | 'TP6 HIT ✅'
  | 'TP7 HIT ✅'
  | 'TP8 HIT ✅'
  | 'STOPPED OUT';

export interface SyncedTargetLevel {
  level: number; // 1..5
  label: string; // "TP1".."TP5"
  price: number;
  priceFormatted: string;
  expectedRoiPct: number;
  hit: boolean;
  hitAt?: number;
  hitRoiPct?: number;
}

export interface SyncedSignalItem {
  id: string;
  symbol: string;       // e.g. "BTCUSDT"
  pair: string;         // e.g. "BTC/USDT"
  direction: 'LONG' | 'SHORT';
  leverageNum: number;  // e.g. 20
  leverageLabel: string;// e.g. "Cross 20x"
  entryPrice: number;
  entryRange: string;
  stopLossPrice: number;
  stopLossFormatted: string;
  stopLossDetail: string;
  targets: SyncedTargetLevel[]; // Multi-level TP1 to TP5
  extraTargets: Array<{ targetNum: number; price: string; roi: string; hit?: boolean }>; // TP6-TP8
  margin: number;
  marginLabel: string;
  positionSizeLabel: string;
  riskReward: string;
  score: number;
  analysisSentiment: 'Bullish' | 'Bearish';
  reasonBreakdown?: string;
  exchange: string;
  timeframe: string;
  createdAtMs: number;
  trackingStartedAtMs: number;
  highestPriceSinceSignal: number;
  lowestPriceSinceSignal: number;
  status: SyncedTradeStatus;
  entryHit?: boolean;
  entryHitAt?: number;
  highestTpHit: number;
  stoppedOut: boolean;
  stoppedOutAt?: number;
  stoppedOutRoiPct?: number;
  anchoredToLive: boolean;
  isClosedHistory?: boolean;
  closedRoiPct?: number;
  source: 'GITHUB_BOT';
  signalCode?: string;
  telegramMessageId?: number | null;
  breakevenActive?: boolean;
  newAlertSent?: boolean;
  tp1AlertSent?: boolean;
  tp2AlertSent?: boolean;
  beAlertSent?: boolean;
  slAlertSent?: boolean;
  lockedStatus?: 'WIN_10_ROI' | 'LOSS_SL';
  lockedAtMs?: number;
  lockedPrice?: number;
  lockedRoiPct?: number;
}

export interface TelegramFeedPost {
  id: string;
  pair: string;
  message: string;
  profitText: string;
  periodText: string;
  timestamp: string;
  type: 'TP' | 'SL' | 'ENTRY' | 'TEST';
  channel?: string;
  deliveryStatus?: 'Delivered' | 'Error';
  errorMessage?: string;
  messageId?: number;
  latencyMs?: number;
}

export type TelegramConnectionStatus = 'CONNECTED' | 'ERROR' | 'DISCONNECTED';

export type PortfolioFilterMode =
  | 'all'
  | 'tp'
  | 'sl'
  | 'breakeven'
  | 'profit10'
  | 'loss10'
  | 'pending'
  | 'today_all'
  | 'today_tp'
  | 'today_sl'
  | 'today_pending'
  | 'today_breakeven';

interface SignalSyncContextValue {
  syncedSignals: SyncedSignalItem[];
  closedSignals: SyncedSignalItem[];
  allPortfolioSignals: SyncedSignalItem[];
  roi10Signals: SyncedSignalItem[];
  breakevenSignals: SyncedSignalItem[];
  pendingSignals: SyncedSignalItem[];
  allTpHitSignals: SyncedSignalItem[];
  allSlHitSignals: SyncedSignalItem[];
  todayDateKey: string;
  todayAllSignals: SyncedSignalItem[];
  todayWin10Signals: SyncedSignalItem[];
  todayLossSignals: SyncedSignalItem[];
  todayPendingSignals: SyncedSignalItem[];
  todayBreakevenSignals: SyncedSignalItem[];
  todayProfit10Signals: SyncedSignalItem[];
  todayLoss10Signals: SyncedSignalItem[];
  portfolioFilter: PortfolioFilterMode;
  setPortfolioFilter: (mode: PortfolioFilterMode) => void;
  isSyncingGitHub: boolean;
  firestoreReady: boolean;
  lastGitHubSyncAt: string | null;
  gitHubSyncError: string | null;
  syncFromGitHub: (forceReplace?: boolean) => Promise<number>;
  telegramFeed: TelegramFeedPost[];
  telegramBotToken: string;
  setTelegramBotToken: (token: string) => void;
  connectedChannel: string;
  setConnectedChannel: (channel: string) => void;
  telegramConnectionStatus: TelegramConnectionStatus;
  telegramBotUsername: string | null;
  telegramLastError: string | null;
  autoForwardSignals: boolean;
  setAutoForwardSignals: (enabled: boolean) => void;
  autoForwardTpSl: boolean;
  setAutoForwardTpSl: (enabled: boolean) => void;
  includeRiskMetrics: boolean;
  setIncludeRiskMetrics: (enabled: boolean) => void;
  testTelegramConnection: (tokenOverride?: string, channelOverride?: string) => Promise<TelegramSendResult>;
  disconnectTelegram: () => void;
  broadcastSignalToTelegram: (acsbSig: AcsbSignal) => Promise<TelegramSendResult>;
  prices: Record<string, PriceTick>;
  isConnected: boolean;
  isWebSocketActive: boolean;
  pollError: string | null;
  getLivePrice: (coinOrPair: string) => number;
  getPriceData: (coinOrPair: string) => PriceTick | undefined;
  refetchNow: () => Promise<void>;
  pushSignalForCoin: (coin: ScannedCoin, customTimestampMs?: number, source?: string) => SyncedSignalItem | null;
  receiveNextLiveSignal: () => Promise<number>;
  removeSyncedSignal: (id: string) => void;
  resetSyncedSignals: () => Promise<number>;
  toAcsbSignalFormat: (sig: SyncedSignalItem) => AcsbSignal;
}

const GITHUB_SIGNALS_STATE_URL =
  'https://raw.githubusercontent.com/ai8347747/acsb-crypto-signal-bot/main/data/signals-state.json';

const LEGACY_SIGNAL_STORAGE_KEYS = [
  'acsb_synced_signals_v1',
  'acsb_synced_signals_v2',
  'acsb_synced_signals_v3',
  'acsb_signals',
  'signals'
];

const STORAGE_TG_FEED_KEY = 'acsb_synced_tg_feed_v3';
const STORAGE_TG_BOT_TOKEN_KEY = 'acsb_tg_bot_token_v1';
const STORAGE_TG_CHANNEL_KEY = 'acsb_tg_channel_v2';
const STORAGE_TG_STATUS_KEY = 'acsb_tg_conn_status_v1';
const STORAGE_TG_BOT_USER_KEY = 'acsb_tg_bot_username_v1';
const STORAGE_TG_AUTO_SIGNALS_KEY = 'acsb_tg_auto_signals_v1';
const STORAGE_TG_AUTO_TPSL_KEY = 'acsb_tg_auto_tpsl_v1';
const STORAGE_TG_RISK_METRICS_KEY = 'acsb_tg_risk_metrics_v1';

// Exact individual target / stop-loss ROI % formula:
// LONG:  ((targetPrice - entryPrice) / entryPrice) * leverage * 100
// SHORT: ((entryPrice - targetPrice) / entryPrice) * leverage * 100
export function computeLevelRoiPct(
  direction: 'LONG' | 'SHORT',
  entryPrice: number,
  targetPrice: number,
  leverageNum: number
): number {
  if (!entryPrice || !targetPrice || !leverageNum || entryPrice <= 0 || targetPrice <= 0 || leverageNum <= 0) {
    return 0;
  }
  const diffPct =
    direction === 'LONG'
      ? (targetPrice - entryPrice) / entryPrice
      : (entryPrice - targetPrice) / entryPrice;
  return diffPct * leverageNum * 100;
}

// Format price dynamically based on magnitude
export function formatDynamicPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '0.00';
  if (p >= 1000) {
    return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  } else if (p >= 1) {
    return p.toFixed(2);
  } else if (p >= 0.01) {
    return p.toFixed(5);
  } else {
    return p.toFixed(7);
  }
}

// Live Elapsed Period Formatter (e.g., "2 days 4 hours", "15m 30s", "42s")
export function formatElapsedPeriod(createdAtMs: number, nowMs: number = Date.now()): string {
  if (!Number.isFinite(createdAtMs) || createdAtMs <= 0) {
    return '—';
  }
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

function clearLegacySignalStorage() {
  try {
    for (const key of LEGACY_SIGNAL_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors
  }
}

function isValidTelegramPost(item: unknown): item is TelegramFeedPost {
  if (!item || typeof item !== 'object') return false;
  const p = item as Record<string, unknown>;
  return typeof p.id === 'string' && typeof p.pair === 'string' && typeof p.message === 'string';
}

function readBoolStorage(key: string, defaultVal: boolean): boolean {
  try {
    const val = localStorage.getItem(key);
    if (val === 'true') return true;
    if (val === 'false') return false;
  } catch {
    // Ignore storage error
  }
  return defaultVal;
}

function parseSignalTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Convert Unix seconds to milliseconds if needed
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric < 1e12 ? numeric * 1000 : numeric;
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return null;
}

const STORAGE_LOCKED_OUTCOMES_KEY = 'acsb_locked_trade_outcomes_v1';

interface LockedOutcomeEntry {
  status: 'WIN_10_ROI' | 'LOSS_SL';
  lockedAtMs: number;
  lockedPrice: number;
  lockedRoiPct: number;
}

function readLockedOutcomeMap(): Record<string, LockedOutcomeEntry> {
  try {
    const raw = localStorage.getItem(STORAGE_LOCKED_OUTCOMES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, LockedOutcomeEntry>) : {};
  } catch {
    return {};
  }
}

function saveLockedOutcomeEntry(signalId: string, entry: LockedOutcomeEntry): void {
  if (!signalId) return;
  try {
    const map = readLockedOutcomeMap();
    // Strictly immutable: never overwrite an already-locked outcome
    if (map[signalId]?.status === 'WIN_10_ROI' || map[signalId]?.status === 'LOSS_SL') return;
    map[signalId] = entry;
    localStorage.setItem(STORAGE_LOCKED_OUTCOMES_KEY, JSON.stringify(map));
  } catch {
    // Ignore localStorage quota error
  }
}

function getLocalDateKey(date: Date = new Date()): string {
  return getTimezoneDateKey(date.getTime(), DEFAULT_PORTFOLIO_TIMEZONE);
}

function mapGitHubSignalToSyncedItem(raw: Record<string, unknown>): SyncedSignalItem | null {
  if (
    typeof raw.id !== 'string' ||
    typeof raw.symbol !== 'string' ||
    typeof raw.pair !== 'string' ||
    (raw.direction !== 'LONG' && raw.direction !== 'SHORT') ||
    typeof raw.entryPrice !== 'number' ||
    raw.entryPrice <= 0 ||
    typeof raw.stopLossPrice !== 'number' ||
    raw.stopLossPrice <= 0 ||
    !Array.isArray(raw.targets) ||
    raw.targets.length === 0
  ) {
    return null;
  }

  const direction = raw.direction;
  const leverageNum = typeof raw.leverageNum === 'number' && raw.leverageNum > 0 ? raw.leverageNum : 20;
  const margin = typeof raw.margin === 'number' && raw.margin > 0 ? raw.margin : 50;
  const entryPrice = raw.entryPrice;
  const stopLossPrice = raw.stopLossPrice;

  const rawTargets = raw.targets as Array<Record<string, unknown>>;
  const fiveTargets: SyncedTargetLevel[] = rawTargets.slice(0, 5).map((t, idx) => {
    const level = typeof t.level === 'number' ? t.level : idx + 1;
    const price = typeof t.price === 'number' ? t.price : entryPrice;
    const priceFormatted =
      typeof t.priceFormatted === 'string' ? t.priceFormatted : formatDynamicPrice(price);
    const expectedRoiPct = computeLevelRoiPct(direction, entryPrice, price, leverageNum);
    const hit = Boolean(t.hit);
    const hitAt = typeof t.hitAtMs === 'number' ? t.hitAtMs : typeof t.hitAt === 'number' ? t.hitAt : undefined;
    return {
      level,
      label: typeof t.label === 'string' ? t.label : `TP${level}`,
      price,
      priceFormatted,
      expectedRoiPct,
      hit,
      hitAt,
      hitRoiPct: hit ? expectedRoiPct : undefined
    };
  });

  const extraTargets = rawTargets.slice(5, 8).map((t, idx) => {
    const level = typeof t.level === 'number' ? t.level : idx + 6;
    const price = typeof t.price === 'number' ? t.price : entryPrice;
    const priceFormatted =
      typeof t.priceFormatted === 'string' ? t.priceFormatted : formatDynamicPrice(price);
    const roiPct = computeLevelRoiPct(direction, entryPrice, price, leverageNum);
    return {
      targetNum: level,
      price: priceFormatted,
      roi: `+${roiPct.toFixed(1)}% ROI`,
      hit: Boolean(t.hit)
    };
  });

  const tp3Price = fiveTargets[2]?.price || entryPrice;
  const riskMetrics = computeSignalRiskMetrics({
    avgEntry: entryPrice,
    stoplossPrice: stopLossPrice,
    tp3Price,
    leverageNum,
    positionSizeUsd: margin * leverageNum
  });

  const parsedCreatedAtMs =
    parseSignalTimestampMs(raw.createdAtMs) ??
    parseSignalTimestampMs(raw.createdAt) ??
    parseSignalTimestampMs(raw.generatedAtMs) ??
    parseSignalTimestampMs(raw.generatedAt) ??
    parseSignalTimestampMs(raw.timestamp);
  const createdAtMs = parsedCreatedAtMs ?? 0;
  const lastCheckedAtMs = parseSignalTimestampMs(raw.lastCheckedAtMs) ?? createdAtMs;
  const highestPriceSinceSignal =
    typeof raw.highestPriceSinceSignal === 'number' && raw.highestPriceSinceSignal > 0
      ? raw.highestPriceSinceSignal
      : entryPrice;
  const lowestPriceSinceSignal =
    typeof raw.lowestPriceSinceSignal === 'number' && raw.lowestPriceSinceSignal > 0
      ? raw.lowestPriceSinceSignal
      : entryPrice;

  const hasRawExtremes =
    typeof raw.highestPriceSinceSignal === 'number' &&
    raw.highestPriceSinceSignal > 0 &&
    typeof raw.lowestPriceSinceSignal === 'number' &&
    raw.lowestPriceSinceSignal > 0;
  const straddledEntry =
    hasRawExtremes &&
    (highestPriceSinceSignal !== entryPrice || lowestPriceSinceSignal !== entryPrice) &&
    highestPriceSinceSignal >= entryPrice * 0.998 &&
    lowestPriceSinceSignal <= entryPrice * 1.002;

  const highestTpHit = typeof raw.highestTpHit === 'number' ? raw.highestTpHit : 0;
  const stoppedOut = Boolean(raw.stoppedOut);
  const entryHit = Boolean(raw.entryHit) || Boolean(raw.entryTelegramSent) || highestTpHit > 0 || stoppedOut || straddledEntry;
  const entryHitAt =
    parseSignalTimestampMs(raw.entryHitAtMs) ??
    parseSignalTimestampMs(raw.entryHitAt) ??
    (entryHit ? (createdAtMs > 0 ? createdAtMs : lastCheckedAtMs > 0 ? lastCheckedAtMs : undefined) : undefined);
  const stoppedOutAt =
    parseSignalTimestampMs(raw.stoppedOutAtMs) ??
    parseSignalTimestampMs(raw.stoppedOutAt) ??
    undefined;

  const status: SyncedTradeStatus = stoppedOut
    ? 'STOPPED OUT'
    : highestTpHit > 0
    ? (`TP${highestTpHit} HIT ✅` as SyncedTradeStatus)
    : 'MONITORING';

  const rawLocked =
    raw.lockedStatus === 'WIN_10_ROI' || raw.lockedStatus === 'LOSS_SL'
      ? raw.lockedStatus
      : raw.locked_status === 'WIN_10_ROI' || raw.locked_status === 'LOSS_SL'
      ? raw.locked_status
      : undefined;
  const localLock = readLockedOutcomeMap()[raw.id];
  const lockedStatus = localLock?.status ?? rawLocked;
  const lockedAtMs =
    localLock?.lockedAtMs ??
    (typeof raw.lockedAtMs === 'number' && raw.lockedAtMs > 0 ? raw.lockedAtMs : undefined);
  const lockedPrice =
    localLock?.lockedPrice ??
    (typeof raw.lockedPrice === 'number' && raw.lockedPrice > 0 ? raw.lockedPrice : undefined);
  const lockedRoiPct =
    localLock?.lockedRoiPct ??
    (typeof raw.lockedRoiPct === 'number' && Number.isFinite(raw.lockedRoiPct) ? raw.lockedRoiPct : undefined);

  return {
    id: raw.id,
    symbol: raw.symbol.toUpperCase(),
    pair: raw.pair,
    direction,
    leverageNum,
    leverageLabel: typeof raw.leverageLabel === 'string' ? raw.leverageLabel : `Cross ${leverageNum}x`,
    entryPrice,
    entryRange: typeof raw.entryRange === 'string' ? raw.entryRange : formatDynamicPrice(entryPrice),
    stopLossPrice,
    stopLossFormatted:
      typeof raw.stopLossFormatted === 'string' ? raw.stopLossFormatted : formatDynamicPrice(stopLossPrice),
    stopLossDetail: riskMetrics.stopLossDetail,
    targets: fiveTargets,
    extraTargets,
    margin,
    marginLabel: typeof raw.marginLabel === 'string' ? raw.marginLabel : `$${margin.toFixed(2)} (Cross ${leverageNum}x)`,
    positionSizeLabel: riskMetrics.positionSizeLabel,
    riskReward: riskMetrics.riskRewardLabel,
    score: typeof raw.score === 'number' ? raw.score : 75,
    analysisSentiment:
      raw.analysisSentiment === 'Bearish' || direction === 'SHORT' ? 'Bearish' : 'Bullish',
    reasonBreakdown: typeof raw.reasonBreakdown === 'string' ? raw.reasonBreakdown : undefined,
    exchange: typeof raw.exchange === 'string' ? raw.exchange : 'Binance / Bybit / OKX',
    timeframe: typeof raw.timeframe === 'string' ? raw.timeframe : '1H',
    createdAtMs,
    trackingStartedAtMs: Math.max(createdAtMs, lastCheckedAtMs),
    highestPriceSinceSignal,
    lowestPriceSinceSignal,
    status,
    entryHit,
    entryHitAt,
    highestTpHit,
    stoppedOut,
    stoppedOutAt,
    stoppedOutRoiPct: stoppedOut
      ? computeLevelRoiPct(direction, entryPrice, stopLossPrice, leverageNum)
      : undefined,
    anchoredToLive: true,
    source: 'GITHUB_BOT',
    signalCode: typeof raw.signalCode === 'string' ? raw.signalCode : undefined,
    telegramMessageId:
      typeof raw.telegramMessageId === 'number' && Number.isFinite(raw.telegramMessageId) && raw.telegramMessageId > 0
        ? Math.floor(raw.telegramMessageId)
        : null,
    breakevenActive: Boolean(raw.breakevenActive),
    newAlertSent: Boolean(raw.newAlertSent ?? raw.entryTelegramSent),
    tp1AlertSent: Boolean(raw.tp1AlertSent),
    tp2AlertSent: Boolean(raw.tp2AlertSent),
    beAlertSent: Boolean(raw.beAlertSent),
    slAlertSent: Boolean(raw.slAlertSent ?? raw.slTelegramSent),
    lockedStatus,
    lockedAtMs,
    lockedPrice,
    lockedRoiPct
  };
}

const SignalSyncContext = createContext<SignalSyncContextValue | undefined>(undefined);

export const SignalSyncProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Never load stale signals from localStorage — start empty and hydrate strictly from GitHub signals-state.json
  const [syncedSignals, setSyncedSignals] = useState<SyncedSignalItem[]>(() => {
    clearLegacySignalStorage();
    return [];
  });
  const [closedSignals, setClosedSignals] = useState<SyncedSignalItem[]>([]);
  const [portfolioFilter, setPortfolioFilter] = useState<PortfolioFilterMode>('all');
  const [todayDateKey, setTodayDateKey] = useState<string>(() => getLocalDateKey());
  const [isSyncingGitHub, setIsSyncingGitHub] = useState<boolean>(true);
  const [firestoreReady, setFirestoreReady] = useState<boolean>(false);
  const [lastGitHubSyncAt, setLastGitHubSyncAt] = useState<string | null>(null);
  const [gitHubSyncError, setGitHubSyncError] = useState<string | null>(null);

  const [telegramFeed, setTelegramFeed] = useState<TelegramFeedPost[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_TG_FEED_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.filter(isValidTelegramPost);
        }
      }
    } catch {
      // Ignore storage read error
    }
    return [];
  });

  const [telegramBotToken, setTelegramBotTokenState] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_TG_BOT_TOKEN_KEY) || '';
    } catch {
      return '';
    }
  });

  const [connectedChannel, setConnectedChannelState] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_TG_CHANNEL_KEY) || '';
    } catch {
      return '';
    }
  });

  const [telegramConnectionStatus, setTelegramConnectionStatus] = useState<TelegramConnectionStatus>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_TG_STATUS_KEY);
      if (saved === 'CONNECTED' || saved === 'ERROR' || saved === 'DISCONNECTED') {
        return saved;
      }
    } catch {
      // Ignore
    }
    return 'DISCONNECTED';
  });

  const [telegramBotUsername, setTelegramBotUsername] = useState<string | null>(() => {
    try {
      return localStorage.getItem(STORAGE_TG_BOT_USER_KEY) || null;
    } catch {
      return null;
    }
  });

  const [telegramLastError, setTelegramLastError] = useState<string | null>(null);

  const [autoForwardSignals, setAutoForwardSignalsState] = useState<boolean>(() =>
    readBoolStorage(STORAGE_TG_AUTO_SIGNALS_KEY, true)
  );
  const [autoForwardTpSl, setAutoForwardTpSlState] = useState<boolean>(() =>
    readBoolStorage(STORAGE_TG_AUTO_TPSL_KEY, true)
  );
  const [includeRiskMetrics, setIncludeRiskMetricsState] = useState<boolean>(() =>
    readBoolStorage(STORAGE_TG_RISK_METRICS_KEY, true)
  );

  const sentAlertsRef = useRef<Set<string>>(new Set());
  const klinesCheckedRef = useRef<Set<string>>(new Set());
  const knownSignalIdsRef = useRef<Set<string>>(new Set());
  const hasInitialSyncRef = useRef<boolean>(false);
  const whaleCooldownRef = useRef<Record<string, number>>({});
  const lastSpotPriceRef = useRef<Record<string, number>>({});

  const setTelegramBotToken = useCallback((token: string) => {
    setTelegramBotTokenState(token);
    try {
      localStorage.setItem(STORAGE_TG_BOT_TOKEN_KEY, token);
    } catch {
      // Ignore quota errors
    }
  }, []);

  const setConnectedChannel = useCallback((channel: string) => {
    setConnectedChannelState(channel);
    try {
      localStorage.setItem(STORAGE_TG_CHANNEL_KEY, channel);
    } catch {
      // Ignore quota errors
    }
  }, []);

  const setAutoForwardSignals = useCallback((enabled: boolean) => {
    setAutoForwardSignalsState(enabled);
    try {
      localStorage.setItem(STORAGE_TG_AUTO_SIGNALS_KEY, String(enabled));
    } catch {
      // Ignore
    }
  }, []);

  const setAutoForwardTpSl = useCallback((enabled: boolean) => {
    setAutoForwardTpSlState(enabled);
    try {
      localStorage.setItem(STORAGE_TG_AUTO_TPSL_KEY, String(enabled));
    } catch {
      // Ignore
    }
  }, []);

  const setIncludeRiskMetrics = useCallback((enabled: boolean) => {
    setIncludeRiskMetricsState(enabled);
    try {
      localStorage.setItem(STORAGE_TG_RISK_METRICS_KEY, String(enabled));
    } catch {
      // Ignore
    }
  }, []);

  const persistConnectionState = useCallback((status: TelegramConnectionStatus, botUser: string | null) => {
    setTelegramConnectionStatus(status);
    setTelegramBotUsername(botUser);
    try {
      localStorage.setItem(STORAGE_TG_STATUS_KEY, status);
      if (botUser) {
        localStorage.setItem(STORAGE_TG_BOT_USER_KEY, botUser);
      } else {
        localStorage.removeItem(STORAGE_TG_BOT_USER_KEY);
      }
    } catch {
      // Ignore
    }
  }, []);

  // Fetch active signals strictly from live Binance market data (/api/signals-state or GitHub data/signals-state.json)
  const syncFromGitHub = useCallback(async (forceReplace = false): Promise<number> => {
    setIsSyncingGitHub(true);
    try {
      let data: any = null;

      // 1. Prioritize live server endpoint populated strictly from Binance public REST API
      try {
        const localRes = await fetch('/api/signals-state', { cache: 'no-store' });
        if (localRes.ok) {
          const localJson = await localRes.json();
          if (localJson && Array.isArray(localJson.activeSignals)) {
            data = localJson;
          }
        }
      } catch {
        // Fallback to GitHub
      }

      // 2. Fallback to GitHub raw file if running in decoupled mode
      if (!data) {
        const url = `${GITHUB_SIGNALS_STATE_URL}?t=${Date.now()}`;
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) {
          throw new Error(`Signals state returned HTTP ${res.status}`);
        }
        data = await res.json();
      }

      const rawActive = Array.isArray(data?.activeSignals) ? data.activeSignals : [];
      const mapped: SyncedSignalItem[] = rawActive
        .map((item: unknown) =>
          item && typeof item === 'object' ? mapGitHubSignalToSyncedItem(item as Record<string, unknown>) : null
        )
        .filter((s: SyncedSignalItem | null): s is SyncedSignalItem => Boolean(s));

      const rawClosed = Array.isArray(data?.closedSignals) ? data.closedSignals : [];
      const mappedClosed: SyncedSignalItem[] = rawClosed
        .map((item: unknown) => {
          if (!item || typeof item !== 'object') return null;
          const parsed = mapGitHubSignalToSyncedItem(item as Record<string, unknown>);
          return parsed ? { ...parsed, isClosedHistory: true } : null;
        })
        .filter((s: SyncedSignalItem | null): s is SyncedSignalItem => Boolean(s));
      setClosedSignals(mappedClosed);

      // Prevent already-hit TP/SL alerts from GitHub from firing duplicate browser alerts
      mapped.forEach(sig => {
        if (sig.stoppedOut) {
          sentAlertsRef.current.add(`${sig.id}-SL`);
        }
        sig.targets.forEach(t => {
          if (t.hit) {
            sentAlertsRef.current.add(`${sig.id}-TP${t.level}`);
          }
        });
      });

      // Notify on newly generated AI signals appearing after initial load
      if (!hasInitialSyncRef.current) {
        hasInitialSyncRef.current = true;
        mapped.forEach(sig => knownSignalIdsRef.current.add(sig.id));
      } else {
        mapped.forEach(sig => {
          if (!knownSignalIdsRef.current.has(sig.id)) {
            knownSignalIdsRef.current.add(sig.id);
            const actionWord = sig.direction === 'LONG' ? 'BUY / LONG' : 'SELL / SHORT';
            void showMobileSystemNotification({
              title: `🚀 New AI Signal: ${sig.pair} (${actionWord})`,
              body: `Entry: ${sig.entryRange} • ${sig.leverageLabel} • Score: ${sig.score}/100`,
              category: 'signal',
              tag: `signal-${sig.id}`
            });
          }
        });
      }

      if (forceReplace) {
        klinesCheckedRef.current.clear();
        setSyncedSignals(mapped);
      } else {
        setSyncedSignals(prev => {
          const prevById = new Map<string, SyncedSignalItem>(prev.map(s => [s.id, s]));
          return mapped.map(gh => {
            const existing = prevById.get(gh.id);
            if (!existing) return gh;

            // Merge live WebSocket progress detected in the browser since the last 5-min GitHub run
            const mergedHigh = Math.max(gh.highestPriceSinceSignal, existing.highestPriceSinceSignal);
            const mergedLow = Math.min(gh.lowestPriceSinceSignal, existing.lowestPriceSinceSignal);
            let highestHit = gh.highestTpHit;
            const mergedTargets = gh.targets.map((t, idx) => {
              const exT = existing.targets[idx];
              const isHit = t.hit || Boolean(exT?.hit);
              if (isHit && t.level > highestHit) {
                highestHit = t.level;
              }
              return {
                ...t,
                hit: isHit,
                hitAt: t.hitAt || exT?.hitAt,
                hitRoiPct: t.hitRoiPct ?? exT?.hitRoiPct
              };
            });
            const stopped = gh.stoppedOut || existing.stoppedOut;
            const entryHit = Boolean(gh.entryHit || existing.entryHit || highestHit > 0);
            const status: SyncedTradeStatus = stopped
              ? 'STOPPED OUT'
              : highestHit > 0
              ? (`TP${highestHit} HIT ✅` as SyncedTradeStatus)
              : 'MONITORING';

            const lockedStatus = existing.lockedStatus ?? gh.lockedStatus;
            const lockedAtMs = existing.lockedStatus ? existing.lockedAtMs : gh.lockedAtMs;
            const lockedPrice = existing.lockedStatus ? existing.lockedPrice : gh.lockedPrice;
            const lockedRoiPct = existing.lockedStatus ? existing.lockedRoiPct : gh.lockedRoiPct;

            return {
              ...gh,
              highestPriceSinceSignal: mergedHigh,
              lowestPriceSinceSignal: mergedLow,
              targets: mergedTargets,
              entryHit,
              entryHitAt: gh.entryHitAt || existing.entryHitAt,
              highestTpHit: highestHit,
              stoppedOut: stopped,
              stoppedOutAt: gh.stoppedOutAt || existing.stoppedOutAt,
              stoppedOutRoiPct: gh.stoppedOutRoiPct ?? existing.stoppedOutRoiPct,
              status,
              lockedStatus,
              lockedAtMs,
              lockedPrice,
              lockedRoiPct
            };
          });
        });
      }

      setLastGitHubSyncAt(typeof data?.lastRunAt === 'string' ? data.lastRunAt : new Date().toISOString());
      setGitHubSyncError(null);
      return mapped.length;
    } catch (err: any) {
      setGitHubSyncError(err?.message || 'Failed to load GitHub signals-state.json');
      return 0;
    } finally {
      setIsSyncingGitHub(false);
    }
  }, []);

  // Clear old cached localStorage signal keys, fetch immediately on app open, and poll every 10s
  useEffect(() => {
    clearLegacySignalStorage();
    ensureOnlineSyncListener();
    syncFromGitHub(true);

    const pollTimer = setInterval(() => {
      const currentKey = getLocalDateKey();
      setTodayDateKey(prev => (prev === currentKey ? prev : currentKey));
      syncFromGitHub(false);
    }, 10_000);

    // Exact BST (UTC+6) midnight rollover check so all 4 summary counts reset cleanly at 00:00:00 BST
    const midnightCheckTimer = setInterval(() => {
      const currentKey = getTimezoneDateKey(Date.now(), DEFAULT_PORTFOLIO_TIMEZONE);
      setTodayDateKey(prev => (prev === currentKey ? prev : currentKey));
    }, 1_000);

    return () => {
      clearInterval(pollTimer);
      clearInterval(midnightCheckTimer);
    };
  }, [syncFromGitHub]);

  // Real-time Firestore onSnapshot sync from GitHub Actions worker (trades_portfolio)
  useEffect(() => {
    let unsub: (() => void) | null = null;
    try {
      const q = query(collection(db, COLLECTION_TRADES_PORTFOLIO), limit(250));
      unsub = onSnapshot(
        q,
        (snapshot) => {
          const liveActive: SyncedSignalItem[] = [];
          const liveClosed: SyncedSignalItem[] = [];

          snapshot.forEach((docSnap) => {
            const raw = docSnap.data() as Record<string, unknown>;
            if (!raw) return;
            const mapped = mapGitHubSignalToSyncedItem({ ...raw, id: typeof raw.id === 'string' ? raw.id : docSnap.id });
            if (!mapped) return;
            const isClosed = Boolean(raw.isClosedHistory || raw.archived || mapped.stoppedOut || mapped.highestTpHit >= 8);
            if (isClosed) {
              liveClosed.push({ ...mapped, isClosedHistory: true });
            } else {
              liveActive.push(mapped);
            }
          });

          if (liveActive.length > 0) {
            setSyncedSignals((prev) => {
              const map = new Map<string, SyncedSignalItem>();
              prev.forEach((s) => map.set(s.id, s));
              liveActive.forEach((s) => {
                const existing = map.get(s.id);
                if (existing?.lockedStatus && !s.lockedStatus) {
                  map.set(s.id, {
                    ...s,
                    lockedStatus: existing.lockedStatus,
                    lockedAtMs: existing.lockedAtMs,
                    lockedPrice: existing.lockedPrice,
                    lockedRoiPct: existing.lockedRoiPct
                  });
                } else {
                  map.set(s.id, s);
                }
              });
              return Array.from(map.values()).sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
            });
          }

          if (liveClosed.length > 0) {
            setClosedSignals((prev) => {
              const map = new Map<string, SyncedSignalItem>();
              prev.forEach((s) => map.set(s.id, s));
              liveClosed.forEach((s) => {
                const existing = map.get(s.id);
                if (existing?.lockedStatus && !s.lockedStatus) {
                  map.set(s.id, {
                    ...s,
                    lockedStatus: existing.lockedStatus,
                    lockedAtMs: existing.lockedAtMs,
                    lockedPrice: existing.lockedPrice,
                    lockedRoiPct: existing.lockedRoiPct
                  });
                } else {
                  map.set(s.id, s);
                }
              });
              return Array.from(map.values()).sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
            });
          }

          setFirestoreReady(true);
        },
        () => {
          // Graceful fallback when Firestore rules/network are unavailable
          setFirestoreReady(true);
        }
      );
    } catch {
      setFirestoreReady(true);
    }

    return () => {
      if (unsub) unsub();
    };
  }, []);

  // Collect all symbols from GitHub syncedSignals + closedSignals + Spot Holdings / Market Overview / Top 50 Scanner
  const trackedSymbols = useMemo(() => {
    const syms = new Set<string>(['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT']);
    TOP_50_SCANNED_COINS.forEach(c => {
      const sym = c.symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
      syms.add(sym.endsWith('USDT') ? sym : `${sym}USDT`);
    });
    syncedSignals.forEach(s => syms.add(s.symbol));
    closedSignals.forEach(s => syms.add(s.symbol));
    return Array.from(syms);
  }, [syncedSignals, closedSignals]);

  // Single global Binance WebSocket + 5s REST feed for all tracked pairs
  const {
    prices,
    isConnected,
    isWebSocketActive,
    pollError,
    getLivePrice,
    getPriceData,
    refetchNow
  } = useBinancePrices(trackedSymbols);

  // Shared Today's Live Portfolio Summary computation (strictly BST UTC+6 date boundary 00:00:00–23:59:59)
  // Filters strictly by generation timestamp (`createdAtMs`) and splits into 3 mutually exclusive locked buckets:
  //   TOTAL COINS = 10%+ ROI (WIN_10_ROI) + LOSS COINS (LOSS_SL) + PENDING
  const {
    todayAllSignals,
    todayWin10Signals,
    todayLossSignals,
    todayPendingSignals,
    todayBreakevenSignals,
    todayProfit10Signals,
    todayLoss10Signals
  } = useMemo(() => {
    const { startOfDayMs, endOfDayMs } = getTimezoneDayBoundsMs(Date.now(), DEFAULT_PORTFOLIO_TIMEZONE);

    const candidateMap = new Map<string, SyncedSignalItem>();
    closedSignals.forEach(sig => {
      if (isSignalWithinDayBounds(sig, startOfDayMs, endOfDayMs)) {
        candidateMap.set(sig.id, sig);
      }
    });
    syncedSignals.forEach(sig => {
      if (isSignalWithinDayBounds(sig, startOfDayMs, endOfDayMs)) {
        candidateMap.set(sig.id, sig);
      }
    });

    const allToday = Array.from(candidateMap.values()).sort(
      (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)
    );

    const win10List: Array<{ sig: SyncedSignalItem; scoreRoi: number }> = [];
    const lossList: Array<{ sig: SyncedSignalItem; scoreRoi: number }> = [];
    const pendingList: SyncedSignalItem[] = [];
    const breakevenList: SyncedSignalItem[] = [];
    const profit10Strict: Array<{ sig: SyncedSignalItem; scoreRoi: number }> = [];
    const loss10Strict: Array<{ sig: SyncedSignalItem; scoreRoi: number }> = [];

    allToday.forEach(sig => {
      const livePrice = getLivePrice(sig.symbol);
      const { status, liveRoiPct, lockedRoiPct, outcome } = classifyTodayLiveTrade(
        sig,
        livePrice > 0 ? livePrice : null
      );

      if (status === 'WIN_10_ROI') {
        const displayScore = lockedRoiPct ?? (outcome.isTenPercentWin ? outcome.displayRoiPct : liveRoiPct ?? 10);
        win10List.push({ sig, scoreRoi: displayScore });
        profit10Strict.push({ sig, scoreRoi: displayScore });
      } else if (status === 'LOSS_SL') {
        const displayScore = lockedRoiPct ?? (outcome.isStrictLoss ? outcome.displayRoiPct : liveRoiPct ?? 0);
        lossList.push({ sig, scoreRoi: displayScore });
        loss10Strict.push({ sig, scoreRoi: displayScore });
      } else {
        pendingList.push(sig);
      }
    });

    win10List.sort((a, b) => b.scoreRoi - a.scoreRoi);
    lossList.sort((a, b) => a.scoreRoi - b.scoreRoi);
    profit10Strict.sort((a, b) => b.scoreRoi - a.scoreRoi);
    loss10Strict.sort((a, b) => a.scoreRoi - b.scoreRoi);

    return {
      todayAllSignals: allToday,
      todayWin10Signals: win10List.map(x => x.sig),
      todayLossSignals: lossList.map(x => x.sig),
      todayPendingSignals: pendingList,
      todayBreakevenSignals: breakevenList,
      todayProfit10Signals: profit10Strict.map(x => x.sig),
      todayLoss10Signals: loss10Strict.map(x => x.sig)
    };
  }, [syncedSignals, closedSignals, prices, getLivePrice, todayDateKey]);

  // Append-only persistence for every synced active & closed trade (deduplicated internally)
  useEffect(() => {
    const merged = new Map<string, SyncedSignalItem>();
    closedSignals.forEach(sig => merged.set(sig.id, sig));
    syncedSignals.forEach(sig => merged.set(sig.id, sig));
    merged.forEach(sig => {
      const live = getLivePrice(sig.symbol);
      void persistTradePortfolio(sig, live > 0 ? live : undefined);
    });
  }, [syncedSignals, closedSignals, getLivePrice]);

  const {
    allPortfolioSignals,
    roi10Signals,
    breakevenSignals,
    pendingSignals,
    allTpHitSignals,
    allSlHitSignals
  } = useMemo(() => {
    const union = new Map<string, SyncedSignalItem>();
    closedSignals.forEach(s => union.set(s.id, s));
    syncedSignals.forEach(s => union.set(s.id, s));

    const allList = Array.from(union.values()).sort(
      (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)
    );

    const tpList: SyncedSignalItem[] = [];
    const roiList: SyncedSignalItem[] = [];
    const breakevenList: SyncedSignalItem[] = [];
    const slList: SyncedSignalItem[] = [];
    const pendingList: SyncedSignalItem[] = [];

    allList.forEach(sig => {
      const outcome = classifyTradeOutcome(sig);
      if (outcome.isTenPercentWin) {
        roiList.push(sig);
        tpList.push(sig);
      } else if (outcome.isStrictLoss) {
        slList.push(sig);
      } else if (outcome.isBreakevenSmall) {
        breakevenList.push(sig);
      } else {
        pendingList.push(sig);
      }
    });

    const getLastTpMs = (s: SyncedSignalItem) => {
      const best = getBestTpHit(s);
      const hitTimes = s.targets.filter(t => t.hit && t.hitAt).map(t => t.hitAt || 0);
      return Math.max(s.createdAtMs || 0, best?.hitAt || 0, ...hitTimes);
    };

    tpList.sort((a, b) => getLastTpMs(b) - getLastTpMs(a));
    roiList.sort((a, b) => getLastTpMs(b) - getLastTpMs(a));
    breakevenList.sort((a, b) => (b.stoppedOutAt || getLastTpMs(b)) - (a.stoppedOutAt || getLastTpMs(a)));
    slList.sort((a, b) => (b.stoppedOutAt || b.createdAtMs) - (a.stoppedOutAt || a.createdAtMs));

    return {
      allPortfolioSignals: allList,
      roi10Signals: roiList,
      breakevenSignals: breakevenList,
      pendingSignals: pendingList,
      allTpHitSignals: tpList,
      allSlHitSignals: slList
    };
  }, [syncedSignals, closedSignals]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_TG_FEED_KEY, JSON.stringify(telegramFeed));
    } catch {
      // Ignore quota errors
    }
  }, [telegramFeed]);

  // Helper to convert any SyncedSignalItem into the ACSB format
  const toAcsbSignalFormat = useCallback((sig: SyncedSignalItem): AcsbSignal => {
    const statusMap: Record<SyncedTradeStatus, AcsbSignal['status']> = {
      'MONITORING': 'ACTIVE',
      'ACTIVE': 'ACTIVE',
      'AUTO-TRACKED': 'ACTIVE',
      'TP1 HIT ✅': 'TP1 HIT',
      'TP2 HIT ✅': 'TP2 HIT',
      'TP3 HIT ✅': 'TP3 HIT',
      'TP4 HIT ✅': 'TP3 HIT',
      'TP5 HIT ✅': 'TP3 HIT',
      'TP6 HIT ✅': 'TP3 HIT',
      'TP7 HIT ✅': 'TP3 HIT',
      'TP8 HIT ✅': 'TP3 HIT',
      'STOPPED OUT': 'ACTIVE'
    };

    const tp3Price = sig.targets[2]?.price || sig.entryPrice;
    const riskMetrics = computeSignalRiskMetrics({
      avgEntry: sig.entryPrice,
      stoplossPrice: sig.stopLossPrice,
      tp3Price,
      leverageNum: sig.leverageNum,
      positionSizeUsd: sig.margin * sig.leverageNum
    });

    return {
      id: sig.id,
      coin: sig.pair,
      direction: sig.direction,
      leverage: sig.leverageLabel,
      entryRange: sig.entryRange,
      stopLoss: sig.stopLossFormatted,
      stopLossDetail: riskMetrics.stopLossDetail,
      scalpingTargets: sig.targets.slice(0, 3).map(t => ({
        targetNum: t.level,
        price: t.priceFormatted,
        roi: `+${computeLevelRoiPct(sig.direction, sig.entryPrice, t.price, sig.leverageNum).toFixed(1)}% ROI`
      })),
      dayTradingTargets: [
        ...sig.targets.slice(3, 5).map(t => ({
          targetNum: t.level,
          price: t.priceFormatted,
          roi: `+${computeLevelRoiPct(sig.direction, sig.entryPrice, t.price, sig.leverageNum).toFixed(1)}% ROI`
        })),
        ...(sig.extraTargets[0] ? [sig.extraTargets[0]] : [])
      ],
      swingTradingTargets: sig.extraTargets.slice(1),
      margin: sig.marginLabel,
      positionSize: riskMetrics.positionSizeLabel,
      riskReward: riskMetrics.riskRewardLabel,
      score: sig.score,
      analysisSentiment: sig.analysisSentiment,
      timeAgo: formatElapsedPeriod(sig.createdAtMs),
      exchange: sig.exchange,
      status: statusMap[sig.status] || 'ACTIVE'
    };
  }, []);

  // Catch up 1m klines strictly AFTER trackingStartedAtMs (last GitHub bot check) for hits since last CI run
  useEffect(() => {
    const now = Date.now();
    const candidates = syncedSignals.filter(
      sig =>
        !sig.stoppedOut &&
        sig.highestTpHit < 5 &&
        now - sig.trackingStartedAtMs >= 60_000 &&
        !klinesCheckedRef.current.has(sig.id)
    );

    if (candidates.length === 0) return;
    let cancelled = false;

    const loadKlinesForSignal = async (sig: SyncedSignalItem) => {
      klinesCheckedRef.current.add(sig.id);
      try {
        const directUrl = `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(sig.symbol)}&interval=1m&startTime=${sig.trackingStartedAtMs}&limit=1000`;
        const mirrorUrl = `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(sig.symbol)}&interval=1m&startTime=${sig.trackingStartedAtMs}&limit=1000`;
        let rawKlines: unknown = null;

        for (const url of [
          directUrl,
          mirrorUrl,
          `/api/binance/klines?symbol=${encodeURIComponent(sig.symbol)}&startTime=${sig.trackingStartedAtMs}&limit=1000`
        ]) {
          try {
            const res = await fetch(url);
            if (res.ok) {
              const json = await res.json();
              if (Array.isArray(json)) {
                rawKlines = json;
                break;
              }
            }
          } catch {
            // Try next endpoint
          }
        }

        if (cancelled || !Array.isArray(rawKlines)) return;

        const postSignalCandles = rawKlines.filter(
          (k): k is [number, string, string, string, string, string, number] =>
            Array.isArray(k) && typeof k[0] === 'number' && k[0] >= sig.trackingStartedAtMs
        );
        if (postSignalCandles.length === 0) return;

        setSyncedSignals(prev =>
          prev.map(current => {
            if (current.id !== sig.id || current.stoppedOut || current.highestTpHit >= 5) {
              return current;
            }
            const isLong = current.direction === 'LONG';
            let nextHigh = current.highestPriceSinceSignal || current.entryPrice;
            let nextLow = current.lowestPriceSinceSignal || current.entryPrice;
            let nextEntryHit = Boolean(current.entryHit);
            let nextEntryHitAt = current.entryHitAt;
            let highestHit = current.highestTpHit;
            let stopped: boolean = current.stoppedOut;
            let stoppedAt = current.stoppedOutAt;
            let stoppedRoi = current.stoppedOutRoiPct;

            const nextTargets = current.targets.map(t => ({ ...t }));

            let lockedStatus = current.lockedStatus;
            let lockedAtMs = current.lockedAtMs;
            let lockedPrice = current.lockedPrice;
            let lockedRoiPct = current.lockedRoiPct;
            const target10Price = computeTenPercentTargetPrice(
              current.direction,
              current.entryPrice,
              current.leverageNum
            );

            for (const candle of postSignalCandles) {
              const candleHigh = parseFloat(candle[2]);
              const candleLow = parseFloat(candle[3]);
              const candleCloseTime = typeof candle[6] === 'number' ? candle[6] : candle[0] + 60_000;

              if (!isNaN(candleHigh) && candleHigh > 0) {
                nextHigh = Math.max(nextHigh, candleHigh);
              }
              if (!isNaN(candleLow) && candleLow > 0) {
                nextLow = Math.min(nextLow, candleLow);
              }

              if (!nextEntryHit && !isNaN(candleHigh) && !isNaN(candleLow)) {
                const epReached = isLong
                  ? candleLow <= current.entryPrice * 1.002 && candleHigh >= current.entryPrice * 0.995
                  : candleHigh >= current.entryPrice * 0.998 && candleLow <= current.entryPrice * 1.005;
                if (epReached) {
                  nextEntryHit = true;
                  nextEntryHitAt = candleCloseTime;
                }
              }

              const hitWin10Candle =
                target10Price > 0 &&
                (isLong ? candleHigh >= target10Price : candleLow <= target10Price);
              const slHitInCandle =
                isLong ? candleLow <= current.stopLossPrice : candleHigh >= current.stopLossPrice;

              // Permanently lock whichever threshold is reached FIRST chronologically (never flip later)
              if (!lockedStatus) {
                if (slHitInCandle && !hitWin10Candle) {
                  lockedStatus = 'LOSS_SL';
                  lockedAtMs = candleCloseTime;
                  lockedPrice = current.stopLossPrice;
                  lockedRoiPct = computeLevelRoiPct(
                    current.direction,
                    current.entryPrice,
                    current.stopLossPrice,
                    current.leverageNum
                  );
                  saveLockedOutcomeEntry(current.id, {
                    status: 'LOSS_SL',
                    lockedAtMs,
                    lockedPrice,
                    lockedRoiPct
                  });
                } else if (hitWin10Candle && !slHitInCandle) {
                  lockedStatus = 'WIN_10_ROI';
                  lockedAtMs = candleCloseTime;
                  lockedPrice = target10Price;
                  lockedRoiPct = 10.0;
                  saveLockedOutcomeEntry(current.id, {
                    status: 'WIN_10_ROI',
                    lockedAtMs,
                    lockedPrice,
                    lockedRoiPct
                  });
                } else if (slHitInCandle && hitWin10Candle) {
                  lockedStatus = 'LOSS_SL';
                  lockedAtMs = candleCloseTime;
                  lockedPrice = current.stopLossPrice;
                  lockedRoiPct = computeLevelRoiPct(
                    current.direction,
                    current.entryPrice,
                    current.stopLossPrice,
                    current.leverageNum
                  );
                  saveLockedOutcomeEntry(current.id, {
                    status: 'LOSS_SL',
                    lockedAtMs,
                    lockedPrice,
                    lockedRoiPct
                  });
                }
              }

              if (!stopped && slHitInCandle) {
                stopped = true;
                stoppedAt = candleCloseTime;
                stoppedRoi = computeLevelRoiPct(current.direction, current.entryPrice, current.stopLossPrice, current.leverageNum);
                break;
              }

              for (const t of nextTargets) {
                if (!t.hit) {
                  const tpReached = isLong ? candleHigh >= t.price : candleLow <= t.price;
                  if (tpReached) {
                    t.hit = true;
                    t.hitAt = candleCloseTime;
                    t.hitRoiPct = computeLevelRoiPct(current.direction, current.entryPrice, t.price, current.leverageNum);
                    nextEntryHit = true;
                    if (!nextEntryHitAt) nextEntryHitAt = candleCloseTime;
                    if (t.level > highestHit) {
                      highestHit = t.level;
                    }
                    if (!lockedStatus && (t.hitRoiPct ?? 0) >= 10.0) {
                      lockedStatus = 'WIN_10_ROI';
                      lockedAtMs = candleCloseTime;
                      lockedPrice = t.price;
                      lockedRoiPct = t.hitRoiPct ?? 10.0;
                      saveLockedOutcomeEntry(current.id, {
                        status: 'WIN_10_ROI',
                        lockedAtMs,
                        lockedPrice,
                        lockedRoiPct
                      });
                    }
                  }
                }
              }
            }

            const nextStatus: SyncedTradeStatus = stopped
              ? 'STOPPED OUT'
              : highestHit > 0
              ? (`TP${highestHit} HIT ✅` as SyncedTradeStatus)
              : 'MONITORING';

            return {
              ...current,
              highestPriceSinceSignal: nextHigh,
              lowestPriceSinceSignal: nextLow,
              targets: nextTargets,
              entryHit: nextEntryHit,
              entryHitAt: nextEntryHitAt,
              highestTpHit: highestHit,
              stoppedOut: stopped,
              stoppedOutAt: stoppedAt,
              stoppedOutRoiPct: stoppedRoi,
              status: nextStatus,
              lockedStatus,
              lockedAtMs,
              lockedPrice,
              lockedRoiPct
            };
          })
        );
      } catch {
        // Silent failure; live WS continues
      }
    };

    candidates.forEach(sig => {
      loadKlinesForSignal(sig);
    });

    return () => {
      cancelled = true;
    };
  }, [syncedSignals]);

  // Continuously run live Binance WebSocket high/low tracking & TP1..TP5 / Stop Loss detection
  useEffect(() => {
    const now = Date.now();
    const newPosts: TelegramFeedPost[] = [];
    const pendingTelegramAlerts: Array<{
      alertKey: string;
      pair: string;
      type: 'TP' | 'SL';
      messageText: string;
      profitText: string;
      periodText: string;
      html: string;
      signalId: string;
      telegramMessageId?: number | null;
      tab: 'signals' | 'portfolio';
    }> = [];
    let didChange = false;

    const updatedSignals = syncedSignals.map(sig => {
      const tick = prices[sig.symbol];
      const livePrice = tick ? tick.price : getLivePrice(sig.symbol);
      const isLiveFeedReady = Boolean(tick && tick.price > 0);

      if (!livePrice || isNaN(livePrice) || livePrice <= 0 || sig.entryPrice <= 0) {
        return sig;
      }

      if (!isLiveFeedReady || !tick) {
        return sig;
      }

      if (sig.stoppedOut || sig.highestTpHit >= 5) {
        return sig;
      }

      const isLong = sig.direction === 'LONG';
      const prevHigh = sig.highestPriceSinceSignal > 0 ? sig.highestPriceSinceSignal : livePrice;
      const prevLow = sig.lowestPriceSinceSignal > 0 ? sig.lowestPriceSinceSignal : livePrice;
      const nextHigh = Math.max(prevHigh, livePrice);
      const nextLow = Math.min(prevLow, livePrice);
      const extremeChanged = nextHigh > prevHigh || nextLow < prevLow;

      // Check Entry Point Hit (if price entered the entry zone for the first time)
      const entryKey = `${sig.id}-ENTRY`;
      const enteredZone =
        isLong
          ? livePrice <= sig.entryPrice * 1.002 && livePrice >= sig.entryPrice * 0.995
          : livePrice >= sig.entryPrice * 0.998 && livePrice <= sig.entryPrice * 1.005;

      let nextEntryHit = Boolean(sig.entryHit);
      let nextEntryHitAt = sig.entryHitAt;
      let entryUpdated = false;

      if (enteredZone) {
        if (!nextEntryHit) {
          nextEntryHit = true;
          nextEntryHitAt = now;
          entryUpdated = true;
        }
        if (!sentAlertsRef.current.has(entryKey)) {
          sentAlertsRef.current.add(entryKey);
          void showMobileSystemNotification({
            title: `🎯 ENTRY HIT: ${sig.pair}`,
            body: `${sig.pair} entered at $${formatDynamicPrice(livePrice)} — Trade Active!`,
            category: 'entry',
            tag: `notif-${entryKey}`
          });
        }
      }

      const target10Price = computeTenPercentTargetPrice(sig.direction, sig.entryPrice, sig.leverageNum);
      let nextLockedStatus = sig.lockedStatus;
      let nextLockedAtMs = sig.lockedAtMs;
      let nextLockedPrice = sig.lockedPrice;
      let nextLockedRoiPct = sig.lockedRoiPct;
      let lockJustChanged = false;

      // Exact leverage-based 10% ROI check FIRST (immutable once locked)
      const hitWin10Live =
        !nextLockedStatus &&
        target10Price > 0 &&
        (isLong ? nextHigh >= target10Price : nextLow <= target10Price);

      // Check Stop Loss using tracked low (LONG) or high (SHORT)
      const slTriggered = isLong ? nextLow <= sig.stopLossPrice : nextHigh >= sig.stopLossPrice;

      if (hitWin10Live && !slTriggered) {
        nextLockedStatus = 'WIN_10_ROI';
        nextLockedAtMs = now;
        nextLockedPrice = target10Price;
        nextLockedRoiPct = Math.max(
          10.0,
          computeLevelRoiPct(sig.direction, sig.entryPrice, livePrice, sig.leverageNum)
        );
        lockJustChanged = true;
        saveLockedOutcomeEntry(sig.id, {
          status: 'WIN_10_ROI',
          lockedAtMs: nextLockedAtMs,
          lockedPrice: nextLockedPrice,
          lockedRoiPct: nextLockedRoiPct
        });
      }

      if (slTriggered) {
        didChange = true;
        const slRoiPct = computeLevelRoiPct(sig.direction, sig.entryPrice, sig.stopLossPrice, sig.leverageNum);
        if (!nextLockedStatus) {
          nextLockedStatus = 'LOSS_SL';
          nextLockedAtMs = now;
          nextLockedPrice = sig.stopLossPrice;
          nextLockedRoiPct = slRoiPct;
          saveLockedOutcomeEntry(sig.id, {
            status: 'LOSS_SL',
            lockedAtMs: nextLockedAtMs,
            lockedPrice: nextLockedPrice,
            lockedRoiPct: nextLockedRoiPct
          });
        }
        const periodStr = formatElapsedPeriod(sig.createdAtMs, now);
        const alertKey = `${sig.id}-SL`;

        const wasNotSent = !sentAlertsRef.current.has(alertKey);
        if (wasNotSent) {
          void showMobileSystemNotification({
            title: `🛑 STOP LOSS HIT: ${sig.pair}`,
            body: `${sig.pair} hit SL at ${sig.stopLossFormatted} (${slRoiPct.toFixed(1)}% ROI • ${periodStr})`,
            category: 'sl',
            tag: `notif-${alertKey}`
          });
        }

        const slAlreadySent = Boolean(sig.slAlertSent);
        if (autoForwardTpSl && telegramBotToken.trim() && connectedChannel.trim() && wasNotSent && !slAlreadySent) {
          sentAlertsRef.current.add(alertKey);
          pendingTelegramAlerts.push({
            alertKey,
            pair: `#${sig.pair}`,
            type: 'SL',
            messageText: `#${sig.pair} Stop-Loss Hit ❌ (STOPPED OUT)`,
            profitText: `Loss: ${slRoiPct.toFixed(4)}% 📉`,
            periodText: `Period: ${periodStr} ⏰`,
            signalId: sig.id,
            telegramMessageId: sig.telegramMessageId,
            tab: 'portfolio',
            html: formatTelegramTpSlAlertHtml({
              signalId: sig.id,
              signalCode: sig.signalCode,
              pair: sig.pair,
              timeframe: sig.timeframe,
              direction: sig.direction,
              leverageNum: sig.leverageNum,
              type: 'SL',
              targetPriceFormatted: sig.stopLossFormatted,
              entryPriceFormatted: formatDynamicPrice(sig.entryPrice),
              stopLossFormatted: sig.stopLossFormatted,
              breakevenActive: sig.breakevenActive,
              roiPct: slRoiPct,
              periodText: periodStr,
              chatId: normalizeTelegramChatId(connectedChannel),
              telegramMessageId: sig.telegramMessageId
            })
          });
        } else if (wasNotSent) {
          sentAlertsRef.current.add(alertKey);
          newPosts.push({
            id: `tg-${alertKey}-${now}`,
            pair: `#${sig.pair}`,
            message: `#${sig.pair} Stop-Loss Hit ❌ (STOPPED OUT)`,
            profitText: `Loss: ${slRoiPct.toFixed(2)}% 📉`,
            periodText: `Period: ${periodStr} ⏰`,
            timestamp: 'Just now',
            type: 'SL'
          });
        }

        return {
          ...sig,
          highestPriceSinceSignal: nextHigh,
          lowestPriceSinceSignal: nextLow,
          entryHit: nextEntryHit,
          entryHitAt: nextEntryHitAt,
          stoppedOut: true,
          stoppedOutAt: now,
          stoppedOutRoiPct: slRoiPct,
          slAlertSent: true,
          status: 'STOPPED OUT' as SyncedTradeStatus,
          lockedStatus: nextLockedStatus,
          lockedAtMs: nextLockedAtMs,
          lockedPrice: nextLockedPrice,
          lockedRoiPct: nextLockedRoiPct
        };
      }

      // Check Multi-Level Take Profits (TP1 to TP5) strictly using tracked High (LONG) / Low (SHORT)
      let highestHit = sig.highestTpHit;
      let targetUpdated = false;

      const nextTargets = sig.targets.map(t => {
        if (t.hit) return t;
        const reached = isLong ? nextHigh >= t.price : nextLow <= t.price;
        if (reached) {
          targetUpdated = true;
          if (!nextEntryHit) {
            nextEntryHit = true;
            nextEntryHitAt = now;
          }
          if (t.level > highestHit) {
            highestHit = t.level;
          }
          const exactTargetRoi = computeLevelRoiPct(sig.direction, sig.entryPrice, t.price, sig.leverageNum);
          const periodStr = formatElapsedPeriod(sig.createdAtMs, now);
          const alertKey = `${sig.id}-TP${t.level}`;

          const tpWasNotSent = !sentAlertsRef.current.has(alertKey);
          if (tpWasNotSent) {
            void showMobileSystemNotification({
              title: `✅ TP${t.level} HIT: ${sig.pair}`,
              body: `${sig.pair} reached ${t.priceFormatted} (+${exactTargetRoi.toFixed(1)}% Profit • ${periodStr})!`,
              category: 'tp',
              tag: `notif-${alertKey}`
            });
          }

          const tpAlreadySent =
            (t.level === 1 && Boolean(sig.tp1AlertSent)) ||
            (t.level === 2 && Boolean(sig.tp2AlertSent));
          if (autoForwardTpSl && telegramBotToken.trim() && connectedChannel.trim() && tpWasNotSent && !tpAlreadySent) {
            sentAlertsRef.current.add(alertKey);
            pendingTelegramAlerts.push({
              alertKey,
              pair: `#${sig.pair}`,
              type: 'TP',
              messageText: `#${sig.pair} Take-Profit target ${t.level} ✅`,
              profitText: `Profit: ${exactTargetRoi.toFixed(4)}% 📈`,
              periodText: `Period: ${periodStr} ⏰`,
              signalId: sig.id,
              telegramMessageId: sig.telegramMessageId,
              tab: 'signals',
              html: formatTelegramTpSlAlertHtml({
                signalId: sig.id,
                signalCode: sig.signalCode,
                pair: sig.pair,
                timeframe: sig.timeframe,
                direction: sig.direction,
                leverageNum: sig.leverageNum,
                type: 'TP',
                targetLevel: t.level,
                targetPriceFormatted: t.priceFormatted,
                entryPriceFormatted: formatDynamicPrice(sig.entryPrice),
                stopLossFormatted: sig.stopLossFormatted,
                breakevenActive: sig.breakevenActive,
                roiPct: exactTargetRoi,
                periodText: periodStr,
                chatId: normalizeTelegramChatId(connectedChannel),
                telegramMessageId: sig.telegramMessageId
              })
            });
          } else if (tpWasNotSent) {
            sentAlertsRef.current.add(alertKey);
            newPosts.push({
              id: `tg-${alertKey}-${now}`,
              pair: `#${sig.pair}`,
              message: `#${sig.pair} Take-Profit target ${t.level} ✅`,
              profitText: `Profit: +${exactTargetRoi.toFixed(2)}% 📈`,
              periodText: `Period: ${periodStr} ⏰`,
              timestamp: 'Just now',
              type: 'TP'
            });
          }

          return {
            ...t,
            hit: true,
            hitAt: now,
            hitRoiPct: exactTargetRoi
          };
        }
        return t;
      });

      if (!nextLockedStatus) {
        const hit10Target = nextTargets.find(t => t.hit && (t.hitRoiPct ?? 0) >= 10.0);
        if (hit10Target) {
          nextLockedStatus = 'WIN_10_ROI';
          nextLockedAtMs = hit10Target.hitAt || now;
          nextLockedPrice = hit10Target.price;
          nextLockedRoiPct = hit10Target.hitRoiPct ?? 10.0;
          lockJustChanged = true;
          saveLockedOutcomeEntry(sig.id, {
            status: 'WIN_10_ROI',
            lockedAtMs: nextLockedAtMs,
            lockedPrice: nextLockedPrice,
            lockedRoiPct: nextLockedRoiPct
          });
        }
      }

      if (targetUpdated || extremeChanged || entryUpdated || lockJustChanged) {
        didChange = true;
        const nextStatus: SyncedTradeStatus = highestHit > 0
          ? (`TP${highestHit} HIT ✅` as SyncedTradeStatus)
          : 'MONITORING';

        return {
          ...sig,
          highestPriceSinceSignal: nextHigh,
          lowestPriceSinceSignal: nextLow,
          targets: nextTargets,
          entryHit: nextEntryHit,
          entryHitAt: nextEntryHitAt,
          highestTpHit: highestHit,
          tp1AlertSent: sig.tp1AlertSent || highestHit >= 1,
          tp2AlertSent: sig.tp2AlertSent || highestHit >= 2,
          status: nextStatus,
          lockedStatus: nextLockedStatus,
          lockedAtMs: nextLockedAtMs,
          lockedPrice: nextLockedPrice,
          lockedRoiPct: nextLockedRoiPct
        };
      }

      return sig;
    });

    if (didChange) {
      setSyncedSignals(updatedSignals);
    }
    if (newPosts.length > 0) {
      setTelegramFeed(prev => [...newPosts, ...prev].slice(0, 30));
    }

    if (pendingTelegramAlerts.length > 0) {
      const targetCh = normalizeTelegramChatId(connectedChannel);
      const token = telegramBotToken.trim();
      pendingTelegramAlerts.forEach(async (alert) => {
        const signalUrl = buildAppSignalDeepLink(alert.signalId, alert.tab);
        const telegramMsgUrl = buildTelegramPostUrl(targetCh, alert.telegramMessageId);
        const res = await sendTelegramHtmlMessage(token, targetCh, alert.html, {
          replyMarkup: buildFollowUpInlineKeyboard(signalUrl, telegramMsgUrl),
          replyToMessageId: alert.telegramMessageId,
          allowSendingWithoutReply: true
        });
        const post: TelegramFeedPost = {
          id: `tg-${alert.alertKey}-${Date.now()}`,
          pair: alert.pair,
          message: alert.messageText,
          profitText: alert.profitText,
          periodText: alert.periodText,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          type: alert.type,
          channel: res.chatUsername || targetCh,
          deliveryStatus: res.ok ? 'Delivered' : 'Error',
          errorMessage: res.error,
          messageId: res.messageId,
          latencyMs: res.latencyMs
        };
        setTelegramFeed(prev => [post, ...prev].slice(0, 30));
      });
    }
  }, [prices, syncedSignals, getLivePrice, autoForwardTpSl, telegramBotToken, connectedChannel]);

  // Monitor live Binance WebSocket prices for Whale/High-Volatility moves, Custom Price Alerts, and Daily Market Summary
  useEffect(() => {
    const now = Date.now();
    const COOLDOWN_MS = 30 * 60 * 1000;

    // 1. Whale Movement / High-Volatility Scanner Alerts
    Object.values(prices).forEach((tick) => {
      if (!tick || tick.price <= 0) return;

      const prevPrice = lastSpotPriceRef.current[tick.symbol];
      lastSpotPriceRef.current[tick.symbol] = tick.price;

      const rapidMovePct = prevPrice && prevPrice > 0 ? ((tick.price - prevPrice) / prevPrice) * 100 : 0;
      const isRapidSpike = Math.abs(rapidMovePct) >= 1.5;
      const isHigh24hVolatility = Math.abs(tick.change24h) >= 6.5;

      if (isRapidSpike || isHigh24hVolatility) {
        const lastAlertAt = whaleCooldownRef.current[tick.symbol] || 0;
        if (now - lastAlertAt > COOLDOWN_MS) {
          whaleCooldownRef.current[tick.symbol] = now;
          const displayPair = tick.symbol.endsWith('USDT')
            ? `${tick.symbol.slice(0, -4)}/USDT`
            : tick.symbol;
          const moveLabel = isRapidSpike
            ? `${rapidMovePct >= 0 ? '+' : ''}${rapidMovePct.toFixed(2)}% spike`
            : `${tick.change24h >= 0 ? '+' : ''}${tick.change24h.toFixed(2)}% 24h move`;

          void showMobileSystemNotification({
            title: `🐋 Whale / Volatility Alert: ${displayPair}`,
            body: `Detected ${moveLabel} • Live Price: $${formatDynamicPrice(tick.price)}`,
            category: 'whale',
            tag: `whale-${tick.symbol}`
          });
        }
      }
    });

    // 2. Custom User Price Alerts
    const alerts = getPriceAlerts();
    if (alerts.length > 0) {
      let alertsModified = false;
      const nextAlerts = alerts.map((rule) => {
        if (rule.triggered) return rule;
        const tick = prices[rule.symbol];
        if (!tick || tick.price <= 0) return rule;
        const hit =
          rule.condition === 'above'
            ? tick.price >= rule.targetPrice
            : tick.price <= rule.targetPrice;
        if (hit) {
          alertsModified = true;
          void showMobileSystemNotification({
            title: `🔔 Price Alert: ${rule.pair}`,
            body: `Crossed ${rule.condition} $${formatDynamicPrice(rule.targetPrice)} (Now $${formatDynamicPrice(tick.price)})`,
            category: 'price',
            tag: `price-${rule.id}`
          });
          return { ...rule, triggered: true };
        }
        return rule;
      });
      if (alertsModified) {
        savePriceAlerts(nextAlerts);
      }
    }

    // 3. Daily Market Summary once live prices are hydrated
    const btc = prices['BTCUSDT'];
    const eth = prices['ETHUSDT'];
    if (
      btc &&
      eth &&
      btc.price > 0 &&
      eth.price > 0 &&
      !hasDailySummaryTriggeredToday()
    ) {
      markDailySummaryTriggeredToday();
      const btcChg = `${btc.change24h >= 0 ? '+' : ''}${btc.change24h.toFixed(2)}%`;
      const ethChg = `${eth.change24h >= 0 ? '+' : ''}${eth.change24h.toFixed(2)}%`;
      void showMobileSystemNotification({
        title: '📊 ACSB Daily Market Summary',
        body: `BTC $${formatDynamicPrice(btc.price)} (${btcChg}) • ETH $${formatDynamicPrice(eth.price)} (${ethChg}) • ${syncedSignals.length} Active Signals`,
        category: 'summary',
        tag: `daily-summary-${new Date().toISOString().slice(0, 10)}`
      });
    }
  }, [prices, syncedSignals.length]);

  // Test real Telegram Bot Token + Target Channel connection
  const testTelegramConnection = useCallback(
    async (tokenOverride?: string, channelOverride?: string): Promise<TelegramSendResult> => {
      const tokenToUse = (tokenOverride !== undefined ? tokenOverride : telegramBotToken).trim();
      const channelToUse = normalizeTelegramChatId(channelOverride !== undefined ? channelOverride : connectedChannel);

      setTelegramBotToken(tokenToUse);
      setConnectedChannel(channelToUse);

      const res = await verifyAndTestTelegramConnection(tokenToUse, channelToUse);
      if (res.ok) {
        persistConnectionState('CONNECTED', res.botUsername || null);
        setTelegramLastError(null);
      } else {
        persistConnectionState('ERROR', res.botUsername || null);
        setTelegramLastError(res.error || 'Connection test failed.');
      }

      const logPost: TelegramFeedPost = {
        id: `tg-test-${Date.now()}`,
        pair: '#TEST',
        message: res.ok
          ? `Connected to ${BOT_BRAND_NAME} ✅`
          : `Test Connection Failed: ${res.error || 'Unknown error'}`,
        profitText: res.ok
          ? `Verified Bot: ${res.botUsername || 'Bot API'} • Msg #${res.messageId || 'OK'}`
          : 'Verify Bot Token & ensure bot is Admin in channel',
        periodText: `Target: ${res.chatUsername || channelToUse || 'Not set'}`,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        type: 'TEST',
        channel: res.chatUsername || channelToUse,
        deliveryStatus: res.ok ? 'Delivered' : 'Error',
        errorMessage: res.error,
        messageId: res.messageId,
        latencyMs: res.latencyMs
      };
      setTelegramFeed(prev => [logPost, ...prev].slice(0, 30));

      return res;
    },
    [telegramBotToken, connectedChannel, setTelegramBotToken, setConnectedChannel, persistConnectionState]
  );

  const disconnectTelegram = useCallback(() => {
    persistConnectionState('DISCONNECTED', null);
    setTelegramLastError(null);
  }, [persistConnectionState]);

  // No-op stub for interface compatibility (frontend never generates independent signals)
  const pushSignalForCoin = useCallback((): SyncedSignalItem | null => {
    syncFromGitHub(false);
    return null;
  }, [syncFromGitHub]);

  // Manual Telegram Broadcast from Signals screen -> sends real message via Telegram Bot API
  const broadcastSignalToTelegram = useCallback(
    async (acsbSig: AcsbSignal): Promise<TelegramSendResult> => {
      const token = telegramBotToken.trim();
      const targetCh = normalizeTelegramChatId(connectedChannel);
      const signalUrl = buildAppSignalDeepLink(acsbSig.id, 'signals');
      const html = formatTelegramSignalHtml(acsbSig, { includeRiskMetrics });
      const res = await sendTelegramHtmlMessage(token, targetCh, html, {
        replyMarkup: buildNewSignalInlineKeyboard(signalUrl)
      });

      if (res.ok && res.messageId) {
        setSyncedSignals(prev =>
          prev.map(item =>
            item.id === acsbSig.id
              ? { ...item, telegramMessageId: res.messageId, newAlertSent: true }
              : item
          )
        );
      }

      const manualLog: TelegramFeedPost = {
        id: `tg-manual-${acsbSig.id}-${Date.now()}`,
        pair: `#${acsbSig.coin}`,
        message: `#${acsbSig.coin} (${acsbSig.direction}) ${res.ok ? 'Dispatched to Telegram' : 'Dispatch Failed'}`,
        profitText: `Entry: ${acsbSig.entryRange} • ${acsbSig.leverage}`,
        periodText: res.ok ? `Channel: ${res.chatUsername || targetCh}` : `Error: ${res.error}`,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        type: 'ENTRY',
        channel: res.chatUsername || targetCh,
        deliveryStatus: res.ok ? 'Delivered' : 'Error',
        errorMessage: res.error,
        messageId: res.messageId,
        latencyMs: res.latencyMs
      };
      setTelegramFeed(prev => [manualLog, ...prev].slice(0, 30));

      return res;
    },
    [telegramBotToken, connectedChannel, includeRiskMetrics]
  );

  const receiveNextLiveSignal = useCallback((): Promise<number> => {
    return syncFromGitHub(true);
  }, [syncFromGitHub]);

  const removeSyncedSignal = useCallback((id: string) => {
    setSyncedSignals(prev => prev.filter(s => s.id !== id));
  }, []);

  const resetSyncedSignals = useCallback((): Promise<number> => {
    sentAlertsRef.current.clear();
    return syncFromGitHub(true);
  }, [syncFromGitHub]);

  const value: SignalSyncContextValue = {
    syncedSignals,
    closedSignals,
    allPortfolioSignals,
    roi10Signals,
    breakevenSignals,
    pendingSignals,
    allTpHitSignals,
    allSlHitSignals,
    todayDateKey,
    todayAllSignals,
    todayWin10Signals,
    todayLossSignals,
    todayPendingSignals,
    todayBreakevenSignals,
    todayProfit10Signals,
    todayLoss10Signals,
    portfolioFilter,
    setPortfolioFilter,
    isSyncingGitHub,
    firestoreReady,
    lastGitHubSyncAt,
    gitHubSyncError,
    syncFromGitHub,
    telegramFeed,
    telegramBotToken,
    setTelegramBotToken,
    connectedChannel,
    setConnectedChannel,
    telegramConnectionStatus,
    telegramBotUsername,
    telegramLastError,
    autoForwardSignals,
    setAutoForwardSignals,
    autoForwardTpSl,
    setAutoForwardTpSl,
    includeRiskMetrics,
    setIncludeRiskMetrics,
    testTelegramConnection,
    disconnectTelegram,
    broadcastSignalToTelegram,
    prices,
    isConnected,
    isWebSocketActive,
    pollError,
    getLivePrice,
    getPriceData,
    refetchNow,
    pushSignalForCoin,
    receiveNextLiveSignal,
    removeSyncedSignal,
    resetSyncedSignals,
    toAcsbSignalFormat
  };

  return <SignalSyncContext.Provider value={value}>{children}</SignalSyncContext.Provider>;
};

export function useSignalSync(): SignalSyncContextValue {
  const ctx = useContext(SignalSyncContext);
  if (!ctx) {
    throw new Error('useSignalSync must be used within a SignalSyncProvider');
  }
  return ctx;
}
