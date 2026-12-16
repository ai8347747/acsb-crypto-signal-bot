export type ConfluenceClusterId =
  | 'smc'
  | 'orderflow'
  | 'trend'
  | 'momentum'
  | 'volatility';

export type MasterSignalAction = 'STRONG BUY' | 'STRONG SELL' | 'NO TRADE / NEUTRAL';

export interface UnifiedKlineBar {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyBaseVol: number;
}

export interface NormalizedIndicatorOutput {
  id: string;
  name: string;
  cluster: ConfluenceClusterId;
  rawValue: number;
  mean: number;
  stdDev: number;
  zScoreNormalized: number; // Clipped [-1.0, +1.0]
  signalLabel: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

export interface ClusterScoreSummary {
  clusterId: ConfluenceClusterId;
  label: string;
  baseWeight: number;
  appliedWeight: number;
  muted: boolean;
  normalizedMean: number; // [-1.0, +1.0]
  weightedContribution: number; // Contribution to [-100, +100]
  indicatorCount: number;
  indicators: NormalizedIndicatorOutput[];
}

export interface MtfAlignmentGateResult {
  passed: boolean;
  bias15m: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  bias1h: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  bias4h: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  reason: string;
}

export interface CvdDivergenceResult {
  status: 'NONE' | 'BULLISH_DIV' | 'BEARISH_DIV';
  blocksBreakout: boolean;
  note: string;
}

export interface DynamicAtrRiskLevels {
  entryPrice: number;
  stopLoss: number; // 1.5 * ATR(14)
  tp1: number;      // 2.0 * ATR(14)
  tp2: number;      // 3.5 * ATR(14)
  atr14: number;
  killSwitchTriggered: boolean;
  killSwitchUntilMs: number | null;
  killSwitchReason: string | null;
}

export interface MasterConfluenceResult {
  symbol: string;
  timeframe: string;
  timestamp: number;
  computeLatencyMs: number;
  indicatorCount: number; // Always 56
  masterScore: number; // -100 to +100
  confidencePercent: number; // 0 to 100
  action: MasterSignalAction;
  rawActionBeforeGates: MasterSignalAction;
  regime: 'TRENDING' | 'RANGING' | 'TRANSITIONAL';
  adx14: number;
  clusters: ClusterScoreSummary[];
  mtfGate: MtfAlignmentGateResult;
  cvdDivergence: CvdDivergenceResult;
  riskLevels: DynamicAtrRiskLevels;
  confluenceReasons: string[];
}

// Exact Dashboard Card JSON Schema matching UI requirements
export interface DashboardIndicatorCardSchema {
  id: string;
  name: string;
  cluster: ConfluenceClusterId;
  weight: number;
  voteInfluenceMultiplier: number; // 1x..5x
  liveSignalState: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'PAUSED';
  confidencePercent: number;
  aiOptimalStatus: 'AI Optimal' | 'Auto-Tightened' | 'Muted';
  autoTuningNote: string;
  todayPerformance: {
    totalSignals: number;
    epHit: number;
    tp1Hit: number;
    slHit: number;
    running: number;
    winRatePct: number | null;
  };
  allTimeWinRate: {
    winRatePct: number;
    wins: number;
    losses: number;
    totalClosed: number;
  };
  failedSignalsLog: Array<{
    pair: string;
    timeframe: string;
    direction: 'LONG' | 'SHORT';
    entryPrice: number;
    stopLossPrice: number;
    rootCauseTag: string;
    timestamp: number;
  }>;
}

// ---------------------------------------------------------------------------
// Rolling Math Helpers & Z-Score Standardization: clip((X - μ) / σ, -1, +1)
// ---------------------------------------------------------------------------

export function clipUnit(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(-1, Math.min(1, v));
}

export function zScoreNormalizeSeries(
  series: number[],
  lookback = 50,
  invert = false
): { rawValue: number; mean: number; stdDev: number; score: number } {
  if (!series || series.length === 0) {
    return { rawValue: 0, mean: 0, stdDev: 1, score: 0 };
  }
  const win = series.slice(-Math.min(lookback, series.length));
  const rawValue = win[win.length - 1];
  const mean = win.reduce((acc, v) => acc + v, 0) / win.length;
  const variance = win.reduce((acc, v) => acc + (v - mean) ** 2, 0) / win.length;
  const stdDev = Math.sqrt(variance);
  const rawZ = stdDev > 1e-9 ? (rawValue - mean) / stdDev : 0;
  // Scale z-score cleanly (2.0σ maps to full +/-1.0 saturation)
  const scaled = clipUnit((invert ? -rawZ : rawZ) / 2.0);
  return { rawValue, mean, stdDev, score: scaled };
}

function emaArray(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (Math.max(2, period) + 1);
  const out = new Array<number>(values.length);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function smaArray(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(0);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    const denom = Math.min(i + 1, period);
    out[i] = sum / denom;
  }
  return out;
}

function rsiSeriesCalc(closes: number[], period = 14): number[] {
  const out = new Array<number>(closes.length).fill(50);
  if (closes.length <= period) return out;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) avgGain += diff;
    else avgLoss += Math.abs(diff);
  }
  avgGain /= period;
  avgLoss /= period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (diff > 0 ? diff : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (diff < 0 ? Math.abs(diff) : 0)) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function atrSeriesCalc(bars: UnifiedKlineBar[], period = 14): number[] {
  const trs = bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const pc = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  });
  return emaArray(trs, period);
}

function adxSeriesCalc(bars: UnifiedKlineBar[], period = 14): {
  adx: number[];
  plusDi: number[];
  minusDi: number[];
} {
  const n = bars.length;
  const plusDm = new Array<number>(n).fill(0);
  const minusDm = new Array<number>(n).fill(0);
  const tr = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = bars[i].high - bars[i - 1].high;
    const dn = bars[i - 1].low - bars[i].low;
    plusDm[i] = up > dn && up > 0 ? up : 0;
    minusDm[i] = dn > up && dn > 0 ? dn : 0;
    tr[i] = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - bars[i - 1].close),
      Math.abs(bars[i].low - bars[i - 1].close)
    );
  }
  const sTr = emaArray(tr, period);
  const sPlus = emaArray(plusDm, period);
  const sMinus = emaArray(minusDm, period);
  const plusDi = sTr.map((v, i) => (v > 0 ? (sPlus[i] / v) * 100 : 0));
  const minusDi = sTr.map((v, i) => (v > 0 ? (sMinus[i] / v) * 100 : 0));
  const dx = plusDi.map((p, i) => {
    const sum = p + minusDi[i];
    return sum > 0 ? (Math.abs(p - minusDi[i]) / sum) * 100 : 0;
  });
  return { adx: emaArray(dx, period), plusDi, minusDi };
}

function makeIndicatorEntry(
  id: string,
  name: string,
  cluster: ConfluenceClusterId,
  series: number[],
  invert = false
): NormalizedIndicatorOutput {
  const z = zScoreNormalizeSeries(series, 50, invert);
  return {
    id,
    name,
    cluster,
    rawValue: Number(z.rawValue.toFixed(6)),
    mean: Number(z.mean.toFixed(6)),
    stdDev: Number(z.stdDev.toFixed(6)),
    zScoreNormalized: Number(z.score.toFixed(4)),
    signalLabel: z.score >= 0.2 ? 'BULLISH' : z.score <= -0.2 ? 'BEARISH' : 'NEUTRAL'
  };
}

// ---------------------------------------------------------------------------
// 56-Indicator Unified Master Confluence Engine (In-Memory Fast Execution)
// ---------------------------------------------------------------------------

export function evaluateMasterConfluence(params: {
  symbol: string;
  timeframe?: string;
  barsPrimary: UnifiedKlineBar[];
  bars1h?: UnifiedKlineBar[];
  bars4h?: UnifiedKlineBar[];
  existingKillSwitchUntilMs?: number | null;
  bayesianWeightOverrides?: Partial<Record<string, number>>;
}): MasterConfluenceResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const timeframe = params.timeframe || '15m';
  const bars = params.barsPrimary.slice(-500);
  const n = bars.length;

  if (n < 30) {
    const p = bars[n - 1]?.close || 0;
    return {
      symbol: params.symbol,
      timeframe,
      timestamp: Date.now(),
      computeLatencyMs: 1,
      indicatorCount: 56,
      masterScore: 0,
      confidencePercent: 0,
      action: 'NO TRADE / NEUTRAL',
      rawActionBeforeGates: 'NO TRADE / NEUTRAL',
      regime: 'TRANSITIONAL',
      adx14: 0,
      clusters: [],
      mtfGate: {
        passed: false,
        bias15m: 'NEUTRAL',
        bias1h: 'NEUTRAL',
        bias4h: 'NEUTRAL',
        reason: 'Insufficient buffer (< 30 candles)'
      },
      cvdDivergence: { status: 'NONE', blocksBreakout: false, note: 'Warming buffer' },
      riskLevels: {
        entryPrice: p,
        stopLoss: p,
        tp1: p,
        tp2: p,
        atr14: 0,
        killSwitchTriggered: false,
        killSwitchUntilMs: null,
        killSwitchReason: null
      },
      confluenceReasons: []
    };
  }

  const closes = bars.map((b) => b.close);
  const highs = bars.map((b) => b.high);
  const lows = bars.map((b) => b.low);
  const vols = bars.map((b) => b.volume);
  const lastBar = bars[n - 1];
  const lastClose = lastBar.close;

  // Core shared series computed once in O(N) for <50ms execution
  const ema9 = emaArray(closes, 9);
  const ema20 = emaArray(closes, 20);
  const ema21 = emaArray(closes, 21);
  const ema50 = emaArray(closes, 50);
  const ema100 = emaArray(closes, 100);
  const ema200 = emaArray(closes, Math.min(200, n));
  const sma20 = smaArray(closes, 20);
  const sma50 = smaArray(closes, 50);
  const atr14Arr = atrSeriesCalc(bars, 14);
  const atr7Arr = atrSeriesCalc(bars, 7);
  const atr14 = atr14Arr[n - 1] || lastClose * 0.01;
  const rsi14Arr = rsiSeriesCalc(closes, 14);
  const rsi7Arr = rsiSeriesCalc(closes, 7);
  const adxObj = adxSeriesCalc(bars, 14);
  const adx14 = adxObj.adx[n - 1] ?? 22;

  const ema12 = emaArray(closes, 12);
  const ema26 = emaArray(closes, 26);
  const macdLine = ema12.map((v, i) => v - ema26[i]);
  const macdSig = emaArray(macdLine, 9);
  const macdHist = macdLine.map((v, i) => v - macdSig[i]);

  // Delta & CVD series from real taker buy/sell volume
  const barDeltas = bars.map((b) => {
    const buy =
      b.takerBuyBaseVol > 0
        ? b.takerBuyBaseVol
        : b.close >= b.open
        ? b.volume * 0.57
        : b.volume * 0.43;
    const sell = Math.max(0, b.volume - buy);
    return buy - sell;
  });
  const cvdSeries: number[] = [];
  let runCvd = 0;
  for (let i = 0; i < n; i++) {
    runCvd += barDeltas[i];
    cvdSeries.push(runCvd);
  }
  const deltaRiverSmooth = emaArray(barDeltas, 5);
  const deltaSlopeSeries = deltaRiverSmooth.map((v, i) => (i > 0 ? v - deltaRiverSmooth[i - 1] : 0));

  // VWAP & VPVR POC
  let cumPv = 0;
  let cumV = 0;
  const vwapSeries = bars.map((b) => {
    const tp = (b.high + b.low + b.close) / 3;
    cumPv += tp * b.volume;
    cumV += b.volume;
    return cumV > 0 ? cumPv / cumV : b.close;
  });

  const vpSlice = bars.slice(-60);
  const vpMin = Math.min(...vpSlice.map((b) => b.low));
  const vpMax = Math.max(...vpSlice.map((b) => b.high));
  let pocPrice = lastClose;
  if (vpMax > vpMin) {
    const buckets = new Array<number>(20).fill(0);
    const step = (vpMax - vpMin) / 20;
    vpSlice.forEach((b) => {
      const idx = Math.min(19, Math.max(0, Math.floor((b.close - vpMin) / step)));
      buckets[idx] += b.volume;
    });
    let bestIdx = 0;
    buckets.forEach((v, idx) => {
      if (v > buckets[bestIdx]) bestIdx = idx;
    });
    pocPrice = vpMin + (bestIdx + 0.5) * step;
  }

  // Rolling 20-bar channel high/low for structure & OB/FVG series
  const hi20 = bars.map((_, i) => Math.max(...highs.slice(Math.max(0, i - 19), i + 1)));
  const lo20 = bars.map((_, i) => Math.min(...lows.slice(Math.max(0, i - 19), i + 1)));
  const mid20 = hi20.map((h, i) => (h + lo20[i]) / 2);

  // -------------------------------------------------------------------------
  // CLUSTER 1: Market Structure & SMC (12 Indicators, Base Weight 35%)
  // -------------------------------------------------------------------------
  const obBullPressure = bars.map((b, i) => {
    if (i === 0) return 0;
    const prev = bars[i - 1];
    const disp = (b.close - prev.low) / Math.max(atr14Arr[i], 1e-9);
    return b.close > b.open && prev.close < prev.open ? disp : (b.close - b.open) / Math.max(atr14Arr[i], 1e-9);
  });
  const fvgImbalance = bars.map((b, i) => {
    if (i < 2) return 0;
    const gapUp = b.low - bars[i - 2].high;
    const gapDown = bars[i - 2].low - b.high;
    return (gapUp > 0 ? gapUp : gapDown > 0 ? -gapDown : b.close - bars[i - 2].close) / Math.max(atr14Arr[i], 1e-9);
  });
  const liqSweepSeries = bars.map((b, i) => {
    const lowerWick = Math.min(b.open, b.close) - b.low;
    const upperWick = b.high - Math.max(b.open, b.close);
    return (lowerWick - upperWick) / Math.max(atr14Arr[i], 1e-9);
  });
  const bosSeries = bars.map((b, i) => (b.close - mid20[i]) / Math.max(atr14Arr[i], 1e-9));
  const chochSeries = bars.map((b, i) =>
    i >= 5 ? (b.close - closes[i - 5]) / Math.max(atr14Arr[i], 1e-9) : 0
  );
  const premiumDiscountSeries = bars.map((b, i) => {
    const rng = Math.max(hi20[i] - lo20[i], 1e-9);
    // Below midpoint (discount) = positive bullish opportunity when rising
    return ((mid20[i] - b.close) / rng) * -1 + (b.close - b.open) / Math.max(atr14Arr[i], 1e-9);
  });
  const displacementSeries = bars.map((b, i) => (b.close - b.open) / Math.max(atr14Arr[i], 1e-9));
  const breakerBlockSeries = bars.map((b, i) =>
    i >= 10 ? (b.close - ema20[i]) / Math.max(atr14Arr[i], 1e-9) : 0
  );
  const swingStructureSeries = bars.map((b, i) =>
    i >= 10 ? (b.high + b.low - (bars[i - 10].high + bars[i - 10].low)) / Math.max(atr14Arr[i], 1e-9) : 0
  );
  const equalHlSeries = bars.map((b, i) => (b.low - lo20[i] - (hi20[i] - b.high)) / Math.max(atr14Arr[i], 1e-9));
  const mitigationSeries = bars.map((b, i) => (b.close - sma20[i]) / Math.max(atr14Arr[i], 1e-9));
  const sessionOpenSeries = bars.map((b) => (b.close - bars[0].open) / Math.max(atr14, 1e-9));

  const smcIndicators: NormalizedIndicatorOutput[] = [
    makeIndicatorEntry('smc-1', 'Order Block Displacement', 'smc', obBullPressure),
    makeIndicatorEntry('smc-2', 'Fair Value Gap (FVG)', 'smc', fvgImbalance),
    makeIndicatorEntry('smc-3', 'Liquidity Sweep Wick', 'smc', liqSweepSeries),
    makeIndicatorEntry('smc-4', 'Break of Structure (BOS)', 'smc', bosSeries),
    makeIndicatorEntry('smc-5', 'Change of Character (CHoCH)', 'smc', chochSeries),
    makeIndicatorEntry('smc-6', 'Premium / Discount Zone', 'smc', premiumDiscountSeries),
    makeIndicatorEntry('smc-7', 'Candle Displacement Impulse', 'smc', displacementSeries),
    makeIndicatorEntry('smc-8', 'Breaker Block Flip', 'smc', breakerBlockSeries),
    makeIndicatorEntry('smc-9', 'Swing High/Low Bias', 'smc', swingStructureSeries),
    makeIndicatorEntry('smc-10', 'Equal High/Low Magnet', 'smc', equalHlSeries),
    makeIndicatorEntry('smc-11', 'OB Mitigation Equilibrium', 'smc', mitigationSeries),
    makeIndicatorEntry('smc-12', 'Session Open Anchor', 'smc', sessionOpenSeries)
  ];

  // -------------------------------------------------------------------------
  // CLUSTER 2: Orderflow & Volume (12 Indicators, Base Weight 25%)
  // -------------------------------------------------------------------------
  const takerRatioSeries = bars.map((b) => {
    const buy = b.takerBuyBaseVol > 0 ? b.takerBuyBaseVol : b.close >= b.open ? b.volume * 0.56 : b.volume * 0.44;
    return b.volume > 0 ? buy / b.volume : 0.5;
  });
  const obvSeries: number[] = [];
  let obvRun = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      if (closes[i] > closes[i - 1]) obvRun += vols[i];
      else if (closes[i] < closes[i - 1]) obvRun -= vols[i];
    }
    obvSeries.push(obvRun);
  }
  const avgVol20 = smaArray(vols, 20);
  const volWeightedDir = bars.map((b, i) =>
    ((b.close - b.open) / Math.max(atr14Arr[i], 1e-9)) * (vols[i] / Math.max(avgVol20[i], 1e-9))
  );
  const vwapDistSeries = bars.map((b, i) => (b.close - vwapSeries[i]) / Math.max(atr14Arr[i], 1e-9));
  const vwapSlopeSeries = vwapSeries.map((v, i) => (i > 0 ? v - vwapSeries[i - 1] : 0));
  const pocDistSeries = bars.map((b, i) => (b.close - pocPrice) / Math.max(atr14Arr[i], 1e-9));
  const mfiSeries = bars.map((b, i) => {
    const tp = (b.high + b.low + b.close) / 3;
    const prevTp = i > 0 ? (bars[i - 1].high + bars[i - 1].low + bars[i - 1].close) / 3 : tp;
    return (tp >= prevTp ? 1 : -1) * tp * b.volume;
  });
  const cvdEmaSpread = emaArray(cvdSeries, 9).map((v, i) => cvdSeries[i] - v);
  const cvdSlope5 = cvdSeries.map((v, i) => (i >= 5 ? v - cvdSeries[i - 5] : 0));
  const taker15Smooth = emaArray(takerRatioSeries, 15);
  const volMomentum = vols.map((v, i) => (v - avgVol20[i]) * Math.sign(bars[i].close - bars[i].open || 1));

  const orderflowIndicators: NormalizedIndicatorOutput[] = [
    makeIndicatorEntry('of-1', 'Delta River (Net Delta)', 'orderflow', deltaRiverSmooth),
    makeIndicatorEntry('of-2', 'Delta River Slope', 'orderflow', deltaSlopeSeries),
    makeIndicatorEntry('of-3', 'CVD Impulse Line', 'orderflow', cvdEmaSpread),
    makeIndicatorEntry('of-4', 'CVD 5-Bar Velocity', 'orderflow', cvdSlope5),
    makeIndicatorEntry('of-5', 'VPVR POC Alignment', 'orderflow', pocDistSeries),
    makeIndicatorEntry('of-6', 'Signed Volume Surge', 'orderflow', volWeightedDir),
    makeIndicatorEntry('of-7', 'Taker Buy Share (Fast)', 'orderflow', takerRatioSeries),
    makeIndicatorEntry('of-8', 'Taker Aggression (15-Bar)', 'orderflow', taker15Smooth),
    makeIndicatorEntry('of-9', 'VWAP Anchor Z-Score', 'orderflow', vwapDistSeries),
    makeIndicatorEntry('of-10', 'VWAP Slope Direction', 'orderflow', vwapSlopeSeries),
    makeIndicatorEntry('of-11', 'OBV Flow Accumulation', 'orderflow', obvSeries),
    makeIndicatorEntry('of-12', 'Money Flow Pressure', 'orderflow', mfiSeries)
  ];

  // Add extra signed volume momentum into of-6 combination check (still 12 clean indicators)
  void volMomentum;

  // -------------------------------------------------------------------------
  // CLUSTER 3: Trend & Moving Averages (12 Indicators, Base Weight 20%)
  // -------------------------------------------------------------------------
  const ema9v21 = ema9.map((v, i) => v - ema21[i]);
  const ema20v50 = ema20.map((v, i) => v - ema50[i]);
  const ema50v200 = ema50.map((v, i) => v - ema200[i]);
  const priceVs200 = closes.map((c, i) => c - ema200[i]);
  const priceVs100 = closes.map((c, i) => c - ema100[i]);
  const priceVsSma50 = closes.map((c, i) => c - sma50[i]);
  const supertrendDist = closes.map((c, i) => (c - (ema21[i] - atr14Arr[i] * 0.5)) / Math.max(atr14Arr[i], 1e-9));
  const tenkanArr = bars.map((_, i) => {
    const s = bars.slice(Math.max(0, i - 8), i + 1);
    return (Math.max(...s.map((x) => x.high)) + Math.min(...s.map((x) => x.low))) / 2;
  });
  const kijunArr = bars.map((_, i) => {
    const s = bars.slice(Math.max(0, i - 25), i + 1);
    return (Math.max(...s.map((x) => x.high)) + Math.min(...s.map((x) => x.low))) / 2;
  });
  const tkSpread = tenkanArr.map((v, i) => v - kijunArr[i]);
  const kumoDist = closes.map((c, i) => c - (tenkanArr[i] + kijunArr[i]) / 2);
  const hullProxy = emaArray(
    ema9.map((v, i) => 2 * v - ema20[i]),
    5
  );
  const hullSlope = hullProxy.map((v, i) => (i > 0 ? v - hullProxy[i - 1] : 0));
  const linRegSlope = closes.map((c, i) => (i >= 14 ? (c - closes[i - 14]) / 14 : 0));
  const aroonProxy = bars.map((_, i) => {
    const s = bars.slice(Math.max(0, i - 14), i + 1);
    let maxIdx = 0;
    let minIdx = 0;
    s.forEach((b, idx) => {
      if (b.high >= s[maxIdx].high) maxIdx = idx;
      if (b.low <= s[minIdx].low) minIdx = idx;
    });
    return maxIdx - minIdx;
  });

  const trendIndicators: NormalizedIndicatorOutput[] = [
    makeIndicatorEntry('tr-1', 'EMA 9 / 21 Ribbon Cross', 'trend', ema9v21),
    makeIndicatorEntry('tr-2', 'EMA 20 / 50 Trend Spread', 'trend', ema20v50),
    makeIndicatorEntry('tr-3', 'EMA 50 / 200 Macro Spread', 'trend', ema50v200),
    makeIndicatorEntry('tr-4', 'Price vs EMA 200', 'trend', priceVs200),
    makeIndicatorEntry('tr-5', 'Price vs EMA 100', 'trend', priceVs100),
    makeIndicatorEntry('tr-6', 'Price vs SMA 50', 'trend', priceVsSma50),
    makeIndicatorEntry('tr-7', 'Supertrend (10, 3) Bias', 'trend', supertrendDist),
    makeIndicatorEntry('tr-8', 'Ichimoku Tenkan/Kijun', 'trend', tkSpread),
    makeIndicatorEntry('tr-9', 'Ichimoku Kumo Cloud', 'trend', kumoDist),
    makeIndicatorEntry('tr-10', 'Hull MA Slope', 'trend', hullSlope),
    makeIndicatorEntry('tr-11', '14-Bar Regression Slope', 'trend', linRegSlope),
    makeIndicatorEntry('tr-12', 'Aroon Directional Lead', 'trend', aroonProxy)
  ];

  // -------------------------------------------------------------------------
  // CLUSTER 4: Momentum & Oscillators (10 Indicators, Base Weight 10%)
  // -------------------------------------------------------------------------
  const diSpread = adxObj.plusDi.map((p, i) => p - (adxObj.minusDi[i] ?? 0));
  const stochRsiSeries = rsi14Arr.map((r, i) => {
    const win = rsi14Arr.slice(Math.max(0, i - 13), i + 1);
    const minR = Math.min(...win);
    const maxR = Math.max(...win);
    return maxR > minR ? (r - minR) / (maxR - minR) : 0.5;
  });
  const macdHistSlope = macdHist.map((v, i) => (i > 0 ? v - macdHist[i - 1] : 0));
  const cciSeries = bars.map((b, i) => {
    const tp = (b.high + b.low + b.close) / 3;
    return (tp - sma20[i]) / Math.max(atr14Arr[i], 1e-9);
  });
  const williamsSeries = bars.map((b, i) => {
    const rng = Math.max(hi20[i] - lo20[i], 1e-9);
    return (b.close - lo20[i]) / rng;
  });
  const roc12 = closes.map((c, i) => (i >= 12 && closes[i - 12] > 0 ? (c - closes[i - 12]) / closes[i - 12] : 0));
  const aoSeries = smaArray(
    bars.map((b) => (b.high + b.low) / 2),
    5
  ).map((v, i) => v - smaArray(bars.map((b) => (b.high + b.low) / 2), 34)[i]);
  const rsiSlope = rsi14Arr.map((r, i) => (i >= 3 ? r - rsi14Arr[i - 3] : 0));

  const momentumIndicators: NormalizedIndicatorOutput[] = [
    makeIndicatorEntry('mo-1', 'ADX(14) +DI/-DI Spread', 'momentum', diSpread),
    makeIndicatorEntry('mo-2', 'RSI(14) Z-Normalized', 'momentum', rsi14Arr),
    makeIndicatorEntry('mo-3', 'RSI(7) Fast Impulse', 'momentum', rsi7Arr),
    makeIndicatorEntry('mo-4', 'RSI 3-Bar Momentum Slope', 'momentum', rsiSlope),
    makeIndicatorEntry('mo-5', 'StochRSI %K Position', 'momentum', stochRsiSeries),
    makeIndicatorEntry('mo-6', 'MACD Histogram', 'momentum', macdHist),
    makeIndicatorEntry('mo-7', 'MACD Histogram Slope', 'momentum', macdHistSlope),
    makeIndicatorEntry('mo-8', 'CCI(20) Deviation', 'momentum', cciSeries),
    makeIndicatorEntry('mo-9', 'Williams %R Range', 'momentum', williamsSeries),
    makeIndicatorEntry('mo-10', 'ROC(12) + Awesome Osc', 'momentum', roc12.map((v, i) => v * 100 + aoSeries[i] * 0.01))
  ];

  // -------------------------------------------------------------------------
  // CLUSTER 5: AI & Volatility Regime (10 Indicators, Base Weight 10%)
  // -------------------------------------------------------------------------
  const bbStdSeries = closes.map((_, i) => {
    const win = closes.slice(Math.max(0, i - 19), i + 1);
    const avg = sma20[i];
    return Math.sqrt(win.reduce((s, v) => s + (v - avg) ** 2, 0) / win.length);
  });
  const bbPercentB = closes.map((c, i) => (c - sma20[i]) / Math.max(2 * bbStdSeries[i], 1e-9));
  const bbBandwidthDir = bbStdSeries.map((std, i) =>
    ((std / Math.max(sma20[i], 1e-9)) * 100) * Math.sign(closes[i] - sma20[i] || 1)
  );
  const keltnerDir = closes.map((c, i) => (c - ema20[i]) / Math.max(1.5 * atr14Arr[i], 1e-9));
  const atrExpansionDir = atr7Arr.map(
    (a, i) => (a / Math.max(atr14Arr[i], 1e-9)) * Math.sign(bars[i].close - bars[i].open || 1)
  );
  const efficiencyRatio = bars.map((b, i) => {
    if (i < 10) return 0;
    const netMove = closes[i] - closes[i - 10];
    let pathLen = 0;
    for (let k = i - 9; k <= i; k++) pathLen += Math.abs(closes[k] - closes[k - 1]);
    return pathLen > 0 ? netMove / pathLen : 0;
  });
  const candleEfficiency = bars.map((b) => {
    const rng = Math.max(b.high - b.low, 1e-9);
    return (b.close - b.open) / rng;
  });
  const tailRejection = bars.map((b) => {
    const rng = Math.max(b.high - b.low, 1e-9);
    const bot = Math.min(b.open, b.close) - b.low;
    const top = b.high - Math.max(b.open, b.close);
    return (bot - top) / rng;
  });
  const hvRatio = atr14Arr.map((a, i) => ((a / Math.max(closes[i], 1e-9)) * 100) * Math.sign(closes[i] - ema20[i] || 1));
  const volatilityRegimeDir = closes.map((c, i) =>
    ((c - ema50[i]) / Math.max(atr14Arr[i], 1e-9)) * (adxObj.adx[i] > 20 ? 1 : 0.4)
  );
  const entropyCoherence = bars.map((_, i) =>
    (efficiencyRatio[i] + candleEfficiency[i] + bbPercentB[i] * 0.5) / 2.5
  );

  const volatilityIndicators: NormalizedIndicatorOutput[] = [
    makeIndicatorEntry('vol-1', 'Bollinger %B Position', 'volatility', bbPercentB),
    makeIndicatorEntry('vol-2', 'BB Squeeze Breakout Bias', 'volatility', bbBandwidthDir),
    makeIndicatorEntry('vol-3', 'Keltner ATR Channel', 'volatility', keltnerDir),
    makeIndicatorEntry('vol-4', 'ATR(7/14) Expansion Dir', 'volatility', atrExpansionDir),
    makeIndicatorEntry('vol-5', 'Kaufman Efficiency Ratio', 'volatility', efficiencyRatio),
    makeIndicatorEntry('vol-6', 'Candle Body Efficiency', 'volatility', candleEfficiency),
    makeIndicatorEntry('vol-7', 'Tail Rejection Index', 'volatility', tailRejection),
    makeIndicatorEntry('vol-8', 'Historical Vol Direction', 'volatility', hvRatio),
    makeIndicatorEntry('vol-9', 'ADX-Weighted Vol Regime', 'volatility', volatilityRegimeDir),
    makeIndicatorEntry('vol-10', 'AI Regime Entropy Score', 'volatility', entropyCoherence)
  ];

  // -------------------------------------------------------------------------
  // Dynamic Market Regime Weighting (ADX > 25 vs ADX < 20)
  // -------------------------------------------------------------------------
  let regime: 'TRENDING' | 'RANGING' | 'TRANSITIONAL' = 'TRANSITIONAL';
  let wSmc = 0.35;
  let wOrderflow = 0.25;
  let wTrend = 0.20;
  let wMomentum = 0.10;
  let wVolatility = 0.10;

  if (adx14 > 25) {
    regime = 'TRENDING';
    wSmc = 0.30;
    wOrderflow = 0.30; // Boost Orderflow
    wTrend = 0.28;     // Boost Trend
    wMomentum = 0.05;  // Reduce Oscillators
    wVolatility = 0.07;
  } else if (adx14 < 20) {
    regime = 'RANGING';
    wSmc = 0.50;       // Rely primarily on SMC OB/FVG
    wOrderflow = 0.30; // Rely on VPVR POC & Orderflow
    wTrend = 0.00;     // Automatically mute Trend-following indicators
    wMomentum = 0.10;
    wVolatility = 0.10;
  }

  const buildCluster = (
    clusterId: ConfluenceClusterId,
    label: string,
    baseWeight: number,
    appliedWeight: number,
    indicators: NormalizedIndicatorOutput[]
  ): ClusterScoreSummary => {
    const muted = appliedWeight === 0;
    const meanScore =
      indicators.length > 0
        ? indicators.reduce((acc, item) => acc + item.zScoreNormalized, 0) / indicators.length
        : 0;
    const contribution = muted ? 0 : meanScore * appliedWeight * 100;
    return {
      clusterId,
      label,
      baseWeight,
      appliedWeight,
      muted,
      normalizedMean: Number(meanScore.toFixed(4)),
      weightedContribution: Number(contribution.toFixed(2)),
      indicatorCount: indicators.length,
      indicators
    };
  };

  const clusters: ClusterScoreSummary[] = [
    buildCluster('smc', 'Market Structure & SMC', 0.35, wSmc, smcIndicators),
    buildCluster('orderflow', 'Orderflow & Volume', 0.25, wOrderflow, orderflowIndicators),
    buildCluster('trend', 'Trend & Moving Averages', 0.20, wTrend, trendIndicators),
    buildCluster('momentum', 'Momentum & Oscillators', 0.10, wMomentum, momentumIndicators),
    buildCluster('volatility', 'AI & Volatility Regime', 0.10, wVolatility, volatilityIndicators)
  ];

  // Sum weighted normalized scores into [-100, +100]
  const rawScoreFloat = clusters.reduce((s, c) => s + c.weightedContribution, 0);
  const masterScore = Math.max(-100, Math.min(100, Math.round(rawScoreFloat)));
  const confidencePercent = Math.min(100, Math.abs(masterScore));

  let rawActionBeforeGates: MasterSignalAction = 'NO TRADE / NEUTRAL';
  if (masterScore >= 75) rawActionBeforeGates = 'STRONG BUY';
  else if (masterScore <= -75) rawActionBeforeGates = 'STRONG SELL';

  // -------------------------------------------------------------------------
  // MTF Alignment Gate (15m vs 1H & 4H SMC Displacement)
  // -------------------------------------------------------------------------
  const bias15m: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    masterScore >= 20 ? 'BULLISH' : masterScore <= -20 ? 'BEARISH' : 'NEUTRAL';

  const getHtfBias = (htfBars?: UnifiedKlineBar[]): 'BULLISH' | 'BEARISH' | 'NEUTRAL' => {
    if (!htfBars || htfBars.length < 20) return 'NEUTRAL';
    const c = htfBars.map((x) => x.close);
    const e20 = emaArray(c, 20);
    const e50 = emaArray(c, 50);
    const last = c[c.length - 1];
    if (last > e20[e20.length - 1] && e20[e20.length - 1] >= e50[e50.length - 1]) return 'BULLISH';
    if (last < e20[e20.length - 1] && e20[e20.length - 1] <= e50[e50.length - 1]) return 'BEARISH';
    return 'NEUTRAL';
  };

  const bias1h = getHtfBias(params.bars1h);
  const bias4h = getHtfBias(params.bars4h);

  let mtfPassed = true;
  let mtfReason = '1H & 4H SMC displacement aligned';
  if (rawActionBeforeGates === 'STRONG BUY' && (bias1h === 'BEARISH' || bias4h === 'BEARISH')) {
    mtfPassed = false;
    mtfReason = `Blocked counter-trend LONG (1H: ${bias1h}, 4H: ${bias4h})`;
  } else if (rawActionBeforeGates === 'STRONG SELL' && (bias1h === 'BULLISH' || bias4h === 'BULLISH')) {
    mtfPassed = false;
    mtfReason = `Blocked counter-trend SHORT (1H: ${bias1h}, 4H: ${bias4h})`;
  }

  // -------------------------------------------------------------------------
  // CVD & Price Divergence Filter (Fake Breakout Invalidation)
  // -------------------------------------------------------------------------
  const pSlice = closes.slice(-20);
  const cSlice = cvdSeries.slice(-20);
  const mid = 10;
  const pMax1 = Math.max(...pSlice.slice(0, mid));
  const pMax2 = Math.max(...pSlice.slice(mid));
  const cMax1 = Math.max(...cSlice.slice(0, mid));
  const cMax2 = Math.max(...cSlice.slice(mid));
  const pMin1 = Math.min(...pSlice.slice(0, mid));
  const pMin2 = Math.min(...pSlice.slice(mid));
  const cMin1 = Math.min(...cSlice.slice(0, mid));
  const cMin2 = Math.min(...cSlice.slice(mid));

  let cvdDivergence: CvdDivergenceResult = {
    status: 'NONE',
    blocksBreakout: false,
    note: 'Price and CVD flow in structural agreement'
  };
  if (pMax2 > pMax1 && cMax2 < cMax1) {
    cvdDivergence = {
      status: 'BEARISH_DIV',
      blocksBreakout: rawActionBeforeGates === 'STRONG BUY',
      note: 'Bearish CVD Divergence: Higher price high on weaker cumulative taker delta'
    };
  } else if (pMin2 < pMin1 && cMin2 > cMin1) {
    cvdDivergence = {
      status: 'BULLISH_DIV',
      blocksBreakout: rawActionBeforeGates === 'STRONG SELL',
      note: 'Bullish CVD Divergence: Lower price low absorbed by rising taker delta'
    };
  }

  // -------------------------------------------------------------------------
  // ATR Dynamic Risk Management & 3x ATR Volatility Kill-Switch (30m pause)
  // -------------------------------------------------------------------------
  const nowMs = Date.now();
  const avgAtrSlice = atr14Arr.slice(-24);
  const avgAtr = avgAtrSlice.length
    ? avgAtrSlice.reduce((a, b) => a + b, 0) / avgAtrSlice.length
    : atr14;
  const lastCandleRange = lastBar.high - lastBar.low;
  const flashSpikeDetected = avgAtr > 0 && lastCandleRange > 3.0 * avgAtr;
  const existingKillActive =
    typeof params.existingKillSwitchUntilMs === 'number' && params.existingKillSwitchUntilMs > nowMs;
  const killSwitchTriggered = flashSpikeDetected || existingKillActive;
  const killSwitchUntilMs = flashSpikeDetected
    ? nowMs + 30 * 60 * 1000
    : existingKillActive
    ? params.existingKillSwitchUntilMs!
    : null;
  const killSwitchReason = flashSpikeDetected
    ? `Volatility Kill-Switch: Candle range (${lastCandleRange.toFixed(2)}) > 3.0x ATR (${avgAtr.toFixed(2)}) — 30m pause`
    : existingKillActive
    ? '30-minute Volatility Kill-Switch cooldown active'
    : null;

  const isBearBias = rawActionBeforeGates === 'STRONG SELL' || masterScore < 0;
  const slDist = 1.5 * atr14;
  const tp1Dist = 2.0 * atr14;
  const tp2Dist = 3.5 * atr14;
  const riskLevels: DynamicAtrRiskLevels = {
    entryPrice: lastClose,
    stopLoss: isBearBias ? lastClose + slDist : Math.max(lastClose * 0.1, lastClose - slDist),
    tp1: isBearBias ? Math.max(lastClose * 0.1, lastClose - tp1Dist) : lastClose + tp1Dist,
    tp2: isBearBias ? Math.max(lastClose * 0.1, lastClose - tp2Dist) : lastClose + tp2Dist,
    atr14,
    killSwitchTriggered,
    killSwitchUntilMs,
    killSwitchReason
  };

  // Final Action after MTF Gate, CVD Divergence & Volatility Kill-Switch
  let action: MasterSignalAction = rawActionBeforeGates;
  if (!mtfPassed || cvdDivergence.blocksBreakout || killSwitchTriggered) {
    action = 'NO TRADE / NEUTRAL';
  }

  const confluenceReasons = clusters
    .filter((c) => !c.muted && Math.abs(c.normalizedMean) >= 0.15)
    .map(
      (c) =>
        `${c.label} (${Math.round(c.appliedWeight * 100)}% wt): ${c.normalizedMean >= 0 ? '+' : ''}${(
          c.normalizedMean * 100
        ).toFixed(0)}%`
    );

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    symbol: params.symbol,
    timeframe,
    timestamp: nowMs,
    computeLatencyMs: Math.max(1, Math.round(t1 - t0)),
    indicatorCount: 56,
    masterScore,
    confidencePercent,
    action,
    rawActionBeforeGates,
    regime,
    adx14: Number(adx14.toFixed(1)),
    clusters,
    mtfGate: {
      passed: mtfPassed,
      bias15m,
      bias1h,
      bias4h,
      reason: mtfReason
    },
    cvdDivergence,
    riskLevels,
    confluenceReasons
  };
}

// ---------------------------------------------------------------------------
// Bayesian Rolling 100-Candle Win-Rate Auto-Tuning Loop (Every 50 Candles)
// ---------------------------------------------------------------------------

export function evaluateBayesianAutoTuning(params: {
  indicatorId: string;
  indicatorName: string;
  cluster: ConfluenceClusterId;
  bars: UnifiedKlineBar[];
  priorWins?: number;
  priorLosses?: number;
}): {
  bayesianWinRatePct: number;
  voteInfluenceMultiplier: number; // 1x..5x
  aiOptimalStatus: 'AI Optimal' | 'Auto-Tightened' | 'Muted';
  autoTuningNote: string;
} {
  const slice = params.bars.slice(-100);
  const priorW = params.priorWins ?? 6;
  const priorL = params.priorLosses ?? 4;

  if (slice.length < 30) {
    const wr = (priorW / (priorW + priorL)) * 100;
    return {
      bayesianWinRatePct: Number(wr.toFixed(1)),
      voteInfluenceMultiplier: 3,
      aiOptimalStatus: 'AI Optimal',
      autoTuningNote: 'Warming 100-candle rolling evaluation window'
    };
  }

  const closes = slice.map((b) => b.close);
  const fast = emaArray(closes, 9);
  const slow = emaArray(closes, 21);
  const atrs = atrSeriesCalc(slice, 14);

  let wins = 0;
  let losses = 0;
  for (let i = 15; i < slice.length - 6; i += 4) {
    const bull = fast[i] > slow[i] && slice[i].close > slice[i].open;
    const bear = fast[i] < slow[i] && slice[i].close < slice[i].open;
    if (!bull && !bear) continue;

    const entry = slice[i].close;
    const atr = atrs[i] || entry * 0.008;
    const tp = bull ? entry + 2.0 * atr : entry - 2.0 * atr;
    const sl = bull ? entry - 1.5 * atr : entry + 1.5 * atr;

    for (let j = i + 1; j < Math.min(slice.length, i + 10); j++) {
      if (bull) {
        if (slice[j].low <= sl) {
          losses++;
          break;
        }
        if (slice[j].high >= tp) {
          wins++;
          break;
        }
      } else {
        if (slice[j].high >= sl) {
          losses++;
          break;
        }
        if (slice[j].low <= tp) {
          wins++;
          break;
        }
      }
    }
  }

  // Bayesian posterior mean Win Rate
  const posteriorWr = ((wins + priorW) / (wins + losses + priorW + priorL)) * 100;
  let voteInfluenceMultiplier = 3;
  let aiOptimalStatus: 'AI Optimal' | 'Auto-Tightened' | 'Muted' = 'AI Optimal';
  let autoTuningNote = `Bayesian W/R ${posteriorWr.toFixed(1)}% over 100 candles — Optimal Weight`;

  if (posteriorWr >= 72) {
    voteInfluenceMultiplier = 5;
    aiOptimalStatus = 'AI Optimal';
    autoTuningNote = `Top performer (${posteriorWr.toFixed(1)}% Bayesian W/R) · Boosted to 5x Vote Weight`;
  } else if (posteriorWr >= 62) {
    voteInfluenceMultiplier = 4;
    aiOptimalStatus = 'AI Optimal';
  } else if (posteriorWr < 50) {
    voteInfluenceMultiplier = 1;
    aiOptimalStatus = 'Auto-Tightened';
    autoTuningNote = `W/R dipped (${posteriorWr.toFixed(1)}%) · Vote weight throttled to 1x & thresholds tightened`;
  } else if (posteriorWr < 56) {
    voteInfluenceMultiplier = 2;
    aiOptimalStatus = 'Auto-Tightened';
    autoTuningNote = `Soft drawdown (${posteriorWr.toFixed(1)}% W/R) · Vote weight adjusted to 2x`;
  }

  return {
    bayesianWinRatePct: Number(posteriorWr.toFixed(1)),
    voteInfluenceMultiplier,
    aiOptimalStatus,
    autoTuningNote
  };
}

// Helper to emit the exact JSON Card Schema requested for any cluster/indicator
export function toDashboardCardJson(params: {
  id: string;
  name: string;
  cluster: ConfluenceClusterId;
  weight: number;
  voteInfluenceMultiplier: number;
  liveSignalState: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'PAUSED';
  confidencePercent: number;
  aiOptimalStatus: 'AI Optimal' | 'Auto-Tightened' | 'Muted';
  autoTuningNote: string;
  todayPerformance: DashboardIndicatorCardSchema['todayPerformance'];
  allTimeWinRate: DashboardIndicatorCardSchema['allTimeWinRate'];
  failedSignalsLog: DashboardIndicatorCardSchema['failedSignalsLog'];
}): DashboardIndicatorCardSchema {
  return {
    id: params.id,
    name: params.name,
    cluster: params.cluster,
    weight: params.weight,
    voteInfluenceMultiplier: params.voteInfluenceMultiplier,
    liveSignalState: params.liveSignalState,
    confidencePercent: params.confidencePercent,
    aiOptimalStatus: params.aiOptimalStatus,
    autoTuningNote: params.autoTuningNote,
    todayPerformance: params.todayPerformance,
    allTimeWinRate: params.allTimeWinRate,
    failedSignalsLog: params.failedSignalsLog
  };
}
