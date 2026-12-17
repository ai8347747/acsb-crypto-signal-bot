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

export interface StrategyConfig {
  entryTimeframe: EntryTimeframe;
  minConfluenceScore: number; // default 75
  minRiskReward: number; // default 2.0
  minAdx: number; // default 20 (strict block below)
  volumeSpikeMultiplier: number; // default 1.3
}

export const DEFAULT_STRATEGY_CONFIG: StrategyConfig = {
  entryTimeframe: '15m',
  minConfluenceScore: 75,
  minRiskReward: 2.0,
  minAdx: 20,
  volumeSpikeMultiplier: 1.3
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
  blockReasons: string[];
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
  rrRatio: number; // TP2 reward / SL risk (and guaranteed >= 2.0 when passed)
  rrTp3Ratio: number;
  alignedIndicators: string[];
  reasoningSummary: string;
}

// ---------------------------------------------------------------------------
// Core Math Utilities (Zero-Mock Pure Technical Series)
// ---------------------------------------------------------------------------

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

    if (superTrend === upperBand) {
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
): { adx: number; plusDi: number; minusDi: number } {
  if (candles.length < period * 2 + 2) {
    return { adx: 0, plusDi: 0, minusDi: 0 };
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
    return { adx: avgDx, plusDi: lastPlusDi, minusDi: lastMinusDi };
  }

  let adx = dxList.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxList.length; i++) {
    adx = (adx * (period - 1) + dxList[i]) / period;
  }

  return { adx, plusDi: lastPlusDi, minusDi: lastMinusDi };
}

function calcSessionVwap(candles: OhlcvCandle[]): number {
  if (candles.length === 0) return 0;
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
  return vol > 0 ? pv / vol : candles[candles.length - 1].close;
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
  const nearSupport = Math.abs(lastPrice - recentSwingLow) <= tol || (prevSwingLow > 0 && Math.abs(lastPrice - prevSwingLow) <= tol);
  const nearResistance = Math.abs(lastPrice - recentSwingHigh) <= tol || (prevSwingHigh > 0 && Math.abs(lastPrice - prevSwingHigh) <= tol);
  const nearKeyLevel = direction === 'LONG' ? nearSupport || lastPrice > recentSwingHigh : nearResistance || lastPrice < recentSwingLow;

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

function summarizeHtf(candles: OhlcvCandle[], timeframe: '1H' | '4H'): HtfTimeframeSummary | null {
  if (candles.length < 60) return null;
  const closes = candles.map((c) => c.close);
  const close = closes[closes.length - 1];
  const ema9 = calcEmaSeries(closes, 9)[closes.length - 1];
  const ema21 = calcEmaSeries(closes, 21)[closes.length - 1];
  const ema55 = calcEmaSeries(closes, 55)[closes.length - 1];
  const ema200 = calcEmaSeries(closes, Math.min(200, closes.length))[closes.length - 1];
  const st = calcSuperTrend(candles, 10, 3.0);

  const bullRibbon = close > ema21 && ema9 > ema21 && ema21 > ema55;
  const bearRibbon = close < ema21 && ema9 < ema21 && ema21 < ema55;

  let bias: HtfBias = 'NEUTRAL';
  if ((bullRibbon && st.direction === 'BULLISH') || (bullRibbon && close > ema200) || (st.direction === 'BULLISH' && close > ema55 && ema9 >= ema21)) {
    bias = 'BULLISH';
  } else if ((bearRibbon && st.direction === 'BEARISH') || (bearRibbon && close < ema200) || (st.direction === 'BEARISH' && close < ema55 && ema9 <= ema21)) {
    bias = 'BEARISH';
  }

  return {
    timeframe,
    bias,
    close,
    ema9,
    ema21,
    ema55,
    ema200,
    superTrendDirection: st.direction,
    superTrendLine: st.line
  };
}

// ---------------------------------------------------------------------------
// Public Multi-Confluence Strategy Evaluation Entrypoint
// ---------------------------------------------------------------------------

export function evaluateMultiConfluenceSignal(params: {
  symbol: string;
  candlesPrimary: OhlcvCandle[];
  candles1h: OhlcvCandle[];
  candles4h: OhlcvCandle[];
  livePrice?: number;
  config?: Partial<StrategyConfig>;
}): StrategyEvaluationResult {
  const cfg: StrategyConfig = { ...DEFAULT_STRATEGY_CONFIG, ...(params.config || {}) };
  const symbol = params.symbol.toUpperCase();
  const pair = symbol.endsWith('USDT') ? `${symbol.slice(0, -4)}/USDT` : symbol;
  const now = Date.now();

  const primary = params.candlesPrimary;
  const htf1h = summarizeHtf(params.candles1h, '1H');
  const htf4h = summarizeHtf(params.candles4h, '4H');

  const lastPrimary = primary[primary.length - 1];
  const livePrice = Number.isFinite(params.livePrice) && (params.livePrice || 0) > 0 ? Number(params.livePrice) : lastPrimary?.close || 0;

  if (!htf1h || !htf4h || primary.length < 60 || livePrice <= 0) {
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
      blockReasons: ['Insufficient 5M/15M/1H/4H candle history'],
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
      alignedIndicators: [],
      reasoningSummary: 'Insufficient market history'
    };
  }

  // 1. Strict HTF Alignment Gate (1H + 4H must agree strictly)
  let htfBias: HtfBias = 'NEUTRAL';
  if (htf1h.bias === 'BULLISH' && htf4h.bias === 'BULLISH') {
    htfBias = 'BULLISH';
  } else if (htf1h.bias === 'BEARISH' && htf4h.bias === 'BEARISH') {
    htfBias = 'BEARISH';
  }

  const direction: SignalDirection | null =
    htfBias === 'BULLISH' ? 'LONG' : htfBias === 'BEARISH' ? 'SHORT' : null;
  const evalDirection: SignalDirection = direction || (htf1h.close >= htf1h.ema21 ? 'LONG' : 'SHORT');
  const isLong = evalDirection === 'LONG';

  // Primary entry timeframe indicators
  const closes = primary.map((c) => c.close);
  const ema9 = calcEmaSeries(closes, 9)[closes.length - 1];
  const ema21 = calcEmaSeries(closes, 21)[closes.length - 1];
  const ema55 = calcEmaSeries(closes, 55)[closes.length - 1];
  const ema200 = calcEmaSeries(closes, Math.min(200, closes.length))[closes.length - 1];
  const stPrimary = calcSuperTrend(primary, 10, 3.0);
  const rsi14 = calcRsiLast(closes, 14);
  const macd = calcMacd(closes);
  const adxData = calcWilderAdx(primary, 14);
  const atrSeries = calcAtrSeries(primary, 14);
  const atr14 = atrSeries[atrSeries.length - 1] || livePrice * 0.008;
  const vwap = calcSessionVwap(primary);

  // Volume spike confirmation vs 20-period completed average
  const volCompleted20 = primary.slice(-21, -1).map((c) => c.volume);
  const avgVol20 = calcSmaLast(volCompleted20, 20);
  const prevBarVol = primary[primary.length - 2]?.volume || 0;
  const currBarVol = primary[primary.length - 1]?.volume || 0;
  const peakRecentVol = Math.max(prevBarVol, currBarVol);
  const volumeRatio = avgVol20 > 0 ? Number((peakRecentVol / avgVol20).toFixed(2)) : 1;

  // SMC BOS / CHoCH & Swing S/R structure
  const smc = evaluateSmcStructure(primary, evalDirection, atr14);

  const blockReasons: string[] = [];
  const alignedIndicators: string[] = [];

  if (!direction) {
    blockReasons.push(`HTF conflict (1H=${htf1h.bias}, 4H=${htf4h.bias})`);
  } else {
    alignedIndicators.push(`HTF 1H+4H ${htfBias}`);
  }

  // ADX strict sideways/chop guard
  if (adxData.adx < cfg.minAdx) {
    blockReasons.push(`ADX ${adxData.adx.toFixed(1)} < ${cfg.minAdx} (Choppy/Sideways)`);
  }

  // Anti-chase RSI filter
  const rsiOverboughtChase = isLong && rsi14 > 72;
  const rsiOversoldChase = !isLong && rsi14 < 28;
  if (rsiOverboughtChase) {
    blockReasons.push(`RSI ${rsi14.toFixed(1)} Overbought (>72 anti-chase)`);
  }
  if (rsiOversoldChase) {
    blockReasons.push(`RSI ${rsi14.toFixed(1)} Oversold (<28 anti-chase)`);
  }

  // -------------------------------------------------------------------------
  // Weighted Confluence Scoring (0 - 100)
  // 1) Trend (25): EMA Ribbon 9/21/55/200 (15) + SuperTrend 10,3 (10)
  // -------------------------------------------------------------------------
  let trendScore = 0;
  const emaStackFull = isLong
    ? ema9 > ema21 && ema21 > ema55 && livePrice > ema200
    : ema9 < ema21 && ema21 < ema55 && livePrice < ema200;
  const emaStackPartial = isLong
    ? livePrice > ema21 && ema9 > ema21 && ema21 >= ema55
    : livePrice < ema21 && ema9 < ema21 && ema21 <= ema55;

  if (emaStackFull) {
    trendScore += 15;
    alignedIndicators.push('EMA Ribbon (9/21/55/200)');
  } else if (emaStackPartial) {
    trendScore += 10;
    alignedIndicators.push('EMA Ribbon (9/21/55)');
  }

  const stAligned = isLong ? stPrimary.direction === 'BULLISH' : stPrimary.direction === 'BEARISH';
  if (stAligned) {
    trendScore += 10;
    alignedIndicators.push('SuperTrend (10,3)');
  }

  // 2) Momentum (20): RSI healthy zone (10) + MACD alignment (10)
  let momentumScore = 0;
  const rsiHealthy = isLong ? rsi14 >= 44 && rsi14 <= 66 : rsi14 >= 34 && rsi14 <= 56;
  const rsiAcceptable = isLong ? rsi14 >= 38 && rsi14 <= 72 : rsi14 >= 28 && rsi14 <= 62;
  if (rsiHealthy) {
    momentumScore += 10;
    alignedIndicators.push(`RSI(${rsi14.toFixed(0)}) Optimal`);
  } else if (rsiAcceptable && !rsiOverboughtChase && !rsiOversoldChase) {
    momentumScore += 5;
  }

  const macdAligned = isLong
    ? macd.macdLine > macd.signalLine && macd.histogram >= macd.prevHistogram
    : macd.macdLine < macd.signalLine && macd.histogram <= macd.prevHistogram;
  const macdCross = isLong ? macd.histogram > 0 : macd.histogram < 0;
  if (macdAligned && macdCross) {
    momentumScore += 10;
    alignedIndicators.push('MACD Momentum');
  } else if (macdAligned || macdCross) {
    momentumScore += 6;
  }

  // 3) Volatility & Trend Strength (20): ADX >= 20 + DI alignment
  let volatilityScore = 0;
  const diAligned = isLong ? adxData.plusDi > adxData.minusDi : adxData.minusDi > adxData.plusDi;
  if (adxData.adx >= cfg.minAdx) {
    const strengthBonus = adxData.adx >= 35 ? 12 : adxData.adx >= 26 ? 9 : 6;
    volatilityScore += strengthBonus;
    if (diAligned) {
      volatilityScore += 8;
      alignedIndicators.push(`ADX ${adxData.adx.toFixed(1)} (+DI/-DI)`);
    } else {
      volatilityScore += 2;
    }
  }

  // 4) Liquidity / Volume (20): Volume Spike >= 1.3x SMA20 (12) + Session VWAP (8)
  let volumeScore = 0;
  if (volumeRatio >= 1.6) {
    volumeScore += 12;
    alignedIndicators.push(`Vol Spike ${volumeRatio.toFixed(2)}x`);
  } else if (volumeRatio >= cfg.volumeSpikeMultiplier) {
    volumeScore += 9;
    alignedIndicators.push(`Vol ${volumeRatio.toFixed(2)}x SMA20`);
  } else if (volumeRatio >= 1.05) {
    volumeScore += 4;
  }

  const vwapAligned = isLong ? livePrice >= vwap : livePrice <= vwap;
  if (vwapAligned) {
    volumeScore += 8;
    alignedIndicators.push(isLong ? 'Above VWAP' : 'Below VWAP');
  }

  // 5) Market Structure / SMC (15): BOS / CHoCH + Key S/R
  const structureScore = smc.structureScore;
  if (smc.smcStructure !== 'RANGE') {
    alignedIndicators.push(`SMC ${smc.smcStructure.replace('_', ' ')}`);
  } else if (smc.nearKeyLevel) {
    alignedIndicators.push('Key S/R Level');
  }

  const confluenceScore = Math.min(
    100,
    Math.max(0, Math.round(trendScore + momentumScore + volatilityScore + volumeScore + structureScore))
  );

  if (confluenceScore < cfg.minConfluenceScore) {
    blockReasons.push(`Score ${confluenceScore} < ${cfg.minConfluenceScore}`);
  }

  // -------------------------------------------------------------------------
  // Dynamic Entry Zone, ATR/Swing Stop Loss, and TP1 / TP2 / TP3 (RR >= 1:2.0)
  // -------------------------------------------------------------------------
  const zoneHalf = Math.min(atr14 * 0.25, livePrice * 0.0022);
  const entryLow = livePrice - zoneHalf;
  const entryHigh = livePrice + zoneHalf;
  const entryPrice = livePrice;

  // Anchor SL around recent swing low/high with ATR buffer, clamped inside sensible bounds
  const minSlDist = atr14 * 1.1;
  const maxSlDist = atr14 * 2.5;
  const swingSlDist = isLong
    ? Math.abs(entryPrice - (smc.recentSwingLow - atr14 * 0.35))
    : Math.abs((smc.recentSwingHigh + atr14 * 0.35) - entryPrice);
  const rawSlDist = Number.isFinite(swingSlDist) && swingSlDist > 0 ? swingSlDist : atr14 * 1.5;
  const slDist = Math.max(minSlDist, Math.min(maxSlDist, rawSlDist));
  const stopLoss = isLong ? Math.max(entryPrice * 0.5, entryPrice - slDist) : entryPrice + slDist;

  // Dynamic TP1 (1.25R), TP2 (2.05R), TP3 (3.20R) ensuring TP2 meets strict >= 1:2.0 RR
  const tp1 = isLong ? entryPrice + slDist * 1.25 : Math.max(entryPrice * 0.05, entryPrice - slDist * 1.25);
  const tp2 = isLong ? entryPrice + slDist * 2.05 : Math.max(entryPrice * 0.05, entryPrice - slDist * 2.05);
  const tp3 = isLong ? entryPrice + slDist * 3.2 : Math.max(entryPrice * 0.05, entryPrice - slDist * 3.2);

  const actualRisk = Math.abs(entryPrice - stopLoss);
  const rrRatio = actualRisk > 0 ? Number((Math.abs(tp2 - entryPrice) / actualRisk).toFixed(2)) : 0;
  const rrTp3Ratio = actualRisk > 0 ? Number((Math.abs(tp3 - entryPrice) / actualRisk).toFixed(2)) : 0;

  if (rrRatio < cfg.minRiskReward) {
    blockReasons.push(`RR 1:${rrRatio.toFixed(2)} < 1:${cfg.minRiskReward.toFixed(1)}`);
  }

  const passed =
    Boolean(direction) &&
    adxData.adx >= cfg.minAdx &&
    !rsiOverboughtChase &&
    !rsiOversoldChase &&
    confluenceScore >= cfg.minConfluenceScore &&
    rrRatio >= cfg.minRiskReward;

  const reasoningSummary = passed
    ? alignedIndicators.slice(0, 5).join(' · ')
    : blockReasons.join(' · ') || 'Awaiting strict multi-confluence alignment';

  return {
    symbol,
    pair,
    timeframe: cfg.entryTimeframe,
    evaluatedAt: now,
    livePrice,
    htfBias,
    htf1h,
    htf4h,
    direction,
    passed,
    blockReasons,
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
    vwap,
    atr14,
    smcStructure: smc.smcStructure,
    nearKeyLevel: smc.nearKeyLevel,
    entryPrice,
    entryLow,
    entryHigh,
    stopLoss,
    tp1,
    tp2,
    tp3,
    rrRatio,
    rrTp3Ratio,
    alignedIndicators,
    reasoningSummary
  };
}
