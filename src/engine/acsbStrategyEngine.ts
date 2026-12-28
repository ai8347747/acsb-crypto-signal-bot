export interface OhlcvCandle {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
}

export type HtfBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export type SignalDirection = 'LONG' | 'SHORT';
export type EntryTimeframe = '5m' | '15m';

export type HtfAlignmentMode = 'STRICT' | 'SOFT';
export type ConflictResolutionMode = 'STRICT' | 'SCORE_MARGIN_15';
export const DEFAULT_CONFLICT_RESOLUTION_MODE: ConflictResolutionMode = 'STRICT';
export const SCORE_WINNER_MIN_MARGIN = 15;

export type RejectionStage =
  | 'NONE'
  | 'DATA_UNAVAILABLE'
  | 'HTF_MISALIGNED'
  | 'ADX_LOW'
  | 'VOLUME_VWAP'
  | 'CONFLUENCE_LOW'
  | 'OPPOSING_INDICATORS'
  | 'RR_LOW'
  | 'CONFLICT_SKIPPED';

export interface StrategyConfig {
  entryTimeframe: EntryTimeframe;
  minConfluenceScore: number; // default 80 (LONG >= 80, SHORT >= 82)
  minRiskReward: number; // default 2.0 (+10% Net TP / -5% Net SL)
  minAdx: number; // default 18 (18 <= ADX <= 30)
  maxAdx?: number; // default 30 (hard exhaustion ceiling)
  volumeSpikeMultiplier: number; // default 1.1 (1.1x - 2.2x completed bar)
  htfAlignmentMode: HtfAlignmentMode; // default 'STRICT'
  leverage?: number; // default 5 (max 5x)
  roundTripFeeRate?: number; // default 0.001 (0.10% notional round-trip fee)
  conflictResolutionMode?: ConflictResolutionMode; // default 'STRICT' (Option A: cancel both)
  scoreWinnerMinMargin?: number; // default 15 (used when conflictResolutionMode === 'SCORE_MARGIN_15')
}

export const DEFAULT_STRATEGY_CONFIG: StrategyConfig = {
  entryTimeframe: '15m',
  minConfluenceScore: 80,
  minRiskReward: 2.0,
  minAdx: 18,
  maxAdx: 30,
  volumeSpikeMultiplier: 1.1,
  htfAlignmentMode: 'STRICT',
  leverage: 5,
  roundTripFeeRate: 0.001,
  conflictResolutionMode: DEFAULT_CONFLICT_RESOLUTION_MODE,
  scoreWinnerMinMargin: SCORE_WINNER_MIN_MARGIN
};

export interface PillarBreakdown {
  trendScore: number; // 0..25
  momentumScore: number; // 0..20
  volatilityScore: number; // 0..20
  volumeScore: number; // 0..20
  structureScore: number; // 0..15
}

export interface HtfTimeframeSummary {
  timeframe: '1H' | '4H';
  bias: HtfBias;
  close: number;
  ema9: number;
  ema21: number;
  ema55: number;
  ema200: number;
  superTrendDirection: 'BULLISH' | 'BEARISH';
  superTrendLine: number;
}

export interface StrategyEvaluationResult {
  symbol: string;
  pair: string;
  timeframe: EntryTimeframe;
  evaluatedAt: number;
  livePrice: number;
  htfBias: HtfBias;
  htf1h: HtfTimeframeSummary | null;
  htf4h: HtfTimeframeSummary | null;
  direction: SignalDirection | null;
  passed: boolean;
  rejectionStage: RejectionStage;
  blockReasons: string[];
  missingCriteria: string[];
  confluenceScore: number; // 0..100
  pillars: PillarBreakdown;
  adx14: number;
  plusDi14: number;
  minusDi14: number;
  rsi14: number;
  macdHistogram: number;
  macdLine: number;
  macdSignal: number;
  volumeRatio: number;
  vwapAligned: boolean;
  vwap: number;
  atr14: number;
  smcStructure: 'BOS_BULL' | 'CHOCH_BULL' | 'BOS_BEAR' | 'CHOCH_BEAR' | 'RANGE';
  nearKeyLevel: boolean;
  entryPrice: number;
  entryLow: number;
  entryHigh: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  rrRatio: number;
  rrTp3Ratio: number;
  leverage: number;
  alignedIndicators: string[];
  reasoningSummary: string;
  conflictSkipped?: boolean;
  lockStatusBadge?: string | null;
  parallelSpecialistSummary?: {
    longPassed: boolean;
    shortPassed: boolean;
    longScore: number;
    shortScore: number;
    conflictResolutionMode: ConflictResolutionMode;
  };
  triadNearMissEligible?: boolean;
  triadPromoMissingStage?: 'VOL' | 'SCORE' | null;
}

const MAX_NEW_SIGNAL_LEVERAGE = 5;
const MAX_VOLUME_RATIO = 2.2;
const MIN_ATR14_PCT_FOR_5X = 0.30;
const MAX_ATR14_PCT_FOR_5X = 1.10;

function computeQuickVolumeProfileLevels(candles: OhlcvCandle[]): {
  pocPrice: number;
  vahPrice: number;
  valPrice: number;
} {
  const slice = candles.slice(-90);
  if (slice.length < 15) return { pocPrice: 0, vahPrice: 0, valPrice: 0 };
  const low = Math.min(...slice.map((b) => b.low));
  const high = Math.max(...slice.map((b) => b.high));
  const step = Math.max((high - low) / 24, 1e-12);
  const acc = Array.from({ length: 24 }, (_, idx) => ({ mid: low + (idx + 0.5) * step, vol: 0 }));
  for (const b of slice) {
    const mid = (b.high + b.low + b.close) / 3;
    const idx = Math.max(0, Math.min(23, Math.floor((mid - low) / step)));
    acc[idx].vol += Math.max(0, b.volume);
  }
  const totalVol = acc.reduce((s, r) => s + r.vol, 0);
  if (totalVol <= 0) return { pocPrice: 0, vahPrice: 0, valPrice: 0 };
  let pocIdx = 0;
  for (let i = 1; i < acc.length; i++) {
    if (acc[i].vol > acc[pocIdx].vol) pocIdx = i;
  }
  let vaVol = acc[pocIdx].vol;
  let loIdx = pocIdx;
  let hiIdx = pocIdx;
  while (vaVol < totalVol * 0.7 && (loIdx > 0 || hiIdx < acc.length - 1)) {
    const lv = loIdx > 0 ? acc[loIdx - 1].vol : -1;
    const hv = hiIdx < acc.length - 1 ? acc[hiIdx + 1].vol : -1;
    if (hv >= lv && hiIdx < acc.length - 1) {
      hiIdx++;
      vaVol += hv;
    } else if (loIdx > 0) {
      loIdx--;
      vaVol += lv;
    } else {
      break;
    }
  }
  return {
    pocPrice: acc[pocIdx].mid,
    vahPrice: low + (hiIdx + 1) * step,
    valPrice: low + loIdx * step
  };
}

// ---------------------------------------------------------------------------
// Core Math Utilities (Completed-Candle Classic Scanner Core)
// ---------------------------------------------------------------------------

function dropUnclosedCandles(candles: OhlcvCandle[], nowMs = Date.now()): OhlcvCandle[] {
  if (!candles || candles.length <= 2) return candles || [];
  const closed = candles.filter((c) => !Number.isFinite(c.closeTime) || c.closeTime <= nowMs);
  return closed.length >= 2 ? closed : candles.slice(0, -1);
}

function calcEmaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  if (period <= 1) return [...values];
  const k = 2 / (period + 1);
  const out = new Array<number>(values.length);
  if (values.length >= period) {
    let seedSum = 0;
    for (let i = 0; i < period; i++) seedSum += values[i];
    const seed = seedSum / period;
    for (let i = 0; i < period; i++) out[i] = seed;
    for (let i = period; i < values.length; i++) {
      out[i] = values[i] * k + out[i - 1] * (1 - k);
    }
    return out;
  }
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function calcSmaLast(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const slice = values.slice(-Math.min(period, values.length));
  return slice.reduce((acc, v) => acc + v, 0) / slice.length;
}

function calcRsiLast(closes: number[], period = 14): number {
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
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function calcMacd(closes: number[]): {
  macdLine: number;
  signalLine: number;
  histogram: number;
  prevHistogram: number;
} {
  if (closes.length < 35) {
    return { macdLine: 0, signalLine: 0, histogram: 0, prevHistogram: 0 };
  }
  const ema12 = calcEmaSeries(closes, 12);
  const ema26 = calcEmaSeries(closes, 26);
  const macdSeries = ema12.map((v, i) => v - ema26[i]);
  const signalSeries = calcEmaSeries(macdSeries, 9);
  const histSeries = macdSeries.map((v, i) => v - signalSeries[i]);
  const last = histSeries.length - 1;
  return {
    macdLine: macdSeries[last] ?? 0,
    signalLine: signalSeries[last] ?? 0,
    histogram: histSeries[last] ?? 0,
    prevHistogram: histSeries[Math.max(0, last - 1)] ?? 0
  };
}

function calcAtrSeries(candles: OhlcvCandle[], period = 14): number[] {
  if (candles.length === 0) return [];
  const trs: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];
    const prev = candles[i - 1];
    trs.push(
      Math.max(
        curr.high - curr.low,
        Math.abs(curr.high - prev.close),
        Math.abs(curr.low - prev.close)
      )
    );
  }
  const out = new Array<number>(candles.length).fill(trs[0]);
  if (trs.length <= period) {
    let running = 0;
    for (let i = 0; i < trs.length; i++) {
      running += trs[i];
      out[i] = running / (i + 1);
    }
    return out;
  }
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = 0; i < period; i++) out[i] = atr;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
    out[i] = atr;
  }
  return out;
}

function calcSuperTrend(
  candles: OhlcvCandle[],
  atrPeriod = 10,
  multiplier = 3.0
): { direction: 'BULLISH' | 'BEARISH'; line: number } {
  if (candles.length < atrPeriod + 2) {
    const last = candles[candles.length - 1];
    return { direction: 'BULLISH', line: last?.close || 0 };
  }
  const atrSeries = calcAtrSeries(candles, atrPeriod);
  let upperBand = 0;
  let lowerBand = 0;
  let superTrend = candles[0].close;
  let dir: 'BULLISH' | 'BEARISH' = 'BULLISH';

  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prev = candles[i - 1];
    const hl2 = (c.high + c.low) / 2;
    const atr = atrSeries[i] || 0;
    const basicUpper = hl2 + multiplier * atr;
    const basicLower = hl2 - multiplier * atr;

    upperBand = i === 1 || basicUpper < upperBand || prev.close > upperBand ? basicUpper : upperBand;
    lowerBand = i === 1 || basicLower > lowerBand || prev.close < lowerBand ? basicLower : lowerBand;

    if (i === 1) {
      if (c.close >= prev.close) {
        dir = 'BULLISH';
        superTrend = lowerBand;
      } else {
        dir = 'BEARISH';
        superTrend = upperBand;
      }
    } else if (dir === 'BEARISH') {
      if (c.close > upperBand) {
        dir = 'BULLISH';
        superTrend = lowerBand;
      } else {
        dir = 'BEARISH';
        superTrend = upperBand;
      }
    } else {
      if (c.close < lowerBand) {
        dir = 'BEARISH';
        superTrend = upperBand;
      } else {
        dir = 'BULLISH';
        superTrend = lowerBand;
      }
    }
  }

  return { direction: dir, line: superTrend };
}

function calcWilderAdx(
  candles: OhlcvCandle[],
  period = 14
): { adx: number; prevAdx: number; adxRising: boolean; plusDi: number; minusDi: number } {
  if (candles.length < period * 2 + 2) {
    return { adx: 0, prevAdx: 0, adxRising: false, plusDi: 0, minusDi: 0 };
  }

  const tr: number[] = [];
  const plusDm: number[] = [];
  const minusDm: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];
    const prev = candles[i - 1];
    const upMove = curr.high - prev.high;
    const downMove = prev.low - curr.low;
    plusDm.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDm.push(downMove > upMove && downMove > 0 ? downMove : 0);
    tr.push(
      Math.max(
        curr.high - curr.low,
        Math.abs(curr.high - prev.close),
        Math.abs(curr.low - prev.close)
      )
    );
  }

  let smoothTr = tr.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothPlus = plusDm.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothMinus = minusDm.slice(0, period).reduce((a, b) => a + b, 0);

  const dxList: number[] = [];
  let lastPlusDi = 0;
  let lastMinusDi = 0;

  for (let i = period; i < tr.length; i++) {
    if (i > period) {
      smoothTr = smoothTr - smoothTr / period + tr[i];
      smoothPlus = smoothPlus - smoothPlus / period + plusDm[i];
      smoothMinus = smoothMinus - smoothMinus / period + minusDm[i];
    }
    const pDi = smoothTr > 0 ? (smoothPlus / smoothTr) * 100 : 0;
    const mDi = smoothTr > 0 ? (smoothMinus / smoothTr) * 100 : 0;
    const sumDi = pDi + mDi;
    const dx = sumDi > 0 ? (Math.abs(pDi - mDi) / sumDi) * 100 : 0;
    dxList.push(dx);
    lastPlusDi = pDi;
    lastMinusDi = mDi;
  }

  if (dxList.length < period) {
    const avgDx = dxList.reduce((a, b) => a + b, 0) / Math.max(1, dxList.length);
    return {
      adx: avgDx,
      prevAdx: avgDx,
      adxRising: true,
      plusDi: lastPlusDi,
      minusDi: lastMinusDi
    };
  }

  let adx = dxList.slice(0, period).reduce((a, b) => a + b, 0) / period;
  let prevAdx = adx;
  for (let i = period; i < dxList.length; i++) {
    prevAdx = adx;
    adx = (adx * (period - 1) + dxList[i]) / period;
  }

  return {
    adx,
    prevAdx,
    adxRising: adx >= prevAdx,
    plusDi: lastPlusDi,
    minusDi: lastMinusDi
  };
}

function calcSessionVwapWithZ(candles: OhlcvCandle[]): { vwap: number; zScore: number } {
  if (candles.length === 0) return { vwap: 0, zScore: 0 };
  const lastTime = candles[candles.length - 1].openTime;
  const d = new Date(lastTime);
  const utcDayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  let sessionCandles = candles.filter((c) => c.openTime >= utcDayStart);
  if (sessionCandles.length < 16) {
    sessionCandles = candles.slice(-48);
  }
  let pv = 0;
  let vol = 0;
  for (const c of sessionCandles) {
    const typical = (c.high + c.low + c.close) / 3;
    pv += typical * c.volume;
    vol += c.volume;
  }
  const lastClose = candles[candles.length - 1].close;
  const vwap = vol > 0 ? pv / vol : lastClose;
  let varianceSum = 0;
  for (const c of sessionCandles) {
    const typical = (c.high + c.low + c.close) / 3;
    const diff = typical - vwap;
    varianceSum += diff * diff * Math.max(c.volume, 0);
  }
  const std = vol > 0 ? Math.sqrt(varianceSum / vol) : 0;
  const zScore = std > 1e-12 ? (lastClose - vwap) / std : 0;
  return { vwap, zScore };
}

function evaluateSmcStructure(
  candles: OhlcvCandle[],
  direction: SignalDirection,
  atr14: number
): {
  smcStructure: StrategyEvaluationResult['smcStructure'];
  nearKeyLevel: boolean;
  recentSwingLow: number;
  recentSwingHigh: number;
  structureScore: number;
} {
  if (candles.length < 40) {
    const last = candles[candles.length - 1];
    return {
      smcStructure: 'RANGE',
      nearKeyLevel: false,
      recentSwingLow: last?.low || 0,
      recentSwingHigh: last?.high || 0,
      structureScore: 0
    };
  }

  const window = candles.slice(-60);
  const swingHighs: Array<{ idx: number; price: number }> = [];
  const swingLows: Array<{ idx: number; price: number }> = [];

  for (let i = 3; i < window.length - 3; i++) {
    const cur = window[i];
    let isHigh = true;
    let isLow = true;
    for (let j = i - 3; j <= i + 3; j++) {
      if (j === i) continue;
      if (window[j].high >= cur.high) isHigh = false;
      if (window[j].low <= cur.low) isLow = false;
    }
    if (isHigh) swingHighs.push({ idx: i, price: cur.high });
    if (isLow) swingLows.push({ idx: i, price: cur.low });
  }

  const lastPrice = window[window.length - 1].close;
  const recentBars = window.slice(-24);
  const recentSwingLow =
    swingLows.length > 0
      ? swingLows[swingLows.length - 1].price
      : Math.min(...recentBars.map((c) => c.low));
  const recentSwingHigh =
    swingHighs.length > 0
      ? swingHighs[swingHighs.length - 1].price
      : Math.max(...recentBars.map((c) => c.high));

  const prevSwingHigh = swingHighs.length >= 2 ? swingHighs[swingHighs.length - 2].price : recentSwingHigh;
  const prevSwingLow = swingLows.length >= 2 ? swingLows[swingLows.length - 2].price : recentSwingLow;

  let smcStructure: StrategyEvaluationResult['smcStructure'] = 'RANGE';
  if (lastPrice > recentSwingHigh && recentSwingHigh >= prevSwingHigh * 0.999) {
    smcStructure = 'BOS_BULL';
  } else if (lastPrice > prevSwingHigh && recentSwingLow > prevSwingLow) {
    smcStructure = 'CHOCH_BULL';
  } else if (lastPrice < recentSwingLow && recentSwingLow <= prevSwingLow * 1.001) {
    smcStructure = 'BOS_BEAR';
  } else if (lastPrice < prevSwingLow && recentSwingHigh < prevSwingHigh) {
    smcStructure = 'CHOCH_BEAR';
  }

  const tol = Math.max(atr14 * 1.15, lastPrice * 0.005);
  const nearSupport =
    Math.abs(lastPrice - recentSwingLow) <= tol ||
    (prevSwingLow > 0 && Math.abs(lastPrice - prevSwingLow) <= tol);
  const nearResistance =
    Math.abs(lastPrice - recentSwingHigh) <= tol ||
    (prevSwingHigh > 0 && Math.abs(lastPrice - prevSwingHigh) <= tol);
  const nearKeyLevel =
    direction === 'LONG' ? nearSupport || lastPrice > recentSwingHigh : nearResistance || lastPrice < recentSwingLow;

  let structureScore = 0;
  if (direction === 'LONG') {
    if (smcStructure === 'BOS_BULL') structureScore += 10;
    else if (smcStructure === 'CHOCH_BULL') structureScore += 8;
    else if (lastPrice > recentSwingLow && recentSwingLow > prevSwingLow) structureScore += 5;
    if (nearKeyLevel) structureScore += 5;
  } else {
    if (smcStructure === 'BOS_BEAR') structureScore += 10;
    else if (smcStructure === 'CHOCH_BEAR') structureScore += 8;
    else if (lastPrice < recentSwingHigh && recentSwingHigh < prevSwingHigh) structureScore += 5;
    if (nearKeyLevel) structureScore += 5;
  }

  return {
    smcStructure,
    nearKeyLevel,
    recentSwingLow,
    recentSwingHigh,
    structureScore: Math.min(15, structureScore)
  };
}

interface TimeframeTrendCore {
  biasScore: number; // -100 .. +100
  close: number;
  ema9: number;
  ema21: number;
  ema50: number;
  ema55: number;
  ema200: number;
  rsi: number;
  atr: number;
  atrPct: number;
  volumeSpike: number;
  superTrend: { direction: 'BULLISH' | 'BEARISH'; line: number };
  ribbonBull: boolean;
  ribbonBear: boolean;
  ema21DistAtr: number;
  macd: { macdLine: number; signalLine: number; histogram: number; prevHistogram: number };
}

function analyzeTimeframeTrendCore(candles: OhlcvCandle[]): TimeframeTrendCore | null {
  if (candles.length < 55) return null;
  const closes = candles.map((c) => c.close);
  const close = closes[closes.length - 1];
  const ema9 = calcEmaSeries(closes, 9)[closes.length - 1];
  const ema21 = calcEmaSeries(closes, 21)[closes.length - 1];
  const ema50 = calcEmaSeries(closes, 50)[closes.length - 1];
  const ema55 = calcEmaSeries(closes, 55)[closes.length - 1];
  const ema200 = calcEmaSeries(closes, Math.min(200, closes.length))[closes.length - 1];
  const rsi = calcRsiLast(closes, 14);
  const macd = calcMacd(closes);
  const atrSeries = calcAtrSeries(candles, 14);
  const atr = atrSeries[atrSeries.length - 1] || close * 0.008;
  const atrPct = close > 0 ? (atr / close) * 100 : 1.5;
  const superTrend = calcSuperTrend(candles, 10, 3.0);

  const prior20 = candles.length >= 21 ? candles.slice(-21, -1) : candles.slice(-20);
  const avgVol20 = calcSmaLast(prior20.map((c) => c.volume), 20);
  const latestVol = candles[candles.length - 1].volume;
  const volumeSpike = avgVol20 > 0 ? Number((latestVol / avgVol20).toFixed(2)) : 1;

  let biasScore = 0;
  const ribbonBull = ema9 > ema21 && ema21 > ema50 && close > ema21;
  const ribbonBear = ema9 < ema21 && ema21 < ema50 && close < ema21;

  if (ribbonBull) biasScore += 40;
  else if (ribbonBear) biasScore -= 40;
  else if (ema9 > ema21) biasScore += 16;
  else if (ema9 < ema21) biasScore -= 16;

  if (superTrend.direction === 'BULLISH') biasScore += 30;
  else biasScore -= 30;

  if (rsi >= 43 && rsi <= 65) biasScore += 20;
  else if (rsi >= 36 && rsi <= 56) biasScore -= 12;

  return {
    biasScore: Math.max(-100, Math.min(100, biasScore)),
    close,
    ema9,
    ema21,
    ema50,
    ema55,
    ema200,
    rsi,
    atr,
    atrPct,
    volumeSpike,
    superTrend,
    ribbonBull,
    ribbonBear,
    ema21DistAtr: atr > 0 ? (close - ema21) / atr : 0,
    macd
  };
}

function summarizeHtfFromCore(
  core: TimeframeTrendCore | null,
  timeframe: '1H' | '4H'
): HtfTimeframeSummary | null {
  if (!core) return null;
  let bias: HtfBias = 'NEUTRAL';
  if (core.ema21 > core.ema50 && core.close > core.ema50 && core.biasScore > 0) {
    bias = 'BULLISH';
  } else if (core.ema21 < core.ema50 && core.close < core.ema50 && core.biasScore < 0) {
    bias = 'BEARISH';
  }

  return {
    timeframe,
    bias,
    close: core.close,
    ema9: core.ema9,
    ema21: core.ema21,
    ema55: core.ema55,
    ema200: core.ema200,
    superTrendDirection: core.superTrend.direction,
    superTrendLine: core.superTrend.line
  };
}

function evaluateBtcCompletedGuard(
  btcPrimary: OhlcvCandle[] | undefined,
  btc1h: OhlcvCandle[] | undefined
): {
  btcTrendBias: number;
  vetoLong: boolean;
  vetoShort: boolean;
  drop1BarPct: number;
  drop4BarPct: number;
  volRatio: number;
} {
  let btcTrendBias = 0;
  let vetoLong = false;
  let vetoShort = false;
  let drop1BarPct = 0;
  let drop4BarPct = 0;
  let volRatio = 1.0;

  if (Array.isArray(btcPrimary) && btcPrimary.length >= 21) {
    const curr = btcPrimary[btcPrimary.length - 1];
    const prev1 = btcPrimary[btcPrimary.length - 2];
    const prev4 = btcPrimary[btcPrimary.length - 5];
    drop1BarPct = prev1.close > 0 ? ((curr.close - prev1.close) / prev1.close) * 100 : 0;
    drop4BarPct = prev4.close > 0 ? ((curr.close - prev4.close) / prev4.close) * 100 : 0;

    const prior20 = btcPrimary.slice(-21, -1);
    const avgVol20 = prior20.reduce((sum, b) => sum + b.volume, 0) / prior20.length;
    volRatio = avgVol20 > 0 ? curr.volume / avgVol20 : 1.0;

    vetoLong = (drop1BarPct <= -0.60 || drop4BarPct <= -1.25) && volRatio >= 1.25;
    vetoShort = (drop1BarPct >= 0.55 || drop4BarPct >= 1.10) && volRatio >= 1.10;
  }

  if (Array.isArray(btcPrimary) && btcPrimary.length >= 55 && Array.isArray(btc1h) && btc1h.length >= 55) {
    const cP = analyzeTimeframeTrendCore(btcPrimary);
    const c1 = analyzeTimeframeTrendCore(btc1h);
    if (cP && c1) {
      btcTrendBias = cP.biasScore * 0.4 + c1.biasScore * 0.6;
    }
  }

  return { btcTrendBias, vetoLong, vetoShort, drop1BarPct, drop4BarPct, volRatio };
}

export interface StrategyEvaluationParams {
  symbol: string;
  candlesPrimary: OhlcvCandle[];
  candles1h: OhlcvCandle[];
  candles4h: OhlcvCandle[];
  btcCandlesPrimary?: OhlcvCandle[];
  btcCandles1h?: OhlcvCandle[];
  fundingRatePct?: number | null;
  topLongShortRatio?: number | null;
  livePrice?: number;
  config?: Partial<StrategyConfig>;
}

// ---------------------------------------------------------------------------
// Dedicated Asymmetric LONG Sequence & SHORT Sequence Pipeline Evaluator
// ---------------------------------------------------------------------------

function evaluateDirectionalSequenceInternal(
  params: StrategyEvaluationParams,
  targetDirection: SignalDirection,
  precomputed?: {
    now: number;
    cfg: StrategyConfig;
    primary: OhlcvCandle[];
    corePrimary: TimeframeTrendCore;
    core1h: TimeframeTrendCore;
    core4h: TimeframeTrendCore;
    htf1h: HtfTimeframeSummary;
    htf4h: HtfTimeframeSummary;
    adxData: ReturnType<typeof calcWilderAdx>;
    vwap: number;
    btcGuard: ReturnType<typeof evaluateBtcCompletedGuard>;
    livePrice: number;
  }
): StrategyEvaluationResult {
  const now = precomputed?.now ?? Date.now();
  const cfg = precomputed?.cfg ?? { ...DEFAULT_STRATEGY_CONFIG, ...(params.config || {}) };
  const symbol = params.symbol.toUpperCase();
  const pair = symbol.endsWith('USDT') ? `${symbol.slice(0, -4)}/USDT` : symbol;

  const primary = precomputed?.primary ?? dropUnclosedCandles(params.candlesPrimary, now);
  const bars1h = dropUnclosedCandles(params.candles1h, now);
  const bars4h = dropUnclosedCandles(params.candles4h, now);

  const corePrimary = precomputed?.corePrimary ?? analyzeTimeframeTrendCore(primary);
  const core1h = precomputed?.core1h ?? analyzeTimeframeTrendCore(bars1h);
  const core4h = precomputed?.core4h ?? analyzeTimeframeTrendCore(bars4h);

  const htf1h = precomputed?.htf1h ?? summarizeHtfFromCore(core1h, '1H');
  const htf4h = precomputed?.htf4h ?? summarizeHtfFromCore(core4h, '4H');

  const lastPrimary = primary[primary.length - 1];
  const livePrice =
    precomputed?.livePrice ??
    (Number.isFinite(params.livePrice) && (params.livePrice || 0) > 0
      ? Number(params.livePrice)
      : lastPrimary?.close || 0);

  if (!corePrimary || !core1h || !core4h || !htf1h || !htf4h || livePrice <= 0) {
    return {
      symbol,
      pair,
      timeframe: cfg.entryTimeframe,
      evaluatedAt: now,
      livePrice,
      htfBias: 'NEUTRAL',
      htf1h,
      htf4h,
      direction: null,
      passed: false,
      rejectionStage: 'DATA_UNAVAILABLE',
      blockReasons: ['Insufficient completed 5M/15M/1H/4H candle history'],
      missingCriteria: ['Candle History (<60 bars)'],
      confluenceScore: 0,
      pillars: { trendScore: 0, momentumScore: 0, volatilityScore: 0, volumeScore: 0, structureScore: 0 },
      adx14: 0,
      plusDi14: 0,
      minusDi14: 0,
      rsi14: 50,
      macdHistogram: 0,
      macdLine: 0,
      macdSignal: 0,
      volumeRatio: 1,
      vwapAligned: false,
      vwap: livePrice,
      atr14: 0,
      smcStructure: 'RANGE',
      nearKeyLevel: false,
      entryPrice: livePrice,
      entryLow: livePrice,
      entryHigh: livePrice,
      stopLoss: livePrice,
      tp1: livePrice,
      tp2: livePrice,
      tp3: livePrice,
      rrRatio: 0,
      rrTp3Ratio: 0,
      leverage: MAX_NEW_SIGNAL_LEVERAGE,
      alignedIndicators: [],
      reasoningSummary: 'Insufficient market history',
      triadNearMissEligible: false,
      triadPromoMissingStage: null
    };
  }

  const macd = corePrimary.macd;
  const adxData = precomputed?.adxData ?? calcWilderAdx(primary, 14);
  const vwap = precomputed?.vwap ?? calcSessionVwapWithZ(primary).vwap;
  const btcGuard =
    precomputed?.btcGuard ??
    evaluateBtcCompletedGuard(
      params.btcCandlesPrimary ? dropUnclosedCandles(params.btcCandlesPrimary, now) : undefined,
      params.btcCandles1h ? dropUnclosedCandles(params.btcCandles1h, now) : undefined
    );

  const rsi14 = corePrimary.rsi;
  const atr14 = corePrimary.atr;
  const atrPct = corePrimary.atrPct;
  const volumeRatio = corePrimary.volumeSpike;
  const isLong = targetDirection === 'LONG';

  let htfBias: HtfBias = 'NEUTRAL';
  if (htf1h.bias === 'BULLISH' && htf4h.bias !== 'BEARISH') htfBias = 'BULLISH';
  else if (htf1h.bias === 'BEARISH' && htf4h.bias !== 'BULLISH') htfBias = 'BEARISH';

  const dirPrimaryBias = isLong ? corePrimary.biasScore : -corePrimary.biasScore;
  const dir1hBias = isLong ? core1h.biasScore : -core1h.biasScore;
  const dir4hBias = isLong ? core4h.biasScore : -core4h.biasScore;
  const dirComposite = Math.max(0, dirPrimaryBias * 0.25 + dir1hBias * 0.40 + dir4hBias * 0.35);

  const allThreeAligned = dirPrimaryBias >= 15 && dir1hBias >= 15 && dir4hBias >= 15;
  const sameSignBonus = allThreeAligned ? 14 : 0;

  let confluenceConditionsMet = 0;
  if (dirComposite >= 25) confluenceConditionsMet += 1;
  if ((isLong && corePrimary.superTrend.direction === 'BULLISH') || (!isLong && corePrimary.superTrend.direction === 'BEARISH')) {
    confluenceConditionsMet += 1;
  }
  if ((isLong && core1h.superTrend.direction === 'BULLISH') || (!isLong && core1h.superTrend.direction === 'BEARISH')) {
    confluenceConditionsMet += 1;
  }
  if (sameSignBonus > 0 || dir1hBias > 15) {
    confluenceConditionsMet += 1;
  }
  confluenceConditionsMet += 1; // Exact 1:2.00 Net R:R (+10% Net TP / -5% Net SL)

  const opposingWarnings: string[] = [];
  if (isLong ? corePrimary.biasScore < 0 : corePrimary.biasScore > 0) opposingWarnings.push('15m Bias');
  if (isLong ? core1h.biasScore < 0 : core1h.biasScore > 0) opposingWarnings.push('1H Bias');
  if (isLong ? core4h.biasScore < 0 : core4h.biasScore > 0) opposingWarnings.push('4H Bias');
  if (isLong ? corePrimary.superTrend.direction === 'BEARISH' : corePrimary.superTrend.direction === 'BULLISH') {
    opposingWarnings.push('15m ST');
  }
  if (isLong ? core1h.superTrend.direction === 'BEARISH' : core1h.superTrend.direction === 'BULLISH') {
    opposingWarnings.push('1H ST');
  }
  const opposingBlocked = opposingWarnings.length >= 2;

  const smc = evaluateSmcStructure(primary, targetDirection, atr14);

  const macdAligned = isLong
    ? macd.histogram > 0 && macd.histogram >= macd.prevHistogram * 0.95
    : macd.histogram < 0 && macd.histogram <= macd.prevHistogram * 0.95;

  const rawScore = Math.round(44 + dirComposite * 0.34 + sameSignBonus * 0.6 + (macdAligned ? 4 : 0));
  const scoreCeilingGate = !opposingBlocked && confluenceConditionsMet >= 4;
  const confluenceScore = Math.max(
    0,
    Math.min(
      90,
      scoreCeilingGate
        ? Math.max(80, Math.min(90, rawScore))
        : Math.min(78, rawScore)
    )
  );

  // Pillar attribution for Forward-Test UI metrics
  const emaStackAligned = isLong ? corePrimary.ribbonBull : corePrimary.ribbonBear;
  const dualSuperTrendAligned =
    (isLong && corePrimary.superTrend.direction === 'BULLISH' && core1h.superTrend.direction === 'BULLISH') ||
    (!isLong && corePrimary.superTrend.direction === 'BEARISH' && core1h.superTrend.direction === 'BEARISH');
  const trendScore = Math.min(
    25,
    (emaStackAligned ? 11 : 0) +
      (dualSuperTrendAligned ? 14 : corePrimary.superTrend.direction === (isLong ? 'BULLISH' : 'BEARISH') ? 7 : 0)
  );
  const safeRsi = isLong ? rsi14 >= 44 && rsi14 <= 62 : rsi14 >= 40.5 && rsi14 <= 56;
  const momentumScore = (safeRsi ? 12 : 4) + (macdAligned ? 8 : 2);
  const diAligned = isLong ? adxData.plusDi > adxData.minusDi : adxData.minusDi > adxData.plusDi;
  const volatilityScore =
    (adxData.adx >= cfg.minAdx ? 10 : 0) +
    (adxData.adxRising ? 5 : 0) +
    (diAligned ? 5 : 0);
  const vwapAligned = isLong ? livePrice >= vwap : livePrice <= vwap;
  const volInSweetSpot = volumeRatio >= cfg.volumeSpikeMultiplier && volumeRatio <= MAX_VOLUME_RATIO;
  const volumeScore = (volInSweetSpot ? 14 : volumeRatio >= 0.8 ? 6 : 0) + (vwapAligned ? 6 : 0);
  const structureScore = smc.structureScore;

  const blockReasons: string[] = [];
  const missingCriteria: string[] = [];
  const alignedIndicators: string[] = [];
  const seqLabel = isLong ? 'LONG_SEQUENCE' : 'SHORT_SEQUENCE';

  // Gate 1: Strict 1H + 4H + 1H EMA200 macro filter
  const ema200Aligned1h = isLong ? core1h.close > core1h.ema200 : core1h.close < core1h.ema200;
  let htfBlocked = false;
  if (cfg.htfAlignmentMode === 'STRICT') {
    // Strict 4H alignment: hard-block any MIXED or opposing 4H bias
    const strictLongOk = isLong && htf1h.bias === 'BULLISH' && htf4h.bias === 'BULLISH' && ema200Aligned1h;
    const strictShortOk = !isLong && htf1h.bias === 'BEARISH' && htf4h.bias === 'BEARISH' && ema200Aligned1h;
    htfBlocked = !(strictLongOk || strictShortOk);
  } else {
    const oppBias: HtfBias = isLong ? 'BEARISH' : 'BULLISH';
    htfBlocked = !ema200Aligned1h || htf1h.bias === oppBias || htf4h.bias === 'NEUTRAL' || htf4h.bias === oppBias;
  }

  if (htfBlocked) {
    blockReasons.push(
      `[${seqLabel}] HTF/EMA200 misaligned (1H=${htf1h.bias}, 4H=${htf4h.bias}, 1H_EMA200=${ema200Aligned1h ? 'OK' : 'NO'})`
    );
    missingCriteria.push(`HTF ${htf1h.bias}/${htf4h.bias}`);
  } else {
    alignedIndicators.push(`${seqLabel} · HTF 1H:${htf1h.bias} 4H:${htf4h.bias}`);
  }

  // Gate 2: Dual SuperTrend (15m + 1H) & EMA Ribbon (9/21/50)
  const ribbonVeto = !emaStackAligned || !dualSuperTrendAligned;
  if (ribbonVeto) {
    blockReasons.push(
      `Dual SuperTrend (${corePrimary.superTrend.direction}/${core1h.superTrend.direction}) or EMA Ribbon unaligned`
    );
    missingCriteria.push(dualSuperTrendAligned ? 'EMA Ribbon 9/21/50' : 'Dual SuperTrend 15m+1H');
  } else {
    alignedIndicators.push('Dual SuperTrend (15m+1H)');
    alignedIndicators.push('EMA Ribbon (9/21/50)');
  }

  // Gate 2B: EMA21 Distance Guard (SHORT <= 1.6 ATR, LONG <= 2.0 ATR)
  const shortTooStretched = !isLong && Math.abs(corePrimary.ema21DistAtr) > 1.6;
  const longTooStretched = isLong && Math.abs(corePrimary.ema21DistAtr) > 2.0;
  if (shortTooStretched || longTooStretched) {
    blockReasons.push(
      `${targetDirection} EMA21 stretched (${Math.abs(corePrimary.ema21DistAtr).toFixed(2)} ATR > ${isLong ? '2.00' : '1.60'} max)`
    );
    missingCriteria.push(`EMA21 <= ${isLong ? '2.0' : '1.6'} ATR`);
  }

  // Gate 2C: Parabolic Volume Profile Extension Guard (> 2.2% beyond POC)
  const vpLevels = computeQuickVolumeProfileLevels(primary);
  const slAbovePoc = isLong && vpLevels.pocPrice > 0 && (livePrice - vpLevels.pocPrice) / vpLevels.pocPrice > 0.022;
  const slBelowPoc = !isLong && vpLevels.pocPrice > 0 && (vpLevels.pocPrice - livePrice) / vpLevels.pocPrice > 0.022;
  const vpLocationBlocked = slAbovePoc || slBelowPoc;
  if (slAbovePoc || slBelowPoc) {
    blockReasons.push(
      `Parabolic extension beyond POC (${vpLevels.pocPrice.toFixed(6)}) — >2.2% fair-value stretch`
    );
    missingCriteria.push('POC Extension <= 2.2%');
  }

  // Gate 3: Wilder ADX Window (18 <= ADX <= 30), Rising ADX, +DI/-DI
  const maxAdx = cfg.maxAdx ?? 30;
  const adxAboveCeiling = adxData.adx > maxAdx;
  const adxBelowFloor = adxData.adx < cfg.minAdx;
  const adxExhaustionVeto = adxAboveCeiling;
  const adxBlocked = adxBelowFloor || adxAboveCeiling || !adxData.adxRising || !diAligned || shortTooStretched || longTooStretched || vpLocationBlocked;
  if (adxBlocked) {
    if (adxExhaustionVeto) {
      blockReasons.push(
        `ADX Ceiling Exhaustion (${adxData.adx.toFixed(1)} > ${maxAdx} max)`
      );
      missingCriteria.push(`ADX ${adxData.adx.toFixed(1)} > ${maxAdx}`);
    } else if (!shortTooStretched && !longTooStretched && !vpLocationBlocked) {
      blockReasons.push(
        `ADX ${adxData.adx.toFixed(1)} (range ${cfg.minAdx}-${maxAdx}, rising=${adxData.adxRising ? 'Y' : 'N'}, DI=${diAligned ? 'OK' : 'OPP'})`
      );
      missingCriteria.push(adxBelowFloor ? `ADX ${adxData.adx.toFixed(1)} < ${cfg.minAdx}` : 'ADX Slope/DI');
    }
  } else {
    alignedIndicators.push(`ADX ${adxData.adx.toFixed(1)} in [${cfg.minAdx}-${maxAdx}] Rising (+DI/-DI)`);
  }

  // Gate 4: MACD Directional Expansion (81.8% WR LONG / 100% WR SHORT)
  const macdBlocked = !macdAligned;
  if (macdBlocked) {
    blockReasons.push(
      `MACD ${targetDirection} expansion required (hist=${macd.histogram.toExponential(2)}, prev=${macd.prevHistogram.toExponential(2)})`
    );
    missingCriteria.push(`MACD ${isLong ? 'Bull' : 'Bear'}`);
  } else {
    alignedIndicators.push(`MACD ${isLong ? 'Bull' : 'Bear'} Expansion`);
  }

  // Gate 5: BTC Trend Bias & Dump/Pump Guard
  const btcBlocked =
    symbol !== 'BTCUSDT' &&
    Boolean(params.btcCandlesPrimary?.length) &&
    ((isLong && (btcGuard.btcTrendBias < 0 || btcGuard.vetoLong)) ||
      (!isLong && (btcGuard.btcTrendBias > 0 || btcGuard.vetoShort)));
  if (btcBlocked) {
    blockReasons.push(
      `BTC Guard blocked ${targetDirection} (bias=${btcGuard.btcTrendBias.toFixed(1)}, 1b=${btcGuard.drop1BarPct.toFixed(2)}%)`
    );
    missingCriteria.push('BTC Trend Guard');
  }

  // Gate 6: Completed-candle volume sweet spot (1.1x .. 2.2x)
  const volumeBlocked = !volInSweetSpot;
  if (volumeBlocked) {
    blockReasons.push(
      `Volume ${volumeRatio.toFixed(2)}x outside ${cfg.volumeSpikeMultiplier.toFixed(1)}x-${MAX_VOLUME_RATIO}x`
    );
    missingCriteria.push(`Vol ${volumeRatio.toFixed(2)}x`);
  } else {
    alignedIndicators.push(`Vol ${volumeRatio.toFixed(2)}x Sweet Spot`);
  }

  // Gate 7: Calibrated RSI safe zone (44-62 LONG / 40.5-56 SHORT)
  if (!safeRsi) {
    blockReasons.push(`RSI ${rsi14.toFixed(1)} outside ${isLong ? '44-62' : '40.5-56'} safe zone`);
    missingCriteria.push(`RSI ${rsi14.toFixed(0)}`);
  } else {
    alignedIndicators.push(`RSI(${rsi14.toFixed(0)}) Safe Zone`);
  }

  // Gate 8: ATR14 Momentum & 5x SL Cushion (0.30% - 1.10%)
  const atrBlocked = atrPct < MIN_ATR14_PCT_FOR_5X || atrPct > MAX_ATR14_PCT_FOR_5X;
  if (atrBlocked) {
    blockReasons.push(`ATR14 ${atrPct.toFixed(2)}% outside 0.30%-1.10% (5x SL sweet spot)`);
    missingCriteria.push(`ATR ${atrPct.toFixed(2)}%`);
  }

  // Gate 9: Live Futures Funding & L/S Crowd Guard
  let fundingBlocked = false;
  if (typeof params.fundingRatePct === 'number' && Number.isFinite(params.fundingRatePct)) {
    const crowdedLong = isLong && params.fundingRatePct >= 0.04;
    const crowdedShort = !isLong && params.fundingRatePct <= -0.04;
    if (crowdedLong || crowdedShort) {
      fundingBlocked = true;
      blockReasons.push(`Crowded funding ${params.fundingRatePct}%`);
      missingCriteria.push(`Funding ${params.fundingRatePct}%`);
    }
  }
  if (typeof params.topLongShortRatio === 'number' && Number.isFinite(params.topLongShortRatio) && params.topLongShortRatio > 0) {
    const crowdedLsLong = isLong && params.topLongShortRatio > 2.8;
    const crowdedLsShort = !isLong && params.topLongShortRatio < 0.35;
    if (crowdedLsLong || crowdedLsShort) {
      fundingBlocked = true;
      blockReasons.push(`Crowded Top L/S ratio ${params.topLongShortRatio.toFixed(2)}`);
      missingCriteria.push(`L/S ${params.topLongShortRatio.toFixed(2)}`);
    }
  }

  // Gate 10: Asymmetric Confluence Score (LONG >= 80, SHORT >= 82)
  const requiredScore = isLong ? cfg.minConfluenceScore : Math.max(cfg.minConfluenceScore, 82);
  const confluenceBlocked = confluenceScore < requiredScore || !scoreCeilingGate;
  if (confluenceBlocked) {
    blockReasons.push(`Score ${confluenceScore} < ${requiredScore}`);
    missingCriteria.push(`Score ${confluenceScore}/${requiredScore}`);
  }

  if (opposingBlocked) {
    blockReasons.push(`Opposing indicators veto (${opposingWarnings.length}/5: ${opposingWarnings.join(', ')})`);
    missingCriteria.push(`${opposingWarnings.length} opposing signals`);
  }

  // Exact 5x Leverage Risk Core: Single +10.0% Net TP & -5.0% Net SL (NO TP2/TP3/BE)
  const effectiveLeverage = Math.max(1, Math.min(MAX_NEW_SIGNAL_LEVERAGE, Number(cfg.leverage || 5)));
  const feeRate = Number.isFinite(cfg.roundTripFeeRate) ? Number(cfg.roundTripFeeRate) : 0.001;
  const zoneHalf = Math.min(atr14 * 0.25, livePrice * 0.0025);
  const entryLow = livePrice - zoneHalf;
  const entryHigh = livePrice + zoneHalf;
  const entryPrice = livePrice;

  const feeLevFraction = feeRate * effectiveLeverage;
  const slMove = Math.max(0.001, (0.05 - feeLevFraction) / effectiveLeverage);
  const stopLoss = isLong ? entryPrice * (1 - slMove) : entryPrice * (1 + slMove);

  const tp1SpotMove = 0.10 / effectiveLeverage + feeRate;
  const tp1 = isLong
    ? entryPrice * (1 + tp1SpotMove)
    : Math.max(entryPrice * 0.05, entryPrice * (1 - tp1SpotMove));

  const rrRatio = 2.0;
  const rrBlocked = rrRatio < cfg.minRiskReward;
  if (rrBlocked) {
    blockReasons.push(`RR 1:${rrRatio.toFixed(2)} < 1:${cfg.minRiskReward.toFixed(1)}`);
  }

  let rejectionStage: RejectionStage = 'NONE';
  if (opposingBlocked || ribbonVeto || btcBlocked || fundingBlocked || macdBlocked) {
    rejectionStage = 'OPPOSING_INDICATORS';
  } else if (htfBlocked) {
    rejectionStage = 'HTF_MISALIGNED';
  } else if (adxBlocked) {
    rejectionStage = 'ADX_LOW';
  } else if (volumeBlocked) {
    rejectionStage = 'VOLUME_VWAP';
  } else if (confluenceBlocked || !safeRsi || atrBlocked) {
    rejectionStage = 'CONFLUENCE_LOW';
  } else if (rrBlocked) {
    rejectionStage = 'RR_LOW';
  }

  const passed =
    !opposingBlocked &&
    !ribbonVeto &&
    !htfBlocked &&
    !adxBlocked &&
    !macdBlocked &&
    !btcBlocked &&
    !volumeBlocked &&
    safeRsi &&
    !atrBlocked &&
    !fundingBlocked &&
    !confluenceBlocked &&
    !rrBlocked;

  const reasoningSummary = passed
    ? alignedIndicators.slice(0, 4).join(' · ')
    : blockReasons.join(' · ') || `Awaiting ${seqLabel} +10% Net setup`;

  const triadNearMissEligible =
    !passed &&
    !opposingBlocked &&
    !ribbonVeto &&
    !htfBlocked &&
    !adxBlocked &&
    !macdBlocked &&
    !btcBlocked &&
    safeRsi &&
    !atrBlocked &&
    !fundingBlocked &&
    !rrBlocked &&
    volumeRatio >= 0.9 &&
    volumeRatio <= MAX_VOLUME_RATIO &&
    confluenceScore >= (isLong ? 74 : 76);

  const triadPromoMissingStage: 'VOL' | 'SCORE' | null = triadNearMissEligible
    ? volumeBlocked
      ? 'VOL'
      : 'SCORE'
    : null;

  return {
    symbol,
    pair,
    timeframe: cfg.entryTimeframe,
    evaluatedAt: now,
    livePrice,
    htfBias,
    htf1h,
    htf4h,
    direction: targetDirection,
    passed,
    rejectionStage,
    blockReasons,
    missingCriteria,
    confluenceScore,
    pillars: {
      trendScore,
      momentumScore,
      volatilityScore,
      volumeScore,
      structureScore
    },
    adx14: Number(adxData.adx.toFixed(2)),
    plusDi14: Number(adxData.plusDi.toFixed(2)),
    minusDi14: Number(adxData.minusDi.toFixed(2)),
    rsi14: Number(rsi14.toFixed(2)),
    macdHistogram: macd.histogram,
    macdLine: macd.macdLine,
    macdSignal: macd.signalLine,
    volumeRatio,
    vwapAligned,
    vwap,
    atr14,
    smcStructure: smc.smcStructure,
    nearKeyLevel: smc.nearKeyLevel,
    entryPrice,
    entryLow,
    entryHigh,
    stopLoss,
    tp1,
    tp2: tp1,
    tp3: tp1,
    rrRatio,
    rrTp3Ratio: rrRatio,
    leverage: effectiveLeverage,
    alignedIndicators,
    reasoningSummary,
    triadNearMissEligible,
    triadPromoMissingStage
  };
}

export function evaluateLongSequence(params: StrategyEvaluationParams): StrategyEvaluationResult {
  return evaluateDirectionalSequenceInternal(params, 'LONG');
}

export function evaluateShortSequence(params: StrategyEvaluationParams): StrategyEvaluationResult {
  return evaluateDirectionalSequenceInternal(params, 'SHORT');
}

export function evaluateLongSpecialist(
  params: StrategyEvaluationParams,
  precomputed?: Parameters<typeof evaluateDirectionalSequenceInternal>[2]
): StrategyEvaluationResult {
  return evaluateDirectionalSequenceInternal(params, 'LONG', precomputed);
}

export function evaluateShortSpecialist(
  params: StrategyEvaluationParams,
  precomputed?: Parameters<typeof evaluateDirectionalSequenceInternal>[2]
): StrategyEvaluationResult {
  return evaluateDirectionalSequenceInternal(params, 'SHORT', precomputed);
}

export interface SpecialistConflictResolution {
  conflictSkipped: boolean;
  winner: StrategyEvaluationResult | null;
  lockStatusBadge: string | null;
  reason: string | null;
  scoreMarginDiff: number;
}

export function resolveSpecialistPairConflict(
  longEval: StrategyEvaluationResult,
  shortEval: StrategyEvaluationResult,
  mode: ConflictResolutionMode = DEFAULT_CONFLICT_RESOLUTION_MODE,
  scoreMargin = SCORE_WINNER_MIN_MARGIN
): SpecialistConflictResolution {
  const scoreMarginDiff = Math.abs(longEval.confluenceScore - shortEval.confluenceScore);
  if (longEval.passed && shortEval.passed) {
    if (mode === 'SCORE_MARGIN_15' && scoreMarginDiff >= scoreMargin) {
      const winner = longEval.confluenceScore >= shortEval.confluenceScore ? longEval : shortEval;
      return {
        conflictSkipped: false,
        winner: {
          ...winner,
          conflictSkipped: false,
          lockStatusBadge: null,
          parallelSpecialistSummary: {
            longPassed: true,
            shortPassed: true,
            longScore: longEval.confluenceScore,
            shortScore: shortEval.confluenceScore,
            conflictResolutionMode: mode
          }
        },
        lockStatusBadge: null,
        reason: null,
        scoreMarginDiff
      };
    }

    const reason =
      mode === 'SCORE_MARGIN_15'
        ? `CONFLICT_SKIPPED: Both LONG (${longEval.confluenceScore}) & SHORT (${shortEval.confluenceScore}) triggered with margin ${scoreMarginDiff} < ${scoreMargin} (choppy/indecisive)`
        : `CONFLICT_SKIPPED: Both LONG (${longEval.confluenceScore}) & SHORT (${shortEval.confluenceScore}) specialists triggered on same candle (choppy/indecisive)`;

    return {
      conflictSkipped: true,
      winner: null,
      lockStatusBadge: 'CONFLICT_SKIPPED',
      reason,
      scoreMarginDiff
    };
  }

  if (longEval.passed) {
    return {
      conflictSkipped: false,
      winner: {
        ...longEval,
        conflictSkipped: false,
        lockStatusBadge: null,
        parallelSpecialistSummary: {
          longPassed: true,
          shortPassed: false,
          longScore: longEval.confluenceScore,
          shortScore: shortEval.confluenceScore,
          conflictResolutionMode: mode
        }
      },
      lockStatusBadge: null,
      reason: null,
      scoreMarginDiff
    };
  }

  if (shortEval.passed) {
    return {
      conflictSkipped: false,
      winner: {
        ...shortEval,
        conflictSkipped: false,
        lockStatusBadge: null,
        parallelSpecialistSummary: {
          longPassed: false,
          shortPassed: true,
          longScore: longEval.confluenceScore,
          shortScore: shortEval.confluenceScore,
          conflictResolutionMode: mode
        }
      },
      lockStatusBadge: null,
      reason: null,
      scoreMarginDiff
    };
  }

  return {
    conflictSkipped: false,
    winner: null,
    lockStatusBadge: null,
    reason: null,
    scoreMarginDiff
  };
}

// ---------------------------------------------------------------------------
// Public Asymmetric Multi-Sequence Evaluation (+10% Net ROI Core)
// Evaluates dedicated LONG Specialist and SHORT Specialist in parallel with
// Strict Same-Pair Mutual Exclusion Conflict Resolution
// ---------------------------------------------------------------------------

export function evaluateMultiConfluenceSignal(params: StrategyEvaluationParams): StrategyEvaluationResult {
  const cfg: StrategyConfig = { ...DEFAULT_STRATEGY_CONFIG, ...(params.config || {}) };
  const conflictMode = cfg.conflictResolutionMode || DEFAULT_CONFLICT_RESOLUTION_MODE;
  const minMargin = cfg.scoreWinnerMinMargin ?? SCORE_WINNER_MIN_MARGIN;
  const now = Date.now();

  const primary = dropUnclosedCandles(params.candlesPrimary, now);
  const bars1h = dropUnclosedCandles(params.candles1h, now);
  const bars4h = dropUnclosedCandles(params.candles4h, now);
  const btcPrimary = params.btcCandlesPrimary ? dropUnclosedCandles(params.btcCandlesPrimary, now) : undefined;
  const btc1h = params.btcCandles1h ? dropUnclosedCandles(params.btcCandles1h, now) : undefined;

  const corePrimary = analyzeTimeframeTrendCore(primary);
  const core1h = analyzeTimeframeTrendCore(bars1h);
  const core4h = analyzeTimeframeTrendCore(bars4h);

  const htf1h = summarizeHtfFromCore(core1h, '1H');
  const htf4h = summarizeHtfFromCore(core4h, '4H');

  const lastPrimary = primary[primary.length - 1];
  const livePrice =
    Number.isFinite(params.livePrice) && (params.livePrice || 0) > 0
      ? Number(params.livePrice)
      : lastPrimary?.close || 0;

  if (!corePrimary || !core1h || !core4h || !htf1h || !htf4h || livePrice <= 0) {
    return evaluateLongSpecialist(params, {
      now,
      cfg,
      primary,
      corePrimary: corePrimary as any,
      core1h: core1h as any,
      core4h: core4h as any,
      htf1h: htf1h as any,
      htf4h: htf4h as any,
      adxData: { adx: 0, prevAdx: 0, adxRising: false, plusDi: 0, minusDi: 0 },
      vwap: livePrice,
      btcGuard: { btcTrendBias: 0, vetoLong: false, vetoShort: false, drop1BarPct: 0, drop4BarPct: 0, volRatio: 1 },
      livePrice
    });
  }

  const shared = {
    now,
    cfg,
    primary,
    corePrimary,
    core1h,
    core4h,
    htf1h,
    htf4h,
    adxData: calcWilderAdx(primary, 14),
    vwap: calcSessionVwapWithZ(primary).vwap,
    btcGuard: evaluateBtcCompletedGuard(btcPrimary, btc1h),
    livePrice
  };

  const longEval = evaluateLongSpecialist(params, shared);
  const shortEval = evaluateShortSpecialist(params, shared);
  const resolution = resolveSpecialistPairConflict(longEval, shortEval, conflictMode, minMargin);

  if (resolution.conflictSkipped) {
    const base = longEval.confluenceScore >= shortEval.confluenceScore ? longEval : shortEval;
    return {
      ...base,
      direction: null,
      passed: false,
      rejectionStage: 'CONFLICT_SKIPPED',
      conflictSkipped: true,
      lockStatusBadge: 'CONFLICT_SKIPPED',
      blockReasons: [resolution.reason || 'CONFLICT_SKIPPED: Choppy/indecisive market'],
      missingCriteria: ['Mutual Exclusion Conflict Lock'],
      reasoningSummary: resolution.reason || 'CONFLICT_SKIPPED: Choppy/indecisive market',
      parallelSpecialistSummary: {
        longPassed: true,
        shortPassed: true,
        longScore: longEval.confluenceScore,
        shortScore: shortEval.confluenceScore,
        conflictResolutionMode: conflictMode
      }
    };
  }

  if (resolution.winner) {
    return resolution.winner;
  }

  const compositeBias = corePrimary.biasScore * 0.25 + core1h.biasScore * 0.40 + core4h.biasScore * 0.35;
  const preferred =
    longEval.confluenceScore === shortEval.confluenceScore
      ? compositeBias >= 0
        ? longEval
        : shortEval
      : longEval.confluenceScore > shortEval.confluenceScore
      ? longEval
      : shortEval;

  return {
    ...preferred,
    conflictSkipped: false,
    lockStatusBadge: null,
    parallelSpecialistSummary: {
      longPassed: false,
      shortPassed: false,
      longScore: longEval.confluenceScore,
      shortScore: shortEval.confluenceScore,
      conflictResolutionMode: conflictMode
    }
  };
}
