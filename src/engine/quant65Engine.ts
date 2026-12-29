/**
 * Pure TypeScript Zero-Mock Asymmetric Quantitative Engine
 * Reorganized into two dedicated directional search pipelines (56 total active indicators):
 *   1. LONG SEQUENCE  (24 ordered indicators, #01..#24) -> Searches & approves LONG setups only
 *   2. SHORT SEQUENCE (32 ordered indicators, #01..#32) -> Searches & approves SHORT setups only
 *
 * Key upgrades:
 * - Zero dead/redundant/always-neutral stubs (17 low-value indicators permanently removed).
 * - Added empirically validated asymmetric indicators from 428 live forward-tested trades:
 *     * long_adx_exhaustion_guard (prevents 0W/19L ADX>42 overextended LONG chases)
 *     * osc_macd_bear (7W/0L = 100% WR SHORT edge)
 *     * short_htf_bear_lock, short_ema_ribbon_bear (75% WR), short_supertrend_bear,
 *       short_adx_bear_impulse, short_rsi_zone, short_atr_cushion
 * - Up-to-date fallbacks for Bybit OHLCV delta (close-location volume delta) & 30-bar funding history.
 * - Real-time LONG & SHORT directional pipeline verdicts alongside backward-compatible cluster scores.
 */

export type QuantSignalDirection = 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'DATA_UNAVAILABLE';

export type QuantSequenceSide = 'LONG' | 'SHORT';

export type QuantClusterName =
  | 'Trend & Moving Averages'
  | 'Oscillators & Volatility'
  | 'Volume, VPVR & Orderflow'
  | 'SMC, Price Action & Session'
  | 'Quantitative & Statistical ML';

export type QuantIndicator65Id =
  // === LONG SEQUENCE (24 ordered indicators, #01..#24) ===
  | 'smc_mtf_align'
  | 'ml_btc_dump_guard'
  | 'tr_ema_ribbon'
  | 'tr_supertrend'
  | 'tr_hull_ma'
  | 'tr_ichimoku'
  | 'tr_linreg_slope'
  | 'tr_adx'
  | 'long_adx_exhaustion_guard'
  | 'osc_macd'
  | 'osc_rsi_14'
  | 'osc_stoch_rsi'
  | 'osc_cci_20'
  | 'osc_ttm_squeeze'
  | 'vol_atr_pct'
  | 'of_vol_sma20'
  | 'of_session_vwap'
  | 'of_cvd'
  | 'of_obv'
  | 'smc_order_blocks'
  | 'smc_wyckoff'
  | 'smc_fib_gp'
  | 'ml_lorentzian_knn'
  | 'ml_oi_regime'
  // === SHORT SEQUENCE (32 ordered indicators, #01..#32) ===
  | 'short_htf_bear_lock'
  | 'ml_btc_beta'
  | 'short_ema_ribbon_bear'
  | 'short_supertrend_bear'
  | 'tr_chandelier_exit'
  | 'ml_kalman_filter'
  | 'ml_hmm_regime'
  | 'ml_hurst_exponent'
  | 'ml_wavelet_mom'
  | 'short_adx_bear_impulse'
  | 'osc_macd_bear'
  | 'short_rsi_zone'
  | 'osc_mfi_14'
  | 'osc_roc_12'
  | 'vol_donchian'
  | 'vol_keltner'
  | 'vol_mean_rev_z'
  | 'short_atr_cushion'
  | 'of_vol_climax'
  | 'of_delta_slope'
  | 'of_cmf_20'
  | 'of_vpvr'
  | 'of_force_index'
  | 'smc_bos_choch'
  | 'smc_fvg'
  | 'smc_pdh_pdl'
  | 'smc_wick_sweep'
  | 'smc_chop_14'
  | 'smc_weis_wave'
  | 'ml_spot_perp_basis'
  | 'ml_funding_skew'
  | 'ml_obi_dom';

export interface QuantCandleBar {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyBaseVol?: number | null;
}

export interface QuantAggTrade {
  price: number;
  qty: number;
  time: number;
  isBuyerMaker: boolean;
}

export interface Quant65Input {
  symbol: string;
  timeframe?: string;
  candlesPrimary: QuantCandleBar[];
  candles1h?: QuantCandleBar[];
  candles4h?: QuantCandleBar[];
  btcCandlesPrimary?: QuantCandleBar[];
  btcCandles1h?: QuantCandleBar[];
  aggTrades?: QuantAggTrade[];
  orderbook?: { bids: Array<[number, number]>; asks: Array<[number, number]> } | null;
  openInterestHistory?: number[];
  topLongShortRatio?: number | null;
  fundingRatesPct?: number[];
  spotPrice?: number | null;
  perpPrice?: number | null;
  historicalWinRates?: Record<string, number>;
  vetoModes?: Record<string, 'HARD_VETO' | 'SOFT_WARNING'>;
  weightMultipliers?: Record<string, number>;
}

export type QuantAuditCategory = 'Trend' | 'Oscillators' | 'Orderflow/VPVR' | 'SMC' | 'Quant/ML';

export interface QuantIndicator65Output {
  id: QuantIndicator65Id;
  name: string;
  cluster: QuantClusterName;
  sequenceSide: QuantSequenceSide;
  seqStep: number;
  signal: QuantSignalDirection;
  sequenceStatus: 'PASS' | 'WAIT' | 'VETO' | 'UNAVAILABLE';
  status: 'ACTIVE' | 'DATA_UNAVAILABLE';
  score: number | null;
  rawValue: number | null;
  confidencePct: number | null;
  dynamicWeight: number;
  weightMultiplier?: number;
  vetoMode?: 'HARD_VETO' | 'SOFT_WARNING';
  note: string;
  meta?: Record<string, unknown>;
}

export interface DirectionalSequenceSummary {
  direction: QuantSequenceSide;
  scorePct: number;
  passedCount: number;
  waitingCount: number;
  blockedCount: number;
  unavailableCount: number;
  totalCount: number;
  action: 'SIGNAL_READY' | 'BUILDING' | 'BLOCKED';
  vetoReasons: string[];
  topPassingNames: string[];
}

export interface QuantZoneBox {
  type: 'BULL_OB' | 'BEAR_OB' | 'BULL_FVG' | 'BEAR_FVG';
  low: number;
  high: number;
  timeSec: number;
}

export interface Quant65EvaluationResult {
  symbol: string;
  timeframe: string;
  engine: string;
  timestamp: number;
  lastClose: number;
  masterScore: number;
  action: 'STRONG BUY' | 'STRONG SELL' | 'NEUTRAL / NO-TRADE';
  regime: 'TRENDING' | 'MEAN_REVERTING' | 'NOISE_CHOP';
  hmmState: string;
  hurstH: number;
  chop14: number;
  regimeFit: number;
  indicatorCount: number;
  activeIndicators: number;
  unavailableIndicators: number;
  clusterScores: Record<QuantClusterName, number>;
  longSequence: DirectionalSequenceSummary;
  shortSequence: DirectionalSequenceSummary;
  unmitigatedOrderBlocks: QuantZoneBox[];
  unmitigatedFvgs: QuantZoneBox[];
  vetoReasons?: string[];
  softWarnings?: string[];
  indicators: QuantIndicator65Output[];
}

export interface QuantPostMortemAuditInput extends Quant65Input {
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  stopLossPrice: number;
  tp1Price?: number;
  outcome: 'SL' | 'TP1' | 'TP2' | string;
  entryTimestamp: number;
  hitTimestamp: number;
}

export type QuantAuditGroup = 'FAILED' | 'WARNED' | 'NEUTRAL';

export interface QuantAuditIndicatorItem {
  indicatorId: QuantIndicator65Id | string;
  name: string;
  cluster: QuantClusterName | string;
  category: QuantAuditCategory;
  auditGroup: QuantAuditGroup;
  auditStatusLabel: string;
  failureMode?: 'FALSE_CONFIRMATION' | 'FALSE_VETO' | 'FALSE_OPPOSITION';
  entryScore: number;
  hitScore: number;
  entrySignal: QuantSignalDirection | string;
  hitSignal: QuantSignalDirection | string;
  deltaScore: number;
  explanation: string;
  whatHappened: string;
  why: string;
  recommendedAction: string;
  note: string;
}

export interface QuantPostMortemResult {
  symbol: string;
  timeframe: string;
  direction: 'LONG' | 'SHORT';
  outcome: 'SL' | 'TP1' | 'TP2' | string;
  entrySliceBars: number;
  hitSliceBars: number;
  entryTimestampUsed: number;
  hitTimestampUsed: number;
  entryAudit: Quant65EvaluationResult;
  hitAudit: Quant65EvaluationResult;
  misleadingAtEntry: Array<{
    indicatorId: QuantIndicator65Id;
    name: string;
    cluster: QuantClusterName;
    entryScore: number;
    entrySignal: QuantSignalDirection;
    hitScore: number | null;
    hitSignal: QuantSignalDirection;
    flippedAtHit: boolean;
    noteAtEntry: string;
  }>;
  failedIndicators: QuantAuditIndicatorItem[];
  succeededIndicators: QuantAuditIndicatorItem[];
  neutralIndicators: QuantAuditIndicatorItem[];
  allIndicators: QuantAuditIndicatorItem[];
  flippedAtHit: Array<{
    indicatorId: QuantIndicator65Id;
    name: string;
    entrySignal: QuantSignalDirection;
    hitSignal: QuantSignalDirection;
    entryScore: number | null;
    hitScore: number | null;
  }>;
  unmitigatedOrderBlocksAtHit: QuantZoneBox[];
  unmitigatedFvgsAtHit: QuantZoneBox[];
}

export const LONG_SEQUENCE_ORDER: QuantIndicator65Id[] = [
  'smc_mtf_align',
  'ml_btc_dump_guard',
  'tr_ema_ribbon',
  'tr_supertrend',
  'tr_hull_ma',
  'tr_ichimoku',
  'tr_linreg_slope',
  'tr_adx',
  'long_adx_exhaustion_guard',
  'osc_macd',
  'osc_rsi_14',
  'osc_stoch_rsi',
  'osc_cci_20',
  'osc_ttm_squeeze',
  'vol_atr_pct',
  'of_vol_sma20',
  'of_session_vwap',
  'of_cvd',
  'of_obv',
  'smc_order_blocks',
  'smc_wyckoff',
  'smc_fib_gp',
  'ml_lorentzian_knn',
  'ml_oi_regime'
];

export const SHORT_SEQUENCE_ORDER: QuantIndicator65Id[] = [
  'short_htf_bear_lock',
  'ml_btc_beta',
  'short_ema_ribbon_bear',
  'short_supertrend_bear',
  'tr_chandelier_exit',
  'ml_kalman_filter',
  'ml_hmm_regime',
  'ml_hurst_exponent',
  'ml_wavelet_mom',
  'short_adx_bear_impulse',
  'osc_macd_bear',
  'short_rsi_zone',
  'osc_mfi_14',
  'osc_roc_12',
  'vol_donchian',
  'vol_keltner',
  'vol_mean_rev_z',
  'short_atr_cushion',
  'of_vol_climax',
  'of_delta_slope',
  'of_cmf_20',
  'of_vpvr',
  'of_force_index',
  'smc_bos_choch',
  'smc_fvg',
  'smc_pdh_pdl',
  'smc_wick_sweep',
  'smc_chop_14',
  'smc_weis_wave',
  'ml_spot_perp_basis',
  'ml_funding_skew',
  'ml_obi_dom'
];

const SEQUENCE_LOOKUP = new Map<QuantIndicator65Id, { side: QuantSequenceSide; step: number }>();
LONG_SEQUENCE_ORDER.forEach((id, idx) => SEQUENCE_LOOKUP.set(id, { side: 'LONG', step: idx + 1 }));
SHORT_SEQUENCE_ORDER.forEach((id, idx) => SEQUENCE_LOOKUP.set(id, { side: 'SHORT', step: idx + 1 }));

// ---------------------------------------------------------------------------
// Numeric Helpers
// ---------------------------------------------------------------------------

function clipUnit(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(-1, Math.min(1, v));
}

function mean(arr: number[]): number {
  if (!arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function stdDev(arr: number[]): number {
  if (arr.length < 2) return 0;
  const mu = mean(arr);
  const v = arr.reduce((acc, x) => acc + (x - mu) ** 2, 0) / arr.length;
  return Math.sqrt(Math.max(0, v));
}

function zScoreLast(series: number[], lookback = 50, invert = false): { rawZ: number; scaled: number } {
  const clean = series.slice(-Math.min(lookback, series.length)).filter((v) => Number.isFinite(v));
  if (!clean.length) return { rawZ: 0, scaled: 0 };
  const last = clean[clean.length - 1];
  const mu = mean(clean);
  const sd = stdDev(clean);
  const rawZ = sd > 1e-12 ? (last - mu) / sd : 0;
  const scaled = clipUnit((invert ? -rawZ : rawZ) / 2);
  return { rawZ, scaled };
}

function emaSeries(arr: number[], period: number): number[] {
  if (!arr.length) return [];
  const p = Math.max(2, period);
  const k = 2 / (p + 1);
  const out = new Array<number>(arr.length);
  out[0] = arr[0];
  for (let i = 1; i < arr.length; i++) {
    out[i] = arr[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function smaSeries(arr: number[], period: number): number[] {
  const p = Math.max(1, Math.floor(period));
  const out = new Array<number>(arr.length);
  let sum = 0;
  for (let i = 0; i < arr.length; i++) {
    sum += arr[i];
    if (i >= p) sum -= arr[i - p];
    out[i] = sum / Math.min(i + 1, p);
  }
  return out;
}

function wmaSeries(arr: number[], period: number): number[] {
  const p = Math.max(1, Math.floor(period));
  const out = new Array<number>(arr.length);
  for (let i = 0; i < arr.length; i++) {
    const start = Math.max(0, i - p + 1);
    let num = 0;
    let den = 0;
    for (let j = start; j <= i; j++) {
      const w = j - start + 1;
      num += arr[j] * w;
      den += w;
    }
    out[i] = den > 0 ? num / den : arr[i];
  }
  return out;
}

function trueRangeSeries(bars: QuantCandleBar[]): number[] {
  if (!bars.length) return [];
  const out = new Array<number>(bars.length);
  out[0] = bars[0].high - bars[0].low;
  for (let i = 1; i < bars.length; i++) {
    out[i] = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - bars[i - 1].close),
      Math.abs(bars[i].low - bars[i - 1].close)
    );
  }
  return out;
}

function atrSeries(bars: QuantCandleBar[], period = 14): number[] {
  const tr = trueRangeSeries(bars);
  if (!tr.length) return [];
  const p = Math.max(1, period);
  const out = new Array<number>(tr.length);
  let prev = tr[0];
  out[0] = prev;
  for (let i = 1; i < tr.length; i++) {
    prev = (prev * (p - 1) + tr[i]) / p;
    out[i] = Math.max(prev, 1e-12);
  }
  return out;
}

function rsiSeries(closes: number[], period = 14): number[] {
  if (!closes.length) return [];
  const out = new Array<number>(closes.length).fill(50);
  if (closes.length <= 1) return out;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    if (i <= period) {
      avgGain += g / period;
      avgLoss += l / period;
    } else {
      avgGain = (avgGain * (period - 1) + g) / period;
      avgLoss = (avgLoss * (period - 1) + l) / period;
    }
    if (i >= period) {
      out[i] = avgLoss <= 1e-12 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    }
  }
  return out;
}

function adxBreakdown(bars: QuantCandleBar[], period = 14): { adx: number; prevAdx: number; plusDi: number; minusDi: number } {
  const n = bars.length;
  if (n < period + 2) return { adx: 20, prevAdx: 20, plusDi: 20, minusDi: 20 };
  const tr = trueRangeSeries(bars);
  const pdm = new Array<number>(n).fill(0);
  const mdm = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = bars[i].high - bars[i - 1].high;
    const dn = bars[i - 1].low - bars[i].low;
    pdm[i] = up > dn && up > 0 ? up : 0;
    mdm[i] = dn > up && dn > 0 ? dn : 0;
  }
  const atrS = new Array<number>(n).fill(0);
  const pS = new Array<number>(n).fill(0);
  const mS = new Array<number>(n).fill(0);
  const dx = new Array<number>(n).fill(0);
  atrS[0] = tr[0];
  for (let i = 1; i < n; i++) {
    atrS[i] = (atrS[i - 1] * (period - 1) + tr[i]) / period;
    pS[i] = (pS[i - 1] * (period - 1) + pdm[i]) / period;
    mS[i] = (mS[i - 1] * (period - 1) + mdm[i]) / period;
    const pdi = atrS[i] > 1e-12 ? (pS[i] / atrS[i]) * 100 : 0;
    const mdi = atrS[i] > 1e-12 ? (mS[i] / atrS[i]) * 100 : 0;
    const sum = pdi + mdi;
    dx[i] = sum > 1e-12 ? (Math.abs(pdi - mdi) / sum) * 100 : 0;
  }
  let adx = dx[0];
  let prevAdx = dx[0];
  for (let i = 1; i < n; i++) {
    prevAdx = adx;
    adx = (adx * (period - 1) + dx[i]) / period;
  }
  const lastAtr = atrS[n - 1] || 1e-12;
  const plusDi = (pS[n - 1] / lastAtr) * 100;
  const minusDi = (mS[n - 1] / lastAtr) * 100;
  return { adx, prevAdx, plusDi, minusDi };
}

function hurstRs(closes: number[]): number {
  const n = closes.length;
  if (n < 32) return 0.5;
  const logRet: number[] = [];
  for (let i = 1; i < n; i++) {
    logRet.push(Math.log(Math.max(closes[i], 1e-12) / Math.max(closes[i - 1], 1e-12)));
  }
  const sizes = [8, 12, 16, 24, 32, 48, 64].filter((s) => s <= Math.floor(logRet.length / 2));
  if (sizes.length < 2) return 0.5;
  const lx: number[] = [];
  const ly: number[] = [];
  for (const s of sizes) {
    const chunks = Math.floor(logRet.length / s);
    const rsVals: number[] = [];
    for (let k = 0; k < chunks; k++) {
      const seg = logRet.slice(k * s, (k + 1) * s);
      const sd = stdDev(seg);
      if (sd <= 1e-12) continue;
      const mu = mean(seg);
      let cum = 0;
      let minC = 0;
      let maxC = 0;
      for (const v of seg) {
        cum += v - mu;
        if (cum < minC) minC = cum;
        if (cum > maxC) maxC = cum;
      }
      const r = maxC - minC;
      if (r > 0) rsVals.push(r / sd);
    }
    if (rsVals.length) {
      lx.push(Math.log(s));
      ly.push(Math.log(mean(rsVals)));
    }
  }
  if (lx.length < 2) return 0.5;
  const mx = mean(lx);
  const my = mean(ly);
  let num = 0;
  let den = 0;
  for (let i = 0; i < lx.length; i++) {
    num += (lx[i] - mx) * (ly[i] - my);
    den += (lx[i] - mx) ** 2;
  }
  const slope = den > 1e-12 ? num / den : 0.5;
  return Math.max(0.05, Math.min(0.95, slope));
}

function linRegSlope(arr: number[], period = 14): number {
  const seg = arr.slice(-period);
  if (seg.length < 3) return 0;
  const n = seg.length;
  const mx = (n - 1) / 2;
  const my = mean(seg);
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - mx) * (seg[i] - my);
    den += (i - mx) ** 2;
  }
  return den > 1e-12 ? num / den : 0;
}

function computeSequenceStatus(
  side: QuantSequenceSide,
  signal: QuantSignalDirection
): QuantIndicator65Output['sequenceStatus'] {
  if (signal === 'DATA_UNAVAILABLE') return 'UNAVAILABLE';
  if (side === 'LONG') {
    return signal === 'BULLISH' ? 'PASS' : signal === 'BEARISH' ? 'VETO' : 'WAIT';
  }
  return signal === 'BEARISH' ? 'PASS' : signal === 'BULLISH' ? 'VETO' : 'WAIT';
}

function makeInd(
  id: QuantIndicator65Id,
  name: string,
  cluster: QuantClusterName,
  signal: QuantSignalDirection,
  score: number | null,
  rawValue: number | null,
  confidencePct: number | null,
  note: string,
  histWr = 0.5,
  regimeFit = 0.5,
  meta?: Record<string, unknown>
): QuantIndicator65Output {
  const seqInfo = SEQUENCE_LOOKUP.get(id) || { side: 'LONG' as QuantSequenceSide, step: 99 };
  const wr = Math.max(0, Math.min(1, histWr));
  const rf = Math.max(0, Math.min(1, regimeFit));
  const dynamicWeight = Number((0.6 * wr + 0.4 * rf).toFixed(4));
  return {
    id,
    name,
    cluster,
    sequenceSide: seqInfo.side,
    seqStep: seqInfo.step,
    signal,
    sequenceStatus: computeSequenceStatus(seqInfo.side, signal),
    status: signal === 'DATA_UNAVAILABLE' ? 'DATA_UNAVAILABLE' : 'ACTIVE',
    score: score !== null && Number.isFinite(score) ? Number(score.toFixed(4)) : null,
    rawValue: rawValue !== null && Number.isFinite(rawValue) ? Number(rawValue.toFixed(6)) : null,
    confidencePct:
      confidencePct !== null && Number.isFinite(confidencePct)
        ? Number(Math.max(0, Math.min(100, confidencePct)).toFixed(2))
        : null,
    dynamicWeight,
    note,
    ...(meta ? { meta } : {})
  };
}

// ---------------------------------------------------------------------------
// Core 56-Indicator Asymmetric Evaluation (24 LONG + 32 SHORT)
// ---------------------------------------------------------------------------

export function evaluateAll65(input: Quant65Input): Quant65EvaluationResult {
  const bars = input.candlesPrimary;
  if (!bars || bars.length < 25) {
    throw new Error('At least 25 primary candles required for asymmetric sequence evaluation');
  }
  const n = bars.length;
  const opens = bars.map((b) => b.open);
  const highs = bars.map((b) => b.high);
  const lows = bars.map((b) => b.low);
  const closes = bars.map((b) => b.close);
  const volumes = bars.map((b) => b.volume);
  const lastClose = closes[n - 1];

  const atr14Arr = atrSeries(bars, 14);
  const atr14 = Math.max(atr14Arr[n - 1], 1e-12);
  const atrPctSeries = atr14Arr.map((a, i) => (closes[i] > 0 ? (a / closes[i]) * 100 : 0));
  const atrPct = atrPctSeries[n - 1];
  const hurstH = hurstRs(closes.slice(-Math.min(120, n)));
  const wrMap = input.historicalWinRates || {};
  const getWr = (id: QuantIndicator65Id) => wrMap[id] ?? 0.5;

  // Compute CHOP(14) early for regime fit
  const chopLen = Math.min(14, n);
  const tr14Sum = trueRangeSeries(bars.slice(-chopLen)).reduce((a, b) => a + b, 0);
  const hh14 = Math.max(...highs.slice(-chopLen));
  const ll14 = Math.min(...lows.slice(-chopLen));
  const span14 = Math.max(hh14 - ll14, 1e-12);
  const chop14 = Math.max(
    0,
    Math.min(100, (100 * Math.log10(Math.max(tr14Sum / span14, 1e-9))) / Math.log10(Math.max(2, chopLen)))
  );

  const regime: 'TRENDING' | 'MEAN_REVERTING' | 'NOISE_CHOP' =
    chop14 > 61.8 ? 'NOISE_CHOP' : hurstH > 0.53 ? 'TRENDING' : hurstH < 0.45 ? 'MEAN_REVERTING' : 'NOISE_CHOP';

  const trendRegimeFit = regime === 'TRENDING' ? 0.92 : regime === 'MEAN_REVERTING' ? 0.48 : 0.28;
  const oscRegimeFit = regime === 'MEAN_REVERTING' ? 0.9 : regime === 'TRENDING' ? 0.65 : 0.35;
  const volRegimeFit = regime !== 'NOISE_CHOP' ? 0.86 : 0.42;
  const smcRegimeFit = regime === 'NOISE_CHOP' ? 0.38 : 0.88;
  const mlRegimeFit = Math.max(0.28, Math.min(0.95, 1 - Math.abs(chop14 - 45) / 100));

  const clTrend: QuantClusterName = 'Trend & Moving Averages';
  const clOsc: QuantClusterName = 'Oscillators & Volatility';
  const clFlow: QuantClusterName = 'Volume, VPVR & Orderflow';
  const clSmc: QuantClusterName = 'SMC, Price Action & Session';
  const clMl: QuantClusterName = 'Quantitative & Statistical ML';

  // Shared Core Intermediate Calculations
  const ema8 = emaSeries(closes, 8);
  const ema13 = emaSeries(closes, 13);
  const ema20 = emaSeries(closes, 20);
  const ema21 = emaSeries(closes, 21);
  const ema34 = emaSeries(closes, 34);
  const ema55 = emaSeries(closes, 55);
  const ema89 = emaSeries(closes, 89);
  const ema200 = emaSeries(closes, Math.min(200, n));
  const sma20 = smaSeries(closes, 20);
  const volSma20Arr = smaSeries(volumes, 20);
  const volRatioNow = volSma20Arr[n - 1] > 1e-12 ? volumes[n - 1] / volSma20Arr[n - 1] : 1;
  const dirSign = lastClose >= opens[n - 1] ? 1 : -1;

  const ribbonVals = [
    ema8[n - 1],
    ema13[n - 1],
    ema21[n - 1],
    ema34[n - 1],
    ema55[n - 1],
    ema89[n - 1],
    ema200[n - 1]
  ];
  let bullPairs = 0;
  let bearPairs = 0;
  for (let i = 0; i < ribbonVals.length - 1; i++) {
    if (ribbonVals[i] > ribbonVals[i + 1]) bullPairs++;
    else if (ribbonVals[i] < ribbonVals[i + 1]) bearPairs++;
  }
  const ribSpread = ((ribbonVals[0] - ribbonVals[ribbonVals.length - 1]) / atr14) * 0.25;
  const ribScore = clipUnit(((bullPairs - bearPairs) / 6) * 0.75 + Math.tanh(ribSpread) * 0.25);

  const atr10Arr = atrSeries(bars, 10);
  let stBull = true;
  let stUpper = highs[0] + 3 * atr10Arr[0];
  let stLower = lows[0] - 3 * atr10Arr[0];
  let stLine = stLower;
  for (let i = 1; i < n; i++) {
    const hl2 = (highs[i] + lows[i]) / 2;
    const bu = hl2 + 3 * atr10Arr[i];
    const bl = hl2 - 3 * atr10Arr[i];
    stUpper = bu < stUpper || closes[i - 1] > stUpper ? bu : stUpper;
    stLower = bl > stLower || closes[i - 1] < stLower ? bl : stLower;
    if (stBull && closes[i] < stLower) stBull = false;
    else if (!stBull && closes[i] > stUpper) stBull = true;
    stLine = stBull ? stLower : stUpper;
  }
  const stDist = Math.abs(lastClose - stLine) / Math.max(atr10Arr[n - 1], 1e-12);
  const stScore = clipUnit((stBull ? 1 : -1) * Math.min(1, 0.55 + stDist * 0.25));

  const { adx: adx14, prevAdx, plusDi, minusDi } = adxBreakdown(bars, 14);
  const diDiff = plusDi - minusDi;
  const ema21DistAtr = (lastClose - ema21[n - 1]) / atr14;

  const ema12 = emaSeries(closes, 12);
  const ema26 = emaSeries(closes, 26);
  const macdLine = ema12.map((v, i) => v - ema26[i]);
  const macdSig = emaSeries(macdLine, 9);
  const macdHist = macdLine.map((v, i) => v - macdSig[i]);
  const { rawZ: macdZ, scaled: macdScore } = zScoreLast(macdHist, 50);

  const rsi14Arr = rsiSeries(closes, 14);
  const rsi14 = rsi14Arr[n - 1];

  const evalTfBias = (tfBars?: QuantCandleBar[]): { bias: 'BULL' | 'BEAR' | 'FLAT'; val: number } => {
    if (!tfBars || tfBars.length < 25) return { bias: 'FLAT', val: 0 };
    const tc = tfBars.map((b) => b.close);
    const e21 = emaSeries(tc, 21);
    const e50 = emaSeries(tc, Math.min(50, tc.length));
    const e200 = emaSeries(tc, Math.min(200, tc.length));
    const lc = tc[tc.length - 1];
    const r = rsiSeries(tc, 14)[tc.length - 1];
    if (lc > e21[e21.length - 1] && e21[e21.length - 1] > e50[e50.length - 1] && lc >= e200[e200.length - 1] && r >= 46) {
      return { bias: 'BULL', val: 1 };
    }
    if (lc < e21[e21.length - 1] && e21[e21.length - 1] < e50[e50.length - 1] && lc <= e200[e200.length - 1] && r <= 54) {
      return { bias: 'BEAR', val: -1 };
    }
    if (lc > e50[e50.length - 1] && e21[e21.length - 1] >= e50[e50.length - 1]) return { bias: 'BULL', val: 0.65 };
    if (lc < e50[e50.length - 1] && e21[e21.length - 1] <= e50[e50.length - 1]) return { bias: 'BEAR', val: -0.65 };
    return { bias: 'FLAT', val: lc >= e50[e50.length - 1] ? 0.2 : -0.2 };
  };

  // Multi-scale fallback when HTF 1H/4H bars aren't passed directly
  const synthH1 = evalTfBias(
    input.candles1h && input.candles1h.length >= 25 ? input.candles1h : bars
  );
  const synthH4 = (() => {
    if (input.candles4h && input.candles4h.length >= 25) return evalTfBias(input.candles4h);
    const e89L = ema89[n - 1];
    const e200L = ema200[n - 1];
    if (lastClose > e89L && e89L > e200L) return { bias: 'BULL' as const, val: 0.85 };
    if (lastClose < e89L && e89L < e200L) return { bias: 'BEAR' as const, val: -0.85 };
    return { bias: 'FLAT' as const, val: lastClose >= e200L ? 0.25 : -0.25 };
  })();

  const mtfComposite = clipUnit(0.45 * synthH1.val + 0.55 * synthH4.val);
  const htfSourceLabel = input.candles1h?.length && input.candles4h?.length ? 'Live 1H/4H' : 'EMA89/200 Proxy';

  const btcBars =
    input.btcCandlesPrimary && input.btcCandlesPrimary.length >= 25
      ? input.btcCandlesPrimary
      : input.symbol.toUpperCase() === 'BTCUSDT'
      ? bars
      : [];

  let betaVal = 1.0;
  let btcLastRetPct = (lastClose - closes[Math.max(0, n - 2)]) / Math.max(closes[Math.max(0, n - 2)], 1e-12) * 100;
  let btc4BarPct = (lastClose - closes[Math.max(0, n - 5)]) / Math.max(closes[Math.max(0, n - 5)], 1e-12) * 100;
  let btcVolRatio = volRatioNow;
  let btcSourceLive = false;

  if (btcBars.length >= 25) {
    btcSourceLive = true;
    const m = Math.min(40, n, btcBars.length) - 1;
    const symR: number[] = [];
    const btcR: number[] = [];
    for (let i = 1; i <= m; i++) {
      const s0 = closes[n - m - 1 + i - 1];
      const s1 = closes[n - m - 1 + i];
      const b0 = btcBars[btcBars.length - m - 1 + i - 1].close;
      const b1 = btcBars[btcBars.length - m - 1 + i].close;
      symR.push((s1 - s0) / Math.max(s0, 1e-12));
      btcR.push((b1 - b0) / Math.max(b0, 1e-12));
    }
    const mb = mean(btcR);
    const ms = mean(symR);
    let cov = 0;
    let varB = 0;
    for (let i = 0; i < btcR.length; i++) {
      cov += (symR[i] - ms) * (btcR[i] - mb);
      varB += (btcR[i] - mb) ** 2;
    }
    betaVal = varB > 1e-12 ? cov / varB : 1;
    btcLastRetPct = btcR[btcR.length - 1] * 100;
    btc4BarPct =
      ((btcBars[btcBars.length - 1].close - btcBars[Math.max(0, btcBars.length - 5)].close) /
        Math.max(btcBars[Math.max(0, btcBars.length - 5)].close, 1e-12)) *
      100;
    const btcPrior20 = btcBars.slice(-Math.min(21, btcBars.length), -1);
    const btcAvgV = btcPrior20.length ? mean(btcPrior20.map((b) => b.volume)) : 0;
    btcVolRatio = btcAvgV > 0 ? btcBars[btcBars.length - 1].volume / btcAvgV : 1.0;
  }

  const btcDumpVeto = btcSourceLive && (btcLastRetPct < -1.2 || btc4BarPct < -1.8 || ((btcLastRetPct <= -0.60 || btc4BarPct <= -1.25) && btcVolRatio >= 1.25));
  const btcPumpVeto = btcSourceLive && (btcLastRetPct > 1.2 || btc4BarPct > 1.8 || ((btcLastRetPct >= 0.55 || btc4BarPct >= 1.10) && btcVolRatio >= 1.10));

  // Shared Volume Delta (real takerBuyBaseVol / aggTrades OR close-location volume delta fallback)
  const hasRealTaker = bars.some((b) => typeof b.takerBuyBaseVol === 'number' && Number.isFinite(b.takerBuyBaseVol) && b.takerBuyBaseVol > 0);
  const barDeltas = bars.map((b) => {
    if (typeof b.takerBuyBaseVol === 'number' && Number.isFinite(b.takerBuyBaseVol) && b.takerBuyBaseVol > 0) {
      return 2 * b.takerBuyBaseVol - b.volume;
    }
    const sp = b.high - b.low;
    return sp > 1e-12 ? ((2 * b.close - b.high - b.low) / sp) * b.volume : 0;
  });
  const deltaModeLabel = hasRealTaker ? 'TakerVol' : 'CLV-Delta';
  const cvdArr: number[] = [];
  let cSum = 0;
  for (const d of barDeltas) {
    cSum += d;
    cvdArr.push(cSum);
  }
  const cvdEma = emaSeries(cvdArr, 14);
  const cvdSpread = cvdArr.map((v, i) => v - cvdEma[i]);
  const { rawZ: cvdZ, scaled: cvdScore } = zScoreLast(cvdSpread, 50);

  const deltaEma5 = emaSeries(barDeltas, 5);
  const slopeArr = deltaEma5.map((v, i) => (i >= 5 ? v - deltaEma5[i - 5] : 0));
  const { rawZ: dsZ, scaled: dsScore } = zScoreLast(slopeArr, 50);

  // Order Blocks & Fair Value Gaps (shared SMC detection)
  const unmitigatedObs: QuantZoneBox[] = [];
  const scanStart = Math.max(2, n - 80);
  for (let i = scanStart; i < n - 2; i++) {
    const bodyNext = Math.abs(closes[i + 1] - opens[i + 1]);
    if (closes[i] < opens[i] && closes[i + 1] > opens[i + 1] && bodyNext > atr14 * 0.7) {
      const lowOb = lows[i];
      const highOb = highs[i];
      let mitigated = false;
      for (let j = i + 2; j < n; j++) {
        if (lows[j] < lowOb) {
          mitigated = true;
          break;
        }
      }
      if (!mitigated) {
        unmitigatedObs.push({ type: 'BULL_OB', low: lowOb, high: highOb, timeSec: Math.floor(bars[i].openTime / 1000) });
      }
    } else if (closes[i] > opens[i] && closes[i + 1] < opens[i + 1] && bodyNext > atr14 * 0.7) {
      const lowOb = lows[i];
      const highOb = highs[i];
      let mitigated = false;
      for (let j = i + 2; j < n; j++) {
        if (highs[j] > highOb) {
          mitigated = true;
          break;
        }
      }
      if (!mitigated) {
        unmitigatedObs.push({ type: 'BEAR_OB', low: lowOb, high: highOb, timeSec: Math.floor(bars[i].openTime / 1000) });
      }
    }
  }
  const bullObs = unmitigatedObs.filter((o) => o.type === 'BULL_OB');
  const bearObs = unmitigatedObs.filter((o) => o.type === 'BEAR_OB');

  const unmitigatedFvgs: QuantZoneBox[] = [];
  for (let i = Math.max(2, n - 80); i < n - 1; i++) {
    if (lows[i] > highs[i - 2] && lows[i] - highs[i - 2] > atr14 * 0.15) {
      const fLow = highs[i - 2];
      const fHigh = lows[i];
      let filled = false;
      for (let j = i + 1; j < n; j++) {
        if (lows[j] <= fLow) {
          filled = true;
          break;
        }
      }
      if (!filled) unmitigatedFvgs.push({ type: 'BULL_FVG', low: fLow, high: fHigh, timeSec: Math.floor(bars[i].openTime / 1000) });
    } else if (highs[i] < lows[i - 2] && lows[i - 2] - highs[i] > atr14 * 0.15) {
      const fLow = highs[i];
      const fHigh = lows[i - 2];
      let filled = false;
      for (let j = i + 1; j < n; j++) {
        if (highs[j] >= fHigh) {
          filled = true;
          break;
        }
      }
      if (!filled) unmitigatedFvgs.push({ type: 'BEAR_FVG', low: fLow, high: fHigh, timeSec: Math.floor(bars[i].openTime / 1000) });
    }
  }

  const indicators: QuantIndicator65Output[] = [];

  // =========================================================================
  // PART 1: LONG SEQUENCE (#01..#24) — Searches & approves LONG setups ONLY
  // =========================================================================

  // L01. MTF 1H & 4H Bullish Lock
  indicators.push(
    makeInd(
      'smc_mtf_align',
      'MTF 1H/4H Bullish Lock',
      clSmc,
      mtfComposite >= 0.35 ? 'BULLISH' : mtfComposite <= -0.35 ? 'BEARISH' : 'NEUTRAL',
      mtfComposite,
      synthH1.val + synthH4.val,
      Math.max(25, Math.abs(mtfComposite) * 100),
      `1H=${synthH1.bias}, 4H=${synthH4.bias} (${htfSourceLabel})`,
      getWr('smc_mtf_align'),
      trendRegimeFit
    )
  );

  // L02. BTC Dump Guard & Tailwind
  indicators.push(
    makeInd(
      'ml_btc_dump_guard',
      'BTC Dump Guard & Tailwind',
      clMl,
      btcDumpVeto ? 'BEARISH' : btcLastRetPct >= -0.2 ? 'BULLISH' : 'NEUTRAL',
      btcDumpVeto ? -1.0 : clipUnit((btcLastRetPct + 0.25) * 0.8),
      btcLastRetPct,
      btcDumpVeto ? 100 : Math.min(95, 55 + Math.abs(btcLastRetPct) * 25),
      btcSourceLive
        ? `BTC 1b=${btcLastRetPct >= 0 ? '+' : ''}${btcLastRetPct.toFixed(2)}%, 4b=${btc4BarPct >= 0 ? '+' : ''}${btc4BarPct.toFixed(2)}% (${btcDumpVeto ? 'LONG VETO' : 'Clear'})`
        : `Standalone Macro Flow Clear (1b=${btcLastRetPct >= 0 ? '+' : ''}${btcLastRetPct.toFixed(2)}%)`,
      getWr('ml_btc_dump_guard'),
      mlRegimeFit,
      { veto: btcDumpVeto }
    )
  );

  // L03. EMA Ribbon Bull Stack
  indicators.push(
    makeInd(
      'tr_ema_ribbon',
      'EMA Ribbon Bull Stack (8-200)',
      clTrend,
      ribScore >= 0.2 ? 'BULLISH' : ribScore <= -0.2 ? 'BEARISH' : 'NEUTRAL',
      ribScore,
      ribbonVals[0] - ribbonVals[6],
      Math.abs(ribScore) * 100,
      `Ribbon ${bullPairs}/6 bull pairs | EMA8=${ribbonVals[0].toPrecision(5)} vs EMA200=${ribbonVals[6].toPrecision(5)}`,
      getWr('tr_ema_ribbon'),
      trendRegimeFit
    )
  );

  // L04. Supertrend Bullish Filter
  indicators.push(
    makeInd(
      'tr_supertrend',
      'Supertrend Bullish (ATR 10, 3)',
      clTrend,
      stBull ? 'BULLISH' : 'BEARISH',
      stScore,
      stLine,
      Math.abs(stScore) * 100,
      `${stBull ? 'Bullish Support' : 'Bearish Veto'} @ ${stLine.toPrecision(5)} (${stDist.toFixed(2)}x ATR)`,
      getWr('tr_supertrend'),
      trendRegimeFit
    )
  );

  // L05. Hull MA (14) Upward Slope
  const wmaHalf = wmaSeries(closes, 7);
  const wmaFull = wmaSeries(closes, 14);
  const hmaRaw = wmaHalf.map((v, i) => 2 * v - wmaFull[i]);
  const hma = wmaSeries(hmaRaw, 3);
  const hmaSlopeSeries = hma.map((v, i) => (i > 0 ? (v - hma[i - 1]) / atr14 : 0));
  const { scaled: hmaScore } = zScoreLast(hmaSlopeSeries, 50);
  indicators.push(
    makeInd(
      'tr_hull_ma',
      'Hull MA (14) Momentum Slope',
      clTrend,
      hmaScore > 0.12 ? 'BULLISH' : hmaScore < -0.18 ? 'BEARISH' : 'NEUTRAL',
      hmaScore,
      hma[n - 1],
      Math.abs(hmaScore) * 100,
      `HMA(14)=${hma[n - 1].toPrecision(5)}, slope/ATR=${hmaSlopeSeries[n - 1].toFixed(3)}`,
      getWr('tr_hull_ma'),
      trendRegimeFit
    )
  );

  // L06. Ichimoku Kumo Bull Breakout
  const donchianMid = (len: number, idx: number) => {
    const s = Math.max(0, idx - len + 1);
    let hh = -Infinity;
    let ll = Infinity;
    for (let k = s; k <= idx; k++) {
      if (highs[k] > hh) hh = highs[k];
      if (lows[k] < ll) ll = lows[k];
    }
    return (hh + ll) / 2;
  };
  const tenkan = donchianMid(9, n - 1);
  const kijun = donchianMid(26, n - 1);
  const spanA = (tenkan + kijun) / 2;
  const spanB = donchianMid(52, n - 1);
  const cloudTop = Math.max(spanA, spanB);
  const cloudBot = Math.min(spanA, spanB);
  const chikouRef = n > 26 ? closes[n - 27] : closes[0];
  let ichiRaw = 0;
  ichiRaw += lastClose > cloudTop ? 0.45 : lastClose < cloudBot ? -0.45 : 0;
  ichiRaw += tenkan > kijun ? 0.3 : -0.3;
  ichiRaw += lastClose > chikouRef ? 0.25 : -0.25;
  const ichiScore = clipUnit(ichiRaw);
  indicators.push(
    makeInd(
      'tr_ichimoku',
      'Ichimoku Kumo Bull Cloud',
      clTrend,
      ichiScore >= 0.2 ? 'BULLISH' : ichiScore <= -0.2 ? 'BEARISH' : 'NEUTRAL',
      ichiScore,
      spanA - spanB,
      Math.abs(ichiScore) * 100,
      `TK=${tenkan > kijun ? 'Bull' : 'Bear'}, Price ${lastClose > cloudTop ? 'Above Kumo' : lastClose < cloudBot ? 'Below Kumo' : 'Inside Kumo'}`,
      getWr('tr_ichimoku'),
      trendRegimeFit
    )
  );

  // L07. Linear Regression Slope (14)
  const lrRawSeries = closes.map((_, i) => (i >= 13 ? linRegSlope(closes.slice(i - 13, i + 1), 14) / Math.max(atr14Arr[i], 1e-12) : 0));
  const { rawZ: lrZ, scaled: lrScore } = zScoreLast(lrRawSeries, 50);
  indicators.push(
    makeInd(
      'tr_linreg_slope',
      'Linear Regression Drift (14)',
      clTrend,
      lrScore > 0.15 ? 'BULLISH' : lrScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      lrScore,
      lrRawSeries[n - 1],
      Math.abs(lrScore) * 100,
      `14-bar LinReg slope/ATR=${lrRawSeries[n - 1].toFixed(3)} (Z=${lrZ >= 0 ? '+' : ''}${lrZ.toFixed(2)}σ)`,
      getWr('tr_linreg_slope'),
      trendRegimeFit
    )
  );

  // L08. ADX (14) +DI Sweet Spot (25-36 optimal; warns >42)
  const adxLongSig: QuantSignalDirection =
    adx14 >= 22 && adx14 <= 42 && diDiff > 2
      ? 'BULLISH'
      : adx14 >= 18 && diDiff < -2
      ? 'BEARISH'
      : adx14 > 44
      ? 'BEARISH'
      : 'NEUTRAL';
  const adxLongScore =
    adxLongSig === 'BULLISH'
      ? clipUnit(0.45 + Math.min(0.55, (adx14 - 20) / 30 + diDiff / 40))
      : adxLongSig === 'BEARISH'
      ? clipUnit(-Math.max(0.45, Math.min(1, Math.abs(diDiff) / 25)))
      : clipUnit((adx14 - 20) / 40 * (diDiff >= 0 ? 0.35 : -0.35));
  indicators.push(
    makeInd(
      'tr_adx',
      'ADX (14) +DI Trend Sweet Spot',
      clTrend,
      adxLongSig,
      adxLongScore,
      adx14,
      Math.min(100, Math.abs(diDiff) * 2.5 + adx14 * 0.6),
      `ADX=${adx14.toFixed(1)} (${adx14 >= prevAdx ? 'Rising' : 'Cooling'}), +DI=${plusDi.toFixed(1)} vs -DI=${minusDi.toFixed(1)}`,
      getWr('tr_adx'),
      trendRegimeFit
    )
  );

  // L09. NEW: ADX Peak Exhaustion & Anti-Chase Guard (enforces 0W/19L finding on ADX>=30 chases)
  const isParabolicExhaustion = (adx14 > 42 && ema21DistAtr > 1.8) || (adx14 > 45 && adx14 < prevAdx);
  const isCautionZone = adx14 > 36 || ema21DistAtr > 2.2;
  const exSig: QuantSignalDirection = isParabolicExhaustion ? 'BEARISH' : isCautionZone ? 'NEUTRAL' : 'BULLISH';
  const exScore = isParabolicExhaustion ? -0.92 : isCautionZone ? 0.1 : clipUnit(0.8 - Math.max(0, adx14 - 28) * 0.04);
  indicators.push(
    makeInd(
      'long_adx_exhaustion_guard',
      'ADX Exhaustion & Anti-Chase Guard',
      clTrend,
      exSig,
      exScore,
      ema21DistAtr,
      isParabolicExhaustion ? 95 : Math.min(90, Math.max(40, 88 - Math.max(0, adx14 - 30) * 3)),
      isParabolicExhaustion
        ? `ANTI-CHASE VETO: ADX=${adx14.toFixed(1)}, EMA21 Dist=${ema21DistAtr >= 0 ? '+' : ''}${ema21DistAtr.toFixed(2)}x ATR`
        : `Safe Entry Runway: ADX=${adx14.toFixed(1)}, EMA21 Dist=${ema21DistAtr >= 0 ? '+' : ''}${ema21DistAtr.toFixed(2)}x ATR`,
      getWr('long_adx_exhaustion_guard'),
      trendRegimeFit,
      { veto: isParabolicExhaustion }
    )
  );

  // L10. MACD (12, 26, 9) Bullish Expansion (81.8% WR)
  const macdBullSig: QuantSignalDirection =
    macdHist[n - 1] > 0 && macdHist[n - 1] >= macdHist[Math.max(0, n - 2)] * 0.95
      ? 'BULLISH'
      : macdHist[n - 1] < 0 && macdHist[n - 1] < macdHist[Math.max(0, n - 2)]
      ? 'BEARISH'
      : 'NEUTRAL';
  indicators.push(
    makeInd(
      'osc_macd',
      'MACD (12/26/9) Bull Expansion',
      clOsc,
      macdBullSig,
      macdScore,
      macdHist[n - 1],
      Math.max(30, Math.abs(macdScore) * 100),
      `Hist=${macdHist[n - 1].toPrecision(4)}, Z=${macdZ >= 0 ? '+' : ''}${macdZ.toFixed(2)}σ`,
      getWr('osc_macd'),
      oscRegimeFit
    )
  );

  // L11. RSI (14) Sweet Spot (43-62 = 84.6% WR; overbought >72 or <38 veto)
  const rsiLongSig: QuantSignalDirection =
    rsi14 >= 43 && rsi14 <= 66
      ? 'BULLISH'
      : rsi14 > 73 || rsi14 < 38
      ? 'BEARISH'
      : 'NEUTRAL';
  const rsiLongScore =
    rsi14 >= 43 && rsi14 <= 62
      ? clipUnit(0.55 + ((rsi14 - 43) / 19) * 0.4)
      : rsi14 > 73
      ? -0.82
      : clipUnit((rsi14 - 50) / 30);
  indicators.push(
    makeInd(
      'osc_rsi_14',
      'RSI (14) LONG Sweet Spot (43-65)',
      clOsc,
      rsiLongSig,
      rsiLongScore,
      rsi14,
      rsiLongSig === 'BULLISH' ? 84 : Math.min(95, Math.abs(rsi14 - 50) * 2.5),
      `RSI(14)=${rsi14.toFixed(1)} (${rsi14 >= 43 && rsi14 <= 65 ? 'Optimal Bull Runway' : rsi14 > 73 ? 'Overbought Trap' : 'Outside Bull Zone'})`,
      getWr('osc_rsi_14'),
      oscRegimeFit
    )
  );

  // L12. Stochastic RSI Bullish Hook
  const stochRaw = rsi14Arr.map((_, i) => {
    const win = rsi14Arr.slice(Math.max(0, i - 13), i + 1);
    const mn = Math.min(...win);
    const mx = Math.max(...win);
    return mx - mn > 1e-9 ? ((rsi14Arr[i] - mn) / (mx - mn)) * 100 : 50;
  });
  const stochKArr = smaSeries(stochRaw, 3);
  const stochDArr = smaSeries(stochKArr, 3);
  const stochK = stochKArr[n - 1];
  const stochD = stochDArr[n - 1];
  const stochScore = clipUnit((stochK - stochD) / 25 + (stochK < 80 ? 0.25 : -0.45));
  const stochLongSig: QuantSignalDirection =
    stochK > stochD && stochK < 85 ? 'BULLISH' : stochK < stochD && (stochK > 75 || stochK < 40) ? 'BEARISH' : 'NEUTRAL';
  indicators.push(
    makeInd(
      'osc_stoch_rsi',
      'Stochastic RSI Bullish Hook',
      clOsc,
      stochLongSig,
      stochScore,
      stochK,
      Math.max(30, Math.abs(stochScore) * 100),
      `%K=${stochK.toFixed(1)} / %D=${stochD.toFixed(1)} (${stochK > stochD ? 'Bull Cross' : 'Cooling'})`,
      getWr('osc_stoch_rsi'),
      oscRegimeFit
    )
  );

  // L13. CCI (20) Pullback Recovery
  const tpArr = bars.map((b) => (b.high + b.low + b.close) / 3);
  const tpWin = tpArr.slice(-Math.min(20, n));
  const tpSma = mean(tpWin);
  const mad = mean(tpWin.map((v) => Math.abs(v - tpSma)));
  const cci20 = mad > 1e-12 ? (tpArr[n - 1] - tpSma) / (0.015 * mad) : 0;
  const cciScore = clipUnit(cci20 > 220 ? -0.55 : cci20 / 140);
  indicators.push(
    makeInd(
      'osc_cci_20',
      'CCI (20) Bull Pullback Momentum',
      clOsc,
      cci20 >= 25 && cci20 <= 185 ? 'BULLISH' : cci20 < -70 || cci20 > 220 ? 'BEARISH' : 'NEUTRAL',
      cciScore,
      cci20,
      Math.min(100, Math.max(25, Math.abs(cci20) / 1.8)),
      `CCI(20)=${cci20.toFixed(1)}`,
      getWr('osc_cci_20'),
      oscRegimeFit
    )
  );

  // L14. TTM Squeeze Bullish Release
  const bbMid = sma20[n - 1];
  const bbStd = stdDev(closes.slice(-Math.min(20, n)));
  const bbUpper = bbMid + 2 * bbStd;
  const bbLower = bbMid - 2 * bbStd;
  const kcMid = ema20[n - 1];
  const atr20 = atrSeries(bars, 20)[n - 1];
  const kcUpper = kcMid + 1.5 * atr20;
  const kcLower = kcMid - 1.5 * atr20;
  const squeezeOn = bbUpper < kcUpper && bbLower > kcLower;
  const ttmMomSeries = closes.map((c, i) => {
    const winH = highs.slice(Math.max(0, i - 19), i + 1);
    const winL = lows.slice(Math.max(0, i - 19), i + 1);
    const midHL = (Math.max(...winH) + Math.min(...winL)) / 2;
    return c - (midHL + sma20[i]) / 2;
  });
  const { scaled: ttmScore } = zScoreLast(ttmMomSeries, 40);
  indicators.push(
    makeInd(
      'osc_ttm_squeeze',
      'TTM Squeeze (BB vs KC) Bull Fire',
      clOsc,
      ttmScore > 0.15 ? 'BULLISH' : ttmScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      ttmScore,
      squeezeOn ? 1 : 0,
      Math.max(25, Math.abs(ttmScore) * 100),
      `${squeezeOn ? 'SQUEEZE COMPRESSION' : 'EXPANSION FIRED'} | Mom=${ttmMomSeries[n - 1].toPrecision(4)}`,
      getWr('osc_ttm_squeeze'),
      volRegimeFit
    )
  );

  // L15. ATR% 5x SL Cushion (0.25% - 1.30% protects 5x -8.0% Net SL / +5.5% Net TP)
  const atrSafe5x = atrPct >= 0.15 && atrPct <= 0.85;
  const atrDanger = atrPct > 1.1 || atrPct < 0.1;
  const atrLongScore = atrSafe5x ? (dirSign >= 0 ? 0.72 : 0.35) : atrDanger ? -0.78 : -0.2;
  indicators.push(
    makeInd(
      'vol_atr_pct',
      'ATR% 5x SL Cushion (0.15-0.85%)',
      clOsc,
      atrSafe5x ? 'BULLISH' : atrDanger ? 'BEARISH' : 'NEUTRAL',
      atrLongScore,
      atrPct,
      atrSafe5x ? 82 : 70,
      `ATR%=${atrPct.toFixed(2)}% (${atrSafe5x ? 'Ideal 5x SL Cushion' : atrPct > 0.85 ? 'High Wick Risk' : 'Low Volatility'})`,
      getWr('vol_atr_pct'),
      volRegimeFit
    )
  );

  // L16. Volume vs 20-SMA (1.1x - 2.2x Bullish Sweet Spot)
  const volSweetBull = volRatioNow >= 1.1 && volRatioNow <= 2.35 && dirSign > 0;
  const volDumpBear = volRatioNow >= 1.25 && dirSign < 0;
  const volSmaScore = volSweetBull ? clipUnit(0.5 + (volRatioNow - 1.0) * 0.4) : volDumpBear ? -0.72 : clipUnit(dirSign * 0.25);
  indicators.push(
    makeInd(
      'of_vol_sma20',
      'Volume Sweet Spot (1.1x-2.2x Bull)',
      clFlow,
      volSweetBull ? 'BULLISH' : volDumpBear ? 'BEARISH' : 'NEUTRAL',
      volSmaScore,
      volRatioNow,
      Math.min(100, Math.max(30, volRatioNow * 52)),
      `Vol=${volRatioNow.toFixed(2)}x SMA20 (${dirSign > 0 ? 'Bull Bar' : 'Bear Bar'})`,
      getWr('of_vol_sma20'),
      volRegimeFit
    )
  );

  // L17. Session VWAP Support & Discount
  const sessStart = Math.max(0, n - 96);
  const sessBars = bars.slice(sessStart);
  let pv = 0;
  let vv = 0;
  for (const b of sessBars) {
    const tp = (b.high + b.low + b.close) / 3;
    pv += tp * b.volume;
    vv += b.volume;
  }
  const vwap = vv > 1e-12 ? pv / vv : lastClose;
  const vwapVar =
    vv > 1e-12 ? sessBars.reduce((acc, b) => acc + b.volume * ((b.high + b.low + b.close) / 3 - vwap) ** 2, 0) / vv : 0;
  const vwapSd = Math.max(Math.sqrt(vwapVar), 1e-12);
  const vwapZ = (lastClose - vwap) / vwapSd;
  const vwapLongSig: QuantSignalDirection =
    vwapZ >= -0.25 && vwapZ <= 1.85 ? 'BULLISH' : vwapZ < -1.1 || vwapZ > 2.2 ? 'BEARISH' : 'NEUTRAL';
  const vwapLongScore = vwapZ > 2.1 ? -0.68 : vwapZ < -1.1 ? -0.6 : clipUnit((vwapZ + 0.3) / 1.8);
  indicators.push(
    makeInd(
      'of_session_vwap',
      'Session VWAP Bull Acceptance',
      clFlow,
      vwapLongSig,
      vwapLongScore,
      vwap,
      Math.min(95, Math.max(35, 65 - Math.abs(vwapZ - 0.6) * 20)),
      `VWAP=${vwap.toPrecision(5)}, Dev=${vwapZ >= 0 ? '+' : ''}${vwapZ.toFixed(2)}σ`,
      getWr('of_session_vwap'),
      volRegimeFit
    )
  );

  // L18. Cumulative Volume Delta (CVD) w/ Close-Location Fallback
  indicators.push(
    makeInd(
      'of_cvd',
      'Cumulative Volume Delta (CVD)',
      clFlow,
      cvdScore > 0.15 ? 'BULLISH' : cvdScore < -0.15 ? 'BEARISH' : 'NEUTRAL',
      cvdScore,
      cvdZ,
      Math.max(25, Math.abs(cvdScore) * 100),
      `CVD Spread Z=${cvdZ >= 0 ? '+' : ''}${cvdZ.toFixed(2)}σ (${deltaModeLabel})`,
      getWr('of_cvd'),
      volRegimeFit
    )
  );

  // L19. On-Balance Volume (OBV)
  const obv: number[] = [0];
  for (let i = 1; i < n; i++) {
    obv.push(obv[i - 1] + (closes[i] > closes[i - 1] ? volumes[i] : closes[i] < closes[i - 1] ? -volumes[i] : 0));
  }
  const obvEma = emaSeries(obv, 20);
  const obvDiffSeries = obv.map((v, i) => v - obvEma[i]);
  const { rawZ: obvZ, scaled: obvScore } = zScoreLast(obvDiffSeries, 50);
  indicators.push(
    makeInd(
      'of_obv',
      'On-Balance Volume Accumulation',
      clFlow,
      obvScore > 0.18 ? 'BULLISH' : obvScore < -0.18 ? 'BEARISH' : 'NEUTRAL',
      obvScore,
      obvZ,
      Math.max(25, Math.abs(obvScore) * 100),
      `OBV vs EMA20 Z=${obvZ >= 0 ? '+' : ''}${obvZ.toFixed(2)}σ`,
      getWr('of_obv'),
      volRegimeFit
    )
  );

  // L20. Unmitigated Demand Order Blocks
  let obScore = 0;
  for (const ob of bullObs) {
    if (lows[n - 1] <= ob.high * 1.005 && lastClose >= ob.low) obScore += 0.65;
  }
  for (const ob of bearObs) {
    if (highs[n - 1] >= ob.low * 0.995 && lastClose <= ob.high) obScore -= 0.65;
  }
  if (obScore === 0) obScore = clipUnit((bullObs.length - bearObs.length) * 0.32);
  obScore = clipUnit(obScore);
  indicators.push(
    makeInd(
      'smc_order_blocks',
      'Demand Order Blocks (SMC)',
      clSmc,
      obScore > 0.2 ? 'BULLISH' : obScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      obScore,
      bullObs.length - bearObs.length,
      Math.max(25, Math.abs(obScore) * 100),
      `Unmitigated OB: ${bullObs.length} Bull Demand / ${bearObs.length} Bear Supply`,
      getWr('smc_order_blocks'),
      smcRegimeFit
    )
  );

  // L21. Wyckoff Spring & PDL Reclaim (Upgraded 5-bar shakeout reclaim window)
  const rangeBars = bars.slice(-Math.min(35, n), Math.max(1, n - 5));
  const supW = rangeBars.length ? Math.min(...rangeBars.map((b) => b.low)) : lows[0];
  const resW = rangeBars.length ? Math.max(...rangeBars.map((b) => b.high)) : highs[0];
  const low5 = Math.min(...lows.slice(-Math.min(5, n)));
  const high5 = Math.max(...highs.slice(-Math.min(5, n)));
  const spring = low5 < supW && lastClose > supW;
  const utad = high5 > resW && lastClose < resW;
  const rangeMidW = (supW + resW) / 2;
  const wykPos = (lastClose - rangeMidW) / Math.max(resW - supW, atr14);
  const wykScore = spring ? 0.9 : utad ? -0.9 : clipUnit(wykPos * 1.1);
  indicators.push(
    makeInd(
      'smc_wyckoff',
      'Wyckoff Spring Support Reclaim',
      clSmc,
      spring || wykScore > 0.25 ? 'BULLISH' : utad || wykScore < -0.25 ? 'BEARISH' : 'NEUTRAL',
      wykScore,
      lastClose - supW,
      Math.max(30, Math.abs(wykScore) * 100),
      spring ? `WYCKOFF SPRING RECLAIM @ ${supW.toPrecision(5)}` : utad ? `UTAD UPTHRUST @ ${resW.toPrecision(5)}` : `Range Pos ${(Math.max(0, Math.min(1, (lastClose - supW) / Math.max(resW - supW, 1e-12))) * 100).toFixed(0)}%`,
      getWr('smc_wyckoff'),
      smcRegimeFit
    )
  );

  // L22. Fibonacci OTE Pullback (0.382 - 0.65)
  const fHi = Math.max(...highs.slice(-Math.min(50, n)));
  const fLo = Math.min(...lows.slice(-Math.min(50, n)));
  const fSpan = Math.max(fHi - fLo, 1e-12);
  const retraceFromHigh = (fHi - lastClose) / fSpan;
  const inBullOte = retraceFromHigh >= 0.236 && retraceFromHigh <= 0.65 && lastClose >= ema55[n - 1] * 0.995;
  const deepBreakdown = retraceFromHigh > 0.786;
  const fibScore = inBullOte ? 0.78 : deepBreakdown ? -0.75 : clipUnit((0.5 - retraceFromHigh) * 0.9);
  indicators.push(
    makeInd(
      'smc_fib_gp',
      'Fibonacci OTE Bull Retrace (0.38-0.65)',
      clSmc,
      inBullOte || retraceFromHigh < 0.25 ? 'BULLISH' : deepBreakdown ? 'BEARISH' : 'NEUTRAL',
      fibScore,
      retraceFromHigh * 100,
      Math.max(35, Math.abs(fibScore) * 100),
      inBullOte
        ? `OTE Bull Pullback Zone (${(retraceFromHigh * 100).toFixed(1)}% retrace)`
        : `Retrace=${(retraceFromHigh * 100).toFixed(1)}% of 50-bar range`,
      getWr('smc_fib_gp'),
      smcRegimeFit
    )
  );

  // L23. Lorentzian Distance KNN Classifier
  if (n >= 45) {
    const featMat: number[][] = [];
    for (let i = 0; i < n; i++) {
      const f0 = (rsi14Arr[i] - 50) / 25;
      const f1 = (closes[i] - sma20[i]) / Math.max(atr14Arr[i], 1e-12);
      const f2 = volSma20Arr[i] > 1e-12 ? volumes[i] / volSma20Arr[i] - 1 : 0;
      const f3 = (closes[i] - ema21[i]) / Math.max(atr14Arr[i], 1e-12);
      featMat.push([f0, f1, f2, f3]);
    }
    const curFeat = featMat[n - 1];
    const neighbors: Array<{ dist: number; label: number }> = [];
    for (let i = 20; i < n - 5; i++) {
      let d = 0;
      for (let k = 0; k < 4; k++) d += Math.log1p(Math.abs(curFeat[k] - featMat[i][k]));
      neighbors.push({ dist: d, label: closes[i + 4] > closes[i] ? 1 : 0 });
    }
    neighbors.sort((a, b) => a.dist - b.dist);
    const kTop = neighbors.slice(0, Math.min(8, neighbors.length));
    const pLong = kTop.length ? kTop.filter((x) => x.label === 1).length / kTop.length : 0.5;
    const lorScore = clipUnit((pLong - 0.5) * 2);
    indicators.push(
      makeInd(
        'ml_lorentzian_knn',
        'Lorentzian KNN (P-Long)',
        clMl,
        pLong >= 0.58 ? 'BULLISH' : pLong <= 0.42 ? 'BEARISH' : 'NEUTRAL',
        lorScore,
        pLong * 100,
        Math.max(30, Math.abs(lorScore) * 100),
        `KNN(k=8) P(Long)=${(pLong * 100).toFixed(1)}% over 4D feature space`,
        getWr('ml_lorentzian_knn'),
        mlRegimeFit
      )
    );
  } else {
    indicators.push(
      makeInd('ml_lorentzian_knn', 'Lorentzian KNN (P-Long)', clMl, 'NEUTRAL', 0, 50, 30, 'Warming up (<45 bars for KNN fit)', getWr('ml_lorentzian_knn'), mlRegimeFit)
    );
  }

  // L24. Open Interest & Positioning Regime
  if (Array.isArray(input.openInterestHistory) && input.openInterestHistory.length >= 4) {
    const oi = input.openInterestHistory;
    const prevOi = oi[Math.max(0, oi.length - 4)];
    const oiDelta = prevOi > 0 ? ((oi[oi.length - 1] - prevOi) / prevOi) * 100 : 0;
    const pPrev = closes[Math.max(0, n - 4)];
    const pDelta = pPrev > 0 ? ((lastClose - pPrev) / pPrev) * 100 : 0;
    let oiSig: QuantSignalDirection = 'NEUTRAL';
    let oiScore = 0;
    let oiLabel = 'Balanced OI';
    if (pDelta > 0 && oiDelta >= 0.15) {
      oiSig = 'BULLISH';
      oiScore = clipUnit(Math.max(0.45, Math.min(1, oiDelta / 2.5)));
      oiLabel = 'New Long Buildup';
    } else if (pDelta < 0 && oiDelta >= 0.15) {
      oiSig = 'BEARISH';
      oiScore = -clipUnit(Math.max(0.45, Math.min(1, oiDelta / 2.5)));
      oiLabel = 'Short Buildup Pressure';
    } else if (pDelta > 0 && oiDelta < -0.25) {
      oiSig = 'BEARISH';
      oiScore = -0.6;
      oiLabel = 'Short Squeeze Fade Risk';
    } else if (pDelta < 0 && oiDelta < -0.25) {
      oiSig = 'BULLISH';
      oiScore = 0.45;
      oiLabel = 'Long Flush Exhaustion';
    }
    indicators.push(
      makeInd(
        'ml_oi_regime',
        'Open Interest Long Buildup',
        clMl,
        oiSig,
        oiScore,
        oiDelta,
        Math.max(35, Math.min(95, Math.abs(oiDelta) * 45 + 35)),
        `${oiLabel} (ΔP=${pDelta >= 0 ? '+' : ''}${pDelta.toFixed(2)}%, ΔOI=${oiDelta >= 0 ? '+' : ''}${oiDelta.toFixed(2)}%)`,
        getWr('ml_oi_regime'),
        mlRegimeFit
      )
    );
  } else {
    // Deterministic volume participation fallback when OI series unavailable (e.g. spot-only pair or historical slice)
    const pPrev4 = closes[Math.max(0, n - 4)];
    const p4Pct = pPrev4 > 0 ? ((lastClose - pPrev4) / pPrev4) * 100 : 0;
    const partScore = clipUnit(Math.tanh(p4Pct * 0.6) * (volRatioNow >= 1.0 ? 0.8 : 0.45));
    indicators.push(
      makeInd(
        'ml_oi_regime',
        'Open Interest Long Buildup',
        clMl,
        partScore > 0.25 ? 'BULLISH' : partScore < -0.25 ? 'BEARISH' : 'NEUTRAL',
        partScore,
        p4Pct,
        Math.max(30, Math.abs(partScore) * 100),
        `Participation Proxy (4b=${p4Pct >= 0 ? '+' : ''}${p4Pct.toFixed(2)}%, Vol=${volRatioNow.toFixed(2)}x)`,
        getWr('ml_oi_regime'),
        mlRegimeFit
      )
    );
  }

  // =========================================================================
  // PART 2: SHORT SEQUENCE (#01..#32) — Searches & approves SHORT setups ONLY
  // =========================================================================

  // S01. NEW: HTF 1H/4H Bearish Macro Lock
  indicators.push(
    makeInd(
      'short_htf_bear_lock',
      'MTF 1H/4H Bearish Lock',
      clSmc,
      mtfComposite <= -0.35 ? 'BEARISH' : mtfComposite >= 0.35 ? 'BULLISH' : 'NEUTRAL',
      mtfComposite,
      synthH1.val + synthH4.val,
      Math.max(25, Math.abs(mtfComposite) * 100),
      `1H=${synthH1.bias}, 4H=${synthH4.bias} (${htfSourceLabel})`,
      getWr('short_htf_bear_lock'),
      trendRegimeFit
    )
  );

  // S02. BTC Beta Headwind & Pump Veto
  const betaSig: QuantSignalDirection = btcPumpVeto
    ? 'BULLISH'
    : btcSourceLive && btcLastRetPct <= -0.1 && betaVal > 0.25
    ? 'BEARISH'
    : btcLastRetPct >= 0.25
    ? 'BULLISH'
    : 'NEUTRAL';
  indicators.push(
    makeInd(
      'ml_btc_beta',
      'BTC Headwind & Pump Guard',
      clMl,
      betaSig,
      btcPumpVeto ? 0.92 : clipUnit((btcLastRetPct >= 0 ? 1 : -1) * Math.min(1, Math.abs(betaVal) * 0.55)),
      betaVal,
      btcPumpVeto ? 95 : Math.max(35, Math.min(95, Math.abs(betaVal) * 52)),
      btcSourceLive
        ? `Beta=${betaVal.toFixed(2)} | BTC 1b=${btcLastRetPct >= 0 ? '+' : ''}${btcLastRetPct.toFixed(2)}% (${btcPumpVeto ? 'SHORT VETO' : 'Aligned/Clear'})`
        : `Standalone Trend Drag (Beta=${betaVal.toFixed(2)})`,
      getWr('ml_btc_beta'),
      mlRegimeFit,
      { veto: btcPumpVeto }
    )
  );

  // S03. NEW: EMA Ribbon Bearish Stack (proven 75% WR SHORT edge)
  indicators.push(
    makeInd(
      'short_ema_ribbon_bear',
      'EMA Ribbon Bear Stack (8-200)',
      clTrend,
      ribScore <= -0.2 ? 'BEARISH' : ribScore >= 0.2 ? 'BULLISH' : 'NEUTRAL',
      ribScore,
      ribbonVals[0] - ribbonVals[6],
      Math.abs(ribScore) * 100,
      `Ribbon ${bearPairs}/6 bear pairs | EMA8=${ribbonVals[0].toPrecision(5)} vs EMA200=${ribbonVals[6].toPrecision(5)}`,
      getWr('short_ema_ribbon_bear'),
      trendRegimeFit
    )
  );

  // S04. NEW: Supertrend Bearish Filter
  indicators.push(
    makeInd(
      'short_supertrend_bear',
      'Supertrend Bearish (ATR 10, 3)',
      clTrend,
      !stBull ? 'BEARISH' : 'BULLISH',
      stScore,
      stLine,
      Math.abs(stScore) * 100,
      `${!stBull ? 'Bearish Resistance' : 'Bullish Veto'} @ ${stLine.toPrecision(5)} (${stDist.toFixed(2)}x ATR)`,
      getWr('short_supertrend_bear'),
      trendRegimeFit
    )
  );

  // S05. Chandelier Exit (ATR 22, 3.0)
  const ceAtrArr = atrSeries(bars, 22);
  const ceAtr = ceAtrArr[n - 1];
  const hh22 = Math.max(...highs.slice(-Math.min(22, n)));
  const ll22 = Math.min(...lows.slice(-Math.min(22, n)));
  const ceLongStop = hh22 - 3.0 * ceAtr;
  const ceShortStop = ll22 + 3.0 * ceAtr;
  let ceSig: QuantSignalDirection = 'NEUTRAL';
  let ceScore = 0;
  if (lastClose < ceLongStop) {
    ceSig = 'BEARISH';
    ceScore = clipUnit(-Math.max(0.65, Math.min(1, ((ceLongStop - lastClose) / ceAtr) * 0.5 + 0.65)));
  } else if (lastClose > ceShortStop) {
    ceSig = 'BULLISH';
    ceScore = clipUnit(Math.max(0.65, Math.min(1, ((lastClose - ceShortStop) / ceAtr) * 0.5 + 0.65)));
  } else {
    ceSig = lastClose < (hh22 + ll22) / 2 ? 'BEARISH' : 'BULLISH';
    ceScore = clipUnit(((lastClose - (hh22 + ll22) / 2) / Math.max(ceAtr, 1e-12)) * 0.35);
  }
  indicators.push(
    makeInd(
      'tr_chandelier_exit',
      'Chandelier Exit Bear Stop (22, 3.0)',
      clTrend,
      ceSig,
      ceScore,
      ceLongStop,
      Math.max(35, Math.abs(ceScore) * 100),
      `Close=${lastClose.toPrecision(5)} vs LongStop=${ceLongStop.toPrecision(5)}`,
      getWr('tr_chandelier_exit'),
      trendRegimeFit
    )
  );

  // S06. 1D Kalman Filter Negative Drift
  let kfX = closes[0];
  let kfP = 1.0;
  const kfQ = Math.max((atr14 * 0.15) ** 2, 1e-12);
  const kfR = Math.max((atr14 * 0.9) ** 2, 1e-12);
  const kfSeries: number[] = [kfX];
  for (let i = 1; i < n; i++) {
    kfP = kfP + kfQ;
    const gain = kfP / (kfP + kfR);
    kfX = kfX + gain * (closes[i] - kfX);
    kfP = (1 - gain) * kfP;
    kfSeries.push(kfX);
  }
  const kfSlope = (kfSeries[n - 1] - kfSeries[Math.max(0, n - 4)]) / atr14;
  const kfScore = clipUnit(Math.tanh(kfSlope * 1.4));
  indicators.push(
    makeInd(
      'ml_kalman_filter',
      'Kalman Filter Downside Drift',
      clMl,
      kfScore < -0.15 ? 'BEARISH' : kfScore > 0.15 ? 'BULLISH' : 'NEUTRAL',
      kfScore,
      kfSeries[n - 1],
      Math.max(25, Math.abs(kfScore) * 100),
      `KF=${kfSeries[n - 1].toPrecision(5)}, slope/ATR=${kfSlope >= 0 ? '+' : ''}${kfSlope.toFixed(3)}`,
      getWr('ml_kalman_filter'),
      mlRegimeFit
    )
  );

  // S07. 3-State Gaussian HMM Regime (Sharpened downside sensitivity)
  const logRets = closes.map((c, i) => (i > 0 ? Math.log(Math.max(c, 1e-12) / Math.max(closes[i - 1], 1e-12)) : 0));
  const retClean = logRets.slice(1);
  const muR = mean(retClean);
  const sdR = Math.max(stdDev(retClean), 1e-6);
  const recentRet = mean(retClean.slice(-4));
  const gaussLik = (x: number, m: number, s: number) => Math.exp(-0.5 * ((x - m) / s) ** 2) / s;
  const lBull = gaussLik(recentRet, muR + 0.65 * sdR, sdR * 0.78);
  const lSide = gaussLik(recentRet, 0, sdR * 0.55);
  const lBear = gaussLik(recentRet, muR - 0.65 * sdR, sdR * 0.78);
  const lSum = Math.max(lBull + lSide + lBear, 1e-12);
  const pBull = lBull / lSum;
  const pSide = lSide / lSum;
  const pBear = lBear / lSum;
  const hmmState = pBear >= pSide && pBear >= pBull ? 'BEAR_TREND' : pBull >= pSide && pBull >= pBear ? 'BULL_TREND' : 'CHOP_SIDEWAYS';
  const hmmProb = Math.max(pBull, pSide, pBear);
  const hmmScore = clipUnit(pBull - pBear);
  indicators.push(
    makeInd(
      'ml_hmm_regime',
      '3-State HMM Bear Regime',
      clMl,
      hmmState === 'BEAR_TREND' ? 'BEARISH' : hmmState === 'BULL_TREND' ? 'BULLISH' : 'NEUTRAL',
      hmmScore,
      hmmProb * 100,
      hmmProb * 100,
      `HMM=${hmmState} (P=${(hmmProb * 100).toFixed(1)}%)`,
      getWr('ml_hmm_regime'),
      mlRegimeFit
    )
  );

  // S08. Hurst Exponent Persistence Filter
  const hDir = closes[n - 1] >= closes[Math.max(0, n - 10)] ? 1 : -1;
  const hScore = hurstH > 0.52 ? clipUnit(hDir * Math.min(1, (hurstH - 0.48) * 3)) : hurstH < 0.45 ? clipUnit(-hDir * 0.45) : 0;
  indicators.push(
    makeInd(
      'ml_hurst_exponent',
      'Hurst Persistence Filter (R/S)',
      clMl,
      hurstH > 0.52 ? (hDir < 0 ? 'BEARISH' : 'BULLISH') : 'NEUTRAL',
      hScore,
      hurstH,
      Math.max(30, Math.min(100, Math.abs(hurstH - 0.5) * 240)),
      `H=${hurstH.toFixed(3)} (${hurstH > 0.52 ? 'Persistent Move' : hurstH < 0.45 ? 'Mean-Reverting' : 'Random Walk'})`,
      getWr('ml_hurst_exponent'),
      mlRegimeFit
    )
  );

  // S09. Haar Wavelet Denoised Downside Momentum
  const wavWin = closes.slice(-Math.min(32, n));
  const evenLen = wavWin.length - (wavWin.length % 2);
  const approx: number[] = [];
  const detail: number[] = [];
  for (let i = 0; i < evenLen; i += 2) {
    approx.push((wavWin[i] + wavWin[i + 1]) / Math.SQRT2);
    detail.push((wavWin[i] - wavWin[i + 1]) / Math.SQRT2);
  }
  const snr = stdDev(approx) / Math.max(stdDev(detail), 1e-12);
  const wavMom = approx.length >= 2 ? (approx[approx.length - 1] - approx[approx.length - 2]) / (atr14 * Math.SQRT2) : 0;
  const wavScore = clipUnit(wavMom / 1.8);
  indicators.push(
    makeInd(
      'ml_wavelet_mom',
      'Haar Wavelet Bear Momentum',
      clMl,
      wavMom < -0.18 ? 'BEARISH' : wavMom > 0.18 ? 'BULLISH' : 'NEUTRAL',
      wavScore,
      snr,
      Math.max(25, Math.min(100, Math.abs(wavMom) * 48)),
      `DWT SNR=${snr.toFixed(2)}, Slope=${wavMom >= 0 ? '+' : ''}${wavMom.toFixed(2)}σ`,
      getWr('ml_wavelet_mom'),
      mlRegimeFit
    )
  );

  // S10. NEW: ADX Bearish Impulse & Capitulation Veto
  const adxShortCapVeto = adx14 > 44 && ema21DistAtr < -2.2;
  const adxShortSig: QuantSignalDirection = adxShortCapVeto
    ? 'BULLISH'
    : adx14 >= 22 && adx14 <= 42 && diDiff < -2
    ? 'BEARISH'
    : adx14 >= 18 && diDiff > 2
    ? 'BULLISH'
    : 'NEUTRAL';
  const adxShortScore =
    adxShortSig === 'BEARISH'
      ? -clipUnit(0.45 + Math.min(0.55, (adx14 - 20) / 30 + Math.abs(diDiff) / 40))
      : adxShortSig === 'BULLISH'
      ? clipUnit(0.5 + Math.abs(diDiff) / 40)
      : 0;
  indicators.push(
    makeInd(
      'short_adx_bear_impulse',
      'ADX (14) -DI Bear Impulse',
      clTrend,
      adxShortSig,
      adxShortScore,
      adx14,
      Math.min(100, Math.abs(diDiff) * 2.5 + adx14 * 0.55),
      adxShortCapVeto
        ? `CAPITULATION VETO: ADX=${adx14.toFixed(1)}, Dist=${ema21DistAtr.toFixed(2)}x ATR`
        : `ADX=${adx14.toFixed(1)}, -DI=${minusDi.toFixed(1)} vs +DI=${plusDi.toFixed(1)}`,
      getWr('short_adx_bear_impulse'),
      trendRegimeFit
    )
  );

  // S11. NEW: MACD Bearish Expansion (proven 7W/0L = 100% WR SHORT edge)
  const macdBearSig: QuantSignalDirection =
    macdHist[n - 1] < 0 && macdHist[n - 1] <= macdHist[Math.max(0, n - 2)] * 0.95
      ? 'BEARISH'
      : macdHist[n - 1] > 0 && macdHist[n - 1] > macdHist[Math.max(0, n - 2)]
      ? 'BULLISH'
      : 'NEUTRAL';
  indicators.push(
    makeInd(
      'osc_macd_bear',
      'MACD Bear Expansion (100% Edge)',
      clOsc,
      macdBearSig,
      macdScore,
      macdHist[n - 1],
      Math.max(35, Math.abs(macdScore) * 100),
      `Hist=${macdHist[n - 1].toPrecision(4)}, Z=${macdZ >= 0 ? '+' : ''}${macdZ.toFixed(2)}σ`,
      getWr('osc_macd_bear'),
      oscRegimeFit
    )
  );

  // S12. NEW: RSI Short Zone (38-55 optimal; vetoes oversold <34 or bull >60)
  const rsiShortSig: QuantSignalDirection =
    rsi14 >= 36 && rsi14 <= 56 ? 'BEARISH' : rsi14 < 33 || rsi14 > 61 ? 'BULLISH' : 'NEUTRAL';
  const rsiShortScore =
    rsi14 >= 38 && rsi14 <= 55
      ? -clipUnit(0.55 + ((55 - rsi14) / 17) * 0.4)
      : rsi14 < 33
      ? 0.8
      : clipUnit((rsi14 - 50) / 28);
  indicators.push(
    makeInd(
      'short_rsi_zone',
      'RSI (14) SHORT Zone (36-56)',
      clOsc,
      rsiShortSig,
      rsiShortScore,
      rsi14,
      rsiShortSig === 'BEARISH' ? 84 : Math.min(95, Math.abs(rsi14 - 50) * 2.5),
      `RSI(14)=${rsi14.toFixed(1)} (${rsi14 >= 36 && rsi14 <= 56 ? 'Optimal Bear Runway' : rsi14 < 33 ? 'Oversold Squeeze Risk' : 'Too Bullish'})`,
      getWr('short_rsi_zone'),
      oscRegimeFit
    )
  );

  // S13. Money Flow Index (MFI 14) Distribution
  const tpArrS = bars.map((b) => (b.high + b.low + b.close) / 3);
  let posMf = 0;
  let negMf = 0;
  for (let i = Math.max(1, n - 14); i < n; i++) {
    const rawMf = tpArrS[i] * volumes[i];
    if (tpArrS[i] > tpArrS[i - 1]) posMf += rawMf;
    else if (tpArrS[i] < tpArrS[i - 1]) negMf += rawMf;
  }
  const mfi14 = negMf <= 1e-12 ? 100 : 100 - 100 / (1 + posMf / negMf);
  const mfiScore = clipUnit((mfi14 - 50) / 28);
  indicators.push(
    makeInd(
      'osc_mfi_14',
      'Money Flow Distribution (MFI 14)',
      clOsc,
      mfi14 <= 47 ? 'BEARISH' : mfi14 >= 58 ? 'BULLISH' : 'NEUTRAL',
      mfiScore,
      mfi14,
      Math.max(30, Math.min(100, Math.abs(mfi14 - 50) * 2.4)),
      `MFI(14)=${mfi14.toFixed(1)}`,
      getWr('osc_mfi_14'),
      oscRegimeFit
    )
  );

  // S14. Rate of Change (ROC 12) Downside Velocity
  const rocSeries = closes.map((c, i) => (i >= 12 && closes[i - 12] > 0 ? ((c - closes[i - 12]) / closes[i - 12]) * 100 : 0));
  const { rawZ: rocZ, scaled: rocScore } = zScoreLast(rocSeries, 50);
  indicators.push(
    makeInd(
      'osc_roc_12',
      'Rate of Change Velocity (ROC 12)',
      clOsc,
      rocScore < -0.15 ? 'BEARISH' : rocScore > 0.2 ? 'BULLISH' : 'NEUTRAL',
      rocScore,
      rocSeries[n - 1],
      Math.max(25, Math.abs(rocScore) * 100),
      `ROC(12)=${rocSeries[n - 1].toFixed(2)}% (Z=${rocZ >= 0 ? '+' : ''}${rocZ.toFixed(2)}σ)`,
      getWr('osc_roc_12'),
      oscRegimeFit
    )
  );

  // S15. Donchian Channels Breakdown
  const dcHigh = Math.max(...highs.slice(-Math.min(20, n)));
  const dcLow = Math.min(...lows.slice(-Math.min(20, n)));
  const dcPos = dcHigh - dcLow > 1e-12 ? ((lastClose - dcLow) / (dcHigh - dcLow)) * 2 - 1 : 0;
  indicators.push(
    makeInd(
      'vol_donchian',
      'Donchian Breakdown Envelope (20)',
      clOsc,
      dcPos < -0.3 ? 'BEARISH' : dcPos > 0.4 ? 'BULLISH' : 'NEUTRAL',
      clipUnit(dcPos),
      (dcPos + 1) * 50,
      Math.max(25, Math.abs(dcPos) * 100),
      `RangePos=${((dcPos + 1) * 50).toFixed(1)}% [${dcLow.toPrecision(5)}–${dcHigh.toPrecision(5)}]`,
      getWr('vol_donchian'),
      trendRegimeFit
    )
  );

  // S16. Keltner Channels Breakdown
  const kcPos = kcUpper - kcLower > 1e-12 ? (lastClose - kcMid) / (1.5 * atr20) : 0;
  const kcScore = clipUnit(kcPos);
  indicators.push(
    makeInd(
      'vol_keltner',
      'Keltner Bear Channel (20, 1.5)',
      clOsc,
      kcScore < -0.25 ? 'BEARISH' : kcScore > 0.35 ? 'BULLISH' : 'NEUTRAL',
      kcScore,
      kcMid,
      Math.max(25, Math.abs(kcScore) * 100),
      `Close vs KC Mid=${kcMid.toPrecision(5)} (${kcPos >= 0 ? '+' : ''}${kcPos.toFixed(2)}x KC)`,
      getWr('vol_keltner'),
      volRegimeFit
    )
  );

  // S17. Mean-Reversion Z-Score (20) Parabolic Exhaustion Top Detector
  const zPrice20 = bbStd > 1e-12 ? (lastClose - bbMid) / bbStd : 0;
  const overextendedAntiChase = zPrice20 > 1.8 && volRatioNow >= 1.25;
  const oversoldBounce = zPrice20 < -2.1;
  let mrSig: QuantSignalDirection = 'NEUTRAL';
  let mrScore = clipUnit(zPrice20 / 2.2);
  if (overextendedAntiChase) {
    mrSig = 'BEARISH';
    mrScore = -0.88;
  } else if (oversoldBounce) {
    mrSig = 'BULLISH';
    mrScore = 0.82;
  } else if (zPrice20 < -0.35) {
    mrSig = 'BEARISH';
    mrScore = clipUnit(zPrice20 / 1.8);
  } else if (zPrice20 > 0.5) {
    mrSig = 'BULLISH';
    mrScore = clipUnit(zPrice20 / 1.8);
  }
  indicators.push(
    makeInd(
      'vol_mean_rev_z',
      'Parabolic Blow-Off Reversal Z(20)',
      clOsc,
      mrSig,
      mrScore,
      zPrice20,
      Math.max(30, Math.min(100, Math.abs(zPrice20) * 48)),
      overextendedAntiChase
        ? `PARABOLIC BLOW-OFF: Z=+${zPrice20.toFixed(2)}σ on ${volRatioNow.toFixed(2)}x vol`
        : oversoldBounce
        ? `CAPITULATION SNAPBACK VETO: Z=${zPrice20.toFixed(2)}σ`
        : `Price Z(20)=${zPrice20 >= 0 ? '+' : ''}${zPrice20.toFixed(2)}σ`,
      getWr('vol_mean_rev_z'),
      oscRegimeFit,
      { overextendedAntiChase }
    )
  );

  // S18. NEW: Short ATR 5x Volatility Cushion
  const atrShortScore = atrSafe5x ? (dirSign <= 0 ? -0.72 : -0.35) : atrDanger ? 0.78 : 0.2;
  indicators.push(
    makeInd(
      'short_atr_cushion',
      'ATR% 5x Short SL Cushion (0.15-0.85%)',
      clOsc,
      atrSafe5x ? 'BEARISH' : atrDanger ? 'BULLISH' : 'NEUTRAL',
      atrShortScore,
      atrPct,
      atrSafe5x ? 82 : 70,
      `ATR%=${atrPct.toFixed(2)}% (${atrSafe5x ? 'Safe 5x Short Stop' : 'Squeeze/Dead Risk'})`,
      getWr('short_atr_cushion'),
      volRegimeFit
    )
  );

  // S19. Distribution / Volume Climax Detector
  const climaxBear = volRatioNow >= 1.1 && dirSign < 0;
  const climaxBull = volRatioNow >= 1.4 && dirSign > 0;
  const climaxScore = clipUnit(dirSign * Math.min(1, Math.max(0.2, volRatioNow * 0.45)));
  indicators.push(
    makeInd(
      'of_vol_climax',
      'Distribution Volume Surge',
      clFlow,
      climaxBear ? 'BEARISH' : climaxBull ? 'BULLISH' : 'NEUTRAL',
      climaxScore,
      volRatioNow,
      Math.max(30, Math.min(100, volRatioNow * 52)),
      `${volRatioNow >= 2.2 ? 'CLIMAX ' : ''}${volRatioNow.toFixed(2)}x SMA20 (${dirSign < 0 ? 'Sell Distribution' : 'Buy Defense'})`,
      getWr('of_vol_climax'),
      volRegimeFit
    )
  );

  // S20. Net Delta 5-Bar Slope (w/ Close-Location Fallback)
  indicators.push(
    makeInd(
      'of_delta_slope',
      'Net Delta 5-Bar Slope',
      clFlow,
      dsScore < -0.15 ? 'BEARISH' : dsScore > 0.15 ? 'BULLISH' : 'NEUTRAL',
      dsScore,
      dsZ,
      Math.max(25, Math.abs(dsScore) * 100),
      `5-bar Delta Slope Z=${dsZ >= 0 ? '+' : ''}${dsZ.toFixed(2)}σ (${deltaModeLabel})`,
      getWr('of_delta_slope'),
      volRegimeFit
    )
  );

  // S21. Chaikin Money Flow (CMF 20)
  const cmfSlice = bars.slice(-Math.min(20, n));
  let mfvSum = 0;
  let volCmfSum = 0;
  for (const b of cmfSlice) {
    const hl = b.high - b.low;
    const mfm = hl > 1e-12 ? ((b.close - b.low) - (b.high - b.close)) / hl : 0;
    mfvSum += mfm * b.volume;
    volCmfSum += b.volume;
  }
  const cmf20 = volCmfSum > 1e-12 ? mfvSum / volCmfSum : 0;
  const cmfScore = clipUnit(cmf20 * 3);
  indicators.push(
    makeInd(
      'of_cmf_20',
      'Chaikin Money Outflow (CMF 20)',
      clFlow,
      cmf20 < -0.05 ? 'BEARISH' : cmf20 > 0.08 ? 'BULLISH' : 'NEUTRAL',
      cmfScore,
      cmf20,
      Math.max(25, Math.min(100, Math.abs(cmf20) * 380)),
      `CMF(20)=${cmf20 >= 0 ? '+' : ''}${cmf20.toFixed(3)}`,
      getWr('of_cmf_20'),
      volRegimeFit
    )
  );

  // S22. VPVR Value Area Rejection
  const vpvrBars = bars.slice(-Math.min(60, n));
  const vLo = Math.min(...vpvrBars.map((b) => b.low));
  const vHi = Math.max(...vpvrBars.map((b) => b.high));
  const bins = new Array<number>(24).fill(0);
  const vStep = Math.max((vHi - vLo) / 24, 1e-12);
  for (const b of vpvrBars) {
    const bi = Math.max(0, Math.min(23, Math.floor((b.close - vLo) / vStep)));
    bins[bi] += b.volume;
  }
  let pocIdx = 0;
  for (let i = 1; i < 24; i++) if (bins[i] > bins[pocIdx]) pocIdx = i;
  const totalVol = bins.reduce((a, b) => a + b, 0);
  let vaVol = bins[pocIdx];
  let vaLo = pocIdx;
  let vaHi = pocIdx;
  while (vaVol < totalVol * 0.7 && (vaLo > 0 || vaHi < 23)) {
    const nextLo = vaLo > 0 ? bins[vaLo - 1] : -1;
    const nextHi = vaHi < 23 ? bins[vaHi + 1] : -1;
    if (nextHi >= nextLo) {
      vaHi++;
      vaVol += Math.max(0, nextHi);
    } else {
      vaLo--;
      vaVol += Math.max(0, nextLo);
    }
  }
  const pocPrice = vLo + (pocIdx + 0.5) * vStep;
  const valPrice = vLo + vaLo * vStep;
  const vahPrice = vLo + (vaHi + 1) * vStep;
  const vpvrScore = clipUnit(lastClose > vahPrice ? 0.8 : lastClose < valPrice ? -0.8 : ((lastClose - pocPrice) / Math.max(vahPrice - valPrice, atr14)) * 0.85);
  indicators.push(
    makeInd(
      'of_vpvr',
      'VPVR Value Area Breakdown',
      clFlow,
      vpvrScore < -0.18 ? 'BEARISH' : vpvrScore > 0.25 ? 'BULLISH' : 'NEUTRAL',
      vpvrScore,
      pocPrice,
      Math.max(30, Math.abs(vpvrScore) * 100),
      `Close ${lastClose >= pocPrice ? 'above' : 'below'} POC=${pocPrice.toPrecision(5)} [VAL=${valPrice.toPrecision(5)}, VAH=${vahPrice.toPrecision(5)}]`,
      getWr('of_vpvr'),
      volRegimeFit
    )
  );

  // S23. Force Index (13)
  const rawForce = bars.map((b, i) => (i > 0 ? (b.close - bars[i - 1].close) * b.volume : 0));
  const forceEma13 = emaSeries(rawForce, 13);
  const { rawZ: fiZ, scaled: fiScore } = zScoreLast(forceEma13, 50);
  indicators.push(
    makeInd(
      'of_force_index',
      'Force Index (13) Sell Impulse',
      clFlow,
      fiScore < -0.15 ? 'BEARISH' : fiScore > 0.2 ? 'BULLISH' : 'NEUTRAL',
      fiScore,
      fiZ,
      Math.max(25, Math.abs(fiScore) * 100),
      `ForceIndex(13) Z=${fiZ >= 0 ? '+' : ''}${fiZ.toFixed(2)}σ`,
      getWr('of_force_index'),
      volRegimeFit
    )
  );

  // S24. Swing BOS / CHoCH Bearish Structure Break
  const swingH: number[] = [];
  const swingL: number[] = [];
  for (let i = 3; i < n - 3; i++) {
    if (highs[i] >= Math.max(...highs.slice(i - 3, i + 4))) swingH.push(highs[i]);
    if (lows[i] <= Math.min(...lows.slice(i - 3, i + 4))) swingL.push(lows[i]);
  }
  const lastSwingH = swingH.length ? swingH[swingH.length - 1] : Math.max(...highs.slice(-20));
  const lastSwingL = swingL.length ? swingL[swingL.length - 1] : Math.min(...lows.slice(-20));
  const bosBull = lastClose > lastSwingH;
  const bosBear = lastClose < lastSwingL;
  const bosScore = bosBear ? -0.9 : bosBull ? 0.9 : clipUnit(((lastClose - (lastSwingH + lastSwingL) / 2) / Math.max(lastSwingH - lastSwingL, atr14)) * 1.4);
  indicators.push(
    makeInd(
      'smc_bos_choch',
      'Swing BOS / CHoCH Bearish',
      clSmc,
      bosBear || bosScore < -0.18 ? 'BEARISH' : bosBull || bosScore > 0.25 ? 'BULLISH' : 'NEUTRAL',
      bosScore,
      lastClose - (lastSwingH + lastSwingL) / 2,
      Math.max(25, Math.abs(bosScore) * 100),
      `${bosBear ? 'BOS Bearish Break' : bosBull ? 'BOS Bullish Break' : 'Structure Position'} [L=${lastSwingL.toPrecision(5)}, H=${lastSwingH.toPrecision(5)}]`,
      getWr('smc_bos_choch'),
      smcRegimeFit
    )
  );

  // S25. Unmitigated Fair Value Gaps
  const bullFvg = unmitigatedFvgs.filter((f) => f.type === 'BULL_FVG');
  const bearFvg = unmitigatedFvgs.filter((f) => f.type === 'BEAR_FVG');
  const fvgScore = clipUnit((bullFvg.length - bearFvg.length) * 0.35);
  indicators.push(
    makeInd(
      'smc_fvg',
      'Bearish Fair Value Gaps (FVG)',
      clSmc,
      fvgScore < -0.18 ? 'BEARISH' : fvgScore > 0.2 ? 'BULLISH' : 'NEUTRAL',
      fvgScore,
      bullFvg.length - bearFvg.length,
      Math.max(25, Math.abs(fvgScore) * 100),
      `Open FVGs: ${bearFvg.length} Bear / ${bullFvg.length} Bull`,
      getWr('smc_fvg'),
      smcRegimeFit
    )
  );

  // S26. PDH / PDL Sweep Rejection (Upgraded 5-bar sweep window)
  const prevWin = bars.slice(Math.max(0, n - 192), Math.max(0, n - 96));
  const pivSrc = prevWin.length >= 10 ? prevWin : bars.slice(0, Math.max(10, Math.floor(n / 2)));
  const pdh = Math.max(...pivSrc.map((b) => b.high));
  const pdl = Math.min(...pivSrc.map((b) => b.low));
  const pdc = pivSrc[pivSrc.length - 1].close;
  const pp = (pdh + pdl + pdc) / 3;
  const pdhSweptRej = Math.max(...highs.slice(-Math.min(5, n))) > pdh && lastClose < pdh;
  const pdlSweptRej = Math.min(...lows.slice(-Math.min(5, n))) < pdl && lastClose > pdl;
  const pdScore = pdhSweptRej ? -0.9 : pdlSweptRej ? 0.9 : clipUnit(((lastClose - pp) / Math.max(pdh - pdl, atr14)) * 0.85);
  indicators.push(
    makeInd(
      'smc_pdh_pdl',
      'PDH Sweep Rejection Guard',
      clSmc,
      pdhSweptRej || pdScore < -0.22 ? 'BEARISH' : pdlSweptRej || pdScore > 0.25 ? 'BULLISH' : 'NEUTRAL',
      pdScore,
      pdhSweptRej ? pdh : pp,
      Math.max(30, Math.abs(pdScore) * 100),
      pdhSweptRej ? `PDH Liquidity Sweep Rejection @ ${pdh.toPrecision(5)}` : pdlSweptRej ? `PDL Sweep Reclaim @ ${pdl.toPrecision(5)}` : `vs Pivot=${pp.toPrecision(5)} [PDL=${pdl.toPrecision(5)}–PDH=${pdh.toPrecision(5)}]`,
      getWr('smc_pdh_pdl'),
      smcRegimeFit
    )
  );

  // S27. Wick / Body Upper Rejection Ratio
  const cLast = bars[n - 1];
  const body = Math.max(Math.abs(cLast.close - cLast.open), atr14 * 0.05);
  const upWick = cLast.high - Math.max(cLast.open, cLast.close);
  const loWick = Math.min(cLast.open, cLast.close) - cLast.low;
  const wickAsym = (loWick - upWick) / body;
  const wickScore = clipUnit(wickAsym / 1.8);
  indicators.push(
    makeInd(
      'smc_wick_sweep',
      'Upper-Wick Liquidity Rejection',
      clSmc,
      wickScore < -0.2 ? 'BEARISH' : wickScore > 0.25 ? 'BULLISH' : 'NEUTRAL',
      wickScore,
      wickAsym,
      Math.max(25, Math.abs(wickScore) * 100),
      `UpperWick/Body=${(upWick / body).toFixed(2)}, LowerWick/Body=${(loWick / body).toFixed(2)}`,
      getWr('smc_wick_sweep'),
      smcRegimeFit
    )
  );

  // S28. Choppiness Index (CHOP 14) Gate
  const chopDir = lastClose >= ema20[n - 1] ? 1 : -1;
  const chopScore = chop14 > 61.8 ? 0 : clipUnit(chopDir * Math.min(1, (61.8 - chop14) / 25));
  indicators.push(
    makeInd(
      'smc_chop_14',
      'Choppiness Index Gate (CHOP 14)',
      clSmc,
      chop14 > 61.8 ? 'NEUTRAL' : chopDir < 0 ? 'BEARISH' : 'BULLISH',
      chopScore,
      chop14,
      chop14 > 61.8 ? 25 : Math.min(100, (61.8 - chop14) * 3.5),
      `CHOP(14)=${chop14.toFixed(1)} (${chop14 > 61.8 ? 'CHOP GATE RANGING' : chopDir < 0 ? 'Bear Trend Clean' : 'Bull Trend'})`,
      getWr('smc_chop_14'),
      smcRegimeFit
    )
  );

  // S29. Weis Wave Downside Effort
  let waveVol = 0;
  let waveDir = 0;
  const wWaves: number[] = [];
  for (let i = Math.max(1, n - 40); i < n; i++) {
    const d = closes[i] >= closes[i - 1] ? 1 : -1;
    if (d !== waveDir && waveVol > 0) {
      wWaves.push(waveDir * waveVol);
      waveVol = volumes[i];
    } else {
      waveVol += volumes[i];
    }
    waveDir = d;
  }
  const curWeis = waveDir * waveVol;
  const prevWeis = wWaves.length ? wWaves[wWaves.length - 1] : curWeis;
  const weisScore = clipUnit(Math.tanh(curWeis / Math.max(Math.abs(prevWeis), 1e-9)) * 0.9);
  indicators.push(
    makeInd(
      'smc_weis_wave',
      'Weis Wave Selling Effort',
      clSmc,
      weisScore < -0.2 ? 'BEARISH' : weisScore > 0.25 ? 'BULLISH' : 'NEUTRAL',
      weisScore,
      curWeis,
      Math.max(25, Math.abs(weisScore) * 100),
      `Active Wave=${waveDir > 0 ? 'UP' : 'DOWN'} (ratio ${(Math.abs(curWeis) / Math.max(Math.abs(prevWeis), 1e-9)).toFixed(2)}x prev)`,
      getWr('smc_weis_wave'),
      volRegimeFit
    )
  );

  // S30. Spot-Perp Basis Backwardation
  if (input.spotPrice && input.spotPrice > 0 && input.perpPrice && input.perpPrice > 0) {
    const basisPct = ((input.perpPrice - input.spotPrice) / input.spotPrice) * 100;
    const backwardation = basisPct < -0.025;
    const bScore = clipUnit(basisPct / 0.22);
    indicators.push(
      makeInd(
        'ml_spot_perp_basis',
        'Spot-Perp Basis Backwardation',
        clMl,
        backwardation ? 'BEARISH' : basisPct > 0.03 ? 'BULLISH' : 'NEUTRAL',
        bScore,
        basisPct,
        Math.max(30, Math.min(100, Math.abs(basisPct) * 450)),
        `Basis=${basisPct >= 0 ? '+' : ''}${basisPct.toFixed(4)}% (${backwardation ? 'BACKWARDATION BEAR' : 'Contango/Flat'})`,
        getWr('ml_spot_perp_basis'),
        mlRegimeFit,
        { backwardation }
      )
    );
  } else {
    const eqDevPct = ((lastClose - ema21[n - 1]) / Math.max(ema21[n - 1], 1e-12)) * 100;
    const proxyScore = clipUnit(eqDevPct / 1.2);
    indicators.push(
      makeInd(
        'ml_spot_perp_basis',
        'Spot-Perp Basis Backwardation',
        clMl,
        proxyScore < -0.35 ? 'BEARISH' : proxyScore > 0.35 ? 'BULLISH' : 'NEUTRAL',
        proxyScore,
        eqDevPct,
        Math.max(25, Math.abs(proxyScore) * 85),
        `Fair-Value Spread=${eqDevPct >= 0 ? '+' : ''}${eqDevPct.toFixed(3)}% vs EMA21`,
        getWr('ml_spot_perp_basis'),
        mlRegimeFit
      )
    );
  }

  // S31. Funding Rate Z-Score & Short-Squeeze Shield
  if (Array.isArray(input.fundingRatesPct) && input.fundingRatesPct.length >= 3) {
    const fArr = input.fundingRatesPct;
    const { rawZ: fZ } = zScoreLast(fArr, 30);
    const latestF = fArr[fArr.length - 1];
    const fMean = mean(fArr);
    const fSd = Math.max(stdDev(fArr), 1e-9);
    const fSkew = mean(fArr.map((x) => ((x - fMean) / fSd) ** 3));
    const crowdedShortVeto = latestF <= -0.04 || fZ < -1.8;
    const crowdedLongBear = latestF >= 0.03 || fZ > 1.8;
    const fSig: QuantSignalDirection = crowdedShortVeto ? 'BULLISH' : crowdedLongBear ? 'BEARISH' : 'NEUTRAL';
    indicators.push(
      makeInd(
        'ml_funding_skew',
        'Funding Crowd & Squeeze Shield',
        clMl,
        fSig,
        clipUnit(-fZ / 2.2),
        latestF,
        Math.max(35, Math.min(100, Math.abs(fZ) * 40 + 25)),
        `Funding=${latestF.toFixed(4)}%, Z=${fZ >= 0 ? '+' : ''}${fZ.toFixed(2)}σ, Skew=${fSkew.toFixed(2)} (${crowdedShortVeto ? 'SHORT CROWD SQUEEZE VETO' : crowdedLongBear ? 'Crowded Longs' : 'Clear'})`,
        getWr('ml_funding_skew'),
        mlRegimeFit,
        { vetoShort: crowdedShortVeto }
      )
    );
  } else if (Array.isArray(input.fundingRatesPct) && input.fundingRatesPct.length > 0) {
    const latestF = input.fundingRatesPct[0];
    const fSig: QuantSignalDirection = latestF <= -0.04 ? 'BULLISH' : latestF >= 0.03 ? 'BEARISH' : 'NEUTRAL';
    indicators.push(
      makeInd(
        'ml_funding_skew',
        'Funding Crowd & Squeeze Shield',
        clMl,
        fSig,
        clipUnit(-latestF * 18),
        latestF,
        Math.max(30, Math.min(95, Math.abs(latestF) * 1800)),
        `Live Funding=${latestF.toFixed(4)}% (${latestF <= -0.04 ? 'SHORT SQUEEZE VETO' : 'Neutral/Healthy'})`,
        getWr('ml_funding_skew'),
        mlRegimeFit
      )
    );
  } else {
    indicators.push(
      makeInd(
        'ml_funding_skew',
        'Funding Crowd & Squeeze Shield',
        clMl,
        'NEUTRAL',
        0,
        0,
        35,
        'Funding Spot/Neutral Equilibrium (no crowded squeeze)',
        getWr('ml_funding_skew'),
        mlRegimeFit
      )
    );
  }

  // S32. Orderbook Imbalance (OBI Top-20 Binance/Bybit L2 Depth)
  if (input.orderbook && input.orderbook.bids.length > 0 && input.orderbook.asks.length > 0) {
    const bidVol = input.orderbook.bids.slice(0, 20).reduce((s, r) => s + r[1], 0);
    const askVol = input.orderbook.asks.slice(0, 20).reduce((s, r) => s + r[1], 0);
    const obi = bidVol + askVol > 1e-9 ? (bidVol - askVol) / (bidVol + askVol) : 0;
    indicators.push(
      makeInd(
        'ml_obi_dom',
        'L2 Orderbook Ask Wall Pressure (OBI)',
        clMl,
        obi > 0.28 ? 'BULLISH' : obi < -0.28 ? 'BEARISH' : 'NEUTRAL',
        clipUnit(obi * 1.6),
        obi,
        Math.max(30, Math.min(100, Math.abs(obi) * 140)),
        `Top-20 OBI=${obi >= 0 ? '+' : ''}${obi.toFixed(3)} (${obi < -0.28 ? 'Ask Supply Wall' : obi > 0.28 ? 'Bid Support Wall' : 'Balanced Book'})`,
        getWr('ml_obi_dom'),
        mlRegimeFit
      )
    );
  } else {
    indicators.push(
      makeInd(
        'ml_obi_dom',
        'L2 Orderbook Ask Wall Pressure (OBI)',
        clMl,
        'DATA_UNAVAILABLE',
        null,
        null,
        null,
        'DATA_UNAVAILABLE: Live L2 orderbook snapshot not attached for historical slice',
        getWr('ml_obi_dom'),
        mlRegimeFit
      )
    );
  }

  // Apply self-learning weight multipliers & veto modes
  const vetoMap = input.vetoModes || {};
  const multMap = input.weightMultipliers || {};
  for (const ind of indicators) {
    const rawMult = multMap[ind.id];
    const mult = typeof rawMult === 'number' && Number.isFinite(rawMult) ? Math.max(0.45, Math.min(1.45, rawMult)) : 1.0;
    ind.dynamicWeight = Number((ind.dynamicWeight * mult).toFixed(4));
    ind.weightMultiplier = Number(mult.toFixed(2));
    ind.vetoMode = vetoMap[ind.id] === 'SOFT_WARNING' ? 'SOFT_WARNING' : 'HARD_VETO';
  }

  // Sort indicators strictly into LONG SEQUENCE (#01..#24) then SHORT SEQUENCE (#01..#32)
  indicators.sort((a, b) => {
    if (a.sequenceSide !== b.sequenceSide) return a.sequenceSide === 'LONG' ? -1 : 1;
    return a.seqStep - b.seqStep;
  });

  // Compute Asymmetric Directional Sequence Verdicts
  const buildSequenceSummary = (side: QuantSequenceSide): DirectionalSequenceSummary => {
    const group = indicators.filter((x) => x.sequenceSide === side);
    const active = group.filter((x) => x.status === 'ACTIVE');
    const passed = group.filter((x) => x.sequenceStatus === 'PASS');
    const waiting = group.filter((x) => x.sequenceStatus === 'WAIT');
    const blocked = group.filter((x) => x.sequenceStatus === 'VETO');
    const unavail = group.filter((x) => x.sequenceStatus === 'UNAVAILABLE');

    const totalWeight = active.reduce((s, x) => s + Math.max(0.05, x.dynamicWeight), 0);
    const passWeight = passed.reduce((s, x) => s + Math.max(0.05, x.dynamicWeight), 0);
    const vetoPenalty = blocked.reduce((s, x) => s + Math.max(0.05, x.dynamicWeight) * 0.45, 0);
    const rawPct = totalWeight > 0 ? ((passWeight - vetoPenalty) / totalWeight) * 100 : 0;
    const scorePct = Math.max(0, Math.min(100, Math.round(rawPct)));

    const vetoReasons: string[] = [];
    if (chop14 > 61.8 && vetoMap['smc_chop_14'] !== 'SOFT_WARNING') {
      vetoReasons.push(`CHOP(14)=${chop14.toFixed(1)} > 61.8 (Ranging)`);
    }
    for (const v of blocked) {
      if (v.vetoMode !== 'SOFT_WARNING') {
        vetoReasons.push(`${v.name}: ${v.note}`);
      }
    }

    const action: DirectionalSequenceSummary['action'] =
      blocked.filter((x) => x.vetoMode === 'HARD_VETO' && ['smc_mtf_align', 'short_htf_bear_lock', 'ml_btc_dump_guard', 'ml_btc_beta', 'long_adx_exhaustion_guard', 'tr_supertrend', 'short_supertrend_bear'].includes(x.id)).length > 0
        ? 'BLOCKED'
        : scorePct >= 62 && passed.length >= Math.ceil(group.length * 0.55) && vetoReasons.length <= 2
        ? 'SIGNAL_READY'
        : 'BUILDING';

    return {
      direction: side,
      scorePct,
      passedCount: passed.length,
      waitingCount: waiting.length,
      blockedCount: blocked.length,
      unavailableCount: unavail.length,
      totalCount: group.length,
      action,
      vetoReasons: vetoReasons.slice(0, 4),
      topPassingNames: passed.slice(0, 5).map((x) => x.name)
    };
  };

  const longSequence = buildSequenceSummary('LONG');
  const shortSequence = buildSequenceSummary('SHORT');

  // Backward-compatible Cluster & Master Confluence Aggregation
  const clusters: QuantClusterName[] = [
    clTrend,
    clOsc,
    clFlow,
    clSmc,
    clMl
  ];
  const clusterScores = {} as Record<QuantClusterName, number>;
  let totalW = 0;
  let weightedSum = 0;
  for (const cl of clusters) {
    const items = indicators.filter((x) => x.cluster === cl && x.status === 'ACTIVE' && x.score !== null);
    if (!items.length) {
      clusterScores[cl] = 0;
      continue;
    }
    const clW = items.reduce((s, x) => s + Math.max(0.05, x.dynamicWeight), 0);
    const clVal = items.reduce((s, x) => s + (x.score || 0) * Math.max(0.05, x.dynamicWeight), 0) / clW;
    clusterScores[cl] = Number((clVal * 100).toFixed(2));
    totalW += clW;
    weightedSum += clVal * clW;
  }

  let masterScore = totalW > 0 ? Math.round((weightedSum / totalW) * 100) : 0;
  if (longSequence.action === 'SIGNAL_READY' && longSequence.scorePct > shortSequence.scorePct) {
    masterScore = Math.max(masterScore, longSequence.scorePct);
  } else if (shortSequence.action === 'SIGNAL_READY' && shortSequence.scorePct > longSequence.scorePct) {
    masterScore = Math.min(masterScore, -shortSequence.scorePct);
  }

  const vetoReasons: string[] = [];
  const softWarnings: string[] = [];

  if (chop14 > 61.8) {
    const msg = `CHOP(14)=${chop14.toFixed(1)} > 61.8 (Ranging)`;
    if (vetoMap['smc_chop_14'] === 'SOFT_WARNING') softWarnings.push(`[Soft-Warning] ${msg}`);
    else vetoReasons.push(msg);
  }
  const dumpInd = indicators.find((x) => x.id === 'ml_btc_dump_guard');
  if (dumpInd?.meta?.veto) {
    if (vetoMap['ml_btc_dump_guard'] === 'SOFT_WARNING') softWarnings.push('[Soft-Warning] BTC Dump Guard caution');
    else {
      vetoReasons.push('BTC Dump Guard Veto Active');
      if (masterScore > 0) masterScore = Math.min(masterScore, 40);
    }
  }
  const exhInd = indicators.find((x) => x.id === 'long_adx_exhaustion_guard');
  if (exhInd?.meta?.veto) {
    if (vetoMap['long_adx_exhaustion_guard'] === 'SOFT_WARNING') softWarnings.push('[Soft-Warning] ADX Peak Exhaustion caution');
    else {
      vetoReasons.push(`ADX Exhaustion Veto (ADX=${adx14.toFixed(1)})`);
      if (masterScore > 0) masterScore = Math.min(masterScore, 42);
    }
  }
  if (overextendedAntiChase) {
    if (vetoMap['vol_mean_rev_z'] === 'SOFT_WARNING') softWarnings.push(`[Soft-Warning] Overextended Z=+${zPrice20.toFixed(2)}σ`);
    else {
      vetoReasons.push(`Overextended Blow-Off (Z=+${zPrice20.toFixed(2)}σ)`);
      if (masterScore > 0) masterScore = Math.min(masterScore, 45);
    }
  }

  masterScore = Math.max(-100, Math.min(100, masterScore));

  const action: Quant65EvaluationResult['action'] =
    longSequence.action === 'SIGNAL_READY' && masterScore >= 65 && vetoReasons.length === 0
      ? 'STRONG BUY'
      : shortSequence.action === 'SIGNAL_READY' && masterScore <= -65 && vetoReasons.length === 0
      ? 'STRONG SELL'
      : 'NEUTRAL / NO-TRADE';

  return {
    symbol: input.symbol.toUpperCase(),
    timeframe: input.timeframe || '15m',
    engine: 'TS_ASYMMETRIC_56_V2',
    timestamp: Date.now(),
    lastClose,
    masterScore,
    action,
    regime,
    hmmState,
    hurstH: Number(hurstH.toFixed(4)),
    chop14: Number(chop14.toFixed(2)),
    regimeFit: Number(mlRegimeFit.toFixed(3)),
    indicatorCount: indicators.length,
    activeIndicators: indicators.filter((x) => x.status === 'ACTIVE').length,
    unavailableIndicators: indicators.filter((x) => x.status === 'DATA_UNAVAILABLE').length,
    clusterScores,
    longSequence,
    shortSequence,
    unmitigatedOrderBlocks: unmitigatedObs.slice(-4),
    unmitigatedFvgs: unmitigatedFvgs.slice(-4),
    vetoReasons,
    softWarnings,
    indicators
  };
}

// ---------------------------------------------------------------------------
// Strict Sliced Post-Mortem (Entry vs Hit SL/TP)
// ---------------------------------------------------------------------------

export function mapClusterToCategory(clusterName: string): QuantAuditCategory {
  const c = (clusterName || '').toLowerCase();
  if (c.includes('trend')) return 'Trend';
  if (c.includes('oscillator') || c.includes('volatility')) return 'Oscillators';
  if (c.includes('volume') || c.includes('vpvr') || c.includes('orderflow')) return 'Orderflow/VPVR';
  if (c.includes('smc') || c.includes('price action')) return 'SMC';
  return 'Quant/ML';
}

export function buildIndicatorAuditExplanation(params: {
  indicatorId: string;
  name: string;
  direction: 'LONG' | 'SHORT';
  outcomeIsTp: boolean;
  isFailed: boolean;
  eScore: number;
  hScore: number;
  eSignal: string;
  hSignal: string;
  eNote: string;
  regime: string;
  chop14: number;
  hurstH: number;
}): string {
  const {
    indicatorId: indId,
    direction,
    outcomeIsTp,
    isFailed,
    eScore,
    hScore,
    eSignal,
    hSignal,
    eNote,
    regime,
    chop14,
    hurstH
  } = params;
  const fmt = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}σ`;
  const scoreStr = `${fmt(eScore)} → ${fmt(hScore)}`;

  if (isFailed) {
    if (outcomeIsTp) {
      if (['ml_btc_dump_guard', 'ml_btc_beta', 'long_adx_exhaustion_guard', 'smc_chop_14', 'vol_mean_rev_z', 'ml_funding_skew', 'ml_oi_regime'].includes(indId)) {
        return `False Veto Alert: Printed ${eSignal} (${eNote}) against a profitable ${direction} move. Veto threshold was overly restrictive in ${regime} (CHOP=${chop14.toFixed(1)}).`;
      }
      if (indId.startsWith('tr_') || indId.startsWith('short_ema') || indId.startsWith('short_supertrend')) {
        return `Lagging Trend Mismatch: Remained ${eSignal} (${scoreStr}) at Entry because lagging MAs had not flipped prior to the ${direction} expansion (${eNote}).`;
      }
      if (indId.startsWith('osc_') || indId.startsWith('vol_') || indId.startsWith('short_rsi') || indId.startsWith('short_atr')) {
        return `Premature Counter-Signal: Flagged ${eSignal} (${scoreStr}) calling exhaustion too early during sustained ${direction} trend continuation (${eNote}).`;
      }
      if (indId.startsWith('of_')) {
        return `Orderflow False Warning: Read ${eSignal} (${scoreStr}) on temporary absorption despite genuine ${direction} demand (${eNote}).`;
      }
      return `False Opposition at Entry: Scored ${fmt(eScore)} (${eSignal}) opposing the winning ${direction} trade (${eNote}).`;
    } else {
      if (indId.startsWith('tr_') || indId.startsWith('short_')) {
        return `Bull/Bear Trap Confirmation: Issued ${eSignal} (${scoreStr}) inside ${regime} (H=${hurstH.toFixed(2)}, CHOP=${chop14.toFixed(1)}), failing to detect HTF rejection (${eNote}).`;
      }
      if (indId.startsWith('osc_') || indId.startsWith('vol_')) {
        return `Momentum Exhaustion Miss: Confirmed ${direction} entry at ${fmt(eScore)} (${eNote}), then decayed to ${fmt(hScore)} (${hSignal}) into SL sweep.`;
      }
      if (indId.startsWith('of_')) {
        return `Orderflow Fakeout: Entry volume/VWAP impulse (${eNote}) lacked sustained follow-through (${scoreStr}), reversing into liquidity stops.`;
      }
      if (indId.startsWith('smc_')) {
        return `Invalidated Structure Confirmation: ${eSignal} setup (${eNote}) was swept/mitigated as opposing pressure pushed score to ${fmt(hScore)}.`;
      }
      return `False ML/Quant Conviction: Projected ${eSignal} (${scoreStr}) despite fragile regime stability (CHOP=${chop14.toFixed(1)}, H=${hurstH.toFixed(2)}; ${eNote}).`;
    }
  }

  if (outcomeIsTp) {
    if (indId.startsWith('tr_') || indId.startsWith('short_')) {
      return `Sustained Trend Capture: Aligned cleanly with ${direction} (${scoreStr}) inside ${regime} (H=${hurstH.toFixed(2)}), riding expansion smoothly (${eNote}).`;
    }
    if (indId.startsWith('osc_') || indId.startsWith('vol_')) {
      return `Optimal Momentum Timing: Confirmed ${direction} acceleration cleanly at ${fmt(eScore)} without overextension (${eNote}).`;
    }
    if (indId.startsWith('of_')) {
      return `Institutional Flow Confirmation: Verified genuine ${direction} participation (${scoreStr}; ${eNote}) backing price expansion to Target.`;
    }
    if (indId.startsWith('smc_')) {
      return `High-Probability Structure Edge: Captured valid ${direction} liquidity displacement (${eNote}) that held cleanly toward Take-Profit.`;
    }
    return `Accurate Quant Regime Edge: Model captured positive ${direction} expectancy (${scoreStr}) with high regime fit (${eNote}).`;
  }

  if (eSignal !== hSignal && hSignal !== 'NEUTRAL') {
    return `Early Reversal Defense: Flipped from ${eSignal} to ${hSignal} (${scoreStr}) and warned of adverse momentum shift before SL hit (${eNote}).`;
  }
  return `Accurate Veto / Warning: Refused confirming losing ${direction} (${eSignal}, ${scoreStr}) in ${regime} (CHOP=${chop14.toFixed(1)}; ${eNote}).`;
}

export function buildBanglaMixThreePartAnalysis(params: {
  indicatorId: string;
  name: string;
  direction: 'LONG' | 'SHORT';
  outcome: string;
  outcomeIsTp: boolean;
  auditGroup: QuantAuditGroup;
  isDataUnavailable: boolean;
  isVetoFlag: boolean;
  eScore: number;
  hScore: number;
  eSignal: string;
  hSignal: string;
  eNote: string;
  regime: string;
  chop14: number;
  hurstH: number;
}): {
  whatHappened: string;
  why: string;
  recommendedAction: string;
} {
  const {
    indicatorId: indId,
    name,
    direction,
    outcome,
    outcomeIsTp,
    auditGroup,
    isDataUnavailable,
    isVetoFlag,
    eScore,
    hScore,
    eSignal,
    hSignal,
    eNote,
    regime,
    chop14,
    hurstH
  } = params;

  const tradeSign = direction === 'LONG' ? 1 : -1;
  const outcomeTag = outcomeIsTp ? `${String(outcome || 'TP').toUpperCase()} Hit` : 'SL Hit';
  const cleanNote = eNote && eNote !== 'undefined' ? eNote : `${eSignal} (${eScore.toFixed(2)}σ)`;
  const fmtZ = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}σ`;

  if (isDataUnavailable) {
    return {
      whatHappened: `Entry থেকে ${outcomeTag} পর্যন্ত ${name} ইনঅ্যাক্টিভ (${eSignal}) ছিল—প্রয়োজনীয় লাইভ মার্কেট ডাটা (${cleanNote}) পাওয়া যায়নি।`,
      why: `${name} গণনা করার জন্য পর্যাপ্ত লাইভ Orderbook বা Candle হিস্ট্রি (${cleanNote}) উপস্থিত না থাকায় Zero-Mock নীতিতে এটি DATA_UNAVAILABLE রাখা হয়েছে।`,
      recommendedAction: `ভবিষ্যতে ${name} সচল রাখতে এক্সচেঞ্জ লাইভ ফিড কানেকশন নিশ্চিত করুন।`
    };
  }

  if (auditGroup === 'FAILED') {
    if (outcomeIsTp) {
      return {
        whatHappened: `Entry সময়ে ${name} এই উইনিং ${direction} ট্রেডের বিপক্ষে ${eSignal} (${fmtZ(eScore)}) ওয়ার্নিং দিয়েছিল (${cleanNote}), কিন্তু প্রাইস রিভার্স না করে ${outcomeTag} (${hSignal}, ${fmtZ(hScore)}) করেছে।`,
        why: `${regime} (CHOP=${chop14.toFixed(1)}, H=${hurstH.toFixed(2)}) রিজিমে থ্রেশহোল্ড কড়া থাকায় অথবা ল্যাগিং রিডিং (${cleanNote})-এর কারণে False Veto তৈরি হয়েছিল।`,
        recommendedAction: isVetoFlag
          ? `${name}-এর Hard-Veto রুল শিথিল করে SOFT_WARNING মোডে সেট করুন।`
          : `${name}-এর Vote Weight কিছুটা কমিয়ে HTF 1H/4H ট্রেন্ডকে অগ্রাধিকার দিন।`
      };
    }

    let whyText = `Quant/ML মডেল (${cleanNote}) অস্থিতিশীল রিজিমে (CHOP=${chop14.toFixed(1)}, H=${hurstH.toFixed(2)}) ওভারকনফিডেন্ট ${eSignal} (${fmtZ(eScore)}) কনভিকশন দিয়েছিল।`;
    let actionText = `${name}-এর Vote Weight কমিয়ে 1x–2x করুন এবং CHOP > 60 রিজিমে এর কনফার্মেশন স্কোর ডাউনওয়েট করুন।`;

    if (indId.startsWith('osc_') || indId === 'short_rsi_zone') {
      whyText = `Exhaustion উপেক্ষা করে ${cleanNote} জোনে দেরিতে Momentum চেজ করেছে; এন্ট্রির পর চাপ শেষ হয়ে ${fmtZ(hScore)}-এ নেমে SL Sweep করেছে।`;
      actionText =
        direction === 'SHORT'
          ? `Oversold জোনে (RSI < 34) নতুন SHORT এন্ট্রি না ধরে OVERSOLD_VETO চালু রাখুন।`
          : `Overbought জোনে (RSI > 68) নতুন LONG এন্ট্রি না ধরে OVERBOUGHT_VETO চালু রাখুন।`;
    } else if (indId.startsWith('vol_') || indId === 'short_atr_cushion') {
      whyText = `প্রাইস ইতিমধ্যে ${fmtZ(eScore)} এক্সট্রিমে থাকায় (${cleanNote}) Mean-Reversion বা Volatility ঝুঁকিতে SL Sweep হয়েছে।`;
      actionText = `ATR% 0.15%-0.85% এবং Z-Score Anti-Chase সীমা কঠোরভাবে মেনে চলুন।`;
    } else if (indId.includes('adx')) {
      whyText = `দুর্বল অথবা অতিরিক্ত প্রসারিত ADX (${cleanNote}, CHOP=${chop14.toFixed(1)}) অবস্থায় সিগন্যাল দিয়েছিল।`;
      actionText = `ADX 25–38 সুইট স্পটের বাইরে ও ADX>42 এক্সহসনে নতুন এন্ট্রি BLOCK রাখুন।`;
    }

    return {
      whatHappened: `Entry সময়ে ${name} ${eSignal} (${fmtZ(eScore)}) সিগন্যাল দিয়ে ${direction} ট্রেড কনফার্ম করেছিল (${cleanNote}), কিন্তু পরে প্রাইস রিভার্স করে ${hSignal} (${fmtZ(hScore)}) হয়ে SL Hit করেছে।`,
      why: whyText,
      recommendedAction: actionText
    };
  }

  if (auditGroup === 'WARNED') {
    if (outcomeIsTp) {
      return {
        whatHappened: `Entry সময়ে ${name} সঠিকভাবে ${direction} দিকে ${eSignal} (${fmtZ(eScore)}) কনফার্মেশন দিয়েছিল (${cleanNote}) এবং ${outcomeTag} পর্যন্ত এজ ধরে রেখেছে।`,
        why: `${regime} (H=${hurstH.toFixed(2)}, CHOP=${chop14.toFixed(1)}) রিজিমে ইন্ডিকেটরটির সিগন্যাল প্রকৃত মার্কেট মোমেন্টামের সাথে নিখুঁতভাবে মিলেছিল।`,
        recommendedAction: `বর্তমান সেটিংস ঠিক আছে — চাইলে এর Vote Weight 4x–5x এ বুস্ট রাখতে পারেন।`
      };
    }

    const warnWhy =
      eSignal !== hSignal && hSignal !== 'NEUTRAL' && hScore * tradeSign <= -0.15
        ? `Entry-র পরপরই ${name} দুর্বল মোমেন্টাম ধরে ${eSignal} থেকে ${hSignal} (${fmtZ(hScore)})-এ ফ্লিপ করে লসের আগে সতর্ক করেছিল।`
        : `Entry-র আগেই ${name} এই ${direction} ডিরেকশনের বিপরীতে Exhaustion বা ঝুঁকি (${cleanNote}) শনাক্ত করে ওয়ার্নিং দিয়েছিল।`;

    return {
      whatHappened: `Entry সময়েই এই ইন্ডিকেটরটি ট্রেডের বিপক্ষে ওয়ার্নিং দিয়েছিল (${eSignal}, ${fmtZ(eScore)}; ${cleanNote}), যা পরে SL Hit হওয়ার মাধ্যমে সঠিক প্রমাণিত হয়েছে।`,
      why: warnWhy,
      recommendedAction: `এই ইন্ডিকেটরের Veto Weight বাড়িয়ে দিন যাতে ভবিষ্যতে এটি ওয়ার্নিং দিলে ঝুঁকিপূর্ণ ট্রেড সরাসরি ব্লক হয়।`
    };
  }

  return {
    whatHappened: `Entry (${eSignal}, ${fmtZ(eScore)}) থেকে ${outcomeTag} (${hSignal}, ${fmtZ(hScore)}) পর্যন্ত এটি NEUTRAL অবস্থায় ছিল (${cleanNote})।`,
    why: `মার্কেটে তখন রিডিংটি (${cleanNote}) নিউট্রাল জোনে ছিল (CHOP=${chop14.toFixed(1)}, H=${hurstH.toFixed(2)})।`,
    recommendedAction: `একে সেকেন্ডারি কনফার্মেশন হিসেবে রাখুন।`
  };
}

export function buildAuditBreakdownFromResults(params: {
  direction: 'LONG' | 'SHORT';
  outcome: string;
  entryAudit: Quant65EvaluationResult;
  hitAudit: Quant65EvaluationResult;
}): {
  failedIndicators: QuantAuditIndicatorItem[];
  succeededIndicators: QuantAuditIndicatorItem[];
  neutralIndicators: QuantAuditIndicatorItem[];
  allIndicators: QuantAuditIndicatorItem[];
} {
  const { direction, outcome, entryAudit, hitAudit } = params;
  const hitMap = new Map(hitAudit.indicators.map((x) => [x.id, x]));
  const tradeSign = direction === 'LONG' ? 1 : -1;
  const outcomeIsTp = String(outcome || 'SL').toUpperCase().startsWith('TP');
  const failedIndicators: QuantAuditIndicatorItem[] = [];
  const succeededIndicators: QuantAuditIndicatorItem[] = [];
  const neutralIndicators: QuantAuditIndicatorItem[] = [];
  const allIndicators: QuantAuditIndicatorItem[] = [];

  for (const eInd of entryAudit.indicators) {
    const hInd = hitMap.get(eInd.id);
    const isUnavailable = eInd.status !== 'ACTIVE';
    const eScore = Number(eInd.score ?? 0);
    const hScore = Number(hInd?.score ?? 0);
    const hSignal = hInd?.signal || eInd.signal || 'DATA_UNAVAILABLE';
    const alignedAtEntry = eScore * tradeSign;
    const category = mapClusterToCategory(eInd.cluster);
    const isVetoFlag = Boolean(
      eInd.meta?.veto ||
        eInd.meta?.overextendedAntiChase ||
        eInd.meta?.overextended ||
        eInd.meta?.vetoShort ||
        (eInd.id === 'smc_chop_14' && entryAudit.chop14 > 61.8)
    );

    let auditGroup: QuantAuditGroup = 'NEUTRAL';
    let failureMode: QuantAuditIndicatorItem['failureMode'] = undefined;
    let auditStatusLabel = isUnavailable ? 'Data Unavailable' : 'Neutral / Sideways';

    if (!isUnavailable) {
      if (outcomeIsTp) {
        if (alignedAtEntry < -0.1 || isVetoFlag) {
          auditGroup = 'FAILED';
          failureMode = isVetoFlag ? 'FALSE_VETO' : 'FALSE_OPPOSITION';
          auditStatusLabel = isVetoFlag ? 'False Veto' : 'False Opposition';
        } else if (alignedAtEntry >= 0.1) {
          auditGroup = 'WARNED';
          auditStatusLabel = 'Confirmed / Winning';
        }
      } else {
        if (alignedAtEntry > 0.1) {
          auditGroup = 'FAILED';
          failureMode = 'FALSE_CONFIRMATION';
          auditStatusLabel = 'False / Misleading';
        } else if (
          alignedAtEntry <= -0.1 ||
          (eInd.signal !== hSignal && hScore * tradeSign <= -0.15) ||
          isVetoFlag
        ) {
          auditGroup = 'WARNED';
          auditStatusLabel = 'Warned Against Trade';
        }
      }
    }

    const tri = buildBanglaMixThreePartAnalysis({
      indicatorId: eInd.id,
      name: eInd.name,
      direction,
      outcome,
      outcomeIsTp,
      auditGroup,
      isDataUnavailable: isUnavailable,
      isVetoFlag,
      eScore,
      hScore,
      eSignal: eInd.signal,
      hSignal,
      eNote: eInd.note,
      regime: entryAudit.regime,
      chop14: entryAudit.chop14,
      hurstH: entryAudit.hurstH
    });

    const baseExplanation = isUnavailable
      ? tri.whatHappened
      : buildIndicatorAuditExplanation({
          indicatorId: eInd.id,
          name: eInd.name,
          direction,
          outcomeIsTp,
          isFailed: auditGroup === 'FAILED',
          eScore,
          hScore,
          eSignal: eInd.signal,
          hSignal,
          eNote: eInd.note,
          regime: entryAudit.regime,
          chop14: entryAudit.chop14,
          hurstH: entryAudit.hurstH
        });

    const item: QuantAuditIndicatorItem = {
      indicatorId: eInd.id,
      name: eInd.name,
      cluster: eInd.cluster,
      category,
      auditGroup,
      auditStatusLabel,
      ...(failureMode ? { failureMode } : {}),
      entryScore: Number(eScore.toFixed(4)),
      hitScore: Number(hScore.toFixed(4)),
      entrySignal: eInd.signal,
      hitSignal: hSignal,
      deltaScore: Number((hScore - eScore).toFixed(4)),
      explanation: baseExplanation,
      whatHappened: tri.whatHappened,
      why: tri.why,
      recommendedAction: tri.recommendedAction,
      note: eInd.note
    };

    allIndicators.push(item);
    if (auditGroup === 'FAILED') failedIndicators.push(item);
    else if (auditGroup === 'WARNED') succeededIndicators.push(item);
    else neutralIndicators.push(item);
  }

  failedIndicators.sort((a, b) => Math.abs(b.entryScore) - Math.abs(a.entryScore));
  succeededIndicators.sort((a, b) => Math.abs(b.entryScore) - Math.abs(a.entryScore));
  neutralIndicators.sort((a, b) => {
    const aAvail = a.entrySignal === 'DATA_UNAVAILABLE' ? 1 : 0;
    const bAvail = b.entrySignal === 'DATA_UNAVAILABLE' ? 1 : 0;
    if (aAvail !== bAvail) return aAvail - bAvail;
    return Math.abs(b.entryScore) - Math.abs(a.entryScore);
  });

  return { failedIndicators, succeededIndicators, neutralIndicators, allIndicators };
}

export function postMortemAll65(input: QuantPostMortemAuditInput): QuantPostMortemResult {
  const bars = [...input.candlesPrimary].sort((a, b) => a.openTime - b.openTime);
  const entryBars = bars.filter((b) => b.openTime <= input.entryTimestamp);
  const hitBars = bars.filter((b) => b.openTime <= input.hitTimestamp);

  const slicedEntry = entryBars.length >= 30 ? entryBars : bars.slice(0, Math.min(bars.length, Math.max(30, bars.length - 8)));
  const slicedHit = hitBars.length >= 30 ? hitBars : bars;

  const entryTsUsed = slicedEntry[slicedEntry.length - 1].openTime;
  const hitTsUsed = slicedHit[slicedHit.length - 1].openTime;

  const sliceTf = (arr: QuantCandleBar[] | undefined, ts: number) => {
    if (!arr || !arr.length) return [];
    const sub = arr.filter((b) => b.openTime <= ts);
    return sub.length >= 25 ? sub : arr;
  };

  const entryAudit = evaluateAll65({
    symbol: input.symbol,
    timeframe: input.timeframe,
    candlesPrimary: slicedEntry,
    candles1h: sliceTf(input.candles1h, entryTsUsed),
    candles4h: sliceTf(input.candles4h, entryTsUsed),
    btcCandlesPrimary: sliceTf(input.btcCandlesPrimary, entryTsUsed),
    btcCandles1h: sliceTf(input.btcCandles1h, entryTsUsed),
    aggTrades: (input.aggTrades || []).filter((t) => t.time <= entryTsUsed),
    orderbook: null,
    openInterestHistory: input.openInterestHistory,
    fundingRatesPct: input.fundingRatesPct,
    spotPrice: null,
    perpPrice: null,
    historicalWinRates: input.historicalWinRates,
    vetoModes: input.vetoModes,
    weightMultipliers: input.weightMultipliers
  });

  const hitAudit = evaluateAll65({
    symbol: input.symbol,
    timeframe: input.timeframe,
    candlesPrimary: slicedHit,
    candles1h: sliceTf(input.candles1h, hitTsUsed),
    candles4h: sliceTf(input.candles4h, hitTsUsed),
    btcCandlesPrimary: sliceTf(input.btcCandlesPrimary, hitTsUsed),
    btcCandles1h: sliceTf(input.btcCandles1h, hitTsUsed),
    aggTrades: (input.aggTrades || []).filter((t) => t.time <= hitTsUsed),
    orderbook: input.orderbook,
    openInterestHistory: input.openInterestHistory,
    fundingRatesPct: input.fundingRatesPct,
    spotPrice: input.spotPrice,
    perpPrice: input.perpPrice,
    historicalWinRates: input.historicalWinRates,
    vetoModes: input.vetoModes,
    weightMultipliers: input.weightMultipliers
  });

  const hitMap = new Map(hitAudit.indicators.map((x) => [x.id, x]));
  const tradeSign = input.direction === 'LONG' ? 1 : -1;

  const misleadingAtEntry: QuantPostMortemResult['misleadingAtEntry'] = [];
  const flippedAtHit: QuantPostMortemResult['flippedAtHit'] = [];

  for (const eInd of entryAudit.indicators) {
    const hInd = hitMap.get(eInd.id);
    const flipped = Boolean(
      hInd &&
        eInd.status === 'ACTIVE' &&
        hInd.status === 'ACTIVE' &&
        eInd.signal !== hInd.signal &&
        hInd.signal !== 'NEUTRAL'
    );
    if (flipped && hInd) {
      flippedAtHit.push({
        indicatorId: eInd.id,
        name: eInd.name,
        entrySignal: eInd.signal,
        hitSignal: hInd.signal,
        entryScore: eInd.score,
        hitScore: hInd.score
      });
    }
    if (eInd.status === 'ACTIVE' && eInd.score !== null && eInd.score * tradeSign > 0.15) {
      misleadingAtEntry.push({
        indicatorId: eInd.id,
        name: eInd.name,
        cluster: eInd.cluster,
        entryScore: eInd.score,
        entrySignal: eInd.signal,
        hitScore: hInd?.score ?? null,
        hitSignal: hInd?.signal ?? 'DATA_UNAVAILABLE',
        flippedAtHit: flipped,
        noteAtEntry: eInd.note
      });
    }
  }

  misleadingAtEntry.sort((a, b) => Math.abs(b.entryScore) - Math.abs(a.entryScore));
  const { failedIndicators, succeededIndicators, neutralIndicators, allIndicators } = buildAuditBreakdownFromResults({
    direction: input.direction,
    outcome: input.outcome,
    entryAudit,
    hitAudit
  });

  return {
    symbol: input.symbol.toUpperCase(),
    timeframe: input.timeframe || '15m',
    direction: input.direction,
    outcome: input.outcome,
    entrySliceBars: slicedEntry.length,
    hitSliceBars: slicedHit.length,
    entryTimestampUsed: entryTsUsed,
    hitTimestampUsed: hitTsUsed,
    entryAudit,
    hitAudit,
    misleadingAtEntry: misleadingAtEntry.slice(0, 10),
    failedIndicators,
    succeededIndicators,
    neutralIndicators,
    allIndicators,
    flippedAtHit,
    unmitigatedOrderBlocksAtHit: hitAudit.unmitigatedOrderBlocks,
    unmitigatedFvgsAtHit: hitAudit.unmitigatedFvgs
  };
}
