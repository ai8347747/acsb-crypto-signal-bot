import fs from 'node:fs/promises';
import path from 'node:path';
import { initializeApp, getApps, getApp, cert } from 'firebase-admin/app';
import { Firestore, FieldValue } from 'firebase-admin/firestore';
import {
  evaluateLongSpecialist,
  evaluateShortSpecialist,
  resolveSpecialistPairConflict,
  type StrategyEvaluationResult,
  type EntryTimeframe,
  type SignalDirection,
  type HtfAlignmentMode,
  type PillarBreakdown,
  type ConflictResolutionMode
} from '../src/engine/acsbStrategyEngine';
import { postMortemAll65, type QuantCandleBar } from '../src/engine/quant65Engine';
import {
  ConfluenceStateStore,
  getOrCreateAdminFirestore,
  recordTradeCalibration,
  getCalibrationMaps,
  isFirestoreTemporarilyPaused,
  reportFirestoreUnavailable
} from './stateStore';
import {
  ResilientExchangeClient,
  DEFAULT_LIQUID_PERP_SYMBOLS
} from './exchangeClient';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { appendPermanentSignal, appendPermanentTrade, getDateKeyDhaka } from '../permanentLog.js';
import {
  buildNewSignalTelegramMessage,
  buildFollowUpTelegramMessage
} from '../telegramDeepLinks.js';
import {
  evaluateDeltaRiverBonusSafe,
  evaluateTriadFinalistSafe,
  type DeltaRiverBonusResult
} from '../deltaRiverBonus.js';
import { renderDeltaRiverSignalPng } from '../deltaRiverChartPng.js';
import { maybeAutoExecuteSignal, syncBreakevenStopOnBinance } from './liveTradingClient';

const TABLE_SIGNALS_HISTORY = 'signals_history';
const SHADOW_MODE = false;
const SIGNAL_MODE = 'LIVE';
const MAX_ADX_CEILING = Math.max(18, Math.min(45, Number(process.env.MAX_ADX || 42)));
const MIN_DEDUP_COOLDOWN_MS = 60 * 60 * 1000;
const OPPOSITE_FLIP_COOLDOWN_MINUTES = Math.max(
  15,
  Math.min(30, Number(process.env.OPPOSITE_FLIP_COOLDOWN_MINUTES || 20))
);
const OPPOSITE_FLIP_COOLDOWN_MS = OPPOSITE_FLIP_COOLDOWN_MINUTES * 60_000;
const CONFLICT_RESOLUTION_MODE: ConflictResolutionMode =
  String(process.env.CONFLICT_RESOLUTION_MODE || 'STRICT').trim().toUpperCase() === 'SCORE_MARGIN_15'
    ? 'SCORE_MARGIN_15'
    : 'STRICT';
const CONFLICT_SCORE_MARGIN = Math.max(
  5,
  Math.min(40, Number(process.env.SCORE_WINNER_MIN_MARGIN || 15))
);

function buildDirCooldownKey(symbol: string, timeframe: string, direction: string): string {
  return `${String(symbol || '').toUpperCase()}_${String(timeframe || '15m').toLowerCase()}_${String(direction || '').toUpperCase()}`;
}

function isSupabaseRowSettled(row: any): boolean {
  const status = String(row?.status || '').toUpperCase();
  if (row?.archived === true || status === 'CLOSED') return true;
  const raw = row?.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
  return Boolean(raw.frozen || raw.hit_10_pct_roi || raw.closedByBeLock || raw.sl_hit || raw.sl_hit_before_10);
}

let cachedScannerSupabase: SupabaseClient | null | undefined = undefined;
function getScannerSupabase(): SupabaseClient | null {
  if (cachedScannerSupabase !== undefined) return cachedScannerSupabase;
  const url = (
    process.env.SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    ''
  ).trim();
  const key = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
  if (!url || !key) {
    cachedScannerSupabase = null;
    return null;
  }
  try {
    cachedScannerSupabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  } catch {
    cachedScannerSupabase = null;
  }
  return cachedScannerSupabase;
}

const DEFAULT_TRADE_LEVERAGE = 5;
const STRATEGY_CONFIG_VERSION = 3;
const STOP_LOSS_NET_ROI_PCT = 25.0;
const TP1_NET_ROI_PCT = 12.0;
const BE_TRIGGER_NET_ROI_PCT = 7.0;
const BE_LOCK_NET_ROI_PCT = 0.5;
const MAX_SAME_DIR_PER_HOUR = 2;
const MAX_ACTIVE_AT_RISK_PER_DIR = 3;
const FIREBASE_PROJECT_ID = 'acsb-crypto-bot';
const STATE_FILE_PATH = path.resolve(process.cwd(), 'data', 'forward-test-state.json');
const SIGNALS_STATE_FILE_PATH = path.resolve(process.cwd(), 'data', 'signals-state.json');
const PAPER_NOTIONAL_USD = 100;
const UNIVERSE_REFRESH_MS = 6 * 3_600_000;
const MIN_DISCOVERY_VOLUME_USD = 5_000_000;
const MAX_DISCOVERY_PAIRS = 160;
const BATCH_CONCURRENCY = 6;
const BATCH_DELAY_MS = 100;

export type ForwardTradeStatus = 'ACTIVE' | 'TP1_HIT' | 'TP2_HIT' | 'TP3_HIT' | 'SL_HIT';

export interface ForwardTestTrade {
  id: string;
  symbol: string;
  pair: string;
  direction: SignalDirection;
  timeframe: EntryTimeframe;
  confluenceScore: number;
  pillars: PillarBreakdown;
  alignedIndicators: string[];
  reasoning: string;
  entryPrice: number;
  entryLow: number;
  entryHigh: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  rrRatio: number;
  rrTp3Ratio: number;
  status: ForwardTradeStatus;
  tp1Hit: boolean;
  tp1HitAt: number | null;
  tp2Hit: boolean;
  tp2HitAt: number | null;
  tp3Hit: boolean;
  tp3HitAt: number | null;
  slHit: boolean;
  slHitAt: number | null;
  highestPrice: number;
  lowestPrice: number;
  lastPrice: number;
  feePct: number;
  leverage?: number;
  grossPnlPct: number;
  netPnlPct: number;
  netPnlUsd: number;
  openedAt: number;
  closedAt: number | null;
  updatedAt: number;
  telegramMessageId?: number | null;
  originalStopLoss?: number;
  beArmed?: boolean;
  beStopPrice?: number | null;
  beAlertSent?: boolean;
  closedByBeLock?: boolean;
  newAlertSent?: boolean;
  tp1AlertSent?: boolean;
  tp2AlertSent?: boolean;
  slAlertSent?: boolean;
  baseScore?: number;
  deltaRiverBonus?: DeltaRiverBonusResult | null;
  deltaRiverTags?: string[];
  triadPromoted?: boolean;
  shadowMode?: boolean;
  autoExecution?: boolean;
}

export interface ScannerConfigState {
  scanSymbolsMode: 'ALL' | 'CUSTOM';
  symbols: string[];
  entryTimeframe: EntryTimeframe;
  scanIntervalMs: number;
  priceMonitorIntervalMs: number;
  coinCooldownMs: number;
  maxActiveSignals: number;
  minConfluenceScore: number;
  minRiskReward: number;
  minAdx: number;
  volumeSpikeMultiplier: number;
  htfAlignmentMode: HtfAlignmentMode;
  heartbeatIntervalMs: number;
  roundTripFeePct: number;
}

export interface CoinScanVerdict {
  symbol: string;
  pair: string;
  livePrice: number;
  timeframe: EntryTimeframe;
  htfBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  htf1hBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  htf4hBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  direction: SignalDirection | null;
  confluenceScore: number;
  adx14: number;
  rsi14: number;
  volumeRatio: number;
  rrRatio: number;
  smcStructure: string;
  passed: boolean;
  cooldownRemainingMs: number;
  statusLabel: string;
  lockBadge?: string | null;
  blockReasons: string[];
  missingCriteria: string[];
  evaluatedAt: number;
}

export interface NearMissSummary {
  symbol: string;
  pair: string;
  direction: SignalDirection | null;
  confluenceScore: number;
  minConfluenceScore: number;
  missingScore: number;
  adx14: number;
  volumeRatio: number;
  rrRatio: number;
  htf1hBias: string;
  htf4hBias: string;
  missingCriteria: string[];
  blockReasons: string[];
}

export interface TelegramDiagnosticsStatus {
  configured: boolean;
  tokenPresent: boolean;
  chatIdPresent: boolean;
  adminChatIdPresent: boolean;
  lastSuccessAt: number | null;
  lastAttemptAt: number | null;
  lastStatusCode: number | null;
  lastMessageId: number | null;
  lastError: string | null;
}

export interface ScanFunnelDiagnostics {
  cycleNumber: number;
  startedAt: number | null;
  completedAt: number | null;
  durationMs: number | null;
  totalPairsLoaded: number;
  pairsFetchedOk: number;
  pairsFetchFailed: number;
  fetchErrors: Array<{ symbol: string; error: string }>;
  rejectedHtf: number;
  rejectedAdx: number;
  rejectedVolumeVwap: number;
  rejectedConfluence: number;
  rejectedRr: number;
  rejectedCooldown: number;
  rejectedMaxActiveCap: number;
  rejectedRrCooldownCap: number;
  rejectedConflictSkipped: number;
  rejectedMutexLock: number;
  passedCandidates: number;
  totalSignalsEmitted: number;
  cumulativeSignalsEmitted: number;
  topNearMisses: NearMissSummary[];
  discovery: {
    mode: 'ALL' | 'CUSTOM';
    source: string;
    pairCount: number;
    totalEligible: number;
    minVolumeUsd: number;
    lastRefreshedAt: number | null;
    error: string | null;
  };
  quantEngine: {
    mode: string;
    pythonUrl: string;
    lastPythonOk: boolean;
    lastPythonError: string | null;
    lastLatencyMs: number | null;
  };
  telegramStatus: TelegramDiagnosticsStatus;
}

export interface IndicatorPerformanceRow {
  indicator: string;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  avgNetPnlPct: number;
  profitFactor: number;
  totalNetPnlUsd: number;
}

export interface StrategyPillarPerformanceRow {
  pillar: string;
  avgScore: number;
  winRatePct: number;
  trades: number;
}

export interface PersistedScannerOverrides {
  configVersion?: number;
  scanSymbolsMode?: 'ALL' | 'CUSTOM';
  customSymbols?: string[];
  entryTimeframe?: EntryTimeframe;
  scanIntervalMs?: number;
  coinCooldownHours?: number;
  maxActiveSignals?: number;
  minConfluenceScore?: number;
  minRiskReward?: number;
  minAdx?: number;
  volumeSpikeMultiplier?: number;
  htfAlignmentMode?: HtfAlignmentMode;
}

export interface ForwardTestPersistedState {
  activeTrades: ForwardTestTrade[];
  closedTrades: ForwardTestTrade[];
  cooldowns: Record<string, number>;
  lastClosedBySymbol?: Record<string, { direction: SignalDirection; closedAt: number }>;
  latestVerdicts: Record<string, CoinScanVerdict>;
  savedConfig?: PersistedScannerOverrides;
  latestDiagnostics?: ScanFunnelDiagnostics;
  stats: {
    startedAt: number;
    scanCycles: number;
    totalPairsScanned: number;
    totalSignalsGenerated: number;
    errorCount: number;
    lastScanAt: number | null;
    lastScanDurationMs: number | null;
    lastHeartbeatAt: number | null;
    lastErrorMessage: string | null;
    lastErrorAt: number | null;
  };
  updatedAt: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseBoolEnv(raw: string | undefined, defaultVal: boolean): boolean {
  if (raw === undefined || raw === null) return defaultVal;
  const val = String(raw).trim().toLowerCase();
  if (!val) return defaultVal;
  if (['false', '0', 'no', 'off', 'disabled'].includes(val)) return false;
  if (['true', '1', 'yes', 'on', 'enabled'].includes(val)) return true;
  return defaultVal;
}

export function isEmbeddedScannerEnabled(): boolean {
  return parseBoolEnv(process.env.ENABLE_EMBEDDED_SCANNER, false);
}

function getEffectiveTradeLeverage(trade: Pick<ForwardTestTrade, 'leverage'>): number {
  const raw = Number(trade.leverage || DEFAULT_TRADE_LEVERAGE);
  return Number.isFinite(raw) && raw > 0 ? Math.min(DEFAULT_TRADE_LEVERAGE, raw) : DEFAULT_TRADE_LEVERAGE;
}

function getTradeRoundTripFeeRoiPct(trade: Pick<ForwardTestTrade, 'feePct' | 'leverage'>, configFeePct = 0.1): number {
  const lev = getEffectiveTradeLeverage(trade);
  const rawFee = Number(trade.feePct);
  if (Number.isFinite(rawFee) && rawFee >= 0.4) return rawFee;
  return Number((configFeePct * lev).toFixed(4));
}

function formatPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '0.00';
  if (p >= 1000) return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (p >= 1) return p.toFixed(3);
  if (p >= 0.01) return p.toFixed(5);
  return p.toFixed(7);
}

function formatDynamicFixed(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '0.00';
  if (p >= 100) return p.toFixed(2);
  if (p >= 1) return p.toFixed(4);
  if (p >= 0.01) return p.toFixed(5);
  return p.toFixed(7);
}

function formatDuration(ms: number): string {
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

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function pctMove(direction: SignalDirection, entry: number, exitPrice: number): number {
  if (entry <= 0 || exitPrice <= 0) return 0;
  return direction === 'LONG' ? ((exitPrice - entry) / entry) * 100 : ((entry - exitPrice) / entry) * 100;
}

function computeForwardTradeGrossPct(trade: ForwardTestTrade, currentPrice: number): number {
  const lev = getEffectiveTradeLeverage(trade);
  if (trade.tp1Hit) {
    return Number((pctMove(trade.direction, trade.entryPrice, trade.tp1) * lev).toFixed(4));
  }
  if (trade.slHit) {
    return Number((pctMove(trade.direction, trade.entryPrice, trade.stopLoss) * lev).toFixed(4));
  }
  if (currentPrice > 0) {
    return Number((pctMove(trade.direction, trade.entryPrice, currentPrice) * lev).toFixed(4));
  }
  return 0;
}

export class AcsbScannerService {
  private readonly exchange = new ResilientExchangeClient();
  private readonly portfolioStore = new ConfluenceStateStore();
  private db: Firestore | null = null;
  private config: ScannerConfigState;
  private state: ForwardTestPersistedState;
  private diagnostics: ScanFunnelDiagnostics;
  private running = false;
  private scanInFlight = false;
  private activeScanPromise: Promise<{
    scanned: number;
    emitted: number;
    activeCount: number;
    durationMs: number;
    diagnostics: ScanFunnelDiagnostics;
  }> | null = null;
  private priceMonitorInFlight = false;
  private scanTimer: NodeJS.Timeout | null = null;
  private priceTimer: NodeJS.Timeout | null = null;
  private startedAtMs = Date.now();
  private lastAdminAlertByKey = new Map<string, number>();
  private initialized = false;
  private lastDiscoveryAt = 0;
  private telegramQueue: Promise<void> = Promise.resolve();
  private telegramLastSendAtMs = 0;
  private telegramRetryAfterUntilMs = 0;
  private telegramThrottleLoggedAtMs = 0;
  private readonly minTelegramIntervalMs = 3100;
  private shutdownPromise: Promise<void> | null = null;
  private finalHeartbeatSent = false;

  constructor() {
    const rawSymbols = (process.env.SCAN_SYMBOLS || '').trim();
    const upperRaw = rawSymbols.toUpperCase();
    const isAllMode = !rawSymbols || upperRaw === 'ALL' || upperRaw === 'AUTO';
    const initialSymbols = isAllMode
      ? [...DEFAULT_LIQUID_PERP_SYMBOLS]
      : rawSymbols
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter((s) => s && s !== 'ALL' && s !== 'AUTO');

    const tfRaw = (process.env.ENTRY_TIMEFRAME || '15m').trim();
    const entryTimeframe: EntryTimeframe = tfRaw === '5m' ? '5m' : '15m';

    const htfRaw = (process.env.HTF_ALIGNMENT_MODE || 'SOFT').trim().toUpperCase();
    const htfAlignmentMode: HtfAlignmentMode = htfRaw === 'STRICT' ? 'STRICT' : 'SOFT';

    this.config = {
      scanSymbolsMode: isAllMode ? 'ALL' : 'CUSTOM',
      symbols: initialSymbols.length > 0 ? initialSymbols : [...DEFAULT_LIQUID_PERP_SYMBOLS],
      entryTimeframe,
      scanIntervalMs: Math.max(15_000, Number(process.env.SCAN_INTERVAL_MS || 60_000)),
      priceMonitorIntervalMs: Math.max(5_000, Number(process.env.PRICE_MONITOR_INTERVAL_MS || 15_000)),
      coinCooldownMs: 0, // Zero SL cooldown; 60m same-direction dedup only
      maxActiveSignals: 0, // 0 = Unlimited simultaneous active trades
      minConfluenceScore: Math.max(40, Math.min(99, Number(process.env.MIN_CONFLUENCE_SCORE || 80))),
      minRiskReward: Math.max(0.5, Math.min(6.0, Number(process.env.MIN_RISK_REWARD || 0.68))),
      minAdx: Math.max(8, Math.min(45, Number(process.env.MIN_ADX || 14))),
      volumeSpikeMultiplier: Math.max(0.5, Math.min(5.0, Number(process.env.VOLUME_SPIKE_MULTIPLIER || 0.9))),
      htfAlignmentMode,
      heartbeatIntervalMs: Math.max(300_000, Number(process.env.HEARTBEAT_INTERVAL_HOURS || 5) * 3_600_000),
      roundTripFeePct: Math.max(0, Math.min(1, Number(process.env.ROUND_TRIP_FEE_PCT || 0.1)))
    };

    this.state = this.createEmptyState();
    this.diagnostics = this.createEmptyDiagnostics();
    this.initFirebaseAdmin();
  }

  private createEmptyDiagnostics(): ScanFunnelDiagnostics {
    const tokenPresent = Boolean((process.env.TELEGRAM_BOT_TOKEN || '').trim());
    const chatIdPresent = Boolean((process.env.TELEGRAM_CHAT_ID || '').trim());
    const adminChatIdPresent = Boolean((process.env.TELEGRAM_ADMIN_CHAT_ID || '').trim());
    return {
      cycleNumber: 0,
      startedAt: null,
      completedAt: null,
      durationMs: null,
      totalPairsLoaded: this.config.symbols.length,
      pairsFetchedOk: 0,
      pairsFetchFailed: 0,
      fetchErrors: [],
      rejectedHtf: 0,
      rejectedAdx: 0,
      rejectedVolumeVwap: 0,
      rejectedConfluence: 0,
      rejectedRr: 0,
      rejectedCooldown: 0,
      rejectedMaxActiveCap: 0,
      rejectedRrCooldownCap: 0,
      rejectedConflictSkipped: 0,
      rejectedMutexLock: 0,
      passedCandidates: 0,
      totalSignalsEmitted: 0,
      cumulativeSignalsEmitted: 0,
      topNearMisses: [],
      discovery: {
        mode: this.config.scanSymbolsMode,
        source: this.config.scanSymbolsMode === 'ALL' ? 'pending-discovery' : 'custom-env',
        pairCount: this.config.symbols.length,
        totalEligible: this.config.symbols.length,
        minVolumeUsd: MIN_DISCOVERY_VOLUME_USD,
        lastRefreshedAt: null,
        error: null
      },
      quantEngine: {
        mode: 'CLASSIC_SCANNER_CORE',
        pythonUrl: '',
        lastPythonOk: false,
        lastPythonError: null,
        lastLatencyMs: null
      },
      telegramStatus: {
        configured: tokenPresent && chatIdPresent,
        tokenPresent,
        chatIdPresent,
        adminChatIdPresent,
        lastSuccessAt: null,
        lastAttemptAt: null,
        lastStatusCode: null,
        lastMessageId: null,
        lastError: null
      }
    };
  }

  private createEmptyState(): ForwardTestPersistedState {
    return {
      activeTrades: [],
      closedTrades: [],
      cooldowns: {},
      lastClosedBySymbol: {},
      latestVerdicts: {},
      stats: {
        startedAt: this.startedAtMs,
        scanCycles: 0,
        totalPairsScanned: 0,
        totalSignalsGenerated: 0,
        errorCount: 0,
        lastScanAt: null,
        lastScanDurationMs: null,
        lastHeartbeatAt: null,
        lastErrorMessage: null,
        lastErrorAt: null
      },
      updatedAt: Date.now()
    };
  }

  private initFirebaseAdmin(): void {
    try {
      const saJson = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
      if (!saJson && getApps().length === 0) {
        return;
      }
      let app;
      if (getApps().length > 0) {
        app = getApp();
      } else {
        const parsed = JSON.parse(saJson);
        if (typeof parsed.private_key === 'string' && !parsed.private_key.includes('\n')) {
          parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
        }
        app = initializeApp({
          credential: cert(parsed),
          projectId: parsed.project_id || FIREBASE_PROJECT_ID
        });
      }
      this.db = getOrCreateAdminFirestore(app);
      console.log('[ScannerService] Firestore connected via REST for Forward-Test persistence.');
    } catch (err: any) {
      console.warn('[ScannerService] Firestore unavailable, using local JSON fallback:', err?.message || err);
      this.db = null;
    }
  }

  private applyPersistedConfigOverrides(saved?: PersistedScannerOverrides): void {
    if (!saved || (saved.configVersion || 1) < STRATEGY_CONFIG_VERSION) {
      return;
    }
    if (saved.scanSymbolsMode === 'ALL' || saved.scanSymbolsMode === 'CUSTOM') {
      this.config.scanSymbolsMode = saved.scanSymbolsMode;
    }
    if (
      saved.scanSymbolsMode === 'CUSTOM' &&
      Array.isArray(saved.customSymbols) &&
      saved.customSymbols.length > 0
    ) {
      this.config.symbols = saved.customSymbols
        .map((s) => String(s).trim().toUpperCase())
        .filter((s) => s && s !== 'ALL');
    }
    if (saved.entryTimeframe === '5m' || saved.entryTimeframe === '15m') {
      this.config.entryTimeframe = saved.entryTimeframe;
    }
    if (Number.isFinite(saved.scanIntervalMs)) {
      this.config.scanIntervalMs = Math.max(15_000, Math.min(3_600_000, Number(saved.scanIntervalMs)));
    }
    if (Number.isFinite(saved.coinCooldownHours)) {
      this.config.coinCooldownMs = Math.max(0, Math.min(48 * 3_600_000, Number(saved.coinCooldownHours) * 3_600_000));
    }
    if (Number.isFinite(saved.maxActiveSignals)) {
      const cap = Math.round(Number(saved.maxActiveSignals));
      this.config.maxActiveSignals = cap <= 0 ? 0 : cap;
    }
    if (Number.isFinite(saved.minConfluenceScore)) {
      this.config.minConfluenceScore = Math.max(40, Math.min(99, Math.round(Number(saved.minConfluenceScore))));
    }
    if (Number.isFinite(saved.minRiskReward)) {
      this.config.minRiskReward = Math.max(1.1, Math.min(6.0, Number(saved.minRiskReward)));
    }
    if (Number.isFinite(saved.minAdx)) {
      this.config.minAdx = Math.max(8, Math.min(45, Number(saved.minAdx)));
    }
    if (Number.isFinite(saved.volumeSpikeMultiplier)) {
      this.config.volumeSpikeMultiplier = Math.max(0.5, Math.min(5.0, Number(saved.volumeSpikeMultiplier)));
    }
    if (saved.htfAlignmentMode === 'STRICT' || saved.htfAlignmentMode === 'SOFT') {
      this.config.htfAlignmentMode = saved.htfAlignmentMode;
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    await this.loadState();
    await this.refreshUniverseIfNeeded(true);
  }

  private async refreshUniverseIfNeeded(force = false): Promise<void> {
    if (this.config.scanSymbolsMode !== 'ALL') {
      this.diagnostics.discovery = {
        mode: 'CUSTOM',
        source: 'custom-config',
        pairCount: this.config.symbols.length,
        totalEligible: this.config.symbols.length,
        minVolumeUsd: MIN_DISCOVERY_VOLUME_USD,
        lastRefreshedAt: this.lastDiscoveryAt || Date.now(),
        error: null
      };
      return;
    }

    const now = Date.now();
    if (!force && this.lastDiscoveryAt > 0 && now - this.lastDiscoveryAt < UNIVERSE_REFRESH_MS) {
      return;
    }

    try {
      const discovered = await this.exchange.fetchTopLiquidUsdtPerps(
        MIN_DISCOVERY_VOLUME_USD,
        MAX_DISCOVERY_PAIRS
      );
      if (discovered.symbols.length > 0) {
        this.config.symbols = discovered.symbols;
        this.lastDiscoveryAt = discovered.fetchedAt;
        this.diagnostics.discovery = {
          mode: 'ALL',
          source: discovered.source,
          pairCount: discovered.symbols.length,
          totalEligible: discovered.totalEligible,
          minVolumeUsd: discovered.minVolumeUsd,
          lastRefreshedAt: discovered.fetchedAt,
          error: discovered.error
        };
        this.diagnostics.totalPairsLoaded = discovered.symbols.length;
        console.log(
          `[ScannerService] Auto-discovered ${discovered.symbols.length}/${discovered.totalEligible} liquid USDT Perp pairs (>=$15M 24h vol) via ${discovered.source}.`
        );
      }
    } catch (err: any) {
      this.diagnostics.discovery.error = err?.message || 'Universe discovery failed';
      console.warn('[ScannerService] Auto-discovery error, retaining previous list:', this.diagnostics.discovery.error);
    }
  }

  private async loadState(): Promise<void> {
    let loaded: Partial<ForwardTestPersistedState> | null = null;

    if (this.db && !isFirestoreTemporarilyPaused()) {
      try {
        const snap = await this.db.collection('acsb_forward_test').doc('state').get();
        if (snap.exists) {
          loaded = snap.data() as Partial<ForwardTestPersistedState>;
        }
      } catch (err: any) {
        reportFirestoreUnavailable('ScannerService', err);
      }
    }

    if (!loaded) {
      try {
        const raw = await fs.readFile(STATE_FILE_PATH, 'utf8');
        loaded = JSON.parse(raw) as Partial<ForwardTestPersistedState>;
      } catch {
        loaded = null;
      }
    }

    if (loaded) {
      const base = this.createEmptyState();
      this.applyPersistedConfigOverrides(loaded.savedConfig);
      const isUpgradingFromLegacy = !loaded.savedConfig || (loaded.savedConfig.configVersion || 1) < STRATEGY_CONFIG_VERSION;
      const loadedActive: ForwardTestTrade[] = Array.isArray(loaded.activeTrades) ? loaded.activeTrades : [];
      const stillActiveMigrated: ForwardTestTrade[] = [];
      const migratedClosed: ForwardTestTrade[] = [];
      const migrationNow = Date.now();
      for (const t of loadedActive) {
        if (t.tp1Hit) {
          t.closedAt = t.closedAt || t.tp1HitAt || migrationNow;
          t.updatedAt = migrationNow;
          t.status = 'TP1_HIT';
          t.grossPnlPct = computeForwardTradeGrossPct(t, t.tp1);
          const feeRoi = getTradeRoundTripFeeRoiPct(t, this.config.roundTripFeePct);
          t.netPnlPct = Number((t.grossPnlPct - feeRoi).toFixed(4));
          t.netPnlUsd = Number(((PAPER_NOTIONAL_USD * t.netPnlPct) / 100).toFixed(2));
          migratedClosed.push(t);
        } else {
          stillActiveMigrated.push(t);
        }
      }

      const loadedStats = (loaded.stats || {}) as Partial<ForwardTestPersistedState['stats']>;
      const isLegacyAllError =
        loaded.latestDiagnostics?.rejectedAdx === 0 &&
        loaded.latestDiagnostics?.totalPairsLoaded === 0 &&
        Number(loadedStats.errorCount || 0) > 0;

      this.state = {
        activeTrades: stillActiveMigrated,
        closedTrades: [
          ...migratedClosed,
          ...(Array.isArray(loaded.closedTrades) ? loaded.closedTrades : [])
        ],
        cooldowns: isUpgradingFromLegacy
          ? {}
          : loaded.cooldowns && typeof loaded.cooldowns === 'object'
          ? loaded.cooldowns
          : {},
        latestVerdicts: loaded.latestVerdicts && typeof loaded.latestVerdicts === 'object' ? loaded.latestVerdicts : {},
        savedConfig: {
          configVersion: STRATEGY_CONFIG_VERSION,
          scanSymbolsMode: this.config.scanSymbolsMode,
          customSymbols: this.config.scanSymbolsMode === 'CUSTOM' ? this.config.symbols : undefined,
          entryTimeframe: this.config.entryTimeframe,
          scanIntervalMs: this.config.scanIntervalMs,
          coinCooldownHours: Number((this.config.coinCooldownMs / 3_600_000).toFixed(2)),
          maxActiveSignals: this.config.maxActiveSignals,
          minConfluenceScore: this.config.minConfluenceScore,
          minRiskReward: this.config.minRiskReward,
          minAdx: this.config.minAdx,
          volumeSpikeMultiplier: this.config.volumeSpikeMultiplier,
          htfAlignmentMode: this.config.htfAlignmentMode
        },
        latestDiagnostics: loaded.latestDiagnostics,
        stats: {
          ...base.stats,
          ...loadedStats,
          errorCount: isLegacyAllError ? 0 : Number(loadedStats.errorCount || 0),
          lastErrorMessage: isLegacyAllError ? null : loadedStats.lastErrorMessage || null,
          lastErrorAt: isLegacyAllError ? null : loadedStats.lastErrorAt || null,
          startedAt: this.startedAtMs
        },
        updatedAt: loaded.updatedAt || Date.now()
      };
      if (loaded.latestDiagnostics) {
        this.diagnostics = {
          ...this.createEmptyDiagnostics(),
          ...loaded.latestDiagnostics,
          quantEngine: {
            mode: 'CLASSIC_SCANNER_CORE',
            pythonUrl: '',
            lastPythonOk: false,
            lastPythonError: null,
            lastLatencyMs: null
          },
          telegramStatus: {
            ...this.createEmptyDiagnostics().telegramStatus,
            ...(loaded.latestDiagnostics.telegramStatus || {})
          }
        };
      }
      if (migratedClosed.length > 0 || isUpgradingFromLegacy) {
        for (const ct of migratedClosed) {
          await this.syncTradeOutcomeToSupabase(ct);
        }
        await this.saveState();
      }
    }
  }

  private async saveState(): Promise<void> {
    this.state.updatedAt = Date.now();
    this.state.latestDiagnostics = this.diagnostics;
    try {
      await fs.mkdir(path.dirname(STATE_FILE_PATH), { recursive: true });
      await fs.writeFile(STATE_FILE_PATH, JSON.stringify(this.state, null, 2), 'utf8');
    } catch (err: any) {
      console.warn('[ScannerService] Local state write failed:', err?.message || err);
    }

    if (this.db && !isFirestoreTemporarilyPaused()) {
      try {
        await this.db
          .collection('acsb_forward_test')
          .doc('state')
          .set(
            {
              ...this.state,
              syncedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
      } catch (err: any) {
        reportFirestoreUnavailable('ScannerService', err);
      }
    }
  }

  private async syncEmittedSignalToSignalsState(trade: ForwardTestTrade): Promise<void> {
    try {
      let existingJson: any = { version: 1, lastRunAt: new Date().toISOString(), activeSignals: [], historySignals: [] };
      try {
        const raw = await fs.readFile(SIGNALS_STATE_FILE_PATH, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          existingJson = parsed;
        }
      } catch {
        // Create fresh container if missing
      }

      const activeList: any[] = Array.isArray(existingJson.activeSignals) ? existingJson.activeSignals : [];
      if (activeList.some((s) => String(s?.symbol || '').toUpperCase() === trade.symbol && !s?.stoppedOut)) {
        return;
      }

      const lev = getEffectiveTradeLeverage(trade);
      const signalRecord = {
        id: trade.id,
        symbol: trade.symbol,
        pair: trade.pair,
        direction: trade.direction,
        leverageNum: lev,
        leverageLabel: `Cross ${lev}x`,
        entryPrice: trade.entryPrice,
        entryRange: `${formatDynamicFixed(trade.entryLow)} - ${formatDynamicFixed(trade.entryHigh)}`,
        stopLossPrice: trade.stopLoss,
        stopLossFormatted: formatDynamicFixed(trade.stopLoss),
        stopLossDetail: `(-${((Math.abs(trade.entryPrice - trade.stopLoss) / Math.max(1e-9, trade.entryPrice)) * 100).toFixed(2)}%)`,
        targets: [
          {
            level: 1,
            label: `TP1 (+${TP1_NET_ROI_PCT.toFixed(1)}% Net)`,
            price: trade.tp1,
            priceFormatted: formatDynamicFixed(trade.tp1),
            expectedRoiPct: TP1_NET_ROI_PCT,
            hit: Boolean(trade.tp1Hit)
          }
        ],
        margin: 1,
        marginLabel: '$1 Margin',
        positionSizeLabel: `$${(1 * lev).toFixed(0)} Notional`,
        riskReward: `${trade.rrRatio.toFixed(2)}:1 Net (BE)`,
        score: trade.confluenceScore,
        analysisSentiment: trade.direction === 'LONG' ? 'Bullish' : 'Bearish',
        reasonBreakdown: trade.reasoning,
        exchange: 'Binance Futures',
        timeframe: trade.timeframe,
        createdAtMs: trade.openedAt,
        trackingStartedAtMs: trade.openedAt,
        highestPriceSinceSignal: trade.entryPrice,
        lowestPriceSinceSignal: trade.entryPrice,
        status: trade.tp1Hit ? 'CLOSED' : trade.slHit ? 'CLOSED' : 'ACTIVE',
        entryHit: true,
        entryHitAtMs: trade.openedAt,
        highestTpHit: trade.tp1Hit ? 1 : 0,
        stoppedOut: Boolean(trade.slHit),
        anchoredToLive: true,
        source: 'CLASSIC_SCANNER_WORKER',
        telegramMessageId: trade.telegramMessageId ?? null,
        newAlertSent: Boolean(trade.newAlertSent),
        tp1AlertSent: Boolean(trade.tp1AlertSent),
        tp2AlertSent: false,
        slAlertSent: Boolean(trade.slAlertSent),
        entryTelegramSent: Boolean(trade.newAlertSent),
        slTelegramSent: Boolean(trade.slAlertSent),
        baseScore: trade.baseScore ?? trade.confluenceScore,
        deltaRiverBonus: trade.deltaRiverBonus ?? null,
        deltaRiverTags: trade.deltaRiverTags ?? [],
        shadowMode: SHADOW_MODE,
        signalMode: SIGNAL_MODE,
        autoExecution: false
      };

      // Append-only: never truncate historical activeSignals
      existingJson.activeSignals = [signalRecord, ...activeList];
      existingJson.lastRunAt = new Date().toISOString();
      await fs.mkdir(path.dirname(SIGNALS_STATE_FILE_PATH), { recursive: true });
      await fs.writeFile(SIGNALS_STATE_FILE_PATH, JSON.stringify(existingJson, null, 2), 'utf8');
      await appendPermanentSignal(signalRecord, 'SCANNER_SIGNAL_GENERATED');
      await appendPermanentTrade({ ...signalRecord, isClosedHistory: false }, 'SCANNER_TRADE_OPENED');

      await this.syncTradeOutcomeToSupabase(trade);
    } catch (err: any) {
      console.warn('[ScannerService] Failed syncing signal to signals-state.json:', err?.message || err);
    }
  }

  private async syncTradeOutcomeToSupabase(trade: ForwardTestTrade): Promise<void> {
    const sb = getScannerSupabase();
    if (!sb) return;
    try {
      const lev = getEffectiveTradeLeverage(trade);
      const direction = trade.direction === 'SHORT' ? 'SHORT' : 'LONG';
      const isWin10 = Boolean(trade.tp1Hit);
      const isBeLock = Boolean(!isWin10 && trade.closedByBeLock);
      const isLossSl = Boolean(trade.slHit && !isWin10 && !isBeLock);
      const isClosed = Boolean(trade.closedAt || isWin10 || isBeLock || isLossSl);
      const summaryBucket = isWin10 ? 'ROI_10_PLUS' : isBeLock ? 'BE_LOCK' : isLossSl ? 'SL_8_NET' : 'PENDING';
      const netRoi = Number(Number(trade.netPnlPct || 0).toFixed(2));
      const row = {
        id: String(trade.id),
        symbol: String(trade.symbol || '').toUpperCase(),
        timeframe: String(trade.timeframe || '15m'),
        direction,
        status: isClosed ? 'CLOSED' : 'ACTIVE',
        date_key: getDateKeyDhaka(trade.openedAt),
        entry_price: Number(trade.entryPrice || 0),
        sl_price: Number(trade.stopLoss || 0),
        tp1_price: Number(trade.tp1 || 0) || null,
        tp2_price: null,
        tp3_price: null,
        leverage: lev,
        roi_pct: netRoi,
        mae_pct: 0,
        mfe_pct: 0,
        score: Number(Number(trade.confluenceScore || 0).toFixed(2)),
        archived: isClosed,
        raw_data: {
          pair: trade.pair,
          entryRange: `${formatDynamicFixed(trade.entryLow)} - ${formatDynamicFixed(trade.entryHigh)}`,
          live_price: trade.lastPrice || trade.entryPrice,
          targets: [
            {
              level: 1,
              label: `TP1 (+${TP1_NET_ROI_PCT.toFixed(1)}% Net)`,
              price: trade.tp1,
              priceFormatted: formatDynamicFixed(trade.tp1),
              expectedRoiPct: TP1_NET_ROI_PCT,
              hit: isWin10
            }
          ],
          highestTpHit: isWin10 ? 1 : 0,
          sl_hit: isLossSl,
          frozen: isClosed,
          net_roi_pct: netRoi,
          fee_roi_pct: getTradeRoundTripFeeRoiPct(trade, this.config.roundTripFeePct),
          hit_10_pct_roi: isWin10,
          hit_10_pct_at: isWin10 && trade.tp1HitAt ? new Date(trade.tp1HitAt).toISOString() : null,
          sl_hit_before_10: isLossSl,
          beArmed: Boolean(trade.beArmed),
          beStopPrice: trade.beStopPrice ?? null,
          beAlertSent: Boolean(trade.beAlertSent),
          closedByBeLock: isBeLock,
          summary_bucket: summaryBucket,
          riskReward: `${trade.rrRatio.toFixed(2)}:1 Net (BE)`,
          reasonBreakdown: trade.reasoning,
          base_score: Number(trade.baseScore ?? trade.confluenceScore),
          engine_version: 'TRIAD_V2',
          delta_river_bonus: Number(trade.deltaRiverBonus?.bonusPoints ?? 0),
          triad_bonus_points: Number(trade.deltaRiverBonus?.triadBonusPoints ?? trade.deltaRiverBonus?.bonusPoints ?? 0),
          confirmed_pillars: Number(trade.deltaRiverBonus?.confirmedPillars ?? 0),
          bookmap_bonus: Number(trade.deltaRiverBonus?.bookmap?.bookmapBonusPoints ?? 0),
          coinglass_bonus: Number(trade.deltaRiverBonus?.coinglass?.bonusPoints ?? 0),
          triad_promoted: Boolean(trade.triadPromoted),
          delta_river_tags: Array.isArray(trade.deltaRiverTags) ? trade.deltaRiverTags : [],
          delta_river_feed_mode: trade.deltaRiverBonus?.feedMode ?? null,
          delta_river_stale: Boolean(trade.deltaRiverBonus?.stale),
          delta_river_summary: trade.deltaRiverBonus?.summaryLine ?? null,
          deltaRiverBonus: trade.deltaRiverBonus ?? null,
          shadow_mode: SHADOW_MODE,
          signal_mode: SIGNAL_MODE,
          auto_execution: false,
          telegramMessageId: trade.telegramMessageId ?? null,
          newAlertSent: Boolean(trade.newAlertSent),
          source: 'CLASSIC_SCANNER_WORKER'
        },
        created_at: new Date(trade.openedAt).toISOString(),
        updated_at: new Date(trade.updatedAt || Date.now()).toISOString()
      };
      const { error } = await sb.from(TABLE_SIGNALS_HISTORY).upsert(row, { onConflict: 'id' });
      if (error) {
        console.warn(`[ScannerService] Supabase upsert error (${row.id}):`, error.message);
      }
    } catch (err: any) {
      console.warn('[ScannerService] Supabase outcome sync warning:', err?.message || err);
    }
  }

  private async triggerPostMortemCalibrationOnClose(trade: ForwardTestTrade): Promise<void> {
    try {
      const tf = trade.timeframe || '15m';
      const [candlesPrimary, candles1h, candles4h, btcPrimary, btc1h] = await Promise.all([
        this.exchange.fetchKlines(trade.symbol, tf, 220),
        this.exchange.fetchKlines(trade.symbol, '1h', 160),
        this.exchange.fetchKlines(trade.symbol, '4h', 120),
        this.exchange.fetchKlines('BTCUSDT', tf, 220),
        this.exchange.fetchKlines('BTCUSDT', '1h', 160)
      ]);
      if (candlesPrimary.length < 35) return;

      const persisted = await this.portfolioStore.loadState();
      const calMaps = getCalibrationMaps(persisted);
      const outcome = trade.slHit ? 'SL' : trade.tp3Hit ? 'TP3' : trade.tp2Hit ? 'TP2' : 'TP1';

      const pm = postMortemAll65({
        symbol: trade.symbol,
        timeframe: tf,
        direction: trade.direction,
        entryPrice: trade.entryPrice,
        stopLossPrice: trade.stopLoss,
        tp1Price: trade.tp1,
        outcome,
        entryTimestamp: trade.openedAt,
        hitTimestamp: trade.closedAt || Date.now(),
        candlesPrimary: candlesPrimary as QuantCandleBar[],
        candles1h: candles1h as QuantCandleBar[],
        candles4h: candles4h as QuantCandleBar[],
        btcCandlesPrimary: btcPrimary as QuantCandleBar[],
        btcCandles1h: btc1h as QuantCandleBar[],
        historicalWinRates: calMaps.historicalWinRates,
        vetoModes: calMaps.vetoModes,
        weightMultipliers: calMaps.weightMultipliers
      });

      const cal = recordTradeCalibration(persisted, {
        signalId: trade.id,
        outcome,
        regimeFit: pm.entryAudit.regimeFit,
        failedIndicators: pm.failedIndicators,
        succeededIndicators: pm.succeededIndicators
      });
      await this.portfolioStore.saveState(persisted);
      console.log(
        `[ScannerService] Post-Mortem Self-Learning Calibration saved for ${trade.symbol} (${outcome}): ${cal.adjustedCount} weights tuned, ${cal.boostedCount} boosted.`
      );
    } catch (err: any) {
      console.warn('[ScannerService] Post-mortem calibration warning:', err?.message || err);
    }
  }

  private refreshTelegramEnvFlags(): void {
    const tokenPresent = Boolean((process.env.TELEGRAM_BOT_TOKEN || '').trim());
    const chatIdPresent = Boolean((process.env.TELEGRAM_CHAT_ID || '').trim());
    const adminChatIdPresent = Boolean((process.env.TELEGRAM_ADMIN_CHAT_ID || '').trim());
    this.diagnostics.telegramStatus.tokenPresent = tokenPresent;
    this.diagnostics.telegramStatus.chatIdPresent = chatIdPresent;
    this.diagnostics.telegramStatus.adminChatIdPresent = adminChatIdPresent;
    this.diagnostics.telegramStatus.configured = tokenPresent && chatIdPresent;
  }

  private parseTelegramRetryAfterSec(res: Response, json: any): number {
    const paramRetry = Number(json?.parameters?.retry_after);
    if (Number.isFinite(paramRetry) && paramRetry > 0) return Math.ceil(paramRetry);
    const headerRetry = Number(res.headers.get('retry-after'));
    if (Number.isFinite(headerRetry) && headerRetry > 0) return Math.ceil(headerRetry);
    const descMatch = String(json?.description || '').match(/retry after\s+(\d+)/i);
    if (descMatch) return Math.max(1, Number(descMatch[1]));
    return 30;
  }

  private async sendTelegram(
    html: string,
    options?: {
      adminOnly?: boolean;
      silent?: boolean;
      waitForCooldown?: boolean;
      reply_markup?: Record<string, unknown>;
      reply_to_message_id?: number;
      allow_sending_without_reply?: boolean;
    }
  ): Promise<{ ok: boolean; statusCode: number | null; messageId: number | null; error: string | null }> {
    this.refreshTelegramEnvFlags();
    const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const defaultChatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
    const adminChatId = (process.env.TELEGRAM_ADMIN_CHAT_ID || '').trim() || defaultChatId;
    const chatId = options?.adminOnly ? adminChatId : defaultChatId;
    const now = Date.now();
    this.diagnostics.telegramStatus.lastAttemptAt = now;

    if (!token || !chatId) {
      const err = !token ? 'TELEGRAM_BOT_TOKEN is missing' : 'TELEGRAM_CHAT_ID is missing';
      this.diagnostics.telegramStatus.lastStatusCode = null;
      this.diagnostics.telegramStatus.lastError = err;
      return { ok: false, statusCode: null, messageId: null, error: err };
    }

    const payload: Record<string, unknown> = {
      chat_id: chatId,
      text: html,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      disable_notification: Boolean(options?.silent)
    };
    if (options?.reply_markup) {
      payload.reply_markup = options.reply_markup;
    }
    if (
      Number.isFinite(Number(options?.reply_to_message_id)) &&
      Number(options?.reply_to_message_id) > 0
    ) {
      payload.reply_to_message_id = Math.floor(Number(options?.reply_to_message_id));
      payload.allow_sending_without_reply = options?.allow_sending_without_reply !== false;
    }

    const maxWaitMs = 40_000;
    const waitForCooldown = options?.waitForCooldown !== false;

    const executeSend = async (): Promise<{
      ok: boolean;
      statusCode: number | null;
      messageId: number | null;
      error: string | null;
    }> => {
      try {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const cooldownLeftMs = this.telegramRetryAfterUntilMs - Date.now();
          if (cooldownLeftMs > 0) {
            if (!waitForCooldown || cooldownLeftMs > maxWaitMs || attempt > 0) {
              const secLeft = Math.ceil(cooldownLeftMs / 1000);
              if (Date.now() - this.telegramThrottleLoggedAtMs > 15_000) {
                this.telegramThrottleLoggedAtMs = Date.now();
                console.log(`[ScannerService] Telegram cooldown active (${secLeft}s left) — deferring dispatch.`);
              }
              return {
                ok: false,
                statusCode: 429,
                messageId: null,
                error: `Rate-limited; retry after ${secLeft}s`
              };
            }
            await sleep(cooldownLeftMs);
          }

          const gapMs = this.minTelegramIntervalMs - (Date.now() - this.telegramLastSendAtMs);
          if (gapMs > 0) {
            await sleep(gapMs);
          }

          this.telegramLastSendAtMs = Date.now();
          const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          const json: any = await res.json().catch(() => null);
          this.diagnostics.telegramStatus.lastStatusCode = res.status;

          if (res.status === 429) {
            const retryAfterSec = this.parseTelegramRetryAfterSec(res, json);
            const backoffMs = (retryAfterSec + 1) * 1000;
            this.telegramRetryAfterUntilMs = Math.max(this.telegramRetryAfterUntilMs, Date.now() + backoffMs);
            const err = json?.description || `Too Many Requests: retry after ${retryAfterSec}`;
            this.diagnostics.telegramStatus.lastError = err;
            if (Date.now() - this.telegramThrottleLoggedAtMs > 10_000) {
              this.telegramThrottleLoggedAtMs = Date.now();
              console.log(
                `[ScannerService] Telegram rate-limited (HTTP 429); backing off ${retryAfterSec + 1}s before ${
                  attempt === 0 && backoffMs <= maxWaitMs ? 'retrying' : 'next dispatch'
                }.`
              );
            }
            if (attempt === 0 && waitForCooldown && backoffMs <= maxWaitMs) {
              continue;
            }
            return { ok: false, statusCode: 429, messageId: null, error: err };
          }

          if (!res.ok || !json?.ok) {
            const err = json?.description || `HTTP ${res.status}`;
            this.diagnostics.telegramStatus.lastError = err;
            console.warn(`[ScannerService] Telegram dispatch error HTTP ${res.status}: ${err}`);
            return { ok: false, statusCode: res.status, messageId: null, error: err };
          }

          const msgId = Number(json?.result?.message_id) || null;
          this.diagnostics.telegramStatus.lastSuccessAt = Date.now();
          this.diagnostics.telegramStatus.lastMessageId = msgId;
          this.diagnostics.telegramStatus.lastError = null;
          return { ok: true, statusCode: res.status, messageId: msgId, error: null };
        }
        return { ok: false, statusCode: 429, messageId: null, error: 'Telegram rate-limit retries exhausted' };
      } catch (err: any) {
        const msg = err?.message || 'Telegram network error';
        this.diagnostics.telegramStatus.lastStatusCode = null;
        this.diagnostics.telegramStatus.lastError = msg;
        console.warn('[ScannerService] Telegram network error:', msg);
        return { ok: false, statusCode: null, messageId: null, error: msg };
      }
    };

    const resultPromise = this.telegramQueue.then(executeSend, executeSend);
    this.telegramQueue = resultPromise.then(
      () => undefined,
      () => undefined
    );
    return resultPromise;
  }

  public async testTelegramConnection(): Promise<{
    ok: boolean;
    tokenPresent: boolean;
    chatIdPresent: boolean;
    adminChatIdPresent: boolean;
    botInfo: any;
    chatDelivery: any;
    adminDelivery: any;
    error: string | null;
  }> {
    this.refreshTelegramEnvFlags();
    const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
    const adminChatId = (process.env.TELEGRAM_ADMIN_CHAT_ID || '').trim();

    if (!token) {
      const err = 'TELEGRAM_BOT_TOKEN is not configured in environment variables.';
      this.diagnostics.telegramStatus.lastError = err;
      return {
        ok: false,
        tokenPresent: false,
        chatIdPresent: Boolean(chatId),
        adminChatIdPresent: Boolean(adminChatId),
        botInfo: null,
        chatDelivery: null,
        adminDelivery: null,
        error: err
      };
    }

    let botInfo: any = null;
    try {
      const meRes = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`);
      botInfo = await meRes.json().catch(() => ({ ok: false, description: `HTTP ${meRes.status}` }));
    } catch (err: any) {
      botInfo = { ok: false, description: err?.message || 'Failed calling getMe' };
    }

    const html = [
      `🧪 <b>ACSB Diagnostic Test Signal</b>`,
      `• <b>Engine:</b> 24/7 Scanner (${this.config.symbols.length} Pairs, ${this.config.entryTimeframe})`,
      `• <b>Thresholds:</b> Score ≥ ${this.config.minConfluenceScore} · ADX ≥ ${this.config.minAdx} · Vol ≥ ${this.config.volumeSpikeMultiplier}x · RR ≥ 1:${this.config.minRiskReward} · HTF ${this.config.htfAlignmentMode}`,
      `• <b>Timestamp:</b> ${new Date().toISOString()}`
    ].join('\n');

    let chatDelivery: any = { skipped: true, description: 'TELEGRAM_CHAT_ID not set' };
    if (chatId) {
      try {
        const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            text: html,
            parse_mode: 'HTML',
            disable_web_page_preview: true,
            disable_notification: false
          })
        });
        chatDelivery = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
        this.diagnostics.telegramStatus.lastAttemptAt = Date.now();
        this.diagnostics.telegramStatus.lastStatusCode = res.status;
        if (res.ok && chatDelivery?.ok) {
          this.diagnostics.telegramStatus.lastSuccessAt = Date.now();
          this.diagnostics.telegramStatus.lastMessageId = Number(chatDelivery?.result?.message_id) || null;
          this.diagnostics.telegramStatus.lastError = null;
        } else {
          this.diagnostics.telegramStatus.lastError = chatDelivery?.description || `HTTP ${res.status}`;
        }
      } catch (err: any) {
        chatDelivery = { ok: false, description: err?.message || 'Network error' };
        this.diagnostics.telegramStatus.lastError = chatDelivery.description;
      }
    }

    let adminDelivery: any = { skipped: true, description: 'Matches primary or not set' };
    if (adminChatId && adminChatId !== chatId) {
      try {
        const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: adminChatId,
            text: `🔔 <b>ACSB Admin Channel Verified</b>\nBot: @${botInfo?.result?.username || 'acsb_bot'}`,
            parse_mode: 'HTML',
            disable_notification: false
          })
        });
        adminDelivery = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
      } catch (err: any) {
        adminDelivery = { ok: false, description: err?.message || 'Network error' };
      }
    }

    await this.saveState();

    const overallOk = Boolean(botInfo?.ok && (!chatId || chatDelivery?.ok));
    return {
      ok: overallOk,
      tokenPresent: true,
      chatIdPresent: Boolean(chatId),
      adminChatIdPresent: Boolean(adminChatId),
      botInfo,
      chatDelivery,
      adminDelivery,
      error: overallOk ? null : chatDelivery?.description || botInfo?.description || 'Telegram check failed'
    };
  }

  private async notifyAdminError(key: string, message: string): Promise<void> {
    const now = Date.now();
    this.state.stats.errorCount += 1;
    this.state.stats.lastErrorMessage = message;
    this.state.stats.lastErrorAt = now;

    const lastSent = this.lastAdminAlertByKey.get(key) || 0;
    if (now - lastSent < 5 * 60_000) return;
    this.lastAdminAlertByKey.set(key, now);

    const html = [
      `🚨 <b>ACSB Scanner Critical Alert</b>`,
      `<b>Component:</b> <code>${escapeHtml(key)}</code>`,
      `<b>Error:</b> <code>${escapeHtml(message.slice(0, 350))}</code>`,
      `<b>Uptime:</b> ${formatDuration(now - this.startedAtMs)} • <b>Total Errors:</b> ${this.state.stats.errorCount}`
    ].join('\n');

    await this.sendTelegram(html, { adminOnly: true, silent: false });
  }

  private async sendTelegramPhotoViaRelay(
    pngBuffer: Buffer,
    captionHtml: string,
    replyMarkup?: unknown
  ): Promise<{ ok: boolean; messageId: number | null }> {
    const port = Number(process.env.PORT || 3000);
    const relayUrl =
      (process.env.DELTARIVER_TELEGRAM_PHOTO_RELAY_URL || '').trim() ||
      `http://127.0.0.1:${port}/api/deltariver/telegram-photo`;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7_000);
    try {
      const res = await fetch(relayUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: `data:image/png;base64,${pngBuffer.toString('base64')}`,
          caption: captionHtml.slice(0, 990),
          parse_mode: 'HTML',
          reply_markup: replyMarkup,
          disable_notification: false
        }),
        signal: ctrl.signal
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.ok) {
        return { ok: true, messageId: Number(json?.result?.message_id) || null };
      }
    } catch {
      // Fallback to direct Telegram sendPhoto below
    } finally {
      clearTimeout(timer);
    }

    const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
    if (!token || !chatId) return { ok: false, messageId: null };

    const dCtrl = new AbortController();
    const dTimer = setTimeout(() => dCtrl.abort(), 8_000);
    try {
      const form = new FormData();
      form.append('chat_id', chatId);
      form.append('caption', captionHtml.slice(0, 990));
      form.append('parse_mode', 'HTML');
      form.append('disable_notification', 'false');
      if (replyMarkup) form.append('reply_markup', JSON.stringify(replyMarkup));
      form.append('photo', new Blob([new Uint8Array(pngBuffer)], { type: 'image/png' }), 'deltariver-signal.png');
      const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendPhoto`, {
        method: 'POST',
        body: form,
        signal: dCtrl.signal
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok) {
        return { ok: true, messageId: Number(data?.result?.message_id) || null };
      }
    } catch {
      // Caller falls back to standard text alert
    } finally {
      clearTimeout(dTimer);
    }
    return { ok: false, messageId: null };
  }

  private async emitTelegramSignal(trade: ForwardTestTrade, candlesPrimary: QuantCandleBar[] = []): Promise<void> {
    if (trade.newAlertSent) return;
    const levNum = 5;
    const movePct = (target: number) =>
      ((trade.direction === 'LONG' ? target - trade.entryPrice : trade.entryPrice - target) /
        Math.max(1e-9, trade.entryPrice)) *
      100 *
      levNum;

    const dr = trade.deltaRiverBonus;
    const extraLines: string[] = [];
    if (dr) {
      const tags = dr.matchedTags.length > 0 ? dr.matchedTags.join(', ') : 'Neutral';
      const triadPts = Number(dr.triadBonusPoints ?? dr.bonusPoints ?? 0);
      const pillarsTxt = Number(dr.confirmedPillars || 0) > 0 ? ` · ${dr.confirmedPillars}/3 DR+BM+CG` : '';
      extraLines.push(
        `🌊 <b>Triad Bonus:</b> +${triadPts} pts (${dr.feedMode}${pillarsTxt}) | Base ${trade.baseScore ?? trade.confluenceScore}% → ${trade.confluenceScore}%`,
        `📌 <b>Order Flow:</b> ${escapeHtml(tags)} | CVD ${dr.cvd.toFixed(1)} | DOM ${dr.domImbalancePct.toFixed(1)}%`
      );
    }
    if (trade.alignedIndicators.length > 0) {
      extraLines.push(`<b>Key Aligned Indicators:</b>`, ...trade.alignedIndicators.map((ind) => `• ${escapeHtml(ind)}`));
    }

    const msg = buildNewSignalTelegramMessage({
      signalId: trade.id,
      pair: trade.pair,
      timeframe: trade.timeframe,
      direction: trade.direction,
      leverageNum: levNum,
      entryRange: `$${formatPrice(trade.entryLow)} – $${formatPrice(trade.entryHigh)}`,
      entryPrice: trade.entryPrice,
      stopLossFormatted: `$${formatPrice(trade.stopLoss)}`,
      stopLossPrice: trade.stopLoss,
      targets: [
        { level: 1, price: trade.tp1, priceFormatted: formatPrice(trade.tp1), expectedRoiPct: TP1_NET_ROI_PCT }
      ],
      score: trade.confluenceScore,
      riskReward: `${trade.rrRatio.toFixed(2)}:1 Net (BE)`,
      analysisSentiment: trade.direction === 'LONG' ? 'Bullish' : 'Bearish',
      reasonBreakdown: trade.reasoning,
      extraLines
    });

    const dirIcon = trade.direction === 'LONG' ? '🟢 LONG' : '🔴 SHORT';
    const tagsTxt = dr && dr.matchedTags.length > 0 ? dr.matchedTags.join(', ') : 'Neutral';
    const triadPtsCap = Number(dr?.triadBonusPoints ?? dr?.bonusPoints ?? 0);
    const pillarsCapTxt = Number(dr?.confirmedPillars || 0) > 0 ? ` · ${dr?.confirmedPillars}/3 Triad` : '';
    const pocTxt = dr && dr.volumeProfile.pocPrice > 0
      ? `POC $${formatPrice(dr.volumeProfile.pocPrice)} | VAH $${formatPrice(dr.volumeProfile.vahPrice)} | VAL $${formatPrice(dr.volumeProfile.valPrice)}`
      : '';
    const captionHtml = [
      `🤖 <b>ACSB · ${escapeHtml(trade.pair)}</b> (${escapeHtml(trade.timeframe)} • ${dirIcon} ${levNum}x)`,
      `📊 <b>Confidence:</b> ${trade.confluenceScore}% (Base ${trade.baseScore ?? trade.confluenceScore}% + Triad +${triadPtsCap} pts · ${dr?.feedMode ?? 'TAKER'}${pillarsCapTxt})`,
      `🌊 <b>Order Flow:</b> ${escapeHtml(tagsTxt)}`,
      pocTxt ? `📐 ${pocTxt}` : null,
      `📍 <b>Entry:</b> <code>$${formatPrice(trade.entryLow)} – $${formatPrice(trade.entryHigh)}</code>`,
      `🎯 <b>TP (+${TP1_NET_ROI_PCT.toFixed(1)}% Net):</b> <code>$${formatPrice(trade.tp1)}</code> | 🛡 <b>SL (-${STOP_LOSS_NET_ROI_PCT.toFixed(0)}% Net · +${BE_TRIGGER_NET_ROI_PCT.toFixed(1)}% BE):</b> <code>$${formatPrice(trade.stopLoss)}</code>`,
      SHADOW_MODE
        ? `<i>Shadow Mode: ON · Exchange Auto: OFF</i>`
        : `<i>LIVE SIGNAL MODE · Exchange Auto: OFF</i>`
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 990);

    let sentOk = false;
    let sentMsgId: number | null = null;
    try {
      const pngBuf = renderDeltaRiverSignalPng({
        pair: trade.pair,
        symbol: trade.symbol,
        timeframe: trade.timeframe,
        direction: trade.direction,
        leverage: levNum,
        entryPrice: trade.entryPrice,
        tpPrice: trade.tp1,
        slPrice: trade.stopLoss,
        baseScore: trade.baseScore ?? trade.confluenceScore,
        finalScore: trade.confluenceScore,
        klines: candlesPrimary,
        deltaRiverBonus: dr ?? null,
        shadowMode: SHADOW_MODE
      });
      const photoRes = await this.sendTelegramPhotoViaRelay(pngBuf, captionHtml, msg.reply_markup);
      if (photoRes.ok) {
        sentOk = true;
        sentMsgId = photoRes.messageId;
      }
    } catch {
      // Safe fallback to text alert below
    }

    if (!sentOk) {
      const res = await this.sendTelegram(msg.html, {
        adminOnly: false,
        silent: false,
        reply_markup: msg.reply_markup
      });
      if (res.ok) {
        sentOk = true;
        sentMsgId = res.messageId;
      }
    }

    if (sentOk) {
      trade.newAlertSent = true;
      trade.telegramMessageId = sentMsgId;
    }
  }

  private async emitTelegramTradeUpdate(
    trade: ForwardTestTrade,
    event: 'TP1_HIT' | 'TP2_HIT' | 'TP3_HIT' | 'SL_HIT' | 'BE_LOCK'
  ): Promise<void> {
    if (event === 'TP2_HIT' || event === 'TP3_HIT') return;
    if (event === 'TP1_HIT' && trade.tp1AlertSent) return;
    if (event === 'SL_HIT' && trade.slAlertSent) return;
    if (event === 'BE_LOCK' && trade.beAlertSent) return;

    const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
    const levNum = 5;
    const eventType = event === 'SL_HIT' ? 'SL' : event === 'BE_LOCK' ? 'BE' : 'TP1';
    const targetLevel = 1;
    const eventPrice = event === 'TP1_HIT' ? trade.tp1 : trade.stopLoss;
    const roiPct =
      event === 'BE_LOCK'
        ? BE_LOCK_NET_ROI_PCT
        : Number(
            (
              ((trade.direction === 'LONG' ? eventPrice - trade.entryPrice : trade.entryPrice - eventPrice) /
                Math.max(1e-9, trade.entryPrice)) *
                100 *
                levNum -
              getTradeRoundTripFeeRoiPct(trade, this.config.roundTripFeePct)
            ).toFixed(2)
          );

    const msg = buildFollowUpTelegramMessage({
      signalId: trade.id,
      eventType,
      targetLevel,
      pair: trade.pair,
      timeframe: trade.timeframe,
      direction: trade.direction,
      leverageNum: levNum,
      entryPrice: trade.entryPrice,
      eventPrice,
      stopLossPrice: trade.stopLoss,
      roiPct,
      periodText: formatDuration((trade.closedAt || Date.now()) - trade.openedAt),
      chatId,
      telegramMessageId: trade.telegramMessageId,
      tab: event === 'SL_HIT' ? 'portfolio' : 'signals'
    });

    const res = await this.sendTelegram(msg.html, {
      adminOnly: false,
      silent: false,
      reply_markup: msg.reply_markup,
      reply_to_message_id: msg.reply_to_message_id,
      allow_sending_without_reply: true
    });

    if (res.ok) {
      if (event === 'TP1_HIT') trade.tp1AlertSent = true;
      if (event === 'SL_HIT') trade.slAlertSent = true;
      if (event === 'BE_LOCK') trade.beAlertSent = true;
    }
  }

  private async maybeSendHeartbeat(force = false, shutdownReason?: string): Promise<void> {
    const now = Date.now();
    const last = this.state.stats.lastHeartbeatAt || 0;
    const referenceMs = last > 0 ? last : this.startedAtMs;
    if (!force && now - referenceMs < this.config.heartbeatIntervalMs) {
      return;
    }

    const perf = this.getPerformanceSummary();
    const activeCooldownCount = this.pruneAndCountCooldowns(now);
    const capLabel = this.config.maxActiveSignals > 0 ? String(this.config.maxActiveSignals) : 'Unlimited';
    const intervalHours = Math.max(1, Math.round(this.config.heartbeatIntervalMs / 3_600_000));
    const reportTag = shutdownReason ? `${intervalHours}H Report · Final Shutdown (${escapeHtml(shutdownReason)})` : `${intervalHours}H Report`;

    const html = [
      `💓 <b>ACSB Classic Scanner Heartbeat (${reportTag})</b>`,
      `• <b>Uptime:</b> ${formatDuration(now - this.startedAtMs)}`,
      `• <b>Pairs Scanned (Total / Universe):</b> ${this.state.stats.totalPairsScanned.toLocaleString()} / ${this.config.symbols.length}`,
      `• <b>Signals Generated:</b> ${this.state.stats.totalSignalsGenerated}`,
      `• <b>Active Trades / Cap:</b> ${this.state.activeTrades.length} / ${capLabel}`,
      `• <b>Active Cooldowns:</b> ${activeCooldownCount} pairs`,
      `• <b>Error Count:</b> ${this.state.stats.errorCount}`,
      `• <b>Forward-Test Win Rate:</b> ${perf.winRatePct.toFixed(1)}% (${perf.wins}W/${perf.losses}L) · <b>PF:</b> ${perf.profitFactor.toFixed(2)}`,
      `• <b>Risk Core:</b> 5x · +${TP1_NET_ROI_PCT.toFixed(1)}% Net TP / +${BE_TRIGGER_NET_ROI_PCT.toFixed(1)}%→+${BE_LOCK_NET_ROI_PCT.toFixed(1)}% BE / -${STOP_LOSS_NET_ROI_PCT.toFixed(1)}% Net SL`
    ].join('\n');

    await this.sendTelegram(html, { adminOnly: false, silent: true, waitForCooldown: false });
    this.state.stats.lastHeartbeatAt = now;
  }

  private pruneAndCountCooldowns(now = Date.now()): number {
    const next: Record<string, number> = {};
    for (const [sym, expiresAt] of Object.entries(this.state.cooldowns)) {
      if (expiresAt > now) next[sym] = expiresAt;
    }
    this.state.cooldowns = next;

    if (this.state.lastClosedBySymbol) {
      const nextClosed: Record<string, { direction: SignalDirection; closedAt: number }> = {};
      for (const [sym, entry] of Object.entries(this.state.lastClosedBySymbol)) {
        if (entry && now - Number(entry.closedAt || 0) < OPPOSITE_FLIP_COOLDOWN_MS) {
          nextClosed[sym] = entry;
        }
      }
      this.state.lastClosedBySymbol = nextClosed;
    }
    return Object.keys(next).length;
  }

  private recordClosedDirectionForMutex(symbol: string, direction: SignalDirection, closedAt = Date.now()): void {
    const sym = String(symbol || '').toUpperCase();
    if (!sym) return;
    if (!this.state.lastClosedBySymbol) {
      this.state.lastClosedBySymbol = {};
    }
    this.state.lastClosedBySymbol[sym] = {
      direction: direction === 'SHORT' ? 'SHORT' : 'LONG',
      closedAt
    };
  }

  private async checkSamePairSupabaseLock(
    sb: SupabaseClient,
    symbol: string,
    timeframe: string,
    direction: SignalDirection,
    nowMs: number,
    dedupWindowMs: number
  ): Promise<{ blocked: boolean; lockType: string | null; badge: string | null; reason: string | null }> {
    const sym = String(symbol || '').toUpperCase();
    const dir = direction === 'SHORT' ? 'SHORT' : 'LONG';

    // 1. Hard-block if ANY non-archived open position exists for this coin (across ALL timeframes & BOTH directions)
    try {
      const { data: openRows } = await sb
        .from(TABLE_SIGNALS_HISTORY)
        .select('id, direction, timeframe, status, archived, raw_data')
        .eq('symbol', sym)
        .eq('archived', false)
        .limit(10);

      if (Array.isArray(openRows)) {
        for (const row of openRows) {
          if (isSupabaseRowSettled(row)) continue;
          const openDir = String(row.direction || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
          const badge = `BLOCKED: Active ${openDir}`;
          return {
            blocked: true,
            lockType: openDir !== dir ? 'DB_ACTIVE_OPPOSITE' : 'DB_ACTIVE_SAME',
            badge,
            reason: `${badge} in Supabase (${sym} ${openDir} still open on ${row.timeframe || timeframe})`
          };
        }
      }
    } catch (err: any) {
      console.warn(`[MutexDB] Active lock check warning for ${sym}:`, err?.message || err);
    }

    // 2. Opposite-direction post-close flip cooldown (e.g. 20m after position closes)
    try {
      const flipCutoffIso = new Date(nowMs - OPPOSITE_FLIP_COOLDOWN_MS).toISOString();
      const oppositeDir = dir === 'LONG' ? 'SHORT' : 'LONG';
      const { data: recentOppClosed } = await sb
        .from(TABLE_SIGNALS_HISTORY)
        .select('id, direction, updated_at')
        .eq('symbol', sym)
        .eq('direction', oppositeDir)
        .eq('archived', true)
        .gte('updated_at', flipCutoffIso)
        .order('updated_at', { ascending: false })
        .limit(1);

      if (Array.isArray(recentOppClosed) && recentOppClosed.length > 0) {
        const closedAtMs = Date.parse(String(recentOppClosed[0].updated_at || '')) || nowMs;
        const remainMin = Math.max(
          1,
          Math.ceil((OPPOSITE_FLIP_COOLDOWN_MS - (nowMs - closedAtMs)) / 60_000)
        );
        const badge = `LOCKED: Flip Cooldown (${remainMin}m)`;
        return {
          blocked: true,
          lockType: 'DB_FLIP_COOLDOWN',
          badge,
          reason: `${badge} — ${sym} closed ${oppositeDir} recently (${OPPOSITE_FLIP_COOLDOWN_MINUTES}m lock)`
        };
      }
    } catch (err: any) {
      console.warn(`[MutexDB] Flip cooldown check warning for ${sym}:`, err?.message || err);
    }

    // 3. Same-direction same-timeframe alert cooldown
    try {
      const cutoffIso = new Date(nowMs - dedupWindowMs).toISOString();
      const { data: recentDup } = await sb
        .from(TABLE_SIGNALS_HISTORY)
        .select('id')
        .eq('symbol', sym)
        .eq('timeframe', timeframe)
        .eq('direction', dir)
        .gte('created_at', cutoffIso)
        .limit(1);

      if (Array.isArray(recentDup) && recentDup.length > 0) {
        return {
          blocked: true,
          lockType: 'DB_SAME_DIR_COOLDOWN',
          badge: `COOLDOWN (${dir})`,
          reason: `Recent ${dir} signal already recorded for ${sym} ${timeframe}`
        };
      }
    } catch (err: any) {
      console.warn(`[MutexDB] Same-dir dedup check warning for ${sym}:`, err?.message || err);
    }

    return { blocked: false, lockType: null, badge: null, reason: null };
  }

  private async updateOpenTradesWithPrices(livePrices: Record<string, number>): Promise<boolean> {
    const now = Date.now();
    let mutated = false;
    const stillActive: ForwardTestTrade[] = [];
    const newlyClosed: ForwardTestTrade[] = [];

    for (const trade of this.state.activeTrades) {
      const px = livePrices[trade.symbol];
      if (!Number.isFinite(px) || px <= 0) {
        stillActive.push(trade);
        continue;
      }

      const prevLast = trade.lastPrice;
      trade.lastPrice = px;
      trade.highestPrice = Math.max(trade.highestPrice, px);
      trade.lowestPrice = Math.min(trade.lowestPrice, px);
      trade.updatedAt = now;

      const isLong = trade.direction === 'LONG';
      const lev = getEffectiveTradeLeverage(trade);
      const feeRoi = getTradeRoundTripFeeRoiPct(trade, this.config.roundTripFeePct);
      const activeStop = trade.beArmed && Number.isFinite(Number(trade.beStopPrice)) && Number(trade.beStopPrice) > 0
        ? Number(trade.beStopPrice)
        : trade.stopLoss;
      const slTriggered = isLong ? px <= activeStop : px >= activeStop;
      const liveNet = Number((pctMove(trade.direction, trade.entryPrice, px) * lev - feeRoi).toFixed(4));
      const tp1Triggered = trade.tp1Hit || (isLong ? px >= trade.tp1 : px <= trade.tp1) || liveNet >= TP1_NET_ROI_PCT;

      // 1. Check active SL (BE Lock if armed, otherwise -8.0% Net SL)
      if (slTriggered && !trade.slHit && !trade.closedByBeLock) {
        if (trade.beArmed) {
          trade.closedByBeLock = true;
          trade.slHit = false;
          trade.status = 'TP1_HIT';
          trade.closedAt = now;
          trade.grossPnlPct = Number((BE_LOCK_NET_ROI_PCT + feeRoi).toFixed(4));
          trade.netPnlPct = BE_LOCK_NET_ROI_PCT;
          trade.netPnlUsd = Number(((PAPER_NOTIONAL_USD * trade.netPnlPct) / 100).toFixed(2));
          newlyClosed.push(trade);
          mutated = true;
          await this.syncTradeOutcomeToSupabase(trade);
          await this.emitTelegramTradeUpdate(trade, 'BE_LOCK');
          continue;
        }
        trade.slHit = true;
        trade.slHitAt = now;
        trade.status = 'SL_HIT';
        trade.closedAt = now;
        trade.grossPnlPct = computeForwardTradeGrossPct(trade, px);
        trade.netPnlPct = Number((trade.grossPnlPct - feeRoi).toFixed(4));
        trade.netPnlUsd = Number(((PAPER_NOTIONAL_USD * trade.netPnlPct) / 100).toFixed(2));
        newlyClosed.push(trade);
        mutated = true;
        await this.syncTradeOutcomeToSupabase(trade);
        await this.emitTelegramTradeUpdate(trade, 'SL_HIT');
        void this.triggerPostMortemCalibrationOnClose(trade);
        continue;
      }

      // 2. Single Target Mode: Immediate close upon hitting +5.5% Net ROI TP1
      if (tp1Triggered) {
        trade.tp1Hit = true;
        trade.tp1HitAt = trade.tp1HitAt || now;
        trade.status = 'TP1_HIT';
        trade.closedAt = now;
        trade.grossPnlPct = computeForwardTradeGrossPct(trade, trade.tp1);
        trade.netPnlPct = Number((trade.grossPnlPct - feeRoi).toFixed(4));
        trade.netPnlUsd = Number(((PAPER_NOTIONAL_USD * trade.netPnlPct) / 100).toFixed(2));
        newlyClosed.push(trade);
        mutated = true;
        await this.syncTradeOutcomeToSupabase(trade);
        await this.emitTelegramTradeUpdate(trade, 'TP1_HIT');
        void this.triggerPostMortemCalibrationOnClose(trade);
        continue;
      }

      // 3. Arm Breakeven Stop Protection when live ROI >= +3.2% Net
      if (!trade.beArmed && liveNet >= BE_TRIGGER_NET_ROI_PCT) {
        const beSpotOffset = (BE_LOCK_NET_ROI_PCT / 100 / lev) + (this.config.roundTripFeePct / 100);
        const beStop = isLong ? trade.entryPrice * (1 + beSpotOffset) : trade.entryPrice * (1 - beSpotOffset);
        trade.beArmed = true;
        trade.beStopPrice = beStop;
        trade.originalStopLoss = trade.originalStopLoss || trade.stopLoss;
        trade.stopLoss = beStop;
        mutated = true;
        void syncBreakevenStopOnBinance(trade.symbol, trade.direction, beStop).catch(() => null);
        const beArmedHtml = [
          `🛡️ <b>BE ARMED · ${escapeHtml(trade.pair)}</b> (${trade.direction} ${lev}x)`,
          `• Live ROI reached <b>+${liveNet.toFixed(2)}%</b>`,
          `• Stop-Loss moved to Breakeven: <code>$${formatPrice(beStop)}</code> (+${BE_LOCK_NET_ROI_PCT.toFixed(1)}% Net lock)`,
          `• Entry: <code>$${formatPrice(trade.entryPrice)}</code> | TP: <code>$${formatPrice(trade.tp1)}</code>`
        ].join('\n');
        void this.sendTelegram(beArmedHtml, {
          adminOnly: false,
          silent: false,
          reply_to_message_id: trade.telegramMessageId || undefined,
          allow_sending_without_reply: true
        }).catch(() => null);
      }

      trade.grossPnlPct = computeForwardTradeGrossPct(trade, px);
      trade.netPnlPct = Number((trade.grossPnlPct - feeRoi).toFixed(4));
      trade.netPnlUsd = Number(((PAPER_NOTIONAL_USD * trade.netPnlPct) / 100).toFixed(2));
      if (Math.abs(px - prevLast) / Math.max(1e-9, prevLast) >= 0.002) {
        mutated = true;
      }
      stillActive.push(trade);
    }

    if (newlyClosed.length > 0) {
      this.state.activeTrades = stillActive;
      // Append-only: never truncate historical closedTrades
      this.state.closedTrades = [...newlyClosed, ...this.state.closedTrades];
      for (const ct of newlyClosed) {
        this.recordClosedDirectionForMutex(ct.symbol, ct.direction, ct.closedAt || now);
        await appendPermanentTrade({ ...ct, isClosedHistory: true }, 'SCANNER_TRADE_CLOSED');
      }
    }

    return mutated;
  }

  public async monitorOpenTradePrices(): Promise<void> {
    await this.ensureInitialized();
    if (this.priceMonitorInFlight || this.state.activeTrades.length === 0) return;
    this.priceMonitorInFlight = true;
    try {
      const syms = Array.from(new Set(this.state.activeTrades.map((t) => t.symbol)));
      const tickerFeed = await this.exchange.fetchLivePrices(syms);
      if (Object.keys(tickerFeed.prices).length > 0) {
        const changed = await this.updateOpenTradesWithPrices(tickerFeed.prices);
        if (changed) {
          await this.saveState();
        }
      }
    } catch (err: any) {
      console.warn('[ScannerService] Price monitor pass error:', err?.message || err);
    } finally {
      this.priceMonitorInFlight = false;
    }
  }

  public async runSingleScan(): Promise<{
    scanned: number;
    emitted: number;
    activeCount: number;
    durationMs: number;
    diagnostics: ScanFunnelDiagnostics;
  }> {
    await this.ensureInitialized();
    if (this.activeScanPromise) {
      return this.activeScanPromise;
    }

    this.scanInFlight = true;
    const execPromise = this.executeSingleScan();
    this.activeScanPromise = execPromise;
    try {
      return await execPromise;
    } finally {
      this.activeScanPromise = null;
      this.scanInFlight = false;
    }
  }

  private async executeSingleScan(): Promise<{
    scanned: number;
    emitted: number;
    activeCount: number;
    durationMs: number;
    diagnostics: ScanFunnelDiagnostics;
  }> {
    const scanStart = Date.now();
    const cycleNumber = (this.state.stats.scanCycles || 0) + 1;
    let scannedCount = 0;
    let emittedCount = 0;

    await this.refreshUniverseIfNeeded(false);
    const universe = [...this.config.symbols];
    console.log(
      `[ScannerCycle #${cycleNumber}] Starting scan across ${universe.length} liquid pairs (TF=${this.config.entryTimeframe}, MinScore=${this.config.minConfluenceScore}, ADX>=${this.config.minAdx}, Vol>=${this.config.volumeSpikeMultiplier}x, RR>=${this.config.minRiskReward}, HTF=${this.config.htfAlignmentMode})...`
    );

    const fetchErrors: Array<{ symbol: string; error: string }> = [];
    let pairsFetchedOk = 0;
    let pairsFetchFailed = 0;
    let rejectedHtf = 0;
    let rejectedAdx = 0;
    let rejectedVolumeVwap = 0;
    let rejectedConfluence = 0;
    let rejectedRr = 0;
    let rejectedCooldown = 0;
    let rejectedMaxActiveCap = 0;
    let rejectedConflictSkipped = 0;
    let rejectedMutexLock = 0;
    const nearMissPool: NearMissSummary[] = [];

    try {
      this.pruneAndCountCooldowns(scanStart);
      this.refreshTelegramEnvFlags();

      const tickerRes = await this.exchange.fetchLivePrices(universe);
      const livePrices = tickerRes.prices;

      if (Object.keys(livePrices).length === 0) {
        const errMsg = tickerRes.error || 'Failed to fetch live prices from all exchange mirrors';
        fetchErrors.push({ symbol: 'TICKER_BATCH', error: errMsg });
        await this.notifyAdminError('exchange_ticker_feed', errMsg);
      } else {
        await this.updateOpenTradesWithPrices(livePrices);
      }

      const activeDirectionBySymbol = new Map<string, SignalDirection>();
      for (const t of this.state.activeTrades) {
        if (!t.closedAt && t.symbol) {
          activeDirectionBySymbol.set(t.symbol.toUpperCase(), t.direction);
        }
      }
      const candidateResults: StrategyEvaluationResult[] = [];
      const candidateCandlesBySymbol = new Map<string, QuantCandleBar[]>();
      const promotedNearMissPool: Array<{ evalResult: StrategyEvaluationResult; candlesPrimary: QuantCandleBar[] }> = [];
      const promotedSymbolsSet = new Set<string>();

      // Pre-fetch BTC 15m + 1H bars once per cycle for Completed-Candle BTC Trend & Live Forming-Bar Dump/Pump Guard
      const [btcPRes, btc1hRes] = await Promise.all([
        this.exchange.fetchKlinesWithDiagnostics('BTCUSDT', this.config.entryTimeframe, 120),
        this.exchange.fetchKlinesWithDiagnostics('BTCUSDT', '1h', 120)
      ]);
      const btcCandlesPrimary = btcPRes.candles;
      const btcCandles1h = btc1hRes.candles;
      const btcLastClosedClose = btcCandlesPrimary.at(-1)?.close || 0;
      const btcLiveMovePct =
        btcLastClosedClose > 0 && Number.isFinite(livePrices['BTCUSDT']) && livePrices['BTCUSDT'] > 0
          ? ((livePrices['BTCUSDT'] - btcLastClosedClose) / btcLastClosedClose) * 100
          : 0;

      // Chunked concurrency (5 pairs per batch with inter-batch cooldown) to avoid exchange 429s
      for (let idx = 0; idx < universe.length; idx += BATCH_CONCURRENCY) {
        const batch = universe.slice(idx, idx + BATCH_CONCURRENCY);
        const batchResults = await Promise.all(
          batch.map(async (symbol) => {
            try {
              const [pRes, h1Res, h4Res] = await Promise.all([
                this.exchange.fetchKlinesWithDiagnostics(symbol, this.config.entryTimeframe, 220),
                this.exchange.fetchKlinesWithDiagnostics(symbol, '1h', 240),
                this.exchange.fetchKlinesWithDiagnostics(symbol, '4h', 120)
              ]);

              if (pRes.candles.length < 60 || h1Res.candles.length < 60 || h4Res.candles.length < 60) {
                const reason =
                  pRes.error ||
                  h1Res.error ||
                  h4Res.error ||
                  `Incomplete bars (${this.config.entryTimeframe}:${pRes.candles.length}, 1h:${h1Res.candles.length}, 4h:${h4Res.candles.length})`;
                return { symbol, ok: false as const, error: reason };
              }

              const evalParams = {
                symbol,
                candlesPrimary: pRes.candles,
                candles1h: h1Res.candles,
                candles4h: h4Res.candles,
                btcCandlesPrimary,
                btcCandles1h,
                livePrice: livePrices[symbol],
                config: {
                  entryTimeframe: this.config.entryTimeframe,
                  minConfluenceScore: this.config.minConfluenceScore,
                  minRiskReward: this.config.minRiskReward,
                  minAdx: this.config.minAdx,
                  maxAdx: MAX_ADX_CEILING,
                  volumeSpikeMultiplier: this.config.volumeSpikeMultiplier,
                  htfAlignmentMode: this.config.htfAlignmentMode,
                  leverage: DEFAULT_TRADE_LEVERAGE,
                  roundTripFeeRate: this.config.roundTripFeePct / 100,
                  conflictResolutionMode: CONFLICT_RESOLUTION_MODE,
                  scoreWinnerMinMargin: CONFLICT_SCORE_MARGIN
                }
              };

              // Run LONG Specialist and SHORT Specialist in parallel on the identical shared snapshot
              const [longEval, shortEval] = await Promise.all([
                Promise.resolve(evaluateLongSpecialist(evalParams)),
                Promise.resolve(evaluateShortSpecialist(evalParams))
              ]);

              const resolution = resolveSpecialistPairConflict(
                longEval,
                shortEval,
                CONFLICT_RESOLUTION_MODE,
                CONFLICT_SCORE_MARGIN
              );

              let evalResult: StrategyEvaluationResult;
              if (resolution.conflictSkipped) {
                const base = longEval.confluenceScore >= shortEval.confluenceScore ? longEval : shortEval;
                evalResult = {
                  ...base,
                  direction: null,
                  passed: false,
                  rejectionStage: 'CONFLICT_SKIPPED',
                  conflictSkipped: true,
                  lockStatusBadge: 'CONFLICT_SKIPPED',
                  blockReasons: [resolution.reason || 'CONFLICT_SKIPPED: Both LONG & SHORT specialists triggered'],
                  missingCriteria: ['Mutual Exclusion Conflict Lock'],
                  reasoningSummary: resolution.reason || 'CONFLICT_SKIPPED: Choppy/indecisive market',
                  parallelSpecialistSummary: {
                    longPassed: true,
                    shortPassed: true,
                    longScore: longEval.confluenceScore,
                    shortScore: shortEval.confluenceScore,
                    conflictResolutionMode: CONFLICT_RESOLUTION_MODE
                  }
                };
              } else if (resolution.winner) {
                evalResult = resolution.winner;
              } else {
                const preferred =
                  longEval.triadNearMissEligible && !shortEval.triadNearMissEligible
                    ? longEval
                    : shortEval.triadNearMissEligible && !longEval.triadNearMissEligible
                    ? shortEval
                    : longEval.confluenceScore >= shortEval.confluenceScore
                    ? longEval
                    : shortEval;
                evalResult = {
                  ...preferred,
                  conflictSkipped: false,
                  lockStatusBadge: null,
                  parallelSpecialistSummary: {
                    longPassed: false,
                    shortPassed: false,
                    longScore: longEval.confluenceScore,
                    shortScore: shortEval.confluenceScore,
                    conflictResolutionMode: CONFLICT_RESOLUTION_MODE
                  }
                };
              }

              return {
                symbol,
                ok: true as const,
                evalResult,
                candlesPrimary: pRes.candles as QuantCandleBar[],
                candles1h: h1Res.candles as QuantCandleBar[],
                candles4h: h4Res.candles as QuantCandleBar[]
              };
            } catch (pairErr: any) {
              return { symbol, ok: false as const, error: pairErr?.message || String(pairErr) };
            }
          })
        );

        for (const item of batchResults) {
          if (!item.ok) {
            pairsFetchFailed += 1;
            if (fetchErrors.length < 15) {
              fetchErrors.push({ symbol: item.symbol, error: item.error });
            }
            continue;
          }

          pairsFetchedOk += 1;
          scannedCount += 1;
          const evalResult = item.evalResult;
          const nowEval = Date.now();
          const cooldownExpires = this.state.cooldowns[item.symbol] || 0;
          const cooldownRemainingMs = Math.max(0, cooldownExpires - nowEval);
          const openDirection = activeDirectionBySymbol.get(item.symbol.toUpperCase()) || null;
          const alreadyActive = Boolean(openDirection);

          const recentClosed = this.state.lastClosedBySymbol?.[item.symbol.toUpperCase()];
          const flipRemainingMs =
            recentClosed && evalResult.direction && recentClosed.direction !== evalResult.direction
              ? Math.max(0, OPPOSITE_FLIP_COOLDOWN_MS - (nowEval - recentClosed.closedAt))
              : 0;

          let lockBadge: string | null = evalResult.lockStatusBadge || null;
          let statusLabel = 'SCANNING';

          if (evalResult.conflictSkipped || evalResult.rejectionStage === 'CONFLICT_SKIPPED') {
            lockBadge = 'CONFLICT_SKIPPED';
            statusLabel = 'CONFLICT_SKIPPED';
          } else if (alreadyActive) {
            if (evalResult.passed && evalResult.direction) {
              lockBadge = `BLOCKED: Active ${openDirection}`;
              statusLabel = lockBadge;
            } else {
              statusLabel = `ACTIVE ${openDirection}`;
            }
          } else if (evalResult.passed && flipRemainingMs > 0 && recentClosed) {
            const flipMin = Math.max(1, Math.ceil(flipRemainingMs / 60_000));
            lockBadge = `LOCKED: Flip Cooldown (${flipMin}m)`;
            statusLabel = lockBadge;
          } else if (cooldownRemainingMs > 0) {
            statusLabel = `COOLDOWN (${Math.ceil(cooldownRemainingMs / 60_000)}m)`;
          } else if (evalResult.passed) {
            statusLabel = `SIGNAL READY (${evalResult.direction})`;
          } else if (evalResult.rejectionStage === 'OPPOSING_INDICATORS') {
            statusLabel = 'OPPOSING VETO';
          } else if (evalResult.rejectionStage === 'ADX_LOW') {
            statusLabel = `ADX ${evalResult.adx14.toFixed(1)} < ${this.config.minAdx}`;
          } else if (evalResult.rejectionStage === 'HTF_MISALIGNED') {
            statusLabel = 'HTF MISALIGNED';
          } else if (evalResult.rejectionStage === 'VOLUME_VWAP') {
            statusLabel = `VOL ${evalResult.volumeRatio.toFixed(2)}x`;
          } else {
            statusLabel = `SCORE ${evalResult.confluenceScore}/${this.config.minConfluenceScore}`;
          }

          this.state.latestVerdicts[item.symbol] = {
            symbol: evalResult.symbol,
            pair: evalResult.pair,
            livePrice: evalResult.livePrice,
            timeframe: evalResult.timeframe,
            htfBias: evalResult.htfBias,
            htf1hBias: evalResult.htf1h?.bias || 'NEUTRAL',
            htf4hBias: evalResult.htf4h?.bias || 'NEUTRAL',
            direction: evalResult.direction,
            confluenceScore: evalResult.confluenceScore,
            adx14: evalResult.adx14,
            rsi14: evalResult.rsi14,
            volumeRatio: evalResult.volumeRatio,
            rrRatio: evalResult.rrRatio,
            smcStructure: evalResult.smcStructure,
            passed: evalResult.passed && !lockBadge,
            cooldownRemainingMs,
            statusLabel,
            lockBadge,
            blockReasons: evalResult.blockReasons,
            missingCriteria: evalResult.missingCriteria,
            evaluatedAt: evalResult.evaluatedAt
          };

          if (evalResult.conflictSkipped || evalResult.rejectionStage === 'CONFLICT_SKIPPED') {
            rejectedConflictSkipped += 1;
            console.log(
              `[Conflict Lock] ${item.symbol} ${evalResult.timeframe} skipped (${evalResult.reasoningSummary})`
            );
          } else if (evalResult.passed) {
            if (alreadyActive && openDirection) {
              rejectedMutexLock += 1;
              console.log(
                `[Mutex Lock] ${item.symbol} ${evalResult.direction} blocked: ${lockBadge}`
              );
            } else if (flipRemainingMs > 0) {
              rejectedMutexLock += 1;
              console.log(
                `[Mutex Lock] ${item.symbol} ${evalResult.direction} blocked: ${lockBadge}`
              );
            } else if (cooldownRemainingMs > 0) {
              rejectedCooldown += 1;
            } else {
              candidateResults.push(evalResult);
              candidateCandlesBySymbol.set(item.symbol.toUpperCase(), item.candlesPrimary);
            }
          } else {
            if (
              !alreadyActive &&
              flipRemainingMs === 0 &&
              cooldownRemainingMs === 0 &&
              evalResult.triadNearMissEligible
            ) {
              promotedNearMissPool.push({ evalResult, candlesPrimary: item.candlesPrimary });
            } else {
              if (evalResult.rejectionStage === 'HTF_MISALIGNED') rejectedHtf += 1;
              else if (evalResult.rejectionStage === 'ADX_LOW') rejectedAdx += 1;
              else if (evalResult.rejectionStage === 'VOLUME_VWAP') rejectedVolumeVwap += 1;
              else if (evalResult.rejectionStage === 'RR_LOW') rejectedRr += 1;
              else rejectedConfluence += 1;
            }

            nearMissPool.push({
              symbol: evalResult.symbol,
              pair: evalResult.pair,
              direction: evalResult.direction,
              confluenceScore: evalResult.confluenceScore,
              minConfluenceScore: this.config.minConfluenceScore,
              missingScore: Math.max(0, this.config.minConfluenceScore - evalResult.confluenceScore),
              adx14: evalResult.adx14,
              volumeRatio: evalResult.volumeRatio,
              rrRatio: evalResult.rrRatio,
              htf1hBias: evalResult.htf1h?.bias || 'NEUTRAL',
              htf4hBias: evalResult.htf4h?.bias || 'NEUTRAL',
              missingCriteria: evalResult.missingCriteria,
              blockReasons: evalResult.blockReasons
            });
          }
        }

        if (idx + BATCH_CONCURRENCY < universe.length) {
          await sleep(BATCH_DELAY_MS);
        }
      }

      // Rank standard passing setups highest Confluence Score first, then up to 20 Triad near-miss candidates
      candidateResults.sort((a, b) => b.confluenceScore - a.confluenceScore);
      promotedNearMissPool.sort((a, b) => b.evalResult.confluenceScore - a.evalResult.confluenceScore);
      const promoSlice = promotedNearMissPool.slice(0, 20);
      for (const p of promoSlice) {
        promotedSymbolsSet.add(p.evalResult.symbol.toUpperCase());
        candidateResults.push(p.evalResult);
        candidateCandlesBySymbol.set(p.evalResult.symbol.toUpperCase(), p.candlesPrimary);
      }
      for (const skippedPromo of promotedNearMissPool.slice(20)) {
        if (skippedPromo.evalResult.triadPromoMissingStage === 'VOL') rejectedVolumeVwap += 1;
        else rejectedConfluence += 1;
      }

      for (const setup of candidateResults) {
        if (this.config.maxActiveSignals > 0) {
          const atRiskOpen = this.state.activeTrades.filter((t) => !t.tp1Hit).length;
          if (atRiskOpen >= this.config.maxActiveSignals) {
            rejectedMaxActiveCap += 1;
            continue;
          }
        }
        if (!setup.direction) continue;

        const now = Date.now();
        // Correlated Same-Direction Burst Cap (max 2 opened/60m, max 3 concurrent pre-BE)
        const dirAtRiskOpen = this.state.activeTrades.filter(
          (t) => t.direction === setup.direction && !t.beArmed && !t.tp1Hit
        ).length;
        const dirRecentHour = [...this.state.activeTrades, ...this.state.closedTrades].filter(
          (t) => t.direction === setup.direction && Number(t.openedAt || 0) >= now - 60 * 60_000
        ).length;
        if (dirAtRiskOpen >= MAX_ACTIVE_AT_RISK_PER_DIR || dirRecentHour >= MAX_SAME_DIR_PER_HOUR) {
          rejectedMaxActiveCap += 1;
          console.log(`[Burst Cap] ${setup.symbol} ${setup.direction} blocked (atRisk=${dirAtRiskOpen}, last60m=${dirRecentHour})`);
          continue;
        }
        const dirCooldownKey = buildDirCooldownKey(setup.symbol, setup.timeframe, setup.direction);
        const dirCooldownExpires = this.state.cooldowns[dirCooldownKey] || 0;
        const activeDirMem = activeDirectionBySymbol.get(setup.symbol.toUpperCase());
        if (activeDirMem) {
          const badge = `BLOCKED: Active ${activeDirMem}`;
          rejectedMutexLock += 1;
          if (this.state.latestVerdicts[setup.symbol]) {
            this.state.latestVerdicts[setup.symbol].passed = false;
            this.state.latestVerdicts[setup.symbol].lockBadge = badge;
            this.state.latestVerdicts[setup.symbol].statusLabel = badge;
          }
          continue;
        }
        if (dirCooldownExpires > now) {
          rejectedCooldown += 1;
          continue;
        }

        // Funding Crowd/Rate & OI/Liq veto checks are delegated to CoinGlass inside evaluateTriadFinalistSafe() below.

        const dedupWindowMs = Math.max(MIN_DEDUP_COOLDOWN_MS, this.config.coinCooldownMs);
        const sb = getScannerSupabase();
        if (sb) {
          const lockCheck = await this.checkSamePairSupabaseLock(
            sb,
            setup.symbol,
            setup.timeframe,
            setup.direction,
            now,
            dedupWindowMs
          );
          if (lockCheck.blocked) {
            if (lockCheck.lockType === 'DB_SAME_DIR_COOLDOWN') {
              rejectedCooldown += 1;
              this.state.cooldowns[dirCooldownKey] = now + dedupWindowMs;
            } else {
              rejectedMutexLock += 1;
              if (this.state.latestVerdicts[setup.symbol] && lockCheck.badge) {
                this.state.latestVerdicts[setup.symbol].passed = false;
                this.state.latestVerdicts[setup.symbol].lockBadge = lockCheck.badge;
                this.state.latestVerdicts[setup.symbol].statusLabel = lockCheck.badge;
                if (lockCheck.reason) {
                  this.state.latestVerdicts[setup.symbol].blockReasons = [lockCheck.reason];
                }
              }
              console.log(`[Mutex Lock] ${lockCheck.reason} — Telegram suppressed.`);
            }
            continue;
          }
        }

        // Unified Parallel Data Hub Finalist Step: Live BTC Forming-Bar Guard, Anti-Slippage Refresh & DeltaRiver Vetoes
        const primaryCandles = candidateCandlesBySymbol.get(setup.symbol.toUpperCase()) || [];
        let freshEntryPrice = setup.entryPrice;
        let freshBtcMovePct = btcLiveMovePct;
        try {
          const freshPriceRes = await this.exchange.fetchLivePrices([setup.symbol, 'BTCUSDT']);
          const freshMap = freshPriceRes?.prices || {};
          if (Number.isFinite(freshMap[setup.symbol]) && freshMap[setup.symbol] > 0) {
            freshEntryPrice = freshMap[setup.symbol];
          }
          if (btcLastClosedClose > 0 && Number.isFinite(freshMap['BTCUSDT']) && freshMap['BTCUSDT'] > 0) {
            freshBtcMovePct = ((freshMap['BTCUSDT'] - btcLastClosedClose) / btcLastClosedClose) * 100;
          }
        } catch {
          // Keep cycle live price if fresh ticker lookup fails
        }
        if ((setup.direction === 'LONG' && freshBtcMovePct <= -0.35) || (setup.direction === 'SHORT' && freshBtcMovePct >= 0.35)) {
          rejectedHtf += 1;
          console.log(`[BTC Live Guard] Skipped ${setup.symbol} ${setup.direction}: BTC live move ${freshBtcMovePct.toFixed(2)}%`);
          continue;
        }
        const lastPrimaryClose = primaryCandles.at(-1)?.close || freshEntryPrice;
        const entryDriftPct = setup.symbol !== 'BTCUSDT' && lastPrimaryClose > 0
          ? Math.abs(freshEntryPrice - lastPrimaryClose) / lastPrimaryClose
          : 0;
        if (entryDriftPct > 0.0055) {
          rejectedConfluence += 1;
          console.log(`[Slippage Guard] Skipped ${setup.symbol} ${setup.direction}: live price drifted ${(entryDriftPct * 100).toFixed(2)}% from 15m close`);
          continue;
        }

        const drBonus = await evaluateTriadFinalistSafe({
          symbol: setup.symbol,
          direction: setup.direction,
          livePrice: freshEntryPrice,
          klines: primaryCandles,
          timeoutMs: 3500
        });
        const isPromotedCandidate = promotedSymbolsSet.has(setup.symbol.toUpperCase());
        if (drBonus?.hardVeto) {
          rejectedMutexLock += 1;
          const vetoBadge = `VETO: ${drBonus.vetoCode || 'ORDER_FLOW'}`;
          if (this.state.latestVerdicts[setup.symbol]) {
            this.state.latestVerdicts[setup.symbol].passed = false;
            this.state.latestVerdicts[setup.symbol].lockBadge = vetoBadge;
            this.state.latestVerdicts[setup.symbol].statusLabel = vetoBadge;
            if (drBonus.vetoReason) {
              this.state.latestVerdicts[setup.symbol].blockReasons = [drBonus.vetoReason];
            }
          }
          console.log(`[Triad Veto] ${setup.symbol} ${setup.direction} -> ${vetoBadge}: ${drBonus.vetoReason || 'blocked'} — Telegram suppressed.`);
          continue;
        }
        const triadBonusPts = Math.max(0, Math.min(20, Number(drBonus?.triadBonusPoints ?? drBonus?.bonusPoints ?? 0)));
        const baseScore = setup.confluenceScore;
        const finalScore = Math.min(100, Math.round(baseScore + triadBonusPts));

        // Mandatory TRIAD_V3 gate for ALL signals (no bypass for high base scores!)
        const minFinalScore = setup.direction === 'SHORT' ? 84 : 82;
        const confirmedPillars = Number(drBonus?.confirmedPillars || 0);
        if (confirmedPillars < 2 || finalScore < minFinalScore) {
          rejectedMutexLock += 1;
          const vetoBadge = confirmedPillars < 2 ? `VETO: TRIAD_${confirmedPillars}_OF_3` : 'VETO: LOW_FINAL_SCORE';
          const vetoMsg =
            confirmedPillars < 2
              ? `Blocked ${setup.direction}: Only ${confirmedPillars}/3 Triad pillars confirmed (DR/BM/CG)`
              : `Blocked ${setup.direction}: Combined score ${finalScore}% < ${minFinalScore}% floor`;
          if (this.state.latestVerdicts[setup.symbol]) {
            this.state.latestVerdicts[setup.symbol].passed = false;
            this.state.latestVerdicts[setup.symbol].lockBadge = vetoBadge;
            this.state.latestVerdicts[setup.symbol].statusLabel = vetoBadge;
            this.state.latestVerdicts[setup.symbol].blockReasons = [vetoMsg];
          }
          console.log(`[Triad Gate] ${setup.symbol} ${setup.direction} -> ${vetoBadge}: ${vetoMsg} — Telegram suppressed.`);
          continue;
        }
        if (isPromotedCandidate) {
          console.log(
            `[Triad Promotion] Qualified ${setup.symbol} ${setup.direction}: Base ${baseScore}% + Triad +${triadBonusPts} = ${finalScore}% (${confirmedPillars}/3 pillars)`
          );
        }

        const feeRoiPct = Number((this.config.roundTripFeePct * DEFAULT_TRADE_LEVERAGE).toFixed(4));
        const tradeReasoning = isPromotedCandidate
          ? `Triad (${drBonus.confirmedPillars}/3 DR+BM+CG) | ${setup.reasoningSummary}`
          : setup.reasoningSummary;
        const trade: ForwardTestTrade = {
          id: `ft-${setup.symbol.toLowerCase()}-${now}`,
          symbol: setup.symbol,
          pair: setup.pair,
          direction: setup.direction,
          timeframe: setup.timeframe,
          baseScore,
          confluenceScore: finalScore,
          deltaRiverBonus: drBonus,
          deltaRiverTags: drBonus.matchedTags,
          triadPromoted: isPromotedCandidate,
          shadowMode: SHADOW_MODE,
          autoExecution: false,
          pillars: setup.pillars,
          alignedIndicators: setup.alignedIndicators,
          reasoning: tradeReasoning,
          entryPrice: setup.entryPrice,
          entryLow: setup.entryLow,
          entryHigh: setup.entryHigh,
          stopLoss: setup.stopLoss,
          tp1: setup.tp1,
          tp2: setup.tp1,
          tp3: setup.tp1,
          rrRatio: setup.rrRatio,
          rrTp3Ratio: setup.rrRatio,
          status: 'ACTIVE',
          tp1Hit: false,
          tp1HitAt: null,
          tp2Hit: false,
          tp2HitAt: null,
          tp3Hit: false,
          tp3HitAt: null,
          slHit: false,
          slHitAt: null,
          highestPrice: setup.entryPrice,
          lowestPrice: setup.entryPrice,
          lastPrice: setup.entryPrice,
          feePct: feeRoiPct,
          leverage: DEFAULT_TRADE_LEVERAGE,
          grossPnlPct: 0,
          netPnlPct: Number((-feeRoiPct).toFixed(4)),
          netPnlUsd: Number(((-PAPER_NOTIONAL_USD * feeRoiPct) / 100).toFixed(2)),
          openedAt: now,
          closedAt: null,
          updatedAt: now
        };

        this.state.activeTrades.unshift(trade);
        activeDirectionBySymbol.set(setup.symbol.toUpperCase(), setup.direction);
        this.state.cooldowns[dirCooldownKey] = now + dedupWindowMs;
        this.state.stats.totalSignalsGenerated += 1;
        emittedCount += 1;

        if (this.state.latestVerdicts[setup.symbol]) {
          this.state.latestVerdicts[setup.symbol].passed = true;
          this.state.latestVerdicts[setup.symbol].confluenceScore = finalScore;
          this.state.latestVerdicts[setup.symbol].statusLabel = `ACTIVE ${setup.direction}`;
          this.state.latestVerdicts[setup.symbol].lockBadge = null;
          this.state.latestVerdicts[setup.symbol].cooldownRemainingMs = dedupWindowMs;
        }

        await this.syncEmittedSignalToSignalsState(trade);
        await this.emitTelegramSignal(trade, primaryCandles);
        // Real live exchange auto-execution (only fires when user enabled Auto-Execute AND connected an exchange)
        const autoRes = await maybeAutoExecuteSignal({
          id: trade.id,
          symbol: trade.symbol,
          direction: trade.direction,
          entryPrice: trade.entryPrice,
          tp1: trade.tp1,
          stopLoss: trade.stopLoss,
          leverage: DEFAULT_TRADE_LEVERAGE
        }).catch(() => ({ attempted: true, ok: false }));
        if (autoRes.attempted && autoRes.ok) {
          trade.autoExecution = true;
        }
      }

      const topNearMisses = nearMissPool
        .sort((a, b) => {
          if (b.confluenceScore !== a.confluenceScore) return b.confluenceScore - a.confluenceScore;
          return a.missingCriteria.length - b.missingCriteria.length;
        })
        .slice(0, 5);

      const completedAt = Date.now();
      const durationMs = completedAt - scanStart;
      this.state.stats.scanCycles = cycleNumber;
      this.state.stats.totalPairsScanned += scannedCount;
      this.state.stats.lastScanAt = completedAt;
      this.state.stats.lastScanDurationMs = durationMs;

      this.diagnostics = {
        ...this.diagnostics,
        cycleNumber,
        startedAt: scanStart,
        completedAt,
        durationMs,
        totalPairsLoaded: universe.length,
        pairsFetchedOk,
        pairsFetchFailed,
        fetchErrors,
        rejectedHtf,
        rejectedAdx,
        rejectedVolumeVwap,
        rejectedConfluence,
        rejectedRr,
        rejectedCooldown,
        rejectedMaxActiveCap,
        rejectedRrCooldownCap: rejectedRr + rejectedCooldown + rejectedMaxActiveCap,
        rejectedConflictSkipped,
        rejectedMutexLock,
        passedCandidates: candidateResults.length,
        totalSignalsEmitted: emittedCount,
        cumulativeSignalsEmitted: this.state.stats.totalSignalsGenerated,
        topNearMisses
      };

      const skippedTag = pairsFetchFailed > 0 ? ` Skipped=${pairsFetchFailed}` : '';
      const capLabel = this.config.maxActiveSignals > 0 ? String(this.config.maxActiveSignals) : 'Unlimited';
      console.log(
        `[ScannerCycle #${cycleNumber}] Completed in ${(durationMs / 1000).toFixed(1)}s | Fetched=${pairsFetchedOk}/${universe.length}${skippedTag} | Gate[HTF=${rejectedHtf}, ADX=${rejectedAdx}, Vol=${rejectedVolumeVwap}, Score=${rejectedConfluence}, Conflict=${rejectedConflictSkipped}, Mutex=${rejectedMutexLock}, RR=${rejectedRr}, CD=${rejectedCooldown}] | Qualified=${candidateResults.length} | Active=${this.state.activeTrades.length}/${capLabel} | Emitted=${emittedCount}`
      );

      // Prune stale verdicts older than 2 hours so Scanner tab always reflects fresh live cycles
      const verdictCutoffMs = Date.now() - 2 * 3_600_000;
      for (const [symKey, v] of Object.entries(this.state.latestVerdicts)) {
        if (!v || !Number.isFinite(v.evaluatedAt) || v.evaluatedAt < verdictCutoffMs) {
          delete this.state.latestVerdicts[symKey];
        }
      }

      await this.maybeSendHeartbeat(false);
      await this.saveState();

      return {
        scanned: scannedCount,
        emitted: emittedCount,
        activeCount: this.state.activeTrades.length,
        durationMs,
        diagnostics: this.getDiagnosticsSnapshot()
      };
    } catch (err: any) {
      await this.notifyAdminError('scanner_cycle', err?.message || 'Unexpected scan cycle error');
      await this.saveState();
      return {
        scanned: scannedCount,
        emitted: emittedCount,
        activeCount: this.state.activeTrades.length,
        durationMs: Date.now() - scanStart,
        diagnostics: this.getDiagnosticsSnapshot()
      };
    }
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    console.log(
      `[ScannerService] Starting 24/7 loop (mode=${this.config.scanSymbolsMode}, initialPairs=${this.config.symbols.length}, tf=${this.config.entryTimeframe}, minScore=${this.config.minConfluenceScore}, minAdx=${this.config.minAdx}, volMult=${this.config.volumeSpikeMultiplier}x, rr=${this.config.minRiskReward}, htfMode=${this.config.htfAlignmentMode}, cooldown=${this.config.coinCooldownMs / 3_600_000}h, maxActive=${this.config.maxActiveSignals}).`
    );

    const scheduleScan = async () => {
      if (!this.running) return;
      await this.runSingleScan();
      if (!this.running) return;
      this.scanTimer = setTimeout(scheduleScan, this.config.scanIntervalMs);
    };

    const schedulePriceMonitor = async () => {
      if (!this.running) return;
      await this.monitorOpenTradePrices();
      if (!this.running) return;
      this.priceTimer = setTimeout(schedulePriceMonitor, this.config.priceMonitorIntervalMs);
    };

    this.scanTimer = setTimeout(scheduleScan, 1_500);
    this.priceTimer = setTimeout(schedulePriceMonitor, this.config.priceMonitorIntervalMs);
  }

  public stop(): void {
    this.running = false;
    if (this.scanTimer) clearTimeout(this.scanTimer);
    if (this.priceTimer) clearTimeout(this.priceTimer);
    this.scanTimer = null;
    this.priceTimer = null;
  }

  public async shutdown(reason = 'SIGTERM'): Promise<void> {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }
    this.shutdownPromise = (async () => {
      this.stop();
      if (this.activeScanPromise) {
        await Promise.race([this.activeScanPromise, sleep(3_500)]).catch(() => {});
      }
      if (!this.finalHeartbeatSent) {
        this.finalHeartbeatSent = true;
        try {
          await Promise.race([this.maybeSendHeartbeat(true, reason), sleep(6_000)]);
        } catch (err: any) {
          console.warn('[ScannerService] Final shutdown heartbeat error:', err?.message || err);
        }
      }
      await Promise.race([this.saveState(), sleep(3_000)]).catch(() => {});
    })();
    return this.shutdownPromise;
  }

  public async updateConfigAsync(partial: PersistedScannerOverrides): Promise<ScannerConfigState> {
    await this.ensureInitialized();
    const updated = this.updateConfig(partial);
    if (partial.scanSymbolsMode === 'ALL') {
      await this.refreshUniverseIfNeeded(true);
    }
    this.state.savedConfig = {
      ...(this.state.savedConfig || {}),
      configVersion: STRATEGY_CONFIG_VERSION,
      scanSymbolsMode: this.config.scanSymbolsMode,
      customSymbols: this.config.scanSymbolsMode === 'CUSTOM' ? this.config.symbols : undefined,
      entryTimeframe: this.config.entryTimeframe,
      scanIntervalMs: this.config.scanIntervalMs,
      coinCooldownHours: Number((this.config.coinCooldownMs / 3_600_000).toFixed(2)),
      maxActiveSignals: this.config.maxActiveSignals,
      minConfluenceScore: this.config.minConfluenceScore,
      minRiskReward: this.config.minRiskReward,
      minAdx: this.config.minAdx,
      volumeSpikeMultiplier: this.config.volumeSpikeMultiplier,
      htfAlignmentMode: this.config.htfAlignmentMode
    };
    await this.saveState();
    return { ...updated, symbols: [...this.config.symbols] };
  }

  public updateConfig(partial: PersistedScannerOverrides): ScannerConfigState {
    if (partial.scanSymbolsMode === 'ALL' || partial.scanSymbolsMode === 'CUSTOM') {
      this.config.scanSymbolsMode = partial.scanSymbolsMode;
    }
    if (Array.isArray(partial.customSymbols) && partial.customSymbols.length > 0 && this.config.scanSymbolsMode === 'CUSTOM') {
      this.config.symbols = partial.customSymbols
        .map((s) => String(s).trim().toUpperCase())
        .filter((s) => s && s !== 'ALL');
    }
    if (partial.entryTimeframe === '5m' || partial.entryTimeframe === '15m') {
      this.config.entryTimeframe = partial.entryTimeframe;
    }
    if (Number.isFinite(partial.scanIntervalMs)) {
      this.config.scanIntervalMs = Math.max(15_000, Math.min(3_600_000, Number(partial.scanIntervalMs)));
    }
    if (Number.isFinite(partial.coinCooldownHours)) {
      this.config.coinCooldownMs = Math.max(0, Math.min(48 * 3_600_000, Number(partial.coinCooldownHours) * 3_600_000));
    }
    if (Number.isFinite(partial.maxActiveSignals)) {
      const cap = Math.round(Number(partial.maxActiveSignals));
      this.config.maxActiveSignals = cap <= 0 ? 0 : cap;
    }
    if (Number.isFinite(partial.minConfluenceScore)) {
      this.config.minConfluenceScore = Math.max(40, Math.min(99, Math.round(Number(partial.minConfluenceScore))));
    }
    if (Number.isFinite(partial.minRiskReward)) {
      this.config.minRiskReward = Math.max(1.1, Math.min(6.0, Number(partial.minRiskReward)));
    }
    if (Number.isFinite(partial.minAdx)) {
      this.config.minAdx = Math.max(8, Math.min(45, Number(partial.minAdx)));
    }
    if (Number.isFinite(partial.volumeSpikeMultiplier)) {
      this.config.volumeSpikeMultiplier = Math.max(0.5, Math.min(5.0, Number(partial.volumeSpikeMultiplier)));
    }
    if (partial.htfAlignmentMode === 'STRICT' || partial.htfAlignmentMode === 'SOFT') {
      this.config.htfAlignmentMode = partial.htfAlignmentMode;
    }
    return { ...this.config };
  }

  public getDiagnosticsSnapshot(): ScanFunnelDiagnostics {
    this.refreshTelegramEnvFlags();
    return {
      ...this.diagnostics,
      fetchErrors: [...this.diagnostics.fetchErrors],
      topNearMisses: [...this.diagnostics.topNearMisses],
      discovery: { ...this.diagnostics.discovery },
      quantEngine: { ...this.diagnostics.quantEngine },
      telegramStatus: { ...this.diagnostics.telegramStatus }
    };
  }

  public async getDiagnosticsSnapshotAsync() {
    await this.ensureInitialized();
    return {
      running: this.running,
      scanInFlight: this.scanInFlight,
      uptimeLabel: formatDuration(Date.now() - this.startedAtMs),
      config: {
        ...this.config,
        coinCooldownHours: Number((this.config.coinCooldownMs / 3_600_000).toFixed(2)),
        heartbeatIntervalHours: Number((this.config.heartbeatIntervalMs / 3_600_000).toFixed(2))
      },
      funnel: this.getDiagnosticsSnapshot(),
      exchangeHealth: { ...this.exchange.stats },
      activeTradesCount: this.state.activeTrades.length,
      closedTradesCount: this.state.closedTrades.length
    };
  }

  public async getStatusSnapshotAsync() {
    await this.ensureInitialized();
    return this.getStatusSnapshot();
  }

  public async getPerformanceSummaryAsync() {
    await this.ensureInitialized();
    return this.getPerformanceSummary();
  }

  public async closeActiveTradeAsync(tradeId: string): Promise<{ ok: boolean; trade?: ForwardTestTrade; error?: string }> {
    await this.ensureInitialized();
    const idx = this.state.activeTrades.findIndex((t) => t.id === tradeId);
    if (idx === -1) {
      return { ok: false, error: 'Active trade not found' };
    }
    const [trade] = this.state.activeTrades.splice(idx, 1);
    const now = Date.now();
    trade.closedAt = now;
    trade.updatedAt = now;
    trade.grossPnlPct = computeForwardTradeGrossPct(trade, trade.lastPrice || trade.entryPrice);
    const feeRoi = getTradeRoundTripFeeRoiPct(trade, this.config.roundTripFeePct);
    trade.netPnlPct = Number((trade.grossPnlPct - feeRoi).toFixed(4));
    trade.netPnlUsd = Number(((PAPER_NOTIONAL_USD * trade.netPnlPct) / 100).toFixed(2));
    if (trade.status === 'ACTIVE') {
      trade.status = trade.netPnlPct >= 0 ? 'TP1_HIT' : 'SL_HIT';
    }
    if (trade.status === 'TP1_HIT') trade.tp1Hit = true;
    else trade.slHit = true;
    // Append-only: never truncate historical closedTrades
    this.state.closedTrades = [trade, ...this.state.closedTrades];
    this.recordClosedDirectionForMutex(trade.symbol, trade.direction, trade.closedAt || now);
    await this.syncTradeOutcomeToSupabase(trade);
    await appendPermanentTrade({ ...trade, isClosedHistory: true }, 'SCANNER_TRADE_CLOSED');
    await this.saveState();
    void this.triggerPostMortemCalibrationOnClose(trade);
    return { ok: true, trade };
  }

  public getStatusSnapshot() {
    const now = Date.now();
    this.refreshTelegramEnvFlags();
    const activeCooldowns = Object.entries(this.state.cooldowns)
      .filter(([, exp]) => exp > now)
      .map(([symbol, expiresAt]) => ({
        symbol,
        expiresAt,
        remainingMs: expiresAt - now
      }))
      .sort((a, b) => a.remainingMs - b.remainingMs);

    const verdicts = Object.values(this.state.latestVerdicts).sort((a, b) => {
      if (a.passed !== b.passed) return a.passed ? -1 : 1;
      return b.confluenceScore - a.confluenceScore;
    });

    const atRiskSignalsCount = this.state.activeTrades.filter((t) => !t.tp1Hit).length;

    return {
      running: this.running,
      scanInFlight: this.scanInFlight,
      uptimeMs: now - this.startedAtMs,
      uptimeLabel: formatDuration(now - this.startedAtMs),
      config: {
        ...this.config,
        coinCooldownHours: Number((this.config.coinCooldownMs / 3_600_000).toFixed(2)),
        heartbeatIntervalHours: Number((this.config.heartbeatIntervalMs / 3_600_000).toFixed(2))
      },
      stats: {
        ...this.state.stats,
        activeSignalsCount: this.state.activeTrades.length,
        atRiskSignalsCount,
        closedTradesCount: this.state.closedTrades.length,
        activeCooldownsCount: activeCooldowns.length
      },
      diagnostics: this.getDiagnosticsSnapshot(),
      activeCooldowns,
      exchangeHealth: { ...this.exchange.stats },
      verdicts,
      firestoreConnected: Boolean(this.db),
      telegramConfigured: Boolean((process.env.TELEGRAM_BOT_TOKEN || '').trim() && (process.env.TELEGRAM_CHAT_ID || '').trim())
    };
  }

  public getPerformanceSummary() {
    const closed = this.state.closedTrades;
    const active = this.state.activeTrades;

    let wins = 0;
    let losses = 0;
    let grossProfitPct = 0;
    let grossLossPctAbs = 0;
    let totalRealizedNetPct = 0;
    let totalRealizedNetUsd = 0;
    let totalFeesPaidPct = 0;

    const chronological = [...closed].sort((a, b) => (a.closedAt || a.openedAt) - (b.closedAt || b.openedAt));
    let cumulativePct = 0;
    let peakPct = 0;
    let maxDrawdownPct = 0;
    const equityCurve: Array<{ time: number; equityPct: number; pair: string; netPnlPct: number }> = [];

    const indicatorMap = new Map<
      string,
      { trades: number; wins: number; losses: number; sumNetPct: number; sumNetUsd: number; grossWin: number; grossLossAbs: number }
    >();

    const pillarAccum = {
      trend: { sum: 0, count: 0, wins: 0 },
      momentum: { sum: 0, count: 0, wins: 0 },
      volatility: { sum: 0, count: 0, wins: 0 },
      volume: { sum: 0, count: 0, wins: 0 },
      structure: { sum: 0, count: 0, wins: 0 }
    };

    for (const trade of chronological) {
      const isBeLock = Boolean(trade.closedByBeLock);
      const isWin = !isBeLock && trade.netPnlPct > 0;
      if (isWin) {
        wins += 1;
        grossProfitPct += trade.netPnlPct;
      } else if (isBeLock) {
        grossProfitPct += Math.max(0, trade.netPnlPct);
      } else {
        losses += 1;
        grossLossPctAbs += Math.abs(trade.netPnlPct);
      }
      totalRealizedNetPct += trade.netPnlPct;
      totalRealizedNetUsd += trade.netPnlUsd;
      totalFeesPaidPct += trade.feePct;

      cumulativePct += trade.netPnlPct;
      if (cumulativePct > peakPct) peakPct = cumulativePct;
      const dd = peakPct - cumulativePct;
      if (dd > maxDrawdownPct) maxDrawdownPct = dd;

      equityCurve.push({
        time: trade.closedAt || trade.updatedAt,
        equityPct: Number(cumulativePct.toFixed(2)),
        pair: trade.pair,
        netPnlPct: Number(trade.netPnlPct.toFixed(2))
      });

      const tags = trade.alignedIndicators.length > 0 ? trade.alignedIndicators : ['Multi-Confluence'];
      for (const rawTag of tags) {
        const tag = rawTag.replace(/\(\d+\.?\d*\)/g, '').replace(/\d+\.?\d*x/, '').trim();
        const prev = indicatorMap.get(tag) || {
          trades: 0,
          wins: 0,
          losses: 0,
          sumNetPct: 0,
          sumNetUsd: 0,
          grossWin: 0,
          grossLossAbs: 0
        };
        prev.trades += 1;
        if (isWin) {
          prev.wins += 1;
          prev.grossWin += trade.netPnlPct;
        } else {
          prev.losses += 1;
          prev.grossLossAbs += Math.abs(trade.netPnlPct);
        }
        prev.sumNetPct += trade.netPnlPct;
        prev.sumNetUsd += trade.netPnlUsd;
        indicatorMap.set(tag, prev);
      }

      if (trade.pillars) {
        if (trade.pillars.trendScore > 0) {
          pillarAccum.trend.sum += trade.pillars.trendScore;
          pillarAccum.trend.count += 1;
          if (isWin) pillarAccum.trend.wins += 1;
        }
        if (trade.pillars.momentumScore > 0) {
          pillarAccum.momentum.sum += trade.pillars.momentumScore;
          pillarAccum.momentum.count += 1;
          if (isWin) pillarAccum.momentum.wins += 1;
        }
        if (trade.pillars.volatilityScore > 0) {
          pillarAccum.volatility.sum += trade.pillars.volatilityScore;
          pillarAccum.volatility.count += 1;
          if (isWin) pillarAccum.volatility.wins += 1;
        }
        if (trade.pillars.volumeScore > 0) {
          pillarAccum.volume.sum += trade.pillars.volumeScore;
          pillarAccum.volume.count += 1;
          if (isWin) pillarAccum.volume.wins += 1;
        }
        if (trade.pillars.structureScore > 0) {
          pillarAccum.structure.sum += trade.pillars.structureScore;
          pillarAccum.structure.count += 1;
          if (isWin) pillarAccum.structure.wins += 1;
        }
      }
    }

    const totalClosed = wins + losses;
    const winRatePct = totalClosed > 0 ? Number(((wins / totalClosed) * 100).toFixed(1)) : 0;
    const profitFactor =
      grossLossPctAbs > 0
        ? Number((grossProfitPct / grossLossPctAbs).toFixed(2))
        : grossProfitPct > 0
        ? Number(grossProfitPct.toFixed(2))
        : 0;

    const unrealizedNetPnlPct = Number(active.reduce((acc, t) => acc + t.netPnlPct, 0).toFixed(2));
    const unrealizedNetPnlUsd = Number(active.reduce((acc, t) => acc + t.netPnlUsd, 0).toFixed(2));

    const indicatorBreakdown: IndicatorPerformanceRow[] = Array.from(indicatorMap.entries())
      .map(([indicator, row]) => ({
        indicator,
        trades: row.trades,
        wins: row.wins,
        losses: row.losses,
        winRatePct: row.trades > 0 ? Number(((row.wins / row.trades) * 100).toFixed(1)) : 0,
        avgNetPnlPct: row.trades > 0 ? Number((row.sumNetPct / row.trades).toFixed(2)) : 0,
        profitFactor:
          row.grossLossAbs > 0
            ? Number((row.grossWin / row.grossLossAbs).toFixed(2))
            : row.grossWin > 0
            ? Number(row.grossWin.toFixed(2))
            : 0,
        totalNetPnlUsd: Number(row.sumNetUsd.toFixed(2))
      }))
      .sort((a, b) => b.trades - a.trades || b.winRatePct - a.winRatePct);

    const strategyBreakdown: StrategyPillarPerformanceRow[] = [
      {
        pillar: 'Trend (EMA Ribbon + SuperTrend)',
        avgScore: pillarAccum.trend.count ? Number((pillarAccum.trend.sum / pillarAccum.trend.count).toFixed(1)) : 0,
        winRatePct: pillarAccum.trend.count ? Number(((pillarAccum.trend.wins / pillarAccum.trend.count) * 100).toFixed(1)) : 0,
        trades: pillarAccum.trend.count
      },
      {
        pillar: 'Momentum (RSI + MACD)',
        avgScore: pillarAccum.momentum.count ? Number((pillarAccum.momentum.sum / pillarAccum.momentum.count).toFixed(1)) : 0,
        winRatePct: pillarAccum.momentum.count ? Number(((pillarAccum.momentum.wins / pillarAccum.momentum.count) * 100).toFixed(1)) : 0,
        trades: pillarAccum.momentum.count
      },
      {
        pillar: `Volatility & ADX (>=${this.config.minAdx} Gate)`,
        avgScore: pillarAccum.volatility.count ? Number((pillarAccum.volatility.sum / pillarAccum.volatility.count).toFixed(1)) : 0,
        winRatePct: pillarAccum.volatility.count ? Number(((pillarAccum.volatility.wins / pillarAccum.volatility.count) * 100).toFixed(1)) : 0,
        trades: pillarAccum.volatility.count
      },
      {
        pillar: 'Liquidity (Vol Spike + VWAP)',
        avgScore: pillarAccum.volume.count ? Number((pillarAccum.volume.sum / pillarAccum.volume.count).toFixed(1)) : 0,
        winRatePct: pillarAccum.volume.count ? Number(((pillarAccum.volume.wins / pillarAccum.volume.count) * 100).toFixed(1)) : 0,
        trades: pillarAccum.volume.count
      },
      {
        pillar: 'Structure (SMC BOS / CHoCH)',
        avgScore: pillarAccum.structure.count ? Number((pillarAccum.structure.sum / pillarAccum.structure.count).toFixed(1)) : 0,
        winRatePct: pillarAccum.structure.count ? Number(((pillarAccum.structure.wins / pillarAccum.structure.count) * 100).toFixed(1)) : 0,
        trades: pillarAccum.structure.count
      }
    ];

    return {
      mode: 'FORWARD_TEST_PAPER',
      paperNotionalPerTradeUsd: PAPER_NOTIONAL_USD,
      roundTripFeePct: this.config.roundTripFeePct,
      totalClosed,
      wins,
      losses,
      activeCount: active.length,
      winRatePct,
      profitFactor,
      maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
      realizedNetPnlPct: Number(totalRealizedNetPct.toFixed(2)),
      realizedNetPnlUsd: Number(totalRealizedNetUsd.toFixed(2)),
      unrealizedNetPnlPct,
      unrealizedNetPnlUsd,
      totalFeesPaidPct: Number(totalFeesPaidPct.toFixed(2)),
      activeTrades: active,
      closedTrades: closed.slice(0, 60),
      equityCurve,
      indicatorBreakdown,
      strategyBreakdown,
      updatedAt: this.state.updatedAt
    };
  }
}

export const acsbScannerService = new AcsbScannerService();
