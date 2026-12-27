/**
 * DeltaRiver Official Extended & Paid/PRO Modules (`deltariver.pro`)
 *
 * Implements the remaining official Free + Paid ("Gosha" PRO Block) features verified
 * from deltariver.pro documentation, changelog (v.0.9.3.8 / v.0.9.3.9), and GOSHA Manual:
 *
 *   1. Paid GOSHA Functional Block:
 *      - "Dontwanter" (counter-trend exhaustion / trap pushing bar) & "Absorption" (engulfing / braking candle)
 *      - 12 Structural Signs ([1..12]) + Mandatory STOP Condition filtering
 *      - Probability / Confluence % rating, CCI reading, formatted signal tags, and signal history
 *   2. Official Basement Oscillators & Divergence Engine (v.0.9.3.9):
 *      - RSI (14), MACD (12,26,9), CCI (14), Stochastic (14,3,3)
 *      - Automated Bullish/Bearish Divergence detection across ZigZag extremes
 *   3. Official Auto-Zoner Fibonacci Correction & Extension Zones:
 *      - Anchored dynamically to live ZigZag high/low swing legs (23.6%, 38.2%, 50%, 61.8%, 78.6%, 127.2%, 161.8%)
 *   4. Cluster Search Anomaly Scanner & Unfinished Auction (Delta Finish) Detector
 *   5. Session Volume Profiles (Asia/London/New York) & Naked POC (nPOC) Untested Magnets
 *   6. Live Time & Sales (Tick Tape) + Tape Velocity & Sweep Burst Detector
 *
 * NOTE: Strictly modular and self-contained. Live trading bot risk core & Classic Specialist
 *       engines remain untouched unless explicitly toggled. Uses real market data only.
 */

import type {
  DeltaRiverKline,
  DeltaRiverTrade,
  ClusterAnalysisResult,
  OrderFlowAnalysisResult,
  DomAnalysisResult,
  ZigZagPivot
} from './deltaRiverEngine';

// ---------------------------------------------------------------------------
// 1. Official Basement Oscillators & Divergences (RSI, MACD, CCI, Stochastic)
// ---------------------------------------------------------------------------
export interface OscillatorSnapshot {
  rsi: number[];
  macdLine: number[];
  macdSignal: number[];
  macdHist: number[];
  cci: number[];
  stochK: number[];
  stochD: number[];
  latest: {
    rsi: number;
    macd: number;
    macdSignal: number;
    macdHist: number;
    cci: number;
    stochK: number;
    stochD: number;
  };
  divergences: Array<{
    indicator: 'RSI' | 'MACD' | 'CCI' | 'STOCH';
    direction: 'BULLISH' | 'BEARISH';
    time: number;
    price: number;
    oscValue: number;
    detail: string;
  }>;
}

function computeEmaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = new Array(values.length).fill(0);
  let ema = values[0];
  out[0] = ema;
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

export function computeBasementOscillators(
  klines: DeltaRiverKline[],
  zigZagPivots: ZigZagPivot[] = []
): OscillatorSnapshot {
  const n = klines.length;
  const empty: OscillatorSnapshot = {
    rsi: [],
    macdLine: [],
    macdSignal: [],
    macdHist: [],
    cci: [],
    stochK: [],
    stochD: [],
    latest: { rsi: 50, macd: 0, macdSignal: 0, macdHist: 0, cci: 0, stochK: 50, stochD: 50 },
    divergences: []
  };
  if (n < 5) return empty;

  const closes = klines.map((k) => k.close);

  // RSI (14, Wilder smoothing)
  const rsi = new Array<number>(n).fill(50);
  const rsiPeriod = 14;
  if (n > rsiPeriod) {
    let avgGain = 0;
    let avgLoss = 0;
    for (let i = 1; i <= rsiPeriod; i++) {
      const ch = closes[i] - closes[i - 1];
      if (ch >= 0) avgGain += ch;
      else avgLoss += Math.abs(ch);
    }
    avgGain /= rsiPeriod;
    avgLoss /= rsiPeriod;
    rsi[rsiPeriod] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    for (let i = rsiPeriod + 1; i < n; i++) {
      const ch = closes[i] - closes[i - 1];
      const gain = ch > 0 ? ch : 0;
      const loss = ch < 0 ? Math.abs(ch) : 0;
      avgGain = (avgGain * (rsiPeriod - 1) + gain) / rsiPeriod;
      avgLoss = (avgLoss * (rsiPeriod - 1) + loss) / rsiPeriod;
      rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    }
  }

  // MACD (12, 26, 9)
  const ema12 = computeEmaSeries(closes, 12);
  const ema26 = computeEmaSeries(closes, 26);
  const macdLine = closes.map((_, i) => ema12[i] - ema26[i]);
  const macdSignal = computeEmaSeries(macdLine, 9);
  const macdHist = macdLine.map((m, i) => m - macdSignal[i]);

  // CCI (14 on Typical Price)
  const cciPeriod = 14;
  const cci = new Array<number>(n).fill(0);
  const tp = klines.map((k) => (k.high + k.low + k.close) / 3);
  for (let i = cciPeriod - 1; i < n; i++) {
    let sum = 0;
    for (let j = i - cciPeriod + 1; j <= i; j++) sum += tp[j];
    const sma = sum / cciPeriod;
    let meanDev = 0;
    for (let j = i - cciPeriod + 1; j <= i; j++) meanDev += Math.abs(tp[j] - sma);
    meanDev /= cciPeriod;
    cci[i] = meanDev > 0 ? (tp[i] - sma) / (0.015 * meanDev) : 0;
  }

  // Stochastic (14, 3, 3)
  const stochPeriod = 14;
  const rawK = new Array<number>(n).fill(50);
  for (let i = stochPeriod - 1; i < n; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - stochPeriod + 1; j <= i; j++) {
      if (klines[j].high > hi) hi = klines[j].high;
      if (klines[j].low < lo) lo = klines[j].low;
    }
    const span = hi - lo;
    rawK[i] = span > 0 ? ((klines[i].close - lo) / span) * 100 : 50;
  }
  const stochK = rawK.map((_, i) => {
    if (i < 2) return rawK[i];
    return (rawK[i] + rawK[i - 1] + rawK[i - 2]) / 3;
  });
  const stochD = stochK.map((_, i) => {
    if (i < 2) return stochK[i];
    return (stochK[i] + stochK[i - 1] + stochK[i - 2]) / 3;
  });

  // Divergence detection across recent ZigZag swing highs/lows
  const divergences: OscillatorSnapshot['divergences'] = [];
  const highs = zigZagPivots.filter((p) => p.type === 'HIGH' && p.index >= 0 && p.index < n);
  const lows = zigZagPivots.filter((p) => p.type === 'LOW' && p.index >= 0 && p.index < n);

  const checkSeriesDiv = (
    name: 'RSI' | 'MACD' | 'CCI' | 'STOCH',
    series: number[],
    tolScale: number
  ) => {
    if (highs.length >= 2) {
      const p1 = highs[highs.length - 2];
      const p2 = highs[highs.length - 1];
      const v1 = series[p1.index];
      const v2 = series[p2.index];
      if (p2.price > p1.price && v2 < v1 - tolScale) {
        divergences.push({
          indicator: name,
          direction: 'BEARISH',
          time: p2.time,
          price: p2.price,
          oscValue: Number(v2.toFixed(2)),
          detail: `Higher High vs lower ${name} (${v1.toFixed(1)} -> ${v2.toFixed(1)})`
        });
      }
    }
    if (lows.length >= 2) {
      const p1 = lows[lows.length - 2];
      const p2 = lows[lows.length - 1];
      const v1 = series[p1.index];
      const v2 = series[p2.index];
      if (p2.price < p1.price && v2 > v1 + tolScale) {
        divergences.push({
          indicator: name,
          direction: 'BULLISH',
          time: p2.time,
          price: p2.price,
          oscValue: Number(v2.toFixed(2)),
          detail: `Lower Low vs higher ${name} (${v1.toFixed(1)} -> ${v2.toFixed(1)})`
        });
      }
    }
  };

  checkSeriesDiv('RSI', rsi, 2.0);
  checkSeriesDiv('CCI', cci, 12.0);
  checkSeriesDiv('STOCH', stochK, 4.0);
  checkSeriesDiv('MACD', macdHist, 0);

  const last = n - 1;
  return {
    rsi,
    macdLine,
    macdSignal,
    macdHist,
    cci,
    stochK,
    stochD,
    latest: {
      rsi: Number(rsi[last].toFixed(1)),
      macd: Number(macdLine[last].toFixed(6)),
      macdSignal: Number(macdSignal[last].toFixed(6)),
      macdHist: Number(macdHist[last].toFixed(6)),
      cci: Number(cci[last].toFixed(1)),
      stochK: Number(stochK[last].toFixed(1)),
      stochD: Number(stochD[last].toFixed(1))
    },
    divergences
  };
}

// ---------------------------------------------------------------------------
// 2. Paid "GOSHA" Functional Block (deltariver.pro PRO Add-on)
// ---------------------------------------------------------------------------
export type GoshaPatternType = 'Absorption' | 'Dontwanter' | 'ImpulseAbsorption';

export interface GoshaSignEvaluation {
  id: number;
  name: string;
  passed: boolean;
  isStopCondition: boolean;
  detail: string;
}

export interface GoshaSignalEvent {
  id: string;
  barIndex: number;
  time: number;
  side: 'BUY' | 'SELL';
  pattern: GoshaPatternType;
  cciValue: number;
  matchedSigns: number[];
  signs: GoshaSignEvaluation[];
  probabilityPct: number;
  timeframe: string;
  price: number;
  cancelledByStop: boolean;
  failedStopSigns: number[];
  formattedLabel: string; // e.g. "BUY – 108 – Absorption – [1 2 3 4 8] – (75%) – 15m"
}

export interface GoshaBlockConfig {
  minCalcDepth: number; // default 40
  absorptionAllowancePct: number; // default 80 (% body engulfing allowance)
  cciThreshold: number; // 90 | 105 | 121 per manual
  minProbabilityPct: number; // default 50
  stopSignIds: number[]; // mandatory sign IDs (e.g. [1, 4])
}

export const DEFAULT_GOSHA_CONFIG: GoshaBlockConfig = {
  minCalcDepth: 40,
  absorptionAllowancePct: 80,
  cciThreshold: 90,
  minProbabilityPct: 50,
  stopSignIds: [1]
};

export interface GoshaBlockResult {
  config: GoshaBlockConfig;
  latestSignal: GoshaSignalEvent | null;
  signals: GoshaSignalEvent[];
  cancelledCount: number;
  buyCount: number;
  sellCount: number;
}

export function evaluateGoshaProBlock(params: {
  klines: DeltaRiverKline[];
  timeframe: string;
  cluster: ClusterAnalysisResult;
  orderFlow: OrderFlowAnalysisResult;
  dom: DomAnalysisResult;
  oscillators: OscillatorSnapshot;
  config?: Partial<GoshaBlockConfig>;
}): GoshaBlockResult {
  const cfg: GoshaBlockConfig = { ...DEFAULT_GOSHA_CONFIG, ...(params.config || {}) };
  const klines = params.klines;
  if (!Array.isArray(klines) || klines.length < 12) {
    return { config: cfg, latestSignal: null, signals: [], cancelledCount: 0, buyCount: 0, sellCount: 0 };
  }

  const depth = Math.max(10, Math.min(klines.length - 6, cfg.minCalcDepth));
  const startIdx = Math.max(6, klines.length - depth);
  const clusterByTime = new Map(params.cluster.candles.map((c) => [c.openTime, c]));
  const signals: GoshaSignalEvent[] = [];
  let cancelledCount = 0;

  for (let i = startIdx; i < klines.length; i++) {
    const prev = klines[i - 1];
    const curr = klines[i];
    const prior5 = klines.slice(i - 5, i);
    const priorChange = prev.close - prior5[0].open;

    const prevBodyTop = Math.max(prev.open, prev.close);
    const prevBodyBot = Math.min(prev.open, prev.close);
    const prevBody = Math.max(1e-9, prevBodyTop - prevBodyBot);
    const currBodyTop = Math.max(curr.open, curr.close);
    const currBodyBot = Math.min(curr.open, curr.close);
    const currBody = Math.max(1e-9, currBodyTop - currBodyBot);
    const currSpan = Math.max(1e-9, curr.high - curr.low);

    const isCurrBull = curr.close > curr.open;
    const isCurrBear = curr.close < curr.open;
    const isPrevBear = prev.close < prev.open;
    const isPrevBull = prev.close > prev.open;

    // Engulfing / Absorption ratio
    const overlapTop = Math.min(prevBodyTop, currBodyTop);
    const overlapBot = Math.max(prevBodyBot, currBodyBot);
    const engulfedPct = prevBody > 0 ? Math.max(0, (overlapTop - overlapBot) / prevBody) * 100 : 0;
    const isAbsorption =
      ((isPrevBear && isCurrBull && curr.close >= prev.open) ||
        (isPrevBull && isCurrBear && curr.close <= prev.open) ||
        engulfedPct >= cfg.absorptionAllowancePct) &&
      isCurrBull !== isCurrBear;

    // Hammer / Shooting star rejection
    const upperWick = curr.high - currBodyTop;
    const lowerWick = currBodyBot - curr.low;
    const isHammer = lowerWick >= currBody * 1.4 && lowerWick >= currSpan * 0.45;
    const isShootingStar = upperWick >= currBody * 1.4 && upperWick >= currSpan * 0.45;

    // Dontwanter: counter-trend pushing bar after 3+ consecutive same-direction bars with elevated vol
    const prev3SameBear = klines.slice(i - 3, i).every((b) => b.close <= b.open);
    const prev3SameBull = klines.slice(i - 3, i).every((b) => b.close >= b.open);
    const avgVol5 = prior5.reduce((s, b) => s + b.volume, 0) / 5;
    const isDontwanterBull = prev3SameBear && isCurrBull && curr.volume >= avgVol5 * 1.05;
    const isDontwanterBear = prev3SameBull && isCurrBear && curr.volume >= avgVol5 * 1.05;

    let side: 'BUY' | 'SELL' | null = null;
    let pattern: GoshaPatternType | null = null;

    if ((isPrevBear && isCurrBull && (isAbsorption || isHammer)) || isDontwanterBull) {
      side = 'BUY';
      pattern = isAbsorption && params.orderFlow.impulseLevels.some((im) => im.time === curr.openTime)
        ? 'ImpulseAbsorption'
        : isAbsorption
        ? 'Absorption'
        : 'Dontwanter';
    } else if ((isPrevBull && isCurrBear && (isAbsorption || isShootingStar)) || isDontwanterBear) {
      side = 'SELL';
      pattern = isAbsorption && params.orderFlow.impulseLevels.some((im) => im.time === curr.openTime)
        ? 'ImpulseAbsorption'
        : isAbsorption
        ? 'Absorption'
        : 'Dontwanter';
    }

    if (!side || !pattern) continue;

    // Compute delta / initiative volume for curr and prev
    const currBuy = Math.max(0, Math.min(curr.volume, curr.takerBuyBaseVol));
    const currSell = Math.max(0, curr.volume - currBuy);
    const currDelta = currBuy - currSell;
    const prevBuy = Math.max(0, Math.min(prev.volume, prev.takerBuyBaseVol));
    const prevSell = Math.max(0, prev.volume - prevBuy);

    const initiativeVol = side === 'BUY' ? currBuy : currSell;
    const oppositePrevVol = side === 'BUY' ? prevSell : prevBuy;
    const oppositeCurrVol = side === 'BUY' ? currSell : currBuy;

    const cciVal = params.oscillators.cci[i] ?? 0;
    const hasOscDiv = params.oscillators.divergences.some(
      (d) =>
        (side === 'BUY' && d.direction === 'BULLISH') ||
        (side === 'SELL' && d.direction === 'BEARISH')
    );
    const hasOfDiv = params.orderFlow.divergences.some(
      (d) =>
        (side === 'BUY' && d.type.includes('BULL')) ||
        (side === 'SELL' && d.type.includes('BEAR'))
    );

    const clBar = clusterByTime.get(curr.openTime);
    const nearZigZag = params.orderFlow.zigZagPivots.some(
      (p) =>
        Math.abs(p.index - i) <= 3 &&
        ((side === 'BUY' && p.type === 'LOW') || (side === 'SELL' && p.type === 'HIGH'))
    );
    const nearZone = params.orderFlow.zones.some(
      (z) =>
        ((side === 'BUY' && z.type === 'DEMAND') || (side === 'SELL' && z.type === 'SUPPLY')) &&
        curr.close >= z.low * 0.995 &&
        curr.close <= z.high * 1.005
    );
    const hasImpulse = params.orderFlow.impulseLevels.some(
      (im) =>
        Math.abs(im.time - curr.openTime) <= 3 * 60_000 ||
        Math.abs(im.price - curr.close) / Math.max(1e-9, curr.close) <= 0.006
    );

    const signDefs: Array<Omit<GoshaSignEvaluation, 'isStopCondition'>> = [
      {
        id: 1,
        name: 'Prior 5-Bar Trend',
        passed: side === 'BUY' ? priorChange < 0 : priorChange > 0,
        detail: `5-bar move ${priorChange >= 0 ? '+' : ''}${((priorChange / Math.max(1e-9, prior5[0].open)) * 100).toFixed(2)}%`
      },
      {
        id: 2,
        name: 'Peak Volume on Bar',
        passed: curr.volume >= avgVol5 * 1.15 && curr.volume >= prev.volume * 0.95,
        detail: `Vol ${(curr.volume / Math.max(1e-9, avgVol5)).toFixed(2)}x 5-bar avg`
      },
      {
        id: 3,
        name: 'Initiative vs Opposite Vol',
        passed: initiativeVol > oppositePrevVol * 0.85 && oppositeCurrVol <= oppositePrevVol,
        detail: `Init ${initiativeVol.toFixed(1)} vs Opp ${oppositeCurrVol.toFixed(1)}`
      },
      {
        id: 4,
        name: 'Engulfing / Absorption',
        passed: engulfedPct >= cfg.absorptionAllowancePct || isAbsorption,
        detail: `Body coverage ${engulfedPct.toFixed(0)}%`
      },
      {
        id: 5,
        name: 'Hammer / Shooting Star',
        passed: side === 'BUY' ? isHammer : isShootingStar,
        detail: side === 'BUY' ? `Lower wick ${((lowerWick / currSpan) * 100).toFixed(0)}%` : `Upper wick ${((upperWick / currSpan) * 100).toFixed(0)}%`
      },
      {
        id: 6,
        name: 'Indicator / Delta Divergence',
        passed: hasOscDiv || hasOfDiv,
        detail: hasOscDiv || hasOfDiv ? 'Aligned divergence' : 'None'
      },
      {
        id: 7,
        name: `CCI Extreme (≥ ${cfg.cciThreshold})`,
        passed: side === 'BUY' ? cciVal <= -cfg.cciThreshold : cciVal >= cfg.cciThreshold,
        detail: `CCI ${cciVal.toFixed(0)}`
      },
      {
        id: 8,
        name: 'Impulse Level FVG',
        passed: hasImpulse,
        detail: hasImpulse ? 'Near Impulse FVG' : 'No FVG overlap'
      },
      {
        id: 9,
        name: 'Cluster Delta / POC Align',
        passed: (side === 'BUY' ? currDelta > 0 : currDelta < 0) || Boolean(clBar && (side === 'BUY' ? clBar.stackedBuyImbalance : clBar.stackedSellImbalance)),
        detail: `Bar Δ ${currDelta >= 0 ? '+' : ''}${currDelta.toFixed(1)}`
      },
      {
        id: 10,
        name: 'ZigZag Swing Extreme',
        passed: nearZigZag,
        detail: nearZigZag ? `Swing ${side === 'BUY' ? 'LOW' : 'HIGH'}` : 'Mid-leg'
      },
      {
        id: 11,
        name: 'Zoner Supply/Demand',
        passed: nearZone,
        detail: nearZone ? 'Inside Zoner' : 'Open air'
      },
      {
        id: 12,
        name: 'DOM Wall Confirmation',
        passed:
          i >= klines.length - 2 && params.dom.bids.length > 0
            ? side === 'BUY'
              ? params.dom.imbalancePct >= 5 || Boolean(params.dom.topBidWall?.isLargeOrder)
              : params.dom.imbalancePct <= -5 || Boolean(params.dom.topAskWall?.isLargeOrder)
            : false,
        detail: i >= klines.length - 2 ? `DOM ${params.dom.imbalancePct.toFixed(1)}%` : 'Historical bar'
      }
    ];

    const signs: GoshaSignEvaluation[] = signDefs.map((s) => ({
      ...s,
      isStopCondition: cfg.stopSignIds.includes(s.id)
    }));
    const matchedSigns = signs.filter((s) => s.passed).map((s) => s.id);
    const failedStopSigns = signs
      .filter((s) => s.isStopCondition && !s.passed)
      .map((s) => s.id);
    const cancelledByStop = failedStopSigns.length > 0;
    const probabilityPct = Math.round((matchedSigns.length / signs.length) * 100);

    if (cancelledByStop) {
      cancelledCount += 1;
      continue;
    }
    if (probabilityPct < cfg.minProbabilityPct) continue;

    const cciInt = Math.round(Math.abs(cciVal));
    const formattedLabel = `${side} – ${cciInt} – ${pattern} – [${matchedSigns.join(' ')}] – (${probabilityPct}%) – ${params.timeframe.toUpperCase()}`;

    signals.push({
      id: `gosha-${curr.openTime}-${side}`,
      barIndex: i,
      time: curr.openTime,
      side,
      pattern,
      cciValue: Number(cciVal.toFixed(1)),
      matchedSigns,
      signs,
      probabilityPct,
      timeframe: params.timeframe,
      price: curr.close,
      cancelledByStop,
      failedStopSigns,
      formattedLabel
    });
  }

  const ordered = signals.reverse().slice(0, 20);
  return {
    config: cfg,
    latestSignal: ordered[0] || null,
    signals: ordered,
    cancelledCount,
    buyCount: ordered.filter((s) => s.side === 'BUY').length,
    sellCount: ordered.filter((s) => s.side === 'SELL').length
  };
}

// ---------------------------------------------------------------------------
// 3. Official Auto-Zoner Fibonacci Correction & Extension Levels
// ---------------------------------------------------------------------------
export interface AutoZonerFibLevel {
  ratio: number;
  label: string;
  price: number;
  isGoldenPocket: boolean;
  distancePct: number;
}

export interface AutoZonerFibResult {
  direction: 'UP_SWING' | 'DOWN_SWING';
  anchorStart: { time: number; price: number };
  anchorEnd: { time: number; price: number };
  levels: AutoZonerFibLevel[];
  nearestLevel: AutoZonerFibLevel | null;
}

const OFFICIAL_ZONER_RATIOS: Array<{ ratio: number; label: string; golden: boolean }> = [
  { ratio: 0, label: '0.0%', golden: false },
  { ratio: 0.236, label: '23.6%', golden: false },
  { ratio: 0.382, label: '38.2%', golden: false },
  { ratio: 0.5, label: '50.0%', golden: false },
  { ratio: 0.618, label: '61.8%', golden: true },
  { ratio: 0.786, label: '78.6%', golden: true },
  { ratio: 1.0, label: '100.0%', golden: false },
  { ratio: 1.272, label: '127.2%', golden: false },
  { ratio: 1.618, label: '161.8%', golden: false }
];

export function computeAutoZonerFib(
  klines: DeltaRiverKline[],
  pivots: ZigZagPivot[],
  livePrice: number
): AutoZonerFibResult | null {
  if (klines.length < 6) return null;
  let highPivot = pivots.filter((p) => p.type === 'HIGH').slice(-1)[0];
  let lowPivot = pivots.filter((p) => p.type === 'LOW').slice(-1)[0];

  if (!highPivot || !lowPivot) {
    let hiIdx = 0;
    let loIdx = 0;
    klines.forEach((k, idx) => {
      if (k.high > klines[hiIdx].high) hiIdx = idx;
      if (k.low < klines[loIdx].low) loIdx = idx;
    });
    highPivot = { index: hiIdx, time: klines[hiIdx].openTime, price: klines[hiIdx].high, type: 'HIGH', legDelta: 0, legVolume: 0 };
    lowPivot = { index: loIdx, time: klines[loIdx].openTime, price: klines[loIdx].low, type: 'LOW', legDelta: 0, legVolume: 0 };
  }

  const upSwing = lowPivot.index <= highPivot.index;
  const anchorStart = upSwing ? { time: lowPivot.time, price: lowPivot.price } : { time: highPivot.time, price: highPivot.price };
  const anchorEnd = upSwing ? { time: highPivot.time, price: highPivot.price } : { time: lowPivot.time, price: lowPivot.price };
  const span = Math.abs(anchorEnd.price - anchorStart.price);
  if (span <= 0) return null;

  const refPrice = livePrice > 0 ? livePrice : klines[klines.length - 1].close;
  const levels: AutoZonerFibLevel[] = OFFICIAL_ZONER_RATIOS.map((r) => {
    const price = upSwing
      ? anchorEnd.price - span * r.ratio
      : anchorEnd.price + span * r.ratio;
    const distancePct = refPrice > 0 ? ((price - refPrice) / refPrice) * 100 : 0;
    return {
      ratio: r.ratio,
      label: r.label,
      price,
      isGoldenPocket: r.golden,
      distancePct
    };
  });

  const nearestLevel = [...levels].sort((a, b) => Math.abs(a.distancePct) - Math.abs(b.distancePct))[0] || null;
  return {
    direction: upSwing ? 'UP_SWING' : 'DOWN_SWING',
    anchorStart,
    anchorEnd,
    levels,
    nearestLevel
  };
}

// ---------------------------------------------------------------------------
// 4. Cluster Search Anomaly Scanner & Unfinished Auctions (Delta Finish)
// ---------------------------------------------------------------------------
export interface ClusterSearchAnomaly {
  id: string;
  openTime: number;
  price: number;
  totalVol: number;
  delta: number;
  volMultiple: number;
  kind: 'VOLUME_ANOMALY' | 'MAX_DELTA_TRAP' | 'STACKED_IMBALANCE' | 'UNFINISHED_HIGH' | 'UNFINISHED_LOW';
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

export function scanClusterAnomalies(
  cluster: ClusterAnalysisResult,
  volumeMultipleThreshold = 2.4
): { anomalies: ClusterSearchAnomaly[]; unfinishedHighCount: number; unfinishedLowCount: number } {
  if (!cluster.candles.length) {
    return { anomalies: [], unfinishedHighCount: 0, unfinishedLowCount: 0 };
  }

  const allRowVols: number[] = [];
  for (const bar of cluster.candles) {
    for (const r of bar.rows) allRowVols.push(r.totalVol);
  }
  const meanRowVol = allRowVols.reduce((s, v) => s + v, 0) / Math.max(1, allRowVols.length);
  const anomalies: ClusterSearchAnomaly[] = [];
  let unfinishedHighCount = 0;
  let unfinishedLowCount = 0;

  for (const bar of cluster.candles) {
    // Rows are high->low sorted
    const topRow = bar.rows[0];
    const botRow = bar.rows[bar.rows.length - 1];

    if (topRow && topRow.bidVol > 0 && topRow.askVol > 0 && topRow.totalVol >= meanRowVol * 0.6) {
      // Unfinished auction at candle high (both aggressive buyers & sellers still transacting heavily at extreme)
      const ratio = Math.min(topRow.bidVol, topRow.askVol) / Math.max(1e-9, Math.max(topRow.bidVol, topRow.askVol));
      if (ratio >= 0.45) {
        unfinishedHighCount += 1;
        anomalies.push({
          id: `ufh-${bar.openTime}`,
          openTime: bar.openTime,
          price: topRow.priceMid,
          totalVol: topRow.totalVol,
          delta: topRow.delta,
          volMultiple: Number((topRow.totalVol / Math.max(1e-9, meanRowVol)).toFixed(1)),
          kind: 'UNFINISHED_HIGH',
          bias: 'BULLISH'
        });
      }
    }

    if (botRow && botRow.bidVol > 0 && botRow.askVol > 0 && botRow.totalVol >= meanRowVol * 0.6) {
      const ratio = Math.min(botRow.bidVol, botRow.askVol) / Math.max(1e-9, Math.max(botRow.bidVol, botRow.askVol));
      if (ratio >= 0.45) {
        unfinishedLowCount += 1;
        anomalies.push({
          id: `ufl-${bar.openTime}`,
          openTime: bar.openTime,
          price: botRow.priceMid,
          totalVol: botRow.totalVol,
          delta: botRow.delta,
          volMultiple: Number((botRow.totalVol / Math.max(1e-9, meanRowVol)).toFixed(1)),
          kind: 'UNFINISHED_LOW',
          bias: 'BEARISH'
        });
      }
    }

    for (const row of bar.rows) {
      const mult = meanRowVol > 0 ? row.totalVol / meanRowVol : 0;
      if (mult >= volumeMultipleThreshold) {
        anomalies.push({
          id: `ca-${bar.openTime}-${row.priceMid.toFixed(6)}`,
          openTime: bar.openTime,
          price: row.priceMid,
          totalVol: row.totalVol,
          delta: row.delta,
          volMultiple: Number(mult.toFixed(1)),
          kind: row.imbalanceBuy || row.imbalanceSell ? 'STACKED_IMBALANCE' : row.isMaxDelta ? 'MAX_DELTA_TRAP' : 'VOLUME_ANOMALY',
          bias: row.delta > 0 ? 'BULLISH' : row.delta < 0 ? 'BEARISH' : 'NEUTRAL'
        });
      }
    }
  }

  anomalies.sort((a, b) => b.openTime - a.openTime || b.totalVol - a.totalVol);
  return {
    anomalies: anomalies.slice(0, 24),
    unfinishedHighCount,
    unfinishedLowCount
  };
}

// ---------------------------------------------------------------------------
// 5. Session Volume Profiles (Tokyo / London / New York) + Naked POC (nPOC)
// ---------------------------------------------------------------------------
export interface SessionProfileSummary {
  session: 'Asia (Tokyo)' | 'London' | 'New York';
  bars: number;
  pocPrice: number;
  vahPrice: number;
  valPrice: number;
  totalVolume: number;
  delta: number;
  isNakedPoc: boolean;
}

export function computeSessionProfilesAndNpoc(
  klines: DeltaRiverKline[],
  livePrice: number
): { sessions: SessionProfileSummary[]; nakedPocs: Array<{ session: string; price: number; distancePct: number }> } {
  if (!Array.isArray(klines) || klines.length < 6) {
    return { sessions: [], nakedPocs: [] };
  }

  const buckets: Record<SessionProfileSummary['session'], DeltaRiverKline[]> = {
    'Asia (Tokyo)': [],
    London: [],
    'New York': []
  };

  klines.forEach((k) => {
    const hr = new Date(k.openTime).getUTCHours();
    if (hr >= 0 && hr < 8) buckets['Asia (Tokyo)'].push(k);
    if (hr >= 8 && hr < 16) buckets.London.push(k);
    if (hr >= 13 && hr < 21) buckets['New York'].push(k);
  });

  const lastBarTime = klines[klines.length - 1].openTime;
  const sessions: SessionProfileSummary[] = [];

  (Object.keys(buckets) as SessionProfileSummary['session'][]).forEach((sessionName) => {
    const subset = buckets[sessionName];
    if (subset.length < 2) return;
    const pHigh = Math.max(...subset.map((b) => b.high));
    const pLow = Math.min(...subset.map((b) => b.low));
    const span = Math.max(pHigh - pLow, subset[0].close * 0.0005);
    const bins = 16;
    const step = span / bins;
    const volBins = new Array<number>(bins).fill(0);
    let totalVolume = 0;
    let totalDelta = 0;

    for (const b of subset) {
      const lo = Math.max(0, Math.min(bins - 1, Math.floor((b.low - pLow) / step)));
      const hi = Math.max(lo, Math.min(bins - 1, Math.floor((b.high - pLow) / step)));
      const c = hi - lo + 1;
      for (let i = lo; i <= hi; i++) volBins[i] += b.volume / c;
      totalVolume += b.volume;
      const buyV = Math.max(0, Math.min(b.volume, b.takerBuyBaseVol));
      totalDelta += 2 * buyV - b.volume;
    }

    let pocIdx = 0;
    volBins.forEach((v, idx) => {
      if (v > volBins[pocIdx]) pocIdx = idx;
    });
    const pocPrice = pLow + (pocIdx + 0.5) * step;

    const target = totalVolume * 0.7;
    let loVa = pocIdx;
    let hiVa = pocIdx;
    let acc = volBins[pocIdx];
    while (acc < target && (loVa > 0 || hiVa < bins - 1)) {
      const up = hiVa < bins - 1 ? volBins[hiVa + 1] : -1;
      const dn = loVa > 0 ? volBins[loVa - 1] : -1;
      if (up >= dn && hiVa < bins - 1) {
        hiVa += 1;
        acc += volBins[hiVa];
      } else if (loVa > 0) {
        loVa -= 1;
        acc += volBins[loVa];
      } else break;
    }

    const lastSessionTime = subset[subset.length - 1].openTime;
    const subsequentBars = klines.filter((k) => k.openTime > lastSessionTime);
    const touchedAfter =
      subsequentBars.length > 0 &&
      subsequentBars.some((b) => pocPrice >= b.low && pocPrice <= b.high);
    const isNakedPoc = lastSessionTime < lastBarTime && !touchedAfter;

    sessions.push({
      session: sessionName,
      bars: subset.length,
      pocPrice,
      vahPrice: pLow + (hiVa + 1) * step,
      valPrice: pLow + loVa * step,
      totalVolume,
      delta: totalDelta,
      isNakedPoc
    });
  });

  const nakedPocs = sessions
    .filter((s) => s.isNakedPoc)
    .map((s) => ({
      session: s.session,
      price: s.pocPrice,
      distancePct: livePrice > 0 ? ((s.pocPrice - livePrice) / livePrice) * 100 : 0
    }));

  return { sessions, nakedPocs };
}

// ---------------------------------------------------------------------------
// 6. Live Time & Sales (Tick Tape) + Sweep / Velocity Telemetry
// ---------------------------------------------------------------------------
export interface TimeAndSalesSummary {
  recentTrades: DeltaRiverTrade[];
  tradesPerSec: number;
  usdPerSec: number;
  buyRatioPct: number;
  sweepDetected: { side: 'BUY' | 'SELL'; burstUsd: number; count: number; levels: number } | null;
}

export function analyzeTimeAndSalesTape(
  trades: DeltaRiverTrade[],
  minQuoteUsdFilter = 0
): TimeAndSalesSummary {
  if (!Array.isArray(trades) || trades.length === 0) {
    return { recentTrades: [], tradesPerSec: 0, usdPerSec: 0, buyRatioPct: 50, sweepDetected: null };
  }

  const recentWindow = trades.slice(-120);
  const newestTs = recentWindow[recentWindow.length - 1].time;
  const oldestTs = recentWindow[0].time;
  const spanSec = Math.max(1, (newestTs - oldestTs) / 1000);

  let buyUsd = 0;
  let totalUsd = 0;
  for (const t of recentWindow) {
    totalUsd += t.quoteQty;
    if (t.side === 'BUY') buyUsd += t.quoteQty;
  }

  // Sweep burst: 5+ consecutive same-side fills within 1.5 seconds across >= 2 price levels
  let sweepDetected: TimeAndSalesSummary['sweepDetected'] = null;
  const tail = trades.slice(-25);
  if (tail.length >= 5) {
    const lastSide = tail[tail.length - 1].side;
    const streak: DeltaRiverTrade[] = [];
    for (let i = tail.length - 1; i >= 0; i--) {
      if (tail[i].side === lastSide && newestTs - tail[i].time <= 1500) {
        streak.push(tail[i]);
      } else {
        break;
      }
    }
    if (streak.length >= 5) {
      const levels = new Set(streak.map((s) => s.price)).size;
      const burstUsd = streak.reduce((sum, s) => sum + s.quoteQty, 0);
      if (levels >= 2) {
        sweepDetected = {
          side: lastSide,
          burstUsd,
          count: streak.length,
          levels
        };
      }
    }
  }

  const filtered = recentWindow
    .filter((t) => t.quoteQty >= minQuoteUsdFilter)
    .reverse()
    .slice(0, 60);

  return {
    recentTrades: filtered,
    tradesPerSec: Number((recentWindow.length / spanSec).toFixed(1)),
    usdPerSec: Math.round(totalUsd / spanSec),
    buyRatioPct: totalUsd > 0 ? Number(((buyUsd / totalUsd) * 100).toFixed(1)) : 50,
    sweepDetected
  };
}

// ---------------------------------------------------------------------------
// 7. Subtle WebAudio Chime for DeltaRiver Alerts (Optional User Toggle)
// ---------------------------------------------------------------------------
export function playDeltaRiverAlertChime(bias: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL'): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const baseFreq = bias === 'BUY' ? 660 : bias === 'SELL' ? 440 : 540;
    osc.frequency.setValueAtTime(baseFreq, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(bias === 'BUY' ? 880 : bias === 'SELL' ? 330 : 600, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.19);
    setTimeout(() => void ctx.close().catch(() => undefined), 300);
  } catch {
    // Audio blocked by browser autoplay policy
  }
}
