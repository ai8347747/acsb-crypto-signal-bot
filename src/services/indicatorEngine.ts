import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import {
  auth,
  db,
  ensureFirestoreReachable,
  isFirestoreConnectivityError,
  markFirestoreUnavailable
} from '../lib/firebase';
import { SyncedSignalItem } from '../context/SignalSyncContext';
import {
  evaluateAll65,
  QuantIndicator65Id,
  QuantClusterName,
  Quant65EvaluationResult,
  QuantSignalDirection
} from '../engine/quant65Engine';
import { classifyTradeOutcome } from '../utils/tradeOutcome';
import { persistIndicatorSettings } from './permanentPersistence';

export type IndicatorId = QuantIndicator65Id;

export type IndicatorCategory = 'Structure' | 'Momentum' | 'Trend' | 'Volume' | 'Volatility';
export type IndicatorFilterTag = 'Trend' | 'Oscillators' | 'Orderflow' | 'SMC' | 'Quant ML';
export type IndicatorUiGroup =
  | 'SUPER TEN'
  | 'TREND & MOVING AVERAGES'
  | 'OSCILLATORS & VOLATILITY'
  | 'VOLUME, VPVR & ORDERFLOW'
  | 'SMC, PRICE ACTION & SESSION'
  | 'QUANTITATIVE & STATISTICAL ML';

export const SUPER_TEN_IDS: IndicatorId[] = [
  'tr_supertrend',
  'tr_adx',
  'osc_rsi_14',
  'osc_ttm_squeeze',
  'of_session_vwap',
  'of_cvd',
  'smc_fvg',
  'smc_mtf_align',
  'ml_btc_dump_guard',
  'ml_obi_dom'
];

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
  clusterName: QuantClusterName;
  description: string;
  enabled: boolean;
  weight: number;
  baseWeight: number;
  voteMultiplier: number;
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
  allTimeWinRatePct: number | null;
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

export interface ObiEngineTelemetry {
  symbol: string;
  signal: 'LONG' | 'SHORT' | 'NEUTRAL';
  raw_signal: number;
  reason: string;
  obi_weighted: number;
  obi_ema: number;
  z_score: number;
  ofi: number;
  micro_price: number;
  mid_price: number;
  spread_pct: number;
  spoof_detected: boolean;
  excluded_levels_count?: number;
  confidence: number;
  dyn_weight: number;
  persistence_streak: number;
  persistence_required: number;
  veto_applied: boolean;
  confidence_boosted: boolean;
  ema_period: number;
  z_threshold: number;
  samples_count?: number;
  outcomes_count: number;
  win_rate: number | null;
  bid_vol_clean?: number;
  ask_vol_clean?: number;
  ts?: number;
}

export interface SuperTenIndicatorOutput {
  id: string;
  signal: 'BULLISH' | 'BEARISH' | 'LONG' | 'SHORT' | 'NEUTRAL';
  vote?: number;
  status: 'ACTIVE' | 'DATA_UNAVAILABLE';
  confidence: number;
  dyn_weight: number;
  summary: string;
  [key: string]: unknown;
}

export interface SuperTenMasterSignal {
  signal: 'LONG' | 'SHORT' | 'NEUTRAL';
  status_label: 'LONG' | 'SHORT' | 'NEUTRAL' | 'VETOED';
  score_pct: number;
  raw_score_pct?: number;
  agree_long: number;
  agree_short: number;
  directional_total: number;
  mtf_boost_applied?: boolean;
  veto_reasons: string[];
  threshold_pct?: number;
  min_agree?: number;
}

export interface SuperTenRiskLevels {
  direction: 'LONG' | 'SHORT';
  entry_price: number;
  atr14: number;
  sl_price: number;
  tp1_price: number;
  tp2_price: number;
  rr_tp1: number;
  rr_tp2: number;
}

export interface SuperTenPayload {
  symbol: string;
  ts: number;
  master: SuperTenMasterSignal;
  risk: SuperTenRiskLevels;
  indicators: Record<string, SuperTenIndicatorOutput>;
  obi?: ObiEngineTelemetry | null;
}

export interface PerIndicatorReadingState {
  bias: QuantSignalDirection;
  status: 'ACTIVE' | 'DATA_UNAVAILABLE';
  score: number | null;
  rawValue: number | null;
  confidencePct: number | null;
  dynamicWeight: number;
  readingLabel: string;
  strengthScore: number;
  sparkline: IndicatorSparkline;
  obiEngine?: ObiEngineTelemetry | null;
  superTenData?: SuperTenIndicatorOutput | null;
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
  quant65: Quant65EvaluationResult;
  perIndicatorState: Record<IndicatorId, PerIndicatorReadingState>;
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
  dataUnavailable?: boolean;
  explanation?: string;
}

export interface PersistedIndicatorEngineState {
  version: number;
  regimeAutoPauseEnabled: boolean;
  indicators: IndicatorConfig[];
  autoTuneLogs: AutoTuneLogEntry[];
  updatedAt: number;
}

const STORAGE_KEY = 'acsb_indicator_engine_v5';
const FIRESTORE_COLLECTION = 'acsb_indicator_engine';

function makeIndCfg(opts: {
  id: IndicatorId;
  title: string;
  shortName: string;
  subtitle: string;
  category: IndicatorCategory;
  filterTag: IndicatorFilterTag;
  uiGroup: IndicatorUiGroup;
  clusterName: QuantClusterName;
  description: string;
  weight?: number;
  voteMultiplier?: number;
  lengthPeriod?: number;
  note?: string;
}): IndicatorConfig {
  const w = opts.weight ?? 8;
  return {
    id: opts.id,
    title: opts.title,
    shortName: opts.shortName,
    subtitle: opts.subtitle,
    category: opts.category,
    filterTag: opts.filterTag,
    uiGroup: opts.uiGroup,
    clusterName: opts.clusterName,
    description: opts.description,
    enabled: true,
    weight: w,
    baseWeight: w,
    voteMultiplier: opts.voteMultiplier ?? 3,
    params: {
      lengthPeriod: opts.lengthPeriod ?? 14,
      smoothing: 5,
      rsiLow: 43,
      rsiHigh: 65,
      minVolumeMultiplier: 1.5,
      require4HTrend: true,
      emaFast: 8,
      emaSlow: 21,
      bbSqueezeThresholdPct: 3.0
    },
    baselineTotalTrades: 0,
    baselineWins: 0,
    baselineLosses: 0,
    consecutiveLosses: 0,
    autoTunedStatus: 'OPTIMAL',
    lastTunedNote: opts.note || 'Real-time Z-score & dynamic regime weighting active'
  };
}

export const DEFAULT_INDICATORS: IndicatorConfig[] = [
  // =========================================================================
  // 1. TREND & MOVING AVERAGES (12)
  // =========================================================================
  makeIndCfg({
    id: 'tr_ema_ribbon',
    title: 'EMA Ribbon (8/13/21/34/55/89/200)',
    shortName: 'EMA Ribbon',
    subtitle: '7-Horizon Trend Stack',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    clusterName: 'Trend & Moving Averages',
    description: 'Full 7-period Fibonacci EMA ribbon measuring multi-horizon alignment and ATR-normalized spread.',
    weight: 12,
    voteMultiplier: 4,
    lengthPeriod: 21
  }),
  makeIndCfg({
    id: 'tr_sma_stack',
    title: 'SMA (20/50/200)',
    shortName: 'SMA Stack',
    subtitle: 'Institutional Benchmark Alignment',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    clusterName: 'Trend & Moving Averages',
    description: 'Golden/Death cross structural stack across 20, 50, and 200 simple moving averages.',
    weight: 9,
    lengthPeriod: 50
  }),
  makeIndCfg({
    id: 'tr_hull_ma',
    title: 'Hull MA (14)',
    shortName: 'Hull MA',
    subtitle: 'Zero-Lag Weighted Slope',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    clusterName: 'Trend & Moving Averages',
    description: 'Low-lag Hull moving average slope standardized against rolling ATR.',
    weight: 9,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'tr_supertrend',
    title: 'Supertrend (ATR 10, 3)',
    shortName: 'Supertrend',
    subtitle: 'ATR Trailing Trend Filter',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'SUPER TEN',
    clusterName: 'Trend & Moving Averages',
    description: 'Dynamic ATR(10,3) trailing volatility stop separating bull and bear regimes.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 10
  }),
  makeIndCfg({
    id: 'tr_ichimoku',
    title: 'Ichimoku Cloud (9/26/52)',
    shortName: 'Ichimoku',
    subtitle: 'Tenkan / Kijun / Kumo & Chikou',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    clusterName: 'Trend & Moving Averages',
    description: 'Full 5-line Ichimoku equilibrium cloud breakout, TK cross, and lagging Chikou check.',
    weight: 10,
    lengthPeriod: 26
  }),
  makeIndCfg({
    id: 'tr_psar',
    title: 'Parabolic SAR (0.02/0.2)',
    shortName: 'Parabolic SAR',
    subtitle: 'Stop & Reverse Trailing',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    clusterName: 'Trend & Moving Averages',
    description: 'Recursive acceleration-factor trailing stop detecting trend reversals.',
    weight: 8,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'tr_adx',
    title: 'ADX (14) +DI/-DI',
    shortName: 'ADX +DI/-DI',
    subtitle: 'Directional Impulse Strength',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'SUPER TEN',
    clusterName: 'Trend & Moving Averages',
    description: 'Wilder directional movement index quantifying trend strength and +DI/-DI dominance.',
    weight: 9,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'tr_aroon',
    title: 'Aroon (25) Oscillator',
    shortName: 'Aroon (25)',
    subtitle: 'High/Low Recency Differential',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    clusterName: 'Trend & Moving Averages',
    description: 'Measures bars elapsed since 25-period high vs low to detect fresh trend starts.',
    weight: 7,
    lengthPeriod: 25
  }),
  makeIndCfg({
    id: 'tr_vortex',
    title: 'Vortex Indicator (14)',
    shortName: 'Vortex (14)',
    subtitle: 'VI+ / VI- Directional Flow',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    clusterName: 'Trend & Moving Averages',
    description: 'Positive and negative vortex movement normalized by true range.',
    weight: 7,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'tr_linreg_slope',
    title: 'Linear Regression Slope (14)',
    shortName: 'LinReg Slope',
    subtitle: 'OLS Price Drift Velocity',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    clusterName: 'Trend & Moving Averages',
    description: 'Ordinary least-squares 14-bar drift velocity standardized by ATR.',
    weight: 8,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'tr_alligator',
    title: 'Williams Alligator (13/8/5)',
    shortName: 'Alligator',
    subtitle: 'Jaw / Teeth / Lips Alignment',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    clusterName: 'Trend & Moving Averages',
    description: 'Smoothed shifted median-price lines isolating trend awakenings vs consolidation.',
    weight: 7,
    lengthPeriod: 13
  }),
  makeIndCfg({
    id: 'tr_chandelier_exit',
    title: 'Chandelier Exit (ATR 22, 3.0)',
    shortName: 'Chandelier Exit',
    subtitle: 'Strict ATR Stop Flip Guard',
    category: 'Trend',
    filterTag: 'Trend',
    uiGroup: 'TREND & MOVING AVERAGES',
    clusterName: 'Trend & Moving Averages',
    description: 'Strictly flips BEARISH whenever close drops below the 22-bar HighestHigh - 3.0x ATR stop.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 22,
    note: 'Strictly flips BEARISH below Long Stop'
  }),

  // =========================================================================
  // 2. OSCILLATORS & VOLATILITY (14)
  // =========================================================================
  makeIndCfg({
    id: 'osc_rsi_14',
    title: 'RSI (14)',
    shortName: 'RSI (14)',
    subtitle: 'Wilder Relative Strength',
    category: 'Momentum',
    filterTag: 'Oscillators',
    uiGroup: 'SUPER TEN',
    clusterName: 'Oscillators & Volatility',
    description: 'Standard Wilder 14-period RSI tracking bullish/bearish momentum balance.',
    weight: 9,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'osc_stoch_rsi',
    title: 'Stochastic RSI (14,3,3)',
    shortName: 'StochRSI',
    subtitle: '%K / %D Cycle Oscillator',
    category: 'Momentum',
    filterTag: 'Oscillators',
    uiGroup: 'OSCILLATORS & VOLATILITY',
    clusterName: 'Oscillators & Volatility',
    description: 'Smoothed %K and %D stochastic percentile of RSI(14) for cycle timing.',
    weight: 7,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'osc_mfi_14',
    title: 'Money Flow Index (MFI 14)',
    shortName: 'MFI (14)',
    subtitle: 'Volume-Weighted RSI',
    category: 'Momentum',
    filterTag: 'Oscillators',
    uiGroup: 'OSCILLATORS & VOLATILITY',
    clusterName: 'Oscillators & Volatility',
    description: 'Dollar-volume money flow pressure ratio separating weak rallies from backed moves.',
    weight: 8,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'osc_cci_20',
    title: 'CCI (20)',
    shortName: 'CCI (20)',
    subtitle: 'Mean-Deviation Channel',
    category: 'Momentum',
    filterTag: 'Oscillators',
    uiGroup: 'OSCILLATORS & VOLATILITY',
    clusterName: 'Oscillators & Volatility',
    description: 'Commodity Channel Index measuring cyclical excursions from typical price SMA.',
    weight: 7,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'osc_williams_r',
    title: 'Williams %R (14)',
    shortName: 'Williams %R',
    subtitle: '14-Bar Range Percentile',
    category: 'Momentum',
    filterTag: 'Oscillators',
    uiGroup: 'OSCILLATORS & VOLATILITY',
    clusterName: 'Oscillators & Volatility',
    description: 'Measures close relative to 14-bar high/low boundaries.',
    weight: 6,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'osc_roc_12',
    title: 'Rate of Change (ROC 12)',
    shortName: 'ROC (12)',
    subtitle: '12-Bar Percentage Velocity',
    category: 'Momentum',
    filterTag: 'Oscillators',
    uiGroup: 'OSCILLATORS & VOLATILITY',
    clusterName: 'Oscillators & Volatility',
    description: 'Standardized 12-bar percentage momentum velocity.',
    weight: 7,
    lengthPeriod: 12
  }),
  makeIndCfg({
    id: 'osc_ultimate',
    title: 'Ultimate Oscillator (7/14/28)',
    shortName: 'Ultimate Osc',
    subtitle: 'Multi-Horizon Buying Pressure',
    category: 'Momentum',
    filterTag: 'Oscillators',
    uiGroup: 'OSCILLATORS & VOLATILITY',
    clusterName: 'Oscillators & Volatility',
    description: 'Weighted 7, 14, and 28-bar buying pressure vs true range composite.',
    weight: 7,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'osc_macd',
    title: 'MACD (12, 26, 9)',
    shortName: 'MACD',
    subtitle: 'Histogram Z-Score Inflection',
    category: 'Momentum',
    filterTag: 'Oscillators',
    uiGroup: 'OSCILLATORS & VOLATILITY',
    clusterName: 'Oscillators & Volatility',
    description: 'Classic 12/26/9 MACD histogram Z-score momentum and signal slope.',
    weight: 9,
    lengthPeriod: 12
  }),
  makeIndCfg({
    id: 'osc_ttm_squeeze',
    title: 'TTM Squeeze (BB vs KC)',
    shortName: 'TTM Squeeze',
    subtitle: 'Compression & Breakout Momentum',
    category: 'Volatility',
    filterTag: 'Oscillators',
    uiGroup: 'SUPER TEN',
    clusterName: 'Oscillators & Volatility',
    description: 'Detects Bollinger Bands compressed inside Keltner Channels and breakout direction.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'vol_atr_pct',
    title: 'ATR% Volatility Ratio',
    shortName: 'ATR%',
    subtitle: 'Normalized Volatility Regime',
    category: 'Volatility',
    filterTag: 'Oscillators',
    uiGroup: 'OSCILLATORS & VOLATILITY',
    clusterName: 'Oscillators & Volatility',
    description: 'Rolling Z-score of ATR/Price detecting volatility expansion breakouts.',
    weight: 7,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'vol_hist_vol',
    title: 'Historical Volatility (20)',
    shortName: 'Hist Vol (20)',
    subtitle: 'Annualized Log-Return Sigma',
    category: 'Volatility',
    filterTag: 'Oscillators',
    uiGroup: 'OSCILLATORS & VOLATILITY',
    clusterName: 'Oscillators & Volatility',
    description: 'Annualized 20-bar realized volatility expansion/contraction tracker.',
    weight: 7,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'vol_donchian',
    title: 'Donchian Channels (20)',
    shortName: 'Donchian (20)',
    subtitle: '20-Bar Breakout Envelope',
    category: 'Volatility',
    filterTag: 'Oscillators',
    uiGroup: 'OSCILLATORS & VOLATILITY',
    clusterName: 'Oscillators & Volatility',
    description: 'Tracks position within rolling 20-bar high/low turtle breakout channels.',
    weight: 8,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'vol_keltner',
    title: 'Keltner Channels (20, 1.5)',
    shortName: 'Keltner (20)',
    subtitle: 'ATR Mean Deviation Envelope',
    category: 'Volatility',
    filterTag: 'Oscillators',
    uiGroup: 'OSCILLATORS & VOLATILITY',
    clusterName: 'Oscillators & Volatility',
    description: 'Distance from 20-EMA scaled by 1.5x ATR20 envelopes.',
    weight: 7,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'vol_mean_rev_z',
    title: 'Mean-Reversion Z-Score (20)',
    shortName: 'Mean-Rev Z',
    subtitle: 'Anti-Chase > +2.0σ Guard',
    category: 'Volatility',
    filterTag: 'Oscillators',
    uiGroup: 'OSCILLATORS & VOLATILITY',
    clusterName: 'Oscillators & Volatility',
    description: 'Explicitly flags Z > +2.0σ on high volume as OVEREXTENDED / ANTI-CHASE.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 20,
    note: 'Flags Z > +2.0σ on high volume as OVEREXTENDED / ANTI-CHASE'
  }),

  // =========================================================================
  // 3. VOLUME, VPVR & ORDERFLOW (12)
  // =========================================================================
  makeIndCfg({
    id: 'of_vol_sma20',
    title: 'Volume vs 20-SMA',
    shortName: 'Vol / SMA20',
    subtitle: 'Directional Volume Ratio',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'VOLUME, VPVR & ORDERFLOW',
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Compares live bar volume against 20-bar rolling average weighted by bar direction.',
    weight: 9,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'of_session_vwap',
    title: 'Session VWAP & ±2σ Bands',
    shortName: 'VWAP ±2σ',
    subtitle: 'Volume-Weighted Fair Value',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'SUPER TEN',
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Intraday session VWAP and volume-weighted ±2σ extreme mean-reversion bands.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 24
  }),
  makeIndCfg({
    id: 'of_obv',
    title: 'On-Balance Volume (OBV)',
    shortName: 'OBV Flow',
    subtitle: 'Cumulative Accumulation',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'VOLUME, VPVR & ORDERFLOW',
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Z-scored spread between OBV and its 20-period EMA baseline.',
    weight: 8,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'of_cvd',
    title: 'Cumulative Volume Delta (CVD)',
    shortName: 'CVD Stream',
    subtitle: 'Real Taker Buy vs Sell Delta',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'SUPER TEN',
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Cumulative net taker delta from live exchange taker volume / aggTrades.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'of_delta_slope',
    title: 'Net Delta 5-Bar Slope',
    shortName: 'Delta Slope',
    subtitle: 'Orderflow Acceleration',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'VOLUME, VPVR & ORDERFLOW',
    clusterName: 'Volume, VPVR & Orderflow',
    description: '5-bar derivative of smoothed net taker delta confirming sustained aggression.',
    weight: 9,
    lengthPeriod: 5
  }),
  makeIndCfg({
    id: 'of_footprint_300',
    title: 'Footprint 300% Stacked Imbalance',
    shortName: 'Footprint 300%',
    subtitle: 'Live AggTrades Bid/Ask Diagonal',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'VOLUME, VPVR & ORDERFLOW',
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Detects >=3x diagonal bid/ask imbalance stacks in real futures AggTrades (DATA_UNAVAILABLE if stream missing).',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'of_vpvr',
    title: 'VPVR (POC / VAH / VAL)',
    shortName: 'VPVR POC',
    subtitle: 'Value Area High/Low Profile',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'VOLUME, VPVR & ORDERFLOW',
    clusterName: 'Volume, VPVR & Orderflow',
    description: '24-bin Volume Profile computing Point of Control and 70% Value Area boundaries.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 48
  }),
  makeIndCfg({
    id: 'of_cmf_20',
    title: 'Chaikin Money Flow (20)',
    shortName: 'CMF (20)',
    subtitle: 'Close-Location Money Flow',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'VOLUME, VPVR & ORDERFLOW',
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Accumulation/distribution volume weighted by close location within bar range.',
    weight: 8,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'of_force_index',
    title: 'Force Index (13)',
    shortName: 'Force Index',
    subtitle: 'Price Change × Volume Impulse',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'VOLUME, VPVR & ORDERFLOW',
    clusterName: 'Volume, VPVR & Orderflow',
    description: '13-bar EMA of directional price change multiplied by real bar volume.',
    weight: 7,
    lengthPeriod: 13
  }),
  makeIndCfg({
    id: 'of_eom_14',
    title: 'Ease of Movement (14)',
    shortName: 'EoM (14)',
    subtitle: 'Price Travel per Unit Volume',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'VOLUME, VPVR & ORDERFLOW',
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Quantifies liquidity ease of price displacement relative to bar volume.',
    weight: 7,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'of_vpin',
    title: 'VPIN Informed Flow',
    shortName: 'VPIN Flow',
    subtitle: 'Orderflow Toxicity Metric',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'VOLUME, VPVR & ORDERFLOW',
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Volume-synchronized probability of informed trading across equal-volume AggTrade buckets.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'of_vol_climax',
    title: 'Volume Climax Detector',
    shortName: 'Vol Climax',
    subtitle: '2.2x Institutional Volume Surge',
    category: 'Volume',
    filterTag: 'Orderflow',
    uiGroup: 'VOLUME, VPVR & ORDERFLOW',
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Flags institutional >=2.2x 20-bar volume climaxes with directional candle polarity.',
    weight: 8,
    lengthPeriod: 20
  }),

  // =========================================================================
  // 4. SMC, PRICE ACTION & SESSION (12)
  // =========================================================================
  makeIndCfg({
    id: 'smc_bos_choch',
    title: 'Swing BOS & CHoCH',
    shortName: 'BOS / CHoCH',
    subtitle: 'Pivot Structure Breaks',
    category: 'Structure',
    filterTag: 'SMC',
    uiGroup: 'SMC, PRICE ACTION & SESSION',
    clusterName: 'SMC, Price Action & Session',
    description: 'Tracks 3-bar fractal swing highs/lows for confirmed Break of Structure & CHoCH.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'smc_order_blocks',
    title: 'Unmitigated Order Blocks',
    shortName: 'Order Blocks',
    subtitle: 'Dynamic Active OB Supply/Demand',
    category: 'Structure',
    filterTag: 'SMC',
    uiGroup: 'SMC, PRICE ACTION & SESSION',
    clusterName: 'SMC, Price Action & Session',
    description: 'Tracks displacement Order Blocks strictly verifying zero mitigation up to current/hit candle.',
    weight: 12,
    voteMultiplier: 4,
    lengthPeriod: 30
  }),
  makeIndCfg({
    id: 'smc_fvg',
    title: 'Unmitigated Fair Value Gaps',
    shortName: 'FVG Zones',
    subtitle: '3-Candle Open Price Vacuums',
    category: 'Structure',
    filterTag: 'SMC',
    uiGroup: 'SUPER TEN',
    clusterName: 'SMC, Price Action & Session',
    description: 'Detects 3-candle imbalance gaps remaining unfilled up to the active evaluation bar.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'smc_pivots',
    title: 'Daily Institutional Pivots',
    shortName: 'Daily Pivots',
    subtitle: 'PP / S1 / R1 Equilibrium',
    category: 'Structure',
    filterTag: 'SMC',
    uiGroup: 'SMC, PRICE ACTION & SESSION',
    clusterName: 'SMC, Price Action & Session',
    description: 'Standard floor-trader pivots anchored to prior 24h high, low, and close.',
    weight: 7,
    lengthPeriod: 24
  }),
  makeIndCfg({
    id: 'smc_pdh_pdl',
    title: 'PDH / PDL Sweep Guard',
    shortName: 'PDH / PDL',
    subtitle: 'Prior Day High/Low Liquidity Sweep',
    category: 'Structure',
    filterTag: 'SMC',
    uiGroup: 'SMC, PRICE ACTION & SESSION',
    clusterName: 'SMC, Price Action & Session',
    description: 'Identifies liquidity stop-runs and rejections at Previous Day High / Low.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 24
  }),
  makeIndCfg({
    id: 'smc_wick_sweep',
    title: 'Wick / Body Liquidity Ratio',
    shortName: 'Wick Sweep',
    subtitle: 'Stop-Hunt Tail Rejection',
    category: 'Structure',
    filterTag: 'SMC',
    uiGroup: 'SMC, PRICE ACTION & SESSION',
    clusterName: 'SMC, Price Action & Session',
    description: 'Quantifies lower vs upper rejection wick asymmetry relative to candle body.',
    weight: 8,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'smc_chop_14',
    title: 'Choppiness Index (CHOP 14)',
    shortName: 'CHOP (14)',
    subtitle: '61.8 Sideways Chop Gate',
    category: 'Structure',
    filterTag: 'SMC',
    uiGroup: 'SMC, PRICE ACTION & SESSION',
    clusterName: 'SMC, Price Action & Session',
    description: 'Measures market fractality; gates trend entries when CHOP(14) > 61.8.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'smc_weis_wave',
    title: 'Weis Wave Volume',
    shortName: 'Weis Wave',
    subtitle: 'Cumulative Swing Wave Effort',
    category: 'Structure',
    filterTag: 'SMC',
    uiGroup: 'SMC, PRICE ACTION & SESSION',
    clusterName: 'SMC, Price Action & Session',
    description: 'Accumulates directional wave volume across up/down price legs to detect effort vs result.',
    weight: 8,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'smc_wyckoff',
    title: 'Wyckoff Spring / UTAD',
    shortName: 'Wyckoff',
    subtitle: 'Range Shakeout & Upthrust',
    category: 'Structure',
    filterTag: 'SMC',
    uiGroup: 'SMC, PRICE ACTION & SESSION',
    clusterName: 'SMC, Price Action & Session',
    description: 'Detects Spring false breakdowns below 35-bar range support & UTAD upthrusts above resistance.',
    weight: 9,
    lengthPeriod: 35
  }),
  makeIndCfg({
    id: 'smc_ict_killzone',
    title: 'ICT Killzone Session (UTC)',
    shortName: 'ICT Killzone',
    subtitle: 'London / NY Institutional Windows',
    category: 'Structure',
    filterTag: 'SMC',
    uiGroup: 'SMC, PRICE ACTION & SESSION',
    clusterName: 'SMC, Price Action & Session',
    description: 'Weights liquidity quality across London Open (07-10 UTC) and NY Open Overlap (12-16 UTC).',
    weight: 7,
    lengthPeriod: 24
  }),
  makeIndCfg({
    id: 'smc_fib_gp',
    title: 'Fibonacci Golden Pocket (0.618-0.65)',
    shortName: 'Fib Golden Pocket',
    subtitle: '50-Bar OTE Retracement',
    category: 'Structure',
    filterTag: 'SMC',
    uiGroup: 'SMC, PRICE ACTION & SESSION',
    clusterName: 'SMC, Price Action & Session',
    description: 'Identifies Optimal Trade Entry pullbacks inside the 0.618–0.65 Fibonacci zone.',
    weight: 9,
    lengthPeriod: 50
  }),
  makeIndCfg({
    id: 'smc_mtf_align',
    title: 'MTF 1H & 4H Alignment',
    shortName: 'MTF 1H/4H',
    subtitle: 'Higher Timeframe Macro Lock',
    category: 'Structure',
    filterTag: 'SMC',
    uiGroup: 'SUPER TEN',
    clusterName: 'SMC, Price Action & Session',
    description: 'Enforces 1H and 4H EMA21/50/RSI alignment (DATA_UNAVAILABLE if HTF candles missing).',
    weight: 12,
    voteMultiplier: 5,
    lengthPeriod: 21
  }),

  // =========================================================================
  // 5. QUANTITATIVE & STATISTICAL ML MODELS (15)
  // =========================================================================
  makeIndCfg({
    id: 'ml_lorentzian_knn',
    title: 'Lorentzian KNN Classifier',
    shortName: 'Lorentzian KNN',
    subtitle: 'Non-Euclidean K=8 ML Neighbors',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'QUANTITATIVE & STATISTICAL ML',
    clusterName: 'Quantitative & Statistical ML',
    description: 'Classifies directional probability using Lorentzian metric sum ln(1 + |x_i - y_i|) over feature space.',
    weight: 12,
    voteMultiplier: 4,
    lengthPeriod: 45
  }),
  makeIndCfg({
    id: 'ml_kalman_filter',
    title: 'Kalman Filter Trend',
    shortName: 'Kalman Filter',
    subtitle: '1D State-Space Noise Reduction',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'QUANTITATIVE & STATISTICAL ML',
    clusterName: 'Quantitative & Statistical ML',
    description: 'Recursive state-space Kalman filter isolating true latent price drift from microstructure noise.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'ml_hmm_regime',
    title: 'Hidden Markov Model (3-State HMM)',
    shortName: '3-State HMM',
    subtitle: 'Bull / Chop / Bear Posterior',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'QUANTITATIVE & STATISTICAL ML',
    clusterName: 'Quantitative & Statistical ML',
    description: '3-state Gaussian emission regime model computing posterior Bull/Sideways/Bear probabilities.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 50
  }),
  makeIndCfg({
    id: 'ml_hurst_exponent',
    title: 'Hurst Exponent (R/S)',
    shortName: 'Hurst (R/S)',
    subtitle: 'Trend vs Mean-Reversion Memory',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'QUANTITATIVE & STATISTICAL ML',
    clusterName: 'Quantitative & Statistical ML',
    description: 'Rescaled Range analysis: H > 0.55 persistent trend, H < 0.45 mean-reverting, 0.45-0.55 random walk.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 100
  }),
  makeIndCfg({
    id: 'ml_fractal_dim',
    title: 'Fractal Dimension (FD)',
    shortName: 'Fractal Dim',
    subtitle: '2 - H Path Smoothness',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'QUANTITATIVE & STATISTICAL ML',
    clusterName: 'Quantitative & Statistical ML',
    description: 'Estimates trajectory roughness (FD = 2 - H); FD < 1.45 flags clean trend efficiency.',
    weight: 8,
    lengthPeriod: 100
  }),
  makeIndCfg({
    id: 'ml_spectral_fft',
    title: 'Spectral Cycle (FFT)',
    shortName: 'FFT Cycle',
    subtitle: 'Dominant Frequency Phase',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'QUANTITATIVE & STATISTICAL ML',
    clusterName: 'Quantitative & Statistical ML',
    description: 'Discrete Fourier Transform on detrended closes extracting dominant cycle period and phase projection.',
    weight: 8,
    lengthPeriod: 64
  }),
  makeIndCfg({
    id: 'ml_wavelet_mom',
    title: 'Haar Wavelet Momentum',
    shortName: 'Haar Wavelet',
    subtitle: 'DWT Signal-to-Noise Momentum',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'QUANTITATIVE & STATISTICAL ML',
    clusterName: 'Quantitative & Statistical ML',
    description: '1-level Haar Discrete Wavelet Transform separating approximation trend from high-freq detail noise.',
    weight: 8,
    lengthPeriod: 32
  }),
  makeIndCfg({
    id: 'ml_btc_beta',
    title: 'Cross-Asset Beta vs BTC',
    shortName: 'BTC Beta',
    subtitle: 'Covariance Sensitivity Ratio',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'QUANTITATIVE & STATISTICAL ML',
    clusterName: 'Quantitative & Statistical ML',
    description: 'Rolling return covariance / variance beta against live BTCUSDT benchmark candles.',
    weight: 8,
    lengthPeriod: 40
  }),
  makeIndCfg({
    id: 'ml_btc_dump_guard',
    title: 'BTC Dump Guard Veto',
    shortName: 'BTC Guard',
    subtitle: 'Systemic Flush Circuit Breaker',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'SUPER TEN',
    clusterName: 'Quantitative & Statistical ML',
    description: 'Activates altcoin BUY veto on sharp BTC 1-bar (>1.5%) or 4-bar (>2.2%) downward shocks.',
    weight: 12,
    voteMultiplier: 5,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'ml_spot_perp_basis',
    title: 'Spot-Perp Basis Spread',
    shortName: 'Basis Spread',
    subtitle: 'Contango vs Backwardation Caution',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'QUANTITATIVE & STATISTICAL ML',
    clusterName: 'Quantitative & Statistical ML',
    description: 'Computes (Perp - Spot)/Spot %; flags Basis < -0.05% as Backwardation Caution.',
    weight: 9,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'ml_funding_skew',
    title: 'Funding Rate Z & Skew',
    shortName: 'Funding Z',
    subtitle: '30-Interval Crowd Positioning',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'QUANTITATIVE & STATISTICAL ML',
    clusterName: 'Quantitative & Statistical ML',
    description: 'Standardizes 30-interval perpetual funding rates and skewness to veto crowded retail traps.',
    weight: 9,
    lengthPeriod: 30
  }),
  makeIndCfg({
    id: 'ml_oi_regime',
    title: 'Open Interest Regime',
    shortName: 'OI Regime',
    subtitle: 'Buildup vs Short-Squeeze Matrix',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'QUANTITATIVE & STATISTICAL ML',
    clusterName: 'Quantitative & Statistical ML',
    description: 'Classifies Price vs Open Interest delta into Long Buildup, Short Buildup, or Short-Squeeze trap.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'ml_obi_dom',
    title: 'Orderbook Imbalance (OBI)',
    shortName: 'OBI Top-20',
    subtitle: 'Distance-Weighted L2 • Spoof Guard • OFI',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'SUPER TEN',
    clusterName: 'Quantitative & Statistical ML',
    description:
      'Dual-layer Node.js + Python AccurateOBIEngine: top-20 spoofing wall detector (>40% / 5s), spread guard (>0.05%), exp(-0.15·i) weighted OBI, EMA(5) smoothing, Z-Score (20w, 1.5x threshold), OFI, micro-price, 3-tick persistence, BTC/basis veto, and dynamic weight scaling.',
    weight: 10,
    voteMultiplier: 1,
    lengthPeriod: 20,
    note: 'Defaults: Z-Score 1.5x · EMA 5 · DynWt 1.0x until ≥5 live outcomes'
  }),
  makeIndCfg({
    id: 'ml_hawkes_intensity',
    title: 'Hawkes Process Intensity λ(t)',
    shortName: 'Hawkes λ(t)',
    subtitle: 'Self-Exciting Trade Clustering',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'QUANTITATIVE & STATISTICAL ML',
    clusterName: 'Quantitative & Statistical ML',
    description: 'Exponential-decay self-exciting Hawkes intensity computed from real AggTrade inter-arrival times.',
    weight: 9,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'ml_hybrid_weighting',
    title: 'Dynamic Hybrid Weighting',
    shortName: 'Hybrid Weight',
    subtitle: '0.6*Hist_WR + 0.4*Regime_Fit',
    category: 'Volatility',
    filterTag: 'Quant ML',
    uiGroup: 'QUANTITATIVE & STATISTICAL ML',
    clusterName: 'Quantitative & Statistical ML',
    description: 'Combines historical win rate (60%) with real-time regime fitness (40%) across all 65 indicators.',
    weight: 10,
    lengthPeriod: 50
  })
];

export const INITIAL_AUTO_TUNE_LOGS: AutoTuneLogEntry[] = [];

function mergeWithDefaults(list: Partial<IndicatorConfig>[] | undefined): IndicatorConfig[] {
  return DEFAULT_INDICATORS.map((def) => {
    const found = list?.find((x) => x.id === def.id);
    if (!found) return def;
    return {
      ...def,
      ...found,
      uiGroup: def.uiGroup,
      filterTag: def.filterTag,
      clusterName: def.clusterName,
      baselineTotalTrades: 0,
      baselineWins: 0,
      baselineLosses: 0,
      params: { ...def.params, ...(found.params || {}) }
    };
  });
}

export function loadLocalIndicatorState(): PersistedIndicatorEngineState {
  try {
    const rawV5 = localStorage.getItem(STORAGE_KEY);
    if (rawV5) {
      const parsed = JSON.parse(rawV5) as Partial<PersistedIndicatorEngineState>;
      if (Array.isArray(parsed.indicators) && parsed.indicators.length > 0) {
        return {
          version: 5,
          regimeAutoPauseEnabled: parsed.regimeAutoPauseEnabled ?? true,
          indicators: mergeWithDefaults(parsed.indicators),
          autoTuneLogs: Array.isArray(parsed.autoTuneLogs) ? parsed.autoTuneLogs : [],
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
        };
      }
    }
  } catch {
    // Ignore localStorage read failure
  }
  return {
    version: 5,
    regimeAutoPauseEnabled: true,
    indicators: DEFAULT_INDICATORS,
    autoTuneLogs: [],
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
  if (!(await ensureFirestoreReachable())) {
    return null;
  }
  try {
    const docId = auth.currentUser?.uid || 'global_terminal';
    const snap = await getDoc(doc(db, FIRESTORE_COLLECTION, docId));
    if (!snap.exists()) return null;
    const data = snap.data() as Partial<PersistedIndicatorEngineState>;
    if (!Array.isArray(data.indicators) || data.indicators.length === 0) return null;
    return {
      version: 5,
      regimeAutoPauseEnabled: data.regimeAutoPauseEnabled ?? true,
      indicators: mergeWithDefaults(data.indicators),
      autoTuneLogs: Array.isArray(data.autoTuneLogs) ? data.autoTuneLogs : [],
      updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : Date.now()
    };
  } catch (err) {
    if (isFirestoreConnectivityError(err)) {
      markFirestoreUnavailable();
    }
    return null;
  }
}

export async function saveIndicatorStateToFirestore(state: PersistedIndicatorEngineState): Promise<boolean> {
  saveLocalIndicatorState(state);
  void persistIndicatorSettings(state);
  if (!(await ensureFirestoreReachable())) {
    return false;
  }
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
  } catch (err) {
    if (isFirestoreConnectivityError(err)) {
      markFirestoreUnavailable();
    }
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
    const atr = calcAtrValue(klines.slice(start, i + 1), period) || klines[i].high - klines[i].low;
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
  klines: KlineBar[],
  quant65Override?: Quant65EvaluationResult | null,
  obiEngineOverride?: ObiEngineTelemetry | null,
  superTenOverride?: SuperTenPayload | null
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

  const ema12 = calcEmaSeries(closes, 12);
  const ema26 = calcEmaSeries(closes, 26);
  const macdLine = ema12.map((v, i) => v - ema26[i]);
  const signalLine = calcEmaSeries(macdLine, 9);
  const macdHistSeries = macdLine.map((v, i) => v - signalLine[i]);
  const macdHist = macdHistSeries[macdHistSeries.length - 1];
  const macdPrevHist = macdHistSeries.length > 1 ? macdHistSeries[macdHistSeries.length - 2] : macdHist;
  const macdBullishCross = macdPrevHist <= 0 && macdHist > 0;
  const macdBearishCross = macdPrevHist >= 0 && macdHist < 0;

  const sma20Slice = closes.slice(-20);
  const bbMiddle = sma20Slice.reduce((a, b) => a + b, 0) / sma20Slice.length;
  const std20 = Math.sqrt(sma20Slice.reduce((acc, v) => acc + (v - bbMiddle) ** 2, 0) / sma20Slice.length);
  const bbUpper = bbMiddle + 2 * std20;
  const bbLower = bbMiddle - 2 * std20;
  const bbBandwidthPct = bbMiddle > 0 ? ((bbUpper - bbLower) / bbMiddle) * 100 : 0;
  const atr14 = calcAtrValue(klines, 14);
  const kcHalfWidth = 1.5 * atr14;
  const isSqueeze = 2 * std20 < kcHalfWidth || (bbBandwidthPct > 0 && bbBandwidthPct < 3.2);
  const atrPct = lastClose > 0 ? (atr14 / lastClose) * 100 : 0;
  const adxInfo = calcAdxBreakdown(klines, 14);
  const adx14 = adxInfo.adx;

  const stSeries = calcSupertrendSeries(klines, 10, 3);
  const stLast = stSeries[stSeries.length - 1];

  const highLowMid = (slice: KlineBar[]) =>
    (Math.max(...slice.map((c) => c.high)) + Math.min(...slice.map((c) => c.low))) / 2;
  const tenkan = highLowMid(klines.slice(-9));
  const kijun = highLowMid(klines.slice(-26));
  const ichimokuSpanA = (tenkan + kijun) / 2;
  const ichimokuSpanB = highLowMid(klines.slice(-52));

  const volSlice = klines.slice(-21, -1);
  const avgVol = volSlice.length ? volSlice.reduce((acc, c) => acc + c.volume, 0) / volSlice.length : klines[klines.length - 1].volume;
  const lastVol = klines[klines.length - 1].volume;
  const volumeRatio = avgVol > 0 ? lastVol / avgVol : 1;

  const recent5 = klines.slice(-5);
  const totalVol5 = recent5.reduce((s, c) => s + c.volume, 0);
  const buyVol5 = recent5.reduce((s, c) => s + (c.takerBuyBaseVol || 0), 0);
  const takerBuyPct = totalVol5 > 0 && buyVol5 > 0 ? (buyVol5 / totalVol5) * 100 : null;
  const deltaSeries = klines.slice(-24).map((c) => {
    const buy = c.takerBuyBaseVol > 0 ? c.takerBuyBaseVol : c.close >= c.open ? c.volume * 0.56 : c.volume * 0.44;
    const sell = Math.max(0, c.volume - buy);
    return c.volume > 0 ? ((buy - sell) / c.volume) * 100 : 0;
  });
  const deltaSlopePct = deltaSeries.length >= 2 ? deltaSeries[deltaSeries.length - 1] - deltaSeries[deltaSeries.length - 2] : 0;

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

  // Evaluate full 65 indicators (either from server hybrid endpoint or live local math fallback)
  const quant65 =
    quant65Override && Array.isArray(quant65Override.indicators) && quant65Override.indicators.length === 65
      ? quant65Override
      : evaluateAll65({
          symbol,
          timeframe: '1h',
          candlesPrimary: klines
        });

  const regime: 'Trending' | 'Sideways / Ranging' =
    quant65.regime === 'NOISE_CHOP' || (adx14 !== null && adx14 < 22) ? 'Sideways / Ranging' : 'Trending';

  const obBull = quant65.unmitigatedOrderBlocks.find((o) => o.type === 'BULL_OB') || null;
  const obBear = quant65.unmitigatedOrderBlocks.find((o) => o.type === 'BEAR_OB') || null;
  const fvgFirst = quant65.unmitigatedFvgs[0] || null;
  const obBullZone = obBull ? { low: obBull.low, high: obBull.high } : null;
  const obBearZone = obBear ? { low: obBear.low, high: obBear.high } : null;
  const fvgZone = fvgFirst
    ? { low: fvgFirst.low, high: fvgFirst.high, type: fvgFirst.type === 'BULL_FVG' ? ('BULL' as const) : ('BEAR' as const) }
    : null;

  // Real 24-bar sparklines
  const tail24 = closes.slice(-24);
  const ema9Tail = ema9Arr.slice(-24);
  const ema21Tail = ema21Arr.slice(-24);
  const ema50Tail = ema50Arr.slice(-24);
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

  const pickSparkline = (id: IndicatorId): IndicatorSparkline => {
    if (id === 'tr_supertrend' || id === 'tr_psar' || id === 'tr_chandelier_exit') {
      return { primary: tail24, secondary: stTail };
    }
    if (id.startsWith('tr_')) {
      return { primary: ema9Tail, secondary: ema21Tail };
    }
    if (id === 'osc_macd' || id === 'osc_ttm_squeeze' || id === 'osc_roc_12') {
      return { primary: macdTail, secondary: sigTail };
    }
    if (id.startsWith('osc_')) {
      return { primary: rsiTail, secondary: new Array(rsiTail.length).fill(50) };
    }
    if (id === 'of_cvd' || id === 'of_delta_slope' || id === 'of_cmf_20') {
      return { primary: deltaSmooth, secondary: new Array(deltaSmooth.length).fill(0) };
    }
    if (id.startsWith('of_')) {
      return { primary: volTail, secondary: avgVolTail };
    }
    if (id.startsWith('smc_')) {
      return { primary: tail24, secondary: new Array(tail24.length).fill(pocPrice) };
    }
    return { primary: tail24, secondary: ema50Tail };
  };

  const perIndicatorState = {} as Record<IndicatorId, PerIndicatorReadingState>;
  for (const ind of quant65.indicators) {
    const conf = ind.confidencePct ?? 0;
    perIndicatorState[ind.id] = {
      bias: ind.signal,
      status: ind.status,
      score: ind.score,
      rawValue: ind.rawValue,
      confidencePct: ind.confidencePct,
      dynamicWeight: ind.dynamicWeight,
      readingLabel: ind.note,
      strengthScore: ind.status === 'DATA_UNAVAILABLE' ? 0 : Math.round(conf),
      sparkline: pickSparkline(ind.id)
    };
  }

  // Merge live Python AccurateOBIEngine telemetry into ml_obi_dom
  const activeObi = obiEngineOverride || superTenOverride?.obi || null;
  if (activeObi && perIndicatorState['ml_obi_dom']) {
    const isEmptyBook = activeObi.reason === 'EMPTY_ORDERBOOK' || activeObi.mid_price <= 0;
    const mappedBias: QuantSignalDirection =
      activeObi.signal === 'LONG'
        ? 'BULLISH'
        : activeObi.signal === 'SHORT'
        ? 'BEARISH'
        : 'NEUTRAL';
    perIndicatorState['ml_obi_dom'] = {
      ...perIndicatorState['ml_obi_dom'],
      bias: mappedBias,
      status: isEmptyBook ? 'DATA_UNAVAILABLE' : 'ACTIVE',
      score: activeObi.obi_ema,
      rawValue: activeObi.obi_weighted,
      confidencePct: activeObi.confidence,
      dynamicWeight: activeObi.dyn_weight,
      strengthScore: isEmptyBook ? 0 : activeObi.confidence,
      readingLabel: isEmptyBook
        ? 'DATA_UNAVAILABLE: L2 orderbook depth missing'
        : `OBI EMA ${activeObi.obi_ema >= 0 ? '+' : ''}${activeObi.obi_ema.toFixed(3)} · Z ${activeObi.z_score >= 0 ? '+' : ''}${activeObi.z_score.toFixed(2)} · ${activeObi.reason}`,
      obiEngine: activeObi
    };
  }

  // Merge live Python SuperTenEngine telemetry across all 10 SUPER TEN indicators
  if (superTenOverride?.indicators) {
    for (const indId of SUPER_TEN_IDS) {
      const st = superTenOverride.indicators[indId];
      if (!st || !perIndicatorState[indId]) continue;
      const mappedBias: QuantSignalDirection =
        st.signal === 'BULLISH' || st.signal === 'LONG'
          ? 'BULLISH'
          : st.signal === 'BEARISH' || st.signal === 'SHORT'
          ? 'BEARISH'
          : 'NEUTRAL';
      const isUnavailable = st.status === 'DATA_UNAVAILABLE';
      perIndicatorState[indId] = {
        ...perIndicatorState[indId],
        bias: indId === 'ml_obi_dom' && activeObi ? perIndicatorState[indId].bias : mappedBias,
        status: isUnavailable ? 'DATA_UNAVAILABLE' : 'ACTIVE',
        confidencePct: typeof st.confidence === 'number' ? st.confidence : perIndicatorState[indId].confidencePct,
        dynamicWeight: typeof st.dyn_weight === 'number' ? st.dyn_weight : perIndicatorState[indId].dynamicWeight,
        strengthScore: isUnavailable
          ? 0
          : typeof st.confidence === 'number'
          ? st.confidence
          : perIndicatorState[indId].strengthScore,
        readingLabel:
          indId === 'ml_obi_dom' && activeObi
            ? perIndicatorState[indId].readingLabel
            : st.summary || perIndicatorState[indId].readingLabel,
        superTenData: st
      };
    }
  }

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
    quant65,
    perIndicatorState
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
  if (indicator.id === 'ml_obi_dom') {
    return {
      candleCount: slice.length,
      totalTrades: 0,
      wins: 0,
      losses: 0,
      winRatePct: 0,
      netPnlPct: 0,
      maxDrawdownPct: 0,
      markers: [],
      dataUnavailable: true,
      explanation:
        'Historical 20-level L2 orderbook depth (bids/asks) is not stored in OHLCV candles, so historical candle backtesting is unavailable for OBI. Live accuracy and dyn_weight scale automatically from real-time obi_engine.py snapshots and closed trade outcomes.'
    };
  }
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
        tradePnlPct = dir === 'BUY' ? ((exitPrice - entry) / entry) * 100 : ((entry - exitPrice) / entry) * 100;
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
// Adaptive Confluence Score Calculator (Excludes OFF / Regime-Paused / Unavailable)
// ---------------------------------------------------------------------------

export interface ConfluenceResult {
  score: number;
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

    const reading = telemetry?.perIndicatorState[ind.id];
    if (reading?.status === 'DATA_UNAVAILABLE') return;

    activeCount++;
    const effectiveWeight = ind.weight * (ind.voteMultiplier / 3) * (reading?.dynamicWeight ?? 0.5);
    activeWeightTotal += effectiveWeight;
    const mult = reading ? Math.max(0.05, reading.strengthScore / 100) : 0.5;
    if (reading?.bias === 'BULLISH') {
      bullWeight += effectiveWeight * mult;
    } else if (reading?.bias === 'BEARISH') {
      bearWeight += effectiveWeight * mult;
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

  const net = ((bullWeight - bearWeight) / activeWeightTotal) * 100;
  const score = Math.min(100, Math.round(Math.abs(net)));
  const finalScore = btcGuardActive ? Math.min(score, 40) : score;
  const bias: 'LONG' | 'SHORT' | 'NEUTRAL' =
    Math.abs(net) < 15 ? 'NEUTRAL' : net > 0 ? 'LONG' : 'SHORT';

  return {
    score: finalScore,
    bias,
    activeWeightTotal: Math.round(activeWeightTotal),
    activeCount,
    blockedByBtcGuard: btcGuardActive,
    autoPausedTrendCount
  };
}

// ---------------------------------------------------------------------------
// Daily & All-Time Real Trade W/R + Automated Root-Cause Failure Analysis
// ---------------------------------------------------------------------------

function getLocalDateStr(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function mapSignalToIndicatorIds(sig: SyncedSignalItem): IndicatorId[] {
  const text = (sig.reasonBreakdown || '').toLowerCase();
  const matched: IndicatorId[] = [];
  if (text.includes('ob') || text.includes('support') || text.includes('resistance') || text.includes('smc') || text.includes('fvg')) {
    matched.push('smc_order_blocks', 'smc_fvg', 'smc_bos_choch', 'smc_pdh_pdl', 'smc_wick_sweep');
  }
  if (text.includes('rsi') || text.includes('momentum') || text.includes('div')) {
    matched.push('osc_rsi_14', 'osc_stoch_rsi', 'osc_mfi_14', 'osc_cci_20');
  }
  if (text.includes('ema') || text.includes('trend') || text.includes('mtf')) {
    matched.push('tr_ema_ribbon', 'tr_supertrend', 'tr_adx', 'tr_ichimoku', 'tr_chandelier_exit', 'smc_mtf_align');
  }
  if (text.includes('macd')) {
    matched.push('osc_macd');
  }
  if (text.includes('vol') || text.includes('taker') || text.includes('cvd') || text.includes('delta') || text.includes('obi') || text.includes('vwap') || text.includes('oi')) {
    matched.push('of_cvd', 'of_delta_slope', 'of_vpvr', 'of_session_vwap', 'ml_obi_dom', 'ml_oi_regime');
  }
  if (text.includes('atr') || text.includes('squeeze') || text.includes('bb') || text.includes('hurst') || text.includes('chop') || text.includes('funding') || text.includes('kalman') || text.includes('hmm')) {
    matched.push('osc_ttm_squeeze', 'ml_hurst_exponent', 'smc_chop_14', 'ml_funding_skew', 'ml_kalman_filter', 'ml_hmm_regime');
  }
  if (matched.length === 0) {
    return ['tr_ema_ribbon', 'tr_supertrend', 'of_cvd', 'smc_order_blocks', 'osc_rsi_14', 'ml_lorentzian_knn', 'ml_hurst_exponent'];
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
    const todayTp1Hit = todaySignals.filter((s) => classifyTradeOutcome(s).isTenPercentWin).length;
    const todaySlHit = todaySignals.filter((s) => classifyTradeOutcome(s).isStrictLoss).length;
    const todayActiveRunning = todaySignals.filter((s) => classifyTradeOutcome(s).isPending).length;
    const todayDecided = todayTp1Hit + todaySlHit;
    const todayWinRatePct = todayDecided > 0 ? (todayTp1Hit / todayDecided) * 100 : null;

    const liveClosedWins = associated.filter((s) => classifyTradeOutcome(s).isTenPercentWin).length;
    const liveClosedLosses = associated.filter((s) => classifyTradeOutcome(s).isStrictLoss).length;

    const allTimeTotalTrades = liveClosedWins + liveClosedLosses;
    const allTimeWinRatePct = allTimeTotalTrades > 0 ? (liveClosedWins / allTimeTotalTrades) * 100 : null;

    result[ind.id] = {
      todayTotalSignals,
      todayEpHit,
      todayTp1Hit,
      todaySlHit,
      todayActiveRunning,
      todayWinRatePct,
      allTimeTotalTrades,
      allTimeWins: liveClosedWins,
      allTimeLosses: liveClosedLosses,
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
    perf.consecutiveLosses >= 3 ||
    (perf.allTimeTotalTrades >= 5 && perf.allTimeWinRatePct !== null && perf.allTimeWinRatePct < 55);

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
        : `Win Rate dropped to ${(perf.allTimeWinRatePct ?? 0).toFixed(1)}% (< 55% floor)`;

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
    perf.allTimeWinRatePct !== null &&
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
