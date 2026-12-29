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
  'osc_macd',
  'of_vol_sma20',
  'of_cvd',
  'ml_oi_regime',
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

const STORAGE_KEY = 'acsb_indicator_engine_v8';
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
  // 1. DEDICATED LONG SEQUENCE (12 active live TRIAD_V2 indicators, #01..#12)
  // Matches bot_worker.js + deltaRiverBonus.js (dead/unused UI indicators removed)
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
    description: 'Verifies strict 1H & 4H bullish EMA alignment and close above 1H EMA200 before scanning LONG setups.',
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
    description: 'Blocks LONG entries during BTC 1-bar (>0.60%) or 4-bar (>1.25%) high-volume dumps on completed candles.',
    weight: 12,
    voteMultiplier: 5,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'tr_ema_ribbon',
    title: 'EMA Ribbon Bull Stack (9/21/50)',
    shortName: 'EMA Bull Stack',
    subtitle: 'EMA21 Distance <= 2.0 ATR Guard',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'LONG',
    seqOrder: 3,
    clusterName: 'Trend & Moving Averages',
    description: 'Confirms bullish EMA 9 > 21 > 50 alignment with close above EMA21 and stretch capped at 2.0 ATR.',
    weight: 12,
    voteMultiplier: 4,
    lengthPeriod: 21
  }),
  makeIndCfg({
    id: 'tr_supertrend',
    title: 'Supertrend Bullish Filter (ATR 10, 3)',
    shortName: 'Supertrend Bull',
    subtitle: 'Dual 15m + 1H Trailing Support',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'LONG',
    seqOrder: 4,
    clusterName: 'Trend & Moving Averages',
    description: 'Requires price above dynamic ATR(10,3) trailing support across both 15m and 1H to qualify LONG setups.',
    weight: 12,
    voteMultiplier: 4,
    lengthPeriod: 10
  }),
  makeIndCfg({
    id: 'tr_adx',
    title: 'ADX (14) +DI Sweet Spot (18-30)',
    shortName: 'ADX +DI Sweet',
    subtitle: 'Rising Trend Strength (+DI > -DI)',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'LONG',
    seqOrder: 5,
    clusterName: 'Trend & Moving Averages',
    description: 'Enforces rising ADX(14) strictly inside 18-30 with +DI > -DI (historical 25-30 band = 43.5% W/R vs 0% in 31-40).',
    weight: 13,
    voteMultiplier: 5,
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
    seqOrder: 6,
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
    subtitle: 'Positive Expanding Histogram Gate',
    category: 'Momentum',
    filterTag: 'Oscillators',
    sequenceSide: 'LONG',
    seqOrder: 7,
    clusterName: 'Oscillators & Volatility',
    description: 'Confirms positive and expanding MACD(12,26,9) histogram momentum (+4 score bonus) before approving LONG entries.',
    weight: 12,
    voteMultiplier: 5,
    lengthPeriod: 12
  }),
  makeIndCfg({
    id: 'osc_rsi_14',
    title: 'RSI (14) Dip Snapback Curl (<=43)',
    shortName: 'RSI Dip Curl',
    subtitle: 'Pullback Reclaim Reversal Trigger',
    category: 'Momentum',
    filterTag: 'Oscillators',
    sequenceSide: 'LONG',
    seqOrder: 8,
    clusterName: 'Oscillators & Volatility',
    description: 'Detects 15m overextended pullbacks (prevRSI <= 43 curling up) followed by a reclaim close above prior high.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 14,
    rsiLow: 30,
    rsiHigh: 43
  }),
  makeIndCfg({
    id: 'vol_atr_pct',
    title: 'ATR% 5x Long SL Cushion (0.25-1.30%)',
    shortName: 'ATR 5x Cushion',
    subtitle: '5x Volatility Sweet Spot Guard',
    category: 'Volatility',
    filterTag: 'Oscillators',
    sequenceSide: 'LONG',
    seqOrder: 9,
    clusterName: 'Oscillators & Volatility',
    description: 'Ensures 15m ATR% sits inside 0.25%-1.30% so 5x -8.0% Net SL (+3.2% BE lock) positions avoid dead chop and extreme spikes.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'of_vol_sma20',
    title: 'Volume vs 20-SMA Bull Sweet Spot',
    shortName: 'Vol Sweet Spot',
    subtitle: '0.90x - 2.65x Reclaim Expansion',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'LONG',
    seqOrder: 10,
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Requires 0.90x-2.65x 20-bar average volume (0.75x minimum for Triad promotion) and rejects blow-off exhaustion.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'of_cvd',
    title: 'Cumulative Volume Delta (CVD)',
    shortName: 'CVD Buy Flow',
    subtitle: 'DeltaRiver Pillar · Hard Neg-CVD Veto',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'LONG',
    seqOrder: 11,
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Live DeltaRiver order-flow CVD & divergence confirmation; hard-vetoes LONG entries when net CVD is negative.',
    weight: 12,
    voteMultiplier: 5,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'ml_oi_regime',
    title: 'Open Interest & Funding Guard',
    shortName: 'OI + Funding',
    subtitle: 'CoinGlass Pillar · Crowd Squeeze Shield',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'LONG',
    seqOrder: 12,
    clusterName: 'Quantitative & Statistical ML',
    description: 'Live CoinGlass OI buildup, funding rate (<0.04%), and top-trader Long/Short balance check for LONG finalists.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 14
  }),

  // =========================================================================
  // 2. DEDICATED SHORT SEQUENCE (13 active live TRIAD_V2 indicators, #01..#13)
  // Matches bot_worker.js + deltaRiverBonus.js (dead/unused UI indicators removed)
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
    description: 'Enforces strict 1H & 4H bearish structure and close below 1H EMA200 before evaluating SHORT setups.',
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
    description: 'Blocks SHORT entries during BTC squeeze pumps on completed candles while favoring downside continuation when BTC weakens.',
    weight: 12,
    voteMultiplier: 5,
    lengthPeriod: 40
  }),
  makeIndCfg({
    id: 'short_ema_ribbon_bear',
    title: 'EMA Ribbon Bear Stack (9<21<50)',
    shortName: 'EMA Bear Stack',
    subtitle: 'EMA21 Distance <= 1.6 ATR Guard',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'SHORT',
    seqOrder: 3,
    clusterName: 'Trend & Moving Averages',
    description: 'Requires inverted EMA 9 < 21 < 50 alignment with close below EMA21 and stretch capped at 1.6 ATR.',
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
    description: 'Requires bearish ATR(10,3) trailing resistance overhead across both 15m and 1H to qualify SHORT setups.',
    weight: 12,
    voteMultiplier: 4,
    lengthPeriod: 10
  }),
  makeIndCfg({
    id: 'short_adx_bear_impulse',
    title: 'ADX Bearish Impulse & Capitulation Guard',
    shortName: 'ADX Bear Guard',
    subtitle: 'ADX 18-30 (-DI > +DI) & Exhaustion Veto',
    category: 'Trend',
    filterTag: 'Trend',
    sequenceSide: 'SHORT',
    seqOrder: 5,
    clusterName: 'Trend & Moving Averages',
    description: 'Enforces rising ADX(14) strictly inside 18-30 with -DI > +DI and blocks late overextended shorts.',
    weight: 12,
    voteMultiplier: 5,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'osc_macd_bear',
    title: 'MACD (12, 26, 9) Bearish Expansion',
    shortName: 'MACD Bear',
    subtitle: 'Negative Expanding Histogram Gate',
    category: 'Momentum',
    filterTag: 'Oscillators',
    sequenceSide: 'SHORT',
    seqOrder: 6,
    clusterName: 'Oscillators & Volatility',
    description: 'Confirms negative and expanding MACD(12,26,9) histogram momentum before approving SHORT entries.',
    weight: 13,
    voteMultiplier: 5,
    lengthPeriod: 12
  }),
  makeIndCfg({
    id: 'short_rsi_zone',
    title: 'RSI (14) Rally Snapback Curl (>=57)',
    shortName: 'RSI Rally Curl',
    subtitle: 'Overextended Rally Breakdown Trigger',
    category: 'Momentum',
    filterTag: 'Oscillators',
    sequenceSide: 'SHORT',
    seqOrder: 7,
    clusterName: 'Oscillators & Volatility',
    description: 'Detects 15m overextended rallies (prevRSI >= 57 curling down) followed by a breakdown close below prior low.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 14,
    rsiLow: 57,
    rsiHigh: 72
  }),
  makeIndCfg({
    id: 'short_atr_cushion',
    title: 'Short ATR% 5x SL Cushion (0.25-1.30%)',
    shortName: 'Short ATR Guard',
    subtitle: '5x Volatility Sweet Spot Guard',
    category: 'Volatility',
    filterTag: 'Oscillators',
    sequenceSide: 'SHORT',
    seqOrder: 8,
    clusterName: 'Oscillators & Volatility',
    description: 'Ensures 15m ATR% sits inside 0.25%-1.30% so 5x -8.0% Net SL (+3.2% BE lock) SHORT positions avoid dead chop and extreme spikes.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 14
  }),
  makeIndCfg({
    id: 'of_vol_climax',
    title: 'Volume vs 20-SMA Bear Sweet Spot',
    shortName: 'Vol Sweet Spot',
    subtitle: '0.90x - 2.65x Breakdown Expansion',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'SHORT',
    seqOrder: 9,
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Requires 0.90x-2.65x 20-bar average volume (0.75x minimum for Triad promotion) and rejects capitulation extremes.',
    weight: 9,
    lengthPeriod: 20
  }),
  makeIndCfg({
    id: 'of_delta_slope',
    title: 'Net Delta / CVD Sell Flow',
    shortName: 'CVD Sell Flow',
    subtitle: 'DeltaRiver Pillar · Sell-Side Confirmation',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'SHORT',
    seqOrder: 10,
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Live DeltaRiver order-flow CVD & divergence confirmation tracking sustained sell-side aggression for SHORT finalists.',
    weight: 10,
    lengthPeriod: 5
  }),
  makeIndCfg({
    id: 'of_vpvr',
    title: 'VPVR Value Area / POC Guard',
    shortName: 'VPVR POC Guard',
    subtitle: '90-Bar POC <= 2.2% Extension & HVN Resist',
    category: 'Volume',
    filterTag: 'Orderflow',
    sequenceSide: 'SHORT',
    seqOrder: 11,
    clusterName: 'Volume, VPVR & Orderflow',
    description: 'Checks 90-bar Volume Profile POC/VAH/VAL overhead resistance and caps parabolic extension beyond 2.2% from POC.',
    weight: 10,
    voteMultiplier: 4,
    lengthPeriod: 48
  }),
  makeIndCfg({
    id: 'ml_funding_skew',
    title: 'Funding Crowd & Squeeze Shield',
    shortName: 'Funding Shield',
    subtitle: 'CoinGlass Pillar · Crowd Squeeze Guard',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'SHORT',
    seqOrder: 12,
    clusterName: 'Quantitative & Statistical ML',
    description: 'Live CoinGlass funding & top-trader guard; vetoes crowded SHORT entries when funding <= -0.04%.',
    weight: 11,
    voteMultiplier: 4,
    lengthPeriod: 30
  }),
  makeIndCfg({
    id: 'ml_obi_dom',
    title: 'L2 Orderbook Ask Wall Pressure (OBI)',
    shortName: 'OBI Top-20',
    subtitle: 'Bookmap Pillar · L2 Ask/Bid Skew',
    category: 'Volatility',
    filterTag: 'Quant ML',
    sequenceSide: 'SHORT',
    seqOrder: 13,
    clusterName: 'Quantitative & Statistical ML',
    description: 'Live Bookmap L2 orderbook ask wall pressure (DOM imbalance <= -8%, or <= -2% at POC/HVN supply rejection).',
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
          version: 8,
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
    version: 8,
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
      version: 8,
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
