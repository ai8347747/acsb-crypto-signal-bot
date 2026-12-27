/**
 * DeltaRiver / ACSB Complete Trade Forensics, Historical Investigation & Indicator Audit Engine
 *
 * Strictly Read-Only Analytics & Post-Trade Forensics Module:
 *  - Does NOT modify any live strategy, risk parameter, leverage, SL/TP, or signal emitter.
 *  - Zero fabricated telemetry: unavailable historical L2/funding/OI feeds return explicit `null` with reasons.
 *  - Strict zero-look-ahead invariant: every checkpoint `t` slices strictly candles completed at or before `t`.
 */

import { evaluateAll65, type QuantCandleBar, type Quant65EvaluationResult } from './quant65Engine';
import { runMultiAgentPipeline, type MultiAgentPipelineResult } from './multiAgentEngine';
import {
  classifyTradeOutcome,
  ROUND_TRIP_FEE_RATE,
  type TradeLike
} from '../utils/tradeOutcome';

// ---------------------------------------------------------------------------
// Phase 1: Complete Indicator Inventory (All 12 Categories)
// ---------------------------------------------------------------------------

export type IndicatorCategory12 =
  | 'Trend'
  | 'Momentum'
  | 'Volume'
  | 'Order Flow'
  | 'Market Structure'
  | 'Volatility'
  | 'Support and Resistance'
  | 'Liquidity'
  | 'Statistical'
  | 'Regime Detection'
  | 'Custom Proprietary'
  | 'AI-Derived';

export type IndicatorExecutionStatus =
  | 'ACTIVE_DECISION'
  | 'CALCULATED_UNUSED'
  | 'SHADOW_ONLY'
  | 'ANALYTICS_ONLY'
  | 'DISABLED'
  | 'MISSING_DATA';

export interface IndicatorRegistryEntry {
  id: string;
  name: string;
  category: IndicatorCategory12;
  sourceFile: string;
  sourceFunction: string;
  formula: string;
  parameters: Record<string, string | number | boolean>;
  timeframe: string;
  executionStatus: IndicatorExecutionStatus;
  entryInfluence: string;
  exitInfluence: string;
  strategyWeight: number;
  requiresExternalFeed: boolean;
}

export const COMPLETE_INDICATOR_INVENTORY: IndicatorRegistryEntry[] = [
  // === 1. ACTIVE LIVE DECISION INDICATORS (bot_worker.js + acsbStrategyEngine.ts + deltaRiverBonus.js) ===
  {
    id: 'live_ema_ribbon_9_21_50',
    name: 'EMA Ribbon (9 / 21 / 50)',
    category: 'Trend',
    sourceFile: 'bot_worker.js / src/engine/acsbStrategyEngine.ts',
    sourceFunction: 'analyzeSingleTimeframe / evaluateSpecialistGateSet',
    formula: 'Bullish when EMA9 > EMA21 > EMA50 & Close > EMA21; Bearish when EMA9 < EMA21 < EMA50 & Close < EMA21',
    parameters: { fast: 9, mid: 21, slow: 50 },
    timeframe: '15m / 1H / 4H',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Hard Gate (Ribbon) + ±40 TF Bias Weight',
    exitInfluence: 'None (fixed -5% Net SL / +10% Net TP)',
    strategyWeight: 40,
    requiresExternalFeed: false
  },
  {
    id: 'live_ema200_macro_1h',
    name: '1H EMA 200 Macro Filter & HTF 1H/4H Alignment',
    category: 'Trend',
    sourceFile: 'bot_worker.js / src/engine/acsbStrategyEngine.ts',
    sourceFunction: 'evaluateDirectionCandidate / evaluateSpecialistGateSet',
    formula: '1H Close > EMA200 & 1H EMA21 > EMA50 & 4H EMA21 > EMA50 (BULLISH); inverse for BEARISH. Blocks MIXED.',
    parameters: { emaPeriod: 200, htfMode: 'STRICT' },
    timeframe: '1H & 4H',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Hard Gate (Htf) + 1H/4H Composite 75% Bias Weight',
    exitInfluence: 'None',
    strategyWeight: 35,
    requiresExternalFeed: false
  },
  {
    id: 'live_ema21_dist_atr',
    name: 'EMA21 Distance (ATR Normalized)',
    category: 'Statistical',
    sourceFile: 'bot_worker.js / src/engine/acsbStrategyEngine.ts',
    sourceFunction: 'analyzeSingleTimeframe / evaluateSpecialistGateSet',
    formula: 'signedDist = (Close - EMA21) / ATR(14); LONG >= 0, SHORT <= 1.3x ATR',
    parameters: { emaPeriod: 21, atrPeriod: 14, maxShortDistAtr: 1.3 },
    timeframe: '15m',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Hard Gate (Ribbon >= 0, EmaDist SHORT <= 1.3 ATR)',
    exitInfluence: 'None',
    strategyWeight: 10,
    requiresExternalFeed: false
  },
  {
    id: 'live_supertrend_dual_15m_1h',
    name: 'Dual SuperTrend (15m + 1H)',
    category: 'Trend',
    sourceFile: 'bot_worker.js / src/engine/acsbStrategyEngine.ts',
    sourceFunction: 'calcSuperTrendDir / evaluateSpecialistGateSet',
    formula: 'HL2 ± 3.0 * ATR(10) trailing stop bands; requires 15m and 1H same trend sign',
    parameters: { period: 10, multiplier: 3.0 },
    timeframe: '15m & 1H',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Hard Gate (Dual ST) + ±30 TF Bias + 2/5 Confluence Checks',
    exitInfluence: 'None',
    strategyWeight: 30,
    requiresExternalFeed: false
  },
  {
    id: 'live_adx_14_di',
    name: 'Wilder ADX(14) & +DI/-DI Impulse Window',
    category: 'Regime Detection',
    sourceFile: 'bot_worker.js / src/engine/acsbStrategyEngine.ts',
    sourceFunction: 'calcAdxDetails / evaluateSpecialistGateSet',
    formula: 'Wilder Smoothed DX(14); requires 18 <= ADX <= 30, ADX >= prevADX, and +DI > -DI (LONG) or -DI > +DI (SHORT)',
    parameters: { period: 14, minAdx: 18, maxAdx: 30, exhAdxLong: 42, exhAdxShort: 44 },
    timeframe: '15m',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Hard Gate (Adx window [18..30], rising, DI aligned) + Exhaustion Gate',
    exitInfluence: 'None',
    strategyWeight: 15,
    requiresExternalFeed: false
  },
  {
    id: 'live_rsi_14_zone',
    name: 'RSI(14) Asymmetric Momentum Zone',
    category: 'Momentum',
    sourceFile: 'bot_worker.js / src/engine/acsbStrategyEngine.ts',
    sourceFunction: 'calcRsi / evaluateSpecialistGateSet',
    formula: 'Wilder RSI(14); LONG [43..65] (+20 bias), SHORT [36..56] (-15 bias)',
    parameters: { period: 14, longRange: '43-65', shortRange: '36-56' },
    timeframe: '15m',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Hard Gate (Rsi) + +20/-15 TF Bias',
    exitInfluence: 'None',
    strategyWeight: 20,
    requiresExternalFeed: false
  },
  {
    id: 'live_macd_12_26_9',
    name: 'MACD (12, 26, 9) Histogram Expansion',
    category: 'Momentum',
    sourceFile: 'bot_worker.js / src/engine/acsbStrategyEngine.ts',
    sourceFunction: 'calcMacd / evaluateDirectionCandidate',
    formula: 'Hist = (EMA12 - EMA26) - EMA9(MACD); LONG Hist > 0 & Hist >= prevHist*0.95; SHORT inverse',
    parameters: { fast: 12, slow: 26, signal: 9, slopeTolerance: 0.95 },
    timeframe: '15m',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Hard Gate (Macd) + ±10 TF Bias + 4 Score Bonus',
    exitInfluence: 'None',
    strategyWeight: 10,
    requiresExternalFeed: false
  },
  {
    id: 'live_atr_14_pct',
    name: 'ATR(14)% Volatility Corridor (5x Margin)',
    category: 'Volatility',
    sourceFile: 'bot_worker.js / src/engine/acsbStrategyEngine.ts',
    sourceFunction: 'calcAtr / evaluateSpecialistGateSet',
    formula: 'ATR(14) / Close * 100; gated inside [0.15%, 0.85%]',
    parameters: { period: 14, minPct: 0.15, maxPct: 0.85 },
    timeframe: '15m',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Hard Gate (Atr)',
    exitInfluence: 'None',
    strategyWeight: 10,
    requiresExternalFeed: false
  },
  {
    id: 'live_volume_sma20_ratio',
    name: 'Completed Bar Volume / SMA20 Ratio',
    category: 'Volume',
    sourceFile: 'bot_worker.js / src/engine/acsbStrategyEngine.ts',
    sourceFunction: 'analyzeSingleTimeframe / evaluateSpecialistGateSet',
    formula: 'lastCompletedBar.volume / mean(prior20.volume); gated inside [1.10x, 2.20x]',
    parameters: { lookback: 20, minRatio: 1.1, maxRatio: 2.2 },
    timeframe: '15m',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Hard Gate (Vol)',
    exitInfluence: 'None',
    strategyWeight: 10,
    requiresExternalFeed: false
  },
  {
    id: 'live_btc_completed_guard',
    name: 'BTC Completed-Candle Dump/Pump & Trend Guard',
    category: 'Custom Proprietary',
    sourceFile: 'bot_worker.js / src/engine/acsbStrategyEngine.ts',
    sourceFunction: 'evaluateBtcCompletedGuard',
    formula: 'BTC 1b <= -0.60% or 4b <= -1.25% w/ Vol>=1.25x blocks LONG; 1b >= +0.55% or 4b >= +1.10% w/ Vol>=1.10x blocks SHORT + 15m/1H BTC bias alignment',
    parameters: { long1bPct: -0.6, long4bPct: -1.25, short1bPct: 0.55, short4bPct: 1.1 },
    timeframe: '15m & 1H',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Hard Gate (BtcGuard)',
    exitInfluence: 'None',
    strategyWeight: 20,
    requiresExternalFeed: true
  },
  {
    id: 'live_futures_crowd_guard',
    name: 'Futures Funding & Top Long/Short Crowd Guard',
    category: 'Liquidity',
    sourceFile: 'bot_worker.js / src/engine/acsbStrategyEngine.ts',
    sourceFunction: 'fetchFuturesSentiment / analyzeSymbolMultiTimeframe',
    formula: 'Blocks LONG if funding >= +0.04% & L/S > 2.8; Blocks SHORT if funding <= -0.04% & L/S < 0.35 (Binance Futures -> Bybit Linear fallback; fail-open when null)',
    parameters: { maxLongFundingPct: 0.04, maxLongLsRatio: 2.8, minShortFundingPct: -0.04, minShortLsRatio: 0.35 },
    timeframe: '15m Snapshot',
    executionStatus: 'MISSING_DATA',
    entryInfluence: 'Soft/Fail-Open Crowd Guard (often NULL in geo-blocked environments)',
    exitInfluence: 'None',
    strategyWeight: 8,
    requiresExternalFeed: true
  },
  {
    id: 'live_dr_cvd_and_divergence',
    name: 'DeltaRiver CVD, 5-Bar Slope & Swing Divergence',
    category: 'Order Flow',
    sourceFile: 'deltaRiverBonus.js / src/engine/deltaRiverEngine.ts',
    sourceFunction: 'evaluateDeltaRiverBonus / computeOrderFlowAnalysis',
    formula: 'Cumulative delta = sum(buyVol - sellVol) from aggTrades (fallback taker/CLV); half-split swing CVD divergence + 5-bar slope',
    parameters: { cvdSlopeBars: 5, aggTradeLimit: 600 },
    timeframe: 'Tick / 15m',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Hard Veto (blocked if stacked imbalance/wall + opposing CVD slope; SHORT requires CVD < 0) + +5 Bonus pts',
    exitInfluence: 'None',
    strategyWeight: 5,
    requiresExternalFeed: true
  },
  {
    id: 'live_dr_vpvr_poc_zoner',
    name: 'DeltaRiver Volume Profile (POC / VAH / VAL / HVN) & Zoner',
    category: 'Support and Resistance',
    sourceFile: 'deltaRiverBonus.js / src/engine/deltaRiverEngine.ts',
    sourceFunction: 'computeCompactVolumeProfile / computeZonerZones',
    formula: '24-bin Price-by-Volume histogram -> POC bin, 70% Value Area (VAH/VAL), HVN >= 0.72*maxVol; Zoner pivot demand/supply ±0.28%',
    parameters: { bins: 24, valueAreaPct: 70, zonerPct: 0.28 },
    timeframe: '15m (48 bars)',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Hard Veto (SHORT requires POC/HVN/Supply rejection or DOM <= -5%) + +5 Bonus pts',
    exitInfluence: 'None',
    strategyWeight: 5,
    requiresExternalFeed: false
  },
  {
    id: 'live_dr_dom_wall_imbalance',
    name: 'DeltaRiver DOM Top-20 Imbalance, Walls & Stacked Imbalance (VoLO)',
    category: 'Liquidity',
    sourceFile: 'deltaRiverBonus.js / src/engine/deltaRiverEngine.ts',
    sourceFunction: 'fetchOrderBookSnapshot / computeCompactDomMetrics',
    formula: 'DOM Imb% = (bidVol - askVol)/(bidVol + askVol)*100; Wall >= 2.4x avg qty; Stacked Imbalance >= 2.8x ratio',
    parameters: { depthLimit: 20, wallMult: 2.4, stackedRatio: 2.8 },
    timeframe: 'Live L2 Snapshot',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Hard Veto (Ask/Bid Wall + CVD veto) + +5 Bonus pts',
    exitInfluence: 'None',
    strategyWeight: 5,
    requiresExternalFeed: true
  },
  {
    id: 'live_smc_swing_bos_choch',
    name: 'SMC 3-Bar Fractal BOS / CHOCH & Key Level Proximity',
    category: 'Market Structure',
    sourceFile: 'src/engine/acsbStrategyEngine.ts',
    sourceFunction: 'detectSmcStructure',
    formula: '60-bar 3-bar pivot highs/lows -> Bull/Bear BOS & CHOCH + nearest S/R level within 0.65%',
    parameters: { lookback: 60, pivotSpan: 3, proximityPct: 0.65 },
    timeframe: '15m',
    executionStatus: 'CALCULATED_UNUSED',
    entryInfluence: 'Logged in TS engine telemetry (`smcStructure`); not a hard gate in bot_worker.js',
    exitInfluence: 'None',
    strategyWeight: 0,
    requiresExternalFeed: false
  },
  {
    id: 'live_session_vwap_telemetry',
    name: 'Session VWAP Alignment (Telemetry)',
    category: 'Volume',
    sourceFile: 'src/engine/acsbStrategyEngine.ts',
    sourceFunction: 'computeSessionVwap',
    formula: 'sum(typicalPrice * vol) / sum(vol) over UTC day',
    parameters: { reset: 'UTC 00:00' },
    timeframe: '15m',
    executionStatus: 'CALCULATED_UNUSED',
    entryInfluence: 'Computed in acsbStrategyEngine telemetry (`vwapAligned`), not a hard gate in live bot_worker.js',
    exitInfluence: 'None',
    strategyWeight: 0,
    requiresExternalFeed: false
  },

  // === 2. QUANT65 / SELF-LEARNING ENGINE (Analytics, Post-Mortem & Indicators Screen) ===
  {
    id: 'quant_hurst_exponent',
    name: 'Hurst Exponent (R/S Fractal Trend Persistence)',
    category: 'Regime Detection',
    sourceFile: 'src/engine/quant65Engine.ts / src/engine/multiAgentEngine.ts',
    sourceFunction: 'calcHurstExponent',
    formula: 'H = log(R/S) / log(n) across rolling return chunks; H > 0.54 trending, H < 0.45 mean-reverting',
    parameters: { window: 64 },
    timeframe: '15m',
    executionStatus: 'ANALYTICS_ONLY',
    entryInfluence: 'Used in Post-Mortem & Agent1 Regime UI (not live bot_worker.js)',
    exitInfluence: 'Root-cause classification (Noise/Chop)',
    strategyWeight: 12,
    requiresExternalFeed: false
  },
  {
    id: 'quant_choppiness_14',
    name: 'Choppiness Index (CHOP 14)',
    category: 'Regime Detection',
    sourceFile: 'src/engine/quant65Engine.ts / src/engine/multiAgentEngine.ts',
    sourceFunction: 'calcChoppinessIndex',
    formula: '100 * log10(sum(TR,14) / (MaxHigh14 - MinLow14)) / log10(14); > 61.8 chop, < 38.2 trend',
    parameters: { period: 14, chopCeiling: 61.8 },
    timeframe: '15m',
    executionStatus: 'ANALYTICS_ONLY',
    entryInfluence: 'Used in Post-Mortem & Agent1 Regime UI (not live bot_worker.js)',
    exitInfluence: 'Root-cause classification',
    strategyWeight: 10,
    requiresExternalFeed: false
  },
  {
    id: 'quant_bollinger_20_2',
    name: 'Bollinger Bands (20, 2.0) Bandwidth & %B',
    category: 'Volatility',
    sourceFile: 'src/engine/quant65Engine.ts / bot_worker.js',
    sourceFunction: 'calcBollinger / evalBollingerSqueeze',
    formula: 'SMA20 ± 2*StdDev20; Bandwidth% = (Upper-Lower)/Middle*100',
    parameters: { period: 20, stdDev: 2.0 },
    timeframe: '15m',
    executionStatus: 'ANALYTICS_ONLY',
    entryInfluence: 'Used in Quant65 TTM Squeeze & MultiAgent UI (calcBollinger defined in bot_worker.js)',
    exitInfluence: 'Volatility Squeeze/Expansion forensics',
    strategyWeight: 8,
    requiresExternalFeed: false
  },
  {
    id: 'quant_ichimoku_kumo',
    name: 'Ichimoku Kumo Cloud (9 / 26 / 52)',
    category: 'Trend',
    sourceFile: 'src/engine/quant65Engine.ts / src/engine/multiAgentEngine.ts',
    sourceFunction: 'tr_ichimoku / evalIchimoku',
    formula: 'Tenkan(9), Kijun(26), Senkou A/B(52) Cloud Breakout',
    parameters: { tenkan: 9, kijun: 26, senkouB: 52 },
    timeframe: '15m',
    executionStatus: 'ANALYTICS_ONLY',
    entryInfluence: 'Quant65 LONG_SEQUENCE #06 & MultiAgent UI',
    exitInfluence: 'Post-mortem audit',
    strategyWeight: 8,
    requiresExternalFeed: false
  },
  {
    id: 'quant_hull_ma_and_linreg',
    name: 'Hull MA(16) & Linear Regression Slope(20)',
    category: 'Statistical',
    sourceFile: 'src/engine/quant65Engine.ts',
    sourceFunction: 'tr_hull_ma / tr_linreg_slope',
    formula: 'WMA(2*WMA(n/2)-WMA(n), sqrt(n)) & OLS price slope normalized by ATR',
    parameters: { hullPeriod: 16, linregPeriod: 20 },
    timeframe: '15m',
    executionStatus: 'ANALYTICS_ONLY',
    entryInfluence: 'Quant65 LONG_SEQUENCE #05 & #07',
    exitInfluence: 'Post-mortem audit',
    strategyWeight: 7,
    requiresExternalFeed: false
  },
  {
    id: 'quant_kalman_wavelet_knn',
    name: 'Kalman Filter, Haar Wavelet & Lorentzian kNN',
    category: 'Statistical',
    sourceFile: 'src/engine/quant65Engine.ts',
    sourceFunction: 'ml_kalman_filter / ml_wavelet_mom / ml_lorentzian_knn',
    formula: '1D state-space Kalman residual, Haar DWT detail momentum, 8-NN Lorentzian distance log(1+|x-y|)',
    parameters: { q: 0.01, r: 0.1, kNeighbors: 8 },
    timeframe: '15m',
    executionStatus: 'ANALYTICS_ONLY',
    entryInfluence: 'Quant65 Post-Mortem & Indicators Screen only',
    exitInfluence: 'Post-mortem directional audit',
    strategyWeight: 10,
    requiresExternalFeed: false
  },
  {
    id: 'quant_smc_ob_fvg_sweep',
    name: 'SMC Order Blocks, Unmitigated FVG, PDH/PDL & Wick Sweep',
    category: 'Market Structure',
    sourceFile: 'src/engine/quant65Engine.ts',
    sourceFunction: 'smc_order_blocks / smc_fvg / smc_pdh_pdl / smc_wick_sweep',
    formula: 'Last opposing candle before impulse OB, 3-candle imbalance FVG, prior 96-bar high/low sweep',
    parameters: { obLookback: 40, fvgLookback: 30 },
    timeframe: '15m',
    executionStatus: 'ANALYTICS_ONLY',
    entryInfluence: 'Quant65 & SlPostMortemDrawer chart zones',
    exitInfluence: 'Post-mortem OB mitigation tag',
    strategyWeight: 12,
    requiresExternalFeed: false
  },
  {
    id: 'quant_anchored_vwap_2sigma',
    name: 'Anchored VWAP ±2σ Bands',
    category: 'Support and Resistance',
    sourceFile: 'src/engine/multiAgentEngine.ts',
    sourceFunction: 'computeAnchoredVwap',
    formula: 'Cumulative VWAP anchored at recent 50-bar swing high/low with ±2σ dispersion bands',
    parameters: { anchorLookback: 50, sigma: 2.0 },
    timeframe: '15m',
    executionStatus: 'SHADOW_ONLY',
    entryInfluence: 'Rendered in MultiAgent / Confluence view only',
    exitInfluence: 'None',
    strategyWeight: 8,
    requiresExternalFeed: false
  },
  {
    id: 'quant_multi_agent_consensus',
    name: '4-Agent Gatekeeper & Bayesian Self-Learning Calibration',
    category: 'AI-Derived',
    sourceFile: 'src/engine/multiAgentEngine.ts / src/engine/quant65Engine.ts',
    sourceFunction: 'runMultiAgentPipeline / recordTradeCalibration',
    formula: 'Agent1 Regime + Agent2 Gatekeeper (4H/OI/Funding/OBI) + Agent3 LLM Post-Mortem + Agent4 Dynamic Risk',
    parameters: { minConfidence: 65, calibrationWindow: 50 },
    timeframe: '15m / 1H / 4H',
    executionStatus: 'ANALYTICS_ONLY',
    entryInfluence: 'Used in `/api/confluence/snapshot` & post-mortem calibration UI; NOT live bot_worker.js',
    exitInfluence: 'Generates SL root-cause narrative & weight recommendations',
    strategyWeight: 15,
    requiresExternalFeed: true
  },
  {
    id: 'dr_native_terminal_suite',
    name: 'DeltaRiver Official Native Terminal Suite (Cluster/Profile/ZigZag/Heatmap/VoLO)',
    category: 'Order Flow',
    sourceFile: 'src/engine/deltaRiverEngine.ts',
    sourceFunction: 'buildClusterAnalysis / computeVolumeProfile / computeOrderFlowAnalysis / analyzeDomSnapshot',
    formula: 'Bid/Ask Cluster footprint, Auto/Local Profile POC/VAH/VAL/HVN/LVN, Big Trades 4x, Impulse Levels 1.7x, ZigZag 0.9%, DOM VoLO',
    parameters: { imbalanceRatio: 3.0, zigZagPct: 0.9, bigTradeMult: 4.0 },
    timeframe: '1m - 1d',
    executionStatus: 'ACTIVE_DECISION',
    entryInfluence: 'Core order-flow subset runs in live `deltaRiverBonus.js`; full visual suite runs in DeltaRiver Terminal',
    exitInfluence: 'Visual shadow trading panel',
    strategyWeight: 15,
    requiresExternalFeed: true
  },
  {
    id: 'legacy_bot_js_1h_confluence',
    name: 'Legacy 1H/4H Confluence Engine (bot.js)',
    category: 'Trend',
    sourceFile: 'bot.js',
    sourceFunction: 'analyzeMultiTimeframe / evaluateDirectionConfluence',
    formula: '1H EMA50/200 + RSI(14) Divergence + MACD(12,26,9) Cross + Volume Spike 1.5x + 1H S/R Breakout (2.0x ATR SL)',
    parameters: { strictScore: 85, slAtrMult: 2.0 },
    timeframe: '1H / 4H',
    executionStatus: 'DISABLED',
    entryInfluence: 'Legacy worker superseded by 15m `bot_worker.js` Classic Specialist',
    exitInfluence: 'Legacy 2.0x ATR SL',
    strategyWeight: 0,
    requiresExternalFeed: false
  }
];

// ---------------------------------------------------------------------------
// Types for Forensics Phases 2 – 12
// ---------------------------------------------------------------------------

export type ForensicsTradeOutcome = 'WIN' | 'LOSS' | 'BE' | 'OPEN' | 'INCOMPLETE';

export type CheckpointKey =
  | '-60m'
  | '-30m'
  | '-15m'
  | 'before_entry'
  | 'entry'
  | '+15m'
  | '+30m'
  | '+60m'
  | 'before_exit'
  | 'exit';

export const CHECKPOINT_ORDER: CheckpointKey[] = [
  '-60m',
  '-30m',
  '-15m',
  'before_entry',
  'entry',
  '+15m',
  '+30m',
  '+60m',
  'before_exit',
  'exit'
];

export type RootCauseCode =
  | 'BAD_ENTRY_TIMING'
  | 'COUNTER_TREND_TRADE'
  | 'HTF_CONFLICT'
  | 'BTC_CORRELATION_SHOCK'
  | 'STOP_LOSS_TOO_TIGHT'
  | 'VOLATILITY_SPIKE_STOPOUT'
  | 'LOW_VOLUME_FAKEOUT'
  | 'CHOP_SIDEWAYS_MARKET'
  | 'OVEREXTENDED_CHASING'
  | 'ORDERFLOW_ABSORPTION_REVERSAL'
  | 'LIQUIDITY_SWEEP_STOP_HUNT'
  | 'LATE_SIGNAL_EXECUTION'
  | 'INDICATOR_CONFLICT_FALSE_POSITIVE'
  | 'WIN_TREND_CONTINUATION'
  | 'OPEN_MONITORING';

export interface NormalizedTradeRecord {
  tradeId: string;
  symbol: string;
  pair: string;
  timeframe: string;
  direction: 'LONG' | 'SHORT';
  status: string;
  outcome: ForensicsTradeOutcome;
  sourceSystem: string;
  entryTimestampMs: number;
  exitTimestampMs: number | null;
  entryPrice: number;
  exitPrice: number | null;
  slPrice: number;
  tp1Price: number | null;
  leverage: number;
  netRoiPct: number;
  grossRoiPct: number;
  feeRoiPct: number;
  mfePct: number;
  maePct: number;
  score: number;
  baseScore: number | null;
  deltaRiverBonusPts: number | null;
  reasonBreakdown: string | null;
  recordedIndicatorSnapshot: Record<string, unknown> | null;
  recordedDeltaRiver: Record<string, unknown> | null;
  recordedSuperTen: Record<string, unknown> | null;
  rawSources: string[];
  missingFields: string[];
  completenessPct: number;
  duplicateCount: number;
  executionEvents: Array<{
    eventTimeMs: number;
    eventType: string;
    price: number | null;
    roiPct: number | null;
    source: string;
    details: string;
  }>;
}

export interface CheckpointIndicatorSnapshot {
  checkpoint: CheckpointKey;
  checkpointTimeMs: number;
  checkpointIso: string;
  snapshotMode: 'RECORDED' | 'RECONSTRUCTED' | 'MIXED';
  candleCountUsed: number;
  closePrice: number | null;
  ema9: number | null;
  ema21: number | null;
  ema50: number | null;
  ema200_1h: number | null;
  ema21DistAtr: number | null;
  superTrend15m: number | null;
  superTrend1h: number | null;
  htf1hTrend: 'BULLISH' | 'BEARISH' | 'MIXED' | null;
  htf4hTrend: 'BULLISH' | 'BEARISH' | 'MIXED' | null;
  adx14: number | null;
  plusDi: number | null;
  minusDi: number | null;
  adxRising: boolean | null;
  rsi14: number | null;
  macdHist: number | null;
  macdSlope: number | null;
  atr14Pct: number | null;
  bbBandwidthPct: number | null;
  bbPercentB: number | null;
  volumeRatio: number | null;
  sessionVwap: number | null;
  vwapDistPct: number | null;
  pocPrice: number | null;
  vahPrice: number | null;
  valPrice: number | null;
  pocDistPct: number | null;
  cvdProxy: number | null;
  cvd5BarSlope: number | null;
  hurstH: number | null;
  chop14: number | null;
  smcStructure: string | null;
  btc1BarPct: number | null;
  btc4BarPct: number | null;
  btc1hBias: 'BULLISH' | 'BEARISH' | 'MIXED' | null;
  classicScore: number | null;
  quant65MasterScore: number | null;
  regime: string | null;
  fundingRatePct: number | null;
  oiChangePct: number | null;
  topLongShortRatio: number | null;
  domImbalancePct: number | null;
  missingFeeds: Array<{ field: string; reason: string }>;
}

export interface TradeAgentDecisionForensics {
  agentId: string;
  agentName: string;
  decisionSource: 'RECORDED' | 'RECONSTRUCTED';
  verdict: string;
  confidence: number | null;
  reason: string;
  supportingFactors: string[];
  opposingFactors: string[];
}

export interface IndicatorSignalEvaluation {
  indicatorId: string;
  name: string;
  category: IndicatorCategory12;
  directionAtEntry: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'NULL';
  alignedWithTrade: boolean | null;
  valueAtEntry: string;
  valueAtExit: string;
  note: string;
}

export interface RootCauseAttribution {
  code: RootCauseCode;
  isPrimary: boolean;
  severity: number; // 0..100
  evidence: string;
}

export interface ReplayOverlayPoint {
  timeSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ema9: number | null;
  ema21: number | null;
  ema50: number | null;
  vwap: number | null;
  poc: number | null;
  vah: number | null;
  val: number | null;
  cvd: number;
  rsi14: number | null;
  macdHist: number | null;
  atrPct: number | null;
  btcClose: number | null;
}

export interface TradeForensicsInvestigation {
  trade: NormalizedTradeRecord;
  marketDataAudit: {
    timeframe: string;
    feedSource: string;
    primaryBarsCount: number;
    bars1hCount: number;
    bars4hCount: number;
    btcBarsCount: number;
    windowStartIso: string;
    windowEndIso: string;
    unavailableHistoricalFeeds: Array<{ field: string; reason: string }>;
  };
  checkpoints: CheckpointIndicatorSnapshot[];
  recordedVsReconstructedParity: {
    hasRecordedSnapshot: boolean;
    parityCheckedFields: number;
    adxRecorded: number | null;
    adxReconstructed: number | null;
    adxDelta: number | null;
    rsiRecorded: number | null;
    rsiReconstructed: number | null;
    rsiDelta: number | null;
    atrPctRecorded: number | null;
    atrPctReconstructed: number | null;
    atrPctDelta: number | null;
    volRatioRecorded: number | null;
    volRatioReconstructed: number | null;
    scoreRecorded: number | null;
    scoreReconstructed: number | null;
    cvdRecorded: number | null;
    pocRecorded: number | null;
    pocReconstructed: number | null;
  };
  entryDecisionForensics: {
    supportingIndicators: IndicatorSignalEvaluation[];
    opposingIndicators: IndicatorSignalEvaluation[];
    neutralIndicators: IndicatorSignalEvaluation[];
    allEvaluatedIndicators: IndicatorSignalEvaluation[];
    confluenceScoreReconstructed: number | null;
    confluenceScoreRecorded: number;
    pocProximityPct: number | null;
    vahProximityPct: number | null;
    valProximityPct: number | null;
    ema21DistAtr: number | null;
    cvdSlopeAtEntry: number | null;
    volumeRatioAtEntry: number | null;
    btcAlignment: 'ALIGNED' | 'CONFLICT' | 'NEUTRAL' | 'UNKNOWN';
    regimeAtEntry: string;
    plannedRR: number | null;
  };
  exitAndSlForensics: {
    initialRiskPct: number;
    initialRiskRoiPct: number;
    realizedRMultiple: number | null;
    netRoiPct: number;
    mfePct: number;
    maePct: number;
    mfeNetRoiPct: number;
    maeNetRoiPct: number;
    atrPctAtEntry: number | null;
    atrToSlRatio: number | null; // slSpotPct / atrPct (>1.5 is healthy; <1.1 is inside normal noise)
    slInsideNormalAtrNoise: boolean;
    holdDurationMs: number | null;
    timeToMfeMs: number | null;
    timeToExitMs: number | null;
    volatilityBeforeEntryAtrPct: number | null;
    volatilityDuringTradeAtrPct: number | null;
    volatilityExpansionRatio: number | null;
    sameBarWickTrapDetected: boolean;
    slTouchedBarIso: string | null;
    tp1TouchedBarIso: string | null;
    exitSummary: string;
  };
  btcCorrelationAnalysis: {
    btcReturnPre60mPct: number | null;
    btcReturnDuringTradePct: number | null;
    symbolReturnDuringTradePct: number | null;
    corrPreEntry: number | null;
    corrDuringTrade: number | null;
    btcShockDetected: boolean;
    shockNote: string;
  };
  agentDecisions: TradeAgentDecisionForensics[];
  rootCauses: RootCauseAttribution[];
  primaryRootCause: RootCauseCode;
  reportSections: {
    A_TradeOverview: string;
    B_StrategyAndBotState: string;
    C_EntryDecisionForensics: string;
    D_IndicatorTimeline: string;
    E_OrderFlowAndVolumeProfile: string;
    F_MarketStructureAndLiquidity: string;
    G_VolatilityAndStopLossForensics: string;
    H_BtcAndMacroMarketContext: string;
    I_ExitAndLifecycleAnalysis: string;
    J_AiAgentForensics: string;
    K_PerformanceMetrics: string;
    L_PrimaryRootCause: string;
    M_SecondaryContributingFactors: string;
    N_DataLimitationsAndMissingFeeds: string;
    O_ActionableInsights: string[];
  };
  markdownReport: string;
  replaySeries: ReplayOverlayPoint[];
  quant65AtEntrySummary: {
    masterScore: number;
    regime: string;
    hurstH: number;
    chop14: number;
    longScorePct: number;
    shortScorePct: number;
    activeIndicators: number;
  } | null;
  multiAgentSummary: {
    action: string;
    confidence: number;
    regime: string;
  } | null;
}

export interface PortfolioAnalyticsSummary {
  totalTrades: number;
  wins: number;
  losses: number;
  breakeven: number;
  openTrades: number;
  incompleteTrades: number;
  winRatePct: number;
  lossRatePct: number;
  profitFactor: number | null;
  expectancyNetRoiPct: number;
  expectancyR: number | null;
  avgWinNetRoiPct: number;
  avgLossNetRoiPct: number;
  maxDrawdownNetRoiPct: number;
  avgHoldMinutes: number | null;
  longStats: { total: number; wins: number; losses: number; winRatePct: number; totalNetRoiPct: number };
  shortStats: { total: number; wins: number; losses: number; winRatePct: number; totalNetRoiPct: number };
  bySymbol: Array<{ symbol: string; total: number; wins: number; losses: number; winRatePct: number; totalNetRoiPct: number }>;
  byTimeframe: Array<{ timeframe: string; total: number; wins: number; losses: number; winRatePct: number; totalNetRoiPct: number }>;
  byLeverage: Array<{ leverage: number; total: number; wins: number; losses: number; winRatePct: number; totalNetRoiPct: number }>;
  bySource: Array<{ source: string; total: number; wins: number; losses: number; winRatePct: number; totalNetRoiPct: number }>;
  walkForwardValidation: {
    inSampleCount: number;
    inSampleWinRatePct: number;
    inSampleExpectancyRoiPct: number;
    outOfSampleCount: number;
    outOfSampleWinRatePct: number;
    outOfSampleExpectancyRoiPct: number;
    stabilityDeltaPct: number;
    splitTimestampIso: string | null;
  };
  dataQualityAudit: {
    totalRecordsScanned: number;
    duplicateIdsRemoved: number;
    missingEntryPriceCount: number;
    missingSlPriceCount: number;
    missingTp1PriceCount: number;
    hasRecordedIndicatorSnapshotCount: number;
    hasRecordedDeltaRiverCount: number;
    hasRecordedSuperTenCount: number;
    missingRecordedSnapshotCount: number;
    missingHistoricalDerivativesReason: string;
  };
}

export interface IndicatorPerformanceRow {
  indicatorId: string;
  name: string;
  category: IndicatorCategory12;
  sampleSize: number;
  bullishTrades: number;
  bullishWins: number;
  bullishWinRatePct: number | null;
  bearishTrades: number;
  bearishWins: number;
  bearishWinRatePct: number | null;
  neutralTrades: number;
  neutralWins: number;
  neutralWinRatePct: number | null;
  alignedTrades: number;
  alignedWinRatePct: number | null;
  opposedTrades: number;
  opposedWinRatePct: number | null;
  avgNetRoiWhenAlignedPct: number | null;
}

// ---------------------------------------------------------------------------
// Internal Math & Indicator Primitives (Zero Look-Ahead)
// ---------------------------------------------------------------------------

export interface ForensicsCandleBar extends QuantCandleBar {
  closeTime?: number;
  quoteVolume?: number;
}

export function intervalToMsForensics(interval: string): number {
  const s = String(interval || '15m').trim();
  const lc = s.toLowerCase();
  if (lc === '1m') return 60_000;
  if (lc === '3m') return 180_000;
  if (lc === '5m') return 300_000;
  if (lc === '15m') return 900_000;
  if (lc === '30m') return 1_800_000;
  if (lc === '1h') return 3_600_000;
  if (lc === '2h') return 7_200_000;
  if (lc === '4h') return 14_400_000;
  if (lc === '1d') return 86_400_000;
  return 900_000;
}

/**
 * Strictly slices bars completed on or before `cutoffMs` to guarantee ZERO look-ahead bias.
 * For `strictBefore = true` (e.g., `before_entry`, `before_exit`), requires `barCloseMs < cutoffMs`.
 */
export function sliceCandlesZeroLookAhead<T extends ForensicsCandleBar>(
  bars: T[],
  cutoffMs: number,
  timeframeMs: number,
  strictBefore = false
): T[] {
  if (!Array.isArray(bars) || bars.length === 0) return [];
  const completed = bars.filter((b) => {
    const barClose = Number.isFinite(b.closeTime) && Number(b.closeTime) > 0
      ? Number(b.closeTime)
      : b.openTime + timeframeMs - 1;
    return barClose <= cutoffMs;
  });
  return strictBefore && completed.length > 1 ? completed.slice(0, -1) : completed;
}

function calcEmaSeriesLocal(values: number[], period: number): number[] {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcRsiLocal(closes: number[], period = 14): number {
  if (closes.length <= period) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (diff > 0 ? diff : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (diff < 0 ? Math.abs(diff) : 0)) / period;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

function calcMacdLocal(closes: number[]) {
  const ema12 = calcEmaSeriesLocal(closes, 12);
  const ema26 = calcEmaSeriesLocal(closes, 26);
  const macdLine = ema12.map((v, idx) => v - ema26[idx]);
  const signalLine = calcEmaSeriesLocal(macdLine, 9);
  const last = macdLine.length - 1;
  const prev = Math.max(0, last - 1);
  const hist = (macdLine[last] ?? 0) - (signalLine[last] ?? 0);
  const prevHist = (macdLine[prev] ?? 0) - (signalLine[prev] ?? 0);
  return { hist, prevHist, slope: hist - prevHist };
}

function calcAtrLocal(candles: ForensicsCandleBar[], period = 14): number {
  if (candles.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];
    const prev = candles[i - 1];
    trs.push(Math.max(curr.high - curr.low, Math.abs(curr.high - prev.close), Math.abs(curr.low - prev.close)));
  }
  const recent = trs.slice(-period);
  return recent.reduce((a, b) => a + b, 0) / Math.max(1, recent.length);
}

function calcBollingerLocal(closes: number[], period = 20, mult = 2) {
  if (closes.length < period) {
    const last = closes[closes.length - 1] || 0;
    return { upper: last, middle: last, lower: last, bandwidthPct: 0, percentB: 0.5 };
  }
  const slice = closes.slice(-period);
  const mean = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period;
  const std = Math.sqrt(variance);
  const upper = mean + mult * std;
  const lower = mean - mult * std;
  const last = closes[closes.length - 1];
  const bandSpan = upper - lower;
  return {
    upper,
    middle: mean,
    lower,
    bandwidthPct: mean > 0 ? (bandSpan / mean) * 100 : 0,
    percentB: bandSpan > 0 ? (last - lower) / bandSpan : 0.5
  };
}

function calcAdxLocal(candles: ForensicsCandleBar[], period = 14) {
  if (candles.length < period + 2) {
    return { adx: 0, prevAdx: 0, adxRising: false, plusDi: 0, minusDi: 0 };
  }
  const trs = [candles[0].high - candles[0].low];
  const plusDm = [0];
  const minusDm = [0];
  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];
    const prev = candles[i - 1];
    trs.push(Math.max(curr.high - curr.low, Math.abs(curr.high - prev.close), Math.abs(curr.low - prev.close)));
    const up = curr.high - prev.high;
    const dn = prev.low - curr.low;
    plusDm.push(up > dn && up > 0 ? up : 0);
    minusDm.push(dn > up && dn > 0 ? dn : 0);
  }
  let smTr = trs.slice(1, period + 1).reduce((a, b) => a + b, 0);
  let smP = plusDm.slice(1, period + 1).reduce((a, b) => a + b, 0);
  let smM = minusDm.slice(1, period + 1).reduce((a, b) => a + b, 0);
  const dxList: number[] = [];
  let lastPlusDi = 0;
  let lastMinusDi = 0;
  for (let i = period + 1; i < candles.length; i++) {
    smTr = smTr - smTr / period + trs[i];
    smP = smP - smP / period + plusDm[i];
    smM = smM - smM / period + minusDm[i];
    lastPlusDi = 100 * (smP / (smTr + 1e-12));
    lastMinusDi = 100 * (smM / (smTr + 1e-12));
    const dx = 100 * (Math.abs(lastPlusDi - lastMinusDi) / (lastPlusDi + lastMinusDi + 1e-12));
    dxList.push(dx);
  }
  if (!dxList.length) return { adx: 0, prevAdx: 0, adxRising: false, plusDi: 0, minusDi: 0 };
  let avgDx = dxList[0];
  let prevAvgDx = dxList[0];
  for (let i = 0; i < dxList.length; i++) {
    prevAvgDx = avgDx;
    avgDx = i < period ? (avgDx * i + dxList[i]) / (i + 1) : (avgDx * (period - 1) + dxList[i]) / period;
  }
  return {
    adx: Number.isFinite(avgDx) ? avgDx : 0,
    prevAdx: Number.isFinite(prevAvgDx) ? prevAvgDx : 0,
    adxRising: avgDx >= prevAvgDx,
    plusDi: Number.isFinite(lastPlusDi) ? lastPlusDi : 0,
    minusDi: Number.isFinite(lastMinusDi) ? lastMinusDi : 0
  };
}

function calcSuperTrendLocal(candles: ForensicsCandleBar[], period = 10, mult = 3.0): number {
  if (candles.length < period + 2) return 0;
  const slice = candles.slice(-80);
  const trs = [slice[0].high - slice[0].low];
  for (let i = 1; i < slice.length; i++) {
    trs.push(
      Math.max(
        slice[i].high - slice[i].low,
        Math.abs(slice[i].high - slice[i - 1].close),
        Math.abs(slice[i].low - slice[i - 1].close)
      )
    );
  }
  let atrVal = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  let upper = 0;
  let lower = 0;
  let trend = 1;
  for (let i = period; i < slice.length; i++) {
    atrVal = (atrVal * (period - 1) + trs[i]) / period;
    const hl2 = (slice[i].high + slice[i].low) / 2;
    const bu = hl2 + mult * atrVal;
    const bl = hl2 - mult * atrVal;
    upper = i === period || bu < upper || slice[i - 1].close > upper ? bu : upper;
    lower = i === period || bl > lower || slice[i - 1].close < lower ? bl : lower;
    if (slice[i].close > upper) trend = 1;
    else if (slice[i].close < lower) trend = -1;
  }
  return trend;
}

function calcSessionVwapLocal(candles: ForensicsCandleBar[]): number | null {
  if (!candles.length) return null;
  const lastDay = new Date(candles[candles.length - 1].openTime).toISOString().slice(0, 10);
  const dayBars = candles.filter((b) => new Date(b.openTime).toISOString().slice(0, 10) === lastDay);
  const target = dayBars.length >= 2 ? dayBars : candles.slice(-24);
  let pvSum = 0;
  let vSum = 0;
  for (const b of target) {
    const tp = (b.high + b.low + b.close) / 3;
    pvSum += tp * b.volume;
    vSum += b.volume;
  }
  return vSum > 0 ? pvSum / vSum : null;
}

function calcCompactVpvrLocal(candles: ForensicsCandleBar[], binsCount = 24) {
  const windowBars = candles.slice(-48);
  if (windowBars.length < 4) return null;
  let lowMin = Infinity;
  let highMax = -Infinity;
  for (const b of windowBars) {
    if (b.low < lowMin) lowMin = b.low;
    if (b.high > highMax) highMax = b.high;
  }
  const span = highMax - lowMin;
  if (!Number.isFinite(span) || span <= 0) return null;
  const step = span / binsCount;
  const bins = new Array(binsCount).fill(0);
  let totalVol = 0;
  for (const b of windowBars) {
    const tp = (b.high + b.low + b.close) / 3;
    const idx = Math.max(0, Math.min(binsCount - 1, Math.floor((tp - lowMin) / step)));
    bins[idx] += b.volume;
    totalVol += b.volume;
  }
  let pocIdx = 0;
  let pocVol = -1;
  for (let i = 0; i < binsCount; i++) {
    if (bins[i] > pocVol) {
      pocVol = bins[i];
      pocIdx = i;
    }
  }
  let lo = pocIdx;
  let hi = pocIdx;
  let acc = bins[pocIdx];
  const targetVol = totalVol * 0.7;
  while (acc < targetVol && (lo > 0 || hi < binsCount - 1)) {
    const leftVol = lo > 0 ? bins[lo - 1] : -1;
    const rightVol = hi < binsCount - 1 ? bins[hi + 1] : -1;
    if (rightVol >= leftVol && hi < binsCount - 1) {
      hi++;
      acc += bins[hi];
    } else if (lo > 0) {
      lo--;
      acc += bins[lo];
    } else {
      break;
    }
  }
  return {
    pocPrice: lowMin + (pocIdx + 0.5) * step,
    valPrice: lowMin + lo * step,
    vahPrice: lowMin + (hi + 1) * step
  };
}

function calcBarDeltaProxy(b: ForensicsCandleBar): number {
  if (Number.isFinite(b.takerBuyBaseVol) && Number(b.takerBuyBaseVol) >= 0 && b.volume > 0) {
    const buyVol = Math.min(b.volume, Number(b.takerBuyBaseVol));
    const sellVol = Math.max(0, b.volume - buyVol);
    return buyVol - sellVol;
  }
  const range = b.high - b.low;
  if (range <= 0) return 0;
  const clv = ((b.close - b.low) - (b.high - b.close)) / range;
  return b.volume * clv;
}

function calcCvdWindowLocal(candles: ForensicsCandleBar[]) {
  const slice = candles.slice(-48);
  if (!slice.length) return { cvd: 0, slope5: 0 };
  const cum: number[] = [];
  let running = 0;
  for (const b of slice) {
    running += calcBarDeltaProxy(b);
    cum.push(running);
  }
  const last = cum[cum.length - 1] || 0;
  const prev5 = cum[Math.max(0, cum.length - 6)] || 0;
  return { cvd: last, slope5: last - prev5 };
}

function calcClassicTfSummary(candles: ForensicsCandleBar[]) {
  if (candles.length < 55) {
    return { bias: 0, rsi: 50, atrPct: 0, volumeRatio: 1, ema21DistAtr: 0, stDir: 0, ribbonBull: false, ribbonBear: false, macdHist: 0, macdPrevHist: 0 };
  }
  const closes = candles.map((c) => c.close);
  const lastClose = closes[closes.length - 1];
  const e9 = calcEmaSeriesLocal(closes, 9).at(-1) || lastClose;
  const e21 = calcEmaSeriesLocal(closes, 21).at(-1) || lastClose;
  const e50 = calcEmaSeriesLocal(closes, 50).at(-1) || lastClose;
  const rsi = calcRsiLocal(closes, 14);
  const atr = calcAtrLocal(candles, 14);
  const atrPct = lastClose > 0 ? (atr / lastClose) * 100 : 0;
  const stDir = calcSuperTrendLocal(candles, 10, 3.0);
  const macd = calcMacdLocal(closes);
  const prior20 = candles.length >= 21 ? candles.slice(-21, -1) : candles.slice(-20);
  const avgVol20 = prior20.reduce((s, c) => s + c.volume, 0) / Math.max(1, prior20.length);
  const volumeRatio = avgVol20 > 0 ? candles[candles.length - 1].volume / avgVol20 : 1;

  let bias = 0;
  const ribbonBull = e9 > e21 && e21 > e50 && lastClose > e21;
  const ribbonBear = e9 < e21 && e21 < e50 && lastClose < e21;
  if (ribbonBull) bias += 40;
  else if (ribbonBear) bias -= 40;
  else if (e9 > e21) bias += 16;
  else if (e9 < e21) bias -= 16;

  if (stDir === 1) bias += 30;
  else if (stDir === -1) bias -= 30;

  if (rsi >= 43 && rsi <= 65) bias += 20;
  else if (rsi >= 36 && rsi <= 56) bias -= 15;

  if (macd.hist > 0 && macd.hist >= macd.prevHist * 0.95) bias += 10;
  else if (macd.hist < 0 && macd.hist <= macd.prevHist * 0.95) bias -= 10;

  return {
    bias: Math.max(-100, Math.min(100, bias)),
    rsi,
    atrPct,
    volumeRatio,
    ema21DistAtr: atr > 0 ? (lastClose - e21) / atr : 0,
    stDir,
    ribbonBull,
    ribbonBear,
    macdHist: macd.hist,
    macdPrevHist: macd.prevHist
  };
}

function calcSmcStructureLabel(candles: ForensicsCandleBar[]): string {
  const slice = candles.slice(-60);
  if (slice.length < 20) return 'INSUFFICIENT_BARS';
  const swingHighs: number[] = [];
  const swingLows: number[] = [];
  for (let i = 3; i < slice.length - 3; i++) {
    const h = slice[i].high;
    const l = slice[i].low;
    const isH =
      h >= slice[i - 1].high && h >= slice[i - 2].high && h >= slice[i - 3].high &&
      h >= slice[i + 1].high && h >= slice[i + 2].high && h >= slice[i + 3].high;
    const isL =
      l <= slice[i - 1].low && l <= slice[i - 2].low && l <= slice[i - 3].low &&
      l <= slice[i + 1].low && l <= slice[i + 2].low && l <= slice[i + 3].low;
    if (isH) swingHighs.push(h);
    if (isL) swingLows.push(l);
  }
  const lastClose = slice[slice.length - 1].close;
  const lastSwingHigh = swingHighs.at(-1) ?? Math.max(...slice.slice(-20).map((b) => b.high));
  const lastSwingLow = swingLows.at(-1) ?? Math.min(...slice.slice(-20).map((b) => b.low));
  if (lastClose > lastSwingHigh) return 'BULL_BOS';
  if (lastClose < lastSwingLow) return 'BEAR_BOS';
  if (swingHighs.length >= 2 && swingHighs[swingHighs.length - 1] > swingHighs[swingHighs.length - 2]) {
    return 'BULL_STRUCTURE';
  }
  if (swingLows.length >= 2 && swingLows[swingLows.length - 1] < swingLows[swingLows.length - 2]) {
    return 'BEAR_STRUCTURE';
  }
  return 'RANGE_INTERNAL';
}

function pearsonCorrelation(xs: number[], ys: number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 4) return null;
  const a = xs.slice(-n);
  const b = ys.slice(-n);
  const meanA = a.reduce((s, v) => s + v, 0) / n;
  const meanB = b.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  return den > 0 ? Number((num / den).toFixed(3)) : null;
}

// ---------------------------------------------------------------------------
// Phase 2: Trade Normalization & Unification
// ---------------------------------------------------------------------------

export interface RawTradeSourceInput {
  id: string;
  symbol?: string;
  pair?: string;
  timeframe?: string;
  direction?: string;
  status?: string;
  entry_price?: number;
  entryPrice?: number;
  sl_price?: number;
  stopLossPrice?: number;
  tp1_price?: number | null;
  leverage?: number;
  leverageNum?: number;
  roi_pct?: number;
  net_roi_pct?: number;
  mae_pct?: number;
  mfe_pct?: number;
  score?: number;
  archived?: boolean;
  hit_10_pct_roi?: boolean;
  hit_10_pct_at?: string | null;
  sl_hit_before_10?: boolean;
  summary_bucket?: string;
  raw_data?: Record<string, unknown> | null;
  created_at?: string;
  createdAtMs?: number;
  updated_at?: string;
  lastCheckedAtMs?: number;
  stoppedOutAtMs?: number | null;
  closedAtMs?: number | null;
  [key: string]: unknown;
}

export function normalizeTradeForForensics(
  rawRow: RawTradeSourceInput,
  sourceLabel = 'SUPABASE',
  duplicateCount = 0
): NormalizedTradeRecord {
  const rd = (rawRow.raw_data && typeof rawRow.raw_data === 'object' ? rawRow.raw_data : rawRow) as Record<string, unknown>;
  const symbol = String(rawRow.symbol || rd.symbol || '').toUpperCase().trim() || 'UNKNOWN';
  const pair = String(rd.pair || rawRow.pair || `${symbol.replace(/USDT$/, '')}/USDT`);
  const direction: 'LONG' | 'SHORT' = String(rawRow.direction || rd.direction || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
  const timeframe = String(rawRow.timeframe || rd.timeframe || '15m');
  const entryPrice = Number(rawRow.entry_price ?? rawRow.entryPrice ?? rd.entryPrice ?? 0);
  const slPrice = Number(rawRow.sl_price ?? rawRow.stopLossPrice ?? rd.stopLossPrice ?? 0);
  const targets = Array.isArray(rd.targets) ? (rd.targets as Array<Record<string, unknown>>) : [];
  const tp1Raw = Number(rawRow.tp1_price ?? targets[0]?.price ?? 0);
  const tp1Price = Number.isFinite(tp1Raw) && tp1Raw > 0 ? tp1Raw : null;
  const leverage = Math.max(1, Number(rawRow.leverage ?? rawRow.leverageNum ?? rd.leverageNum ?? 5));

  const createdMs =
    Number(rawRow.createdAtMs || rd.createdAtMs || 0) ||
    (rawRow.created_at ? Date.parse(String(rawRow.created_at)) : 0) ||
    Date.now();
  const updatedMs =
    Number(rawRow.stoppedOutAtMs || rawRow.closedAtMs || rd.stoppedOutAtMs || rd.closedAtMs || 0) ||
    (rd.hit_10_pct_at ? Date.parse(String(rd.hit_10_pct_at)) : 0) ||
    (rawRow.updated_at ? Date.parse(String(rawRow.updated_at)) : 0) ||
    Number(rawRow.lastCheckedAtMs || 0);

  const statusUpper = String(rawRow.status || rd.status || 'ACTIVE').toUpperCase();
  const tradeLike: TradeLike = {
    direction,
    entryPrice,
    stopLossPrice: slPrice,
    leverageNum: leverage,
    targets: targets.map((t) => ({
      level: Number(t.level || 1),
      label: String(t.label || 'TP1'),
      price: Number(t.price || 0),
      expectedRoiPct: Number(t.expectedRoiPct || 10),
      hit: Boolean(t.hit),
      hitAtMs: typeof t.hitAtMs === 'number' ? t.hitAtMs : null
    })),
    highestTpHit: Number(rd.highestTpHit ?? 0),
    stoppedOut: Boolean(rd.sl_hit || rd.stoppedOut || statusUpper === 'SL HIT'),
    status: statusUpper,
    sl_hit: Boolean(rd.sl_hit),
    isClosedHistory: Boolean(rawRow.archived || rd.frozen || statusUpper === 'CLOSED' || statusUpper === 'SL HIT'),
    roi_pct: Number(rawRow.roi_pct ?? rd.roi_pct ?? 0),
    net_roi_pct: Number(rd.net_roi_pct ?? rawRow.net_roi_pct ?? rawRow.roi_pct ?? 0),
    closedRoiPct: Number(rd.net_roi_pct ?? rawRow.roi_pct ?? 0),
    summary_bucket: String(rawRow.summary_bucket ?? rd.summary_bucket ?? ''),
    hit_10_pct_roi: Boolean(rawRow.hit_10_pct_roi ?? rd.hit_10_pct_roi),
    sl_hit_before_10: Boolean(rawRow.sl_hit_before_10 ?? rd.sl_hit_before_10)
  };

  const classified = classifyTradeOutcome(tradeLike);
  const netRoiPct = Number(Number(rawRow.roi_pct ?? rd.net_roi_pct ?? classified.displayRoiPct ?? 0).toFixed(2));
  const feeRoiPct = Number(Number(rd.fee_roi_pct ?? ROUND_TRIP_FEE_RATE * leverage * 100).toFixed(2));
  const grossRoiPct = Number((netRoiPct + feeRoiPct).toFixed(2));

  const missingFields: string[] = [];
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) missingFields.push('entry_price');
  if (!Number.isFinite(slPrice) || slPrice <= 0) missingFields.push('sl_price');
  if (!tp1Price) missingFields.push('tp1_price');
  if (!rd.indicator_snapshot) missingFields.push('raw_data.indicator_snapshot');
  if (!rd.deltaRiverBonus) missingFields.push('raw_data.deltaRiverBonus');

  let outcome: ForensicsTradeOutcome = 'OPEN';
  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(slPrice) || slPrice <= 0) {
    outcome = 'INCOMPLETE';
  } else if (classified.isTenPercentWin) {
    outcome = 'WIN';
  } else if (classified.isStrictLoss || netRoiPct <= -0.25) {
    outcome = 'LOSS';
  } else if (classified.isBreakevenSmall || (tradeLike.isClosedHistory && Math.abs(netRoiPct) < 0.25)) {
    outcome = 'BE';
  } else if (tradeLike.isClosedHistory) {
    outcome = netRoiPct >= 0 ? 'WIN' : 'LOSS';
  }

  const exitTimestampMs =
    outcome === 'OPEN'
      ? null
      : updatedMs > createdMs
      ? updatedMs
      : createdMs + 900_000;

  let exitPrice: number | null = null;
  if (outcome !== 'OPEN' && entryPrice > 0) {
    if (outcome === 'LOSS' && slPrice > 0 && statusUpper === 'SL HIT') {
      exitPrice = slPrice;
    } else if (outcome === 'WIN' && tp1Price && Math.abs(netRoiPct - 10) < 2) {
      exitPrice = tp1Price;
    } else {
      const grossMove = (grossRoiPct / 100) / leverage;
      exitPrice = direction === 'LONG' ? entryPrice * (1 + grossMove) : entryPrice * (1 - grossMove);
    }
  }

  const executionEvents: NormalizedTradeRecord['executionEvents'] = [
    {
      eventTimeMs: createdMs,
      eventType: 'SIGNAL_CREATED',
      price: entryPrice || null,
      roiPct: 0,
      source: sourceLabel,
      details: `${direction} ${pair} @ ${entryPrice} (${leverage}x, Score ${rawRow.score ?? 0}%)`
    }
  ];
  if (rd.hit_10_pct_at) {
    const hitMs = Date.parse(String(rd.hit_10_pct_at));
    if (Number.isFinite(hitMs)) {
      executionEvents.push({
        eventTimeMs: hitMs,
        eventType: 'TP1_10PCT_LOCKED',
        price: tp1Price,
        roiPct: 10.0,
        source: sourceLabel,
        details: 'Locked +10% Net ROI Milestone'
      });
    }
  }
  if (outcome === 'LOSS' || outcome === 'BE' || (outcome === 'WIN' && exitTimestampMs)) {
    executionEvents.push({
      eventTimeMs: exitTimestampMs || updatedMs || createdMs,
      eventType: outcome === 'LOSS' ? 'SL_HIT_CLOSED' : outcome === 'WIN' ? 'WIN_CLOSED' : 'CLOSED_BE',
      price: exitPrice,
      roiPct: netRoiPct,
      source: sourceLabel,
      details: `Final Status: ${statusUpper} (${netRoiPct >= 0 ? '+' : ''}${netRoiPct.toFixed(2)}% Net ROI)`
    });
  }

  const indicatorSnapshot =
    rd.indicator_snapshot && typeof rd.indicator_snapshot === 'object'
      ? (rd.indicator_snapshot as Record<string, unknown>)
      : null;
  const deltaRiverObj =
    rd.deltaRiverBonus && typeof rd.deltaRiverBonus === 'object'
      ? (rd.deltaRiverBonus as Record<string, unknown>)
      : null;
  const superTenObj =
    rd.super_ten_indicators && typeof rd.super_ten_indicators === 'object'
      ? (rd.super_ten_indicators as Record<string, unknown>)
      : null;

  const totalFieldsChecked = 5;
  const completenessPct = Math.round(((totalFieldsChecked - missingFields.length) / totalFieldsChecked) * 100);

  return {
    tradeId: String(rawRow.id),
    symbol,
    pair,
    timeframe,
    direction,
    status: statusUpper,
    outcome,
    sourceSystem: String(rd.source || 'UNKNOWN'),
    entryTimestampMs: createdMs,
    exitTimestampMs,
    entryPrice,
    exitPrice,
    slPrice,
    tp1Price,
    leverage,
    netRoiPct,
    grossRoiPct,
    feeRoiPct,
    mfePct: Number(rawRow.mfe_pct ?? rd.mfe_pct ?? 0),
    maePct: Number(rawRow.mae_pct ?? rd.mae_pct ?? 0),
    score: Number(rawRow.score ?? rd.score ?? 0),
    baseScore: rd.base_score !== undefined ? Number(rd.base_score) : null,
    deltaRiverBonusPts: rd.delta_river_bonus !== undefined ? Number(rd.delta_river_bonus) : null,
    reasonBreakdown: rd.reasonBreakdown ? String(rd.reasonBreakdown) : null,
    recordedIndicatorSnapshot: indicatorSnapshot,
    recordedDeltaRiver: deltaRiverObj,
    recordedSuperTen: superTenObj,
    rawSources: [sourceLabel],
    missingFields,
    completenessPct,
    duplicateCount,
    executionEvents
  };
}

// ---------------------------------------------------------------------------
// Phase 3: 10-Timestamp Zero-Look-Ahead Indicator Reconstructor
// ---------------------------------------------------------------------------

export function computeClassicCandidateAtSlice(
  symbol: string,
  k15m: ForensicsCandleBar[],
  k1h: ForensicsCandleBar[],
  k4h: ForensicsCandleBar[],
  direction: 'LONG' | 'SHORT'
): { score: number; htf1hTrend: 'BULLISH' | 'BEARISH' | 'MIXED'; htf4hTrend: 'BULLISH' | 'BEARISH' | 'MIXED'; superTrend15m: number; superTrend1h: number } {
  const tf15m = calcClassicTfSummary(k15m);
  const tf1h = calcClassicTfSummary(k1h);
  const tf4h = calcClassicTfSummary(k4h);
  const isLong = direction === 'LONG';
  const b15 = isLong ? tf15m.bias : -tf15m.bias;
  const b1h = isLong ? tf1h.bias : -tf1h.bias;
  const b4h = isLong ? tf4h.bias : -tf4h.bias;
  const dirComp = b15 * 0.25 + b1h * 0.4 + b4h * 0.35;
  const sameSign = b15 >= 15 && b1h >= 15 && b4h >= 15 ? 14 : 0;
  let conf = 1; // R:R
  if (dirComp >= 25) conf++;
  if ((isLong && tf15m.stDir === 1) || (!isLong && tf15m.stDir === -1)) conf++;
  if ((isLong && tf1h.stDir === 1) || (!isLong && tf1h.stDir === -1)) conf++;
  if (sameSign > 0 || b1h > 15) conf++;

  const opp =
    (b15 < 0 ? 1 : 0) +
    (b1h < 0 ? 1 : 0) +
    (b4h < 0 ? 1 : 0) +
    ((isLong ? tf15m.stDir < 0 : tf15m.stDir > 0) ? 1 : 0) +
    ((isLong ? tf1h.stDir < 0 : tf1h.stDir > 0) ? 1 : 0);

  const macdAligned = isLong
    ? tf15m.macdHist > 0 && tf15m.macdHist >= tf15m.macdPrevHist * 0.95
    : tf15m.macdHist < 0 && tf15m.macdHist <= tf15m.macdPrevHist * 0.95;

  const verified = opp < 2 && conf >= 4;
  const rawScore =
    dirComp > 0
      ? Math.round(45 + dirComp * 0.55 + sameSign + (macdAligned ? 4 : 0))
      : Math.max(0, Math.round(35 + dirComp * 0.35));
  const score =
    verified && dirComp > 0
      ? Math.max(78, Math.min(99, Math.round(rawScore * 1.15)))
      : Math.max(0, Math.min(76, rawScore));

  const closes1h = k1h.map((c) => c.close);
  const e21_1h = closes1h.length >= 21 ? calcEmaSeriesLocal(closes1h, 21).at(-1) || 0 : 0;
  const e50_1h = closes1h.length >= 50 ? calcEmaSeriesLocal(closes1h, 50).at(-1) || 0 : 0;
  const last1h = closes1h.at(-1) || 0;
  const htf1hTrend: 'BULLISH' | 'BEARISH' | 'MIXED' =
    closes1h.length >= 50 && e21_1h > e50_1h && last1h > e50_1h && tf1h.bias > 0
      ? 'BULLISH'
      : closes1h.length >= 50 && e21_1h < e50_1h && last1h < e50_1h && tf1h.bias < 0
      ? 'BEARISH'
      : 'MIXED';

  const closes4h = k4h.map((c) => c.close);
  const e21_4h = closes4h.length >= 21 ? calcEmaSeriesLocal(closes4h, 21).at(-1) || 0 : 0;
  const e50_4h = closes4h.length >= 50 ? calcEmaSeriesLocal(closes4h, 50).at(-1) || 0 : 0;
  const last4h = closes4h.at(-1) || 0;
  const htf4hTrend: 'BULLISH' | 'BEARISH' | 'MIXED' =
    closes4h.length >= 50 && e21_4h > e50_4h && last4h > e50_4h && tf4h.bias > 0
      ? 'BULLISH'
      : closes4h.length >= 50 && e21_4h < e50_4h && last4h < e50_4h && tf4h.bias < 0
      ? 'BEARISH'
      : 'MIXED';

  return { score, htf1hTrend, htf4hTrend, superTrend15m: tf15m.stDir, superTrend1h: tf1h.stDir };
}

export function reconstructTradeCheckpoints(params: {
  trade: NormalizedTradeRecord;
  barsPrimary: ForensicsCandleBar[];
  bars1h: ForensicsCandleBar[];
  bars4h: ForensicsCandleBar[];
  btcBarsPrimary: ForensicsCandleBar[];
  btcBars1h: ForensicsCandleBar[];
}): {
  checkpoints: CheckpointIndicatorSnapshot[];
  quant65AtEntry: Quant65EvaluationResult | null;
  multiAgentAtEntry: MultiAgentPipelineResult | null;
} {
  const { trade, barsPrimary, bars1h, bars4h, btcBarsPrimary, btcBars1h } = params;
  const tfMs = intervalToMsForensics(trade.timeframe);
  const entryTs = trade.entryTimestampMs;
  const exitTs = trade.exitTimestampMs || barsPrimary.at(-1)?.openTime || entryTs + tfMs;

  const checkpointTimes: Array<{ key: CheckpointKey; ts: number; strictBefore: boolean }> = [
    { key: '-60m', ts: entryTs - 60 * 60_000, strictBefore: false },
    { key: '-30m', ts: entryTs - 30 * 60_000, strictBefore: false },
    { key: '-15m', ts: entryTs - 15 * 60_000, strictBefore: false },
    { key: 'before_entry', ts: entryTs, strictBefore: true },
    { key: 'entry', ts: entryTs, strictBefore: false },
    { key: '+15m', ts: entryTs + 15 * 60_000, strictBefore: false },
    { key: '+30m', ts: entryTs + 30 * 60_000, strictBefore: false },
    { key: '+60m', ts: entryTs + 60 * 60_000, strictBefore: false },
    { key: 'before_exit', ts: exitTs, strictBefore: true },
    { key: 'exit', ts: exitTs, strictBefore: false }
  ];

  let quant65AtEntry: Quant65EvaluationResult | null = null;
  let multiAgentAtEntry: MultiAgentPipelineResult | null = null;

  const snapshots: CheckpointIndicatorSnapshot[] = checkpointTimes.map(({ key, ts, strictBefore }) => {
    const sliceP = sliceCandlesZeroLookAhead(barsPrimary, ts, tfMs, strictBefore);
    const slice1h = sliceCandlesZeroLookAhead(bars1h, ts, 3_600_000, strictBefore);
    const slice4h = sliceCandlesZeroLookAhead(bars4h, ts, 14_400_000, strictBefore);
    const sliceBtcP = sliceCandlesZeroLookAhead(btcBarsPrimary, ts, tfMs, strictBefore);
    const sliceBtc1h = sliceCandlesZeroLookAhead(btcBars1h, ts, 3_600_000, strictBefore);

    const missingFeeds: Array<{ field: string; reason: string }> = [];
    const recSnap = key === 'entry' ? trade.recordedIndicatorSnapshot : null;
    const recDr = key === 'entry' ? trade.recordedDeltaRiver : null;

    const fundingRatePct =
      recSnap && typeof recSnap.fundingRatePct === 'number' ? recSnap.fundingRatePct : null;
    const oiChangePct =
      recSnap && typeof recSnap.oiChangePct === 'number' ? recSnap.oiChangePct : null;
    const topLongShortRatio =
      recSnap && typeof recSnap.topLongShortRatio === 'number' ? recSnap.topLongShortRatio : null;
    const domImbalancePct =
      recDr && typeof recDr.domImbalancePct === 'number' ? recDr.domImbalancePct : null;

    if (fundingRatePct === null) {
      missingFeeds.push({
        field: 'fundingRatePct',
        reason: key === 'entry'
          ? 'Not recorded in raw_data.indicator_snapshot (or Binance/Bybit API geo-blocked at signal time)'
          : 'Historical point-in-time funding rate not stored per 15m checkpoint'
      });
    }
    if (oiChangePct === null) {
      missingFeeds.push({
        field: 'oiChangePct',
        reason: 'Historical Open Interest delta not retained at this timestamp'
      });
    }
    if (domImbalancePct === null) {
      missingFeeds.push({
        field: 'domImbalancePct',
        reason: 'Historical L2 DOM order book snapshots are not persisted by exchange REST klines'
      });
    }

    if (sliceP.length < 15) {
      return {
        checkpoint: key,
        checkpointTimeMs: ts,
        checkpointIso: new Date(ts).toISOString(),
        snapshotMode: recSnap ? 'MIXED' : 'RECONSTRUCTED',
        candleCountUsed: sliceP.length,
        closePrice: sliceP.at(-1)?.close ?? null,
        ema9: null,
        ema21: null,
        ema50: null,
        ema200_1h: null,
        ema21DistAtr: null,
        superTrend15m: null,
        superTrend1h: null,
        htf1hTrend: null,
        htf4hTrend: null,
        adx14: null,
        plusDi: null,
        minusDi: null,
        adxRising: null,
        rsi14: null,
        macdHist: null,
        macdSlope: null,
        atr14Pct: null,
        bbBandwidthPct: null,
        bbPercentB: null,
        volumeRatio: null,
        sessionVwap: null,
        vwapDistPct: null,
        pocPrice: null,
        vahPrice: null,
        valPrice: null,
        pocDistPct: null,
        cvdProxy: null,
        cvd5BarSlope: null,
        hurstH: null,
        chop14: null,
        smcStructure: null,
        btc1BarPct: null,
        btc4BarPct: null,
        btc1hBias: null,
        classicScore: null,
        quant65MasterScore: null,
        regime: null,
        fundingRatePct,
        oiChangePct,
        topLongShortRatio,
        domImbalancePct,
        missingFeeds
      };
    }

    const closes = sliceP.map((b) => b.close);
    const lastClose = closes[closes.length - 1];
    const ema9 = Number((calcEmaSeriesLocal(closes, 9).at(-1) || lastClose).toFixed(8));
    const ema21 = Number((calcEmaSeriesLocal(closes, 21).at(-1) || lastClose).toFixed(8));
    const ema50 = Number((calcEmaSeriesLocal(closes, 50).at(-1) || lastClose).toFixed(8));

    const closes1h = slice1h.map((b) => b.close);
    const ema200_1h = closes1h.length >= 50
      ? Number((calcEmaSeriesLocal(closes1h, Math.min(200, closes1h.length)).at(-1) || 0).toFixed(8))
      : null;

    const atr14 = calcAtrLocal(sliceP, 14);
    const atr14Pct = lastClose > 0 ? Number(((atr14 / lastClose) * 100).toFixed(3)) : null;
    const rawDistAtr = atr14 > 0 ? (lastClose - ema21) / atr14 : 0;
    const ema21DistAtr = Number(
      (trade.direction === 'LONG' ? rawDistAtr : -rawDistAtr).toFixed(2)
    );

    const adxInfo = calcAdxLocal(sliceP, 14);
    const rsi14 = Number(calcRsiLocal(closes, 14).toFixed(2));
    const macd = calcMacdLocal(closes);
    const bb = calcBollingerLocal(closes, 20, 2);

    const prior20 = sliceP.length >= 21 ? sliceP.slice(-21, -1) : sliceP.slice(-20);
    const avgVol20 = prior20.reduce((s, b) => s + b.volume, 0) / Math.max(1, prior20.length);
    const volumeRatio = avgVol20 > 0 ? Number((sliceP[sliceP.length - 1].volume / avgVol20).toFixed(2)) : null;

    const sessionVwap = calcSessionVwapLocal(sliceP);
    const vwapDistPct =
      sessionVwap && sessionVwap > 0 ? Number((((lastClose - sessionVwap) / sessionVwap) * 100).toFixed(3)) : null;

    const vpvr = calcCompactVpvrLocal(sliceP, 24);
    const pocDistPct =
      vpvr && vpvr.pocPrice > 0 ? Number((((lastClose - vpvr.pocPrice) / vpvr.pocPrice) * 100).toFixed(3)) : null;

    const cvdInfo = calcCvdWindowLocal(sliceP);
    const smcStructure = calcSmcStructureLabel(sliceP);

    const classic = computeClassicCandidateAtSlice(trade.symbol, sliceP, slice1h, slice4h, trade.direction);

    let btc1BarPct: number | null = null;
    let btc4BarPct: number | null = null;
    let btc1hBias: 'BULLISH' | 'BEARISH' | 'MIXED' | null = null;
    if (sliceBtcP.length >= 6) {
      const c = sliceBtcP[sliceBtcP.length - 1];
      const p1 = sliceBtcP[sliceBtcP.length - 2];
      const p4 = sliceBtcP[sliceBtcP.length - 5];
      btc1BarPct = p1.close > 0 ? Number((((c.close - p1.close) / p1.close) * 100).toFixed(3)) : null;
      btc4BarPct = p4.close > 0 ? Number((((c.close - p4.close) / p4.close) * 100).toFixed(3)) : null;
    }
    if (sliceBtc1h.length >= 55) {
      const btcSum1h = calcClassicTfSummary(sliceBtc1h);
      btc1hBias = btcSum1h.bias > 15 ? 'BULLISH' : btcSum1h.bias < -15 ? 'BEARISH' : 'MIXED';
    }

    let quant65MasterScore: number | null = null;
    let hurstH: number | null = null;
    let chop14: number | null = null;
    let regime: string | null = null;

    if (sliceP.length >= 25) {
      try {
        const qRes = evaluateAll65({
          symbol: trade.symbol,
          timeframe: trade.timeframe,
          candlesPrimary: sliceP,
          candles1h: slice1h,
          candles4h: slice4h,
          btcCandlesPrimary: trade.symbol === 'BTCUSDT' ? sliceP : sliceBtcP,
          btcCandles1h: trade.symbol === 'BTCUSDT' ? slice1h : sliceBtc1h
        });
        quant65MasterScore = qRes.masterScore;
        hurstH = Number(qRes.hurstH.toFixed(3));
        chop14 = Number(qRes.chop14.toFixed(2));
        regime = qRes.regime;
        if (key === 'entry') {
          quant65AtEntry = qRes;
        }
      } catch {
        // Fallback if tiny bar slice
      }
    }

    if (key === 'entry' && sliceP.length >= 35) {
      try {
        const toUnified = (arr: ForensicsCandleBar[]) =>
          arr.map((b) => ({
            openTime: b.openTime,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
            volume: b.volume,
            takerBuyBaseVol: Number.isFinite(b.takerBuyBaseVol) ? Number(b.takerBuyBaseVol) : b.volume * 0.5
          }));
        multiAgentAtEntry = runMultiAgentPipeline({
          symbol: trade.symbol,
          timeframe: trade.timeframe,
          barsPrimary: toUnified(sliceP),
          bars1h: toUnified(slice1h),
          bars4h: toUnified(slice4h),
          publicFeeds: {
            symbol: trade.symbol,
            fetchedAt: ts,
            funding:
              fundingRatePct !== null
                ? {
                    symbol: trade.symbol,
                    latestRatePct: fundingRatePct,
                    meanRatePct: fundingRatePct,
                    stdDevPct: 0.01,
                    zScore: 0,
                    historyPct: [fundingRatePct]
                  }
                : null,
            openInterest: null,
            bybitOi: null,
            topLongShort: null,
            spotPerpBasis: null,
            orderBook: null,
            orderBookRaw: null,
            aggTrades: [],
            deribit: null,
            fearGreed: null,
            btcDominance: null
          }
        });
      } catch {
        // Non-fatal
      }
    }

    return {
      checkpoint: key,
      checkpointTimeMs: ts,
      checkpointIso: new Date(ts).toISOString(),
      snapshotMode: recSnap || recDr ? 'MIXED' : 'RECONSTRUCTED',
      candleCountUsed: sliceP.length,
      closePrice: lastClose,
      ema9,
      ema21,
      ema50,
      ema200_1h,
      ema21DistAtr,
      superTrend15m: classic.superTrend15m,
      superTrend1h: classic.superTrend1h,
      htf1hTrend: classic.htf1hTrend,
      htf4hTrend: classic.htf4hTrend,
      adx14: Number(adxInfo.adx.toFixed(2)),
      plusDi: Number(adxInfo.plusDi.toFixed(2)),
      minusDi: Number(adxInfo.minusDi.toFixed(2)),
      adxRising: adxInfo.adxRising,
      rsi14,
      macdHist: Number(macd.hist.toFixed(6)),
      macdSlope: Number(macd.slope.toFixed(6)),
      atr14Pct,
      bbBandwidthPct: Number(bb.bandwidthPct.toFixed(3)),
      bbPercentB: Number(bb.percentB.toFixed(3)),
      volumeRatio,
      sessionVwap: sessionVwap ? Number(sessionVwap.toFixed(8)) : null,
      vwapDistPct,
      pocPrice: vpvr ? Number(vpvr.pocPrice.toFixed(8)) : null,
      vahPrice: vpvr ? Number(vpvr.vahPrice.toFixed(8)) : null,
      valPrice: vpvr ? Number(vpvr.valPrice.toFixed(8)) : null,
      pocDistPct,
      cvdProxy: Number(cvdInfo.cvd.toFixed(2)),
      cvd5BarSlope: Number(cvdInfo.slope5.toFixed(2)),
      hurstH,
      chop14,
      smcStructure,
      btc1BarPct,
      btc4BarPct,
      btc1hBias,
      classicScore: classic.score,
      quant65MasterScore,
      regime,
      fundingRatePct,
      oiChangePct,
      topLongShortRatio,
      domImbalancePct,
      missingFeeds
    };
  });

  return { checkpoints: snapshots, quant65AtEntry, multiAgentAtEntry };
}

// ---------------------------------------------------------------------------
// Phases 4 – 8: Full Individual Trade Forensics Investigator
// ---------------------------------------------------------------------------

export function investigateTradeForensics(params: {
  trade: NormalizedTradeRecord;
  barsPrimary: ForensicsCandleBar[];
  bars1h: ForensicsCandleBar[];
  bars4h: ForensicsCandleBar[];
  btcBarsPrimary: ForensicsCandleBar[];
  btcBars1h: ForensicsCandleBar[];
  feedSource?: string;
}): TradeForensicsInvestigation {
  const { trade, barsPrimary, bars1h, bars4h, btcBarsPrimary, btcBars1h, feedSource = 'BINANCE_PUBLIC' } = params;
  const tfMs = intervalToMsForensics(trade.timeframe);

  // Phase 3: Reconstruct 10 checkpoints strictly with zero look-ahead
  const { checkpoints, quant65AtEntry, multiAgentAtEntry } = reconstructTradeCheckpoints({
    trade,
    barsPrimary,
    bars1h,
    bars4h,
    btcBarsPrimary,
    btcBars1h
  });

  const entryCp = checkpoints.find((c) => c.checkpoint === 'entry')!;
  const beforeEntryCp = checkpoints.find((c) => c.checkpoint === 'before_entry')!;
  const exitCp = checkpoints.find((c) => c.checkpoint === 'exit')!;

  // Phase 2/3 Parity Audit (Recorded vs Reconstructed at Entry)
  const recSnap = trade.recordedIndicatorSnapshot;
  const recDr = trade.recordedDeltaRiver;
  const adxRec = recSnap && typeof recSnap.adx15m === 'number' ? Number(recSnap.adx15m) : null;
  const rsiRec = recSnap && typeof recSnap.rsi15m === 'number' ? Number(recSnap.rsi15m) : null;
  const atrRec = recSnap && typeof recSnap.atr15mPct === 'number' ? Number(recSnap.atr15mPct) : null;
  const volRec = recSnap && typeof recSnap.volumeRatio === 'number' ? Number(recSnap.volumeRatio) : null;
  const cvdRec = recDr && typeof recDr.cvd === 'number' ? Number(recDr.cvd) : null;
  const pocRec = recDr && typeof recDr.pocPrice === 'number' && Number(recDr.pocPrice) > 0 ? Number(recDr.pocPrice) : null;

  const parity = {
    hasRecordedSnapshot: Boolean(recSnap || recDr),
    parityCheckedFields:
      (adxRec !== null && entryCp.adx14 !== null ? 1 : 0) +
      (rsiRec !== null && entryCp.rsi14 !== null ? 1 : 0) +
      (atrRec !== null && entryCp.atr14Pct !== null ? 1 : 0) +
      (volRec !== null && entryCp.volumeRatio !== null ? 1 : 0),
    adxRecorded: adxRec,
    adxReconstructed: entryCp.adx14,
    adxDelta: adxRec !== null && entryCp.adx14 !== null ? Number((adxRec - entryCp.adx14).toFixed(2)) : null,
    rsiRecorded: rsiRec,
    rsiReconstructed: entryCp.rsi14,
    rsiDelta: rsiRec !== null && entryCp.rsi14 !== null ? Number((rsiRec - entryCp.rsi14).toFixed(2)) : null,
    atrPctRecorded: atrRec,
    atrPctReconstructed: entryCp.atr14Pct,
    atrPctDelta: atrRec !== null && entryCp.atr14Pct !== null ? Number((atrRec - entryCp.atr14Pct).toFixed(3)) : null,
    volRatioRecorded: volRec,
    volRatioReconstructed: entryCp.volumeRatio,
    scoreRecorded: trade.baseScore ?? trade.score,
    scoreReconstructed: entryCp.classicScore,
    cvdRecorded: cvdRec,
    pocRecorded: pocRec,
    pocReconstructed: entryCp.pocPrice
  };

  // Phase 5: Entry Decision Forensics across Core Active + Quant Indicators
  const isLong = trade.direction === 'LONG';
  const evaluateDir = (bullCond: boolean, bearCond: boolean): 'BULLISH' | 'BEARISH' | 'NEUTRAL' =>
    bullCond ? 'BULLISH' : bearCond ? 'BEARISH' : 'NEUTRAL';

  const evaluated: IndicatorSignalEvaluation[] = [];
  const pushEval = (
    id: string,
    name: string,
    category: IndicatorCategory12,
    dir: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'NULL',
    valEntry: string,
    valExit: string,
    note: string
  ) => {
    const aligned =
      dir === 'NULL' || dir === 'NEUTRAL'
        ? null
        : (isLong && dir === 'BULLISH') || (!isLong && dir === 'BEARISH');
    evaluated.push({
      indicatorId: id,
      name,
      category,
      directionAtEntry: dir,
      alignedWithTrade: aligned,
      valueAtEntry: valEntry,
      valueAtExit: valExit,
      note
    });
  };

  // 1. EMA Ribbon
  const ribbonDir =
    entryCp.ema9 !== null && entryCp.ema21 !== null && entryCp.ema50 !== null && entryCp.closePrice !== null
      ? evaluateDir(
          entryCp.ema9 > entryCp.ema21 && entryCp.ema21 > entryCp.ema50 && entryCp.closePrice > entryCp.ema21,
          entryCp.ema9 < entryCp.ema21 && entryCp.ema21 < entryCp.ema50 && entryCp.closePrice < entryCp.ema21
        )
      : 'NULL';
  pushEval(
    'live_ema_ribbon_9_21_50',
    'EMA Ribbon (9/21/50)',
    'Trend',
    ribbonDir,
    entryCp.ema21DistAtr !== null ? `${entryCp.ema21DistAtr}x ATR` : 'NULL',
    exitCp.ema21DistAtr !== null ? `${exitCp.ema21DistAtr}x ATR` : 'NULL',
    ribbonDir === 'NEUTRAL' ? 'EMA 9/21/50 tangled' : `Ribbon ${ribbonDir}`
  );

  // 2. HTF 1H & 4H Trend
  const htfDir =
    entryCp.htf4hTrend && entryCp.htf1hTrend
      ? evaluateDir(
          entryCp.htf4hTrend === 'BULLISH' && entryCp.htf1hTrend === 'BULLISH',
          entryCp.htf4hTrend === 'BEARISH' && entryCp.htf1hTrend === 'BEARISH'
        )
      : 'NULL';
  pushEval(
    'live_ema200_macro_1h',
    'HTF 1H & 4H Alignment',
    'Trend',
    htfDir,
    `1H:${entryCp.htf1hTrend ?? 'NULL'} / 4H:${entryCp.htf4hTrend ?? 'NULL'}`,
    `1H:${exitCp.htf1hTrend ?? 'NULL'} / 4H:${exitCp.htf4hTrend ?? 'NULL'}`,
    htfDir === 'NEUTRAL' ? 'HTF Mixed or partial alignment' : `Strict HTF ${htfDir}`
  );

  // 3. SuperTrend 15m
  const st15Dir =
    entryCp.superTrend15m !== null
      ? evaluateDir(entryCp.superTrend15m === 1, entryCp.superTrend15m === -1)
      : 'NULL';
  pushEval(
    'live_supertrend_dual_15m_1h',
    'Dual SuperTrend (15m/1H)',
    'Trend',
    entryCp.superTrend15m === entryCp.superTrend1h ? st15Dir : 'NEUTRAL',
    `15m:${entryCp.superTrend15m} 1H:${entryCp.superTrend1h}`,
    `15m:${exitCp.superTrend15m} 1H:${exitCp.superTrend1h}`,
    entryCp.superTrend15m === entryCp.superTrend1h ? '15m+1H SuperTrend agreed' : '15m vs 1H SuperTrend split'
  );

  // 4. ADX + DI
  const adxDir =
    entryCp.adx14 !== null && entryCp.plusDi !== null && entryCp.minusDi !== null
      ? entryCp.adx14 < 18
        ? 'NEUTRAL'
        : evaluateDir(entryCp.plusDi > entryCp.minusDi, entryCp.minusDi > entryCp.plusDi)
      : 'NULL';
  pushEval(
    'live_adx_14_di',
    'Wilder ADX(14) + DI',
    'Regime Detection',
    adxDir,
    entryCp.adx14 !== null ? `ADX ${entryCp.adx14} (+${entryCp.plusDi}/-${entryCp.minusDi})` : 'NULL',
    exitCp.adx14 !== null ? `ADX ${exitCp.adx14}` : 'NULL',
    entryCp.adx14 !== null && entryCp.adx14 > 30 ? 'ADX > 30 overextended trend risk' : entryCp.adx14 !== null && entryCp.adx14 < 18 ? 'ADX < 18 weak/choppy trend' : 'Healthy ADX 18-30'
  );

  // 5. RSI(14)
  const rsiDir =
    entryCp.rsi14 !== null
      ? evaluateDir(entryCp.rsi14 >= 50 && entryCp.rsi14 <= 68, entryCp.rsi14 <= 50 && entryCp.rsi14 >= 32)
      : 'NULL';
  pushEval(
    'live_rsi_14_zone',
    'RSI(14) Momentum Zone',
    'Momentum',
    rsiDir,
    entryCp.rsi14 !== null ? `${entryCp.rsi14}` : 'NULL',
    exitCp.rsi14 !== null ? `${exitCp.rsi14}` : 'NULL',
    entryCp.rsi14 !== null && (entryCp.rsi14 > 65 || entryCp.rsi14 < 36) ? 'RSI near extreme boundary' : 'RSI in mid-zone'
  );

  // 6. MACD
  const macdDir =
    entryCp.macdHist !== null
      ? evaluateDir(entryCp.macdHist > 0 && (entryCp.macdSlope ?? 0) >= 0, entryCp.macdHist < 0 && (entryCp.macdSlope ?? 0) <= 0)
      : 'NULL';
  pushEval(
    'live_macd_12_26_9',
    'MACD (12,26,9) Histogram',
    'Momentum',
    macdDir,
    entryCp.macdHist !== null ? `${entryCp.macdHist.toFixed(5)}` : 'NULL',
    exitCp.macdHist !== null ? `${exitCp.macdHist.toFixed(5)}` : 'NULL',
    `Slope ${entryCp.macdSlope !== null ? entryCp.macdSlope.toFixed(5) : 'NULL'}`
  );

  // 7. Volume Ratio
  const volDir =
    entryCp.volumeRatio !== null && entryCp.closePrice !== null && entryCp.ema9 !== null
      ? entryCp.volumeRatio >= 1.1
        ? evaluateDir(entryCp.closePrice >= entryCp.ema9, entryCp.closePrice < entryCp.ema9)
        : 'NEUTRAL'
      : 'NULL';
  pushEval(
    'live_volume_sma20_ratio',
    'Volume / SMA20 Expansion',
    'Volume',
    volDir,
    entryCp.volumeRatio !== null ? `${entryCp.volumeRatio}x` : 'NULL',
    exitCp.volumeRatio !== null ? `${exitCp.volumeRatio}x` : 'NULL',
    entryCp.volumeRatio !== null && entryCp.volumeRatio < 1.0 ? 'Below-average volume (<1.0x)' : 'Active volume participation'
  );

  // 8. CVD 5-bar Order Flow
  const cvdDir =
    entryCp.cvd5BarSlope !== null
      ? evaluateDir(entryCp.cvd5BarSlope > 0, entryCp.cvd5BarSlope < 0)
      : 'NULL';
  pushEval(
    'live_dr_cvd_and_divergence',
    'DeltaRiver CVD 5-Bar Flow',
    'Order Flow',
    cvdDir,
    entryCp.cvd5BarSlope !== null ? `Δ${entryCp.cvd5BarSlope.toFixed(0)}` : 'NULL',
    exitCp.cvd5BarSlope !== null ? `Δ${exitCp.cvd5BarSlope.toFixed(0)}` : 'NULL',
    cvdDir === 'NEUTRAL' ? 'Flat CVD flow' : `CVD slope ${cvdDir}`
  );

  // 9. Session VWAP
  const vwapDir =
    entryCp.vwapDistPct !== null
      ? evaluateDir(entryCp.vwapDistPct > 0.02, entryCp.vwapDistPct < -0.02)
      : 'NULL';
  pushEval(
    'live_session_vwap_telemetry',
    'Session VWAP Position',
    'Volume',
    vwapDir,
    entryCp.vwapDistPct !== null ? `${entryCp.vwapDistPct >= 0 ? '+' : ''}${entryCp.vwapDistPct}%` : 'NULL',
    exitCp.vwapDistPct !== null ? `${exitCp.vwapDistPct >= 0 ? '+' : ''}${exitCp.vwapDistPct}%` : 'NULL',
    'Calculated VWAP position relative to UTC session'
  );

  // 10. VPVR POC Proximity
  const pocDir =
    entryCp.pocDistPct !== null
      ? evaluateDir(entryCp.pocDistPct > 0 && entryCp.pocDistPct <= 1.2, entryCp.pocDistPct < 0 && entryCp.pocDistPct >= -1.2)
      : 'NULL';
  pushEval(
    'live_dr_vpvr_poc_zoner',
    'DeltaRiver VPVR POC Position',
    'Support and Resistance',
    pocDir,
    entryCp.pocDistPct !== null ? `${entryCp.pocDistPct >= 0 ? '+' : ''}${entryCp.pocDistPct}% vs POC` : 'NULL',
    exitCp.pocDistPct !== null ? `${exitCp.pocDistPct >= 0 ? '+' : ''}${exitCp.pocDistPct}% vs POC` : 'NULL',
    'Price relative to 48-bar Volume Profile POC'
  );

  // 11. SMC Structure
  const smcDir =
    entryCp.smcStructure
      ? evaluateDir(entryCp.smcStructure.startsWith('BULL'), entryCp.smcStructure.startsWith('BEAR'))
      : 'NULL';
  pushEval(
    'live_smc_swing_bos_choch',
    'SMC BOS / Structure',
    'Market Structure',
    smcDir,
    entryCp.smcStructure || 'NULL',
    exitCp.smcStructure || 'NULL',
    '3-bar fractal swing structure'
  );

  // 12. BTC Guard Alignment
  const btcDir =
    trade.symbol === 'BTCUSDT'
      ? 'NEUTRAL'
      : entryCp.btc1hBias === 'BULLISH'
      ? 'BULLISH'
      : entryCp.btc1hBias === 'BEARISH'
      ? 'BEARISH'
      : entryCp.btc1hBias === 'MIXED'
      ? 'NEUTRAL'
      : 'NULL';
  pushEval(
    'live_btc_completed_guard',
    'BTC 1H Macro Alignment',
    'Custom Proprietary',
    btcDir,
    `1H:${entryCp.btc1hBias ?? 'NULL'} (4b:${entryCp.btc4BarPct ?? 'NULL'}%)`,
    `1H:${exitCp.btc1hBias ?? 'NULL'}`,
    'BTC trend correlation check'
  );

  // 13. Hurst Exponent & Chop
  const regimeDir =
    entryCp.hurstH !== null && entryCp.chop14 !== null
      ? entryCp.hurstH >= 0.52 && entryCp.chop14 < 55
        ? (isLong ? 'BULLISH' : 'BEARISH')
        : entryCp.chop14 >= 61.8
        ? 'NEUTRAL'
        : 'NEUTRAL'
      : 'NULL';
  pushEval(
    'quant_hurst_exponent',
    'Hurst H & CHOP(14) Regime',
    'Regime Detection',
    regimeDir,
    `H:${entryCp.hurstH ?? 'NULL'} / CHOP:${entryCp.chop14 ?? 'NULL'}`,
    `H:${exitCp.hurstH ?? 'NULL'} / CHOP:${exitCp.chop14 ?? 'NULL'}`,
    entryCp.chop14 !== null && entryCp.chop14 >= 61.8 ? 'High choppiness (>=61.8)' : 'Regime persistence'
  );

  const supportingIndicators = evaluated.filter((e) => e.alignedWithTrade === true);
  const opposingIndicators = evaluated.filter((e) => e.alignedWithTrade === false);
  const neutralIndicators = evaluated.filter((e) => e.alignedWithTrade === null);

  const pocProx =
    entryCp.pocPrice && trade.entryPrice > 0
      ? Number((((trade.entryPrice - entryCp.pocPrice) / entryCp.pocPrice) * 100).toFixed(3))
      : null;
  const vahProx =
    entryCp.vahPrice && trade.entryPrice > 0
      ? Number((((trade.entryPrice - entryCp.vahPrice) / entryCp.vahPrice) * 100).toFixed(3))
      : null;
  const valProx =
    entryCp.valPrice && trade.entryPrice > 0
      ? Number((((trade.entryPrice - entryCp.valPrice) / entryCp.valPrice) * 100).toFixed(3))
      : null;

  const btcAlignment: 'ALIGNED' | 'CONFLICT' | 'NEUTRAL' | 'UNKNOWN' =
    trade.symbol === 'BTCUSDT'
      ? 'ALIGNED'
      : !entryCp.btc1hBias
      ? 'UNKNOWN'
      : (isLong && entryCp.btc1hBias === 'BULLISH') || (!isLong && entryCp.btc1hBias === 'BEARISH')
      ? 'ALIGNED'
      : entryCp.btc1hBias === 'MIXED'
      ? 'NEUTRAL'
      : 'CONFLICT';

  const slDistSpot = trade.entryPrice > 0 && trade.slPrice > 0 ? Math.abs(trade.entryPrice - trade.slPrice) : 0;
  const tpDistSpot = trade.entryPrice > 0 && trade.tp1Price ? Math.abs(trade.tp1Price - trade.entryPrice) : 0;
  const plannedRR = slDistSpot > 0 && tpDistSpot > 0 ? Number((tpDistSpot / slDistSpot).toFixed(2)) : null;

  // Phase 6: Exit & SL Forensics + MFE/MAE Bar-by-Bar Scan
  const endWindowTs = trade.exitTimestampMs || barsPrimary.at(-1)?.openTime || trade.entryTimestampMs;
  const tradeBars = barsPrimary.filter(
    (b) => b.openTime >= trade.entryTimestampMs - tfMs && b.openTime <= endWindowTs + tfMs
  );

  let computedMfePct = 0;
  let computedMaePct = 0;
  let timeToMfeMs: number | null = null;
  let slTouchedBarIso: string | null = null;
  let tp1TouchedBarIso: string | null = null;
  let sameBarWickTrapDetected = false;

  if (trade.entryPrice > 0 && tradeBars.length > 0) {
    for (const b of tradeBars) {
      if (b.openTime + tfMs < trade.entryTimestampMs) continue;
      const favMovePct = isLong
        ? ((b.high - trade.entryPrice) / trade.entryPrice) * 100
        : ((trade.entryPrice - b.low) / trade.entryPrice) * 100;
      const advMovePct = isLong
        ? ((trade.entryPrice - b.low) / trade.entryPrice) * 100
        : ((b.high - trade.entryPrice) / trade.entryPrice) * 100;

      if (favMovePct > computedMfePct) {
        computedMfePct = favMovePct;
        timeToMfeMs = Math.max(0, b.openTime - trade.entryTimestampMs);
      }
      if (advMovePct > computedMaePct) {
        computedMaePct = advMovePct;
      }
      const touchedSl =
        trade.slPrice > 0 && (isLong ? b.low <= trade.slPrice : b.high >= trade.slPrice);
      const touchedTp1 =
        trade.tp1Price !== null && (isLong ? b.high >= trade.tp1Price : b.low <= trade.tp1Price);

      if (touchedSl && !slTouchedBarIso) slTouchedBarIso = new Date(b.openTime).toISOString();
      if (touchedTp1 && !tp1TouchedBarIso) tp1TouchedBarIso = new Date(b.openTime).toISOString();
      if (touchedSl && touchedTp1) sameBarWickTrapDetected = true;
    }
  }

  const finalMfeSpotPct = Math.max(computedMfePct, Math.abs(trade.mfePct) / trade.leverage);
  const finalMaeSpotPct = Math.max(computedMaePct, Math.abs(trade.maePct) / trade.leverage);
  const mfeNetRoiPct = Number(((finalMfeSpotPct / 100 - ROUND_TRIP_FEE_RATE) * trade.leverage * 100).toFixed(2));
  const maeNetRoiPct = Number((-(finalMaeSpotPct / 100 + ROUND_TRIP_FEE_RATE) * trade.leverage * 100).toFixed(2));

  const initialRiskPct =
    trade.entryPrice > 0 && slDistSpot > 0 ? Number(((slDistSpot / trade.entryPrice) * 100).toFixed(3)) : 0;
  const initialRiskRoiPct = Number((initialRiskPct * trade.leverage).toFixed(2));
  const realizedRMultiple =
    trade.outcome === 'OPEN' || initialRiskRoiPct <= 0
      ? null
      : Number((trade.netRoiPct / initialRiskRoiPct).toFixed(2));

  const atrEntry = entryCp.atr14Pct;
  const atrToSlRatio =
    atrEntry && atrEntry > 0 && initialRiskPct > 0 ? Number((initialRiskPct / atrEntry).toFixed(2)) : null;
  const slInsideNormalAtrNoise = atrToSlRatio !== null && atrToSlRatio < 1.2;

  const preEntryBars = sliceCandlesZeroLookAhead(barsPrimary, trade.entryTimestampMs, tfMs, true).slice(-24);
  const volBefore = preEntryBars.length >= 15 && preEntryBars.at(-1)?.close
    ? Number(((calcAtrLocal(preEntryBars, 14) / preEntryBars[preEntryBars.length - 1].close) * 100).toFixed(3))
    : beforeEntryCp.atr14Pct;
  const volDuring = exitCp.atr14Pct;
  const volExpRatio =
    volBefore && volBefore > 0 && volDuring ? Number((volDuring / volBefore).toFixed(2)) : null;

  const holdDurationMs = trade.exitTimestampMs ? Math.max(0, trade.exitTimestampMs - trade.entryTimestampMs) : null;

  // Phase 4: BTC Correlation & Shock Analysis
  const btcPre = sliceCandlesZeroLookAhead(btcBarsPrimary, trade.entryTimestampMs, tfMs, true).slice(-16);
  const symPre = preEntryBars.slice(-16);
  const btcDuring = btcBarsPrimary.filter(
    (b) => b.openTime >= trade.entryTimestampMs - tfMs && b.openTime <= endWindowTs + tfMs
  );
  const symDuring = tradeBars;

  const toReturns = (arr: ForensicsCandleBar[]) => {
    const out: number[] = [];
    for (let i = 1; i < arr.length; i++) {
      if (arr[i - 1].close > 0) out.push((arr[i].close - arr[i - 1].close) / arr[i - 1].close);
    }
    return out;
  };
  const corrPreEntry = trade.symbol === 'BTCUSDT' ? 1 : pearsonCorrelation(toReturns(symPre), toReturns(btcPre));
  const corrDuringTrade = trade.symbol === 'BTCUSDT' ? 1 : pearsonCorrelation(toReturns(symDuring), toReturns(btcDuring));

  const btcPreFirst = btcPre[0]?.close || 0;
  const btcPreLast = btcPre.at(-1)?.close || 0;
  const btcReturnPre60mPct = btcPreFirst > 0 ? Number((((btcPreLast - btcPreFirst) / btcPreFirst) * 100).toFixed(3)) : null;

  const btcDurFirst = btcDuring[0]?.close || 0;
  const btcDurLast = btcDuring.at(-1)?.close || 0;
  const btcReturnDuringTradePct = btcDurFirst > 0 ? Number((((btcDurLast - btcDurFirst) / btcDurFirst) * 100).toFixed(3)) : null;

  const symDurFirst = symDuring[0]?.close || trade.entryPrice;
  const symDurLast = symDuring.at(-1)?.close || (trade.exitPrice ?? trade.entryPrice);
  const symbolReturnDuringTradePct = symDurFirst > 0 ? Number((((symDurLast - symDurFirst) / symDurFirst) * 100).toFixed(3)) : null;

  const btcShockDetected =
    trade.symbol !== 'BTCUSDT' &&
    btcReturnDuringTradePct !== null &&
    ((isLong && btcReturnDuringTradePct <= -0.7) || (!isLong && btcReturnDuringTradePct >= 0.7));

  const shockNote =
    trade.symbol === 'BTCUSDT'
      ? 'Trade symbol IS BTCUSDT.'
      : btcReturnDuringTradePct === null
      ? 'Insufficient BTC bars in trade window.'
      : btcShockDetected
      ? `Adverse BTC move (${btcReturnDuringTradePct >= 0 ? '+' : ''}${btcReturnDuringTradePct}%) dragged position (corr ${corrDuringTrade ?? 'NULL'}).`
      : `BTC moved ${btcReturnDuringTradePct >= 0 ? '+' : ''}${btcReturnDuringTradePct}% during hold (corr ${corrDuringTrade ?? 'NULL'}).`;

  // Phase 7: AI Agent Forensics (RECORDED vs RECONSTRUCTED)
  const agentDecisions: TradeAgentDecisionForensics[] = [];
  if (trade.recordedIndicatorSnapshot || trade.reasonBreakdown) {
    agentDecisions.push({
      agentId: 'recorded_live_specialist',
      agentName: `${trade.sourceSystem} (${trade.direction} Specialist)`,
      decisionSource: 'RECORDED',
      verdict: `OPEN_${trade.direction}`,
      confidence: trade.baseScore ?? trade.score,
      reason: trade.reasonBreakdown || 'Recorded live signal trigger',
      supportingFactors: supportingIndicators.slice(0, 5).map((x) => `${x.name} (${x.valueAtEntry})`),
      opposingFactors: opposingIndicators.slice(0, 5).map((x) => `${x.name} (${x.valueAtEntry})`)
    });
  }
  if (trade.recordedDeltaRiver) {
    const tags = Array.isArray(trade.recordedDeltaRiver.matchedTags)
      ? (trade.recordedDeltaRiver.matchedTags as string[])
      : [];
    agentDecisions.push({
      agentId: 'recorded_deltariver_bonus',
      agentName: 'DeltaRiver Order-Flow Bonus Layer',
      decisionSource: 'RECORDED',
      verdict: `BONUS_+${Number(trade.recordedDeltaRiver.bonusPoints || 0)}`,
      confidence: Number(trade.recordedDeltaRiver.bonusPoints || 0),
      reason: String(trade.recordedDeltaRiver.summaryLine || 'Order flow bonus recorded at entry'),
      supportingFactors: tags,
      opposingFactors: []
    });
  }
  if (multiAgentAtEntry) {
    agentDecisions.push(
      {
        agentId: 'reconstructed_agent1_regime',
        agentName: 'Agent 1 · Quantitative Regime Classifier',
        decisionSource: 'RECONSTRUCTED',
        verdict: multiAgentAtEntry.agent1Regime.regime,
        confidence: Math.round(multiAgentAtEntry.agent1Regime.adx14),
        reason: multiAgentAtEntry.agent1Regime.rationale,
        supportingFactors: [`H=${multiAgentAtEntry.agent1Regime.hurstH.toFixed(2)}`, `CHOP=${multiAgentAtEntry.agent1Regime.chop14.toFixed(1)}`],
        opposingFactors: multiAgentAtEntry.agent1Regime.mutedTrendIndicators ? ['Regime mutes trend indicators'] : []
      },
      {
        agentId: 'reconstructed_agent2_gatekeeper',
        agentName: 'Agent 2 · Multi-Timeframe & Crowd Gatekeeper',
        decisionSource: 'RECONSTRUCTED',
        verdict: multiAgentAtEntry.agent2Gatekeeper.approved ? 'PASSED' : 'VETOED',
        confidence: multiAgentAtEntry.agent2Gatekeeper.confidencePercent,
        reason:
          multiAgentAtEntry.agent2Gatekeeper.vetoReasons[0] ||
          `1H=${multiAgentAtEntry.agent2Gatekeeper.mtf1hBias}, 4H=${multiAgentAtEntry.agent2Gatekeeper.mtf4hBias}`,
        supportingFactors: [`1H:${multiAgentAtEntry.agent2Gatekeeper.mtf1hBias}`, `4H:${multiAgentAtEntry.agent2Gatekeeper.mtf4hBias}`],
        opposingFactors: multiAgentAtEntry.agent2Gatekeeper.vetoReasons
      }
    );
  }
  if (quant65AtEntry) {
    agentDecisions.push({
      agentId: 'reconstructed_quant65_sequence',
      agentName: 'Quant65 Directional Sequence Auditor',
      decisionSource: 'RECONSTRUCTED',
      verdict: quant65AtEntry.action,
      confidence: isLong ? quant65AtEntry.longSequence.scorePct : quant65AtEntry.shortSequence.scorePct,
      reason: `Master ${quant65AtEntry.masterScore} | LONG ${quant65AtEntry.longSequence.scorePct}% (${quant65AtEntry.longSequence.action}) | SHORT ${quant65AtEntry.shortSequence.scorePct}% (${quant65AtEntry.shortSequence.action})`,
      supportingFactors: isLong ? quant65AtEntry.longSequence.topPassingNames : quant65AtEntry.shortSequence.topPassingNames,
      opposingFactors: isLong ? quant65AtEntry.longSequence.vetoReasons : quant65AtEntry.shortSequence.vetoReasons
    });
  }

  // Phase 8: Root Cause Classification (Exact 13 Taxonomy Classes + Win/Open)
  const causes: Array<{ code: RootCauseCode; severity: number; evidence: string }> = [];
  if (trade.outcome === 'OPEN' || trade.outcome === 'INCOMPLETE') {
    causes.push({
      code: 'OPEN_MONITORING',
      severity: 100,
      evidence: `Trade status ${trade.status}; completeness ${trade.completenessPct}%`
    });
  } else if (trade.outcome === 'WIN') {
    causes.push({
      code: 'WIN_TREND_CONTINUATION',
      severity: 95,
      evidence: `Achieved +${trade.netRoiPct.toFixed(2)}% Net ROI (${supportingIndicators.length} aligned indicators, regime ${entryCp.regime ?? 'TRENDING'})`
    });
  } else {
    // Evaluate all 13 loss/BE taxonomy causes deterministically from real evidence
    if (htfDir === 'NEUTRAL' || htfDir === (isLong ? 'BEARISH' : 'BULLISH')) {
      causes.push({
        code: 'HTF_CONFLICT',
        severity: 88,
        evidence: `1H=${entryCp.htf1hTrend}, 4H=${entryCp.htf4hTrend} did not cleanly confirm ${trade.direction}`
      });
    }
    if (btcShockDetected) {
      causes.push({
        code: 'BTC_CORRELATION_SHOCK',
        severity: 92,
        evidence: `BTC moved ${btcReturnDuringTradePct}% during trade window (corr ${corrDuringTrade ?? 'N/A'})`
      });
    } else if (btcAlignment === 'CONFLICT') {
      causes.push({
        code: 'COUNTER_TREND_TRADE',
        severity: 80,
        evidence: `Entered ${trade.direction} against BTC 1H ${entryCp.btc1hBias} bias`
      });
    }
    if (slInsideNormalAtrNoise) {
      causes.push({
        code: 'STOP_LOSS_TOO_TIGHT',
        severity: 86,
        evidence: `SL spot distance ${initialRiskPct}% is only ${atrToSlRatio}x ATR(${entryCp.atr14Pct}%) — inside normal candle noise (<1.2x ATR)`
      });
    }
    if (volExpRatio !== null && volExpRatio >= 1.35) {
      causes.push({
        code: 'VOLATILITY_SPIKE_STOPOUT',
        severity: 82,
        evidence: `ATR expanded ${volExpRatio}x (${volBefore}% -> ${volDuring}%) during trade hold`
      });
    }
    if (entryCp.chop14 !== null && (entryCp.chop14 >= 60 || (entryCp.adx14 !== null && entryCp.adx14 < 18))) {
      causes.push({
        code: 'CHOP_SIDEWAYS_MARKET',
        severity: 84,
        evidence: `CHOP=${entryCp.chop14}, ADX=${entryCp.adx14} indicated sideways rotation`
      });
    }
    if (
      (entryCp.adx14 !== null && entryCp.adx14 > 30) ||
      (entryCp.ema21DistAtr !== null && entryCp.ema21DistAtr > 1.35) ||
      (entryCp.rsi14 !== null && ((isLong && entryCp.rsi14 > 65) || (!isLong && entryCp.rsi14 < 36)))
    ) {
      causes.push({
        code: 'OVEREXTENDED_CHASING',
        severity: 85,
        evidence: `Entered stretched (ADX=${entryCp.adx14}, EMA21 Dist=${entryCp.ema21DistAtr}x ATR, RSI=${entryCp.rsi14})`
      });
    }
    if (entryCp.volumeRatio !== null && entryCp.volumeRatio < 1.05) {
      causes.push({
        code: 'LOW_VOLUME_FAKEOUT',
        severity: 76,
        evidence: `Entry volume ratio ${entryCp.volumeRatio}x (<1.05x SMA20) lacked breakout sponsorship`
      });
    }
    if (cvdDir !== 'NEUTRAL' && cvdDir !== 'NULL' && cvdDir !== (isLong ? 'BULLISH' : 'BEARISH')) {
      causes.push({
        code: 'ORDERFLOW_ABSORPTION_REVERSAL',
        severity: 78,
        evidence: `5-bar CVD slope (${entryCp.cvd5BarSlope}) opposed ${trade.direction} entry`
      });
    }
    if (mfeNetRoiPct >= 4.0 && trade.outcome === 'LOSS') {
      causes.push({
        code: 'LIQUIDITY_SWEEP_STOP_HUNT',
        severity: 75,
        evidence: `Moved +${mfeNetRoiPct}% in favor before reversing to stop loss (${sameBarWickTrapDetected ? 'same-bar wick sweep' : 'post-entry reversal'})`
      });
    }
    if (opposingIndicators.length >= 4) {
      causes.push({
        code: 'INDICATOR_CONFLICT_FALSE_POSITIVE',
        severity: 74,
        evidence: `${opposingIndicators.length} evaluated indicators opposed ${trade.direction} at entry`
      });
    }
    if (
      beforeEntryCp.closePrice &&
      entryCp.closePrice &&
      Math.abs(((entryCp.closePrice - beforeEntryCp.closePrice) / beforeEntryCp.closePrice) * 100) >= 0.45
    ) {
      causes.push({
        code: 'LATE_SIGNAL_EXECUTION',
        severity: 72,
        evidence: `Price already moved sharply on signal bar before entry fill`
      });
    }
    if (causes.length === 0) {
      causes.push({
        code: 'BAD_ENTRY_TIMING',
        severity: 70,
        evidence: `Price reversed post-entry (MFE +${mfeNetRoiPct}% / MAE ${maeNetRoiPct}%) despite nominal alignment`
      });
    }
  }

  causes.sort((a, b) => b.severity - a.severity);
  const rootCauses: RootCauseAttribution[] = causes.map((c, idx) => ({
    code: c.code,
    isPrimary: idx === 0,
    severity: c.severity,
    evidence: c.evidence
  }));
  const primaryRootCause = rootCauses[0].code;

  // Build Replay Chart Overlay Series
  const replayStartTs = trade.entryTimestampMs - 55 * tfMs;
  const replayEndTs = (trade.exitTimestampMs || barsPrimary.at(-1)?.openTime || trade.entryTimestampMs) + 12 * tfMs;
  const filteredReplayBars = barsPrimary.filter((b) => b.openTime >= replayStartTs && b.openTime <= replayEndTs);
  const closesAll = barsPrimary.map((b) => b.close);
  const ema9All = calcEmaSeriesLocal(closesAll, 9);
  const ema21All = calcEmaSeriesLocal(closesAll, 21);
  const ema50All = calcEmaSeriesLocal(closesAll, 50);
  const idxMap = new Map<number, number>();
  barsPrimary.forEach((b, i) => idxMap.set(b.openTime, i));
  const btcByTime = new Map<number, number>();
  btcBarsPrimary.forEach((b) => btcByTime.set(Math.floor(b.openTime / tfMs) * tfMs, b.close));

  let cumCvd = 0;
  const replaySeries: ReplayOverlayPoint[] = filteredReplayBars.map((b) => {
    const i = idxMap.get(b.openTime) ?? -1;
    const prefix = i >= 0 ? barsPrimary.slice(Math.max(0, i - 48), i + 1) : [b];
    const prefixCloses = prefix.map((x) => x.close);
    const atr = calcAtrLocal(prefix, 14);
    const vp = calcCompactVpvrLocal(prefix, 20);
    const vwap = calcSessionVwapLocal(prefix);
    const macd = prefixCloses.length >= 26 ? calcMacdLocal(prefixCloses) : { hist: 0 };
    cumCvd += calcBarDeltaProxy(b);
    const alignedBtcKey = Math.floor(b.openTime / tfMs) * tfMs;
    return {
      timeSec: Math.floor(b.openTime / 1000),
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
      ema9: i >= 0 ? Number(ema9All[i].toFixed(8)) : null,
      ema21: i >= 0 ? Number(ema21All[i].toFixed(8)) : null,
      ema50: i >= 0 ? Number(ema50All[i].toFixed(8)) : null,
      vwap: vwap ? Number(vwap.toFixed(8)) : null,
      poc: vp ? Number(vp.pocPrice.toFixed(8)) : null,
      vah: vp ? Number(vp.vahPrice.toFixed(8)) : null,
      val: vp ? Number(vp.valPrice.toFixed(8)) : null,
      cvd: Number(cumCvd.toFixed(2)),
      rsi14: prefixCloses.length >= 15 ? Number(calcRsiLocal(prefixCloses, 14).toFixed(2)) : null,
      macdHist: Number(macd.hist.toFixed(6)),
      atrPct: b.close > 0 && atr > 0 ? Number(((atr / b.close) * 100).toFixed(3)) : null,
      btcClose: btcByTime.get(alignedBtcKey) ?? null
    };
  });

  // Phase 8: Structured Sections A through O
  const holdMinLabel = holdDurationMs !== null ? `${Math.round(holdDurationMs / 60_000)}m` : 'OPEN';
  const sections = {
    A_TradeOverview: `${trade.pair} (${trade.timeframe}) ${trade.direction} @ ${trade.leverage}x · Outcome: ${trade.outcome} (${trade.netRoiPct >= 0 ? '+' : ''}${trade.netRoiPct}% Net ROI) · Entry: ${trade.entryPrice} · SL: ${trade.slPrice} · TP1: ${trade.tp1Price ?? 'NULL'} · Hold: ${holdMinLabel}`,
    B_StrategyAndBotState: `Source: ${trade.sourceSystem} · Recorded Score: ${trade.score}% (Base: ${trade.baseScore ?? 'N/A'}, DR Bonus: ${trade.deltaRiverBonusPts ?? 'N/A'}) · Reason: ${trade.reasonBreakdown ?? 'None'}`,
    C_EntryDecisionForensics: `${supportingIndicators.length} supporting / ${opposingIndicators.length} opposing / ${neutralIndicators.length} neutral at entry. Classic Score Reconstructed=${entryCp.classicScore ?? 'NULL'}% vs Recorded=${parity.scoreRecorded}%. EMA21 Dist=${entryCp.ema21DistAtr ?? 'NULL'}x ATR, Vol=${entryCp.volumeRatio ?? 'NULL'}x.`,
    D_IndicatorTimeline: `ADX ${beforeEntryCp.adx14 ?? 'NULL'} -> ${entryCp.adx14 ?? 'NULL'} -> ${exitCp.adx14 ?? 'NULL'} | RSI ${beforeEntryCp.rsi14 ?? 'NULL'} -> ${entryCp.rsi14 ?? 'NULL'} -> ${exitCp.rsi14 ?? 'NULL'} | Regime ${entryCp.regime ?? 'NULL'} -> ${exitCp.regime ?? 'NULL'}.`,
    E_OrderFlowAndVolumeProfile: `POC=${entryCp.pocPrice ?? 'NULL'} (${pocProx ?? 'NULL'}%), VAH=${entryCp.vahPrice ?? 'NULL'}, VAL=${entryCp.valPrice ?? 'NULL'}. CVD 5-bar slope=${entryCp.cvd5BarSlope ?? 'NULL'}. ${trade.recordedDeltaRiver ? `Recorded DR: ${String(trade.recordedDeltaRiver.summaryLine || '')}` : 'Historical L2 DOM: NULL (not recorded at signal time).'}`,
    F_MarketStructureAndLiquidity: `SMC Structure: Entry=${entryCp.smcStructure ?? 'NULL'} -> Exit=${exitCp.smcStructure ?? 'NULL'}. Funding=${entryCp.fundingRatePct ?? 'NULL'}, OI Delta=${entryCp.oiChangePct ?? 'NULL'}, Top L/S=${entryCp.topLongShortRatio ?? 'NULL'}.`,
    G_VolatilityAndStopLossForensics: `Initial Risk=${initialRiskPct}% spot (${initialRiskRoiPct}% ROI) vs ATR14=${atrEntry ?? 'NULL'}% -> ATR-to-SL ratio=${atrToSlRatio ?? 'NULL'}x (${slInsideNormalAtrNoise ? 'SL INSIDE NORMAL NOISE' : 'Healthy cushion'}). Vol expansion=${volExpRatio ?? 'NULL'}x.`,
    H_BtcAndMacroMarketContext: `BTC Pre-60m=${btcReturnPre60mPct ?? 'NULL'}%, BTC During=${btcReturnDuringTradePct ?? 'NULL'}%, Corr Pre=${corrPreEntry ?? 'NULL'}, Corr During=${corrDuringTrade ?? 'NULL'}. ${shockNote}`,
    I_ExitAndLifecycleAnalysis: `MFE=${mfeNetRoiPct >= 0 ? '+' : ''}${mfeNetRoiPct}% Net ROI (Time-to-MFE ${timeToMfeMs !== null ? `${Math.round(timeToMfeMs / 60_000)}m` : 'NULL'}), MAE=${maeNetRoiPct}% Net ROI, Realized R=${realizedRMultiple ?? 'NULL'}R. ${sameBarWickTrapDetected ? 'WARNING: Same-bar SL+TP wick ambiguity detected.' : 'Clean bar sequencing.'}`,
    J_AiAgentForensics: agentDecisions.map((a) => `[${a.decisionSource}] ${a.agentName}: ${a.verdict} (${a.reason})`).join(' | '),
    K_PerformanceMetrics: `Net ROI: ${trade.netRoiPct}% | Gross ROI: ${trade.grossRoiPct}% | Fees: -${trade.feeRoiPct}% | Realized R: ${realizedRMultiple ?? 'NULL'}R | MFE: +${mfeNetRoiPct}% | MAE: ${maeNetRoiPct}%`,
    L_PrimaryRootCause: `${primaryRootCause}: ${rootCauses[0].evidence}`,
    M_SecondaryContributingFactors: rootCauses.slice(1).map((r) => `${r.code}: ${r.evidence}`).join(' | ') || 'None detected',
    N_DataLimitationsAndMissingFeeds: [
      ...trade.missingFields.map((f) => `Trade missing ${f}`),
      ...entryCp.missingFeeds.map((m) => `${m.field}: ${m.reason}`)
    ].join(' | ') || 'All core OHLCV and entry fields present.',
    O_ActionableInsights: [
      slInsideNormalAtrNoise
        ? `Widen SL or reduce leverage from ${trade.leverage}x so SL spot distance exceeds 1.5x ATR(${atrEntry}%).`
        : `SL cushion (${atrToSlRatio ?? 'N/A'}x ATR) was adequate relative to entry volatility.`,
      btcShockDetected
        ? `Trade suffered from BTC ${btcReturnDuringTradePct}% shock; enforce tighter BTC 1-bar/4-bar momentum filter.`
        : `BTC context (${entryCp.btc1hBias ?? 'UNKNOWN'}) did not show an abnormal shock.`,
      opposingIndicators.length >= 3
        ? `Reduce false positives by requiring fewer than 3 opposing indicators (had ${opposingIndicators.length}).`
        : `Indicator consensus at entry had ${supportingIndicators.length} aligned confirmations.`
    ]
  };

  const markdownReport = [
    `# Trade Investigation Report: ${trade.pair} (${trade.tradeId})`,
    `- **A. Trade Overview:** ${sections.A_TradeOverview}`,
    `- **B. Strategy & Bot State:** ${sections.B_StrategyAndBotState}`,
    `- **C. Entry Decision Forensics:** ${sections.C_EntryDecisionForensics}`,
    `- **D. Indicator Timeline:** ${sections.D_IndicatorTimeline}`,
    `- **E. Order Flow & Volume Profile:** ${sections.E_OrderFlowAndVolumeProfile}`,
    `- **F. Market Structure & Liquidity:** ${sections.F_MarketStructureAndLiquidity}`,
    `- **G. Volatility & Stop Loss Forensics:** ${sections.G_VolatilityAndStopLossForensics}`,
    `- **H. BTC & Macro Context:** ${sections.H_BtcAndMacroMarketContext}`,
    `- **I. Exit & Lifecycle Analysis:** ${sections.I_ExitAndLifecycleAnalysis}`,
    `- **J. AI Agent Forensics:** ${sections.J_AiAgentForensics}`,
    `- **K. Performance Metrics:** ${sections.K_PerformanceMetrics}`,
    `- **L. Primary Root Cause:** ${sections.L_PrimaryRootCause}`,
    `- **M. Secondary Contributing Factors:** ${sections.M_SecondaryContributingFactors}`,
    `- **N. Data Limitations & Missing Feeds:** ${sections.N_DataLimitationsAndMissingFeeds}`,
    `- **O. Actionable Insights:**\n  - ${sections.O_ActionableInsights.join('\n  - ')}`
  ].join('\n');

  return {
    trade,
    marketDataAudit: {
      timeframe: trade.timeframe,
      feedSource,
      primaryBarsCount: barsPrimary.length,
      bars1hCount: bars1h.length,
      bars4hCount: bars4h.length,
      btcBarsCount: btcBarsPrimary.length,
      windowStartIso: barsPrimary[0] ? new Date(barsPrimary[0].openTime).toISOString() : '',
      windowEndIso: barsPrimary.at(-1) ? new Date(barsPrimary.at(-1)!.openTime).toISOString() : '',
      unavailableHistoricalFeeds: entryCp.missingFeeds
    },
    checkpoints,
    recordedVsReconstructedParity: parity,
    entryDecisionForensics: {
      supportingIndicators,
      opposingIndicators,
      neutralIndicators,
      allEvaluatedIndicators: evaluated,
      confluenceScoreReconstructed: entryCp.classicScore,
      confluenceScoreRecorded: trade.score,
      pocProximityPct: pocProx,
      vahProximityPct: vahProx,
      valProximityPct: valProx,
      ema21DistAtr: entryCp.ema21DistAtr,
      cvdSlopeAtEntry: entryCp.cvd5BarSlope,
      volumeRatioAtEntry: entryCp.volumeRatio,
      btcAlignment,
      regimeAtEntry: entryCp.regime || 'UNKNOWN',
      plannedRR
    },
    exitAndSlForensics: {
      initialRiskPct,
      initialRiskRoiPct,
      realizedRMultiple,
      netRoiPct: trade.netRoiPct,
      mfePct: Number(finalMfeSpotPct.toFixed(3)),
      maePct: Number(finalMaeSpotPct.toFixed(3)),
      mfeNetRoiPct,
      maeNetRoiPct,
      atrPctAtEntry: atrEntry,
      atrToSlRatio,
      slInsideNormalAtrNoise,
      holdDurationMs,
      timeToMfeMs,
      timeToExitMs: holdDurationMs,
      volatilityBeforeEntryAtrPct: volBefore,
      volatilityDuringTradeAtrPct: volDuring,
      volatilityExpansionRatio: volExpRatio,
      sameBarWickTrapDetected,
      slTouchedBarIso,
      tp1TouchedBarIso,
      exitSummary: `${trade.outcome} (${trade.netRoiPct >= 0 ? '+' : ''}${trade.netRoiPct}% Net ROI, MFE +${mfeNetRoiPct}%, MAE ${maeNetRoiPct}%)`
    },
    btcCorrelationAnalysis: {
      btcReturnPre60mPct,
      btcReturnDuringTradePct,
      symbolReturnDuringTradePct,
      corrPreEntry,
      corrDuringTrade,
      btcShockDetected,
      shockNote
    },
    agentDecisions,
    rootCauses,
    primaryRootCause,
    reportSections: sections,
    markdownReport,
    replaySeries,
    quant65AtEntrySummary: quant65AtEntry
      ? {
          masterScore: quant65AtEntry.masterScore,
          regime: quant65AtEntry.regime,
          hurstH: Number(quant65AtEntry.hurstH.toFixed(3)),
          chop14: Number(quant65AtEntry.chop14.toFixed(2)),
          longScorePct: quant65AtEntry.longSequence.scorePct,
          shortScorePct: quant65AtEntry.shortSequence.scorePct,
          activeIndicators: quant65AtEntry.activeIndicators
        }
      : null,
    multiAgentSummary: multiAgentAtEntry
      ? {
          action: multiAgentAtEntry.agent2Gatekeeper.finalAction,
          confidence: multiAgentAtEntry.agent2Gatekeeper.confidencePercent,
          regime: multiAgentAtEntry.agent1Regime.regime
        }
      : null
  };
}

// ---------------------------------------------------------------------------
// Phase 9 & 12: Portfolio Analytics, Walk-Forward & Indicator Performance
// ---------------------------------------------------------------------------

export function computePortfolioForensicsSummary(
  trades: NormalizedTradeRecord[],
  duplicateIdsRemoved = 0
): PortfolioAnalyticsSummary {
  const sortedAsc = [...trades].sort((a, b) => a.entryTimestampMs - b.entryTimestampMs);
  const winsList = sortedAsc.filter((t) => t.outcome === 'WIN');
  const lossList = sortedAsc.filter((t) => t.outcome === 'LOSS');
  const beList = sortedAsc.filter((t) => t.outcome === 'BE');
  const openList = sortedAsc.filter((t) => t.outcome === 'OPEN');
  const incompleteList = sortedAsc.filter((t) => t.outcome === 'INCOMPLETE');

  const closedDecided = sortedAsc.filter((t) => t.outcome === 'WIN' || t.outcome === 'LOSS' || t.outcome === 'BE');
  const decidedCount = winsList.length + lossList.length;

  const winRatePct = decidedCount > 0 ? Number(((winsList.length / decidedCount) * 100).toFixed(2)) : 0;
  const lossRatePct = decidedCount > 0 ? Number(((lossList.length / decidedCount) * 100).toFixed(2)) : 0;

  const grossProfit = winsList.reduce((s, t) => s + Math.max(0, t.netRoiPct), 0);
  const grossLoss = lossList.reduce((s, t) => s + Math.abs(Math.min(0, t.netRoiPct)), 0);
  const profitFactor = grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99.9 : null;

  const avgWinNetRoiPct = winsList.length ? Number((grossProfit / winsList.length).toFixed(2)) : 0;
  const avgLossNetRoiPct = lossList.length ? Number((-grossLoss / lossList.length).toFixed(2)) : 0;
  const expectancyNetRoiPct = closedDecided.length
    ? Number((closedDecided.reduce((s, t) => s + t.netRoiPct, 0) / closedDecided.length).toFixed(2))
    : 0;

  const rList = closedDecided
    .map((t) => {
      const riskSpot = t.entryPrice > 0 && t.slPrice > 0 ? Math.abs(t.entryPrice - t.slPrice) / t.entryPrice : 0;
      const riskRoi = riskSpot * 100 * t.leverage;
      return riskRoi > 0 ? t.netRoiPct / riskRoi : null;
    })
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const expectancyR = rList.length ? Number((rList.reduce((s, v) => s + v, 0) / rList.length).toFixed(2)) : null;

  // Max Drawdown across cumulative closed Net ROI curve
  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  for (const t of closedDecided) {
    equity += t.netRoiPct;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDd) maxDd = dd;
  }

  const holdDurations = closedDecided
    .filter((t) => t.exitTimestampMs && t.exitTimestampMs >= t.entryTimestampMs)
    .map((t) => (t.exitTimestampMs! - t.entryTimestampMs) / 60_000);
  const avgHoldMinutes = holdDurations.length
    ? Number((holdDurations.reduce((s, v) => s + v, 0) / holdDurations.length).toFixed(1))
    : null;

  const calcSplit = (arr: NormalizedTradeRecord[]) => {
    const w = arr.filter((t) => t.outcome === 'WIN').length;
    const l = arr.filter((t) => t.outcome === 'LOSS').length;
    const d = w + l;
    const roi = arr.filter((t) => t.outcome !== 'OPEN').reduce((s, t) => s + t.netRoiPct, 0);
    return {
      total: arr.length,
      wins: w,
      losses: l,
      winRatePct: d > 0 ? Number(((w / d) * 100).toFixed(1)) : 0,
      totalNetRoiPct: Number(roi.toFixed(2))
    };
  };

  const groupBy = <K extends string | number>(keyFn: (t: NormalizedTradeRecord) => K) => {
    const map = new Map<K, NormalizedTradeRecord[]>();
    for (const t of sortedAsc) {
      const k = keyFn(t);
      const list = map.get(k) || [];
      list.push(t);
      map.set(k, list);
    }
    return Array.from(map.entries()).map(([k, list]) => ({ key: k, ...calcSplit(list) }));
  };

  const bySymbol = groupBy((t) => t.symbol)
    .map((g) => ({ symbol: String(g.key), total: g.total, wins: g.wins, losses: g.losses, winRatePct: g.winRatePct, totalNetRoiPct: g.totalNetRoiPct }))
    .sort((a, b) => b.total - a.total);
  const byTimeframe = groupBy((t) => t.timeframe)
    .map((g) => ({ timeframe: String(g.key), total: g.total, wins: g.wins, losses: g.losses, winRatePct: g.winRatePct, totalNetRoiPct: g.totalNetRoiPct }))
    .sort((a, b) => b.total - a.total);
  const byLeverage = groupBy((t) => t.leverage)
    .map((g) => ({ leverage: Number(g.key), total: g.total, wins: g.wins, losses: g.losses, winRatePct: g.winRatePct, totalNetRoiPct: g.totalNetRoiPct }))
    .sort((a, b) => a.leverage - b.leverage);
  const bySource = groupBy((t) => t.sourceSystem)
    .map((g) => ({ source: String(g.key), total: g.total, wins: g.wins, losses: g.losses, winRatePct: g.winRatePct, totalNetRoiPct: g.totalNetRoiPct }))
    .sort((a, b) => b.total - a.total);

  // Walk-Forward Split: First 60% chronologically = In-Sample, Latest 40% = Out-of-Sample
  const splitIdx = Math.floor(closedDecided.length * 0.6);
  const isSlice = closedDecided.slice(0, splitIdx);
  const oosSlice = closedDecided.slice(splitIdx);
  const isSplit = calcSplit(isSlice);
  const oosSplit = calcSplit(oosSlice);
  const isExp = isSlice.length ? Number((isSlice.reduce((s, t) => s + t.netRoiPct, 0) / isSlice.length).toFixed(2)) : 0;
  const oosExp = oosSlice.length ? Number((oosSlice.reduce((s, t) => s + t.netRoiPct, 0) / oosSlice.length).toFixed(2)) : 0;

  return {
    totalTrades: sortedAsc.length,
    wins: winsList.length,
    losses: lossList.length,
    breakeven: beList.length,
    openTrades: openList.length,
    incompleteTrades: incompleteList.length,
    winRatePct,
    lossRatePct,
    profitFactor,
    expectancyNetRoiPct,
    expectancyR,
    avgWinNetRoiPct,
    avgLossNetRoiPct,
    maxDrawdownNetRoiPct: Number(maxDd.toFixed(2)),
    avgHoldMinutes,
    longStats: calcSplit(sortedAsc.filter((t) => t.direction === 'LONG')),
    shortStats: calcSplit(sortedAsc.filter((t) => t.direction === 'SHORT')),
    bySymbol,
    byTimeframe,
    byLeverage,
    bySource,
    walkForwardValidation: {
      inSampleCount: isSlice.length,
      inSampleWinRatePct: isSplit.winRatePct,
      inSampleExpectancyRoiPct: isExp,
      outOfSampleCount: oosSlice.length,
      outOfSampleWinRatePct: oosSplit.winRatePct,
      outOfSampleExpectancyRoiPct: oosExp,
      stabilityDeltaPct: Number((oosSplit.winRatePct - isSplit.winRatePct).toFixed(1)),
      splitTimestampIso: oosSlice[0] ? new Date(oosSlice[0].entryTimestampMs).toISOString() : null
    },
    dataQualityAudit: {
      totalRecordsScanned: sortedAsc.length,
      duplicateIdsRemoved,
      missingEntryPriceCount: sortedAsc.filter((t) => t.missingFields.includes('entry_price')).length,
      missingSlPriceCount: sortedAsc.filter((t) => t.missingFields.includes('sl_price')).length,
      missingTp1PriceCount: sortedAsc.filter((t) => t.missingFields.includes('tp1_price')).length,
      hasRecordedIndicatorSnapshotCount: sortedAsc.filter((t) => Boolean(t.recordedIndicatorSnapshot)).length,
      hasRecordedDeltaRiverCount: sortedAsc.filter((t) => Boolean(t.recordedDeltaRiver)).length,
      hasRecordedSuperTenCount: sortedAsc.filter((t) => Boolean(t.recordedSuperTen)).length,
      missingRecordedSnapshotCount: sortedAsc.filter((t) => !t.recordedIndicatorSnapshot).length,
      missingHistoricalDerivativesReason:
        'Binance Futures OI / Funding / Top L-S historical points and L2 DOM snapshots are returned NULL unless explicitly recorded in raw_data at signal emission time.'
    }
  };
}

export function aggregateIndicatorPerformance(
  investigations: TradeForensicsInvestigation[]
): IndicatorPerformanceRow[] {
  const closed = investigations.filter(
    (inv) => inv.trade.outcome === 'WIN' || inv.trade.outcome === 'LOSS' || inv.trade.outcome === 'BE'
  );
  const map = new Map<
    string,
    {
      name: string;
      category: IndicatorCategory12;
      bullTotal: number;
      bullWins: number;
      bearTotal: number;
      bearWins: number;
      neutTotal: number;
      neutWins: number;
      alignedTotal: number;
      alignedWins: number;
      alignedRoiSum: number;
      opposedTotal: number;
      opposedWins: number;
    }
  >();

  for (const inv of closed) {
    const isWin = inv.trade.outcome === 'WIN';
    for (const ev of inv.entryDecisionForensics.allEvaluatedIndicators) {
      if (ev.directionAtEntry === 'NULL') continue;
      const cur = map.get(ev.indicatorId) || {
        name: ev.name,
        category: ev.category,
        bullTotal: 0,
        bullWins: 0,
        bearTotal: 0,
        bearWins: 0,
        neutTotal: 0,
        neutWins: 0,
        alignedTotal: 0,
        alignedWins: 0,
        alignedRoiSum: 0,
        opposedTotal: 0,
        opposedWins: 0
      };
      if (ev.directionAtEntry === 'BULLISH') {
        cur.bullTotal++;
        if (isWin) cur.bullWins++;
      } else if (ev.directionAtEntry === 'BEARISH') {
        cur.bearTotal++;
        if (isWin) cur.bearWins++;
      } else {
        cur.neutTotal++;
        if (isWin) cur.neutWins++;
      }
      if (ev.alignedWithTrade === true) {
        cur.alignedTotal++;
        if (isWin) cur.alignedWins++;
        cur.alignedRoiSum += inv.trade.netRoiPct;
      } else if (ev.alignedWithTrade === false) {
        cur.opposedTotal++;
        if (isWin) cur.opposedWins++;
      }
      map.set(ev.indicatorId, cur);
    }
  }

  return Array.from(map.entries())
    .map(([id, d]) => ({
      indicatorId: id,
      name: d.name,
      category: d.category,
      sampleSize: d.bullTotal + d.bearTotal + d.neutTotal,
      bullishTrades: d.bullTotal,
      bullishWins: d.bullWins,
      bullishWinRatePct: d.bullTotal > 0 ? Number(((d.bullWins / d.bullTotal) * 100).toFixed(1)) : null,
      bearishTrades: d.bearTotal,
      bearishWins: d.bearWins,
      bearishWinRatePct: d.bearTotal > 0 ? Number(((d.bearWins / d.bearTotal) * 100).toFixed(1)) : null,
      neutralTrades: d.neutTotal,
      neutralWins: d.neutWins,
      neutralWinRatePct: d.neutTotal > 0 ? Number(((d.neutWins / d.neutTotal) * 100).toFixed(1)) : null,
      alignedTrades: d.alignedTotal,
      alignedWinRatePct: d.alignedTotal > 0 ? Number(((d.alignedWins / d.alignedTotal) * 100).toFixed(1)) : null,
      opposedTrades: d.opposedTotal,
      opposedWinRatePct: d.opposedTotal > 0 ? Number(((d.opposedWins / d.opposedTotal) * 100).toFixed(1)) : null,
      avgNetRoiWhenAlignedPct:
        d.alignedTotal > 0 ? Number((d.alignedRoiSum / d.alignedTotal).toFixed(2)) : null
    }))
    .sort((a, b) => (b.alignedWinRatePct ?? 0) - (a.alignedWinRatePct ?? 0));
}

// ---------------------------------------------------------------------------
// Phase 12: Automated Zero-Look-Ahead Verification Self-Test
// ---------------------------------------------------------------------------

export function verifyZeroLookAhead(params: {
  trade: NormalizedTradeRecord;
  barsPrimary: ForensicsCandleBar[];
  bars1h: ForensicsCandleBar[];
  bars4h: ForensicsCandleBar[];
  btcBarsPrimary: ForensicsCandleBar[];
  btcBars1h: ForensicsCandleBar[];
}): { passed: boolean; checkedFields: number; mismatchFields: string[] } {
  const base = reconstructTradeCheckpoints(params);
  const entryTs = params.trade.entryTimestampMs;

  const tfMs = intervalToMsForensics(params.trade.timeframe);

  // Adversarially corrupt ALL candles not yet closed at entryTs (including currently forming candle!)
  const corrupt = (bars: ForensicsCandleBar[], barTfMs: number) =>
    bars.map((b) => {
      const barClose = Number.isFinite(b.closeTime) && Number(b.closeTime) > 0
        ? Number(b.closeTime)
        : b.openTime + barTfMs - 1;
      return barClose > entryTs
        ? {
            ...b,
            open: b.open * 9.5,
            high: b.high * 12.0,
            low: b.low * 0.05,
            close: b.close * 8.1,
            volume: b.volume * 50
          }
        : b;
    });

  const mutated = reconstructTradeCheckpoints({
    trade: params.trade,
    barsPrimary: corrupt(params.barsPrimary, tfMs),
    bars1h: corrupt(params.bars1h, 3_600_000),
    bars4h: corrupt(params.bars4h, 14_400_000),
    btcBarsPrimary: corrupt(params.btcBarsPrimary, tfMs),
    btcBars1h: corrupt(params.btcBars1h, 3_600_000)
  });

  const baseEntry = base.checkpoints.find((c) => c.checkpoint === 'entry')!;
  const mutEntry = mutated.checkpoints.find((c) => c.checkpoint === 'entry')!;
  const baseBefore = base.checkpoints.find((c) => c.checkpoint === 'before_entry')!;
  const mutBefore = mutated.checkpoints.find((c) => c.checkpoint === 'before_entry')!;

  const fieldsToCheck: Array<keyof CheckpointIndicatorSnapshot> = [
    'candleCountUsed',
    'closePrice',
    'ema9',
    'ema21',
    'ema50',
    'adx14',
    'rsi14',
    'macdHist',
    'atr14Pct',
    'pocPrice',
    'cvdProxy',
    'classicScore',
    'quant65MasterScore'
  ];

  const mismatches: string[] = [];
  for (const f of fieldsToCheck) {
    if (baseEntry[f] !== mutEntry[f]) mismatches.push(`entry.${String(f)}`);
    if (baseBefore[f] !== mutBefore[f]) mismatches.push(`before_entry.${String(f)}`);
  }

  return {
    passed: mismatches.length === 0,
    checkedFields: fieldsToCheck.length * 2,
    mismatchFields: mismatches
  };
}
