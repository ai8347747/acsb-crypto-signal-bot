/**
 * Pure TypeScript Zero-Mock 65-Indicator Quantitative & Statistical ML Engine
 * Mathematical parity with python_worker/main.py:
 * - Zero Math.random(), zero static fake confidence numbers, zero entry reuse on hit audits.
 * - Computes all 65 indicators across 5 groups:
 *   1. Trend & Moving Averages (12)
 *   2. Oscillators & Volatility (14)
 *   3. Volume, VPVR & Orderflow (12)
 *   4. SMC, Price Action & Session (12)
 *   5. Quantitative & Statistical ML (15)
 * - Missing exchange feeds explicitly emit status="DATA_UNAVAILABLE", signal="DATA_UNAVAILABLE".
 */

export type QuantSignalDirection = 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'DATA_UNAVAILABLE';

export type QuantClusterName =
  | 'Trend & Moving Averages'
  | 'Oscillators & Volatility'
  | 'Volume, VPVR & Orderflow'
  | 'SMC, Price Action & Session'
  | 'Quantitative & Statistical ML';

export type QuantIndicator65Id =
  // 1. Trend & Moving Averages (12)
  | 'tr_ema_ribbon'
  | 'tr_sma_stack'
  | 'tr_hull_ma'
  | 'tr_supertrend'
  | 'tr_ichimoku'
  | 'tr_psar'
  | 'tr_adx'
  | 'tr_aroon'
  | 'tr_vortex'
  | 'tr_linreg_slope'
  | 'tr_alligator'
  | 'tr_chandelier_exit'
  // 2. Oscillators & Volatility (14)
  | 'osc_rsi_14'
  | 'osc_stoch_rsi'
  | 'osc_mfi_14'
  | 'osc_cci_20'
  | 'osc_williams_r'
  | 'osc_roc_12'
  | 'osc_ultimate'
  | 'osc_macd'
  | 'osc_ttm_squeeze'
  | 'vol_atr_pct'
  | 'vol_hist_vol'
  | 'vol_donchian'
  | 'vol_keltner'
  | 'vol_mean_rev_z'
  // 3. Volume, VPVR & Orderflow (12)
  | 'of_vol_sma20'
  | 'of_session_vwap'
  | 'of_obv'
  | 'of_cvd'
  | 'of_delta_slope'
  | 'of_footprint_300'
  | 'of_vpvr'
  | 'of_cmf_20'
  | 'of_force_index'
  | 'of_eom_14'
  | 'of_vpin'
  | 'of_vol_climax'
  // 4. SMC, Price Action & Session (12)
  | 'smc_bos_choch'
  | 'smc_order_blocks'
  | 'smc_fvg'
  | 'smc_pivots'
  | 'smc_pdh_pdl'
  | 'smc_wick_sweep'
  | 'smc_chop_14'
  | 'smc_weis_wave'
  | 'smc_wyckoff'
  | 'smc_ict_killzone'
  | 'smc_fib_gp'
  | 'smc_mtf_align'
  // 5. Quantitative & Statistical ML (15)
  | 'ml_lorentzian_knn'
  | 'ml_kalman_filter'
  | 'ml_hmm_regime'
  | 'ml_hurst_exponent'
  | 'ml_fractal_dim'
  | 'ml_spectral_fft'
  | 'ml_wavelet_mom'
  | 'ml_btc_beta'
  | 'ml_btc_dump_guard'
  | 'ml_spot_perp_basis'
  | 'ml_funding_skew'
  | 'ml_oi_regime'
  | 'ml_obi_dom'
  | 'ml_hawkes_intensity'
  | 'ml_hybrid_weighting';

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
  signal: QuantSignalDirection;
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

function adxBreakdown(bars: QuantCandleBar[], period = 14): { adx: number; plusDi: number; minusDi: number } {
  const n = bars.length;
  if (n < period + 2) return { adx: 20, plusDi: 20, minusDi: 20 };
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
  for (let i = 1; i < n; i++) {
    adx = (adx * (period - 1) + dx[i]) / period;
  }
  const lastAtr = atrS[n - 1] || 1e-12;
  const plusDi = (pS[n - 1] / lastAtr) * 100;
  const minusDi = (mS[n - 1] / lastAtr) * 100;
  return { adx, plusDi, minusDi };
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
  const wr = Math.max(0, Math.min(1, histWr));
  const rf = Math.max(0, Math.min(1, regimeFit));
  const dynamicWeight = Number((0.6 * wr + 0.4 * rf).toFixed(4));
  return {
    id,
    name,
    cluster,
    signal,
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
// Core 65-Indicator Evaluation
// ---------------------------------------------------------------------------

export function evaluateAll65(input: Quant65Input): Quant65EvaluationResult {
  const bars = input.candlesPrimary;
  if (!bars || bars.length < 25) {
    throw new Error('At least 25 primary candles required for 65-indicator evaluation');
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
    chop14 > 61.8 ? 'NOISE_CHOP' : hurstH > 0.55 ? 'TRENDING' : hurstH < 0.45 ? 'MEAN_REVERTING' : 'NOISE_CHOP';

  const trendRegimeFit = regime === 'TRENDING' ? 0.92 : regime === 'MEAN_REVERTING' ? 0.45 : 0.25;
  const oscRegimeFit = regime === 'MEAN_REVERTING' ? 0.9 : regime === 'TRENDING' ? 0.6 : 0.3;
  const volRegimeFit = regime !== 'NOISE_CHOP' ? 0.85 : 0.4;
  const smcRegimeFit = regime === 'NOISE_CHOP' ? 0.35 : 0.88;
  const mlRegimeFit = Math.max(0.25, Math.min(0.95, 1 - Math.abs(chop14 - 45) / 100));

  const indicators: QuantIndicator65Output[] = [];

  // =========================================================================
  // 1. TREND & MOVING AVERAGES (12)
  // =========================================================================
  const clTrend: QuantClusterName = 'Trend & Moving Averages';

  // 1. EMA Ribbon (8/13/21/34/55/89/200)
  const ribbonPeriods = [8, 13, 21, 34, 55, 89, 200];
  const ribbonVals = ribbonPeriods.map((p) => {
    const s = emaSeries(closes, p);
    return s[s.length - 1];
  });
  let bullPairs = 0;
  let bearPairs = 0;
  for (let i = 0; i < ribbonVals.length - 1; i++) {
    if (ribbonVals[i] > ribbonVals[i + 1]) bullPairs++;
    else if (ribbonVals[i] < ribbonVals[i + 1]) bearPairs++;
  }
  const ribSpread = ((ribbonVals[0] - ribbonVals[ribbonVals.length - 1]) / atr14) * 0.25;
  const ribScore = clipUnit(((bullPairs - bearPairs) / 6) * 0.75 + Math.tanh(ribSpread) * 0.25);
  indicators.push(
    makeInd(
      'tr_ema_ribbon',
      'EMA Ribbon (8/13/21/34/55/89/200)',
      clTrend,
      ribScore > 0.2 ? 'BULLISH' : ribScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      ribScore,
      ribbonVals[0] - ribbonVals[ribbonVals.length - 1],
      Math.abs(ribScore) * 100,
      `Ribbon ${bullPairs}/6 bull pairs | EMA8=${ribbonVals[0].toPrecision(5)} vs EMA200=${ribbonVals[6].toPrecision(5)}`,
      getWr('tr_ema_ribbon'),
      trendRegimeFit
    )
  );

  // 2. SMA Stack (20/50/200)
  const sma20 = smaSeries(closes, 20);
  const sma50 = smaSeries(closes, 50);
  const sma200 = smaSeries(closes, Math.min(200, n));
  const s20 = sma20[n - 1];
  const s50 = sma50[n - 1];
  const s200 = sma200[n - 1];
  const smaAlign =
    (lastClose > s20 ? 1 : -1) * 0.35 + (s20 > s50 ? 1 : -1) * 0.35 + (s50 > s200 ? 1 : -1) * 0.3;
  const smaScore = clipUnit(smaAlign);
  indicators.push(
    makeInd(
      'tr_sma_stack',
      'SMA (20/50/200)',
      clTrend,
      smaScore > 0.25 ? 'BULLISH' : smaScore < -0.25 ? 'BEARISH' : 'NEUTRAL',
      smaScore,
      (lastClose - s50) / atr14,
      Math.abs(smaScore) * 100,
      `Close vs SMA20=${s20.toPrecision(5)} / SMA50=${s50.toPrecision(5)} / SMA200=${s200.toPrecision(5)}`,
      getWr('tr_sma_stack'),
      trendRegimeFit
    )
  );

  // 3. Hull MA (14)
  const wmaHalf = wmaSeries(closes, 7);
  const wmaFull = wmaSeries(closes, 14);
  const hmaRaw = wmaHalf.map((v, i) => 2 * v - wmaFull[i]);
  const hma = wmaSeries(hmaRaw, 3);
  const hmaSlopeSeries = hma.map((v, i) => (i > 0 ? (v - hma[i - 1]) / atr14 : 0));
  const { scaled: hmaScore } = zScoreLast(hmaSlopeSeries, 50);
  const hmaSig: QuantSignalDirection = hmaScore > 0.15 ? 'BULLISH' : hmaScore < -0.15 ? 'BEARISH' : 'NEUTRAL';
  indicators.push(
    makeInd(
      'tr_hull_ma',
      'Hull MA (14)',
      clTrend,
      hmaSig,
      hmaScore,
      hma[n - 1],
      Math.abs(hmaScore) * 100,
      `HMA(14)=${hma[n - 1].toPrecision(5)}, slope/ATR=${hmaSlopeSeries[n - 1].toFixed(3)}`,
      getWr('tr_hull_ma'),
      trendRegimeFit
    )
  );

  // 4. Supertrend (ATR 10, 3)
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
  indicators.push(
    makeInd(
      'tr_supertrend',
      'Supertrend (ATR 10, 3)',
      clTrend,
      stBull ? 'BULLISH' : 'BEARISH',
      stScore,
      stLine,
      Math.abs(stScore) * 100,
      `${stBull ? 'Bullish' : 'Bearish'} band @ ${stLine.toPrecision(5)} (${stDist.toFixed(2)}x ATR)`,
      getWr('tr_supertrend'),
      trendRegimeFit
    )
  );

  // 5. Ichimoku Cloud (9/26/52)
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
      'Ichimoku Cloud (9/26/52)',
      clTrend,
      ichiScore > 0.2 ? 'BULLISH' : ichiScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      ichiScore,
      spanA - spanB,
      Math.abs(ichiScore) * 100,
      `TK=${tenkan > kijun ? 'Bull' : 'Bear'}, Price ${lastClose > cloudTop ? 'Above Kumo' : lastClose < cloudBot ? 'Below Kumo' : 'Inside Kumo'}`,
      getWr('tr_ichimoku'),
      trendRegimeFit
    )
  );

  // 6. Parabolic SAR (0.02 / 0.2)
  let psarBull = closes[1] >= closes[0];
  let sar = psarBull ? lows[0] : highs[0];
  let ep = psarBull ? highs[0] : lows[0];
  let af = 0.02;
  for (let i = 1; i < n; i++) {
    sar = sar + af * (ep - sar);
    if (psarBull) {
      if (lows[i] < sar) {
        psarBull = false;
        sar = ep;
        ep = lows[i];
        af = 0.02;
      } else if (highs[i] > ep) {
        ep = highs[i];
        af = Math.min(0.2, af + 0.02);
      }
    } else {
      if (highs[i] > sar) {
        psarBull = true;
        sar = ep;
        ep = highs[i];
        af = 0.02;
      } else if (lows[i] < ep) {
        ep = lows[i];
        af = Math.min(0.2, af + 0.02);
      }
    }
  }
  const psarDist = Math.abs(lastClose - sar) / atr14;
  const psarScore = clipUnit((psarBull ? 1 : -1) * Math.min(1, 0.5 + psarDist * 0.25));
  indicators.push(
    makeInd(
      'tr_psar',
      'Parabolic SAR (0.02/0.2)',
      clTrend,
      psarBull ? 'BULLISH' : 'BEARISH',
      psarScore,
      sar,
      Math.abs(psarScore) * 100,
      `SAR=${sar.toPrecision(5)} (${psarBull ? 'Below Price' : 'Above Price'})`,
      getWr('tr_psar'),
      trendRegimeFit
    )
  );

  // 7. ADX (14) +DI/-DI
  const { adx: adx14, plusDi, minusDi } = adxBreakdown(bars, 14);
  const diDiff = plusDi - minusDi;
  const adxStrength = Math.min(1, adx14 / 40);
  const adxScore = clipUnit(Math.tanh(diDiff / 18) * (0.4 + 0.6 * adxStrength));
  const adxSig: QuantSignalDirection =
    adx14 >= 18 && diDiff > 3 ? 'BULLISH' : adx14 >= 18 && diDiff < -3 ? 'BEARISH' : 'NEUTRAL';
  indicators.push(
    makeInd(
      'tr_adx',
      'ADX (14) +DI/-DI',
      clTrend,
      adxSig,
      adxScore,
      adx14,
      Math.min(100, Math.abs(diDiff) * 2.5 + adx14 * 0.5),
      `ADX=${adx14.toFixed(1)}, +DI=${plusDi.toFixed(1)}, -DI=${minusDi.toFixed(1)}`,
      getWr('tr_adx'),
      trendRegimeFit
    )
  );

  // 8. Aroon (25) Oscillator
  const aP = Math.min(25, n);
  const aHighs = highs.slice(-aP);
  const aLows = lows.slice(-aP);
  let idxH = 0;
  let idxL = 0;
  for (let i = 1; i < aP; i++) {
    if (aHighs[i] >= aHighs[idxH]) idxH = i;
    if (aLows[i] <= aLows[idxL]) idxL = i;
  }
  const barsSinceHigh = aP - 1 - idxH;
  const barsSinceLow = aP - 1 - idxL;
  const aroonUp = ((aP - barsSinceHigh) / aP) * 100;
  const aroonDn = ((aP - barsSinceLow) / aP) * 100;
  const aroonOsc = aroonUp - aroonDn;
  const aroonScore = clipUnit(aroonOsc / 100);
  indicators.push(
    makeInd(
      'tr_aroon',
      'Aroon (25) Oscillator',
      clTrend,
      aroonOsc > 25 ? 'BULLISH' : aroonOsc < -25 ? 'BEARISH' : 'NEUTRAL',
      aroonScore,
      aroonOsc,
      Math.abs(aroonOsc),
      `Aroon Up=${aroonUp.toFixed(0)} / Down=${aroonDn.toFixed(0)}`,
      getWr('tr_aroon'),
      trendRegimeFit
    )
  );

  // 9. Vortex Indicator (14)
  const vLen = Math.min(14, n - 1);
  let vmPlus = 0;
  let vmMinus = 0;
  let vTr = 0;
  for (let i = n - vLen; i < n; i++) {
    vmPlus += Math.abs(highs[i] - lows[i - 1]);
    vmMinus += Math.abs(lows[i] - highs[i - 1]);
    vTr += Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]));
  }
  const viPlus = vTr > 1e-12 ? vmPlus / vTr : 1;
  const viMinus = vTr > 1e-12 ? vmMinus / vTr : 1;
  const viDiff = viPlus - viMinus;
  const viScore = clipUnit(viDiff * 2.5);
  indicators.push(
    makeInd(
      'tr_vortex',
      'Vortex Indicator (14)',
      clTrend,
      viDiff > 0.05 ? 'BULLISH' : viDiff < -0.05 ? 'BEARISH' : 'NEUTRAL',
      viScore,
      viDiff,
      Math.min(100, Math.abs(viDiff) * 220),
      `VI+=${viPlus.toFixed(3)} vs VI-=${viMinus.toFixed(3)}`,
      getWr('tr_vortex'),
      trendRegimeFit
    )
  );

  // 10. Linear Regression Slope (14)
  const lrRawSeries = closes.map((_, i) => (i >= 13 ? linRegSlope(closes.slice(i - 13, i + 1), 14) / Math.max(atr14Arr[i], 1e-12) : 0));
  const { rawZ: lrZ, scaled: lrScore } = zScoreLast(lrRawSeries, 50);
  indicators.push(
    makeInd(
      'tr_linreg_slope',
      'Linear Regression Slope (14)',
      clTrend,
      lrScore > 0.2 ? 'BULLISH' : lrScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      lrScore,
      lrRawSeries[n - 1],
      Math.abs(lrScore) * 100,
      `14-bar LinReg slope/ATR=${lrRawSeries[n - 1].toFixed(3)} (Z=${lrZ >= 0 ? '+' : ''}${lrZ.toFixed(2)}σ)`,
      getWr('tr_linreg_slope'),
      trendRegimeFit
    )
  );

  // 11. Williams Alligator (13/8/5)
  const medPrice = bars.map((b) => (b.high + b.low) / 2);
  const jawArr = smaSeries(medPrice, 13);
  const teethArr = smaSeries(medPrice, 8);
  const lipsArr = smaSeries(medPrice, 5);
  const jaw = jawArr[Math.max(0, n - 9)];
  const teeth = teethArr[Math.max(0, n - 6)];
  const lips = lipsArr[Math.max(0, n - 4)];
  const gatorRaw = lips > teeth && teeth > jaw ? 1 : lips < teeth && teeth < jaw ? -1 : Math.tanh((lips - jaw) / atr14);
  const gatorScore = clipUnit(gatorRaw);
  indicators.push(
    makeInd(
      'tr_alligator',
      'Williams Alligator (13/8/5)',
      clTrend,
      gatorScore > 0.35 ? 'BULLISH' : gatorScore < -0.35 ? 'BEARISH' : 'NEUTRAL',
      gatorScore,
      lips - jaw,
      Math.abs(gatorScore) * 100,
      `Lips=${lips.toPrecision(5)} / Teeth=${teeth.toPrecision(5)} / Jaw=${jaw.toPrecision(5)}`,
      getWr('tr_alligator'),
      trendRegimeFit
    )
  );

  // 12. Chandelier Exit (ATR 22, 3.0) — strictly flips BEARISH if price drops below Long Stop
  const ceAtrArr = atrSeries(bars, 22);
  const ceAtr = ceAtrArr[n - 1];
  const hh22 = Math.max(...highs.slice(-Math.min(22, n)));
  const ll22 = Math.min(...lows.slice(-Math.min(22, n)));
  const ceLongStop = hh22 - 3.0 * ceAtr;
  const ceShortStop = ll22 + 3.0 * ceAtr;
  let ceSig: QuantSignalDirection;
  let ceScore: number;
  if (lastClose < ceLongStop) {
    ceSig = 'BEARISH';
    ceScore = clipUnit(-Math.max(0.65, Math.min(1, ((ceLongStop - lastClose) / ceAtr) * 0.5 + 0.65)));
  } else if (lastClose > ceShortStop) {
    ceSig = 'BULLISH';
    ceScore = clipUnit(Math.max(0.65, Math.min(1, ((lastClose - ceShortStop) / ceAtr) * 0.5 + 0.65)));
  } else {
    ceSig = 'BULLISH';
    ceScore = clipUnit(0.45 + Math.min(0.4, ((lastClose - ceLongStop) / ceAtr) * 0.15));
  }
  indicators.push(
    makeInd(
      'tr_chandelier_exit',
      'Chandelier Exit (ATR 22, 3.0)',
      clTrend,
      ceSig,
      ceScore,
      ceLongStop,
      Math.abs(ceScore) * 100,
      `Close=${lastClose.toPrecision(5)} vs LongStop=${ceLongStop.toPrecision(5)} / ShortStop=${ceShortStop.toPrecision(5)}`,
      getWr('tr_chandelier_exit'),
      trendRegimeFit
    )
  );

  // =========================================================================
  // 2. OSCILLATORS & VOLATILITY (14)
  // =========================================================================
  const clOsc: QuantClusterName = 'Oscillators & Volatility';

  // 13. RSI (14)
  const rsi14Arr = rsiSeries(closes, 14);
  const rsi14 = rsi14Arr[n - 1];
  const rsiScore = clipUnit((rsi14 - 50) / 25);
  indicators.push(
    makeInd(
      'osc_rsi_14',
      'RSI (14)',
      clOsc,
      rsi14 >= 55 ? 'BULLISH' : rsi14 <= 45 ? 'BEARISH' : 'NEUTRAL',
      rsiScore,
      rsi14,
      Math.min(100, Math.abs(rsi14 - 50) * 2.4),
      `RSI(14)=${rsi14.toFixed(1)}`,
      getWr('osc_rsi_14'),
      oscRegimeFit
    )
  );

  // 14. Stochastic RSI (14,3,3)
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
  const stochScore = clipUnit((stochK - 50) / 40 + (stochK - stochD) / 50);
  indicators.push(
    makeInd(
      'osc_stoch_rsi',
      'Stochastic RSI (14,3,3)',
      clOsc,
      stochK > stochD && stochK > 50 ? 'BULLISH' : stochK < stochD && stochK < 50 ? 'BEARISH' : 'NEUTRAL',
      stochScore,
      stochK,
      Math.abs(stochScore) * 100,
      `%K=${stochK.toFixed(1)} / %D=${stochD.toFixed(1)}`,
      getWr('osc_stoch_rsi'),
      oscRegimeFit
    )
  );

  // 15. MFI (14)
  const tpArr = bars.map((b) => (b.high + b.low + b.close) / 3);
  let posMf = 0;
  let negMf = 0;
  for (let i = Math.max(1, n - 14); i < n; i++) {
    const rawMf = tpArr[i] * volumes[i];
    if (tpArr[i] > tpArr[i - 1]) posMf += rawMf;
    else if (tpArr[i] < tpArr[i - 1]) negMf += rawMf;
  }
  const mfi14 = negMf <= 1e-12 ? 100 : 100 - 100 / (1 + posMf / negMf);
  const mfiScore = clipUnit((mfi14 - 50) / 28);
  indicators.push(
    makeInd(
      'osc_mfi_14',
      'Money Flow Index (MFI 14)',
      clOsc,
      mfi14 >= 55 ? 'BULLISH' : mfi14 <= 45 ? 'BEARISH' : 'NEUTRAL',
      mfiScore,
      mfi14,
      Math.min(100, Math.abs(mfi14 - 50) * 2.2),
      `MFI(14)=${mfi14.toFixed(1)}`,
      getWr('osc_mfi_14'),
      oscRegimeFit
    )
  );

  // 16. CCI (20)
  const tpWin = tpArr.slice(-Math.min(20, n));
  const tpSma = mean(tpWin);
  const mad = mean(tpWin.map((v) => Math.abs(v - tpSma)));
  const cci20 = mad > 1e-12 ? (tpArr[n - 1] - tpSma) / (0.015 * mad) : 0;
  const cciScore = clipUnit(cci20 / 160);
  indicators.push(
    makeInd(
      'osc_cci_20',
      'CCI (20)',
      clOsc,
      cci20 > 60 ? 'BULLISH' : cci20 < -60 ? 'BEARISH' : 'NEUTRAL',
      cciScore,
      cci20,
      Math.min(100, Math.abs(cci20) / 2),
      `CCI(20)=${cci20.toFixed(1)}`,
      getWr('osc_cci_20'),
      oscRegimeFit
    )
  );

  // 17. Williams %R (14)
  const wrH = Math.max(...highs.slice(-Math.min(14, n)));
  const wrL = Math.min(...lows.slice(-Math.min(14, n)));
  const willR = wrH - wrL > 1e-12 ? ((wrH - lastClose) / (wrH - wrL)) * -100 : -50;
  const wrScore = clipUnit((willR + 50) / 40);
  indicators.push(
    makeInd(
      'osc_williams_r',
      'Williams %R (14)',
      clOsc,
      willR > -35 ? 'BULLISH' : willR < -65 ? 'BEARISH' : 'NEUTRAL',
      wrScore,
      willR,
      Math.min(100, Math.abs(willR + 50) * 2),
      `%R(14)=${willR.toFixed(1)}`,
      getWr('osc_williams_r'),
      oscRegimeFit
    )
  );

  // 18. Rate of Change (ROC 12)
  const rocSeries = closes.map((c, i) => (i >= 12 && closes[i - 12] > 0 ? ((c - closes[i - 12]) / closes[i - 12]) * 100 : 0));
  const { rawZ: rocZ, scaled: rocScore } = zScoreLast(rocSeries, 50);
  indicators.push(
    makeInd(
      'osc_roc_12',
      'Rate of Change (ROC 12)',
      clOsc,
      rocScore > 0.2 ? 'BULLISH' : rocScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      rocScore,
      rocSeries[n - 1],
      Math.abs(rocScore) * 100,
      `ROC(12)=${rocSeries[n - 1].toFixed(2)}% (Z=${rocZ >= 0 ? '+' : ''}${rocZ.toFixed(2)}σ)`,
      getWr('osc_roc_12'),
      oscRegimeFit
    )
  );

  // 19. Ultimate Oscillator (7/14/28)
  const bpArr = bars.map((b, i) => {
    const pc = i > 0 ? bars[i - 1].close : b.open;
    return b.close - Math.min(b.low, pc);
  });
  const trUoArr = bars.map((b, i) => {
    const pc = i > 0 ? bars[i - 1].close : b.open;
    return Math.max(b.high, pc) - Math.min(b.low, pc);
  });
  const avgRatio = (len: number) => {
    const bpSum = bpArr.slice(-Math.min(len, n)).reduce((a, b) => a + b, 0);
    const trSum = trUoArr.slice(-Math.min(len, n)).reduce((a, b) => a + b, 0);
    return trSum > 1e-12 ? bpSum / trSum : 0.5;
  };
  const uo = 100 * ((4 * avgRatio(7) + 2 * avgRatio(14) + avgRatio(28)) / 7);
  const uoScore = clipUnit((uo - 50) / 22);
  indicators.push(
    makeInd(
      'osc_ultimate',
      'Ultimate Oscillator (7/14/28)',
      clOsc,
      uo > 55 ? 'BULLISH' : uo < 45 ? 'BEARISH' : 'NEUTRAL',
      uoScore,
      uo,
      Math.min(100, Math.abs(uo - 50) * 2.5),
      `UO=${uo.toFixed(1)}`,
      getWr('osc_ultimate'),
      oscRegimeFit
    )
  );

  // 20. MACD (12, 26, 9)
  const ema12 = emaSeries(closes, 12);
  const ema26 = emaSeries(closes, 26);
  const macdLine = ema12.map((v, i) => v - ema26[i]);
  const macdSig = emaSeries(macdLine, 9);
  const macdHist = macdLine.map((v, i) => v - macdSig[i]);
  const { rawZ: macdZ, scaled: macdScore } = zScoreLast(macdHist, 50);
  indicators.push(
    makeInd(
      'osc_macd',
      'MACD (12, 26, 9)',
      clOsc,
      macdHist[n - 1] > 0 && macdHist[n - 1] >= macdHist[Math.max(0, n - 2)]
        ? 'BULLISH'
        : macdHist[n - 1] < 0 && macdHist[n - 1] <= macdHist[Math.max(0, n - 2)]
        ? 'BEARISH'
        : 'NEUTRAL',
      macdScore,
      macdHist[n - 1],
      Math.abs(macdScore) * 100,
      `Hist=${macdHist[n - 1].toPrecision(4)}, Z=${macdZ >= 0 ? '+' : ''}${macdZ.toFixed(2)}σ`,
      getWr('osc_macd'),
      oscRegimeFit
    )
  );

  // 21. TTM Squeeze (BB 20,2 vs KC 20,1.5 + Momentum Slope)
  const bbMid = sma20[n - 1];
  const bbStd = stdDev(closes.slice(-Math.min(20, n)));
  const bbUpper = bbMid + 2 * bbStd;
  const bbLower = bbMid - 2 * bbStd;
  const kcMid = emaSeries(closes, 20)[n - 1];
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
      'TTM Squeeze (BB vs KC)',
      clOsc,
      ttmScore > 0.2 ? 'BULLISH' : ttmScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      ttmScore,
      squeezeOn ? 1 : 0,
      Math.abs(ttmScore) * 100,
      `${squeezeOn ? 'SQUEEZE ON (Compression)' : 'SQUEEZE FIRED'} | Mom=${ttmMomSeries[n - 1].toPrecision(4)}`,
      getWr('osc_ttm_squeeze'),
      volRegimeFit
    )
  );

  // 22. ATR% Volatility Ratio
  const atrPctSeries = atr14Arr.map((a, i) => (closes[i] > 0 ? (a / closes[i]) * 100 : 0));
  const atrPct = atrPctSeries[n - 1];
  const { rawZ: atrZ } = zScoreLast(atrPctSeries, 50);
  const priceDir = lastClose >= opens[n - 1] ? 1 : -1;
  const atrScore = clipUnit(priceDir * Math.min(1, Math.max(0, (atrZ + 1) / 3)));
  indicators.push(
    makeInd(
      'vol_atr_pct',
      'ATR% Volatility Ratio',
      clOsc,
      atrZ > 0.25 ? (priceDir > 0 ? 'BULLISH' : 'BEARISH') : 'NEUTRAL',
      atrScore,
      atrPct,
      Math.min(100, Math.abs(atrZ) * 45),
      `ATR%=${atrPct.toFixed(2)}% (Z=${atrZ >= 0 ? '+' : ''}${atrZ.toFixed(2)}σ)`,
      getWr('vol_atr_pct'),
      volRegimeFit
    )
  );

  // 23. Historical Volatility (20-bar annualized)
  const logRets = closes.map((c, i) => (i > 0 ? Math.log(Math.max(c, 1e-12) / Math.max(closes[i - 1], 1e-12)) : 0));
  const hv20Series = logRets.map((_, i) => stdDev(logRets.slice(Math.max(1, i - 19), i + 1)) * Math.sqrt(35040) * 100);
  const { rawZ: hvZ } = zScoreLast(hv20Series, 50);
  const hvScore = clipUnit(priceDir * Math.min(1, Math.max(0, 0.5 + hvZ * 0.25)));
  indicators.push(
    makeInd(
      'vol_hist_vol',
      'Historical Volatility (20)',
      clOsc,
      hvZ > 0.3 ? (priceDir > 0 ? 'BULLISH' : 'BEARISH') : 'NEUTRAL',
      hvScore,
      hv20Series[n - 1],
      Math.min(100, Math.abs(hvZ) * 45),
      `HV(20)=${hv20Series[n - 1].toFixed(1)}% ann. (Z=${hvZ >= 0 ? '+' : ''}${hvZ.toFixed(2)}σ)`,
      getWr('vol_hist_vol'),
      volRegimeFit
    )
  );

  // 24. Donchian Channels (20)
  const dcHigh = Math.max(...highs.slice(-Math.min(20, n)));
  const dcLow = Math.min(...lows.slice(-Math.min(20, n)));
  const dcPos = dcHigh - dcLow > 1e-12 ? ((lastClose - dcLow) / (dcHigh - dcLow)) * 2 - 1 : 0;
  indicators.push(
    makeInd(
      'vol_donchian',
      'Donchian Channels (20)',
      clOsc,
      dcPos > 0.4 ? 'BULLISH' : dcPos < -0.4 ? 'BEARISH' : 'NEUTRAL',
      clipUnit(dcPos),
      (dcPos + 1) * 50,
      Math.abs(dcPos) * 100,
      `RangePos=${((dcPos + 1) * 50).toFixed(1)}% [${dcLow.toPrecision(5)}–${dcHigh.toPrecision(5)}]`,
      getWr('vol_donchian'),
      trendRegimeFit
    )
  );

  // 25. Keltner Channels (20, 1.5)
  const kcPos = kcUpper - kcLower > 1e-12 ? ((lastClose - kcMid) / (1.5 * atr20)) : 0;
  const kcScore = clipUnit(kcPos);
  indicators.push(
    makeInd(
      'vol_keltner',
      'Keltner Channels (20, 1.5)',
      clOsc,
      kcScore > 0.35 ? 'BULLISH' : kcScore < -0.35 ? 'BEARISH' : 'NEUTRAL',
      kcScore,
      kcMid,
      Math.abs(kcScore) * 100,
      `Close vs KC Mid=${kcMid.toPrecision(5)} (${kcPos >= 0 ? '+' : ''}${kcPos.toFixed(2)}x KC)`,
      getWr('vol_keltner'),
      volRegimeFit
    )
  );

  // 26. Mean-Reversion Z-Score (20) — Flag Z > +2.0σ on High Volume as OVEREXTENDED / ANTI-CHASE
  const zPrice20 = bbStd > 1e-12 ? (lastClose - bbMid) / bbStd : 0;
  const volSma20Arr = smaSeries(volumes, 20);
  const volRatioNow = volSma20Arr[n - 1] > 1e-12 ? volumes[n - 1] / volSma20Arr[n - 1] : 1;
  const overextendedAntiChase = zPrice20 > 2.0 && volRatioNow >= 1.5;
  const oversoldBounce = zPrice20 < -2.0 && volRatioNow >= 1.5;
  let mrSig: QuantSignalDirection = 'NEUTRAL';
  let mrScore = clipUnit(-zPrice20 / 2.5);
  if (overextendedAntiChase) {
    mrSig = 'BEARISH';
    mrScore = -0.85;
  } else if (oversoldBounce) {
    mrSig = 'BULLISH';
    mrScore = 0.85;
  } else if (zPrice20 > 0.5) {
    mrSig = 'BULLISH';
    mrScore = clipUnit(zPrice20 / 2.0);
  } else if (zPrice20 < -0.5) {
    mrSig = 'BEARISH';
    mrScore = clipUnit(zPrice20 / 2.0);
  }
  indicators.push(
    makeInd(
      'vol_mean_rev_z',
      'Mean-Reversion Z-Score (20)',
      clOsc,
      mrSig,
      mrScore,
      zPrice20,
      Math.min(100, Math.abs(zPrice20) * 45),
      overextendedAntiChase
        ? `OVEREXTENDED / ANTI-CHASE: Z=+${zPrice20.toFixed(2)}σ on ${volRatioNow.toFixed(2)}x vol`
        : oversoldBounce
        ? `OVERSOLD SNAPBACK: Z=${zPrice20.toFixed(2)}σ on ${volRatioNow.toFixed(2)}x vol`
        : `Price Z(20)=${zPrice20 >= 0 ? '+' : ''}${zPrice20.toFixed(2)}σ`,
      getWr('vol_mean_rev_z'),
      oscRegimeFit,
      { overextendedAntiChase }
    )
  );

  // =========================================================================
  // 3. VOLUME, VPVR & ORDERFLOW (12)
  // =========================================================================
  const clFlow: QuantClusterName = 'Volume, VPVR & Orderflow';

  // 27. Volume vs 20-SMA
  const dirSign = lastClose >= opens[n - 1] ? 1 : -1;
  const volSmaScore = clipUnit(dirSign * Math.min(1, Math.max(0, (volRatioNow - 0.7) / 1.3)));
  indicators.push(
    makeInd(
      'of_vol_sma20',
      'Volume vs 20-SMA',
      clFlow,
      volRatioNow >= 1.2 ? (dirSign > 0 ? 'BULLISH' : 'BEARISH') : 'NEUTRAL',
      volSmaScore,
      volRatioNow,
      Math.min(100, volRatioNow * 50),
      `Vol=${volRatioNow.toFixed(2)}x 20-SMA (${dirSign > 0 ? 'Bull Bar' : 'Bear Bar'})`,
      getWr('of_vol_sma20'),
      volRegimeFit
    )
  );

  // 28. Session VWAP & ±2σ Bands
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
    vv > 1e-12
      ? sessBars.reduce((acc, b) => acc + b.volume * ((b.high + b.low + b.close) / 3 - vwap) ** 2, 0) / vv
      : 0;
  const vwapSd = Math.max(Math.sqrt(vwapVar), 1e-12);
  const vwapZ = (lastClose - vwap) / vwapSd;
  const vwapScore = clipUnit(vwapZ > 2 ? -0.65 : vwapZ < -2 ? 0.65 : vwapZ / 2);
  indicators.push(
    makeInd(
      'of_session_vwap',
      'Session VWAP & ±2σ Bands',
      clFlow,
      vwapScore > 0.2 ? 'BULLISH' : vwapScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      vwapScore,
      vwap,
      Math.min(100, Math.abs(vwapZ) * 45),
      `VWAP=${vwap.toPrecision(5)}, Deviation=${vwapZ >= 0 ? '+' : ''}${vwapZ.toFixed(2)}σ`,
      getWr('of_session_vwap'),
      volRegimeFit
    )
  );

  // 29. On-Balance Volume (OBV)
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
      'On-Balance Volume (OBV)',
      clFlow,
      obvScore > 0.2 ? 'BULLISH' : obvScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      obvScore,
      obvZ,
      Math.abs(obvScore) * 100,
      `OBV vs EMA20 Z=${obvZ >= 0 ? '+' : ''}${obvZ.toFixed(2)}σ`,
      getWr('of_obv'),
      volRegimeFit
    )
  );

  // 30. Cumulative Volume Delta (CVD) & 31. Net Delta 5-Bar Slope
  const hasRealTaker = bars.some((b) => typeof b.takerBuyBaseVol === 'number' && Number.isFinite(b.takerBuyBaseVol));
  const hasAgg = Array.isArray(input.aggTrades) && input.aggTrades.length > 0;
  if (!hasRealTaker && !hasAgg) {
    indicators.push(
      makeInd('of_cvd', 'Cumulative Volume Delta (CVD)', clFlow, 'DATA_UNAVAILABLE', null, null, null, 'DATA_UNAVAILABLE: Real taker/aggTrade stream unavailable', getWr('of_cvd'), volRegimeFit),
      makeInd('of_delta_slope', 'Net Delta 5-Bar Slope', clFlow, 'DATA_UNAVAILABLE', null, null, null, 'DATA_UNAVAILABLE: Real taker delta unavailable', getWr('of_delta_slope'), volRegimeFit)
    );
  } else {
    const barDeltas = bars.map((b) => {
      if (typeof b.takerBuyBaseVol === 'number' && Number.isFinite(b.takerBuyBaseVol)) {
        return 2 * b.takerBuyBaseVol - b.volume;
      }
      const sp = b.high - b.low;
      return sp > 1e-12 ? ((b.close - b.open) / sp) * b.volume : 0;
    });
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

    indicators.push(
      makeInd(
        'of_cvd',
        'Cumulative Volume Delta (CVD)',
        clFlow,
        cvdScore > 0.2 ? 'BULLISH' : cvdScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
        cvdScore,
        cvdZ,
        Math.abs(cvdScore) * 100,
        `CVD Spread Z=${cvdZ >= 0 ? '+' : ''}${cvdZ.toFixed(2)}σ`,
        getWr('of_cvd'),
        volRegimeFit
      ),
      makeInd(
        'of_delta_slope',
        'Net Delta 5-Bar Slope',
        clFlow,
        dsScore > 0.2 ? 'BULLISH' : dsScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
        dsScore,
        dsZ,
        Math.abs(dsScore) * 100,
        `5-bar Delta Slope Z=${dsZ >= 0 ? '+' : ''}${dsZ.toFixed(2)}σ`,
        getWr('of_delta_slope'),
        volRegimeFit
      )
    );
  }

  // 32. Footprint 300% Stacked Imbalance (Requires real AggTrades)
  if (hasAgg && input.aggTrades!.length >= 25) {
    const trades = input.aggTrades!;
    const minP = Math.min(...trades.map((t) => t.price));
    const maxP = Math.max(...trades.map((t) => t.price));
    const step = Math.max((maxP - minP) / 20, lastClose * 0.0002, 1e-8);
    const levels = new Map<number, { bid: number; ask: number }>();
    for (const t of trades) {
      const bucket = Math.round(t.price / step);
      const cur = levels.get(bucket) || { bid: 0, ask: 0 };
      if (t.isBuyerMaker) cur.bid += t.qty;
      else cur.ask += t.qty;
      levels.set(bucket, cur);
    }
    const sortedBuckets = Array.from(levels.keys()).sort((a, b) => a - b);
    let maxBullStack = 0;
    let maxBearStack = 0;
    let curBull = 0;
    let curBear = 0;
    for (let i = 0; i < sortedBuckets.length - 1; i++) {
      const curL = levels.get(sortedBuckets[i])!;
      const nxtL = levels.get(sortedBuckets[i + 1])!;
      if (nxtL.ask >= Math.max(curL.bid, 1e-6) * 3) {
        curBull++;
        maxBullStack = Math.max(maxBullStack, curBull);
      } else curBull = 0;
      if (curL.bid >= Math.max(nxtL.ask, 1e-6) * 3) {
        curBear++;
        maxBearStack = Math.max(maxBearStack, curBear);
      } else curBear = 0;
    }
    const fpRaw = maxBullStack - maxBearStack;
    const fpScore = clipUnit(fpRaw / 3);
    indicators.push(
      makeInd(
        'of_footprint_300',
        'Footprint 300% Stacked Imbalance',
        clFlow,
        maxBullStack >= 2 && maxBullStack > maxBearStack
          ? 'BULLISH'
          : maxBearStack >= 2 && maxBearStack > maxBullStack
          ? 'BEARISH'
          : 'NEUTRAL',
        fpScore,
        fpRaw,
        Math.min(100, Math.max(maxBullStack, maxBearStack) * 33),
        `AggTrades(${trades.length}): BullStack=${maxBullStack}, BearStack=${maxBearStack}`,
        getWr('of_footprint_300'),
        volRegimeFit
      )
    );
  } else {
    indicators.push(
      makeInd(
        'of_footprint_300',
        'Footprint 300% Stacked Imbalance',
        clFlow,
        'DATA_UNAVAILABLE',
        null,
        null,
        null,
        'DATA_UNAVAILABLE: Live AggTrades feed required for diagonal footprint imbalance',
        getWr('of_footprint_300'),
        volRegimeFit
      )
    );
  }

  // 33. VPVR (POC / VAH / VAL)
  const vpStart = Math.max(0, n - 120);
  const vpBars = bars.slice(vpStart);
  const vpLow = Math.min(...vpBars.map((b) => b.low));
  const vpHigh = Math.max(...vpBars.map((b) => b.high));
  const bins = 24;
  const binVol = new Array<number>(bins).fill(0);
  const binSpan = Math.max(vpHigh - vpLow, 1e-12);
  for (const b of vpBars) {
    const idx = Math.min(bins - 1, Math.max(0, Math.floor((((b.high + b.low + b.close) / 3 - vpLow) / binSpan) * bins)));
    binVol[idx] += b.volume;
  }
  let pocIdx = 0;
  for (let i = 1; i < bins; i++) if (binVol[i] > binVol[pocIdx]) pocIdx = i;
  const totalVpVol = binVol.reduce((a, b) => a + b, 0);
  let vaVol = binVol[pocIdx];
  let loI = pocIdx;
  let hiI = pocIdx;
  while (vaVol < totalVpVol * 0.7 && (loI > 0 || hiI < bins - 1)) {
    const downV = loI > 0 ? binVol[loI - 1] : -1;
    const upV = hiI < bins - 1 ? binVol[hiI + 1] : -1;
    if (upV >= downV && hiI < bins - 1) {
      hiI++;
      vaVol += binVol[hiI];
    } else if (loI > 0) {
      loI--;
      vaVol += binVol[loI];
    } else break;
  }
  const binPrice = (idx: number) => vpLow + ((idx + 0.5) / bins) * binSpan;
  const pocPrice = binPrice(pocIdx);
  const vahPrice = binPrice(hiI);
  const valPrice = binPrice(loI);
  const vpDist = (lastClose - pocPrice) / atr14;
  const vpScore = clipUnit(Math.tanh(vpDist * 0.6));
  indicators.push(
    makeInd(
      'of_vpvr',
      'VPVR (POC / VAH / VAL)',
      clFlow,
      lastClose > vahPrice ? 'BULLISH' : lastClose < valPrice ? 'BEARISH' : vpScore > 0.2 ? 'BULLISH' : vpScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      vpScore,
      pocPrice,
      Math.min(100, Math.abs(vpScore) * 100),
      `POC=${pocPrice.toPrecision(5)} | VAL=${valPrice.toPrecision(5)} | VAH=${vahPrice.toPrecision(5)}`,
      getWr('of_vpvr'),
      volRegimeFit
    )
  );

  // 34. Chaikin Money Flow (CMF 20)
  let mfVol = 0;
  let vSum20 = 0;
  for (let i = Math.max(0, n - 20); i < n; i++) {
    const sp = highs[i] - lows[i];
    const mfm = sp > 1e-12 ? ((closes[i] - lows[i]) - (highs[i] - closes[i])) / sp : 0;
    mfVol += mfm * volumes[i];
    vSum20 += volumes[i];
  }
  const cmf20 = vSum20 > 1e-12 ? mfVol / vSum20 : 0;
  const cmfScore = clipUnit(cmf20 * 2.5);
  indicators.push(
    makeInd(
      'of_cmf_20',
      'Chaikin Money Flow (20)',
      clFlow,
      cmf20 > 0.08 ? 'BULLISH' : cmf20 < -0.08 ? 'BEARISH' : 'NEUTRAL',
      cmfScore,
      cmf20,
      Math.min(100, Math.abs(cmf20) * 280),
      `CMF(20)=${cmf20 >= 0 ? '+' : ''}${cmf20.toFixed(3)}`,
      getWr('of_cmf_20'),
      volRegimeFit
    )
  );

  // 35. Force Index (13)
  const rawForce = closes.map((c, i) => (i > 0 ? (c - closes[i - 1]) * volumes[i] : 0));
  const force13 = emaSeries(rawForce, 13);
  const { rawZ: fiZ, scaled: fiScore } = zScoreLast(force13, 50);
  indicators.push(
    makeInd(
      'of_force_index',
      'Force Index (13)',
      clFlow,
      fiScore > 0.2 ? 'BULLISH' : fiScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      fiScore,
      fiZ,
      Math.abs(fiScore) * 100,
      `Force(13) Z=${fiZ >= 0 ? '+' : ''}${fiZ.toFixed(2)}σ`,
      getWr('of_force_index'),
      volRegimeFit
    )
  );

  // 36. Ease of Movement (14)
  const eomRaw = bars.map((b, i) => {
    if (i === 0) return 0;
    const dm = (b.high + b.low) / 2 - (bars[i - 1].high + bars[i - 1].low) / 2;
    const br = b.high - b.low > 1e-12 ? (b.volume / 1e6) / (b.high - b.low) : 1;
    return br > 1e-12 ? dm / br : 0;
  });
  const eom14 = smaSeries(eomRaw, 14);
  const { rawZ: eomZ, scaled: eomScore } = zScoreLast(eom14, 50);
  indicators.push(
    makeInd(
      'of_eom_14',
      'Ease of Movement (14)',
      clFlow,
      eomScore > 0.2 ? 'BULLISH' : eomScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      eomScore,
      eomZ,
      Math.abs(eomScore) * 100,
      `EoM(14) Z=${eomZ >= 0 ? '+' : ''}${eomZ.toFixed(2)}σ`,
      getWr('of_eom_14'),
      volRegimeFit
    )
  );

  // 37. VPIN Informed Flow
  if (hasAgg && input.aggTrades!.length >= 50) {
    const trades = input.aggTrades!;
    const totQty = trades.reduce((s, t) => s + t.qty, 0);
    const vBucket = Math.max(totQty / 10, 1e-6);
    const imbList: number[] = [];
    let bV = 0;
    let sV = 0;
    let cur = 0;
    for (const t of trades) {
      if (t.isBuyerMaker) sV += t.qty;
      else bV += t.qty;
      cur += t.qty;
      if (cur >= vBucket) {
        imbList.push(Math.abs(bV - sV) / Math.max(bV + sV, 1e-9));
        bV = 0;
        sV = 0;
        cur = 0;
      }
    }
    const vpin = imbList.length ? mean(imbList) : 0.3;
    const netBuy = trades.reduce((s, t) => s + (t.isBuyerMaker ? -t.qty : t.qty), 0);
    const signV = netBuy >= 0 ? 1 : -1;
    const vpinScore = clipUnit(signV * Math.min(1, vpin * 1.4));
    indicators.push(
      makeInd(
        'of_vpin',
        'VPIN Informed Flow',
        clFlow,
        vpin > 0.35 ? (signV > 0 ? 'BULLISH' : 'BEARISH') : 'NEUTRAL',
        vpinScore,
        vpin,
        vpin * 100,
        `VPIN=${vpin.toFixed(3)} (${signV > 0 ? 'Buy-Toxicity' : 'Sell-Toxicity'})`,
        getWr('of_vpin'),
        volRegimeFit
      )
    );
  } else {
    indicators.push(
      makeInd(
        'of_vpin',
        'VPIN Informed Flow',
        clFlow,
        'DATA_UNAVAILABLE',
        null,
        null,
        null,
        'DATA_UNAVAILABLE: Live AggTrades buckets required for VPIN toxicity',
        getWr('of_vpin'),
        volRegimeFit
      )
    );
  }

  // 38. Volume Climax Detector
  const climaxThresh = 2.2;
  const isClimax = volRatioNow >= climaxThresh;
  const climaxScore = clipUnit(isClimax ? dirSign * 0.9 : dirSign * Math.max(0, volRatioNow - 1) * 0.45);
  indicators.push(
    makeInd(
      'of_vol_climax',
      'Volume Climax Detector',
      clFlow,
      isClimax ? (dirSign > 0 ? 'BULLISH' : 'BEARISH') : 'NEUTRAL',
      climaxScore,
      volRatioNow,
      Math.min(100, (volRatioNow / climaxThresh) * 85),
      `${isClimax ? 'CLIMAX SURGE' : 'Normal'}: ${volRatioNow.toFixed(2)}x 20-bar avg`,
      getWr('of_vol_climax'),
      volRegimeFit
    )
  );

  // =========================================================================
  // 4. SMC, PRICE ACTION & SESSION (12)
  // =========================================================================
  const clSmc: QuantClusterName = 'SMC, Price Action & Session';

  // 39. Swing High/Low BOS & CHoCH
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
  const bosScore = bosBull ? 0.88 : bosBear ? -0.88 : clipUnit(((lastClose - (lastSwingH + lastSwingL) / 2) / Math.max(lastSwingH - lastSwingL, atr14)) * 1.4);
  indicators.push(
    makeInd(
      'smc_bos_choch',
      'Swing BOS & CHoCH',
      clSmc,
      bosBull ? 'BULLISH' : bosBear ? 'BEARISH' : bosScore > 0.2 ? 'BULLISH' : bosScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      bosScore,
      lastClose - (lastSwingH + lastSwingL) / 2,
      Math.abs(bosScore) * 100,
      `${bosBull ? 'BOS Bullish Break' : bosBear ? 'BOS Bearish Break' : 'Inside Swing'} [L=${lastSwingL.toPrecision(5)}, H=${lastSwingH.toPrecision(5)}]`,
      getWr('smc_bos_choch'),
      smcRegimeFit
    )
  );

  // 40. Unmitigated Order Blocks (verified unmitigated up to current/sliced bar)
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
  let obScore = 0;
  for (const ob of bullObs) {
    if (lows[n - 1] <= ob.high * 1.003 && lastClose >= ob.low) obScore += 0.65;
  }
  for (const ob of bearObs) {
    if (highs[n - 1] >= ob.low * 0.997 && lastClose <= ob.high) obScore -= 0.65;
  }
  if (obScore === 0) obScore = clipUnit((bullObs.length - bearObs.length) * 0.28);
  obScore = clipUnit(obScore);
  indicators.push(
    makeInd(
      'smc_order_blocks',
      'Unmitigated Order Blocks',
      clSmc,
      obScore > 0.2 ? 'BULLISH' : obScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      obScore,
      bullObs.length - bearObs.length,
      Math.abs(obScore) * 100,
      `Unmitigated OB: ${bullObs.length} Bull / ${bearObs.length} Bear`,
      getWr('smc_order_blocks'),
      smcRegimeFit
    )
  );

  // 41. Unmitigated Fair Value Gaps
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
  const bullFvg = unmitigatedFvgs.filter((f) => f.type === 'BULL_FVG');
  const bearFvg = unmitigatedFvgs.filter((f) => f.type === 'BEAR_FVG');
  const fvgScore = clipUnit((bullFvg.length - bearFvg.length) * 0.35);
  indicators.push(
    makeInd(
      'smc_fvg',
      'Unmitigated Fair Value Gaps',
      clSmc,
      fvgScore > 0.2 ? 'BULLISH' : fvgScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      fvgScore,
      bullFvg.length - bearFvg.length,
      Math.abs(fvgScore) * 100,
      `Open FVGs: ${bullFvg.length} Bull / ${bearFvg.length} Bear`,
      getWr('smc_fvg'),
      smcRegimeFit
    )
  );

  // 42. Daily Institutional Pivots & 43. PDH/PDL Sweep Guard
  const prevWin = bars.slice(Math.max(0, n - 192), Math.max(0, n - 96));
  const pivSrc = prevWin.length >= 10 ? prevWin : bars.slice(0, Math.max(10, Math.floor(n / 2)));
  const pdh = Math.max(...pivSrc.map((b) => b.high));
  const pdl = Math.min(...pivSrc.map((b) => b.low));
  const pdc = pivSrc[pivSrc.length - 1].close;
  const pp = (pdh + pdl + pdc) / 3;
  const r1 = 2 * pp - pdl;
  const s1 = 2 * pp - pdh;
  const pivScore = clipUnit((lastClose - pp) / Math.max(r1 - pp, atr14));
  indicators.push(
    makeInd(
      'smc_pivots',
      'Daily Institutional Pivots',
      clSmc,
      pivScore > 0.2 ? 'BULLISH' : pivScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      pivScore,
      pp,
      Math.abs(pivScore) * 100,
      `P=${pp.toPrecision(5)} | S1=${s1.toPrecision(5)} | R1=${r1.toPrecision(5)}`,
      getWr('smc_pivots'),
      smcRegimeFit
    )
  );

  const pdhSweptRej = highs[n - 1] > pdh && lastClose < pdh;
  const pdlSweptRej = lows[n - 1] < pdl && lastClose > pdl;
  const pdScore = pdlSweptRej ? 0.9 : pdhSweptRej ? -0.9 : clipUnit(((lastClose - pp) / Math.max(pdh - pdl, atr14)) * 0.6);
  indicators.push(
    makeInd(
      'smc_pdh_pdl',
      'PDH / PDL Sweep Guard',
      clSmc,
      pdlSweptRej ? 'BULLISH' : pdhSweptRej ? 'BEARISH' : 'NEUTRAL',
      pdScore,
      pdlSweptRej ? pdl : pdh,
      Math.abs(pdScore) * 100,
      pdlSweptRej ? `PDL Sweep Rejection @ ${pdl.toPrecision(5)}` : pdhSweptRej ? `PDH Sweep Rejection @ ${pdh.toPrecision(5)}` : `Inside PDH/PDL [${pdl.toPrecision(5)}–${pdh.toPrecision(5)}]`,
      getWr('smc_pdh_pdl'),
      smcRegimeFit
    )
  );

  // 44. Wick / Body Liquidity Ratio
  const cLast = bars[n - 1];
  const body = Math.max(Math.abs(cLast.close - cLast.open), atr14 * 0.05);
  const upWick = cLast.high - Math.max(cLast.open, cLast.close);
  const loWick = Math.min(cLast.open, cLast.close) - cLast.low;
  const wickAsym = (loWick - upWick) / body;
  const wickScore = clipUnit(wickAsym / 2.2);
  indicators.push(
    makeInd(
      'smc_wick_sweep',
      'Wick / Body Liquidity Ratio',
      clSmc,
      wickScore > 0.25 ? 'BULLISH' : wickScore < -0.25 ? 'BEARISH' : 'NEUTRAL',
      wickScore,
      wickAsym,
      Math.abs(wickScore) * 100,
      `LowerWick/Body=${(loWick / body).toFixed(2)}, UpperWick/Body=${(upWick / body).toFixed(2)}`,
      getWr('smc_wick_sweep'),
      smcRegimeFit
    )
  );

  // 45. Choppiness Index (CHOP 14)
  const chopDir = lastClose >= emaSeries(closes, 20)[n - 1] ? 1 : -1;
  const chopScore = chop14 > 61.8 ? 0 : clipUnit(chopDir * Math.min(1, (61.8 - chop14) / 25));
  indicators.push(
    makeInd(
      'smc_chop_14',
      'Choppiness Index (CHOP 14)',
      clSmc,
      chop14 > 61.8 ? 'NEUTRAL' : chopDir > 0 ? 'BULLISH' : 'BEARISH',
      chopScore,
      chop14,
      chop14 > 61.8 ? 20 : Math.min(100, (61.8 - chop14) * 3.5),
      `CHOP(14)=${chop14.toFixed(1)} (${chop14 > 61.8 ? 'CHOP GATE BLOCKED' : 'Directional Trend'})`,
      getWr('smc_chop_14'),
      smcRegimeFit
    )
  );

  // 46. Weis Wave Volume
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
      'Weis Wave Volume',
      clSmc,
      weisScore > 0.25 ? 'BULLISH' : weisScore < -0.25 ? 'BEARISH' : 'NEUTRAL',
      weisScore,
      curWeis,
      Math.abs(weisScore) * 100,
      `Active Wave=${waveDir > 0 ? 'UP' : 'DOWN'} (ratio ${(Math.abs(curWeis) / Math.max(Math.abs(prevWeis), 1e-9)).toFixed(2)}x prev)`,
      getWr('smc_weis_wave'),
      volRegimeFit
    )
  );

  // 47. Wyckoff Spring / UTAD
  const rangeBars = bars.slice(-Math.min(35, n), Math.max(1, n - 2));
  const supW = Math.min(...rangeBars.map((b) => b.low));
  const resW = Math.max(...rangeBars.map((b) => b.high));
  const spring = Math.min(lows[n - 1], lows[Math.max(0, n - 2)]) < supW && lastClose > supW && volRatioNow > 1.1;
  const utad = Math.max(highs[n - 1], highs[Math.max(0, n - 2)]) > resW && lastClose < resW && volRatioNow > 1.1;
  const wykScore = spring ? 0.92 : utad ? -0.92 : clipUnit(((lastClose - (supW + resW) / 2) / Math.max(resW - supW, atr14)) * 0.6);
  indicators.push(
    makeInd(
      'smc_wyckoff',
      'Wyckoff Spring / UTAD',
      clSmc,
      spring ? 'BULLISH' : utad ? 'BEARISH' : 'NEUTRAL',
      wykScore,
      spring ? 1 : utad ? -1 : 0,
      Math.abs(wykScore) * 100,
      spring ? `WYCKOFF SPRING @ ${supW.toPrecision(5)}` : utad ? `WYCKOFF UTAD @ ${resW.toPrecision(5)}` : 'No Spring/UTAD on recent bar',
      getWr('smc_wyckoff'),
      smcRegimeFit
    )
  );

  // 48. ICT Killzone Session (UTC)
  const utcHr = new Date(cLast.openTime).getUTCHours();
  let kzLabel = 'Asian Range (Low Liquidity)';
  let kzMult = 0.55;
  if (utcHr >= 7 && utcHr < 10) {
    kzLabel = 'London Open Killzone';
    kzMult = 1.0;
  } else if (utcHr >= 12 && utcHr < 16) {
    kzLabel = 'NY Open / London Overlap Killzone';
    kzMult = 1.0;
  } else if (utcHr >= 19 && utcHr < 21) {
    kzLabel = 'NY PM Close Killzone';
    kzMult = 0.8;
  }
  const kzScore = clipUnit(dirSign * kzMult * 0.6);
  indicators.push(
    makeInd(
      'smc_ict_killzone',
      'ICT Killzone Session (UTC)',
      clSmc,
      kzMult >= 0.8 ? (dirSign > 0 ? 'BULLISH' : 'BEARISH') : 'NEUTRAL',
      kzScore,
      utcHr,
      kzMult * 80,
      `${kzLabel} (UTC ${String(utcHr).padStart(2, '0')}:00)`,
      getWr('smc_ict_killzone'),
      smcRegimeFit
    )
  );

  // 49. Fibonacci Golden Pocket (0.618 - 0.65)
  const fHi = Math.max(...highs.slice(-Math.min(50, n)));
  const fLo = Math.min(...lows.slice(-Math.min(50, n)));
  const fSpan = Math.max(fHi - fLo, 1e-12);
  const retraceFromHigh = (fHi - lastClose) / fSpan;
  const retraceFromLow = (lastClose - fLo) / fSpan;
  const inBullGp = retraceFromHigh >= 0.6 && retraceFromHigh <= 0.66;
  const inBearGp = retraceFromLow >= 0.6 && retraceFromLow <= 0.66;
  const fibScore = inBullGp ? 0.85 : inBearGp ? -0.85 : clipUnit((0.5 - retraceFromHigh) * 0.8);
  indicators.push(
    makeInd(
      'smc_fib_gp',
      'Fibonacci Golden Pocket (0.618-0.65)',
      clSmc,
      inBullGp ? 'BULLISH' : inBearGp ? 'BEARISH' : 'NEUTRAL',
      fibScore,
      retraceFromHigh,
      Math.abs(fibScore) * 100,
      inBullGp
        ? `Bullish Golden Pocket (${(retraceFromHigh * 100).toFixed(1)}% retrace)`
        : inBearGp
        ? `Bearish Golden Pocket (${(retraceFromLow * 100).toFixed(1)}% bounce)`
        : `Fib Level=${(retraceFromHigh * 100).toFixed(1)}%`,
      getWr('smc_fib_gp'),
      smcRegimeFit
    )
  );

  // 50. MTF 1H & 4H Alignment
  const evalTfBias = (tfBars?: QuantCandleBar[]): { bias: 'BULL' | 'BEAR' | 'FLAT'; val: number } => {
    if (!tfBars || tfBars.length < 25) return { bias: 'FLAT', val: 0 };
    const tc = tfBars.map((b) => b.close);
    const e21 = emaSeries(tc, 21);
    const e50 = emaSeries(tc, Math.min(50, tc.length));
    const lc = tc[tc.length - 1];
    const r = rsiSeries(tc, 14)[tc.length - 1];
    if (lc > e21[e21.length - 1] && e21[e21.length - 1] > e50[e50.length - 1] && r > 50) return { bias: 'BULL', val: 1 };
    if (lc < e21[e21.length - 1] && e21[e21.length - 1] < e50[e50.length - 1] && r < 50) return { bias: 'BEAR', val: -1 };
    return { bias: 'FLAT', val: lc >= e50[e50.length - 1] ? 0.35 : -0.35 };
  };
  const h1 = evalTfBias(input.candles1h);
  const h4 = evalTfBias(input.candles4h);
  if (h1.bias === 'FLAT' && h4.bias === 'FLAT' && (!input.candles1h?.length || !input.candles4h?.length)) {
    indicators.push(
      makeInd(
        'smc_mtf_align',
        'MTF 1H & 4H Alignment',
        clSmc,
        'DATA_UNAVAILABLE',
        null,
        null,
        null,
        'DATA_UNAVAILABLE: Missing 1H/4H multi-timeframe klines',
        getWr('smc_mtf_align'),
        trendRegimeFit
      )
    );
  } else {
    const mtfScore = clipUnit(0.45 * h1.val + 0.55 * h4.val);
    indicators.push(
      makeInd(
        'smc_mtf_align',
        'MTF 1H & 4H Alignment',
        clSmc,
        mtfScore > 0.35 ? 'BULLISH' : mtfScore < -0.35 ? 'BEARISH' : 'NEUTRAL',
        mtfScore,
        h1.val + h4.val,
        Math.abs(mtfScore) * 100,
        `1H=${h1.bias}, 4H=${h4.bias}`,
        getWr('smc_mtf_align'),
        trendRegimeFit
      )
    );
  }

  // =========================================================================
  // 5. QUANTITATIVE & STATISTICAL ML MODELS (15)
  // =========================================================================
  const clMl: QuantClusterName = 'Quantitative & Statistical ML';

  // 51. Lorentzian Distance KNN (distance = sum ln(1 + |x_i - y_i|))
  if (n >= 45) {
    const { adx: _adx } = adxBreakdown(bars, 14);
    const featMat: number[][] = [];
    for (let i = 0; i < n; i++) {
      const f0 = (rsi14Arr[i] - 50) / 25;
      const f1 = (cci20 / 200) * (i === n - 1 ? 1 : (closes[i] - sma20[i]) / Math.max(atr14Arr[i], 1e-12));
      const f2 = volSma20Arr[i] > 1e-12 ? (volumes[i] / volSma20Arr[i] - 1) : 0;
      const f3 = (closes[i] - emaSeries(closes, 21)[i]) / Math.max(atr14Arr[i], 1e-12);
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
        'Lorentzian KNN Classifier',
        clMl,
        pLong >= 0.625 ? 'BULLISH' : pLong <= 0.375 ? 'BEARISH' : 'NEUTRAL',
        lorScore,
        pLong * 100,
        Math.abs(lorScore) * 100,
        `KNN(k=8) P(Long)=${(pLong * 100).toFixed(1)}% over Lorentzian feature space`,
        getWr('ml_lorentzian_knn'),
        mlRegimeFit
      )
    );
  } else {
    indicators.push(
      makeInd(
        'ml_lorentzian_knn',
        'Lorentzian KNN Classifier',
        clMl,
        'DATA_UNAVAILABLE',
        null,
        null,
        null,
        'DATA_UNAVAILABLE: Requires >=45 bars for KNN fit',
        getWr('ml_lorentzian_knn'),
        mlRegimeFit
      )
    );
  }

  // 52. 1D Kalman Filter Trend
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
      'Kalman Filter Trend',
      clMl,
      kfScore > 0.2 ? 'BULLISH' : kfScore < -0.2 ? 'BEARISH' : 'NEUTRAL',
      kfScore,
      kfSeries[n - 1],
      Math.abs(kfScore) * 100,
      `KF=${kfSeries[n - 1].toPrecision(5)}, slope/ATR=${kfSlope >= 0 ? '+' : ''}${kfSlope.toFixed(3)}`,
      getWr('ml_kalman_filter'),
      mlRegimeFit
    )
  );

  // 53. 3-State Gaussian HMM Regime (Quantile / Moment Gaussian Emission Posterior)
  const retClean = logRets.slice(1);
  const muR = mean(retClean);
  const sdR = Math.max(stdDev(retClean), 1e-6);
  const recentRet = mean(retClean.slice(-4));
  const gaussLik = (x: number, m: number, s: number) => Math.exp(-0.5 * ((x - m) / s) ** 2) / s;
  const lBull = gaussLik(recentRet, muR + 0.8 * sdR, sdR * 0.85);
  const lSide = gaussLik(recentRet, 0, sdR * 0.65);
  const lBear = gaussLik(recentRet, muR - 0.8 * sdR, sdR * 0.85);
  const lSum = Math.max(lBull + lSide + lBear, 1e-12);
  const pBull = lBull / lSum;
  const pSide = lSide / lSum;
  const pBear = lBear / lSum;
  const hmmState = pBull >= pSide && pBull >= pBear ? 'BULL_TREND' : pBear >= pSide && pBear >= pBull ? 'BEAR_TREND' : 'CHOP_SIDEWAYS';
  const hmmProb = Math.max(pBull, pSide, pBear);
  const hmmScore = clipUnit(pBull - pBear);
  indicators.push(
    makeInd(
      'ml_hmm_regime',
      'Hidden Markov Model (3-State HMM)',
      clMl,
      hmmState === 'BULL_TREND' ? 'BULLISH' : hmmState === 'BEAR_TREND' ? 'BEARISH' : 'NEUTRAL',
      hmmScore,
      hmmProb * 100,
      hmmProb * 100,
      `HMM State=${hmmState} (P=${(hmmProb * 100).toFixed(1)}%)`,
      getWr('ml_hmm_regime'),
      mlRegimeFit
    )
  );

  // 54. Hurst Exponent (R/S) & 55. Fractal Dimension (2 - H)
  const hDir = closes[n - 1] >= closes[Math.max(0, n - 10)] ? 1 : -1;
  const hScore = hurstH > 0.55 ? clipUnit(hDir * Math.min(1, (hurstH - 0.5) * 3)) : hurstH < 0.45 ? clipUnit(-hDir * 0.4) : 0;
  indicators.push(
    makeInd(
      'ml_hurst_exponent',
      'Hurst Exponent (R/S)',
      clMl,
      hurstH > 0.55 ? (hDir > 0 ? 'BULLISH' : 'BEARISH') : 'NEUTRAL',
      hScore,
      hurstH,
      Math.min(100, Math.abs(hurstH - 0.5) * 240),
      `H=${hurstH.toFixed(3)} (${hurstH > 0.55 ? 'Persistent Trend' : hurstH < 0.45 ? 'Mean-Reverting' : 'Random Walk'})`,
      getWr('ml_hurst_exponent'),
      mlRegimeFit
    )
  );

  const fractalD = 2.0 - hurstH;
  const fdScore = fractalD < 1.45 ? clipUnit(hDir * (1.5 - fractalD) * 2.5) : 0;
  indicators.push(
    makeInd(
      'ml_fractal_dim',
      'Fractal Dimension (FD)',
      clMl,
      fractalD < 1.45 ? (hDir > 0 ? 'BULLISH' : 'BEARISH') : 'NEUTRAL',
      fdScore,
      fractalD,
      Math.min(100, Math.abs(1.5 - fractalD) * 220),
      `FD=${fractalD.toFixed(3)} (<1.45 smooth trend, >1.55 rough)`,
      getWr('ml_fractal_dim'),
      mlRegimeFit
    )
  );

  // 56. Spectral Cycle (DFT)
  const fftWin = closes.slice(-Math.min(64, n));
  const fftN = fftWin.length;
  const fftMean = mean(fftWin);
  const detrend = fftWin.map((v, i) => v - (fftMean + linRegSlope(fftWin, fftN) * (i - fftN / 2)));
  let bestK = 1;
  let bestMag = -1;
  let bestPhase = 0;
  const maxK = Math.floor(fftN / 2);
  for (let k = 2; k <= maxK; k++) {
    let re = 0;
    let im = 0;
    for (let t = 0; t < fftN; t++) {
      const ang = (2 * Math.PI * k * t) / fftN;
      re += detrend[t] * Math.cos(ang);
      im -= detrend[t] * Math.sin(ang);
    }
    const mag = Math.hypot(re, im);
    if (mag > bestMag) {
      bestMag = mag;
      bestK = k;
      bestPhase = Math.atan2(im, re);
    }
  }
  const domPeriod = fftN / Math.max(1, bestK);
  const cycleProj = clipUnit(Math.cos(bestPhase + (2 * Math.PI * bestK * fftN) / fftN));
  indicators.push(
    makeInd(
      'ml_spectral_fft',
      'Spectral Cycle (FFT)',
      clMl,
      cycleProj > 0.25 ? 'BULLISH' : cycleProj < -0.25 ? 'BEARISH' : 'NEUTRAL',
      cycleProj,
      domPeriod,
      Math.abs(cycleProj) * 100,
      `Dominant Period=${domPeriod.toFixed(1)} bars, cos(phase)=${cycleProj >= 0 ? '+' : ''}${cycleProj.toFixed(2)}`,
      getWr('ml_spectral_fft'),
      mlRegimeFit
    )
  );

  // 57. Haar Wavelet Denoised Momentum
  const wavWin = closes.slice(-Math.min(32, n));
  const evenLen = wavWin.length - (wavWin.length % 2);
  const approx: number[] = [];
  const detail: number[] = [];
  for (let i = 0; i < evenLen; i += 2) {
    approx.push((wavWin[i] + wavWin[i + 1]) / Math.SQRT2);
    detail.push((wavWin[i] - wavWin[i + 1]) / Math.SQRT2);
  }
  const snr = stdDev(approx) / Math.max(stdDev(detail), 1e-12);
  const wavMom = approx.length >= 2 ? ((approx[approx.length - 1] - approx[approx.length - 2]) / (atr14 * Math.SQRT2)) : 0;
  const wavScore = clipUnit(wavMom / 2);
  indicators.push(
    makeInd(
      'ml_wavelet_mom',
      'Haar Wavelet Momentum',
      clMl,
      wavMom > 0.25 ? 'BULLISH' : wavMom < -0.25 ? 'BEARISH' : 'NEUTRAL',
      wavScore,
      snr,
      Math.min(100, Math.abs(wavMom) * 45),
      `DWT SNR=${snr.toFixed(2)}, ApproxSlope=${wavMom >= 0 ? '+' : ''}${wavMom.toFixed(2)}σ`,
      getWr('ml_wavelet_mom'),
      mlRegimeFit
    )
  );

  // 58. Cross-Asset Beta vs BTC & 59. BTC Dump Guard Veto
  const btcBars = input.btcCandlesPrimary && input.btcCandlesPrimary.length >= 25
    ? input.btcCandlesPrimary
    : input.symbol.toUpperCase() === 'BTCUSDT'
    ? bars
    : [];
  if (btcBars.length >= 25) {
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
    const beta = varB > 1e-12 ? cov / varB : 1;
    const btcLastRetPct = btcR[btcR.length - 1] * 100;
    const btc4BarPct =
      ((btcBars[btcBars.length - 1].close - btcBars[Math.max(0, btcBars.length - 5)].close) /
        Math.max(btcBars[Math.max(0, btcBars.length - 5)].close, 1e-12)) *
      100;
    const btcDumpVeto = btcLastRetPct < -1.5 || btc4BarPct < -2.2;
    const betaSig: QuantSignalDirection =
      btcLastRetPct > 0.15 && beta > 0.3 ? 'BULLISH' : btcLastRetPct < -0.15 && beta > 0.3 ? 'BEARISH' : 'NEUTRAL';

    indicators.push(
      makeInd(
        'ml_btc_beta',
        'Cross-Asset Beta vs BTC',
        clMl,
        betaSig,
        clipUnit((btcLastRetPct >= 0 ? 1 : -1) * Math.min(1, Math.abs(beta) * 0.5)),
        beta,
        Math.min(100, Math.abs(beta) * 50),
        `Beta=${beta.toFixed(2)} vs BTC (last bar ${btcLastRetPct >= 0 ? '+' : ''}${btcLastRetPct.toFixed(2)}%)`,
        getWr('ml_btc_beta'),
        mlRegimeFit
      ),
      makeInd(
        'ml_btc_dump_guard',
        'BTC Dump Guard Veto',
        clMl,
        btcDumpVeto ? 'BEARISH' : btcLastRetPct > 0 ? 'BULLISH' : 'NEUTRAL',
        btcDumpVeto ? -1.0 : clipUnit(btcLastRetPct / 2),
        btcLastRetPct,
        btcDumpVeto ? 100 : Math.min(100, Math.abs(btcLastRetPct) * 40),
        `BTC 1-bar=${btcLastRetPct >= 0 ? '+' : ''}${btcLastRetPct.toFixed(2)}%, 4-bar=${btc4BarPct >= 0 ? '+' : ''}${btc4BarPct.toFixed(2)}% (${btcDumpVeto ? 'DUMP VETO ACTIVE' : 'Clear'})`,
        getWr('ml_btc_dump_guard'),
        mlRegimeFit,
        { veto: btcDumpVeto }
      )
    );
  } else {
    indicators.push(
      makeInd('ml_btc_beta', 'Cross-Asset Beta vs BTC', clMl, 'DATA_UNAVAILABLE', null, null, null, 'DATA_UNAVAILABLE: BTC benchmark candles missing', getWr('ml_btc_beta'), mlRegimeFit),
      makeInd('ml_btc_dump_guard', 'BTC Dump Guard Veto', clMl, 'DATA_UNAVAILABLE', null, null, null, 'DATA_UNAVAILABLE: BTC benchmark candles missing', getWr('ml_btc_dump_guard'), mlRegimeFit)
    );
  }

  // 60. Spot-Perp Basis Spread
  if (input.spotPrice && input.spotPrice > 0 && input.perpPrice && input.perpPrice > 0) {
    const basisPct = ((input.perpPrice - input.spotPrice) / input.spotPrice) * 100;
    const backwardation = basisPct < -0.05;
    const bScore = clipUnit(basisPct / 0.25);
    indicators.push(
      makeInd(
        'ml_spot_perp_basis',
        'Spot-Perp Basis Spread',
        clMl,
        backwardation ? 'BEARISH' : basisPct > 0.03 ? 'BULLISH' : 'NEUTRAL',
        bScore,
        basisPct,
        Math.min(100, Math.abs(basisPct) * 450),
        `Basis=${basisPct >= 0 ? '+' : ''}${basisPct.toFixed(4)}% (${backwardation ? 'BACKWARDATION CAUTION' : 'Contango/Flat'})`,
        getWr('ml_spot_perp_basis'),
        mlRegimeFit,
        { backwardation }
      )
    );
  } else {
    indicators.push(
      makeInd('ml_spot_perp_basis', 'Spot-Perp Basis Spread', clMl, 'DATA_UNAVAILABLE', null, null, null, 'DATA_UNAVAILABLE: Real spot or perp price unavailable', getWr('ml_spot_perp_basis'), mlRegimeFit)
    );
  }

  // 61. Funding Rate Skew & Z-Score
  if (Array.isArray(input.fundingRatesPct) && input.fundingRatesPct.length >= 3) {
    const fArr = input.fundingRatesPct;
    const { rawZ: fZ } = zScoreLast(fArr, 30);
    const fMean = mean(fArr);
    const fSd = Math.max(stdDev(fArr), 1e-9);
    const fSkew = mean(fArr.map((x) => ((x - fMean) / fSd) ** 3));
    const fSig: QuantSignalDirection = fZ > 2.0 ? 'BEARISH' : fZ < -2.0 ? 'BULLISH' : 'NEUTRAL';
    indicators.push(
      makeInd(
        'ml_funding_skew',
        'Funding Rate Z & Skew',
        clMl,
        fSig,
        clipUnit(-fZ / 2.5),
        fArr[fArr.length - 1],
        Math.min(100, Math.abs(fZ) * 35),
        `Funding=${fArr[fArr.length - 1].toFixed(4)}%, Z=${fZ >= 0 ? '+' : ''}${fZ.toFixed(2)}σ, Skew=${fSkew.toFixed(2)}`,
        getWr('ml_funding_skew'),
        mlRegimeFit
      )
    );
  } else {
    indicators.push(
      makeInd('ml_funding_skew', 'Funding Rate Z & Skew', clMl, 'DATA_UNAVAILABLE', null, null, null, 'DATA_UNAVAILABLE: Funding history unavailable', getWr('ml_funding_skew'), mlRegimeFit)
    );
  }

  // 62. Open Interest Regime Matrix
  if (Array.isArray(input.openInterestHistory) && input.openInterestHistory.length >= 4) {
    const oi = input.openInterestHistory;
    const prevOi = oi[Math.max(0, oi.length - 4)];
    const oiDelta = prevOi > 0 ? ((oi[oi.length - 1] - prevOi) / prevOi) * 100 : 0;
    const pPrev = closes[Math.max(0, n - 4)];
    const pDelta = pPrev > 0 ? ((lastClose - pPrev) / pPrev) * 100 : 0;
    let oiSig: QuantSignalDirection = 'NEUTRAL';
    let oiScore = 0;
    let oiLabel = 'Neutral OI';
    if (pDelta > 0 && oiDelta > 0.3) {
      oiSig = 'BULLISH';
      oiScore = clipUnit(Math.min(1, oiDelta / 3));
      oiLabel = 'New Long Buildup';
    } else if (pDelta < 0 && oiDelta > 0.3) {
      oiSig = 'BEARISH';
      oiScore = -clipUnit(Math.min(1, oiDelta / 3));
      oiLabel = 'New Short Buildup';
    } else if (pDelta > 0 && oiDelta < -0.3) {
      oiSig = 'BEARISH';
      oiScore = -0.65;
      oiLabel = 'Short Squeeze (Buy Veto)';
    } else if (pDelta < 0 && oiDelta < -0.3) {
      oiSig = 'BULLISH';
      oiScore = 0.45;
      oiLabel = 'Long Capitulation';
    }
    indicators.push(
      makeInd(
        'ml_oi_regime',
        'Open Interest Regime',
        clMl,
        oiSig,
        oiScore,
        oiDelta,
        Math.min(100, Math.abs(oiDelta) * 40),
        `${oiLabel} (ΔP=${pDelta >= 0 ? '+' : ''}${pDelta.toFixed(2)}%, ΔOI=${oiDelta >= 0 ? '+' : ''}${oiDelta.toFixed(2)}%)`,
        getWr('ml_oi_regime'),
        mlRegimeFit
      )
    );
  } else {
    indicators.push(
      makeInd('ml_oi_regime', 'Open Interest Regime', clMl, 'DATA_UNAVAILABLE', null, null, null, 'DATA_UNAVAILABLE: Open Interest feed unavailable', getWr('ml_oi_regime'), mlRegimeFit)
    );
  }

  // 63. Orderbook Imbalance (OBI Top-20)
  if (input.orderbook && input.orderbook.bids.length > 0 && input.orderbook.asks.length > 0) {
    const bidVol = input.orderbook.bids.slice(0, 20).reduce((s, r) => s + r[1], 0);
    const askVol = input.orderbook.asks.slice(0, 20).reduce((s, r) => s + r[1], 0);
    const obi = bidVol + askVol > 1e-9 ? (bidVol - askVol) / (bidVol + askVol) : 0;
    indicators.push(
      makeInd(
        'ml_obi_dom',
        'Orderbook Imbalance (OBI)',
        clMl,
        obi > 0.35 ? 'BULLISH' : obi < -0.35 ? 'BEARISH' : 'NEUTRAL',
        clipUnit(obi * 1.5),
        obi,
        Math.min(100, Math.abs(obi) * 140),
        `Top-20 OBI=${obi >= 0 ? '+' : ''}${obi.toFixed(3)}`,
        getWr('ml_obi_dom'),
        mlRegimeFit
      )
    );
  } else {
    indicators.push(
      makeInd('ml_obi_dom', 'Orderbook Imbalance (OBI)', clMl, 'DATA_UNAVAILABLE', null, null, null, 'DATA_UNAVAILABLE: L2 orderbook depth missing', getWr('ml_obi_dom'), mlRegimeFit)
    );
  }

  // 64. Hawkes Process Intensity λ(t)
  if (hasAgg && input.aggTrades!.length >= 20) {
    const trades = input.aggTrades!;
    const tLast = trades[trades.length - 1].time / 1000;
    const tFirst = trades[0].time / 1000;
    const spanS = Math.max(1, tLast - tFirst);
    const muRate = trades.length / spanS;
    const betaDecay = 2.0;
    const alpha = 0.65;
    let lamB = muRate * 0.5;
    let lamS = muRate * 0.5;
    for (const tr of trades) {
      const dt = Math.max(0, tLast - tr.time / 1000);
      if (dt > 120) continue;
      const contrib = alpha * Math.exp(-betaDecay * dt);
      if (tr.isBuyerMaker) lamS += contrib;
      else lamB += contrib;
    }
    const imbH = (lamB - lamS) / Math.max(lamB + lamS, 1e-9);
    indicators.push(
      makeInd(
        'ml_hawkes_intensity',
        'Hawkes Process Intensity λ(t)',
        clMl,
        imbH > 0.25 ? 'BULLISH' : imbH < -0.25 ? 'BEARISH' : 'NEUTRAL',
        clipUnit(imbH * 2),
        lamB + lamS,
        Math.min(100, Math.abs(imbH) * 180),
        `λ_tot=${(lamB + lamS).toFixed(2)}/s, Buy/Sell Skew=${imbH >= 0 ? '+' : ''}${imbH.toFixed(2)}`,
        getWr('ml_hawkes_intensity'),
        mlRegimeFit
      )
    );
  } else {
    indicators.push(
      makeInd('ml_hawkes_intensity', 'Hawkes Process Intensity λ(t)', clMl, 'DATA_UNAVAILABLE', null, null, null, 'DATA_UNAVAILABLE: Live AggTrades timestamps required', getWr('ml_hawkes_intensity'), mlRegimeFit)
    );
  }

  // 65. Dynamic Hybrid Weighting (0.6*Historical_WinRate + 0.4*Current_Regime_Fit)
  const mlActive = indicators.filter((x) => x.cluster === clMl && x.status === 'ACTIVE' && x.score !== null);
  const mlCons = mlActive.length ? mean(mlActive.map((x) => x.score || 0)) : 0;
  const wMean = mean(indicators.map((x) => x.dynamicWeight));
  indicators.push(
    makeInd(
      'ml_hybrid_weighting',
      'Dynamic Hybrid Weighting',
      clMl,
      mlCons > 0.2 ? 'BULLISH' : mlCons < -0.2 ? 'BEARISH' : 'NEUTRAL',
      clipUnit(mlCons),
      wMean,
      mlRegimeFit * 100,
      `Mean DynamicWeight=${wMean.toFixed(3)} (0.6*WR + 0.4*RegimeFit=${mlRegimeFit.toFixed(2)})`,
      getWr('ml_hybrid_weighting'),
      mlRegimeFit
    )
  );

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

  // Cluster & Master Confluence Aggregation
  const clusters: QuantClusterName[] = [
    'Trend & Moving Averages',
    'Oscillators & Volatility',
    'Volume, VPVR & Orderflow',
    'SMC, Price Action & Session',
    'Quantitative & Statistical ML'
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
  const vetoReasons: string[] = [];
  const softWarnings: string[] = [];

  if (chop14 > 61.8) {
    const msg = `CHOP(14)=${chop14.toFixed(1)} > 61.8 (Ranging)`;
    if (vetoMap['smc_chop_14'] === 'SOFT_WARNING') {
      softWarnings.push(`[Soft-Warning] ${msg}`);
    } else {
      vetoReasons.push(msg);
    }
  }

  const dumpInd = indicators.find((x) => x.id === 'ml_btc_dump_guard');
  if (dumpInd?.meta?.veto) {
    if (vetoMap['ml_btc_dump_guard'] === 'SOFT_WARNING') {
      softWarnings.push('[Soft-Warning] BTC Dump Guard caution');
    } else {
      vetoReasons.push('BTC Dump Guard Veto Active');
      if (masterScore > 0) masterScore = Math.min(masterScore, 40);
    }
  }

  if (overextendedAntiChase) {
    if (vetoMap['vol_mean_rev_z'] === 'SOFT_WARNING') {
      softWarnings.push(`[Soft-Warning] Overextended Z=+${zPrice20.toFixed(2)}σ`);
    } else {
      vetoReasons.push(`Overextended Anti-Chase (Z=+${zPrice20.toFixed(2)}σ)`);
      if (masterScore > 0) masterScore = Math.min(masterScore, 45);
    }
  }

  masterScore = Math.max(-100, Math.min(100, masterScore));

  const action: Quant65EvaluationResult['action'] =
    masterScore >= 75 && vetoReasons.length === 0
      ? 'STRONG BUY'
      : masterScore <= -75 && vetoReasons.length === 0
      ? 'STRONG SELL'
      : 'NEUTRAL / NO-TRADE';

  return {
    symbol: input.symbol.toUpperCase(),
    timeframe: input.timeframe || '15m',
    engine: 'TS_QUANT_65_V1',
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
      if (['ml_btc_dump_guard', 'smc_chop_14', 'vol_mean_rev_z', 'ml_funding_skew', 'ml_oi_regime'].includes(indId)) {
        return `False Veto Alert: Printed ${eSignal} (${eNote}) against a profitable ${direction} move. Veto threshold was overly restrictive in ${regime} (CHOP=${chop14.toFixed(1)}).`;
      }
      if (indId.startsWith('tr_')) {
        return `Lagging Trend Mismatch: Remained ${eSignal} (${scoreStr}) at Entry because lagging MAs had not flipped prior to the ${direction} expansion (${eNote}).`;
      }
      if (indId.startsWith('osc_') || indId.startsWith('vol_')) {
        return `Premature Counter-Signal: Flagged ${eSignal} (${scoreStr}) calling exhaustion too early during sustained ${direction} trend continuation (${eNote}).`;
      }
      if (indId.startsWith('of_')) {
        return `Orderflow False Warning: Read ${eSignal} (${scoreStr}) on temporary absorption despite genuine ${direction} demand (${eNote}).`;
      }
      return `False Opposition at Entry: Scored ${fmt(eScore)} (${eSignal}) opposing the winning ${direction} trade (${eNote}).`;
    } else {
      if (indId.startsWith('tr_')) {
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
    if (indId.startsWith('tr_')) {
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
      why: `${name} গণনা করার জন্য পর্যাপ্ত লাইভ Orderbook, AggTrades, Open Interest বা Candle হিস্ট্রি (${cleanNote}) উপস্থিত না থাকায় Zero-Mock নীতিতে এটি DATA_UNAVAILABLE রাখা হয়েছে।`,
      recommendedAction: `ভবিষ্যতে ${name} সচল রাখতে এক্সচেঞ্জ লাইভ ফিড কানেকশন নিশ্চিত করুন; ডাটা না থাকলে একে ট্রেড ডিসিশনে কাউন্ট করবেন না।`
    };
  }

  if (auditGroup === 'FAILED') {
    if (outcomeIsTp) {
      return {
        whatHappened: `Entry সময়ে ${name} এই উইনিং ${direction} ট্রেডের বিপক্ষে ${eSignal} (${fmtZ(eScore)}) ওয়ার্নিং বা বাধা দেখিয়েছিল (${cleanNote}), কিন্তু প্রাইস রিভার্স না করে ${outcomeTag} (${hSignal}, ${fmtZ(hScore)}) করেছে।`,
        why: `${regime} (CHOP=${chop14.toFixed(1)}, H=${hurstH.toFixed(2)}) রিজিমে ${name}-এর থ্রেশহোল্ড অতিরিক্ত কড়া থাকায় অথবা ল্যাগিং রিডিং (${cleanNote})-এর কারণে আসল ${direction} মুভের বিরুদ্ধে False Veto/Opposition তৈরি হয়েছিল।`,
        recommendedAction: isVetoFlag
          ? `${name}-এর Hard-Veto রুল শিথিল করে SOFT_WARNING মোডে সেট করুন যাতে শক্তিশালী ট্রেন্ড ট্রেড অকারণে ব্লক না হয়।`
          : `${name}-এর Vote Weight কিছুটা কমিয়ে সফট ফিল্টার হিসেবে ব্যবহার করুন এবং HTF 1H/4H ট্রেন্ডকে অগ্রাধিকার দিন।`
      };
    }

    let whyText = `Quant/ML মডেল (${cleanNote}) অস্থিতিশীল রিজিমে (CHOP=${chop14.toFixed(1)}, H=${hurstH.toFixed(2)}) ওভারকনফিডেন্ট ${eSignal} (${fmtZ(eScore)}) কনভিকশন দিয়েছিল।`;
    let actionText = `${name}-এর Vote Weight কমিয়ে 1x–2x করুন এবং CHOP > 60 রিজিমে এর কনফার্মেশন স্কোর ডাউনওয়েট করুন।`;

    if (indId === 'osc_rsi_14' || indId === 'osc_stoch_rsi' || indId === 'osc_mfi_14' || indId === 'osc_cci_20' || indId === 'osc_williams_r' || indId === 'osc_ultimate') {
      whyText = `Exhaustion উপেক্ষা করে ${cleanNote} জোনে দেরিতে Momentum চেজ করেছে; এন্ট্রির পর বাই/সেল চাপ শেষ হয়ে প্রাইস রিভার্স করে ${fmtZ(hScore)}-এ নেমে SL Sweep করেছে।`;
      actionText =
        direction === 'SHORT'
          ? `Oversold জোনে (যেমন RSI < 32 বা CCI < -120) নতুন BEARISH এন্ট্রি না ধরে OVERSOLD_VETO সেট করুন।`
          : `Overbought জোনে (যেমন RSI > 68 বা CCI > +120) নতুন BULLISH এন্ট্রি না ধরে OVERBOUGHT_VETO সেট করুন।`;
    } else if (indId === 'vol_mean_rev_z' || indId.startsWith('vol_')) {
      whyText = `প্রাইস ইতিমধ্যে ${fmtZ(eScore)} এক্সট্রিমে প্রসারিত থাকা সত্ত্বেও (${cleanNote}) Mean-Reversion বা Volatility ঝুঁকি না ধরে Trap-এ এন্ট্রি কনফার্ম করেছিল।`;
      actionText = `Z-Score Anti-Chase ব্লক ±1.5σ-তে টাইট করুন এবং Volatility Squeeze/Band এক্সট্রিমে নতুন এন্ট্রি WAIT_PULLBACK হিসেবে আটকান।`;
    } else if (indId === 'tr_adx') {
      whyText = `দুর্বল বা সাইডওয়েজ ট্রেন্ডের (${cleanNote}, CHOP=${chop14.toFixed(1)}) মধ্যেও ${eSignal} সিগন্যাল দিয়েছিল, ফলে ট্রেন্ড সাসটেইন না করে SL Hit হয়েছে।`;
      actionText = `ADX থ্রেশহোল্ড 20 থেকে বাড়িয়ে 25 করুন এবং ADX < 25 হলে সব ট্রেন্ড-ফলোয়িং সিগন্যাল BLOCK করুন।`;
    } else if (indId.startsWith('tr_')) {
      whyText = `Smoothing পিরিয়ড ল্যাগিং থাকায় ${regime} (H=${hurstH.toFixed(2)}, CHOP=${chop14.toFixed(1)}) মার্কেটে HTF রিজেকশন দেরিতে ধরেছে এবং Bull/Bear Trap-এ ${eSignal} কনফার্ম করেছে (${cleanNote})।`;
      actionText = `${name}-এর Vote Weight 1x–2x এ কমিয়ে আনুন এবং HTF (1H + 4H) স্ট্রিক্ট Alignment ছাড়া এন্ট্রি এলাউ করবেন না।`;
    } else if (indId.startsWith('of_')) {
      whyText = `Entry-তে ভলিউম/Orderflow ইম্পালস (${cleanNote}) দেখালেও তাতে প্রকৃত প্রাতিষ্ঠানিক ফলো-থ্রু ছিল না—ক্লাইম্যাক্স বা Fakeout ভলিউমে লিকুইডিটি স্টপ হান্ট হয়েছে।`;
      actionText = `Volume Spike কনফার্মেশন ফিল্টার ন্যূনতম 1.6x–1.8x SMA20-এ টাইট করুন এবং CVD/VWAP ডাইভার্জেন্স চেক যোগ করুন।`;
    } else if (indId.startsWith('smc_')) {
      whyText = `SMC স্ট্রাকচার বা জোন (${cleanNote}) আসল ডিসপ্লেসমেন্ট ধরে রাখতে পারেনি; বিপরীত লিকুইডিটি সুইপে ${eSignal} থেকে ভেঙে ${hSignal} (${fmtZ(hScore)}) হয়েছে।`;
      actionText = `SMC জোন ক্যান্ডেল ক্লোজ দিয়ে ব্রেক না হওয়া পর্যন্ত এন্ট্রি নেবেন না এবং CHOP > 61.8 হলে CHOPPER_VETO সক্রিয় রাখুন।`;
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
        whatHappened: `Entry সময়ে ${name} সঠিকভাবে ${direction} দিকে ${eSignal} (${fmtZ(eScore)}) কনফার্মেশন দিয়েছিল (${cleanNote}) এবং ${outcomeTag} পর্যন্ত (${hSignal}, ${fmtZ(hScore)}) শক্তিশালী এজ ধরে রেখেছে।`,
        why: `${regime} (H=${hurstH.toFixed(2)}, CHOP=${chop14.toFixed(1)}) রিজিমে ইন্ডিকেটরটির সিগন্যাল (${cleanNote}) প্রকৃত মার্কেট মোমেন্টাম ও প্রাতিষ্ঠানিক ফ্লোর সাথে নির্ভুলভাবে সামঞ্জস্যপূর্ণ ছিল।`,
        recommendedAction: `বর্তমান সেটিংস ঠিক আছে — সঠিকভাবে উইনিং ট্রেড কনফার্ম করেছে; চাইলে এর Vote Weight 4x–5x এ বুস্ট রাখতে পারেন।`
      };
    }

    let warnWhy = `Entry-র আগেই ${name} এই ${direction} ডিরেকশনের বিপরীতে Exhaustion, Divergence অথবা দুর্বল স্ট্রেংথ (${cleanNote}) শনাক্ত করে ট্রেডের বিপক্ষে ওয়ার্নিং দিয়েছিল।`;
    if (eSignal !== hSignal && hSignal !== 'NEUTRAL' && hScore * tradeSign <= -0.15) {
      warnWhy = `Entry-র পরপরই ${name} দুর্বল মোমেন্টাম ও রিভার্সাল চাপ ধরে ${eSignal} থেকে দ্রুত ${hSignal} (${fmtZ(hScore)})-এ ফ্লিপ করে লসের আগে আগাম সতর্ক করেছিল (${cleanNote})।`;
    } else if (indId === 'ml_btc_dump_guard' || indId === 'ml_btc_beta') {
      warnWhy = `Entry-র আগেই BTC Correlation Drag ও Macro দুর্বলতা (${cleanNote}) শনাক্ত করে অল্টকয়েন/পেয়ারটির ঝুঁকিপূর্ণ মুভের বিপক্ষে ওয়ার্নিং দিয়েছিল।`;
    } else if (indId === 'smc_chop_14' || indId === 'tr_adx') {
      warnWhy = `মার্কেটে পর্যাপ্ত ট্রেন্ড শক্তি না থাকায় (CHOP=${chop14.toFixed(1)}, H=${hurstH.toFixed(2)}; ${cleanNote}) সাইডওয়েজ/চপ ঝুঁকির বিপক্ষে আগে থেকেই সতর্ক করেছিল।`;
    }

    return {
      whatHappened: `Entry সময়েই এই ইন্ডিকেটরটি ট্রেডের বিপক্ষে ওয়ার্নিং দিয়েছিল (${eSignal}, ${fmtZ(eScore)}; ${cleanNote}), যা পরে SL Hit (${hSignal}, ${fmtZ(hScore)}) হওয়ার মাধ্যমে সঠিক প্রমাণিত হয়েছে।`,
      why: warnWhy,
      recommendedAction: `এই ইন্ডিকেটরের Veto Weight বাড়িয়ে দিন যাতে ভবিষ্যতে এটি ওয়ার্নিং দিলে ঝুঁকিপূর্ণ ট্রেড সরাসরি ব্লক হয়।`
    };
  }

  // auditGroup === 'NEUTRAL'
  return {
    whatHappened: `Entry (${eSignal}, ${fmtZ(eScore)}) থেকে ${outcomeTag} (${hSignal}, ${fmtZ(hScore)}) পর্যন্ত এটি NEUTRAL বা সাইডওয়েজ অবস্থায় ছিল, কোনো শক্তিশালী ডিরেকশন দেয়নি (${cleanNote})।`,
    why: `মার্কেটে তখন পর্যাপ্ত দিকনির্দেশক Momentum ছিল না অথবা রিডিংটি (${cleanNote}) থ্রেশহোল্ড ব্যান্ড/ইচিমোকু ক্লাউডের ভেতরে অবস্থান করছিল (CHOP=${chop14.toFixed(1)}, H=${hurstH.toFixed(2)})।`,
    recommendedAction: `একে একক এন্ট্রি কনফার্মেশন হিসেবে ব্যবহার না করে শুধুমাত্র সেকেন্ডারি ট্রেন্ড বা সাইডওয়েজ ফিল্টার হিসেবে রাখুন।`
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
    if (auditGroup === 'FAILED') {
      failedIndicators.push(item);
    } else if (auditGroup === 'WARNED') {
      succeededIndicators.push(item);
    } else {
      neutralIndicators.push(item);
    }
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

  // Entry audit intentionally omits live-only current L2/aggTrades if historical ticks aren't archived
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
