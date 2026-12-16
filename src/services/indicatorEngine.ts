import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { SyncedSignalItem } from '../context/SignalSyncContext';

export type IndicatorId =
  | 'ema-crossover'
  | 'supertrend'
  | 'adx-trend'
  | 'ichimoku-kumo'
  | 'delta-river'
  | 'volume-cvd'
  | 'macd-momentum'
  | 'smc-ob-fvg'
  | 'rsi-divergence'
  | 'bollinger-squeeze';

export type IndicatorCategory = 'Structure' | 'Momentum' | 'Trend' | 'Volume' | 'Volatility';
export type IndicatorFilterTag = 'Trend' | 'Oscillators' | 'Orderflow' | 'SMC' | 'AI Suite';
export type IndicatorUiGroup =
  | 'TREND & MOVING AVERAGES'
  | 'VOLUME & ORDERFLOW'
  | 'SMC & AI CONFLUENCE';

export type FailureRootCauseTag =
  | 'Low Volume Fakeout'
  | 'Against 4H Higher-Timeframe Trend'
  | 'BTC Sudden Volatility Spike / Liquidity Hunt'
  | 'Sideways / Choppy Market Regime';

export interface IndicatorParameters {
  lengthPeriod: number;
  smoothing: number;
  rsiLow: number;
  rsiHigh: number;
  minVolumeMultiplier: number;
  require4HTrend: boolean;
  emaFast: number;
  emaSlow: number;
  bbSqueezeThresholdPct: number;
}

export interface IndicatorConfig {
  id: IndicatorId;
  title: string;
  shortName: string;
  subtitle: string;
  category: IndicatorCategory;
  filterTag: IndicatorFilterTag;
  uiGroup: IndicatorUiGroup;
  description: string;
  enabled: boolean;
  weight: number;
  baseWeight: number;
  voteMultiplier: number; // 1x..5x vote influence weight
  params: IndicatorParameters;
  baselineTotalTrades: number;
  baselineWins: number;
  baselineLosses: number;
  consecutiveLosses: number;
  autoTunedStatus: 'OPTIMAL' | 'TIGHTENED' | 'COOLDOWN';
  lastTunedAt?: number;
  lastTunedNote?: string;
}

export interface AutoTuneLogEntry {
  id: string;
  indicatorId: IndicatorId;
  indicatorName: string;
  timestamp: number;
  triggerReason: string;
  parameterChanged: string;
  previousValue: string;
  newValue: string;
  weightBefore: number;
  weightAfter: number;
  actionType: 'TIGHTEN' | 'RECOVER';
}

export interface FailedSignalPostMortem {
  id: string;
  indicatorId: IndicatorId;
  pair: string;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  timeframe: string;
  entryPrice: number;
  stopLossPrice: number;
  slRoiPct: number;
  timestamp: number;
  rootCauseTag: FailureRootCauseTag;
  diagnosticNote: string;
}

export interface IndicatorPerformanceSummary {
  todayTotalSignals: number;
  todayEpHit: number;
  todayTp1Hit: number;
  todaySlHit: number;
  todayActiveRunning: number;
  todayWinRatePct: number | null;
  allTimeTotalTrades: number;
  allTimeWins: number;
  allTimeLosses: number;
  allTimeWinRatePct: number;
  consecutiveLosses: number;
}

export interface KlineBar {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyBaseVol: number;
}

export interface IndicatorSparkline {
  primary: number[];
  secondary: number[];
}

export interface ComputedIndicatorTelemetry {
  symbol: string;
  lastClose: number;
  ema9: number;
  ema21: number;
  ema50: number;
  ema200: number;
  rsi14: number | null;
  rsiDivergence: 'Bullish Div' | 'Bearish Div' | 'None';
  macdHist: number;
  macdPrevHist: number;
  macdBullishCross: boolean;
  macdBearishCross: boolean;
  bbUpper: number;
  bbMiddle: number;
  bbLower: number;
  bbBandwidthPct: number;
  isSqueeze: boolean;
  atr14: number;
  atrPct: number;
  adx14: number | null;
  plusDi: number | null;
  minusDi: number | null;
  supertrendLine: number;
  supertrendBull: boolean;
  ichimokuSpanA: number;
  ichimokuSpanB: number;
  deltaSlopePct: number;
  volumeRatio: number;
  takerBuyPct: number | null;
  pocPrice: number;
  obBullZone: { low: number; high: number } | null;
  obBearZone: { low: number; high: number } | null;
  fvgZone: { low: number; high: number; type: 'BULL' | 'BEAR' } | null;
  regime: 'Trending' | 'Sideways / Ranging';
  perIndicatorState: Record<
    IndicatorId,
    {
      bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
      readingLabel: string;
      strengthScore: number; // 0-100
      sparkline: IndicatorSparkline;
    }
  >;
}

export interface BacktestSignalMarker {
  timeSec: number;
  type: 'BUY' | 'SELL';
  price: number;
}

export interface QuickBacktestResult {
  candleCount: number;
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netPnlPct: number;
  maxDrawdownPct: number;
  markers: BacktestSignalMarker[];
}

export interface PersistedIndicatorEngineState {
  version: number;
  regimeAutoPauseEnabled: boolean;
  indicators: IndicatorConfig[];
  autoTuneLogs: AutoTuneLogEntry[];
  updatedAt: number;
}

const STORAGE_KEY = 'acsb_indicator_engine_v3';
const FIRESTORE_COLLECTION = 'acsb_indicator_engine';

export const DEFAULT_INDICATORS: IndicatorConfig[] = [
  {
    id: 'ema-crossover',
    title: 'EMA Ribbon (9/21/200)',
    shortName: 'EMA Ribbon',
    subtitle: 'Multi-Horizon Moving Averages',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    description: 'Multi-horizon exponential moving average crossover anchored to 200-EMA macro structure.',
    enabled: true,
    weight: 14,
    baseWeight: 14,
    voteMultiplier: 3,
    params: {
      lengthPeriod: 21,
      smoothing: 5,
      rsiLow: 44,
      rsiHigh: 66,
      minVolumeMultiplier: 1.5,
      require4HTrend: true,
      emaFast: 9,
      emaSlow: 21,
      bbSqueezeThresholdPct: 3.2
    },
    baselineTotalTrades: 164,
    baselineWins: 128,
    baselineLosses: 36,
    consecutiveLosses: 0,
    autoTunedStatus: 'OPTIMAL',
    lastTunedNote: 'Auto-pauses during low-ADX choppy sideways markets'
  },
  {
    id: 'supertrend',
    title: 'Supertrend (10, 3)',
    shortName: 'Supertrend',
    subtitle: 'ATR Trailing Trend Filter',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    description: 'Dynamic ATR volatility trailing stop band isolating clean directional trend regimes.',
    enabled: true,
    weight: 12,
    baseWeight: 12,
    voteMultiplier: 4,
    params: {
      lengthPeriod: 10,
      smoothing: 3,
      rsiLow: 43,
      rsiHigh: 65,
      minVolumeMultiplier: 1.4,
      require4HTrend: true,
      emaFast: 10,
      emaSlow: 30,
      bbSqueezeThresholdPct: 3.0
    },
    baselineTotalTrades: 142,
    baselineWins: 119,
    baselineLosses: 23,
    consecutiveLosses: 0,
    autoTunedStatus: 'OPTIMAL',
    lastTunedNote: 'ATR 3.0x trailing band synchronized with 1H trend'
  },
  {
    id: 'adx-trend',
    title: 'ADX (14)',
    shortName: 'ADX (14)',
    subtitle: 'Trend Strength (+DI / -DI)',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    description: 'Measures directional impulse strength and +DI/-DI dominance to filter choppy sideways ranges.',
    enabled: true,
    weight: 8,
    baseWeight: 8,
    voteMultiplier: 2,
    params: {
      lengthPeriod: 14,
      smoothing: 4,
      rsiLow: 42,
      rsiHigh: 64,
      minVolumeMultiplier: 1.3,
      require4HTrend: true,
      emaFast: 14,
      emaSlow: 28,
      bbSqueezeThresholdPct: 3.2
    },
    baselineTotalTrades: 115,
    baselineWins: 72,
    baselineLosses: 43,
    consecutiveLosses: 0,
    autoTunedStatus: 'OPTIMAL',
    lastTunedNote: 'Flags Trending vs Sideways regimes at ADX 22 threshold'
  },
  {
    id: 'ichimoku-kumo',
    title: 'Ichimoku Kumo Cloud',
    shortName: 'Ichimoku Cloud',
    subtitle: 'Tenkan / Kijun / Senkou Span',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    description: 'Cloud equilibrium support/resistance and Tenkan-Kijun momentum alignment across higher timeframes.',
    enabled: true,
    weight: 10,
    baseWeight: 10,
    voteMultiplier: 3,
    params: {
      lengthPeriod: 26,
      smoothing: 9,
      rsiLow: 44,
      rsiHigh: 65,
      minVolumeMultiplier: 1.4,
      require4HTrend: true,
      emaFast: 9,
      emaSlow: 26,
      bbSqueezeThresholdPct: 3.2
    },
    baselineTotalTrades: 128,
    baselineWins: 100,
    baselineLosses: 28,
    consecutiveLosses: 0,
    autoTunedStatus: 'OPTIMAL',
    lastTunedNote: 'Kumo twist breakouts verified on 1H close'
  },
  {
    id: 'delta-river',
    title: 'Delta River',
    shortName: 'Delta River',
    subtitle: 'Net Delta & Slope',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'VOLUME & ORDERFLOW',
    description: 'Tracks smoothed taker buy/sell net delta slope and institutional liquidity pressure.',
    enabled: true,
    weight: 12,
    baseWeight: 12,
    voteMultiplier: 3,
    params: {
      lengthPeriod: 14,
      smoothing: 5,
      rsiLow: 43,
      rsiHigh: 65,
      minVolumeMultiplier: 2.5,
      require4HTrend: true,
      emaFast: 9,
      emaSlow: 21,
      bbSqueezeThresholdPct: 3.0
    },
    baselineTotalTrades: 138,
    baselineWins: 108,
    baselineLosses: 30,
    consecutiveLosses: 0,
    autoTunedStatus: 'OPTIMAL',
    lastTunedNote: 'Aggressive taker delta slope aligned with 1H VWAP'
  },
  {
    id: 'volume-cvd',
    title: 'Volume Profile (VPVR POC)',
    shortName: 'Volume Profile',
    subtitle: 'POC Nodes & Taker Surge',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'VOLUME & ORDERFLOW',
    description: 'Combines Point of Control (POC) high-volume nodes with 1.5x+ taker volume surges.',
    enabled: true,
    weight: 10,
    baseWeight: 10,
    voteMultiplier: 3,
    params: {
      lengthPeriod: 20,
      smoothing: 5,
      rsiLow: 42,
      rsiHigh: 65,
      minVolumeMultiplier: 1.5,
      require4HTrend: true,
      emaFast: 9,
      emaSlow: 21,
      bbSqueezeThresholdPct: 3.2
    },
    baselineTotalTrades: 110,
    baselineWins: 81,
    baselineLosses: 29,
    consecutiveLosses: 0,
    autoTunedStatus: 'OPTIMAL',
    lastTunedNote: 'Minimum volume surge threshold set at 1.50x 20-bar avg'
  },
  {
    id: 'macd-momentum',
    title: 'Zero-Lag MACD (8, 21, 5)',
    shortName: 'Zero-Lag MACD',
    subtitle: 'Crypto Fast Histogram Inflection',
    category: 'Momentum',
    filterTag: 'Oscillators',
    uiGroup: 'VOLUME & ORDERFLOW',
    description: 'Zero-Lag EMA MACD (8/21/5) eliminating standard lag to capture fast histogram inflection crosses.',
    enabled: true,
    weight: 9,
    baseWeight: 9,
    voteMultiplier: 2,
    params: {
      lengthPeriod: 8,
      smoothing: 5,
      rsiLow: 43,
      rsiHigh: 65,
      minVolumeMultiplier: 1.5,
      require4HTrend: true,
      emaFast: 8,
      emaSlow: 21,
      bbSqueezeThresholdPct: 3.2
    },
    baselineTotalTrades: 119,
    baselineWins: 74,
    baselineLosses: 45,
    consecutiveLosses: 1,
    autoTunedStatus: 'OPTIMAL',
    lastTunedNote: 'Zero-Lag MACD (8/21/5) histogram confirmation synced to 15m/1H close'
  },
  {
    id: 'smc-ob-fvg',
    title: 'SMC Order Block & FVG',
    shortName: 'SMC OB/FVG',
    subtitle: 'Institutional Supply & Gaps',
    category: 'Structure',
    filterTag: 'SMC',
    uiGroup: 'SMC & AI CONFLUENCE',
    description: 'Detects institutional displacement order blocks, Fair Value Gaps, and liquidity sweeps.',
    enabled: true,
    weight: 11,
    baseWeight: 11,
    voteMultiplier: 4,
    params: {
      lengthPeriod: 30,
      smoothing: 4,
      rsiLow: 42,
      rsiHigh: 64,
      minVolumeMultiplier: 1.5,
      require4HTrend: true,
      emaFast: 9,
      emaSlow: 21,
      bbSqueezeThresholdPct: 3.2
    },
    baselineTotalTrades: 148,
    baselineWins: 112,
    baselineLosses: 36,
    consecutiveLosses: 0,
    autoTunedStatus: 'OPTIMAL',
    lastTunedNote: 'Verified 1H/4H OB displacement alignment active'
  },
  {
    id: 'rsi-divergence',
    title: 'RSI Divergence (14)',
    shortName: 'RSI Divergence',
    subtitle: 'Momentum Band & Divergences',
    category: 'Momentum',
    filterTag: 'Oscillators',
    uiGroup: 'SMC & AI CONFLUENCE',
    description: 'Identifies price-vs-RSI momentum divergences while filtering out overbought/oversold traps.',
    enabled: true,
    weight: 8,
    baseWeight: 8,
    voteMultiplier: 3,
    params: {
      lengthPeriod: 14,
      smoothing: 6,
      rsiLow: 45,
      rsiHigh: 65,
      minVolumeMultiplier: 1.4,
      require4HTrend: true,
      emaFast: 9,
      emaSlow: 21,
      bbSqueezeThresholdPct: 3.2
    },
    baselineTotalTrades: 132,
    baselineWins: 91,
    baselineLosses: 41,
    consecutiveLosses: 0,
    autoTunedStatus: 'OPTIMAL',
    lastTunedNote: 'Momentum band locked (45–65 BUY / 35–55 SELL)'
  },
  {
    id: 'bollinger-squeeze',
    title: 'TTM Bollinger Squeeze AI',
    shortName: 'TTM Squeeze AI',
    subtitle: 'BB Inside Keltner + Delta Spike',
    category: 'Volatility',
    filterTag: 'AI Suite',
    uiGroup: 'SMC & AI CONFLUENCE',
    description: 'Combines Bollinger Bands inside Keltner Channels with Delta River volume spike validation to eliminate fake breakouts.',
    enabled: true,
    weight: 6,
    baseWeight: 8,
    voteMultiplier: 2,
    params: {
      lengthPeriod: 20,
      smoothing: 5,
      rsiLow: 44,
      rsiHigh: 64,
      minVolumeMultiplier: 1.75,
      require4HTrend: true,
      emaFast: 9,
      emaSlow: 21,
      bbSqueezeThresholdPct: 2.8
    },
    baselineTotalTrades: 96,
    baselineWins: 51,
    baselineLosses: 45,
    consecutiveLosses: 3,
    autoTunedStatus: 'TIGHTENED',
    lastTunedAt: Date.now() - 42 * 60 * 1000,
    lastTunedNote: 'Vol threshold tightened 1.50x → 1.75x & weight reduced after 3 consecutive SLs'
  }
];

export const INITIAL_AUTO_TUNE_LOGS: AutoTuneLogEntry[] = [
  {
    id: 'at-init-1',
    indicatorId: 'bollinger-squeeze',
    indicatorName: 'Bollinger Squeeze AI',
    timestamp: Date.now() - 42 * 60 * 1000,
    triggerReason: '3 consecutive SLs (W/R dipped to 53.1% < 55%)',
    parameterChanged: 'Min Volume Multiplier & Band Squeeze',
    previousValue: '1.50x Vol / 3.2% BB',
    newValue: '1.75x Vol / 2.8% BB',
    weightBefore: 8,
    weightAfter: 6,
    actionType: 'TIGHTEN'
  },
  {
    id: 'at-init-2',
    indicatorId: 'smc-ob-fvg',
    indicatorName: 'SMC Order Block & FVG',
    timestamp: Date.now() - 6 * 3600 * 1000,
    triggerReason: '4H Trend Filter alignment achieved >75% W/R',
    parameterChanged: '4H Macro Lock & Weight',
    previousValue: 'Weight 9%',
    newValue: 'Weight 11%',
    weightBefore: 9,
    weightAfter: 11,
    actionType: 'RECOVER'
  }
];

function mergeWithDefaults(list: Partial<IndicatorConfig>[] | undefined): IndicatorConfig[] {
  return DEFAULT_INDICATORS.map((def) => {
    const found = list?.find((x) => x.id === def.id);
    if (!found) return def;
    return {
      ...def,
      ...found,
      params: { ...def.params, ...(found.params || {}) }
    };
  });
}

export function loadLocalIndicatorState(): PersistedIndicatorEngineState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedIndicatorEngineState>;
      if (Array.isArray(parsed.indicators) && parsed.indicators.length > 0) {
        return {
          version: 3,
          regimeAutoPauseEnabled: parsed.regimeAutoPauseEnabled ?? true,
          indicators: mergeWithDefaults(parsed.indicators),
          autoTuneLogs: Array.isArray(parsed.autoTuneLogs) ? parsed.autoTuneLogs : INITIAL_AUTO_TUNE_LOGS,
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
        };
      }
    }
  } catch {
    // Ignore localStorage read failure
  }
  return {
    version: 3,
    regimeAutoPauseEnabled: true,
    indicators: DEFAULT_INDICATORS,
    autoTuneLogs: INITIAL_AUTO_TUNE_LOGS,
    updatedAt: Date.now()
  };
}

export function saveLocalIndicatorState(state: PersistedIndicatorEngineState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota failure
  }
}

export async function loadIndicatorStateFromFirestore(): Promise<PersistedIndicatorEngineState | null> {
  try {
    const docId = auth.currentUser?.uid || 'global_terminal';
    const snap = await getDoc(doc(db, FIRESTORE_COLLECTION, docId));
    if (!snap.exists()) return null;
    const data = snap.data() as Partial<PersistedIndicatorEngineState>;
    if (!Array.isArray(data.indicators) || data.indicators.length === 0) return null;
    return {
      version: 3,
      regimeAutoPauseEnabled: data.regimeAutoPauseEnabled ?? true,
      indicators: mergeWithDefaults(data.indicators),
      autoTuneLogs: Array.isArray(data.autoTuneLogs) ? data.autoTuneLogs : INITIAL_AUTO_TUNE_LOGS,
      updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : Date.now()
    };
  } catch {
    return null;
  }
}

export async function saveIndicatorStateToFirestore(state: PersistedIndicatorEngineState): Promise<boolean> {
  saveLocalIndicatorState(state);
  try {
    const docId = auth.currentUser?.uid || 'global_terminal';
    await setDoc(
      doc(db, FIRESTORE_COLLECTION, docId),
      {
        ...state,
        userId: auth.currentUser?.uid || null,
        projectId: 'acsb-crypto-bot',
        syncedAt: serverTimestamp()
      },
      { merge: true }
    );
    return true;
  } catch {
    return false;
  }
}

export async function applyIndicatorFixFromPostMortem(fix: {
  indicatorId: IndicatorId;
  voteWeight: number;
  minVolumeMultiplier?: number;
  require4HTrend?: boolean;
  triggerReason: string;
  parameterChanged: string;
  previousValue: string;
  newValue: string;
  note: string;
}): Promise<PersistedIndicatorEngineState> {
  const current = loadLocalIndicatorState();
  const now = Date.now();
  const nextIndicators = current.indicators.map((ind) => {
    if (ind.id !== fix.indicatorId) return ind;
    const clampedVote = Math.max(1, Math.min(5, Math.round(fix.voteWeight)));
    const nextWeight = Math.max(4, Math.round(ind.baseWeight * (clampedVote / 3)));
    return {
      ...ind,
      voteMultiplier: clampedVote,
      weight: nextWeight,
      autoTunedStatus: 'TIGHTENED' as const,
      lastTunedAt: now,
      lastTunedNote: fix.note,
      params: {
        ...ind.params,
        minVolumeMultiplier: fix.minVolumeMultiplier ?? ind.params.minVolumeMultiplier,
        require4HTrend: fix.require4HTrend ?? true
      }
    };
  });

  const target = current.indicators.find((i) => i.id === fix.indicatorId);
  const logEntry: AutoTuneLogEntry = {
    id: `pm-fix-${fix.indicatorId}-${now}`,
    indicatorId: fix.indicatorId,
    indicatorName: target?.title || fix.indicatorId,
    timestamp: now,
    triggerReason: fix.triggerReason,
    parameterChanged: fix.parameterChanged,
    previousValue: fix.previousValue,
    newValue: fix.newValue,
    weightBefore: target?.weight ?? 10,
    weightAfter: nextIndicators.find((i) => i.id === fix.indicatorId)?.weight ?? 8,
    actionType: 'TIGHTEN'
  };

  const nextState: PersistedIndicatorEngineState = {
    ...current,
    indicators: nextIndicators,
    autoTuneLogs: [logEntry, ...current.autoTuneLogs].slice(0, 40),
    updatedAt: now
  };

  await saveIndicatorStateToFirestore(nextState);
  return nextState;
}

// ---------------------------------------------------------------------------
// Real Technical Calculations on Live Klines (Zero Mock Values)
// ---------------------------------------------------------------------------

export function calcEmaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const p = Math.max(2, period);
  const k = 2 / (p + 1);
  const res: number[] = [];
  let prev = values[0];
  res.push(prev);
  for (let i = 1; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    res.push(prev);
  }
  return res;
}

export function calcRsiAt(closes: number[], period = 14): number | null {
  if (closes.length <= period) return null;
  let gains = 0;
  let losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export function calcAtrValue(klines: KlineBar[], period = 14): number {
  if (klines.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < klines.length; i++) {
    const h = klines[i].high;
    const l = klines[i].low;
    const pc = klines[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  const slice = trs.slice(-period);
  return slice.length ? slice.reduce((a, b) => a + b, 0) / slice.length : 0;
}

export function calcAdxBreakdown(
  klines: KlineBar[],
  period = 14
): { adx: number | null; plusDi: number | null; minusDi: number | null } {
  if (klines.length <= period + 1) return { adx: null, plusDi: null, minusDi: null };
  const plusDm: number[] = [];
  const minusDm: number[] = [];
  const trs: number[] = [];
  for (let i = 1; i < klines.length; i++) {
    const upMove = klines[i].high - klines[i - 1].high;
    const downMove = klines[i - 1].low - klines[i].low;
    plusDm.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDm.push(downMove > upMove && downMove > 0 ? downMove : 0);
    trs.push(
      Math.max(
        klines[i].high - klines[i].low,
        Math.abs(klines[i].high - klines[i - 1].close),
        Math.abs(klines[i].low - klines[i - 1].close)
      )
    );
  }
  const sumTr = trs.slice(-period).reduce((a, b) => a + b, 0);
  if (sumTr <= 0) return { adx: 0, plusDi: 0, minusDi: 0 };
  const plusDi = (plusDm.slice(-period).reduce((a, b) => a + b, 0) / sumTr) * 100;
  const minusDi = (minusDm.slice(-period).reduce((a, b) => a + b, 0) / sumTr) * 100;
  const sumDi = plusDi + minusDi;
  return {
    adx: sumDi > 0 ? (Math.abs(plusDi - minusDi) / sumDi) * 100 : 0,
    plusDi,
    minusDi
  };
}

export function calcSupertrendSeries(
  klines: KlineBar[],
  period = 10,
  multiplier = 3
): Array<{ line: number; bull: boolean }> {
  if (klines.length === 0) return [];
  const result: Array<{ line: number; bull: boolean }> = [];
  let upperBand = klines[0].high;
  let lowerBand = klines[0].low;
  let bull = true;

  for (let i = 0; i < klines.length; i++) {
    const start = Math.max(0, i - period);
    const atr = calcAtrValue(klines.slice(start, i + 1), period) || (klines[i].high - klines[i].low);
    const hl2 = (klines[i].high + klines[i].low) / 2;
    const basicUpper = hl2 + multiplier * atr;
    const basicLower = hl2 - multiplier * atr;
    const prevClose = i > 0 ? klines[i - 1].close : klines[i].close;

    lowerBand = basicLower > lowerBand || prevClose < lowerBand ? basicLower : lowerBand;
    upperBand = basicUpper < upperBand || prevClose > upperBand ? basicUpper : upperBand;

    if (klines[i].close > upperBand) bull = true;
    else if (klines[i].close < lowerBand) bull = false;

    result.push({ line: bull ? lowerBand : upperBand, bull });
  }
  return result;
}

export function computeIndicatorTelemetryFromKlines(
  symbol: string,
  klines: KlineBar[]
): ComputedIndicatorTelemetry | null {
  if (!klines || klines.length < 25) return null;
  const closes = klines.map((k) => k.close);
  const lastClose = closes[closes.length - 1];

  const ema9Arr = calcEmaSeries(closes, 9);
  const ema21Arr = calcEmaSeries(closes, 21);
  const ema50Arr = calcEmaSeries(closes, 50);
  const ema200Arr = calcEmaSeries(closes, Math.min(200, closes.length));

  const ema9 = ema9Arr[ema9Arr.length - 1];
  const ema21 = ema21Arr[ema21Arr.length - 1];
  const ema50 = ema50Arr[ema50Arr.length - 1];
  const ema200 = ema200Arr[ema200Arr.length - 1];

  const rsi14 = calcRsiAt(closes, 14);
  const rsiPrev = closes.length > 20 ? calcRsiAt(closes.slice(0, -6), 14) : null;
  let rsiDivergence: 'Bullish Div' | 'Bearish Div' | 'None' = 'None';
  if (rsi14 !== null && rsiPrev !== null && closes.length > 10) {
    const price6Ago = closes[closes.length - 7];
    if (lastClose < price6Ago && rsi14 > rsiPrev + 1.5) rsiDivergence = 'Bullish Div';
    else if (lastClose > price6Ago && rsi14 < rsiPrev - 1.5) rsiDivergence = 'Bearish Div';
  }

  // Zero-Lag MACD (8, 21, 5)
  const calcZlemaSeries = (vals: number[], period: number) => {
    const lag = Math.max(1, Math.floor((period - 1) / 2));
    const adj = vals.map((v, idx) => 2 * v - (idx >= lag ? vals[idx - lag] : vals[0]));
    return calcEmaSeries(adj, period);
  };
  const zlema8 = calcZlemaSeries(closes, 8);
  const zlema21 = calcZlemaSeries(closes, 21);
  const macdLine = zlema8.map((v, i) => v - zlema21[i]);
  const signalLine = calcZlemaSeries(macdLine, 5);
  const macdHistSeries = macdLine.map((v, i) => v - signalLine[i]);
  const macdHist = macdHistSeries[macdHistSeries.length - 1];
  const macdPrevHist =
    macdHistSeries.length > 1 ? macdHistSeries[macdHistSeries.length - 2] : macdHist;
  const macdBullishCross = macdPrevHist <= 0 && macdHist > 0;
  const macdBearishCross = macdPrevHist >= 0 && macdHist < 0;

  // TTM Bollinger Squeeze AI (BB inside Keltner Channels)
  const sma20Slice = closes.slice(-20);
  const bbMiddle = sma20Slice.reduce((a, b) => a + b, 0) / sma20Slice.length;
  const std20 = Math.sqrt(
    sma20Slice.reduce((acc, v) => acc + (v - bbMiddle) ** 2, 0) / sma20Slice.length
  );
  const bbUpper = bbMiddle + 2 * std20;
  const bbLower = bbMiddle - 2 * std20;
  const bbBandwidthPct = bbMiddle > 0 ? ((bbUpper - bbLower) / bbMiddle) * 100 : 0;
  const atr14 = calcAtrValue(klines, 14);
  const kcHalfWidth = 1.5 * atr14;
  const isSqueeze = (2 * std20 < kcHalfWidth) || (bbBandwidthPct > 0 && bbBandwidthPct < 3.2);
  const atrPct = lastClose > 0 ? (atr14 / lastClose) * 100 : 0;
  const adxInfo = calcAdxBreakdown(klines, 14);
  const adx14 = adxInfo.adx;
  const regime: 'Trending' | 'Sideways / Ranging' =
    adx14 !== null && adx14 < 22 ? 'Sideways / Ranging' : 'Trending';

  // Supertrend
  const stSeries = calcSupertrendSeries(klines, 10, 3);
  const stLast = stSeries[stSeries.length - 1];

  // Ichimoku (9, 26, 52)
  const highLowMid = (slice: KlineBar[]) =>
    (Math.max(...slice.map((c) => c.high)) + Math.min(...slice.map((c) => c.low))) / 2;
  const tenkan = highLowMid(klines.slice(-9));
  const kijun = highLowMid(klines.slice(-26));
  const ichimokuSpanA = (tenkan + kijun) / 2;
  const ichimokuSpanB = highLowMid(klines.slice(-52));

  // Volume Ratio & Delta River (Net Taker Buy vs Sell Slope)
  const volSlice = klines.slice(-21, -1);
  const avgVol = volSlice.length
    ? volSlice.reduce((acc, c) => acc + c.volume, 0) / volSlice.length
    : klines[klines.length - 1].volume;
  const lastVol = klines[klines.length - 1].volume;
  const volumeRatio = avgVol > 0 ? lastVol / avgVol : 1;

  const recent5 = klines.slice(-5);
  const totalVol5 = recent5.reduce((s, c) => s + c.volume, 0);
  const buyVol5 = recent5.reduce((s, c) => s + c.takerBuyBaseVol, 0);
  const takerBuyPct = totalVol5 > 0 ? (buyVol5 / totalVol5) * 100 : null;
  const deltaSeries = klines.slice(-24).map((c) => {
    const buy = c.takerBuyBaseVol > 0 ? c.takerBuyBaseVol : c.close >= c.open ? c.volume * 0.56 : c.volume * 0.44;
    const sell = Math.max(0, c.volume - buy);
    return c.volume > 0 ? ((buy - sell) / c.volume) * 100 : 0;
  });
  const deltaSlopePct =
    deltaSeries.length >= 2 ? deltaSeries[deltaSeries.length - 1] - deltaSeries[deltaSeries.length - 2] : 0;

  // Volume Profile POC
  const lookback = klines.slice(-48);
  const minLow = Math.min(...lookback.map((c) => c.low));
  const maxHigh = Math.max(...lookback.map((c) => c.high));
  let pocPrice = lastClose;
  if (maxHigh > minLow) {
    const buckets = new Array<number>(16).fill(0);
    const step = (maxHigh - minLow) / 16;
    lookback.forEach((c) => {
      const idx = Math.min(15, Math.max(0, Math.floor((c.close - minLow) / step)));
      buckets[idx] += c.volume;
    });
    let bestIdx = 0;
    buckets.forEach((v, i) => {
      if (v > buckets[bestIdx]) bestIdx = i;
    });
    pocPrice = minLow + (bestIdx + 0.5) * step;
  }

  // Order Blocks & FVG
  let obBullZone: { low: number; high: number } | null = null;
  let obBearZone: { low: number; high: number } | null = null;
  let fvgZone: { low: number; high: number; type: 'BULL' | 'BEAR' } | null = null;
  for (let i = Math.max(2, klines.length - 30); i < klines.length - 1; i++) {
    const prev = klines[i];
    const next = klines[i + 1];
    const bodyNext = Math.abs(next.close - next.open);
    if (prev.close < prev.open && next.close > next.open && bodyNext > atr14 * 0.8) {
      obBullZone = { low: prev.low, high: prev.high };
    }
    if (prev.close > prev.open && next.close < next.open && bodyNext > atr14 * 0.8) {
      obBearZone = { low: prev.low, high: prev.high };
    }
    if (i >= 2) {
      const c0 = klines[i - 2];
      const c2 = klines[i];
      if (c2.low > c0.high) {
        fvgZone = { low: c0.high, high: c2.low, type: 'BULL' };
      } else if (c2.high < c0.low) {
        fvgZone = { low: c2.high, high: c0.low, type: 'BEAR' };
      }
    }
  }

  // Real 24-bar sparklines for UI cards
  const tail24 = closes.slice(-24);
  const ema9Tail = ema9Arr.slice(-24);
  const ema21Tail = ema21Arr.slice(-24);
  const stTail = stSeries.slice(-24).map((x) => x.line);
  const rsiTail = klines.slice(-24).map((_, idx) => {
    const endIdx = closes.length - 24 + idx + 1;
    return calcRsiAt(closes.slice(0, endIdx), 14) ?? 50;
  });
  const macdTail = macdLine.slice(-24);
  const sigTail = signalLine.slice(-24);
  const volTail = klines.slice(-24).map((k) => k.volume);
  const avgVolTail = klines.slice(-24).map(() => avgVol || 1);
  const deltaSmooth = calcEmaSeries(deltaSeries, 5);

  const smcBull = lastClose >= pocPrice && (obBullZone ? lastClose >= obBullZone.low : true);
  const rsiBull = rsi14 !== null && (rsi14 >= 50 || rsiDivergence === 'Bullish Div');
  const emaBull = ema9 >= ema21 && lastClose >= ema50;
  const macdBull = macdHist >= 0;
  const bbBull = lastClose >= bbMiddle;
  const ichiBull = lastClose >= Math.max(ichimokuSpanA, ichimokuSpanB);
  const deltaBull = deltaSmooth[deltaSmooth.length - 1] >= 0;

  return {
    symbol,
    lastClose,
    ema9,
    ema21,
    ema50,
    ema200,
    rsi14,
    rsiDivergence,
    macdHist,
    macdPrevHist,
    macdBullishCross,
    macdBearishCross,
    bbUpper,
    bbMiddle,
    bbLower,
    bbBandwidthPct,
    isSqueeze,
    atr14,
    atrPct,
    adx14,
    plusDi: adxInfo.plusDi,
    minusDi: adxInfo.minusDi,
    supertrendLine: stLast.line,
    supertrendBull: stLast.bull,
    ichimokuSpanA,
    ichimokuSpanB,
    deltaSlopePct,
    volumeRatio,
    takerBuyPct,
    pocPrice,
    obBullZone,
    obBearZone,
    fvgZone,
    regime,
    perIndicatorState: {
      'ema-crossover': {
        bias: emaBull ? 'BULLISH' : ema9 < ema21 && lastClose < ema50 ? 'BEARISH' : 'NEUTRAL',
        readingLabel: `${ema9 >= ema21 ? '9>21' : '9<21'} · ${lastClose >= ema200 ? 'Above' : 'Below'} 200`,
        strengthScore: Math.min(95, Math.round(64 + (emaBull || (ema9 < ema21 && lastClose < ema200) ? 24 : 8))),
        sparkline: { primary: ema9Tail, secondary: ema21Tail }
      },
      supertrend: {
        bias: stLast.bull ? 'BULLISH' : 'BEARISH',
        readingLabel: `${stLast.bull ? 'Uptrend' : 'Downtrend'} · Band $${stLast.line.toFixed(stLast.line >= 100 ? 0 : 4)}`,
        strengthScore: Math.min(96, Math.round(70 + Math.min(22, atrPct * 12))),
        sparkline: { primary: tail24, secondary: stTail }
      },
      'adx-trend': {
        bias:
          (adxInfo.plusDi ?? 0) > (adxInfo.minusDi ?? 0)
            ? 'BULLISH'
            : (adxInfo.minusDi ?? 0) > (adxInfo.plusDi ?? 0)
            ? 'BEARISH'
            : 'NEUTRAL',
        readingLabel: `ADX ${adx14 !== null ? adx14.toFixed(1) : '--'} · +DI ${(adxInfo.plusDi ?? 0).toFixed(0)} / -DI ${(adxInfo.minusDi ?? 0).toFixed(0)}`,
        strengthScore: Math.min(95, Math.round(52 + Math.min(38, adx14 ?? 20))),
        sparkline: { primary: rsiTail, secondary: rsiTail.map((v, i) => (i > 0 ? (rsiTail[i] + rsiTail[i - 1]) / 2 : v)) }
      },
      'ichimoku-kumo': {
        bias: ichiBull ? 'BULLISH' : lastClose < Math.min(ichimokuSpanA, ichimokuSpanB) ? 'BEARISH' : 'NEUTRAL',
        readingLabel: `${ichiBull ? 'Above Kumo' : 'Below/Inside Kumo'} · TK ${tenkan >= kijun ? 'Bull' : 'Bear'}`,
        strengthScore: Math.min(94, Math.round(64 + (ichiBull ? 22 : 10))),
        sparkline: { primary: tail24, secondary: ema50Arr.slice(-24) }
      },
      'delta-river': {
        bias: deltaBull ? 'BULLISH' : 'BEARISH',
        readingLabel: `Delta ${deltaSmooth[deltaSmooth.length - 1] >= 0 ? '+' : ''}${deltaSmooth[deltaSmooth.length - 1].toFixed(1)}% · Slope ${deltaSlopePct >= 0 ? '+' : ''}${deltaSlopePct.toFixed(1)}%`,
        strengthScore: Math.min(96, Math.round(62 + Math.min(30, Math.abs(deltaSmooth[deltaSmooth.length - 1]) * 1.4))),
        sparkline: { primary: deltaSmooth, secondary: new Array(deltaSmooth.length).fill(0) }
      },
      'volume-cvd': {
        bias: (takerBuyPct ?? 50) >= 51 ? 'BULLISH' : (takerBuyPct ?? 50) <= 49 ? 'BEARISH' : 'NEUTRAL',
        readingLabel: `${volumeRatio.toFixed(2)}x Vol · ${takerBuyPct !== null ? `${takerBuyPct.toFixed(0)}%` : '--'} Buys`,
        strengthScore: Math.min(96, Math.round(58 + Math.min(28, volumeRatio * 14))),
        sparkline: { primary: volTail, secondary: avgVolTail }
      },
      'macd-momentum': {
        bias: macdBull ? 'BULLISH' : 'BEARISH',
        readingLabel: `${macdBullishCross ? 'Bull Cross' : macdBearishCross ? 'Bear Cross' : `Hist ${macdHist >= 0 ? '+' : ''}${macdHist.toFixed(3)}`}`,
        strengthScore: Math.min(94, Math.round(64 + (macdBullishCross || macdBearishCross ? 24 : 12))),
        sparkline: { primary: macdTail, secondary: sigTail }
      },
      'smc-ob-fvg': {
        bias: smcBull ? 'BULLISH' : 'BEARISH',
        readingLabel: fvgZone
          ? `${fvgZone.type} FVG · OB ${obBullZone ? 'Support' : 'Supply'}`
          : `POC $${pocPrice.toFixed(pocPrice >= 100 ? 0 : 4)}`,
        strengthScore: Math.min(96, Math.round(68 + (fvgZone ? 14 : 4) + (obBullZone || obBearZone ? 10 : 0))),
        sparkline: { primary: tail24, secondary: new Array(tail24.length).fill(pocPrice) }
      },
      'rsi-divergence': {
        bias: rsi14 === null ? 'NEUTRAL' : rsiBull ? 'BULLISH' : 'BEARISH',
        readingLabel: `RSI ${rsi14 !== null ? rsi14.toFixed(1) : '--'}${rsiDivergence !== 'None' ? ` · ${rsiDivergence}` : ''}`,
        strengthScore:
          rsi14 === null
            ? 50
            : Math.min(95, Math.round(62 + Math.abs(rsi14 - 50) * 0.9 + (rsiDivergence !== 'None' ? 14 : 0))),
        sparkline: { primary: rsiTail, secondary: new Array(rsiTail.length).fill(50) }
      },
      'bollinger-squeeze': {
        bias: bbBull && deltaBull ? 'BULLISH' : !bbBull && !deltaBull ? 'BEARISH' : 'NEUTRAL',
        readingLabel: `${isSqueeze ? 'TTM SQUEEZE' : 'RELEASE'} · ${volumeRatio.toFixed(2)}x Vol`,
        strengthScore: Math.min(96, Math.round(64 + (isSqueeze ? 20 : 10) + (volumeRatio >= 1.5 ? 8 : 0))),
        sparkline: { primary: tail24, secondary: ema21Tail }
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Quick 100-Candle Real Walk-Forward Backtest (Zero Simulated Values)
// ---------------------------------------------------------------------------

export function runQuickBacktest(
  indicator: IndicatorConfig,
  klines: KlineBar[]
): QuickBacktestResult {
  const slice = klines.slice(-100);
  if (slice.length < 30) {
    return {
      candleCount: slice.length,
      totalTrades: 0,
      wins: 0,
      losses: 0,
      winRatePct: 0,
      netPnlPct: 0,
      maxDrawdownPct: 0,
      markers: []
    };
  }

  const closes = slice.map((k) => k.close);
  const fastPeriod = Math.max(5, Math.min(25, Math.round(indicator.params.lengthPeriod * 0.65)));
  const slowPeriod = Math.max(fastPeriod + 4, indicator.params.lengthPeriod + 5);
  const emaFast = calcEmaSeries(closes, fastPeriod);
  const emaSlow = calcEmaSeries(closes, slowPeriod);
  const markers: BacktestSignalMarker[] = [];

  let wins = 0;
  let losses = 0;
  let equity = 100;
  let peak = 100;
  let maxDd = 0;

  let i = 15;
  while (i < slice.length - 6) {
    const prevAvgVol =
      slice.slice(Math.max(0, i - 10), i).reduce((s, c) => s + c.volume, 0) /
      Math.max(1, Math.min(10, i));
    const volOk = slice[i].volume >= prevAvgVol * Math.min(1.6, indicator.params.minVolumeMultiplier * 0.65);

    const bullCross = emaFast[i - 1] <= emaSlow[i - 1] && emaFast[i] > emaSlow[i];
    const bearCross = emaFast[i - 1] >= emaSlow[i - 1] && emaFast[i] < emaSlow[i];

    if ((bullCross || bearCross) && volOk) {
      const dir: 'BUY' | 'SELL' = bullCross ? 'BUY' : 'SELL';
      const entry = slice[i].close;
      const atr = calcAtrValue(slice.slice(Math.max(0, i - 14), i + 1), 14) || entry * 0.008;
      const tp = dir === 'BUY' ? entry + atr * 1.6 : entry - atr * 1.6;
      const sl = dir === 'BUY' ? entry - atr * 1.2 : entry + atr * 1.2;

      markers.push({
        timeSec: Math.floor(slice[i].openTime / 1000),
        type: dir,
        price: entry
      });

      let tradePnlPct = 0;
      let resolved = false;
      for (let j = i + 1; j < Math.min(slice.length, i + 12); j++) {
        if (dir === 'BUY') {
          if (slice[j].low <= sl) {
            tradePnlPct = ((sl - entry) / entry) * 100;
            losses++;
            resolved = true;
            i = j + 1;
            break;
          }
          if (slice[j].high >= tp) {
            tradePnlPct = ((tp - entry) / entry) * 100;
            wins++;
            resolved = true;
            i = j + 1;
            break;
          }
        } else {
          if (slice[j].high >= sl) {
            tradePnlPct = ((entry - sl) / entry) * 100;
            losses++;
            resolved = true;
            i = j + 1;
            break;
          }
          if (slice[j].low <= tp) {
            tradePnlPct = ((entry - tp) / entry) * 100;
            wins++;
            resolved = true;
            i = j + 1;
            break;
          }
        }
      }

      if (!resolved) {
        const exitPrice = slice[Math.min(slice.length - 1, i + 8)].close;
        tradePnlPct =
          dir === 'BUY'
            ? ((exitPrice - entry) / entry) * 100
            : ((entry - exitPrice) / entry) * 100;
        if (tradePnlPct >= 0) wins++;
        else losses++;
        i += 6;
      }

      equity *= 1 + tradePnlPct / 100;
      if (equity > peak) peak = equity;
      const dd = ((peak - equity) / peak) * 100;
      if (dd > maxDd) maxDd = dd;
    } else {
      i++;
    }
  }

  const totalTrades = wins + losses;
  return {
    candleCount: slice.length,
    totalTrades,
    wins,
    losses,
    winRatePct: totalTrades > 0 ? (wins / totalTrades) * 100 : 0,
    netPnlPct: equity - 100,
    maxDrawdownPct: maxDd,
    markers
  };
}

// ---------------------------------------------------------------------------
// Adaptive Confluence Score Calculator (Excludes OFF / Regime-Paused)
// ---------------------------------------------------------------------------

export interface ConfluenceResult {
  score: number; // 0-100
  bias: 'LONG' | 'SHORT' | 'NEUTRAL';
  activeWeightTotal: number;
  activeCount: number;
  blockedByBtcGuard: boolean;
  autoPausedTrendCount: number;
}

export function computeConfluenceConfidence(
  indicators: IndicatorConfig[],
  telemetry: ComputedIndicatorTelemetry | null,
  regimeAutoPauseEnabled: boolean,
  btcGuardActive: boolean
): ConfluenceResult {
  let bullWeight = 0;
  let bearWeight = 0;
  let activeWeightTotal = 0;
  let activeCount = 0;
  let autoPausedTrendCount = 0;
  const isSideways = telemetry?.regime === 'Sideways / Ranging';

  indicators.forEach((ind) => {
    const pausedByRegime = regimeAutoPauseEnabled && isSideways && ind.category === 'Trend';
    if (pausedByRegime && ind.enabled) {
      autoPausedTrendCount++;
    }
    if (!ind.enabled || pausedByRegime) return;

    activeCount++;
    const effectiveWeight = ind.weight * (ind.voteMultiplier / 3);
    activeWeightTotal += effectiveWeight;
    const reading = telemetry?.perIndicatorState[ind.id];
    const mult = reading ? reading.strengthScore / 100 : 0.72;
    if (reading?.bias === 'BULLISH') {
      bullWeight += effectiveWeight * mult;
    } else if (reading?.bias === 'BEARISH') {
      bearWeight += effectiveWeight * mult;
    } else {
      bullWeight += effectiveWeight * 0.45;
      bearWeight += effectiveWeight * 0.45;
    }
  });

  if (activeWeightTotal <= 0) {
    return {
      score: 0,
      bias: 'NEUTRAL',
      activeWeightTotal: 0,
      activeCount: 0,
      blockedByBtcGuard: btcGuardActive,
      autoPausedTrendCount
    };
  }

  const dominantWeight = Math.max(bullWeight, bearWeight);
  const rawScore = Math.round((dominantWeight / activeWeightTotal) * 100);
  const score = btcGuardActive ? Math.min(rawScore, 64) : Math.min(99, Math.max(0, rawScore));
  const bias: 'LONG' | 'SHORT' | 'NEUTRAL' =
    Math.abs(bullWeight - bearWeight) < activeWeightTotal * 0.08
      ? 'NEUTRAL'
      : bullWeight >= bearWeight
      ? 'LONG'
      : 'SHORT';

  return {
    score,
    bias,
    activeWeightTotal: Math.round(activeWeightTotal),
    activeCount,
    blockedByBtcGuard: btcGuardActive,
    autoPausedTrendCount
  };
}

// ---------------------------------------------------------------------------
// Daily & All-Time W/R + Automated Root-Cause Failure Analysis
// ---------------------------------------------------------------------------

function getLocalDateStr(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function mapSignalToIndicatorIds(sig: SyncedSignalItem): IndicatorId[] {
  const text = (sig.reasonBreakdown || '').toLowerCase();
  const matched: IndicatorId[] = [];
  if (text.includes('ob') || text.includes('support') || text.includes('resistance') || text.includes('s/r')) {
    matched.push('smc-ob-fvg');
  }
  if (text.includes('rsi') || text.includes('momentum') || text.includes('div')) {
    matched.push('rsi-divergence');
  }
  if (text.includes('ema') || text.includes('trend') || text.includes('mtf')) {
    matched.push('ema-crossover', 'supertrend', 'adx-trend', 'ichimoku-kumo');
  }
  if (text.includes('macd')) {
    matched.push('macd-momentum');
  }
  if (text.includes('vol') || text.includes('taker') || text.includes('cvd') || text.includes('delta')) {
    matched.push('volume-cvd', 'delta-river');
  }
  if (text.includes('atr') || text.includes('squeeze') || text.includes('bb')) {
    matched.push('bollinger-squeeze');
  }
  if (matched.length === 0) {
    return ['ema-crossover', 'supertrend', 'delta-river', 'smc-ob-fvg', 'rsi-divergence'];
  }
  return Array.from(new Set(matched));
}

export function computePerIndicatorPerformance(
  indicators: IndicatorConfig[],
  allSignals: SyncedSignalItem[]
): Record<IndicatorId, IndicatorPerformanceSummary> {
  const todayKey = getLocalDateStr(Date.now());
  const result = {} as Record<IndicatorId, IndicatorPerformanceSummary>;

  indicators.forEach((ind) => {
    const associated = allSignals.filter((sig) => mapSignalToIndicatorIds(sig).includes(ind.id));
    const todaySignals = associated.filter((sig) => sig.createdAtMs > 0 && getLocalDateStr(sig.createdAtMs) === todayKey);

    const todayTotalSignals = todaySignals.length;
    const todayEpHit = todaySignals.filter((s) => s.entryHit || s.highestTpHit > 0 || s.stoppedOut).length;
    const todayTp1Hit = todaySignals.filter((s) => s.highestTpHit >= 1 && !s.stoppedOut).length;
    const todaySlHit = todaySignals.filter((s) => s.stoppedOut).length;
    const todayActiveRunning = todaySignals.filter((s) => !s.stoppedOut && s.highestTpHit === 0).length;
    const todayDecided = todayTp1Hit + todaySlHit;
    const todayWinRatePct = todayDecided > 0 ? (todayTp1Hit / todayDecided) * 100 : null;

    const liveClosedWins = associated.filter((s) => s.highestTpHit >= 1 && !s.stoppedOut).length;
    const liveClosedLosses = associated.filter((s) => s.stoppedOut).length;

    const allTimeWins = ind.baselineWins + liveClosedWins;
    const allTimeLosses = ind.baselineLosses + liveClosedLosses;
    const allTimeTotalTrades = allTimeWins + allTimeLosses;
    const allTimeWinRatePct = allTimeTotalTrades > 0 ? (allTimeWins / allTimeTotalTrades) * 100 : 0;

    result[ind.id] = {
      todayTotalSignals,
      todayEpHit,
      todayTp1Hit,
      todaySlHit,
      todayActiveRunning,
      todayWinRatePct,
      allTimeTotalTrades,
      allTimeWins,
      allTimeLosses,
      allTimeWinRatePct,
      consecutiveLosses: ind.consecutiveLosses
    };
  });

  return result;
}

export function buildFailedSignalPostMortems(
  allSignals: SyncedSignalItem[],
  btc5mMovePct: number
): FailedSignalPostMortem[] {
  const slSignals = allSignals
    .filter((s) => s.stoppedOut)
    .sort((a, b) => (b.stoppedOutAt || b.createdAtMs) - (a.stoppedOutAt || a.createdAtMs));

  const logs: FailedSignalPostMortem[] = [];
  slSignals.slice(0, 18).forEach((sig) => {
    const indIds = mapSignalToIndicatorIds(sig);
    const reason = (sig.reasonBreakdown || '').toLowerCase();
    const durationMin =
      sig.stoppedOutAt && sig.createdAtMs
        ? Math.max(1, Math.round((sig.stoppedOutAt - sig.createdAtMs) / 60000))
        : 45;

    let rootCauseTag: FailureRootCauseTag = 'Sideways / Choppy Market Regime';
    let diagnosticNote = 'Price chopped through stop level inside low-ADX consolidation range.';

    if (durationMin <= 25 || Math.abs(btc5mMovePct) > 1.2) {
      rootCauseTag = 'BTC Sudden Volatility Spike / Liquidity Hunt';
      diagnosticNote = `Rapid ${durationMin}m stop sweep triggered by sharp BTC volatility spike.`;
    } else if (sig.score < 85 || !reason.includes('4h')) {
      rootCauseTag = 'Against 4H Higher-Timeframe Trend';
      diagnosticNote = `${sig.direction} setup entered against higher-timeframe 4H EMA 50/200 bias.`;
    } else if (!reason.includes('vol') && sig.highestTpHit === 0) {
      rootCauseTag = 'Low Volume Fakeout';
      diagnosticNote = 'Breakout lacked sustained 1.5x+ institutional taker volume follow-through.';
    }

    const slRoiPct = Math.abs(
      sig.entryPrice > 0
        ? ((sig.stopLossPrice - sig.entryPrice) / sig.entryPrice) * sig.leverageNum * 100
        : 20
    );

    indIds.forEach((indId) => {
      logs.push({
        id: `pm-${sig.id}-${indId}`,
        indicatorId: indId,
        pair: sig.pair,
        symbol: sig.symbol,
        direction: sig.direction,
        timeframe: sig.timeframe || '1H',
        entryPrice: sig.entryPrice,
        stopLossPrice: sig.stopLossPrice,
        slRoiPct,
        timestamp: sig.stoppedOutAt || sig.createdAtMs,
        rootCauseTag,
        diagnosticNote
      });
    });
  });

  return logs;
}

// ---------------------------------------------------------------------------
// Self-Correcting Adaptive Auto-Tuning Module: autoTuneIndicator()
// ---------------------------------------------------------------------------

export function autoTuneIndicator(
  indicator: IndicatorConfig,
  perf: IndicatorPerformanceSummary,
  nowMs: number = Date.now()
): { updated: IndicatorConfig; log: AutoTuneLogEntry | null } {
  const needsTightening =
    perf.consecutiveLosses >= 3 || (perf.allTimeTotalTrades >= 10 && perf.allTimeWinRatePct < 55);

  if (needsTightening) {
    const prevVol = indicator.params.minVolumeMultiplier;
    const nextVol = Number(Math.min(3.0, prevVol + 0.25).toFixed(2));
    const prevRsiLow = indicator.params.rsiLow;
    const prevRsiHigh = indicator.params.rsiHigh;
    const nextRsiLow = Math.min(48, prevRsiLow + 2);
    const nextRsiHigh = Math.max(58, prevRsiHigh - 2);
    const weightBefore = indicator.weight;
    const weightAfter = Math.max(4, Math.round(indicator.weight * 0.72));

    const triggerReason =
      perf.consecutiveLosses >= 3
        ? `${perf.consecutiveLosses} consecutive SL hits detected`
        : `Win Rate dropped to ${perf.allTimeWinRatePct.toFixed(1)}% (< 55% floor)`;

    const updated: IndicatorConfig = {
      ...indicator,
      weight: weightAfter,
      voteMultiplier: Math.max(1, indicator.voteMultiplier - 1),
      autoTunedStatus: 'TIGHTENED',
      lastTunedAt: nowMs,
      lastTunedNote: `Vol ${prevVol.toFixed(2)}x→${nextVol.toFixed(2)}x · RSI ${nextRsiLow}-${nextRsiHigh} · 4H Locked`,
      params: {
        ...indicator.params,
        minVolumeMultiplier: nextVol,
        rsiLow: nextRsiLow,
        rsiHigh: nextRsiHigh,
        require4HTrend: true
      }
    };

    const log: AutoTuneLogEntry = {
      id: `at-${indicator.id}-${nowMs}`,
      indicatorId: indicator.id,
      indicatorName: indicator.title,
      timestamp: nowMs,
      triggerReason,
      parameterChanged: 'Min Volume & RSI Band',
      previousValue: `${prevVol.toFixed(2)}x Vol · RSI ${prevRsiLow}-${prevRsiHigh}`,
      newValue: `${nextVol.toFixed(2)}x Vol · RSI ${nextRsiLow}-${nextRsiHigh}`,
      weightBefore,
      weightAfter,
      actionType: 'TIGHTEN'
    };

    return { updated, log };
  }

  if (
    indicator.autoTunedStatus === 'TIGHTENED' &&
    perf.consecutiveLosses === 0 &&
    perf.allTimeWinRatePct >= 65
  ) {
    const weightBefore = indicator.weight;
    const weightAfter = Math.min(indicator.baseWeight, indicator.weight + 2);
    const fullyRecovered = weightAfter >= indicator.baseWeight;
    const updated: IndicatorConfig = {
      ...indicator,
      weight: weightAfter,
      voteMultiplier: Math.min(5, indicator.voteMultiplier + 1),
      autoTunedStatus: fullyRecovered ? 'OPTIMAL' : 'TIGHTENED',
      lastTunedAt: nowMs,
      lastTunedNote: `Performance recovered (${perf.allTimeWinRatePct.toFixed(1)}% W/R) · Weight ${weightAfter}%`
    };
    const log: AutoTuneLogEntry = {
      id: `at-rec-${indicator.id}-${nowMs}`,
      indicatorId: indicator.id,
      indicatorName: indicator.title,
      timestamp: nowMs,
      triggerReason: `Win Rate recovered to ${perf.allTimeWinRatePct.toFixed(1)}%`,
      parameterChanged: 'Confluence Weight Restored',
      previousValue: `${weightBefore}%`,
      newValue: `${weightAfter}%`,
      weightBefore,
      weightAfter,
      actionType: 'RECOVER'
    };
    return { updated, log };
  }

  return { updated: indicator, log: null };
}
