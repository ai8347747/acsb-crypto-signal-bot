export interface DeltaRiverBonusProfileRow {
  priceMid: number;
  totalVol: number;
  inValueArea: boolean;
  isPoc: boolean;
}

export interface DeltaRiverBonusResult {
  bonusPoints: number;
  drCoreBonus?: number;
  triadBonusPoints?: number;
  confirmedPillars?: number;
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
  unfinishedHighAuction?: boolean;
  unfinishedLowAuction?: boolean;
  buyingClimaxTrap?: boolean;
  sellingClimaxTrap?: boolean;
  nakedPocPrice?: number | null;
  nakedPocOpposing?: boolean;
  tapeVelocityTps?: number;
  tapeSkewPct?: number;
  hardVeto?: boolean;
  vetoCode?: string | null;
  vetoReason?: string | null;
  shortConfirmed?: boolean;
  longConfirmed?: boolean;
  clusterDelta: number;
  domImbalancePct: number;
  bookmap?: {
    buyIcebergCount: number;
    sellIcebergCount: number;
    upStopRunCount: number;
    downStopRunCount: number;
    majorBidWallNear: boolean;
    majorAskWallNear: boolean;
    majorBidWallUsd: number;
    majorAskWallUsd: number;
    spreadBps?: number;
    whaleBuyUsd?: number;
    whaleSellUsd?: number;
    whaleBiasPct?: number;
    absorptionScore?: number;
    mboInstBidUsd?: number;
    mboInstAskUsd?: number;
    bookmapBonusPoints: number;
    bookmapTags: string[];
  };
  coinglass?: {
    magnetBias: 'SHORT_SQUEEZE_MAGNET' | 'LONG_FLUSH_MAGNET' | 'BALANCED';
    totalLongLiqUsd: number;
    totalShortLiqUsd: number;
    longSlZoneUsd: number;
    shortSlZoneUsd: number;
    recentLongLiqUsd?: number;
    recentShortLiqUsd?: number;
    fundingSpreadAprPct?: number | null;
    longShortCrowdingBias?: 'CROWDED_LONG' | 'CROWDED_SHORT' | 'NEUTRAL';
    avgFundingPct: number | null;
    oiChangePct: number | null;
    takerBuySellRatio: number | null;
    topLongShortRatio: number | null;
    aggregatedOiUsd: number;
    sources: string[];
    bonusPoints: number;
    hardVeto: boolean;
    vetoCode: string | null;
    vetoReason: string | null;
    tags: string[];
  };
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

export function fetchCoinglassFinalistIntel(
  symbol: string,
  timeoutMs?: number
): Promise<{
  symbol: string;
  avgFundingPct: number | null;
  fundingSpreadAprPct: number | null;
  binanceFundingPct: number | null;
  bybitFundingPct: number | null;
  okxFundingPct: number | null;
  gateFundingPct: number | null;
  bitgetFundingPct: number | null;
  aggregatedOiUsd: number;
  oiChangePct: number | null;
  topLongShortRatio: number | null;
  takerBuySellRatio: number | null;
  recentLongLiqUsd: number;
  recentShortLiqUsd: number;
  sources: string[];
}>;

export function evaluateCoinGlassLiqAndDerivatives(params: {
  direction: string;
  livePrice: number;
  klines: any[];
  intel?: any;
}): NonNullable<DeltaRiverBonusResult['coinglass']>;

export function evaluateTriadFinalistSafe(params: {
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
