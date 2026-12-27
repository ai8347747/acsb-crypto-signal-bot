export interface DeltaRiverBonusProfileRow {
  priceMid: number;
  totalVol: number;
  inValueArea: boolean;
  isPoc: boolean;
}

export interface DeltaRiverBonusResult {
  bonusPoints: number;
  maxBonus: number;
  matchedTags: string[];
  feedMode: 'LIVE' | 'TAKER' | 'STALE';
  stale: boolean;
  tradesSource: string;
  depthSource: string;
  cvd: number;
  cvdSlope?: number;
  cvdBullDiv: boolean;
  cvdBearDiv: boolean;
  fallingCvd?: boolean;
  risingCvd?: boolean;
  stackedBuyImbalance?: boolean;
  stackedSellImbalance?: boolean;
  hasBidWall?: boolean;
  hasAskWall?: boolean;
  hardVeto?: boolean;
  vetoCode?: string | null;
  vetoReason?: string | null;
  shortConfirmed?: boolean;
  clusterDelta: number;
  domImbalancePct: number;
  volumeProfile: {
    pocPrice: number;
    vahPrice: number;
    valPrice: number;
    hvnLevels: number[];
    rows: DeltaRiverBonusProfileRow[];
  };
  summaryLine: string;
}

export function normalizeDeltaRiverKlines(rawKlines: any[]): Array<{
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyBaseVol: number;
}>;

export function fetchLightweightDeltaRiverMarketData(
  symbol: string,
  options?: { timeoutMs?: number }
): Promise<{
  trades: any[];
  depth: { bids: number[][]; asks: number[][]; ts: number; source: string } | null;
  tradesSource: string;
  depthSource: string;
  stale: boolean;
}>;

export function computeDeltaRiverBonusFromSnapshot(params: {
  direction: string;
  livePrice: number;
  klines: any[];
  trades?: any[];
  depth?: { bids: number[][]; asks: number[][] } | null;
  tradesSource?: string;
  depthSource?: string;
  stale?: boolean;
}): DeltaRiverBonusResult;

export function evaluateDeltaRiverBonusSafe(params: {
  symbol: string;
  direction: string;
  livePrice: number;
  klines: any[];
  timeoutMs?: number;
}): Promise<DeltaRiverBonusResult>;

export function fetchBybitFuturesSentimentFallback(
  symbol: string,
  timeoutMs?: number
): Promise<{
  fundingRatePct: number | null;
  oiChangePct: number | null;
  topLongShortRatio: number | null;
  source: string | null;
}>;
