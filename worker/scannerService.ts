import fs from 'node:fs/promises';
import path from 'node:path';
import { initializeApp, getApps, getApp, cert } from 'firebase-admin/app';
import { getFirestore, Firestore, FieldValue } from 'firebase-admin/firestore';
import {
  evaluateMultiConfluenceSignal,
  type StrategyEvaluationResult,
  type EntryTimeframe,
  type SignalDirection,
  type HtfAlignmentMode,
  type PillarBreakdown
} from '../src/engine/acsbStrategyEngine';
import { postMortemAll65, type QuantCandleBar } from '../src/engine/quant65Engine';
import {
  ConfluenceStateStore,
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

const TABLE_SIGNALS_HISTORY = 'signals_history';
const MIN_DEDUP_COOLDOWN_MS = 60 * 60 * 1000;

function buildDirCooldownKey(symbol: string, timeframe: string, direction: string): string {
  return `${String(symbol || '').toUpperCase()}_${String(timeframe || '15m').toLowerCase()}_${String(direction || '').toUpperCase()}`;
}

let cachedScannerSupabase: SupabaseClient | null | undefined = undefined;
function getScannerSupabase(): SupabaseClient | null {
  if (cachedScannerSupabase !== undefined) return cachedScannerSupabase;
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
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

const FIREBASE_PROJECT_ID = 'acsb-crypto-bot';
const STATE_FILE_PATH = path.resolve(process.cwd(), 'data', 'forward-test-state.json');
const SIGNALS_STATE_FILE_PATH = path.resolve(process.cwd(), 'data', 'signals-state.json');
const PAPER_NOTIONAL_USD = 100;
const UNIVERSE_REFRESH_MS = 6 * 3_600_000;
const MIN_DISCOVERY_VOLUME_USD = 15_000_000;
const MAX_DISCOVERY_PAIRS = 70;
const BATCH_CONCURRENCY = 5;
const BATCH_DELAY_MS = 120;
const DEFAULT_PYTHON_FASTAPI_URL = 'https://acsb-crypto-signal-bot.onrender.com';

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
  grossPnlPct: number;
  netPnlPct: number;
  netPnlUsd: number;
  openedAt: number;
  closedAt: number | null;
  updatedAt: number;
  telegramMessageId?: number | null;
  originalStopLoss?: number;
  breakevenActive?: boolean;
  newAlertSent?: boolean;
  tp1AlertSent?: boolean;
  tp2AlertSent?: boolean;
  beAlertSent?: boolean;
  slAlertSent?: boolean;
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
    mode: 'PYTHON_HYBRID_WITH_TS_BACKUP';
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
  return parseBoolEnv(process.env.ENABLE_EMBEDDED_SCANNER, true);
}

function resolvePythonUrl(): string {
  const raw = (process.env.PYTHON_FASTAPI_URL || '').trim();
  if (!raw || raw.includes('[') || raw.includes(']') || raw.includes('PYTHON_FASTAPI_URL=')) {
    return DEFAULT_PYTHON_FASTAPI_URL;
  }
  return raw.replace(/\/+$/, '');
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
  let realized = 0;
  let remainingWeight = 1.0;

  if (trade.tp1Hit) {
    realized += pctMove(trade.direction, trade.entryPrice, trade.tp1) * 0.33;
    remainingWeight -= 0.33;
  }
  if (trade.tp2Hit) {
    realized += pctMove(trade.direction, trade.entryPrice, trade.tp2) * 0.33;
    remainingWeight -= 0.33;
  }
  if (trade.tp3Hit) {
    realized += pctMove(trade.direction, trade.entryPrice, trade.tp3) * 0.34;
    remainingWeight = 0;
  } else if (trade.slHit) {
    realized += pctMove(trade.direction, trade.entryPrice, trade.stopLoss) * remainingWeight;
    remainingWeight = 0;
  } else if (remainingWeight > 0 && currentPrice > 0) {
    realized += pctMove(trade.direction, trade.entryPrice, currentPrice) * remainingWeight;
  }

  return Number(realized.toFixed(4));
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
      coinCooldownMs: Math.max(60_000, Number(process.env.COIN_COOLDOWN_HOURS || 3) * 3_600_000),
      maxActiveSignals: Math.max(1, Math.min(50, Number(process.env.MAX_ACTIVE_SIGNALS || process.env.MAX_ACTIVE_TRADES || 50))),
      minConfluenceScore: Math.max(40, Math.min(99, Number(process.env.MIN_CONFLUENCE_SCORE || 62))),
      minRiskReward: Math.max(1.1, Math.min(6.0, Number(process.env.MIN_RISK_REWARD || 1.6))),
      minAdx: Math.max(8, Math.min(45, Number(process.env.MIN_ADX || 18))),
      volumeSpikeMultiplier: Math.max(0.5, Math.min(5.0, Number(process.env.VOLUME_SPIKE_MULTIPLIER || 1.15))),
      htfAlignmentMode,
      heartbeatIntervalMs: Math.max(300_000, Number(process.env.HEARTBEAT_INTERVAL_HOURS || 6) * 3_600_000),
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
        mode: 'PYTHON_HYBRID_WITH_TS_BACKUP',
        pythonUrl: resolvePythonUrl(),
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
      this.db = getFirestore(app);
      console.log('[ScannerService] Firestore connected for Forward-Test persistence.');
    } catch (err: any) {
      console.warn('[ScannerService] Firestore unavailable, using local JSON fallback:', err?.message || err);
      this.db = null;
    }
  }

  private applyPersistedConfigOverrides(saved?: PersistedScannerOverrides): void {
    if (!saved) return;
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
      this.config.coinCooldownMs = Math.max(60_000, Math.min(48 * 3_600_000, Number(saved.coinCooldownHours) * 3_600_000));
    }
    if (Number.isFinite(saved.maxActiveSignals)) {
      this.config.maxActiveSignals = Math.max(1, Math.min(50, Math.round(Number(saved.maxActiveSignals))));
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
      const loadedStats: Partial<ForwardTestPersistedState['stats']> = loaded.stats || {};
      const isLegacyAllError =
        loadedStats.lastErrorMessage === 'Failed to fetch live prices from all exchange mirrors';
      this.state = {
        activeTrades: Array.isArray(loaded.activeTrades) ? loaded.activeTrades : [],
        closedTrades: Array.isArray(loaded.closedTrades) ? loaded.closedTrades : [],
        cooldowns: loaded.cooldowns && typeof loaded.cooldowns === 'object' ? loaded.cooldowns : {},
        latestVerdicts: loaded.latestVerdicts && typeof loaded.latestVerdicts === 'object' ? loaded.latestVerdicts : {},
        savedConfig: loaded.savedConfig,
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
          telegramStatus: {
            ...this.createEmptyDiagnostics().telegramStatus,
            ...(loaded.latestDiagnostics.telegramStatus || {})
          }
        };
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

      const signalRecord = {
        id: trade.id,
        symbol: trade.symbol,
        pair: trade.pair,
        direction: trade.direction,
        leverageNum: 20,
        leverageLabel: 'Cross 20x',
        entryPrice: trade.entryPrice,
        entryRange: `${formatDynamicFixed(trade.entryLow)} - ${formatDynamicFixed(trade.entryHigh)}`,
        stopLossPrice: trade.stopLoss,
        stopLossFormatted: formatDynamicFixed(trade.stopLoss),
        stopLossDetail: `(-${((Math.abs(trade.entryPrice - trade.stopLoss) / Math.max(1e-9, trade.entryPrice)) * 100).toFixed(2)}%)`,
        targets: [
          {
            level: 1,
            label: 'TP1',
            price: trade.tp1,
            priceFormatted: formatDynamicFixed(trade.tp1),
            expectedRoiPct: Number((pctMove(trade.direction, trade.entryPrice, trade.tp1) * 20).toFixed(2)),
            hit: false
          },
          {
            level: 2,
            label: 'TP2',
            price: trade.tp2,
            priceFormatted: formatDynamicFixed(trade.tp2),
            expectedRoiPct: Number((pctMove(trade.direction, trade.entryPrice, trade.tp2) * 20).toFixed(2)),
            hit: false
          },
          {
            level: 3,
            label: 'TP3',
            price: trade.tp3,
            priceFormatted: formatDynamicFixed(trade.tp3),
            expectedRoiPct: Number((pctMove(trade.direction, trade.entryPrice, trade.tp3) * 20).toFixed(2)),
            hit: false
          }
        ],
        margin: 100,
        marginLabel: '$100 Margin',
        positionSizeLabel: '$2,000 Notional',
        riskReward: `1:${trade.rrRatio.toFixed(2)}`,
        score: trade.confluenceScore,
        analysisSentiment: trade.direction === 'LONG' ? 'Bullish' : 'Bearish',
        reasonBreakdown: trade.reasoning,
        exchange: 'Binance Futures',
        timeframe: trade.timeframe,
        createdAtMs: trade.openedAt,
        trackingStartedAtMs: trade.openedAt,
        highestPriceSinceSignal: trade.entryPrice,
        lowestPriceSinceSignal: trade.entryPrice,
        status: 'ACTIVE',
        entryHit: true,
        entryHitAtMs: trade.openedAt,
        highestTpHit: 0,
        stoppedOut: false,
        anchoredToLive: true,
        source: 'GITHUB_BOT',
        telegramMessageId: trade.telegramMessageId ?? null,
        breakevenActive: Boolean(trade.breakevenActive),
        newAlertSent: Boolean(trade.newAlertSent),
        tp1AlertSent: Boolean(trade.tp1AlertSent),
        tp2AlertSent: Boolean(trade.tp2AlertSent),
        beAlertSent: Boolean(trade.beAlertSent),
        slAlertSent: Boolean(trade.slAlertSent),
        entryTelegramSent: Boolean(trade.newAlertSent),
        slTelegramSent: Boolean(trade.slAlertSent)
      };

      // Append-only: never truncate historical activeSignals
      existingJson.activeSignals = [signalRecord, ...activeList];
      existingJson.lastRunAt = new Date().toISOString();
      await fs.mkdir(path.dirname(SIGNALS_STATE_FILE_PATH), { recursive: true });
      await fs.writeFile(SIGNALS_STATE_FILE_PATH, JSON.stringify(existingJson, null, 2), 'utf8');
      await appendPermanentSignal(signalRecord, 'SCANNER_SIGNAL_GENERATED');
      await appendPermanentTrade({ ...signalRecord, isClosedHistory: false }, 'SCANNER_TRADE_OPENED');

      // Mirror to Supabase public.signals_history so Portfolio Today's Pending matches Telegram
      const sb = getScannerSupabase();
      if (sb) {
        const direction = trade.direction === 'SHORT' ? 'SHORT' : 'LONG';
        const row = {
          id: String(trade.id),
          symbol: String(trade.symbol || '').toUpperCase(),
          timeframe: String(trade.timeframe || '15m'),
          direction,
          status: trade.slHit ? 'SL HIT' : trade.tp2Hit ? 'TP2 HIT' : trade.tp1Hit ? 'TP1 HIT' : 'ACTIVE',
          date_key: getDateKeyDhaka(trade.openedAt),
          entry_price: Number(trade.entryPrice || 0),
          sl_price: Number(trade.stopLoss || 0),
          tp1_price: Number(trade.tp1 || 0) || null,
          tp2_price: Number(trade.tp2 || 0) || null,
          tp3_price: Number(trade.tp3 || 0) || null,
          leverage: Number(signalRecord.leverageNum || 20),
          roi_pct: Number(trade.netPnlPct || 0),
          mae_pct: 0,
          mfe_pct: 0,
          score: Number(Number(trade.confluenceScore || 0).toFixed(2)),
          archived: Boolean(trade.closedAt || trade.slHit),
          raw_data: {
            pair: trade.pair,
            entryRange: `$${trade.entryPrice}`,
            live_price: trade.lastPrice || trade.entryPrice,
            targets: signalRecord.targets,
            highestTpHit: trade.tp3Hit ? 3 : trade.tp2Hit ? 2 : trade.tp1Hit ? 1 : 0,
            sl_hit: Boolean(trade.slHit),
            riskReward: signalRecord.riskReward,
            telegramMessageId: trade.telegramMessageId ?? null,
            newAlertSent: Boolean(trade.newAlertSent),
            source: 'SCANNER_SERVICE'
          },
          created_at: new Date(trade.openedAt).toISOString(),
          updated_at: new Date(trade.updatedAt || Date.now()).toISOString()
        };
        const { error } = await sb.from(TABLE_SIGNALS_HISTORY).upsert(row, { onConflict: 'id' });
        if (error) {
          console.warn(`[ScannerService] Supabase upsert error (${row.id}):`, error.message);
        }
      }
    } catch (err: any) {
      console.warn('[ScannerService] Failed syncing signal to signals-state.json:', err?.message || err);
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

  private async evaluatePythonHybridOptional(params: {
    symbol: string;
    timeframe: EntryTimeframe;
    candlesPrimary: QuantCandleBar[];
    candles1h: QuantCandleBar[];
    candles4h: QuantCandleBar[];
    btcPrimary: QuantCandleBar[];
  }): Promise<void> {
    const pyUrl = resolvePythonUrl();
    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12_000);
    try {
      const res = await fetch(`${pyUrl}/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: params.symbol,
          timeframe: params.timeframe,
          candles_primary: params.candlesPrimary.slice(-220),
          candles_1h: params.candles1h.slice(-160),
          candles_4h: params.candles4h.slice(-120),
          btc_candles_primary: params.btcPrimary.slice(-220)
        }),
        signal: ctrl.signal
      });
      const latency = Date.now() - started;
      if (res.ok) {
        this.diagnostics.quantEngine = {
          mode: 'PYTHON_HYBRID_WITH_TS_BACKUP',
          pythonUrl: pyUrl,
          lastPythonOk: true,
          lastPythonError: null,
          lastLatencyMs: latency
        };
      } else {
        const txt = await res.text().catch(() => '');
        this.diagnostics.quantEngine = {
          mode: 'PYTHON_HYBRID_WITH_TS_BACKUP',
          pythonUrl: pyUrl,
          lastPythonOk: false,
          lastPythonError: `HTTP ${res.status}${txt ? `: ${txt.slice(0, 120)}` : ''}`,
          lastLatencyMs: latency
        };
      }
    } catch (err: any) {
      this.diagnostics.quantEngine = {
        mode: 'PYTHON_HYBRID_WITH_TS_BACKUP',
        pythonUrl: pyUrl,
        lastPythonOk: false,
        lastPythonError: err?.name === 'AbortError' ? 'Timeout (12s Cold-Start -> TS Backup Active)' : err?.message || 'Unreachable (TS Backup Active)',
        lastLatencyMs: Date.now() - started
      };
    } finally {
      clearTimeout(timer);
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
      disable_notification: true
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
            disable_notification: true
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
            disable_notification: true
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

  private async emitTelegramSignal(trade: ForwardTestTrade): Promise<void> {
    if (trade.newAlertSent) return;
    const levNum = 20;
    const movePct = (target: number) =>
      ((trade.direction === 'LONG' ? target - trade.entryPrice : trade.entryPrice - target) /
        Math.max(1e-9, trade.entryPrice)) *
      100 *
      levNum;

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
        { level: 1, price: trade.tp1, priceFormatted: formatPrice(trade.tp1), expectedRoiPct: movePct(trade.tp1) },
        { level: 2, price: trade.tp2, priceFormatted: formatPrice(trade.tp2), expectedRoiPct: movePct(trade.tp2) },
        { level: 3, price: trade.tp3, priceFormatted: formatPrice(trade.tp3), expectedRoiPct: movePct(trade.tp3) }
      ],
      score: trade.confluenceScore,
      riskReward: `1:${trade.rrRatio.toFixed(2)}`,
      analysisSentiment: trade.direction === 'LONG' ? 'Bullish' : 'Bearish',
      reasonBreakdown: trade.reasoning,
      extraLines: trade.alignedIndicators.length > 0
        ? [`<b>Key Aligned Indicators:</b>`, ...trade.alignedIndicators.map((ind) => `• ${escapeHtml(ind)}`)]
        : []
    });

    const res = await this.sendTelegram(msg.html, {
      adminOnly: false,
      silent: false,
      reply_markup: msg.reply_markup
    });
    if (res.ok) {
      trade.newAlertSent = true;
      trade.telegramMessageId = res.messageId;
    }
  }

  private async emitTelegramTradeUpdate(
    trade: ForwardTestTrade,
    event: 'TP1_HIT' | 'TP2_HIT' | 'TP3_HIT' | 'BE_ACTIVATED' | 'SL_HIT'
  ): Promise<void> {
    if (event === 'TP1_HIT' && trade.tp1AlertSent) return;
    if (event === 'TP2_HIT' && trade.tp2AlertSent) return;
    if (event === 'BE_ACTIVATED' && trade.beAlertSent) return;
    if (event === 'SL_HIT' && trade.slAlertSent) return;

    const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
    const levNum = 20;
    const eventType =
      event === 'BE_ACTIVATED'
        ? 'BE'
        : event === 'SL_HIT'
        ? 'SL'
        : event === 'TP2_HIT'
        ? 'TP2'
        : event === 'TP3_HIT'
        ? 'TP3'
        : 'TP1';
    const targetLevel = event === 'TP3_HIT' ? 3 : event === 'TP2_HIT' ? 2 : 1;
    const eventPrice =
      event === 'TP3_HIT'
        ? trade.tp3
        : event === 'TP2_HIT'
        ? trade.tp2
        : event === 'TP1_HIT'
        ? trade.tp1
        : event === 'BE_ACTIVATED'
        ? trade.entryPrice
        : trade.stopLoss;
    const roiPct =
      event === 'BE_ACTIVATED'
        ? 0
        : ((trade.direction === 'LONG' ? eventPrice - trade.entryPrice : trade.entryPrice - eventPrice) /
            Math.max(1e-9, trade.entryPrice)) *
          100 *
          levNum;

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
      breakevenActive: Boolean(trade.breakevenActive),
      roiPct,
      periodText: formatDuration((trade.closedAt || Date.now()) - trade.openedAt),
      chatId,
      telegramMessageId: trade.telegramMessageId,
      tab: event === 'SL_HIT' || event === 'TP3_HIT' ? 'portfolio' : 'signals'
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
      if (event === 'TP2_HIT') trade.tp2AlertSent = true;
      if (event === 'BE_ACTIVATED') trade.beAlertSent = true;
      if (event === 'SL_HIT') trade.slAlertSent = true;
    }
  }

  private async maybeSendHeartbeat(force = false): Promise<void> {
    const now = Date.now();
    const last = this.state.stats.lastHeartbeatAt || 0;
    if (!force && last > 0 && now - last < this.config.heartbeatIntervalMs) {
      return;
    }

    const perf = this.getPerformanceSummary();
    const activeCooldownCount = this.pruneAndCountCooldowns(now);

    const html = [
      `💓 <b>ACSB 24/7 Scanner Heartbeat (6H Report)</b>`,
      `• <b>Uptime:</b> ${formatDuration(now - this.startedAtMs)}`,
      `• <b>Pairs Scanned (Total / Universe):</b> ${this.state.stats.totalPairsScanned.toLocaleString()} / ${this.config.symbols.length}`,
      `• <b>Signals Generated:</b> ${this.state.stats.totalSignalsGenerated}`,
      `• <b>Active Trades / Cap:</b> ${this.state.activeTrades.length} / ${this.config.maxActiveSignals}`,
      `• <b>Active Cooldowns:</b> ${activeCooldownCount} pairs`,
      `• <b>Error Count:</b> ${this.state.stats.errorCount}`,
      `• <b>Forward-Test Win Rate:</b> ${perf.winRatePct.toFixed(1)}% (${perf.wins}W/${perf.losses}L) · <b>PF:</b> ${perf.profitFactor.toFixed(2)}`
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
    return Object.keys(next).length;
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
      const slTriggered = isLong ? px <= trade.stopLoss : px >= trade.stopLoss;

      if (slTriggered && !trade.slHit) {
        trade.slHit = true;
        trade.slHitAt = now;
        trade.status = 'SL_HIT';
        trade.closedAt = now;
        trade.grossPnlPct = computeForwardTradeGrossPct(trade, px);
        trade.netPnlPct = Number((trade.grossPnlPct - trade.feePct).toFixed(4));
        trade.netPnlUsd = Number(((PAPER_NOTIONAL_USD * trade.netPnlPct) / 100).toFixed(2));
        newlyClosed.push(trade);
        mutated = true;
        await this.emitTelegramTradeUpdate(trade, 'SL_HIT');
        void this.triggerPostMortemCalibrationOnClose(trade);
        continue;
      }

      if (!trade.tp1Hit && (isLong ? px >= trade.tp1 : px <= trade.tp1)) {
        trade.tp1Hit = true;
        trade.tp1HitAt = now;
        trade.status = 'TP1_HIT';
        let movedToBe = false;
        if (isLong && trade.stopLoss < trade.entryPrice) {
          trade.originalStopLoss = trade.originalStopLoss ?? trade.stopLoss;
          trade.stopLoss = trade.entryPrice;
          trade.breakevenActive = true;
          movedToBe = true;
        } else if (!isLong && trade.stopLoss > trade.entryPrice) {
          trade.originalStopLoss = trade.originalStopLoss ?? trade.stopLoss;
          trade.stopLoss = trade.entryPrice;
          trade.breakevenActive = true;
          movedToBe = true;
        }
        mutated = true;
        await this.emitTelegramTradeUpdate(trade, 'TP1_HIT');
        if (movedToBe) {
          await this.emitTelegramTradeUpdate(trade, 'BE_ACTIVATED');
        }
      }

      if (!trade.tp2Hit && (isLong ? px >= trade.tp2 : px <= trade.tp2)) {
        trade.tp2Hit = true;
        trade.tp2HitAt = now;
        trade.status = 'TP2_HIT';
        mutated = true;
        await this.emitTelegramTradeUpdate(trade, 'TP2_HIT');
      }

      if (!trade.tp3Hit && (isLong ? px >= trade.tp3 : px <= trade.tp3)) {
        trade.tp3Hit = true;
        trade.tp3HitAt = now;
        trade.status = 'TP3_HIT';
        trade.closedAt = now;
        trade.grossPnlPct = computeForwardTradeGrossPct(trade, px);
        trade.netPnlPct = Number((trade.grossPnlPct - trade.feePct).toFixed(4));
        trade.netPnlUsd = Number(((PAPER_NOTIONAL_USD * trade.netPnlPct) / 100).toFixed(2));
        newlyClosed.push(trade);
        mutated = true;
        await this.emitTelegramTradeUpdate(trade, 'TP3_HIT');
        void this.triggerPostMortemCalibrationOnClose(trade);
        continue;
      }

      trade.grossPnlPct = computeForwardTradeGrossPct(trade, px);
      trade.netPnlPct = Number((trade.grossPnlPct - trade.feePct).toFixed(4));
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

      const activeSymbols = new Set(this.state.activeTrades.map((t) => t.symbol));
      const candidateResults: StrategyEvaluationResult[] = [];
      let topPairForHybridCheck: {
        symbol: string;
        candlesPrimary: QuantCandleBar[];
        candles1h: QuantCandleBar[];
        candles4h: QuantCandleBar[];
      } | null = null;

      // Chunked concurrency (5 pairs per batch with inter-batch cooldown) to avoid exchange 429s
      for (let idx = 0; idx < universe.length; idx += BATCH_CONCURRENCY) {
        const batch = universe.slice(idx, idx + BATCH_CONCURRENCY);
        const batchResults = await Promise.all(
          batch.map(async (symbol) => {
            try {
              const [pRes, h1Res, h4Res] = await Promise.all([
                this.exchange.fetchKlinesWithDiagnostics(symbol, this.config.entryTimeframe, 220),
                this.exchange.fetchKlinesWithDiagnostics(symbol, '1h', 220),
                this.exchange.fetchKlinesWithDiagnostics(symbol, '4h', 220)
              ]);

              if (pRes.candles.length < 60 || h1Res.candles.length < 60 || h4Res.candles.length < 60) {
                const reason =
                  pRes.error ||
                  h1Res.error ||
                  h4Res.error ||
                  `Incomplete bars (${this.config.entryTimeframe}:${pRes.candles.length}, 1h:${h1Res.candles.length}, 4h:${h4Res.candles.length})`;
                return { symbol, ok: false as const, error: reason };
              }

              const evalResult = evaluateMultiConfluenceSignal({
                symbol,
                candlesPrimary: pRes.candles,
                candles1h: h1Res.candles,
                candles4h: h4Res.candles,
                livePrice: livePrices[symbol],
                config: {
                  entryTimeframe: this.config.entryTimeframe,
                  minConfluenceScore: this.config.minConfluenceScore,
                  minRiskReward: this.config.minRiskReward,
                  minAdx: this.config.minAdx,
                  volumeSpikeMultiplier: this.config.volumeSpikeMultiplier,
                  htfAlignmentMode: this.config.htfAlignmentMode
                }
              });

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
          const cooldownExpires = this.state.cooldowns[item.symbol] || 0;
          const cooldownRemainingMs = Math.max(0, cooldownExpires - Date.now());
          const alreadyActive = activeSymbols.has(item.symbol);

          if (!topPairForHybridCheck && item.symbol === 'BTCUSDT') {
            topPairForHybridCheck = {
              symbol: item.symbol,
              candlesPrimary: item.candlesPrimary,
              candles1h: item.candles1h,
              candles4h: item.candles4h
            };
          }

          let statusLabel = 'SCANNING';
          if (alreadyActive) {
            statusLabel = 'ACTIVE TRADE';
          } else if (cooldownRemainingMs > 0) {
            statusLabel = `COOLDOWN (${Math.ceil(cooldownRemainingMs / 60_000)}m)`;
          } else if (evalResult.passed) {
            statusLabel = `SIGNAL READY (${evalResult.direction})`;
          } else if (evalResult.rejectionStage === 'OPPOSING_INDICATORS') {
            statusLabel = 'OPPOSING VETO (4+)';
          } else if (evalResult.rejectionStage === 'ADX_LOW') {
            statusLabel = `ADX ${evalResult.adx14.toFixed(1)} < ${this.config.minAdx}`;
          } else if (evalResult.rejectionStage === 'HTF_MISALIGNED') {
            statusLabel = 'HTF MISALIGNED';
          } else if (evalResult.rejectionStage === 'VOLUME_VWAP') {
            statusLabel = `VOL ${evalResult.volumeRatio.toFixed(2)}x LOW`;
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
            passed: evalResult.passed,
            cooldownRemainingMs,
            statusLabel,
            blockReasons: evalResult.blockReasons,
            missingCriteria: evalResult.missingCriteria,
            evaluatedAt: evalResult.evaluatedAt
          };

          if (evalResult.passed) {
            if (alreadyActive || cooldownRemainingMs > 0) {
              rejectedCooldown += 1;
            } else {
              candidateResults.push(evalResult);
              topPairForHybridCheck = {
                symbol: item.symbol,
                candlesPrimary: item.candlesPrimary,
                candles1h: item.candles1h,
                candles4h: item.candles4h
              };
            }
          } else {
            if (evalResult.rejectionStage === 'HTF_MISALIGNED') rejectedHtf += 1;
            else if (evalResult.rejectionStage === 'ADX_LOW') rejectedAdx += 1;
            else if (evalResult.rejectionStage === 'VOLUME_VWAP') rejectedVolumeVwap += 1;
            else if (evalResult.rejectionStage === 'RR_LOW') rejectedRr += 1;
            else rejectedConfluence += 1;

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

      // Non-blocking Python FastAPI hybrid verification (never drops scan cycle on cold start/timeout)
      if (topPairForHybridCheck) {
        await this.evaluatePythonHybridOptional({
          symbol: topPairForHybridCheck.symbol,
          timeframe: this.config.entryTimeframe,
          candlesPrimary: topPairForHybridCheck.candlesPrimary,
          candles1h: topPairForHybridCheck.candles1h,
          candles4h: topPairForHybridCheck.candles4h,
          btcPrimary: topPairForHybridCheck.candlesPrimary
        });
      }

      // Rank qualifying setups highest Confluence Score first and enforce maxActiveSignals at-risk cap
      candidateResults.sort((a, b) => b.confluenceScore - a.confluenceScore);
      const hardOpenCap = Math.max(50, this.config.maxActiveSignals);

      for (const setup of candidateResults) {
        const atRiskOpen = this.state.activeTrades.filter((t) => !t.tp1Hit).length;
        if (atRiskOpen >= this.config.maxActiveSignals || this.state.activeTrades.length >= hardOpenCap) {
          rejectedMaxActiveCap += 1;
          continue;
        }
        if (!setup.direction) continue;

        const now = Date.now();
        const dirCooldownKey = buildDirCooldownKey(setup.symbol, setup.timeframe, setup.direction);
        const dirCooldownExpires = this.state.cooldowns[dirCooldownKey] || 0;
        const alreadyActiveSameSymbol = this.state.activeTrades.some(
          (t) => t.symbol === setup.symbol && (t.timeframe === setup.timeframe || !t.closedAt)
        );
        if (alreadyActiveSameSymbol || dirCooldownExpires > now) {
          rejectedCooldown += 1;
          continue;
        }

        const effectiveCooldownMs = Math.max(MIN_DEDUP_COOLDOWN_MS, this.config.coinCooldownMs);
        const sb = getScannerSupabase();
        if (sb) {
          const cutoffIso = new Date(now - effectiveCooldownMs).toISOString();
          const { data: recentDup } = await sb
            .from(TABLE_SIGNALS_HISTORY)
            .select('id')
            .eq('symbol', setup.symbol)
            .eq('timeframe', setup.timeframe)
            .eq('direction', setup.direction)
            .gte('created_at', cutoffIso)
            .limit(1);
          if (Array.isArray(recentDup) && recentDup.length > 0) {
            rejectedCooldown += 1;
            this.state.cooldowns[dirCooldownKey] = now + effectiveCooldownMs;
            continue;
          }
        }

        const feePct = this.config.roundTripFeePct;
        const trade: ForwardTestTrade = {
          id: `ft-${setup.symbol.toLowerCase()}-${now}`,
          symbol: setup.symbol,
          pair: setup.pair,
          direction: setup.direction,
          timeframe: setup.timeframe,
          confluenceScore: setup.confluenceScore,
          pillars: setup.pillars,
          alignedIndicators: setup.alignedIndicators,
          reasoning: setup.reasoningSummary,
          entryPrice: setup.entryPrice,
          entryLow: setup.entryLow,
          entryHigh: setup.entryHigh,
          stopLoss: setup.stopLoss,
          tp1: setup.tp1,
          tp2: setup.tp2,
          tp3: setup.tp3,
          rrRatio: setup.rrRatio,
          rrTp3Ratio: setup.rrTp3Ratio,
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
          feePct,
          grossPnlPct: 0,
          netPnlPct: Number((-feePct).toFixed(4)),
          netPnlUsd: Number(((-PAPER_NOTIONAL_USD * feePct) / 100).toFixed(2)),
          openedAt: now,
          closedAt: null,
          updatedAt: now
        };

        this.state.activeTrades.unshift(trade);
        this.state.cooldowns[setup.symbol] = now + effectiveCooldownMs;
        this.state.cooldowns[dirCooldownKey] = now + effectiveCooldownMs;
        this.state.stats.totalSignalsGenerated += 1;
        emittedCount += 1;

        if (this.state.latestVerdicts[setup.symbol]) {
          this.state.latestVerdicts[setup.symbol].statusLabel = 'ACTIVE TRADE';
          this.state.latestVerdicts[setup.symbol].cooldownRemainingMs = effectiveCooldownMs;
        }

        await this.syncEmittedSignalToSignalsState(trade);
        await this.emitTelegramSignal(trade);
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
        passedCandidates: candidateResults.length,
        totalSignalsEmitted: emittedCount,
        cumulativeSignalsEmitted: this.state.stats.totalSignalsGenerated,
        topNearMisses
      };

      const atRiskAfter = this.state.activeTrades.filter((t) => !t.tp1Hit).length;
      const skippedTag = pairsFetchFailed > 0 ? ` Skipped=${pairsFetchFailed}` : '';
      const capTag =
        rejectedMaxActiveCap > 0
          ? ` HoldingCap=${rejectedMaxActiveCap} (AtRisk ${atRiskAfter}/${this.config.maxActiveSignals})`
          : '';
      console.log(
        `[ScannerCycle #${cycleNumber}] Completed in ${(durationMs / 1000).toFixed(1)}s | Fetched=${pairsFetchedOk}/${universe.length}${skippedTag} | Gate[HTF=${rejectedHtf}, ADX=${rejectedAdx}, Vol=${rejectedVolumeVwap}, Score=${rejectedConfluence}, RR=${rejectedRr}, CD=${rejectedCooldown}] | Qualified=${candidateResults.length}${capTag} | Emitted=${emittedCount}`
      );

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

  public async updateConfigAsync(partial: PersistedScannerOverrides): Promise<ScannerConfigState> {
    await this.ensureInitialized();
    const updated = this.updateConfig(partial);
    if (partial.scanSymbolsMode === 'ALL') {
      await this.refreshUniverseIfNeeded(true);
    }
    this.state.savedConfig = {
      ...(this.state.savedConfig || {}),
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
      this.config.coinCooldownMs = Math.max(60_000, Math.min(48 * 3_600_000, Number(partial.coinCooldownHours) * 3_600_000));
    }
    if (Number.isFinite(partial.maxActiveSignals)) {
      this.config.maxActiveSignals = Math.max(1, Math.min(50, Math.round(Number(partial.maxActiveSignals))));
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
    trade.netPnlPct = Number((trade.grossPnlPct - trade.feePct).toFixed(4));
    trade.netPnlUsd = Number(((PAPER_NOTIONAL_USD * trade.netPnlPct) / 100).toFixed(2));
    if (trade.status === 'ACTIVE') {
      trade.status = trade.netPnlPct >= 0 ? 'TP1_HIT' : 'SL_HIT';
    }
    // Append-only: never truncate historical closedTrades
    this.state.closedTrades = [trade, ...this.state.closedTrades];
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
      const isWin = trade.netPnlPct > 0;
      if (isWin) {
        wins += 1;
        grossProfitPct += trade.netPnlPct;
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
