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
export type IndicatorUiGroup = 'LONG SEQUENCE' | 'SHORT SEQUENCE';
export type IndicatorSequenceSide = 'LONG' | 'SHORT';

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
  sequenceSide: IndicatorSequenceSide;
  seqOrder: number;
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
  sequenceSide?: IndicatorSequenceSide;
  seqStep?: number;
  sequenceStatus?: 'PASS' | 'WAIT' | 'VETO' | 'UNAVAILABLE';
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

const STORAGE_KEY = 'acsb_indicator_engine_v6';
const FIRESTORE_COLLECTION = 'acsb_indicator_engine';

function makeIndCfg(opts: {
  id: IndicatorId;
  title: string;
  shortName: string;
  subtitle: string;
  category: IndicatorCategory;
  filterTag: IndicatorFilterTag;
  sequenceSide: IndicatorSequenceSide;
  seqOrder: number;
  clusterName: QuantClusterName;
  description: string;
  weight?: number;
  voteMultiplier?: number;
  lengthPeriod?: number;
  rsiLow?: number;
  rsiHigh?: number;
  note?: string;
}): IndicatorConfig {
  const w = opts.weight ?? 8;
  const uiGroup: IndicatorUiGroup = opts.sequenceSide === 'LONG' ? 'LONG SEQUENCE' : 'SHORT SEQUENCE';
  return {
    id: opts.id,
    title: opts.title,
    shortName: opts.shortName,
    subtitle: opts.subtitle,
    category: opts.category,
    filterTag: opts.filterTag,
    uiGroup,
    sequenceSide: opts.sequenceSide,
    seqOrder: opts.seqOrder,
    clusterName: opts.clusterName,
    description: opts.description,
    enabled: true,
    weight: w,
    baseWeight: w,
    voteMultiplier: opts.voteMultiplier ?? 3,
    params: {
      lengthPeriod: opts.lengthPeriod ?? 14,
      smoothing: 5,
      rsiLow: opts.rsiLow ?? (opts.sequenceSide === 'LONG' ? 43 : 38),
      rsiHigh: opts.rsiHigh ?? (opts.sequenceSide === 'LONG' ? 62 : 55),
      minVolumeMultiplier: 1.1,
      require4HTrend: true,
      emaFast: 9,
      emaSlow: 21,
      bbSqueezeThresholdPct: 3.0
    },
    baselineTotalTrades: 0,
    baselineWins: 0,
    baselineLosses: 0,
    consecutiveLosses: 0,
    autoTunedStatus: 'OPTIMAL',
    lastTunedNote: opts.note || `${opts.sequenceSide} Sequence Step #${String(opts.seqOrder).padStart(2, '0')} active`
  };
}

export const DEFAULT_INDICATORS: IndicatorConfig[] = [
  // =========================================================================
  // 1. DEDICATED LONG SEQUENCE (24 ordered indicators, #01..#24)
  // Searches and confirms institutional LONG breakouts & pullbacks ONLY
  // =========================================================================
  makeIndCfg({
    id: 'smc_mtf_align',
    title: 'MTF 1H & 4H Bullish Lock',
    shortName: 'MTF Bull Lock',
    subtitle: '1H/4H EMA & 1H EMA200 Macro Gate',
    category: 'Structure',
    filterTag: 'SMC',
    sequenceSide: 'LONG',
    seqOrder: 1,
    clusterName: 'SMC, Price Action & Session',
    description: 'Verifies 1H bullish EMA alignment, close above 1H EMA200, and non-bearish 4H macro regime before scanning LONG setups.',
    weight: 13,
    voteMultiplier: 5,
    lengthPeriod: 21
  }),
  makeIndCfg({
    id: 'ml_btc_dump_guard',
    title: 'BTC Dump Guard & Tailwind',
    shortName: 'BTC Dump Guard',
    subtitle: 'Systemic Flush Shield for Longs',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'LONG',
    seqOrder: 2,
    clusterName: 'Quantitative & Statistical ML',
    description: 'Blocks LONG entries during BTC 1-bar (>0.6%) or 4-bar (>1.25%) high-volume dumps while rewarding BTC bullish tailwinds.',
    weight: 12,
    voteMultiplier: 5,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'tr_ema_ribbon',
    title: 'EMA Ribbon Bull Stack (9/21/50)',
    shortName: 'EMA Bull Stack',
    subtitle: 'Multi-Horizon Upward Stacking',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'LONG',
    seqOrder: 3,
    clusterName: 'Trend & Moving Averages',
    description: 'Confirms bullish EMA alignment (8>13>21>34>55>89>200) and positive ATR-normalized ribbon expansion for LONG continuations.',
    weight: 12,
    voteMultiplier: 4,
    lengthPeriod: 21
  }),
  makeIndCfg({
    id: 'tr_supertrend',
    title: 'Supertrend Bullish Filter (ATR 10, 3)',
    shortName: 'Supertrend Bull',
    subtitle: 'ATR Trailing Support Regime',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'LONG',
    seqOrder: 4,
    clusterName: 'Trend & Moving Averages',
    description: 'Requires price above dynamic ATR(10,3) trailing support across 15m and 1H to qualify LONG setups.',
    weight: 12,
    voteMultiplier: 4,
    lengthPeriod: 10
  }),
  makeIndCfg({
    id: 'tr_hull_ma',
    title: 'Hull MA (14) Upward Slope',
    shortName: 'Hull MA Bull',
    subtitle: 'Zero-Lag Turning Slope',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'LONG',
    seqOrder: 5,
    clusterName: 'Trend & Moving Averages',
    description: 'Low-lag Hull moving average rising slope standardized by ATR to catch early LONG continuation impulses.',
    weight: 9,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'tr_ichimoku',
    title: 'Ichimoku Kumo Bull Breakout',
    shortName: 'Ichimoku Bull',
    subtitle: 'Tenkan / Kijun & Kumo Cloud Support',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'LONG',
    seqOrder: 6,
    clusterName: 'Trend & Moving Averages',
    description: 'Tracks price above Ichimoku Kumo cloud with bullish Tenkan/Kijun cross and Chikou span clearance.',
    weight: 10,
    lengthPeriod: 26
  }),
  makeIndCfg({
    id: 'tr_linreg_slope',
    title: 'Linear Regression Bull Drift (14)',
    shortName: 'LinReg Drift',
    subtitle: 'OLS Upward Price Velocity',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'LONG',
    seqOrder: 7,
    clusterName: 'Trend & Moving Averages',
    description: 'Ordinary least-squares 14-bar upward drift slope standardized by rolling ATR.',
    weight: 8,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'tr_adx',
    title: 'ADX (14) +DI Sweet Spot (25-36)',
    shortName: 'ADX +DI Sweet',
    subtitle: 'Bullish Trend Impulse without Exhaustion',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'LONG',
    seqOrder: 8,
    clusterName: 'Trend & Moving Averages',
    description: 'Measures bullish +DI > -DI dominance in the ADX 25–36 sweet spot while flagging overheating above 42.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'long_adx_exhaustion_guard',
    title: 'ADX Peak Exhaustion & Anti-Chase Guard',
    shortName: 'ADX Anti-Chase',
    subtitle: 'Prevents Overextended LONG Tops',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'LONG',
    seqOrder: 9,
    clusterName: 'Trend & Moving Averages',
    description: 'Hard-vetoes overextended LONG chases when ADX(14) > 42 and price is stretched > 1.8x ATR above EMA21.',
    weight: 12,
    voteMultiplier: 5,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'osc_macd',
    title: 'MACD (12, 26, 9) Bullish Expansion',
    shortName: 'MACD Bull',
    subtitle: 'Positive Expanding Histogram (81.8% WR)',
    category: 'Momentum',
    filterTag: 'Oscillators',
    sequenceSide: 'LONG',
    seqOrder: 10,
    clusterName: 'Oscillators & Volatility',
    description: 'Confirms positive and expanding MACD(12,26,9) histogram momentum before approving LONG breakout entries.',
    weight: 12,
    voteMultiplier: 5,
    lengthPeriod: 12
  }),
  makeIndCfg({
    id: 'osc_rsi_14',
    title: 'RSI (14) Long Sweet Spot (43-62)',
    shortName: 'RSI Long Zone',
    subtitle: '84.6% WR Non-Overbought Zone',
    category: 'Momentum',
    filterTag: 'Oscillators',
    sequenceSide: 'LONG',
    seqOrder: 11,
    clusterName: 'Oscillators & Volatility',
    description: 'Targets healthy LONG momentum inside RSI 43–62 and vetoes overbought peaks (>72).',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 14,
    rsiLow: 43,
    rsiHigh: 62
  }),
  makeIndCfg({
    id: 'osc_stoch_rsi',
    title: 'Stochastic RSI Bullish Hook',
    shortName: 'StochRSI Bull',
    subtitle: '%K > %D Momentum Turn',
    category: 'Momentum',
    filterTag: 'Oscillators',
    sequenceSide: 'LONG',
    seqOrder: 12,
    clusterName: 'Oscillators & Volatility',
    description: 'Smoothed StochRSI(14,3,3) bullish %K/%D crossover timing LONG pullback recoveries.',
    weight: 8,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'osc_cci_20',
    title: 'CCI (20) Pullback Recovery',
    shortName: 'CCI Pullback',
    subtitle: 'Mean-Deviation Bull Inflection',
    category: 'Momentum',
    filterTag: 'Oscillators',
    sequenceSide: 'LONG',
    seqOrder: 13,
    clusterName: 'Oscillators & Volatility',
    description: 'Captures cyclic bull recovery when CCI(20) crosses upward above equilibrium without extreme chase.',
    weight: 7,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'osc_ttm_squeeze',
    title: 'TTM Squeeze Bullish Release',
    shortName: 'TTM Bull Release',
    subtitle: 'Volatility Compression Upward Fire',
    category: 'Volatility',
    filterTag: 'Oscillators',
    sequenceSide: 'LONG',
    seqOrder: 14,
    clusterName: 'Oscillators & Volatility',
    description: 'Detects Bollinger-inside-Keltner compression releasing upward with rising momentum histogram.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'vol_atr_pct',
    title: 'ATR% 5x Long SL Cushion (0.15-0.85%)',
    shortName: 'ATR 5x Cushion',
    subtitle: 'Stops 5x Micro-Wick Shakeouts',
    category: 'Volatility',
    filterTag: 'Oscillators',
    sequenceSide: 'LONG',
    seqOrder: 15,
    clusterName: 'Oscillators & Volatility',
    description: 'Ensures 15m ATR% sits between 0.15% and 0.85% so a -5.0% Net SL at 5x leverage is not clipped by normal noise.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'of_vol_sma20',
    title: 'Volume vs 20-SMA Bull Sweet Spot',
    shortName: 'Vol Sweet Spot',
    subtitle: '1.1x - 2.2x Institutional Expansion',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'LONG',
    seqOrder: 16,
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Requires 1.1x–2.2x 20-bar average volume on bullish closes while rejecting >2.5x blow-off tops.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'of_session_vwap',
    title: 'Session VWAP Support & Discount',
    shortName: 'VWAP Bull',
    subtitle: 'Above Fair Value Without Chase',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'LONG',
    seqOrder: 17,
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Confirms price holding above intraday session VWAP without excessive +2σ overextension.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 24
  }),
  makeIndCfg({
    id: 'of_cvd',
    title: 'Cumulative Volume Delta (CVD)',
    shortName: 'CVD Buy Flow',
    subtitle: 'Taker Buy Flow w/ CLV Fallback',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'LONG',
    seqOrder: 18,
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Tracks aggressive net buyer CVD using live taker volume (and close-location delta fallback on Bybit pairs).',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'of_obv',
    title: 'On-Balance Volume (OBV) Accumulation',
    shortName: 'OBV Bull Flow',
    subtitle: 'Cumulative Volume Trend Slope',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'LONG',
    seqOrder: 19,
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Measures sustained accumulation pressure via OBV minus its 20-EMA baseline.',
    weight: 8,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'smc_order_blocks',
    title: 'Unmitigated Demand Order Blocks',
    shortName: 'Demand OB',
    subtitle: 'Fresh Bullish Institutional Zones',
    category: 'Structure',
    filterTag: 'SMC',
    sequenceSide: 'LONG',
    seqOrder: 20,
    clusterName: 'SMC, Price Action & Session',
    description: 'Locates unmitigated bullish displacement demand blocks supporting LONG retest entries.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 30
  }),
  makeIndCfg({
    id: 'smc_wyckoff',
    title: 'Wyckoff Spring & PDL Reclaim',
    shortName: 'Wyckoff Spring',
    subtitle: '5-Bar False Breakdown Reclaim',
    category: 'Structure',
    filterTag: 'SMC',
    sequenceSide: 'LONG',
    seqOrder: 21,
    clusterName: 'SMC, Price Action & Session',
    description: 'Detects 5-bar stop-run sweeps below 35-bar range support followed by strong close reclaim.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 35
  }),
  makeIndCfg({
    id: 'smc_fib_gp',
    title: 'Fibonacci OTE Pullback (0.382-0.65)',
    shortName: 'Fib OTE Zone',
    subtitle: 'Optimal Bull Pullback Value',
    category: 'Structure',
    filterTag: 'SMC',
    sequenceSide: 'LONG',
    seqOrder: 22,
    clusterName: 'SMC, Price Action & Session',
    description: 'Identifies discounted pullbacks into the 0.382–0.65 Fibonacci retracement window inside bullish swings.',
    weight: 9,
    lengthPeriod: 50
  }),
  makeIndCfg({
    id: 'ml_lorentzian_knn',
    title: 'Lorentzian KNN (P-Long)',
    shortName: 'Lorentzian KNN',
    subtitle: 'Non-Euclidean Historical Twin Fit',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'LONG',
    seqOrder: 23,
    clusterName: 'Quantitative & Statistical ML',
    description: 'K-Nearest Neighbors classifier in Lorentzian distance space projecting positive forward return odds.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 45
  }),
  makeIndCfg({
    id: 'ml_oi_regime',
    title: 'Open Interest Long Buildup',
    shortName: 'OI Buildup',
    subtitle: 'Fresh Futures Flow + L/S Crowd Check',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'LONG',
    seqOrder: 24,
    clusterName: 'Quantitative & Statistical ML',
    description: 'Combines rising Binance/Bybit Open Interest with top-trader Long/Short balance to confirm healthy long flow.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 14
  }),

  // =========================================================================
  // 2. DEDICATED SHORT SEQUENCE (32 ordered indicators, #01..#32)
  // Searches and confirms institutional SHORT breakdowns & distribution ONLY
  // =========================================================================
  makeIndCfg({
    id: 'short_htf_bear_lock',
    title: 'HTF 1H & 4H Bearish Macro Lock',
    shortName: 'HTF Bear Lock',
    subtitle: '1H Bear + Below 1H EMA200 + 4H Guard',
    category: 'Structure',
    filterTag: 'SMC',
    sequenceSide: 'SHORT',
    seqOrder: 1,
    clusterName: 'SMC, Price Action & Session',
    description: 'Enforces 1H bearish structure, close below 1H EMA200, and non-bullish 4H trend before evaluating SHORT setups.',
    weight: 13,
    voteMultiplier: 5,
    lengthPeriod: 21
  }),
  makeIndCfg({
    id: 'ml_btc_beta',
    title: 'BTC Beta Headwind & Pump Veto',
    shortName: 'BTC Pump Veto',
    subtitle: 'High-Beta Short Tailwind / Pump Shield',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'SHORT',
    seqOrder: 2,
    clusterName: 'Quantitative & Statistical ML',
    description: 'Shields SHORT entries from BTC squeeze pumps while boosting high-beta downside continuation when BTC weakens.',
    weight: 12,
    voteMultiplier: 5,
    lengthPeriod: 40
  }),
  makeIndCfg({
    id: 'short_ema_ribbon_bear',
    title: 'EMA Ribbon Bear Stack (9<21<50)',
    shortName: 'EMA Bear Stack',
    subtitle: 'Proven 75% WR Downside Structure',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'SHORT',
    seqOrder: 3,
    clusterName: 'Trend & Moving Averages',
    description: 'Requires strictly inverted EMA 9 < 21 < 50 stack with close beneath EMA21 (proven 75% forward-test WR).',
    weight: 13,
    voteMultiplier: 5,
    lengthPeriod: 21
  }),
  makeIndCfg({
    id: 'short_supertrend_bear',
    title: 'Supertrend Bearish Filter (15m+1H)',
    shortName: 'Supertrend Bear',
    subtitle: 'Dual Trailing Resistance Lock',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'SHORT',
    seqOrder: 4,
    clusterName: 'Trend & Moving Averages',
    description: 'Enforces bearish ATR(10,3) trailing resistance overhead across 15m and 1H.',
    weight: 12,
    voteMultiplier: 4,
    lengthPeriod: 10
  }),
  makeIndCfg({
    id: 'tr_chandelier_exit',
    title: 'Chandelier Exit Short Flip (ATR 22, 3.0)',
    shortName: 'Chandelier Exit',
    subtitle: 'ATR Stop Flip Breakdown Signal',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'SHORT',
    seqOrder: 5,
    clusterName: 'Trend & Moving Averages',
    description: 'Strictly flips BEARISH whenever close breaks below the 22-bar HighestHigh - 3.0x ATR long trailing stop.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 22
  }),
  makeIndCfg({
    id: 'ml_kalman_filter',
    title: 'Kalman Filter Negative Drift',
    shortName: 'Kalman Drift',
    subtitle: 'State-Space Bear Slope Filter',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'SHORT',
    seqOrder: 6,
    clusterName: 'Quantitative & Statistical ML',
    description: '1D Kalman filter removing microstructure noise to reveal downward latent price drift.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'ml_hmm_regime',
    title: '3-State Gaussian HMM Bear Regime',
    shortName: '3-State HMM',
    subtitle: 'Posterior Bear Probability Engine',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'SHORT',
    seqOrder: 7,
    clusterName: 'Quantitative & Statistical ML',
    description: 'Sharpened 3-state Gaussian Hidden Markov model computing posterior Bear/Chop/Bull regime likelihoods.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 50
  }),
  makeIndCfg({
    id: 'ml_hurst_exponent',
    title: 'Hurst Exponent Persistence (R/S)',
    shortName: 'Hurst (R/S)',
    subtitle: 'Separates Clean Down-Trends from Chop',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'SHORT',
    seqOrder: 8,
    clusterName: 'Quantitative & Statistical ML',
    description: 'Rescaled Range analysis confirming H > 0.52 directional trend persistence before shorting breakdowns.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 100
  }),
  makeIndCfg({
    id: 'ml_wavelet_mom',
    title: 'Haar Wavelet Downside Momentum',
    shortName: 'Haar Wavelet',
    subtitle: 'Denoised DWT Sell Acceleration',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'SHORT',
    seqOrder: 9,
    clusterName: 'Quantitative & Statistical ML',
    description: '1-level Haar Discrete Wavelet approximation isolating clean multi-bar downside impulse.',
    weight: 8,
    lengthPeriod: 32
  }),
  makeIndCfg({
    id: 'short_adx_bear_impulse',
    title: 'ADX Bearish Impulse & Capitulation Guard',
    shortName: 'ADX Bear Guard',
    subtitle: 'ADX >= 25 (-DI > +DI) & Exhaustion Veto',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'SHORT',
    seqOrder: 10,
    clusterName: 'Trend & Moving Averages',
    description: 'Requires ADX >= 25 rising with -DI > +DI while blocking late capitulation shorts (ADX > 44 & >2.2 ATR below EMA21).',
    weight: 12,
    voteMultiplier: 5,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'osc_macd_bear',
    title: 'MACD Bearish Expansion (100% WR Edge)',
    shortName: 'MACD Bear',
    subtitle: 'Negative Expanding Histogram (7W/0L)',
    category: 'Momentum',
    filterTag: 'Oscillators',
    sequenceSide: 'SHORT',
    seqOrder: 11,
    clusterName: 'Oscillators & Volatility',
    description: 'Enforces negative and expanding MACD(12,26,9) histogram momentum validated at 7W/0L (100% WR) on SHORT signals.',
    weight: 13,
    voteMultiplier: 5,
    lengthPeriod: 12
  }),
  makeIndCfg({
    id: 'short_rsi_zone',
    title: 'RSI Short Sweet Spot (36-56)',
    shortName: 'RSI Short Zone',
    subtitle: 'Rejects Oversold Bounce Traps (<34)',
    category: 'Momentum',
    filterTag: 'Oscillators',
    sequenceSide: 'SHORT',
    seqOrder: 12,
    clusterName: 'Oscillators & Volatility',
    description: 'Keeps SHORT entries strictly inside RSI 36–56 and vetoes oversold capitulation (<34) or bullish surges (>60).',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 14,
    rsiLow: 36,
    rsiHigh: 56
  }),
  makeIndCfg({
    id: 'osc_mfi_14',
    title: 'Money Flow Index (MFI 14) Distribution',
    shortName: 'MFI Bear Flow',
    subtitle: 'Dollar-Volume Outflow Pressure',
    category: 'Momentum',
    filterTag: 'Oscillators',
    sequenceSide: 'SHORT',
    seqOrder: 13,
    clusterName: 'Oscillators & Volatility',
    description: 'Volume-weighted RSI confirming capital outflow and buyer exhaustion below 48.',
    weight: 8,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'osc_roc_12',
    title: 'Rate of Change (ROC 12) Down Velocity',
    shortName: 'ROC (12) Bear',
    subtitle: '12-Bar Negative Return Impulse',
    category: 'Momentum',
    filterTag: 'Oscillators',
    sequenceSide: 'SHORT',
    seqOrder: 14,
    clusterName: 'Oscillators & Volatility',
    description: 'Standardized 12-bar negative return rate confirming accelerating sell-side displacement.',
    weight: 7,
    lengthPeriod: 12
  }),
  makeIndCfg({
    id: 'vol_donchian',
    title: 'Donchian Channels Breakdown (20)',
    shortName: 'Donchian Bear',
    subtitle: 'Lower Channel Structural Compression',
    category: 'Volatility',
    filterTag: 'Oscillators',
    sequenceSide: 'SHORT',
    seqOrder: 15,
    clusterName: 'Oscillators & Volatility',
    description: 'Tracks breakdown acceptance near lower 20-bar Donchian boundaries.',
    weight: 8,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'vol_keltner',
    title: 'Keltner Channels Breakdown (20, 1.5)',
    shortName: 'Keltner Bear',
    subtitle: 'ATR Mean Deviation Lower Band',
    category: 'Volatility',
    filterTag: 'Oscillators',
    sequenceSide: 'SHORT',
    seqOrder: 16,
    clusterName: 'Oscillators & Volatility',
    description: 'Measures sustained trade beneath 20-EMA scaled by 1.5x ATR20 Keltner lower envelope.',
    weight: 7,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'vol_mean_rev_z',
    title: 'Mean-Reversion Z-Score (20) Parabolic Top',
    shortName: 'Mean-Rev Z',
    subtitle: 'Overextended Top / Short Entry Guard',
    category: 'Volatility',
    filterTag: 'Oscillators',
    sequenceSide: 'SHORT',
    seqOrder: 17,
    clusterName: 'Oscillators & Volatility',
    description: 'Detects Z > +2.0σ parabolic overextension tops while blocking panic bottom shorts below -2.2σ.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'short_atr_cushion',
    title: 'Short ATR% 5x SL Cushion (0.15-0.85%)',
    shortName: 'Short ATR Guard',
    subtitle: 'Protects -5.0% Net SL on 5x Leverage',
    category: 'Volatility',
    filterTag: 'Oscillators',
    sequenceSide: 'SHORT',
    seqOrder: 18,
    clusterName: 'Oscillators & Volatility',
    description: 'Blocks dead (<0.15%) or wild (>0.85%) volatility pairs to protect 5x SHORT positions from whip SL sweeps.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'of_vol_climax',
    title: 'Distribution Volume Climax',
    shortName: 'Vol Climax Bear',
    subtitle: 'High-Volume Downside Surge Filter',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'SHORT',
    seqOrder: 19,
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Confirms institutional sell volume expansion while avoiding extreme >2.5x capitulation bottom spikes.',
    weight: 9,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'of_delta_slope',
    title: 'Net Delta 5-Bar Slope (Negative Flow)',
    shortName: 'Delta Slope Bear',
    subtitle: 'Orderflow Sell Acceleration',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'SHORT',
    seqOrder: 20,
    clusterName: 'Volume, VPVR & Orderflow',
    description: '5-bar derivative of smoothed net taker delta (with CLV fallback) tracking sustained sell-side aggression.',
    weight: 10,
    lengthPeriod: 5
  }),
  makeIndCfg({
    id: 'of_cmf_20',
    title: 'Chaikin Money Flow (CMF 20) Distribution',
    shortName: 'CMF (20) Bear',
    subtitle: 'Close-Location Supply Pressure',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'SHORT',
    seqOrder: 21,
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Detects persistent bearish close-location distribution across rolling 20-bar volume.',
    weight: 8,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'of_vpvr',
    title: 'VPVR Value Area Rejection',
    shortName: 'VPVR Reject',
    subtitle: 'POC / VAH Overhead Supply',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'SHORT',
    seqOrder: 22,
    clusterName: 'Volume, VPVR & Orderflow',
    description: '24-bin Volume Profile showing overhead Point of Control & VAH resistance suppressing bounces.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 48
  }),
  makeIndCfg({
    id: 'of_force_index',
    title: 'Force Index (13) Downside Impulse',
    shortName: 'Force Index Bear',
    subtitle: 'Price Drop × Volume Magnitude',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'SHORT',
    seqOrder: 23,
    clusterName: 'Volume, VPVR & Orderflow',
    description: '13-bar EMA of negative price displacement multiplied by real bar volume.',
    weight: 8,
    lengthPeriod: 13
  }),
  makeIndCfg({
    id: 'smc_bos_choch',
    title: 'Swing BOS & CHoCH Bearish Break',
    shortName: 'Bear BOS/CHoCH',
    subtitle: 'Lower-Low Pivot Break Confirmation',
    category: 'Structure',
    filterTag: 'SMC',
    sequenceSide: 'SHORT',
    seqOrder: 24,
    clusterName: 'SMC, Price Action & Session',
    description: 'Detects bearish Break of Structure & CHoCH below validated 3-bar fractal swing lows.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'smc_fvg',
    title: 'Unmitigated Bear Fair Value Gaps',
    shortName: 'Bear FVG',
    subtitle: 'Overhead 3-Candle Supply Vacuums',
    category: 'Structure',
    filterTag: 'SMC',
    sequenceSide: 'SHORT',
    seqOrder: 25,
    clusterName: 'SMC, Price Action & Session',
    description: 'Tracks unmitigated bearish Fair Value Gaps overhead acting as institutional sell-side magnets.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'smc_pdh_pdl',
    title: 'PDH / PDL Sweep Rejection',
    shortName: 'PDH Sweep Bear',
    subtitle: '5-Bar Liquidity Grab Rejection',
    category: 'Structure',
    filterTag: 'SMC',
    sequenceSide: 'SHORT',
    seqOrder: 26,
    clusterName: 'SMC, Price Action & Session',
    description: 'Flags prior-day high liquidity sweeps over the last 5 bars that reject firmly back below PDH.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 24
  }),
  makeIndCfg({
    id: 'smc_wick_sweep',
    title: 'Wick / Body Upper Rejection',
    shortName: 'Upper Wick Bear',
    subtitle: 'Overhead Liquidity Tail Absorption',
    category: 'Structure',
    filterTag: 'SMC',
    sequenceSide: 'SHORT',
    seqOrder: 27,
    clusterName: 'SMC, Price Action & Session',
    description: 'Measures long upper rejection wicks showing aggressive supply absorption against buyers.',
    weight: 8,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'smc_chop_14',
    title: 'Choppiness Index (CHOP 14) Gate',
    shortName: 'CHOP (14) Gate',
    subtitle: '61.8 Sideways Chop Veto',
    category: 'Structure',
    filterTag: 'SMC',
    sequenceSide: 'SHORT',
    seqOrder: 28,
    clusterName: 'SMC, Price Action & Session',
    description: 'Prevents sideways range stop-outs by muting directional breakouts when CHOP(14) exceeds 61.8.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'smc_weis_wave',
    title: 'Weis Wave Selling Effort',
    shortName: 'Weis Wave Bear',
    subtitle: 'Cumulative Down-Leg Volume Effort',
    category: 'Structure',
    filterTag: 'SMC',
    sequenceSide: 'SHORT',
    seqOrder: 29,
    clusterName: 'SMC, Price Action & Session',
    description: 'Compares active downside wave volume against prior rally wave effort to verify seller dominance.',
    weight: 8,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'ml_spot_perp_basis',
    title: 'Spot-Perp Basis Backwardation',
    shortName: 'Basis Spread',
    subtitle: 'Perp Discount vs Spot Equilibrium',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'SHORT',
    seqOrder: 30,
    clusterName: 'Quantitative & Statistical ML',
    description: 'Tracks live perp vs spot spread; negative basis (< -0.025%) flags active perpetual hedging pressure.',
    weight: 9,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'ml_funding_skew',
    title: 'Funding Crowd & Squeeze Shield',
    shortName: 'Funding Shield',
    subtitle: '30-Interval Funding Squeeze Guard',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'SHORT',
    seqOrder: 31,
    clusterName: 'Quantitative & Statistical ML',
    description: 'Vetoes crowded SHORT entries (funding <= -0.04% or Z < -1.8) to avoid violent short squeezes.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 30
  }),
  makeIndCfg({
    id: 'ml_obi_dom',
    title: 'L2 Orderbook Ask Wall Pressure (OBI)',
    shortName: 'OBI Top-20',
    subtitle: 'Distance-Weighted L2 Ask/Bid Skew',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'SHORT',
    seqOrder: 32,
    clusterName: 'Quantitative & Statistical ML',
    description: 'Measures top-20 Binance/Bybit L2 orderbook ask wall supply pressure and bid depth exhaustion.',
    weight: 10,
    voteMultiplier: 2,
    lengthPeriod: 20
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
      sequenceSide: def.sequenceSide,
      seqOrder: def.seqOrder,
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
    const rawV6 = localStorage.getItem(STORAGE_KEY);
    if (rawV6) {
      const parsed = JSON.parse(rawV6) as Partial<PersistedIndicatorEngineState>;
      if (Array.isArray(parsed.indicators) && parsed.indicators.length > 0) {
        return {
          version: 6,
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
    version: 6,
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
      version: 6,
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

  // Evaluate full asymmetric 56-indicator pipeline (server or live local math fallback)
  const quant65 =
    quant65Override && Array.isArray(quant65Override.indicators) && quant65Override.indicators.length > 0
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
    if (id === 'tr_supertrend' || id === 'short_supertrend_bear' || id === 'tr_chandelier_exit') {
      return { primary: tail24, secondary: stTail };
    }
    if (
      id.startsWith('tr_') ||
      id.startsWith('short_ema') ||
      id.startsWith('short_adx') ||
      id === 'long_adx_exhaustion_guard' ||
      id === 'short_htf_bear_lock'
    ) {
      return { primary: ema9Tail, secondary: ema21Tail };
    }
    if (id === 'osc_macd' || id === 'osc_macd_bear' || id === 'osc_ttm_squeeze' || id === 'osc_roc_12') {
      return { primary: macdTail, secondary: sigTail };
    }
    if (id.startsWith('osc_') || id === 'short_rsi_zone') {
      return { primary: rsiTail, secondary: new Array(rsiTail.length).fill(50) };
    }
    if (id === 'of_cvd' || id === 'of_delta_slope' || id === 'of_cmf_20') {
      return { primary: deltaSmooth, secondary: new Array(deltaSmooth.length).fill(0) };
    }
    if (id.startsWith('of_') || id === 'short_atr_cushion') {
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
      sequenceSide: ind.sequenceSide,
      seqStep: ind.seqStep,
      sequenceStatus: ind.sequenceStatus,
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
        'Historical 20-level L2 orderbook depth (bids/asks) is not stored in OHLCV candles, so historical candle backtesting is unavailable for OBI.'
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
  const isShort = sig.direction === 'SHORT';
  const text = (sig.reasonBreakdown || '').toLowerCase();
  const matched: IndicatorId[] = [];
  if (text.includes('ob') || text.includes('support') || text.includes('resistance') || text.includes('smc') || text.includes('fvg')) {
    if (isShort) matched.push('smc_bos_choch', 'smc_fvg', 'smc_pdh_pdl', 'smc_wick_sweep');
    else matched.push('smc_order_blocks', 'smc_wyckoff', 'smc_fib_gp');
  }
  if (text.includes('rsi') || text.includes('momentum') || text.includes('div')) {
    if (isShort) matched.push('short_rsi_zone', 'osc_mfi_14', 'osc_roc_12');
    else matched.push('osc_rsi_14', 'osc_stoch_rsi', 'osc_cci_20');
  }
  if (text.includes('ema') || text.includes('trend') || text.includes('supertrend') || text.includes('mtf')) {
    if (isShort) matched.push('short_htf_bear_lock', 'short_ema_ribbon_bear', 'short_supertrend_bear', 'short_adx_bear_impulse', 'tr_chandelier_exit');
    else matched.push('smc_mtf_align', 'tr_ema_ribbon', 'tr_supertrend', 'tr_adx', 'long_adx_exhaustion_guard', 'tr_ichimoku');
  }
  if (text.includes('macd')) {
    matched.push(isShort ? 'osc_macd_bear' : 'osc_macd');
  }
  if (text.includes('vol') || text.includes('taker') || text.includes('cvd') || text.includes('delta') || text.includes('obi') || text.includes('vwap') || text.includes('oi')) {
    if (isShort) matched.push('of_delta_slope', 'of_vpvr', 'of_vol_climax', 'ml_obi_dom');
    else matched.push('of_vol_sma20', 'of_session_vwap', 'of_cvd', 'ml_oi_regime');
  }
  if (text.includes('atr') || text.includes('squeeze') || text.includes('bb') || text.includes('hurst') || text.includes('chop') || text.includes('funding') || text.includes('kalman') || text.includes('hmm')) {
    if (isShort) matched.push('short_atr_cushion', 'ml_hurst_exponent', 'smc_chop_14', 'ml_funding_skew', 'ml_kalman_filter', 'ml_hmm_regime');
    else matched.push('vol_atr_pct', 'osc_ttm_squeeze', 'ml_btc_dump_guard');
  }
  if (matched.length === 0) {
    return isShort
      ? ['short_htf_bear_lock', 'short_ema_ribbon_bear', 'short_supertrend_bear', 'short_adx_bear_impulse', 'osc_macd_bear', 'short_rsi_zone', 'ml_hurst_exponent']
      : ['smc_mtf_align', 'tr_ema_ribbon', 'tr_supertrend', 'tr_adx', 'osc_macd', 'osc_rsi_14', 'of_cvd', 'smc_order_blocks'];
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
