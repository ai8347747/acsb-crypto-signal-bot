import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { TOP_50_SCANNED_COINS, ScannedCoin, generateSignalForCoin, AcsbSignal, computeSignalRiskMetrics } from '../data/scannerData';
import { useBinancePrices, PriceTick, calibrateToRealMarket } from '../hooks/useBinancePrices';
import {
  verifyAndTestTelegramConnection,
  sendTelegramHtmlMessage,
  formatTelegramSignalHtml,
  formatTelegramTpSlAlertHtml,
  normalizeTelegramChatId,
  TelegramSendResult
} from '../services/telegramApi';

export type SyncedTradeStatus =
  | 'MONITORING'
  | 'ACTIVE'
  | 'AUTO-TRACKED'
  | 'TP1 HIT ✅'
  | 'TP2 HIT ✅'
  | 'TP3 HIT ✅'
  | 'TP4 HIT ✅'
  | 'TP5 HIT ✅'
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
  extraTargets: Array<{ targetNum: number; price: string; roi: string }>; // TP6-TP8 for full ACSB card
  margin: number;       // Default simulated margin ($50.00)
  marginLabel: string;
  positionSizeLabel: string;
  riskReward: string;
  score: number;
  analysisSentiment: 'Bullish' | 'Bearish';
  exchange: string;
  timeframe: string;
  createdAtMs: number;  // Exact timestamp when signal entered Signals tab
  trackingStartedAtMs: number; // Timestamp from which live/1m klines high/low tracking starts
  highestPriceSinceSignal: number;
  lowestPriceSinceSignal: number;
  status: SyncedTradeStatus;
  highestTpHit: number; // 0..5
  stoppedOut: boolean;
  stoppedOutAt?: number;
  stoppedOutRoiPct?: number;
  anchoredToLive: boolean; // True once entry/targets are anchored to live Binance price
  source: 'ACSB_AUTO' | 'SCANNER' | 'SIMULATED';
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

interface SignalSyncContextValue {
  syncedSignals: SyncedSignalItem[];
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
  pushSignalForCoin: (coin: ScannedCoin, customTimestampMs?: number, source?: 'ACSB_AUTO' | 'SCANNER' | 'SIMULATED') => SyncedSignalItem;
  receiveNextLiveSignal: () => SyncedSignalItem;
  removeSyncedSignal: (id: string) => void;
  resetSyncedSignals: () => void;
  toAcsbSignalFormat: (sig: SyncedSignalItem) => AcsbSignal;
}

const STORAGE_SIGNALS_KEY = 'acsb_synced_signals_v3';
const STORAGE_TG_FEED_KEY = 'acsb_synced_tg_feed_v3';
const STORAGE_TG_BOT_TOKEN_KEY = 'acsb_tg_bot_token_v1';
const STORAGE_TG_CHANNEL_KEY = 'acsb_tg_channel_v2';
const STORAGE_TG_STATUS_KEY = 'acsb_tg_conn_status_v1';
const STORAGE_TG_BOT_USER_KEY = 'acsb_tg_bot_username_v1';
const STORAGE_TG_AUTO_SIGNALS_KEY = 'acsb_tg_auto_signals_v1';
const STORAGE_TG_AUTO_TPSL_KEY = 'acsb_tg_auto_tpsl_v1';
const STORAGE_TG_RISK_METRICS_KEY = 'acsb_tg_risk_metrics_v1';
const DEFAULT_SIMULATED_MARGIN = 50.0;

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

// Parse numbers cleanly from strings like "64,150.00" or "$0.07722"
function parsePriceNum(val: string): number {
  const cleaned = val.replace(/[^0-9.]/g, '');
  const parsed = parseFloat(cleaned);
  return isNaN(parsed) ? 0 : parsed;
}

// Parse midpoint from entryRange like "64,150.00 - 64,550.00"
function parseEntryMidpoint(rangeStr: string): number {
  const parts = rangeStr.split('-').map(p => parsePriceNum(p.trim())).filter(n => n > 0);
  if (parts.length >= 2) {
    return (parts[0] + parts[1]) / 2;
  }
  return parts[0] || 0;
}

// Live Elapsed Period Formatter (e.g., "2 days 4 hours", "15m 30s", "42s")
export function formatElapsedPeriod(createdAtMs: number, nowMs: number = Date.now()): string {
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

// Build a SyncedSignalItem from an AcsbSignal + optional live reference price
function buildSyncedSignalFromAcsb(
  acsb: AcsbSignal,
  options: {
    createdAtMs: number;
    anchorPrice?: number;
    timeframe?: string;
    source?: 'ACSB_AUTO' | 'SCANNER' | 'SIMULATED';
    anchoredToLive?: boolean;
  }
): SyncedSignalItem {
  const normSym = acsb.coin.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const leverageMatch = acsb.leverage.match(/(\d+)x/i);
  const leverageNum = leverageMatch ? parseInt(leverageMatch[1], 10) : 20;
  const isLong = acsb.direction === 'LONG';
  const margin = DEFAULT_SIMULATED_MARGIN;
  const posSize = margin * leverageNum;

  // Determine entry, SL, and TP1..TP5
  let entryPrice = parseEntryMidpoint(acsb.entryRange);
  let entryRange = acsb.entryRange;
  let stopLossPrice = parsePriceNum(acsb.stopLoss);
  let stopLossFormatted = acsb.stopLoss;
  let stopLossDetail = acsb.stopLossDetail;

  let targets: SyncedTargetLevel[] = [];
  let extraTargets = [
    ...(acsb.dayTradingTargets[2] ? [acsb.dayTradingTargets[2]] : []),
    ...acsb.swingTradingTargets
  ];

  // If anchoring to a live price (for new real-time signals or initial live calibration),
  // compute realistic Entry, SL, and TP1-TP5 around the live Binance price
  if (options.anchorPrice && options.anchorPrice > 0 && !acsb.coin.startsWith('KITE')) {
    const p = options.anchorPrice;
    // Slight favorable offset (~0.25%) so fresh live signals start smoothly inside/near entry
    entryPrice = isLong ? p * 0.9975 : p * 1.0025;
    const bandLow = isLong ? entryPrice * 0.9975 : entryPrice * 1.0025;
    const bandHigh = isLong ? entryPrice * 1.0025 : entryPrice * 0.9975;
    entryRange = isLong
      ? `${formatDynamicPrice(bandLow)} - ${formatDynamicPrice(bandHigh)}`
      : `${formatDynamicPrice(bandHigh)} - ${formatDynamicPrice(bandLow)}`;

    stopLossPrice = isLong ? entryPrice * 0.978 : entryPrice * 1.022;
    stopLossFormatted = formatDynamicPrice(stopLossPrice);

    // 5 multi-level targets: +0.60%, +1.25%, +2.20%, +3.80%, +6.00%
    const targetMoves = [0.006, 0.0125, 0.022, 0.038, 0.06];
    targets = targetMoves.map((move, idx) => {
      const tpPrice = isLong ? entryPrice * (1 + move) : entryPrice * (1 - move);
      const expectedRoiPct = computeLevelRoiPct(acsb.direction, entryPrice, tpPrice, leverageNum);
      return {
        level: idx + 1,
        label: `TP${idx + 1}`,
        price: tpPrice,
        priceFormatted: formatDynamicPrice(tpPrice),
        expectedRoiPct,
        hit: false
      };
    });

    const extraMoves = [0.085, 0.12, 0.16];
    extraTargets = extraMoves.map((move, idx) => {
      const tpPrice = isLong ? entryPrice * (1 + move) : entryPrice * (1 - move);
      const extraRoiPct = computeLevelRoiPct(acsb.direction, entryPrice, tpPrice, leverageNum);
      return {
        targetNum: idx + 6,
        price: formatDynamicPrice(tpPrice),
        roi: `+${extraRoiPct.toFixed(1)}% ROI`
      };
    });
  } else {
    // Use exact ACSB levels (TP1-TP3 from Scalping, TP4-TP5 from Day Trading)
    const rawFive = [
      ...acsb.scalpingTargets.slice(0, 3),
      ...acsb.dayTradingTargets.slice(0, 2)
    ];
    targets = rawFive.map((t, idx) => {
      const tpPrice = parsePriceNum(t.price);
      const expectedRoiPct = computeLevelRoiPct(acsb.direction, entryPrice, tpPrice, leverageNum);
      return {
        level: idx + 1,
        label: `TP${idx + 1}`,
        price: tpPrice,
        priceFormatted: t.price,
        expectedRoiPct,
        hit: false
      };
    });
  }

  const tp3Price = targets[2]?.price || entryPrice;
  const riskMetrics = computeSignalRiskMetrics({
    avgEntry: entryPrice,
    stoplossPrice: stopLossPrice,
    tp3Price,
    leverageNum,
    positionSizeUsd: posSize
  });
  stopLossDetail = riskMetrics.stopLossDetail;

  const uniqueSuffix = options.source && options.source !== 'ACSB_AUTO'
    ? `${options.createdAtMs}-${Math.random().toString(36).slice(2, 6)}`
    : 'sync';

  const initRefPrice = options.anchorPrice && options.anchorPrice > 0 ? options.anchorPrice : entryPrice;

  return {
    id: `${acsb.id}-${uniqueSuffix}`,
    symbol: normSym,
    pair: acsb.coin,
    direction: acsb.direction,
    leverageNum,
    leverageLabel: acsb.leverage,
    entryPrice,
    entryRange,
    stopLossPrice,
    stopLossFormatted,
    stopLossDetail,
    targets,
    extraTargets,
    margin,
    marginLabel: `$${margin.toFixed(2)} (Simulated 20x)`,
    positionSizeLabel: riskMetrics.positionSizeLabel,
    riskReward: riskMetrics.riskRewardLabel,
    score: acsb.score,
    analysisSentiment: acsb.analysisSentiment,
    exchange: acsb.exchange,
    timeframe: options.timeframe || (acsb.score >= 88 ? '4H' : acsb.score >= 80 ? '1H' : '15m'),
    createdAtMs: options.createdAtMs,
    trackingStartedAtMs: options.createdAtMs,
    highestPriceSinceSignal: initRefPrice,
    lowestPriceSinceSignal: initRefPrice,
    status: 'MONITORING',
    highestTpHit: 0,
    stoppedOut: false,
    anchoredToLive: Boolean(options.anchoredToLive) || acsb.coin.startsWith('KITE'),
    source: options.source || 'ACSB_AUTO'
  };
}

// Seed initial active signals from TOP_50_SCANNED_COINS (top >=65% high-confidence setups)
const INITIAL_COIN_SYMBOLS = ['KITE', 'BTC', 'ETH', 'SOL', 'BNB', 'SUI', 'PEPE', 'LINK', 'NEAR', 'XRP', 'ATOM', 'AVAX'];

function createInitialSyncedSignals(): SyncedSignalItem[] {
  const now = Date.now();
  // Staggered realistic start times so user sees both fresh ("4m 18s", "15m 30s") and longer ("2 days 4 hours") periods
  const staggeredOffsetsMs = [
    15 * 60 * 1000 + 30 * 1000,                  // 15m 30s
    (2 * 86400 + 4 * 3600 + 12 * 60) * 1000,     // 2 days 4 hours
    (3 * 3600 + 18 * 60 + 42) * 1000,            // 3h 18m 42s
    (48 * 60 + 15) * 1000,                       // 48m 15s
    (1 * 86400 + 6 * 3600) * 1000,               // 1 day 6 hours
    (12 * 60 + 45) * 1000,                       // 12m 45s
    (26 * 60 + 10) * 1000,                       // 26m 10s
    (1 * 3600 + 5 * 60) * 1000,                  // 1h 05m
    (52 * 60 + 20) * 1000,                       // 52m 20s
    (4 * 3600 + 22 * 60) * 1000,                 // 4h 22m
    (35 * 60 + 5) * 1000,                        // 35m 05s
    (19 * 60 + 50) * 1000                        // 19m 50s
  ];

  const initialCoins = INITIAL_COIN_SYMBOLS
    .map(sym => TOP_50_SCANNED_COINS.find(c => c.symbol === sym))
    .filter((c): c is ScannedCoin => Boolean(c));

  return initialCoins.map((coin, index) => {
    const acsb = generateSignalForCoin(coin);
    const createdAtMs = now - (staggeredOffsetsMs[index] || (index + 1) * 15 * 60 * 1000);
    return buildSyncedSignalFromAcsb(acsb, {
      createdAtMs,
      source: 'ACSB_AUTO',
      anchoredToLive: coin.symbol === 'KITE'
    });
  });
}

const INITIAL_TELEGRAM_FEED: TelegramFeedPost[] = [];

function isValidSyncedSignal(item: unknown): item is SyncedSignalItem {
  if (!item || typeof item !== 'object') return false;
  const s = item as Record<string, unknown>;
  return (
    typeof s.id === 'string' &&
    typeof s.symbol === 'string' &&
    typeof s.pair === 'string' &&
    (s.direction === 'LONG' || s.direction === 'SHORT') &&
    typeof s.entryPrice === 'number' && !isNaN(s.entryPrice) && s.entryPrice > 0 &&
    typeof s.stopLossPrice === 'number' && !isNaN(s.stopLossPrice) &&
    typeof s.leverageNum === 'number' && s.leverageNum > 0 &&
    typeof s.margin === 'number' && s.margin > 0 &&
    typeof s.createdAtMs === 'number' && !isNaN(s.createdAtMs) &&
    typeof s.trackingStartedAtMs === 'number' && !isNaN(s.trackingStartedAtMs) &&
    typeof s.highestPriceSinceSignal === 'number' && !isNaN(s.highestPriceSinceSignal) &&
    typeof s.lowestPriceSinceSignal === 'number' && !isNaN(s.lowestPriceSinceSignal) &&
    Array.isArray(s.targets) &&
    s.targets.length === 5 &&
    s.targets.every(
      (t: unknown) =>
        Boolean(t && typeof t === 'object' && typeof (t as Record<string, unknown>).price === 'number' && typeof (t as Record<string, unknown>).level === 'number')
    )
  );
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

const SignalSyncContext = createContext<SignalSyncContextValue | undefined>(undefined);

export const SignalSyncProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [syncedSignals, setSyncedSignals] = useState<SyncedSignalItem[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_SIGNALS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const valid = parsed.filter(isValidSyncedSignal);
          if (valid.length > 0) {
            return valid;
          }
        }
      }
    } catch {
      // Ignore storage read error
    }
    return createInitialSyncedSignals();
  });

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
    return INITIAL_TELEGRAM_FEED;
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

  // Collect all symbols from syncedSignals + Spot Holdings / Market Overview
  const trackedSymbols = useMemo(() => {
    const syms = new Set<string>(['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT']);
    syncedSignals.forEach(s => syms.add(s.symbol));
    return Array.from(syms);
  }, [syncedSignals]);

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

  // Persist syncedSignals & telegramFeed to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SIGNALS_KEY, JSON.stringify(syncedSignals));
    } catch {
      // Ignore quota errors
    }
  }, [syncedSignals]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_TG_FEED_KEY, JSON.stringify(telegramFeed));
    } catch {
      // Ignore quota errors
    }
  }, [telegramFeed]);

  // Helper to convert any SyncedSignalItem into the ACSB format (moved before pushSignalForCoin)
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

  // Fetch Binance 1m klines strictly AFTER trackingStartedAtMs on load for signals > 60s old
  // so genuine TP/SL hits that occurred while the app was closed are accurately preserved
  useEffect(() => {
    const now = Date.now();
    const candidates = syncedSignals.filter(
      sig =>
        sig.anchoredToLive &&
        sig.symbol !== 'KITEUSDT' &&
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
        let rawKlines: unknown = null;
        try {
          const res = await fetch(directUrl);
          if (res.ok) {
            rawKlines = await res.json();
          }
        } catch {
          // Fallback to backend proxy
        }
        if (!Array.isArray(rawKlines)) {
          const proxyRes = await fetch(`/api/binance/klines?symbol=${encodeURIComponent(sig.symbol)}&startTime=${sig.trackingStartedAtMs}&limit=1000`);
          if (proxyRes.ok) {
            rawKlines = await proxyRes.json();
          }
        }
        if (cancelled || !Array.isArray(rawKlines)) return;

        // Strictly keep 1m candles whose open time is >= trackingStartedAtMs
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
            let highestHit = current.highestTpHit;
            let stopped: boolean = current.stoppedOut;
            let stoppedAt = current.stoppedOutAt;
            let stoppedRoi = current.stoppedOutRoiPct;

            const nextTargets = current.targets.map(t => ({ ...t }));

            for (const candle of postSignalCandles) {
              const candleHigh = calibrateToRealMarket(current.symbol, parseFloat(candle[2]));
              const candleLow = calibrateToRealMarket(current.symbol, parseFloat(candle[3]));
              const candleCloseTime = typeof candle[6] === 'number' ? candle[6] : candle[0] + 60_000;

              if (!isNaN(candleHigh) && candleHigh > 0) {
                nextHigh = Math.max(nextHigh, candleHigh);
              }
              if (!isNaN(candleLow) && candleLow > 0) {
                nextLow = Math.min(nextLow, candleLow);
              }

              // Check SL against candle low/high if not yet stopped out
              if (!stopped) {
                const slHitInCandle = isLong ? candleLow <= current.stopLossPrice : candleHigh >= current.stopLossPrice;
                if (slHitInCandle && highestHit === 0) {
                  stopped = true;
                  stoppedAt = candleCloseTime;
                  stoppedRoi = computeLevelRoiPct(current.direction, current.entryPrice, current.stopLossPrice, current.leverageNum);
                  break;
                }
              }

              // Check TP1..TP5 chronologically in this candle
              for (const t of nextTargets) {
                if (!t.hit) {
                  const tpReached = isLong ? candleHigh >= t.price : candleLow <= t.price;
                  if (tpReached) {
                    t.hit = true;
                    t.hitAt = candleCloseTime;
                    t.hitRoiPct = computeLevelRoiPct(current.direction, current.entryPrice, t.price, current.leverageNum);
                    if (t.level > highestHit) {
                      highestHit = t.level;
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
              highestTpHit: highestHit,
              stoppedOut: stopped,
              stoppedOutAt: stoppedAt,
              stoppedOutRoiPct: stoppedRoi,
              status: nextStatus
            };
          })
        );
      } catch {
        // Silent failure if klines API temporarily unreachable; live WS continues
      }
    };

    candidates.forEach(sig => {
      loadKlinesForSignal(sig);
    });

    return () => {
      cancelled = true;
    };
  }, [syncedSignals]);

  // Anchor un-anchored initial signals on their first live Binance price tick,
  // track highestPriceSinceSignal / lowestPriceSinceSignal strictly after signal creation,
  // and continuously run multi-level TP1..TP5 & Stop Loss detection across ALL synced signals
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
    }> = [];
    let didChange = false;

    const updatedSignals = syncedSignals.map(sig => {
      const tick = prices[sig.symbol];
      const livePrice = tick ? tick.price : getLivePrice(sig.symbol);
      const isLiveFeedReady = Boolean(tick && tick.source !== 'Initial');

      if (!livePrice || isNaN(livePrice) || livePrice <= 0 || sig.entryPrice <= 0) {
        return sig;
      }

      // Step A: Anchor initial preset signals once when real Binance tick arrives
      if (!sig.anchoredToLive && isLiveFeedReady && livePrice > 0) {
        didChange = true;
        const isLong = sig.direction === 'LONG';
        const anchorEntry = isLong ? livePrice * 0.9965 : livePrice * 1.0035;
        const bandLow = isLong ? anchorEntry * 0.9975 : anchorEntry * 1.0025;
        const bandHigh = isLong ? anchorEntry * 1.0025 : anchorEntry * 0.9975;
        const slPrice = isLong ? anchorEntry * 0.978 : anchorEntry * 1.022;
        const targetMoves = [0.006, 0.0125, 0.022, 0.038, 0.06];
        const extraMoves = [0.085, 0.12, 0.16];
        const anchoredTargets = targetMoves.map((move, idx) => {
          const tpPrice = isLong ? anchorEntry * (1 + move) : anchorEntry * (1 - move);
          return {
            level: idx + 1,
            label: `TP${idx + 1}`,
            price: tpPrice,
            priceFormatted: formatDynamicPrice(tpPrice),
            expectedRoiPct: computeLevelRoiPct(sig.direction, anchorEntry, tpPrice, sig.leverageNum),
            hit: false
          };
        });
        const tp3Price = anchoredTargets[2]?.price || anchorEntry;
        const riskMetrics = computeSignalRiskMetrics({
          avgEntry: anchorEntry,
          stoplossPrice: slPrice,
          tp3Price,
          leverageNum: sig.leverageNum,
          positionSizeUsd: sig.margin * sig.leverageNum
        });

        return {
          ...sig,
          entryPrice: anchorEntry,
          entryRange: isLong
            ? `${formatDynamicPrice(bandLow)} - ${formatDynamicPrice(bandHigh)}`
            : `${formatDynamicPrice(bandHigh)} - ${formatDynamicPrice(bandLow)}`,
          stopLossPrice: slPrice,
          stopLossFormatted: formatDynamicPrice(slPrice),
          stopLossDetail: riskMetrics.stopLossDetail,
          positionSizeLabel: riskMetrics.positionSizeLabel,
          riskReward: riskMetrics.riskRewardLabel,
          targets: anchoredTargets,
          extraTargets: extraMoves.map((move, idx) => {
            const tpPrice = isLong ? anchorEntry * (1 + move) : anchorEntry * (1 - move);
            return {
              targetNum: idx + 6,
              price: formatDynamicPrice(tpPrice),
              roi: `+${computeLevelRoiPct(sig.direction, anchorEntry, tpPrice, sig.leverageNum).toFixed(1)}% ROI`
            };
          }),
          trackingStartedAtMs: now,
          highestPriceSinceSignal: livePrice,
          lowestPriceSinceSignal: livePrice,
          status: 'MONITORING' as SyncedTradeStatus,
          highestTpHit: 0,
          stoppedOut: false,
          anchoredToLive: true
        };
      }

      // Skip target/SL evaluation if not yet anchored, feed isn't live, or tick predates trackingStart
      if (!sig.anchoredToLive || !isLiveFeedReady || !tick || tick.lastUpdated < sig.trackingStartedAtMs) {
        return sig;
      }

      // Skip target/SL evaluation if already stopped out or all 5 targets hit
      if (sig.stoppedOut || sig.highestTpHit >= 5) {
        return sig;
      }

      const isLong = sig.direction === 'LONG';
      const prevHigh = sig.highestPriceSinceSignal > 0 ? sig.highestPriceSinceSignal : livePrice;
      const prevLow = sig.lowestPriceSinceSignal > 0 ? sig.lowestPriceSinceSignal : livePrice;
      const nextHigh = Math.max(prevHigh, livePrice);
      const nextLow = Math.min(prevLow, livePrice);
      const extremeChanged = nextHigh > prevHigh || nextLow < prevLow;

      // Check Stop Loss first using tracked low (LONG) or high (SHORT) since signal creation
      const slTriggered = isLong ? nextLow <= sig.stopLossPrice : nextHigh >= sig.stopLossPrice;
      if (slTriggered) {
        didChange = true;
        const slRoiPct = computeLevelRoiPct(sig.direction, sig.entryPrice, sig.stopLossPrice, sig.leverageNum);
        const periodStr = formatElapsedPeriod(sig.createdAtMs, now);
        const alertKey = `${sig.id}-SL`;

        if (autoForwardTpSl && telegramBotToken.trim() && connectedChannel.trim() && !sentAlertsRef.current.has(alertKey)) {
          sentAlertsRef.current.add(alertKey);
          pendingTelegramAlerts.push({
            alertKey,
            pair: `#${sig.pair}`,
            type: 'SL',
            messageText: `#${sig.pair} Stop-Loss Hit ❌ (STOPPED OUT)`,
            profitText: `Loss: ${slRoiPct.toFixed(4)}% 📉`,
            periodText: `Period: ${periodStr} ⏰`,
            html: formatTelegramTpSlAlertHtml({
              pair: sig.pair,
              direction: sig.direction,
              leverageNum: sig.leverageNum,
              type: 'SL',
              targetPriceFormatted: sig.stopLossFormatted,
              entryPriceFormatted: formatDynamicPrice(sig.entryPrice),
              roiPct: slRoiPct,
              periodText: periodStr
            })
          });
        } else {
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
          stoppedOut: true,
          stoppedOutAt: now,
          stoppedOutRoiPct: slRoiPct,
          status: 'STOPPED OUT' as SyncedTradeStatus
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
          if (t.level > highestHit) {
            highestHit = t.level;
          }
          const exactTargetRoi = computeLevelRoiPct(sig.direction, sig.entryPrice, t.price, sig.leverageNum);
          const periodStr = formatElapsedPeriod(sig.createdAtMs, now);
          const alertKey = `${sig.id}-TP${t.level}`;

          if (autoForwardTpSl && telegramBotToken.trim() && connectedChannel.trim() && !sentAlertsRef.current.has(alertKey)) {
            sentAlertsRef.current.add(alertKey);
            pendingTelegramAlerts.push({
              alertKey,
              pair: `#${sig.pair}`,
              type: 'TP',
              messageText: `#${sig.pair} Take-Profit target ${t.level} ✅`,
              profitText: `Profit: ${exactTargetRoi.toFixed(4)}% 📈`,
              periodText: `Period: ${periodStr} ⏰`,
              html: formatTelegramTpSlAlertHtml({
                pair: sig.pair,
                direction: sig.direction,
                leverageNum: sig.leverageNum,
                type: 'TP',
                targetLevel: t.level,
                targetPriceFormatted: t.priceFormatted,
                entryPriceFormatted: formatDynamicPrice(sig.entryPrice),
                roiPct: exactTargetRoi,
                periodText: periodStr
              })
            });
          } else {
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

      if (targetUpdated || extremeChanged) {
        didChange = true;
        const nextStatus: SyncedTradeStatus = highestHit > 0
          ? (`TP${highestHit} HIT ✅` as SyncedTradeStatus)
          : 'MONITORING';

        return {
          ...sig,
          highestPriceSinceSignal: nextHigh,
          lowestPriceSinceSignal: nextLow,
          targets: nextTargets,
          highestTpHit: highestHit,
          status: nextStatus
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

    // Dispatch real Telegram API messages for newly triggered TP/SL alerts
    if (pendingTelegramAlerts.length > 0) {
      const targetCh = normalizeTelegramChatId(connectedChannel);
      const token = telegramBotToken.trim();
      pendingTelegramAlerts.forEach(async (alert) => {
        const res = await sendTelegramHtmlMessage(token, targetCh, alert.html);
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
          ? 'Connected to Asraful Crypto Signal ✅'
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

  // Push a signal from any scanned coin -> immediately appears in Signals & Portfolio tabs,
  // and auto-forwards to connected Telegram channel if enabled
  const pushSignalForCoin = useCallback(
    (
      coin: ScannedCoin,
      customTimestampMs?: number,
      source: 'ACSB_AUTO' | 'SCANNER' | 'SIMULATED' = 'SCANNER'
    ): SyncedSignalItem => {
      const now = customTimestampMs || Date.now();
      const normSym = coin.pair.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const liveTick = getPriceData(normSym);
      const livePrice = liveTick && liveTick.price > 0 ? liveTick.price : coin.rawPrice;
      const acsb = generateSignalForCoin(coin);

      const newSignal = buildSyncedSignalFromAcsb(acsb, {
        createdAtMs: now,
        anchorPrice: livePrice > 0 ? livePrice : coin.rawPrice,
        source,
        anchoredToLive: Boolean(liveTick && liveTick.source !== 'Initial') || coin.symbol === 'KITE'
      });

      const alreadyExists = source === 'SCANNER' && syncedSignals.some(s => s.symbol === normSym && !s.stoppedOut);
      if (!alreadyExists) {
        setSyncedSignals(prev => {
          if (source === 'SCANNER' && prev.some(s => s.symbol === normSym && !s.stoppedOut)) {
            return prev;
          }
          return [newSignal, ...prev];
        });
      }

      // Auto-forward newly created signal via real Telegram Bot API if enabled and configured
      if (!alreadyExists && autoForwardSignals && telegramBotToken.trim() && connectedChannel.trim()) {
        const token = telegramBotToken.trim();
        const targetCh = normalizeTelegramChatId(connectedChannel);
        const formattedSig = toAcsbSignalFormat(newSignal);
        const html = formatTelegramSignalHtml(formattedSig, { includeRiskMetrics });

        sendTelegramHtmlMessage(token, targetCh, html).then((res) => {
          const entryLog: TelegramFeedPost = {
            id: `tg-entry-${newSignal.id}`,
            pair: `#${newSignal.pair}`,
            message: `#${newSignal.pair} (${newSignal.direction} ${newSignal.leverageNum}x) Auto-Forwarded`,
            profitText: `Entry: $${formatDynamicPrice(newSignal.entryPrice)} • TP1: $${newSignal.targets[0]?.priceFormatted}`,
            periodText: res.ok ? `Sent to ${res.chatUsername || targetCh}` : `Error: ${res.error}`,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            type: 'ENTRY',
            channel: res.chatUsername || targetCh,
            deliveryStatus: res.ok ? 'Delivered' : 'Error',
            errorMessage: res.error,
            messageId: res.messageId,
            latencyMs: res.latencyMs
          };
          setTelegramFeed(prev => [entryLog, ...prev].slice(0, 30));
        });
      }

      return newSignal;
    },
    [syncedSignals, getPriceData, autoForwardSignals, telegramBotToken, connectedChannel, includeRiskMetrics, toAcsbSignalFormat]
  );

  // Manual Telegram Broadcast from Signals screen -> sends real message via Telegram Bot API
  const broadcastSignalToTelegram = useCallback(
    async (acsbSig: AcsbSignal): Promise<TelegramSendResult> => {
      const token = telegramBotToken.trim();
      const targetCh = normalizeTelegramChatId(connectedChannel);
      const html = formatTelegramSignalHtml(acsbSig, { includeRiskMetrics });
      const res = await sendTelegramHtmlMessage(token, targetCh, html);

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

  // Rotate through remaining >=65% high-confidence scanner coins to simulate receiving a new live signal
  const receiveNextLiveSignal = useCallback((): SyncedSignalItem => {
    const existingSymbols = new Set(syncedSignals.map(s => s.symbol));
    const candidates = TOP_50_SCANNED_COINS.filter(c => c.score >= 65);
    const unseen = candidates.find(c => !existingSymbols.has(`${c.symbol}USDT`));
    const chosenCoin = unseen || candidates[Math.floor(Math.random() * Math.min(candidates.length, 15))];
    return pushSignalForCoin(chosenCoin, Date.now(), 'SIMULATED');
  }, [syncedSignals, pushSignalForCoin]);

  const removeSyncedSignal = useCallback((id: string) => {
    setSyncedSignals(prev => prev.filter(s => s.id !== id));
  }, []);

  const resetSyncedSignals = useCallback(() => {
    sentAlertsRef.current.clear();
    klinesCheckedRef.current.clear();
    const fresh = createInitialSyncedSignals();
    setSyncedSignals(fresh);
  }, []);

  const value: SignalSyncContextValue = {
    syncedSignals,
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
