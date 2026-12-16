import {
  clipUnit,
  zScoreNormalizeSeries,
  evaluateBayesianAutoTuning,
  type UnifiedKlineBar,
  type MasterSignalAction
} from './unifiedConfluence';
import type {
  InstitutionalPublicFeeds,
  FundingRateSnapshot
} from '../../worker/publicFeeds';

export type CoreClusterId = 'trend' | 'orderflow' | 'smc';

export type CoreIndicatorId =
  | 'ema-crossover'
  | 'supertrend'
  | 'adx-trend'
  | 'ichimoku-kumo'
  | 'delta-river'
  | 'volume-cvd'
  | 'macd-momentum'
  | 'smc-ob-fvg'
  | 'rsi-divergence'
  | 'bollinger-squeeze';

export interface CoreIndicatorResult {
  id: CoreIndicatorId;
  name: string;
  cluster: CoreClusterId;
  rawValue: number;
  mean: number;
  stdDev: number;
  zScoreNormalized: number; // Clipped [-1.0, +1.0]
  voteWeight: number; // 1x..5x
  signalLabel: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  muted: boolean;
  note: string;
}

export interface CoreClusterSummary {
  clusterId: CoreClusterId;
  label: string;
  baseWeight: number;
  appliedWeight: number;
  muted: boolean;
  normalizedMean: number;
  weightedContribution: number;
  indicators: CoreIndicatorResult[];
}

export type MarketRegimeClass =
  | 'TRENDING'
  | 'MEAN_REVERTING'
  | 'NOISE_CHOP'
  | 'RANGING'
  | 'HIGH_VOLATILITY_CHAOS';

export interface ProIndicatorZResult {
  id: 'obi-dom' | 'avwap-2sigma' | 'oi-delta' | 'funding-z' | 'hurst' | 'chop-14';
  name: string;
  rawValue: number;
  zScore: number; // Standardized [-1.0, +1.0]
  signalLabel: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  note: string;
}

export interface OiDivergenceMatrixResult {
  regime:
    | 'VALIDATED_LONG_BUILDUP'
    | 'SHORT_SQUEEZE_TRAP'
    | 'VALIDATED_SHORT_BUILDUP'
    | 'LONG_LIQUIDATION_FLUSH'
    | 'NEUTRAL';
  priceDeltaPct: number;
  oiDeltaPct: number;
  bybitOiDeltaPct: number | null;
  blocksBuy: boolean;
  blocksSell: boolean;
  note: string;
}

export interface FundingTrapResult {
  latestRatePct: number | null;
  zScore: number;
  blocksBuy: boolean;
  blocksSell: boolean;
  note: string;
}

export interface AnchoredVwapResult {
  swingHighAnchorPrice: number;
  swingLowAnchorPrice: number;
  avwapFromHigh: number;
  avwapFromLow: number;
  upperBand2Sigma: number;
  lowerBand2Sigma: number;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  note: string;
}

export interface LiquiditySweepClusterResult {
  swingHigh: number;
  swingLow: number;
  upperLiqClusterLow: number;
  upperLiqClusterHigh: number;
  lowerLiqClusterLow: number;
  lowerLiqClusterHigh: number;
  bullishSweepConfirmed: boolean;
  bearishSweepConfirmed: boolean;
  note: string;
}

export interface Agent1RegimeVerdict {
  regime: MarketRegimeClass;
  adx14: number;
  hurstH: number;
  chop14: number;
  squeezeActive: boolean;
  atrExpansionRatio: number;
  mutedTrendIndicators: boolean;
  clusterWeights: Record<CoreClusterId, number>;
  rationale: string;
}

export interface Agent2GatekeeperVerdict {
  approved: boolean;
  vetoed: boolean;
  vetoReasons: string[];
  rawAction: MasterSignalAction;
  finalAction: MasterSignalAction;
  confluenceScore: number;
  confidencePercent: number;
  mtf1hBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  mtf4hBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  obi: number | null;
  btcDominancePct: number | null;
  oiMatrix: OiDivergenceMatrixResult;
  fundingTrap: FundingTrapResult;
  anchoredVwap: AnchoredVwapResult;
  liquiditySweep: LiquiditySweepClusterResult;
}

export interface Agent3PostMortemUpdate {
  voteWeights: Record<CoreIndicatorId, number>;
  lastEvaluatedAt: number;
  calibratedNote: string;
}

export interface Agent4RiskExecutionVerdict {
  executeSignal: boolean;
  suppressedReason: string | null;
  direction: 'LONG' | 'SHORT' | 'NONE';
  entryPrice: number;
  stopLoss: number; // 1.5 * ATR(14)
  tp1: number; // 2.0 * ATR(14)
  tp2: number; // 3.5 * ATR(14)
  atr14: number;
  baseRiskPct: number; // 1.0% (75-84%) or 2.0% (85%+)
  fearGreedMultiplier: number; // 0.65x at <20 or >80
  finalRiskPct: number;
  killSwitchTriggered: boolean;
  killSwitchUntilMs: number | null;
  killSwitchReason: string | null;
}

export interface MultiAgentPipelineResult {
  symbol: string;
  timeframe: string;
  timestamp: number;
  computeLatencyMs: number;
  clusters: CoreClusterSummary[];
  indicators: CoreIndicatorResult[];
  proIndicators: ProIndicatorZResult[];
  agent1Regime: Agent1RegimeVerdict;
  agent2Gatekeeper: Agent2GatekeeperVerdict;
  agent3PostMortem: Agent3PostMortemUpdate;
  agent4Execution: Agent4RiskExecutionVerdict;
  derivativesSummary: {
    openInterestDeltaPct: number | null;
    bybitOiDeltaPct: number | null;
    topTraderLongShortRatio: number | null;
    fundingRatePct: number | null;
    fundingZScore: number | null;
    obiTop20: number | null;
    btcDominancePct: number | null;
    deribitAvgIvPct: number | null;
    deribitPutCallRatio: number | null;
    fearGreedValue: number | null;
    fearGreedLabel: string | null;
  };
}

export interface SlPostMortemDiagnosis {
  rootCauseTag:
    | 'Counter-trend 4H OB rejection'
    | 'Negative Delta divergence'
    | 'Funding / Short Squeeze Trap'
    | 'BTC Sudden Volatility Spike / Liquidity Hunt'
    | 'Low Volume Fakeout';
  diagnosticNote: string;
  updatedVoteWeights: Record<CoreIndicatorId, number>;
}

const DEFAULT_VOTE_WEIGHTS: Record<CoreIndicatorId, number> = {
  'ema-crossover': 3,
  supertrend: 4,
  'adx-trend': 2,
  'ichimoku-kumo': 3,
  'delta-river': 3,
  'volume-cvd': 3,
  'macd-momentum': 3,
  'smc-ob-fvg': 4,
  'rsi-divergence': 3,
  'bollinger-squeeze': 3
};

// ---------------------------------------------------------------------------
// Fast O(N) Quantitative Math Primitives
// ---------------------------------------------------------------------------

function emaArr(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const p = Math.max(2, period);
  const k = 2 / (p + 1);
  const out = new Array<number>(values.length);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

// Zero-Lag EMA: ZLEMA = EMA(2 * price - price[lag], period), lag = floor((period - 1) / 2)
function zlemaArr(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const lag = Math.max(1, Math.floor((period - 1) / 2));
  const adjusted = values.map((v, i) => {
    const lagged = i >= lag ? values[i - lag] : values[0];
    return 2 * v - lagged;
  });
  return emaArr(adjusted, period);
}

function smaArr(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(0);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    out[i] = sum / Math.min(i + 1, period);
  }
  return out;
}

function atrArr(bars: UnifiedKlineBar[], period = 14): number[] {
  const trs = bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const pc = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  });
  return emaArr(trs, period);
}

function rsiArr(closes: number[], period = 14): number[] {
  const out = new Array<number>(closes.length).fill(50);
  if (closes.length <= period) return out;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) avgGain += d;
    else avgLoss += Math.abs(d);
  }
  avgGain /= period;
  avgLoss /= period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (d > 0 ? d : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (d < 0 ? Math.abs(d) : 0)) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function adxBreakdown(bars: UnifiedKlineBar[], period = 14): {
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
  const sTr = emaArr(tr, period);
  const sPlus = emaArr(plusDm, period);
  const sMinus = emaArr(minusDm, period);
  const plusDi = sTr.map((v, i) => (v > 0 ? (sPlus[i] / v) * 100 : 0));
  const minusDi = sTr.map((v, i) => (v > 0 ? (sMinus[i] / v) * 100 : 0));
  const dx = plusDi.map((p, i) => {
    const sum = p + minusDi[i];
    return sum > 0 ? (Math.abs(p - minusDi[i]) / sum) * 100 : 0;
  });
  return { adx: emaArr(dx, period), plusDi, minusDi };
}

// ---------------------------------------------------------------------------
// 4 Institutional Pro-Level Quant Modules
// ---------------------------------------------------------------------------

export function computeHurstExponent(closes: number[], window = 100): number {
  const slice = closes.slice(-window).filter((v) => Number.isFinite(v) && v > 0);
  if (slice.length < 36) return 0.5;

  const logRets: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    logRets.push(Math.log(slice[i] / slice[i - 1]));
  }
  const lags = [8, 12, 16, 20, 24, 32].filter((lag) => lag <= Math.floor(logRets.length / 2));
  const points: Array<{ x: number; y: number }> = [];

  for (const n of lags) {
    const chunks = Math.floor(logRets.length / n);
    if (chunks < 2) continue;
    let rsSum = 0;
    let rsCount = 0;
    for (let c = 0; c < chunks; c++) {
      const sub = logRets.slice(c * n, (c + 1) * n);
      const mean = sub.reduce((a, b) => a + b, 0) / n;
      let cum = 0;
      let minCum = 0;
      let maxCum = 0;
      let sq = 0;
      for (let i = 0; i < n; i++) {
        const diff = sub[i] - mean;
        cum += diff;
        if (cum < minCum) minCum = cum;
        if (cum > maxCum) maxCum = cum;
        sq += diff * diff;
      }
      const std = Math.sqrt(sq / Math.max(1, n - 1));
      const range = maxCum - minCum;
      if (std > 1e-12 && range > 0) {
        rsSum += range / std;
        rsCount++;
      }
    }
    if (rsCount > 0) {
      points.push({ x: Math.log10(n), y: Math.log10(rsSum / rsCount) });
    }
  }

  if (points.length < 2) return 0.5;
  const meanX = points.reduce((s, p) => s + p.x, 0) / points.length;
  const meanY = points.reduce((s, p) => s + p.y, 0) / points.length;
  let num = 0;
  let den = 0;
  for (const p of points) {
    num += (p.x - meanX) * (p.y - meanY);
    den += (p.x - meanX) ** 2;
  }
  const slope = den > 1e-12 ? num / den : 0.5;
  return Number(Math.max(0.05, Math.min(0.95, slope)).toFixed(4));
}

export function computeChoppinessIndex(bars: UnifiedKlineBar[], period = 14): number {
  if (bars.length < period + 2) return 50.0;
  const recent = bars.slice(-(period + 1));
  let sumTr = 0;
  let maxH = -Infinity;
  let minL = Infinity;
  for (let i = 1; i < recent.length; i++) {
    const cur = recent[i];
    const prev = recent[i - 1];
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close)
    );
    sumTr += tr;
    if (cur.high > maxH) maxH = cur.high;
    if (cur.low < minL) minL = cur.low;
  }
  const range = Math.max(maxH - minL, 1e-12);
  const ratio = Math.max(1.0, sumTr / range);
  const chop = (100 * Math.log10(ratio)) / Math.log10(period);
  return Number(Math.max(0, Math.min(100, chop)).toFixed(2));
}

export function computeOiPriceDivergence(
  priceDeltaPct: number,
  oiDeltaPct: number | null,
  bybitOiDeltaPct: number | null = null
): OiDivergenceMatrixResult {
  if (oiDeltaPct === null || !Number.isFinite(oiDeltaPct)) {
    return {
      regime: 'NEUTRAL',
      priceDeltaPct: Number(priceDeltaPct.toFixed(3)),
      oiDeltaPct: 0,
      bybitOiDeltaPct,
      blocksBuy: false,
      blocksSell: false,
      note: 'Open Interest feed unavailable — neutral matrix'
    };
  }

  const effectiveOiDelta =
    bybitOiDeltaPct !== null && Number.isFinite(bybitOiDeltaPct)
      ? 0.7 * oiDeltaPct + 0.3 * bybitOiDeltaPct
      : oiDeltaPct;

  const pUp = priceDeltaPct > 0.15;
  const pDn = priceDeltaPct < -0.15;
  const oiUp = effectiveOiDelta > 0.25;
  const oiDn = effectiveOiDelta < -0.25;

  if (pUp && oiUp) {
    return {
      regime: 'VALIDATED_LONG_BUILDUP',
      priceDeltaPct: Number(priceDeltaPct.toFixed(3)),
      oiDeltaPct: Number(effectiveOiDelta.toFixed(3)),
      bybitOiDeltaPct,
      blocksBuy: false,
      blocksSell: true,
      note: `Price ↑ (+${priceDeltaPct.toFixed(2)}%) + OI ↑ (+${effectiveOiDelta.toFixed(2)}%) = Validated new long buildup`
    };
  }
  if (pUp && oiDn) {
    return {
      regime: 'SHORT_SQUEEZE_TRAP',
      priceDeltaPct: Number(priceDeltaPct.toFixed(3)),
      oiDeltaPct: Number(effectiveOiDelta.toFixed(3)),
      bybitOiDeltaPct,
      blocksBuy: true,
      blocksSell: false,
      note: `Price ↑ (+${priceDeltaPct.toFixed(2)}%) + OI ↓ (${effectiveOiDelta.toFixed(2)}%) = Short squeeze / liquidation pump (BUY vetoed)`
    };
  }
  if (pDn && oiUp) {
    return {
      regime: 'VALIDATED_SHORT_BUILDUP',
      priceDeltaPct: Number(priceDeltaPct.toFixed(3)),
      oiDeltaPct: Number(effectiveOiDelta.toFixed(3)),
      bybitOiDeltaPct,
      blocksBuy: true,
      blocksSell: false,
      note: `Price ↓ (${priceDeltaPct.toFixed(2)}%) + OI ↑ (+${effectiveOiDelta.toFixed(2)}%) = Aggressive short buildup`
    };
  }
  if (pDn && oiDn) {
    return {
      regime: 'LONG_LIQUIDATION_FLUSH',
      priceDeltaPct: Number(priceDeltaPct.toFixed(3)),
      oiDeltaPct: Number(effectiveOiDelta.toFixed(3)),
      bybitOiDeltaPct,
      blocksBuy: false,
      blocksSell: true,
      note: `Price ↓ (${priceDeltaPct.toFixed(2)}%) + OI ↓ (${effectiveOiDelta.toFixed(2)}%) = Long liquidation flush (SELL exhaustion)`
    };
  }

  return {
    regime: 'NEUTRAL',
    priceDeltaPct: Number(priceDeltaPct.toFixed(3)),
    oiDeltaPct: Number(effectiveOiDelta.toFixed(3)),
    bybitOiDeltaPct,
    blocksBuy: false,
    blocksSell: false,
    note: `Balanced OI (${effectiveOiDelta >= 0 ? '+' : ''}${effectiveOiDelta.toFixed(2)}%) & price action`
  };
}

export function evaluateFundingTrap(funding: FundingRateSnapshot | null): FundingTrapResult {
  if (!funding) {
    return {
      latestRatePct: null,
      zScore: 0,
      blocksBuy: false,
      blocksSell: false,
      note: 'Funding rate history unavailable'
    };
  }

  const blocksBuy = funding.zScore > 2.0;
  const blocksSell = funding.zScore < -2.0;
  const note = blocksBuy
    ? `Overcrowded Longs (Funding Z-Score +${funding.zScore.toFixed(2)} > +2.0) — BUY blocked`
    : blocksSell
    ? `Overcrowded Shorts (Funding Z-Score ${funding.zScore.toFixed(2)} < -2.0) — SELL blocked`
    : `Funding neutral (Rate ${funding.latestRatePct.toFixed(4)}% · Z ${funding.zScore.toFixed(2)})`;

  return {
    latestRatePct: funding.latestRatePct,
    zScore: funding.zScore,
    blocksBuy,
    blocksSell,
    note
  };
}

export function computeAnchoredVwap(bars: UnifiedKlineBar[]): AnchoredVwapResult {
  const slice = bars.slice(-96);
  if (slice.length < 10) {
    const p = bars[bars.length - 1]?.close || 0;
    return {
      swingHighAnchorPrice: p,
      swingLowAnchorPrice: p,
      avwapFromHigh: p,
      avwapFromLow: p,
      upperBand2Sigma: p,
      lowerBand2Sigma: p,
      bias: 'NEUTRAL',
      note: 'Warming AVWAP anchor window'
    };
  }

  let hiIdx = 0;
  let loIdx = 0;
  for (let i = 0; i < slice.length; i++) {
    if (slice[i].high > slice[hiIdx].high) hiIdx = i;
    if (slice[i].low < slice[loIdx].low) loIdx = i;
  }

  const calcFromAnchor = (startIdx: number) => {
    let pv = 0;
    let v = 0;
    const tps: number[] = [];
    const vols: number[] = [];
    for (let i = startIdx; i < slice.length; i++) {
      const tp = (slice[i].high + slice[i].low + slice[i].close) / 3;
      const vol = Math.max(slice[i].volume, 1e-6);
      pv += tp * vol;
      v += vol;
      tps.push(tp);
      vols.push(vol);
    }
    const avwap = v > 0 ? pv / v : slice[slice.length - 1].close;
    const variance =
      v > 0 ? tps.reduce((acc, tp, idx) => acc + vols[idx] * (tp - avwap) ** 2, 0) / v : 0;
    return { avwap, std: Math.sqrt(variance) };
  };

  const fromHigh = calcFromAnchor(hiIdx);
  const fromLow = calcFromAnchor(loIdx);
  const lastClose = slice[slice.length - 1].close;
  const midAvwap = (fromHigh.avwap + fromLow.avwap) / 2;
  const avgStd = (fromHigh.std + fromLow.std) / 2;
  const upperBand2Sigma = midAvwap + 2 * avgStd;
  const lowerBand2Sigma = Math.max(0, midAvwap - 2 * avgStd);

  const bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    lastClose > fromHigh.avwap && lastClose > fromLow.avwap
      ? 'BULLISH'
      : lastClose < fromHigh.avwap && lastClose < fromLow.avwap
      ? 'BEARISH'
      : 'NEUTRAL';

  return {
    swingHighAnchorPrice: slice[hiIdx].high,
    swingLowAnchorPrice: slice[loIdx].low,
    avwapFromHigh: fromHigh.avwap,
    avwapFromLow: fromLow.avwap,
    upperBand2Sigma,
    lowerBand2Sigma,
    bias,
    note: `Price vs High-AVWAP ($${fromHigh.avwap.toFixed(2)}) & Low-AVWAP ($${fromLow.avwap.toFixed(2)})`
  };
}

export function estimateLeverageLiquiditySweeps(
  bars: UnifiedKlineBar[]
): LiquiditySweepClusterResult {
  const n = bars.length;
  if (n < 25) {
    const p = bars[n - 1]?.close || 0;
    return {
      swingHigh: p,
      swingLow: p,
      upperLiqClusterLow: p * 1.01,
      upperLiqClusterHigh: p * 1.02,
      lowerLiqClusterLow: p * 0.98,
      lowerLiqClusterHigh: p * 0.99,
      bullishSweepConfirmed: false,
      bearishSweepConfirmed: false,
      note: 'Warming sweep detector'
    };
  }

  const refWindow = bars.slice(-36, -6);
  const recentWindow = bars.slice(-6);
  const swingHigh = Math.max(...refWindow.map((b) => b.high));
  const swingLow = Math.min(...refWindow.map((b) => b.low));
  const lastClose = recentWindow[recentWindow.length - 1].close;

  // 50x-100x liquidation clusters sit 1%-2% beyond swing extremes
  const upperLiqClusterLow = swingHigh * 1.01;
  const upperLiqClusterHigh = swingHigh * 1.02;
  const lowerLiqClusterLow = swingLow * 0.98;
  const lowerLiqClusterHigh = swingLow * 0.99;

  // Bullish sweep: wicked below prior swing low (or 1% liq pocket) then reclaimed above swingLow
  const wickedBelowLow = recentWindow.some((b) => b.low < swingLow);
  const bullishSweepConfirmed = wickedBelowLow && lastClose > swingLow;

  // Bearish sweep: wicked above prior swing high then rejected back below swingHigh
  const wickedAboveHigh = recentWindow.some((b) => b.high > swingHigh);
  const bearishSweepConfirmed = wickedAboveHigh && lastClose < swingHigh;

  const note = bullishSweepConfirmed
    ? `Bullish Stop-Sweep below $${swingLow.toFixed(2)} reclaimed — 50x-100x long liqs cleared`
    : bearishSweepConfirmed
    ? `Bearish Stop-Sweep above $${swingHigh.toFixed(2)} rejected — short liq grab complete`
    : `50x-100x Liq Pockets: Longs $${lowerLiqClusterLow.toFixed(2)}–$${lowerLiqClusterHigh.toFixed(2)} | Shorts $${upperLiqClusterLow.toFixed(2)}–$${upperLiqClusterHigh.toFixed(2)}`;

  return {
    swingHigh,
    swingLow,
    upperLiqClusterLow,
    upperLiqClusterHigh,
    lowerLiqClusterLow,
    lowerLiqClusterHigh,
    bullishSweepConfirmed,
    bearishSweepConfirmed,
    note
  };
}

// ---------------------------------------------------------------------------
// 4 Autonomous Decision Agents Orchestrator (Core 10 Indicators + Pro Add-Ons)
// ---------------------------------------------------------------------------

export function runMultiAgentPipeline(params: {
  symbol: string;
  timeframe?: string;
  barsPrimary: UnifiedKlineBar[];
  bars1h?: UnifiedKlineBar[];
  bars4h?: UnifiedKlineBar[];
  publicFeeds?: InstitutionalPublicFeeds | null;
  voteWeights?: Partial<Record<CoreIndicatorId, number>>;
  existingKillSwitchUntilMs?: number | null;
}): MultiAgentPipelineResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const timeframe = params.timeframe || '15m';
  const bars = params.barsPrimary.slice(-500);
  const n = bars.length;
  const voteWeights: Record<CoreIndicatorId, number> = {
    ...DEFAULT_VOTE_WEIGHTS,
    ...(params.voteWeights || {})
  };

  if (n < 35) {
    const p = bars[n - 1]?.close || 0;
    const emptyOi = computeOiPriceDivergence(0, null);
    const emptyFunding = evaluateFundingTrap(null);
    const emptyAvwap = computeAnchoredVwap(bars);
    const emptySweep = estimateLeverageLiquiditySweeps(bars);
    return {
      symbol: params.symbol,
      timeframe,
      timestamp: Date.now(),
      computeLatencyMs: 1,
      clusters: [],
      indicators: [],
      proIndicators: [],
      agent1Regime: {
        regime: 'NOISE_CHOP',
        adx14: 0,
        hurstH: 0.5,
        chop14: 50,
        squeezeActive: false,
        atrExpansionRatio: 1,
        mutedTrendIndicators: true,
        clusterWeights: { trend: 0, orderflow: 0.45, smc: 0.55 },
        rationale: 'Warming 500-candle rolling buffer'
      },
      agent2Gatekeeper: {
        approved: false,
        vetoed: true,
        vetoReasons: ['Insufficient candle history (<35 bars)'],
        rawAction: 'NO TRADE / NEUTRAL',
        finalAction: 'NO TRADE / NEUTRAL',
        confluenceScore: 0,
        confidencePercent: 0,
        mtf1hBias: 'NEUTRAL',
        mtf4hBias: 'NEUTRAL',
        obi: null,
        btcDominancePct: null,
        oiMatrix: emptyOi,
        fundingTrap: emptyFunding,
        anchoredVwap: emptyAvwap,
        liquiditySweep: emptySweep
      },
      agent3PostMortem: {
        voteWeights,
        lastEvaluatedAt: Date.now(),
        calibratedNote: 'Awaiting minimum rolling history'
      },
      agent4Execution: {
        executeSignal: false,
        suppressedReason: 'Warming buffer',
        direction: 'NONE',
        entryPrice: p,
        stopLoss: p,
        tp1: p,
        tp2: p,
        atr14: 0,
        baseRiskPct: 1,
        fearGreedMultiplier: 1,
        finalRiskPct: 1,
        killSwitchTriggered: false,
        killSwitchUntilMs: null,
        killSwitchReason: null
      },
      derivativesSummary: {
        openInterestDeltaPct: null,
        bybitOiDeltaPct: null,
        topTraderLongShortRatio: null,
        fundingRatePct: null,
        fundingZScore: null,
        obiTop20: null,
        btcDominancePct: null,
        deribitAvgIvPct: null,
        deribitPutCallRatio: null,
        fearGreedValue: null,
        fearGreedLabel: null
      }
    };
  }

  const closes = bars.map((b) => b.close);
  const lastBar = bars[n - 1];
  const lastClose = lastBar.close;

  // Shared Indicator Series
  const ema9 = emaArr(closes, 9);
  const ema21 = emaArr(closes, 21);
  const ema200 = emaArr(closes, Math.min(200, n));
  const sma20 = smaArr(closes, 20);
  const atr14Series = atrArr(bars, 14);
  const atr7Series = atrArr(bars, 7);
  const atr14 = atr14Series[n - 1] || lastClose * 0.01;
  const rsi14Series = rsiArr(closes, 14);
  const adxData = adxBreakdown(bars, 14);
  const adx14 = adxData.adx[n - 1] ?? 20;

  // 1. EMA Ribbon (9/21/200)
  const emaRibbonSeries = closes.map(
    (c, i) => ((ema9[i] - ema21[i]) * 2 + (c - ema200[i]) * 0.35) / Math.max(atr14Series[i], 1e-9)
  );

  // 2. Supertrend (10, 3)
  let upperBand = bars[0].high;
  let lowerBand = bars[0].low;
  let stBull = true;
  const stDistSeries = bars.map((b, i) => {
    const atr10 = atr14Series[i] || (b.high - b.low);
    const hl2 = (b.high + b.low) / 2;
    const bUp = hl2 + 3 * atr10;
    const bDn = hl2 - 3 * atr10;
    const prevC = i > 0 ? bars[i - 1].close : b.close;
    lowerBand = bDn > lowerBand || prevC < lowerBand ? bDn : lowerBand;
    upperBand = bUp < upperBand || prevC > upperBand ? bUp : upperBand;
    if (b.close > upperBand) stBull = true;
    else if (b.close < lowerBand) stBull = false;
    const band = stBull ? lowerBand : upperBand;
    return (b.close - band) / Math.max(atr10, 1e-9);
  });

  // 3. ADX (14) Directional Spread (+DI / -DI gated by ADX strength)
  const adxDirSeries = adxData.plusDi.map(
    (p, i) => ((p - adxData.minusDi[i]) * Math.min(2, adxData.adx[i] / 20)) / 25
  );

  // 4. Ichimoku Kumo Cloud
  const ichiSeries = bars.map((b, i) => {
    const s9 = bars.slice(Math.max(0, i - 8), i + 1);
    const s26 = bars.slice(Math.max(0, i - 25), i + 1);
    const s52 = bars.slice(Math.max(0, i - 51), i + 1);
    const tenkan = (Math.max(...s9.map((x) => x.high)) + Math.min(...s9.map((x) => x.low))) / 2;
    const kijun = (Math.max(...s26.map((x) => x.high)) + Math.min(...s26.map((x) => x.low))) / 2;
    const spanA = (tenkan + kijun) / 2;
    const spanB = (Math.max(...s52.map((x) => x.high)) + Math.min(...s52.map((x) => x.low))) / 2;
    const cloudTop = Math.max(spanA, spanB);
    const cloudBot = Math.min(spanA, spanB);
    const cloudDiff = b.close > cloudTop ? b.close - cloudTop : b.close < cloudBot ? b.close - cloudBot : 0;
    return (cloudDiff + (tenkan - kijun)) / Math.max(atr14Series[i], 1e-9);
  });

  // 5. Delta River (Net Delta & CVD Slope from aggTrade/takerBuy)
  const barDeltas = bars.map((b) => {
    const buy =
      b.takerBuyBaseVol > 0
        ? b.takerBuyBaseVol
        : b.close >= b.open
        ? b.volume * 0.57
        : b.volume * 0.43;
    return buy - Math.max(0, b.volume - buy);
  });
  const deltaSmooth = emaArr(barDeltas, 5);
  const deltaRiverSeries = deltaSmooth.map((d, i) => d + (i > 0 ? (d - deltaSmooth[i - 1]) * 0.75 : 0));

  // 6. Volume Profile (VPVR POC) + Taker Surge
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
  const avgVol20 = smaArr(bars.map((b) => b.volume), 20);
  const vpvrSeries = bars.map((b, i) => {
    const volSurge = avgVol20[i] > 0 ? Math.min(2.5, b.volume / avgVol20[i]) : 1;
    return ((b.close - pocPrice) / Math.max(atr14Series[i], 1e-9)) * volSurge;
  });

  // 7. Zero-Lag MACD (8, 21, 5)
  const zlema8 = zlemaArr(closes, 8);
  const zlema21 = zlemaArr(closes, 21);
  const zlMacdLine = zlema8.map((v, i) => v - zlema21[i]);
  const zlMacdSignal = zlemaArr(zlMacdLine, 5);
  const zlMacdHist = zlMacdLine.map((v, i) => v - zlMacdSignal[i]);

  // 8. SMC Order Block & FVG
  const smcSeries = bars.map((b, i) => {
    const prev = i > 0 ? bars[i - 1] : b;
    const prev2 = i > 1 ? bars[i - 2] : prev;
    const obScore =
      prev.close < prev.open && b.close > prev.open
        ? (b.close - prev.low) / Math.max(atr14Series[i], 1e-9)
        : prev.close > prev.open && b.close < prev.open
        ? -(prev.high - b.close) / Math.max(atr14Series[i], 1e-9)
        : (b.close - b.open) / Math.max(atr14Series[i], 1e-9);
    const fvgBull = b.low > prev2.high ? (b.low - prev2.high) / Math.max(atr14Series[i], 1e-9) : 0;
    const fvgBear = b.high < prev2.low ? -(prev2.low - b.high) / Math.max(atr14Series[i], 1e-9) : 0;
    return obScore + fvgBull + fvgBear;
  });

  // 9. RSI Divergence (14) — Pivot-based divergence boost
  const rsiDivSeries = closes.map((c, i) => {
    const baseZ = (rsi14Series[i] - 50) / 15;
    if (i < 16) return baseZ;
    const winP = closes.slice(i - 15, i);
    const winR = rsi14Series.slice(i - 15, i);
    const prevMinP = Math.min(...winP);
    const prevMaxP = Math.max(...winP);
    const prevMinR = Math.min(...winR);
    const prevMaxR = Math.max(...winR);
    let divBoost = 0;
    if (c <= prevMinP * 1.002 && rsi14Series[i] > prevMinR + 3.0) divBoost = 1.6;
    else if (c >= prevMaxP * 0.998 && rsi14Series[i] < prevMaxR - 3.0) divBoost = -1.6;
    return baseZ + divBoost;
  });

  // 10. TTM Bollinger Squeeze AI (BB inside Keltner + Delta River volume spike validation)
  const bbStdSeries = closes.map((_, i) => {
    const win = closes.slice(Math.max(0, i - 19), i + 1);
    const mean = sma20[i];
    return Math.sqrt(win.reduce((s, v) => s + (v - mean) ** 2, 0) / win.length);
  });
  const squeezeActive =
    2.0 * bbStdSeries[n - 1] < 1.5 * atr14Series[n - 1];
  const ttmSqueezeSeries = closes.map((c, i) => {
    const bbHalf = 2.0 * bbStdSeries[i];
    const kcHalf = 1.5 * atr14Series[i];
    const inSqueeze = bbHalf < kcHalf;
    const deltaSpike = avgVol20[i] > 0 && bars[i].volume >= avgVol20[i] * 1.35;
    const mom = (c - sma20[i]) / Math.max(atr14Series[i], 1e-9);
    const signDelta = Math.sign(deltaSmooth[i] || 0);
    return mom * (inSqueeze ? 1.35 : 1.0) + (deltaSpike ? signDelta * 0.8 : 0);
  });

  // -------------------------------------------------------------------------
  // AGENT 1: Hurst & Chop Regime Agent (Deterministic Math)
  // -------------------------------------------------------------------------
  const hurstH = computeHurstExponent(closes, 100);
  const chop14 = computeChoppinessIndex(bars, 14);
  const avgAtr24 =
    atr14Series.slice(-24).reduce((a, b) => a + b, 0) / Math.max(1, Math.min(24, atr14Series.length));
  const atrExpansionRatio = avgAtr24 > 0 ? atr7Series[n - 1] / avgAtr24 : 1.0;

  let regime: MarketRegimeClass = 'NOISE_CHOP';
  let clusterWeights: Record<CoreClusterId, number> = {
    trend: 0.0,
    orderflow: 0.42,
    smc: 0.58
  };
  let mutedTrendIndicators = true;
  let regimeRationale = `H=${hurstH.toFixed(3)} · CHOP=${chop14.toFixed(1)} · ADX=${adx14.toFixed(1)} — Random-walk chop; Trend muted`;

  if (atrExpansionRatio > 1.75) {
    regime = 'HIGH_VOLATILITY_CHAOS';
    mutedTrendIndicators = false;
    clusterWeights = { trend: 0.2, orderflow: 0.4, smc: 0.4 };
    regimeRationale = `ATR expansion ${atrExpansionRatio.toFixed(2)}x > 1.75x — High-Volatility Chaos detected`;
  } else if (chop14 > 61.8 || (hurstH >= 0.45 && hurstH <= 0.55)) {
    regime = 'NOISE_CHOP';
    mutedTrendIndicators = true;
    clusterWeights = { trend: 0.0, orderflow: 0.45, smc: 0.55 };
    regimeRationale =
      chop14 > 61.8
        ? `CHOP(14) ${chop14.toFixed(1)} > 61.8 — Ranging/Sideways (Breakouts Blocked)`
        : `Hurst H=${hurstH.toFixed(3)} in [0.45, 0.55] Random-Walk Noise (Trend Muted)`;
  } else if (hurstH > 0.55 && chop14 <= 61.8 && adx14 >= 20) {
    regime = 'TRENDING';
    mutedTrendIndicators = false;
    clusterWeights = { trend: 0.4, orderflow: 0.35, smc: 0.25 };
    regimeRationale = `Hurst H=${hurstH.toFixed(3)} > 0.55 & CHOP ${chop14.toFixed(1)} — Persistent Trend Regime`;
  } else if (hurstH < 0.45) {
    regime = 'MEAN_REVERTING';
    mutedTrendIndicators = true;
    clusterWeights = { trend: 0.0, orderflow: 0.4, smc: 0.6 };
    regimeRationale = `Hurst H=${hurstH.toFixed(3)} < 0.45 — Mean-Reversion Regime (AVWAP ±2σ & SMC prioritized)`;
  }

  const agent1Regime: Agent1RegimeVerdict = {
    regime,
    adx14: Number(adx14.toFixed(1)),
    hurstH,
    chop14,
    squeezeActive,
    atrExpansionRatio: Number(atrExpansionRatio.toFixed(2)),
    mutedTrendIndicators,
    clusterWeights,
    rationale: regimeRationale
  };

  // Build normalized Core 10 Indicators with Agent 3 Vote Weights (1x..5x)
  const makeCoreInd = (
    id: CoreIndicatorId,
    name: string,
    cluster: CoreClusterId,
    series: number[],
    note: string
  ): CoreIndicatorResult => {
    const z = zScoreNormalizeSeries(series, 50);
    const muted = cluster === 'trend' && mutedTrendIndicators;
    const vw = Math.max(1, Math.min(5, Math.round(voteWeights[id] ?? 3)));
    return {
      id,
      name,
      cluster,
      rawValue: Number(z.rawValue.toFixed(5)),
      mean: Number(z.mean.toFixed(5)),
      stdDev: Number(z.stdDev.toFixed(5)),
      zScoreNormalized: Number(z.score.toFixed(4)),
      voteWeight: vw,
      signalLabel: muted ? 'NEUTRAL' : z.score >= 0.2 ? 'BULLISH' : z.score <= -0.2 ? 'BEARISH' : 'NEUTRAL',
      muted,
      note
    };
  };

  const indicators: CoreIndicatorResult[] = [
    makeCoreInd('ema-crossover', 'EMA Ribbon (9/21/200)', 'trend', emaRibbonSeries, 'Multi-horizon trend velocity'),
    makeCoreInd('supertrend', 'Supertrend (10, 3)', 'trend', stDistSeries, stBull ? 'Bullish ATR trailing support' : 'Bearish ATR trailing cap'),
    makeCoreInd('adx-trend', 'ADX (14)', 'trend', adxDirSeries, `ADX ${adx14.toFixed(1)} (+DI/-DI spread)`),
    makeCoreInd('ichimoku-kumo', 'Ichimoku Kumo Cloud', 'trend', ichiSeries, 'Tenkan/Kijun & Senkou cloud breakout'),
    makeCoreInd('delta-river', 'Delta River', 'orderflow', deltaRiverSeries, 'aggTrade Net Delta & CVD slope'),
    makeCoreInd('volume-cvd', 'Volume Profile (VPVR POC)', 'orderflow', vpvrSeries, `POC $${pocPrice.toFixed(2)} + taker surge`),
    makeCoreInd('macd-momentum', 'Zero-Lag MACD (8, 21, 5)', 'orderflow', zlMacdHist, 'Zero-Lag crypto histogram inflection'),
    makeCoreInd('smc-ob-fvg', 'SMC Order Block & FVG', 'smc', smcSeries, 'Institutional displacement OB & FVG'),
    makeCoreInd('rsi-divergence', 'RSI Divergence (14)', 'smc', rsiDivSeries, `Pivot divergence · RSI ${rsi14Series[n - 1].toFixed(1)}`),
    makeCoreInd('bollinger-squeeze', 'TTM Bollinger Squeeze AI', 'smc', ttmSqueezeSeries, squeezeActive ? 'BB inside Keltner Squeeze' : 'Expansion validated by Delta River')
  ];

  const buildCoreCluster = (
    clusterId: CoreClusterId,
    label: string,
    baseWeight: number
  ): CoreClusterSummary => {
    const items = indicators.filter((x) => x.cluster === clusterId);
    const appliedWeight = clusterWeights[clusterId];
    const muted = appliedWeight === 0;
    const totalVoteW = items.reduce((s, x) => s + x.voteWeight, 0) || 1;
    const weightedMean = items.reduce((s, x) => s + x.zScoreNormalized * x.voteWeight, 0) / totalVoteW;
    const contribution = muted ? 0 : weightedMean * appliedWeight * 100;
    return {
      clusterId,
      label,
      baseWeight,
      appliedWeight,
      muted,
      normalizedMean: Number(weightedMean.toFixed(4)),
      weightedContribution: Number(contribution.toFixed(2)),
      indicators: items
    };
  };

  const clusters: CoreClusterSummary[] = [
    buildCoreCluster('trend', 'Trend & Moving Averages', 0.4),
    buildCoreCluster('orderflow', 'Volume & Orderflow', 0.35),
    buildCoreCluster('smc', 'SMC & AI Confluence', 0.25)
  ];

  const rawConfluence = clusters.reduce((s, c) => s + c.weightedContribution, 0);
  const confluenceScore = Math.max(-100, Math.min(100, Math.round(rawConfluence)));
  const confidencePercent = Math.min(100, Math.abs(confluenceScore));

  let rawAction: MasterSignalAction = 'NO TRADE / NEUTRAL';
  if (confluenceScore >= 75) rawAction = 'STRONG BUY';
  else if (confluenceScore <= -75) rawAction = 'STRONG SELL';

  // -------------------------------------------------------------------------
  // AGENT 2: Orderflow & Derivatives Gatekeeper (OBI, OI, Funding, Hurst/CHOP, BTC.D, MTF)
  // -------------------------------------------------------------------------
  const prev4Close = bars[Math.max(0, n - 4)].close;
  const priceDelta4Pct = prev4Close > 0 ? ((lastClose - prev4Close) / prev4Close) * 100 : 0;
  const bybitOiDeltaPct = params.publicFeeds?.bybitOi?.oiDeltaPct ?? null;
  const oiMatrix = computeOiPriceDivergence(
    priceDelta4Pct,
    params.publicFeeds?.openInterest?.oiDeltaPct ?? null,
    bybitOiDeltaPct
  );
  const fundingTrap = evaluateFundingTrap(params.publicFeeds?.funding ?? null);
  const anchoredVwap = computeAnchoredVwap(bars);
  const liquiditySweep = estimateLeverageLiquiditySweeps(bars);
  const obi = params.publicFeeds?.orderBook?.obi ?? null;
  const btcDominancePct = params.publicFeeds?.btcDominance?.btcDominancePct ?? null;

  const getHtfBias = (htf?: UnifiedKlineBar[]): 'BULLISH' | 'BEARISH' | 'NEUTRAL' => {
    if (!htf || htf.length < 20) return 'NEUTRAL';
    const c = htf.map((x) => x.close);
    const e20 = emaArr(c, 20);
    const e50 = emaArr(c, 50);
    const lc = c[c.length - 1];
    if (lc > e20[e20.length - 1] && e20[e20.length - 1] >= e50[e50.length - 1]) return 'BULLISH';
    if (lc < e20[e20.length - 1] && e20[e20.length - 1] <= e50[e50.length - 1]) return 'BEARISH';
    return 'NEUTRAL';
  };
  const mtf1hBias = getHtfBias(params.bars1h);
  const mtf4hBias = getHtfBias(params.bars4h);

  const vetoReasons: string[] = [];
  if (rawAction === 'STRONG BUY') {
    if (chop14 > 61.8) vetoReasons.push(`CHOP(14) ${chop14.toFixed(1)} > 61.8 — Breakout blocked`);
    if (hurstH >= 0.45 && hurstH <= 0.55) vetoReasons.push(`Hurst H=${hurstH.toFixed(3)} random-walk noise`);
    if (obi !== null && obi < -0.35) vetoReasons.push(`Sell-Wall OBI Veto (${obi.toFixed(3)} < -0.35)`);
    if (oiMatrix.blocksBuy) vetoReasons.push(`OI Matrix Veto: ${oiMatrix.regime}`);
    if (fundingTrap.blocksBuy) vetoReasons.push(`Funding Z-Score Veto (${fundingTrap.zScore.toFixed(2)} > +2.0)`);
    if (mtf1hBias === 'BEARISH' || mtf4hBias === 'BEARISH') {
      vetoReasons.push(`MTF Counter-Trend Veto (1H: ${mtf1hBias}, 4H: ${mtf4hBias})`);
    }
    if (params.symbol !== 'BTCUSDT' && btcDominancePct !== null && btcDominancePct > 59.5 && mtf4hBias !== 'BULLISH') {
      vetoReasons.push(`BTC.D Dominance Filter (${btcDominancePct.toFixed(1)}% > 59.5%)`);
    }
    if (lastClose > anchoredVwap.upperBand2Sigma) {
      vetoReasons.push('AVWAP +2σ Overextended — avoid chasing long');
    }
    if (regime === 'MEAN_REVERTING' && !liquiditySweep.bullishSweepConfirmed) {
      vetoReasons.push('Mean-Reversion entry requires Liquidity Sweep confirmation');
    }
  } else if (rawAction === 'STRONG SELL') {
    if (chop14 > 61.8) vetoReasons.push(`CHOP(14) ${chop14.toFixed(1)} > 61.8 — Breakout blocked`);
    if (hurstH >= 0.45 && hurstH <= 0.55) vetoReasons.push(`Hurst H=${hurstH.toFixed(3)} random-walk noise`);
    if (obi !== null && obi > 0.35) vetoReasons.push(`Buy-Wall OBI Veto (+${obi.toFixed(3)} > +0.35)`);
    if (oiMatrix.blocksSell) vetoReasons.push(`OI Matrix Veto: ${oiMatrix.regime}`);
    if (fundingTrap.blocksSell) vetoReasons.push(`Funding Z-Score Veto (${fundingTrap.zScore.toFixed(2)} < -2.0)`);
    if (mtf1hBias === 'BULLISH' || mtf4hBias === 'BULLISH') {
      vetoReasons.push(`MTF Counter-Trend Veto (1H: ${mtf1hBias}, 4H: ${mtf4hBias})`);
    }
    if (lastClose < anchoredVwap.lowerBand2Sigma) {
      vetoReasons.push('AVWAP -2σ Overextended — avoid chasing short');
    }
    if (regime === 'MEAN_REVERTING' && !liquiditySweep.bearishSweepConfirmed) {
      vetoReasons.push('Mean-Reversion entry requires Liquidity Sweep confirmation');
    }
  }

  const vetoed = rawAction !== 'NO TRADE / NEUTRAL' && vetoReasons.length > 0;
  const finalAction: MasterSignalAction = vetoed ? 'NO TRADE / NEUTRAL' : rawAction;

  const agent2Gatekeeper: Agent2GatekeeperVerdict = {
    approved: finalAction !== 'NO TRADE / NEUTRAL',
    vetoed,
    vetoReasons,
    rawAction,
    finalAction,
    confluenceScore,
    confidencePercent,
    mtf1hBias,
    mtf4hBias,
    obi,
    btcDominancePct,
    oiMatrix,
    fundingTrap,
    anchoredVwap,
    liquiditySweep
  };

  // Standardized [-1.0, +1.0] readout for the 6 Pro-Level Institutional Indicators
  const recentSlope = closes[Math.max(0, n - 10)] > 0
    ? (lastClose - closes[Math.max(0, n - 10)]) / closes[Math.max(0, n - 10)]
    : 0;
  const proIndicators: ProIndicatorZResult[] = [
    {
      id: 'obi-dom',
      name: 'Order Book Imbalance (OBI Top-20)',
      rawValue: obi ?? 0,
      zScore: Number(clipUnit((obi ?? 0) / 0.5).toFixed(4)),
      signalLabel: obi === null ? 'NEUTRAL' : obi > 0.35 ? 'BULLISH' : obi < -0.35 ? 'BEARISH' : 'NEUTRAL',
      note:
        obi === null
          ? 'Awaiting depth20@100ms stream'
          : obi > 0.35
          ? `Buy-wall DOM (${obi.toFixed(3)} > +0.35)`
          : obi < -0.35
          ? `Sell-wall DOM (${obi.toFixed(3)} < -0.35)`
          : `Balanced DOM (${obi >= 0 ? '+' : ''}${obi.toFixed(3)})`
    },
    {
      id: 'avwap-2sigma',
      name: 'Anchored VWAP (±2σ Bands)',
      rawValue: anchoredVwap.avwapFromLow,
      zScore: Number(
        clipUnit(
          lastClose > anchoredVwap.upperBand2Sigma
            ? -0.85
            : lastClose < anchoredVwap.lowerBand2Sigma
            ? 0.85
            : anchoredVwap.bias === 'BULLISH'
            ? 0.6
            : anchoredVwap.bias === 'BEARISH'
            ? -0.6
            : 0
        ).toFixed(4)
      ),
      signalLabel: anchoredVwap.bias,
      note: anchoredVwap.note
    },
    {
      id: 'oi-delta',
      name: 'OI Delta & Squeeze (Binance + Bybit)',
      rawValue: oiMatrix.oiDeltaPct,
      zScore: Number(
        clipUnit(
          oiMatrix.regime === 'VALIDATED_LONG_BUILDUP'
            ? 0.75
            : oiMatrix.regime === 'VALIDATED_SHORT_BUILDUP'
            ? -0.75
            : oiMatrix.regime === 'SHORT_SQUEEZE_TRAP'
            ? -0.65
            : oiMatrix.regime === 'LONG_LIQUIDATION_FLUSH'
            ? 0.65
            : oiMatrix.oiDeltaPct / 2.5
        ).toFixed(4)
      ),
      signalLabel:
        oiMatrix.regime === 'VALIDATED_LONG_BUILDUP' || oiMatrix.regime === 'LONG_LIQUIDATION_FLUSH'
          ? 'BULLISH'
          : oiMatrix.regime === 'VALIDATED_SHORT_BUILDUP' || oiMatrix.regime === 'SHORT_SQUEEZE_TRAP'
          ? 'BEARISH'
          : 'NEUTRAL',
      note: oiMatrix.note
    },
    {
      id: 'funding-z',
      name: 'Funding Rate Z-Score (30-Int)',
      rawValue: fundingTrap.zScore,
      zScore: Number(clipUnit(-fundingTrap.zScore / 2.5).toFixed(4)),
      signalLabel: fundingTrap.blocksBuy ? 'BEARISH' : fundingTrap.blocksSell ? 'BULLISH' : 'NEUTRAL',
      note: fundingTrap.note
    },
    {
      id: 'hurst',
      name: 'Hurst Exponent (100 R/S)',
      rawValue: hurstH,
      zScore: Number(
        (hurstH >= 0.45 && hurstH <= 0.55
          ? 0
          : clipUnit(
              (hurstH > 0.55 ? 1 : -1) *
                Math.sign(recentSlope || 1) *
                Math.min(1, Math.abs(hurstH - 0.5) * 4)
            )
        ).toFixed(4)
      ),
      signalLabel:
        hurstH >= 0.45 && hurstH <= 0.55
          ? 'NEUTRAL'
          : (hurstH > 0.55 ? recentSlope >= 0 : recentSlope < 0)
          ? 'BULLISH'
          : 'BEARISH',
      note:
        hurstH > 0.55
          ? `H=${hurstH.toFixed(3)} > 0.55 (Trend-Continuation)`
          : hurstH < 0.45
          ? `H=${hurstH.toFixed(3)} < 0.45 (Mean-Reversion)`
          : `H=${hurstH.toFixed(3)} Random-Walk Noise (Muted)`
    },
    {
      id: 'chop-14',
      name: 'Choppiness Index (CHOP 14)',
      rawValue: chop14,
      zScore: Number(
        (chop14 > 61.8
          ? 0
          : clipUnit(Math.sign(recentSlope || 1) * Math.min(1, (61.8 - chop14) / 23.6))
        ).toFixed(4)
      ),
      signalLabel: chop14 > 61.8 ? 'NEUTRAL' : recentSlope >= 0 ? 'BULLISH' : 'BEARISH',
      note:
        chop14 > 61.8
          ? `CHOP ${chop14.toFixed(1)} > 61.8 — Ranging (Breakouts Blocked)`
          : `CHOP ${chop14.toFixed(1)} <= 61.8 — Directional Flow Allowed`
    }
  ];

  // -------------------------------------------------------------------------
  // AGENT 3: Root-Cause Post-Mortem & Rolling 100-Candle Vote Weight Tuning
  // -------------------------------------------------------------------------
  const updatedWeights: Record<CoreIndicatorId, number> = { ...voteWeights };
  const bayesSummary = evaluateBayesianAutoTuning({
    indicatorId: 'master-10',
    indicatorName: 'Master 10-Core',
    cluster: 'smc',
    bars,
    priorWins: 18,
    priorLosses: 6
  });

  const agent3PostMortem: Agent3PostMortemUpdate = {
    voteWeights: updatedWeights,
    lastEvaluatedAt: Date.now(),
    calibratedNote: `Rolling 100-bar Bayesian W/R: ${bayesSummary.bayesianWinRatePct.toFixed(1)}% · ${bayesSummary.aiOptimalStatus}`
  };

  // -------------------------------------------------------------------------
  // AGENT 4: Dynamic Risk & Execution (1%–2% Risk, Fear & Greed Scale, 3x ATR Kill-Switch)
  // -------------------------------------------------------------------------
  const nowMs = Date.now();
  const lastRange = lastBar.high - lastBar.low;
  const flashSpike = avgAtr24 > 0 && lastRange > 3.0 * avgAtr24;
  const existingKillActive =
    typeof params.existingKillSwitchUntilMs === 'number' && params.existingKillSwitchUntilMs > nowMs;
  const killSwitchTriggered = flashSpike || existingKillActive;
  const killSwitchUntilMs = flashSpike
    ? nowMs + 30 * 60 * 1000
    : existingKillActive
    ? params.existingKillSwitchUntilMs!
    : null;
  const killSwitchReason = flashSpike
    ? `3x ATR Volatility Kill-Switch: Range ${lastRange.toFixed(2)} > 3.0x ATR (${avgAtr24.toFixed(2)}) — 30m pause`
    : existingKillActive
    ? '30-minute Volatility Kill-Switch cooldown active'
    : null;

  const baseRiskPct = confidencePercent >= 85 ? 2.0 : 1.0;
  const fearGreedMultiplier = params.publicFeeds?.fearGreed?.riskMultiplier ?? 1.0;
  const finalRiskPct = Number((baseRiskPct * fearGreedMultiplier).toFixed(2));

  const isBear = finalAction === 'STRONG SELL' || confluenceScore < 0;
  const direction: 'LONG' | 'SHORT' | 'NONE' =
    finalAction === 'STRONG BUY'
      ? 'LONG'
      : finalAction === 'STRONG SELL'
      ? 'SHORT'
      : 'NONE';

  const slDist = 1.5 * atr14;
  const tp1Dist = 2.0 * atr14;
  const tp2Dist = 3.5 * atr14;

  let suppressedReason: string | null = null;
  if (killSwitchTriggered) suppressedReason = killSwitchReason;
  else if (confidencePercent < 75) suppressedReason = `Confidence ${confidencePercent}% < 75% strict floor`;
  else if (vetoed) suppressedReason = vetoReasons[0];

  const executeSignal =
    !killSwitchTriggered &&
    confidencePercent >= 75 &&
    !vetoed &&
    (finalAction === 'STRONG BUY' || finalAction === 'STRONG SELL');

  const agent4Execution: Agent4RiskExecutionVerdict = {
    executeSignal,
    suppressedReason,
    direction: executeSignal ? direction : 'NONE',
    entryPrice: lastClose,
    stopLoss: isBear ? lastClose + slDist : Math.max(lastClose * 0.1, lastClose - slDist),
    tp1: isBear ? Math.max(lastClose * 0.1, lastClose - tp1Dist) : lastClose + tp1Dist,
    tp2: isBear ? Math.max(lastClose * 0.1, lastClose - tp2Dist) : lastClose + tp2Dist,
    atr14,
    baseRiskPct,
    fearGreedMultiplier,
    finalRiskPct,
    killSwitchTriggered,
    killSwitchUntilMs,
    killSwitchReason
  };

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    symbol: params.symbol,
    timeframe,
    timestamp: nowMs,
    computeLatencyMs: Math.max(1, Math.round(t1 - t0)),
    clusters,
    indicators,
    proIndicators,
    agent1Regime,
    agent2Gatekeeper,
    agent3PostMortem,
    agent4Execution,
    derivativesSummary: {
      openInterestDeltaPct: params.publicFeeds?.openInterest?.oiDeltaPct ?? null,
      bybitOiDeltaPct,
      topTraderLongShortRatio: params.publicFeeds?.topLongShort?.longShortRatio ?? null,
      fundingRatePct: params.publicFeeds?.funding?.latestRatePct ?? null,
      fundingZScore: params.publicFeeds?.funding?.zScore ?? null,
      obiTop20: obi,
      btcDominancePct,
      deribitAvgIvPct: params.publicFeeds?.deribit?.avgIvPct ?? null,
      deribitPutCallRatio: params.publicFeeds?.deribit?.putCallRatio ?? null,
      fearGreedValue: params.publicFeeds?.fearGreed?.value ?? null,
      fearGreedLabel: params.publicFeeds?.fearGreed?.classification ?? null
    }
  };
}

// ---------------------------------------------------------------------------
// Agent 3 Post-Mortem Diagnostic & Vote Weight Adjustment on SL Hit
// ---------------------------------------------------------------------------

export function diagnoseSlFailureAndTune(params: {
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  stopLoss: number;
  openedAt: number;
  closedAt: number;
  currentWeights: Partial<Record<CoreIndicatorId, number>>;
  latestPipeline?: MultiAgentPipelineResult | null;
}): SlPostMortemDiagnosis {
  const weights: Record<CoreIndicatorId, number> = {
    ...DEFAULT_VOTE_WEIGHTS,
    ...(params.currentWeights || {})
  };
  const durationMin = Math.max(1, Math.round((params.closedAt - params.openedAt) / 60_000));
  const p = params.latestPipeline;

  let rootCauseTag: SlPostMortemDiagnosis['rootCauseTag'] = 'Low Volume Fakeout';
  let diagnosticNote = 'Breakout lacked sustained institutional taker volume follow-through.';

  if (p?.agent4Execution.killSwitchTriggered || durationMin <= 25) {
    rootCauseTag = 'BTC Sudden Volatility Spike / Liquidity Hunt';
    diagnosticNote = `Rapid ${durationMin}m stop sweep triggered by sharp volatility spike (3x ATR / stop hunt).`;
    weights['bollinger-squeeze'] = Math.max(1, weights['bollinger-squeeze'] - 1);
  } else if (
    p &&
    ((params.direction === 'LONG' && p.agent2Gatekeeper.oiMatrix.regime === 'SHORT_SQUEEZE_TRAP') ||
      Math.abs(p.agent2Gatekeeper.fundingTrap.zScore) > 1.8)
  ) {
    rootCauseTag = 'Funding / Short Squeeze Trap';
    diagnosticNote = `Derivatives crowding (${p.agent2Gatekeeper.oiMatrix.regime}, Funding Z=${p.agent2Gatekeeper.fundingTrap.zScore.toFixed(2)}) reversed entry.`;
    weights['macd-momentum'] = Math.max(1, weights['macd-momentum'] - 1);
  } else if (
    p &&
    ((params.direction === 'LONG' && p.agent2Gatekeeper.mtf4hBias === 'BEARISH') ||
      (params.direction === 'SHORT' && p.agent2Gatekeeper.mtf4hBias === 'BULLISH'))
  ) {
    rootCauseTag = 'Counter-trend 4H OB rejection';
    diagnosticNote = `4H Higher-Timeframe OB structure (${p.agent2Gatekeeper.mtf4hBias}) rejected ${params.direction} setup.`;
    weights['ema-crossover'] = Math.max(1, weights['ema-crossover'] - 1);
  } else if (
    p &&
    p.indicators.find((i) => i.id === 'delta-river')?.signalLabel !==
      (params.direction === 'LONG' ? 'BULLISH' : 'BEARISH')
  ) {
    rootCauseTag = 'Negative Delta divergence';
    diagnosticNote = `aggTrade Delta River diverged against ${params.direction} price direction.`;
    weights['delta-river'] = Math.max(1, weights['delta-river'] - 1);
  }

  return {
    rootCauseTag,
    diagnosticNote,
    updatedVoteWeights: weights
  };
}
