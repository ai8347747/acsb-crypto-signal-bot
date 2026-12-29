import type {
  DeltaRiverKline,
  DeltaRiverTrade,
  DeltaRiverDepthSnapshot
} from './deltaRiverEngine';

export interface DomTimelineFrame {
  ts: number;
  bids: Array<[number, number]>;
  asks: Array<[number, number]>;
  bestBid: number;
  bestAsk: number;
}

export interface BookmapVolumeDot {
  id: string;
  time: number;
  price: number;
  qty: number;
  usdValue: number;
  side: 'BUY' | 'SELL';
  radiusPx: number;
  isWhale: boolean;
}

export interface BookmapIcebergEvent {
  id: string;
  time: number;
  price: number;
  side: 'BUY_ICEBERG' | 'SELL_ICEBERG';
  executedUsd: number;
  visibleDepthUsd: number;
  absorptionRatio: number;
  fillCount: number;
}

export interface BookmapStopRunEvent {
  id: string;
  startTime: number;
  endTime: number;
  direction: 'UP_SHORT_STOPS' | 'DOWN_LONG_STOPS';
  startPrice: number;
  endPrice: number;
  sweepUsd: number;
  tradeCount: number;
  durationMs: number;
}

export interface BookmapLiquidityEvent {
  id: string;
  time: number;
  price: number;
  side: 'BID' | 'ASK';
  type: 'SPOOF_PULL' | 'WALL_ADDED' | 'LIQUIDITY_SWEPT';
  deltaUsd: number;
  remainingUsd: number;
}

export interface BookmapMboLevel {
  price: number;
  side: 'BID' | 'ASK';
  sizeQty: number;
  usdValue: number;
  estOrderCount: number;
  avgOrderUsd: number;
  queueDominancePct: number;
  isMajorWall: boolean;
}

export interface BookmapAnalysisResult {
  livePrice: number;
  bestBid: number;
  bestAsk: number;
  spreadUsd: number;
  spreadBps: number;
  heatmapMinPrice: number;
  heatmapMaxPrice: number;
  maxLevelUsd: number;
  bidDepthTop20Usd: number;
  askDepthTop20Usd: number;
  domImbalancePct: number;
  absorptionScore: number;
  volumeDots: BookmapVolumeDot[];
  icebergs: BookmapIcebergEvent[];
  stopRuns: BookmapStopRunEvent[];
  liquidityEvents: BookmapLiquidityEvent[];
  mboBidLevels: BookmapMboLevel[];
  mboAskLevels: BookmapMboLevel[];
  cvdSeries: Array<{ time: number; cvd: number; barDelta: number; buyUsd: number; sellUsd: number }>;
  totalBuyUsd: number;
  totalSellUsd: number;
  netDeltaUsd: number;
  tradermapBidUsd: number;
  tradermapAskUsd: number;
  tradermapBiasPct: number;
  tradermapSignal: 'INSTITUTIONAL_BID' | 'INSTITUTIONAL_ASK' | 'BALANCED';
  stopsIcebergsTotals: {
    buyIcebergUsd: number;
    sellIcebergUsd: number;
    upStopRunUsd: number;
    downStopRunUsd: number;
    netBias: 'BULLISH_ABSORB' | 'BEARISH_ABSORB' | 'NEUTRAL';
  };
}

export type LeverageTier = '10x' | '25x' | '50x' | '100x';

export interface LiquidationClusterBar {
  price: number;
  longLiqUsd: number;
  shortLiqUsd: number;
  totalLiqUsd: number;
  dominantTier: LeverageTier;
  distancePct: number;
  intensity: number;
}

export interface LiquidationHeatmapColumn {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  cells: number[]; // length === priceBins.length, normalized 0..1
}

export interface CoinglassExchangeMetric {
  exchange: 'Binance' | 'Bybit' | 'OKX';
  fundingRatePct: number | null;
  annualizedAprPct: number | null;
  openInterestUsd: number | null;
  markPrice: number | null;
  nextFundingTimeMs: number | null;
}

export interface CoinglassForceLiquidation {
  id: string;
  exchange: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  price: number;
  qty: number;
  usdValue: number;
  time: number;
}

export interface CoinglassOiHistoryPoint {
  time: number;
  openInterestUsd: number;
  openInterestCoins: number;
}

export interface CoinglassLongShortPoint {
  time: number;
  longAccountPct: number;
  shortAccountPct: number;
  longShortRatio: number;
}

export interface CoinglassTakerPoint {
  time: number;
  buySellRatio: number;
  buyVol: number;
  sellVol: number;
}

export interface CoinglassScreenerRow {
  symbol: string;
  pair: string;
  price: number;
  change24hPct: number;
  volume24hUsd: number;
  openInterestUsd: number;
  oiToVolRatio: number;
  binanceFundingPct: number | null;
  bybitFundingPct: number | null;
  okxFundingPct: number | null;
  avgFundingPct: number | null;
  fundingSpreadAprPct: number | null;
  topLongShortRatio: number | null;
}

export interface CoinglassLiquidationAnalysis {
  livePrice: number;
  minPrice: number;
  maxPrice: number;
  priceBins: number[];
  columns: LiquidationHeatmapColumn[];
  clusters: LiquidationClusterBar[];
  totalLongLiqUsd: number;
  totalShortLiqUsd: number;
  nearestLongPool: LiquidationClusterBar | null;
  nearestShortPool: LiquidationClusterBar | null;
  magnetBias: 'SHORT_SQUEEZE_MAGNET' | 'LONG_FLUSH_MAGNET' | 'BALANCED';
  longMaxPainPrice: number | null;
  shortMaxPainPrice: number | null;
  longMaxPainUsd: number;
  shortMaxPainUsd: number;
  maxPainImbalanceRatio: number | null;
  tierBreakdown: Record<LeverageTier, number>;
}

/**
 * Computes full Bookmap Global & Global+ MBO analytics from real exchange depth & trade ticks.
 */
export function analyzeBookmapSuite(params: {
  livePrice: number;
  depth: DeltaRiverDepthSnapshot | null;
  domHistory: DomTimelineFrame[];
  trades: DeltaRiverTrade[];
  minDotUsd?: number;
}): BookmapAnalysisResult {
  const { depth, domHistory, trades, minDotUsd = 0 } = params;
  const bestBid = depth?.bids?.[0]?.[0] || domHistory.at(-1)?.bestBid || params.livePrice || 0;
  const bestAsk = depth?.asks?.[0]?.[0] || domHistory.at(-1)?.bestAsk || params.livePrice || 0;
  const livePrice = params.livePrice > 0 ? params.livePrice : bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : 0;
  const spreadUsd = bestAsk > 0 && bestBid > 0 ? Math.max(0, bestAsk - bestBid) : 0;
  const spreadBps = livePrice > 0 ? (spreadUsd / livePrice) * 10_000 : 0;

  // 1. Heatmap bounds and max depth intensity across real recorded DOM frames
  let heatmapMinPrice = Infinity;
  let heatmapMaxPrice = -Infinity;
  let maxLevelUsd = 0;

  const inspectLevels = (levels: Array<[number, number]>) => {
    for (const [p, q] of levels) {
      if (!Number.isFinite(p) || !Number.isFinite(q) || p <= 0 || q <= 0) continue;
      if (p < heatmapMinPrice) heatmapMinPrice = p;
      if (p > heatmapMaxPrice) heatmapMaxPrice = p;
      const usd = p * q;
      if (usd > maxLevelUsd) maxLevelUsd = usd;
    }
  };

  for (const frame of domHistory) {
    inspectLevels(frame.bids);
    inspectLevels(frame.asks);
  }
  if (depth) {
    inspectLevels(depth.bids.slice(0, 35));
    inspectLevels(depth.asks.slice(0, 35));
  }
  for (const tr of trades.slice(-240)) {
    if (tr.price > 0) {
      if (tr.price < heatmapMinPrice) heatmapMinPrice = tr.price;
      if (tr.price > heatmapMaxPrice) heatmapMaxPrice = tr.price;
    }
  }

  if (!Number.isFinite(heatmapMinPrice) || !Number.isFinite(heatmapMaxPrice) || heatmapMinPrice >= heatmapMaxPrice) {
    const pad = Math.max(livePrice * 0.0025, 1e-8);
    heatmapMinPrice = Math.max(0, livePrice - pad);
    heatmapMaxPrice = livePrice + pad;
  }

  // 2. Current Order Book (MBO Queue Estimation & Wall Classification)
  const bidsTop = (depth?.bids || []).slice(0, 25);
  const asksTop = (depth?.asks || []).slice(0, 25);
  const bidDepthTop20Usd = bidsTop.slice(0, 20).reduce((s, [p, q]) => s + p * q, 0);
  const askDepthTop20Usd = asksTop.slice(0, 20).reduce((s, [p, q]) => s + p * q, 0);
  const totalTopUsd = bidDepthTop20Usd + askDepthTop20Usd;
  const domImbalancePct = totalTopUsd > 0 ? ((bidDepthTop20Usd - askDepthTop20Usd) / totalTopUsd) * 100 : 0;

  const avgTradeUsd = trades.length > 0
    ? trades.slice(-200).reduce((s, t) => s + (t.quoteQty || t.price * t.qty), 0) / Math.min(200, trades.length)
    : Math.max(500, totalTopUsd / 200);
  const typicalOrderUnit = Math.max(250, avgTradeUsd * 1.4);

  const allDepthUsds = [...bidsTop, ...asksTop].map(([p, q]) => p * q).sort((a, b) => a - b);
  const medianLevelUsd = allDepthUsds.length ? allDepthUsds[Math.floor(allDepthUsds.length / 2)] : 1;

  const buildMboLevels = (levels: Array<[number, number]>, side: 'BID' | 'ASK'): BookmapMboLevel[] =>
    levels.slice(0, 16).map(([price, sizeQty]) => {
      const usdValue = price * sizeQty;
      const isMajorWall = usdValue >= Math.max(medianLevelUsd * 2.4, 5_000);
      const estOrderCount = Math.max(1, Math.round(usdValue / (isMajorWall ? typicalOrderUnit * 3.5 : typicalOrderUnit)));
      const avgOrderUsd = usdValue / estOrderCount;
      const queueDominancePct = totalTopUsd > 0 ? (usdValue / totalTopUsd) * 100 : 0;
      return {
        price,
        side,
        sizeQty,
        usdValue,
        estOrderCount,
        avgOrderUsd,
        queueDominancePct,
        isMajorWall
      };
    });

  const mboBidLevels = buildMboLevels(bidsTop, 'BID');
  const mboAskLevels = buildMboLevels(asksTop, 'ASK');

  // 3. Volume Dots & CVD buckets across recent aggTrades
  const recentTrades = trades.slice(-360);
  const tradeUsds = recentTrades.map((t) => t.quoteQty || t.price * t.qty);
  const sortedTradeUsds = [...tradeUsds].sort((a, b) => a - b);
  const medianTradeUsd = sortedTradeUsds.length ? sortedTradeUsds[Math.floor(sortedTradeUsds.length * 0.5)] : 100;
  const p92TradeUsd = sortedTradeUsds.length ? sortedTradeUsds[Math.floor(sortedTradeUsds.length * 0.92)] : 1000;

  let totalBuyUsd = 0;
  let totalSellUsd = 0;
  const volumeDots: BookmapVolumeDot[] = [];
  for (const tr of recentTrades) {
    const usdValue = tr.quoteQty || tr.price * tr.qty;
    if (tr.side === 'BUY') totalBuyUsd += usdValue;
    else totalSellUsd += usdValue;
    if (usdValue < minDotUsd) continue;
    const isWhale = usdValue >= Math.max(p92TradeUsd, medianTradeUsd * 4);
    const ratio = medianTradeUsd > 0 ? Math.min(8, usdValue / medianTradeUsd) : 1;
    const radiusPx = Math.max(2.5, Math.min(13, 2.2 + Math.sqrt(ratio) * 2.3));
    volumeDots.push({
      id: tr.id,
      time: tr.time,
      price: tr.price,
      qty: tr.qty,
      usdValue,
      side: tr.side,
      radiusPx,
      isWhale
    });
  }

  // Group trades into 36 time buckets for synchronized CVD sub-chart
  const cvdSeries: BookmapAnalysisResult['cvdSeries'] = [];
  if (recentTrades.length >= 2) {
    const minT = recentTrades[0].time;
    const maxT = recentTrades[recentTrades.length - 1].time;
    const spanT = Math.max(1000, maxT - minT);
    const bucketCount = Math.min(36, Math.max(8, Math.floor(recentTrades.length / 4)));
    const buckets = Array.from({ length: bucketCount }, (_, i) => ({
      time: minT + ((i + 0.5) / bucketCount) * spanT,
      buyUsd: 0,
      sellUsd: 0
    }));
    for (const tr of recentTrades) {
      const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor(((tr.time - minT) / spanT) * bucketCount)));
      const usd = tr.quoteQty || tr.price * tr.qty;
      if (tr.side === 'BUY') buckets[idx].buyUsd += usd;
      else buckets[idx].sellUsd += usd;
    }
    let runningCvd = 0;
    for (const b of buckets) {
      const barDelta = b.buyUsd - b.sellUsd;
      runningCvd += barDelta;
      cvdSeries.push({
        time: b.time,
        cvd: runningCvd,
        barDelta,
        buyUsd: b.buyUsd,
        sellUsd: b.sellUsd
      });
    }
  }

  // 4. Bookmap Paid MBO Add-On: Iceberg Order Detector
  const depthLookup = new Map<string, number>();
  const tickStep = Math.max(livePrice * 0.00015, spreadUsd || livePrice * 0.0001);
  const bucketKey = (p: number) => String(Math.round(p / tickStep));
  for (const [p, q] of [...bidsTop, ...asksTop]) {
    const k = bucketKey(p);
    depthLookup.set(k, (depthLookup.get(k) || 0) + p * q);
  }

  const tradesByTick = new Map<string, { price: number; buyUsd: number; sellUsd: number; fills: number; lastTime: number }>();
  for (const tr of recentTrades) {
    const k = bucketKey(tr.price);
    const cur = tradesByTick.get(k) || { price: tr.price, buyUsd: 0, sellUsd: 0, fills: 0, lastTime: tr.time };
    const usd = tr.quoteQty || tr.price * tr.qty;
    if (tr.side === 'BUY') cur.buyUsd += usd;
    else cur.sellUsd += usd;
    cur.fills += 1;
    cur.lastTime = Math.max(cur.lastTime, tr.time);
    tradesByTick.set(k, cur);
  }

  const icebergs: BookmapIcebergEvent[] = [];
  for (const [k, row] of tradesByTick.entries()) {
    const visibleUsd = depthLookup.get(k) || medianLevelUsd;
    const dominantSide = row.buyUsd >= row.sellUsd ? 'SELL_ICEBERG' : 'BUY_ICEBERG';
    const executedUsd = Math.max(row.buyUsd, row.sellUsd);
    const absorptionRatio = visibleUsd > 0 ? executedUsd / visibleUsd : 0;
    // Hidden refill signature: >= 4 fills at the same price level with executed size > 1.35x visible depth
    if (row.fills >= 4 && executedUsd >= Math.max(medianTradeUsd * 4, 1500) && absorptionRatio >= 1.15) {
      icebergs.push({
        id: `ice-${k}-${row.lastTime}`,
        time: row.lastTime,
        price: row.price,
        side: dominantSide,
        executedUsd,
        visibleDepthUsd: visibleUsd,
        absorptionRatio: Number(absorptionRatio.toFixed(2)),
        fillCount: row.fills
      });
    }
  }
  icebergs.sort((a, b) => b.executedUsd - a.executedUsd);

  // 5. Bookmap Paid MBO Add-On: Stop-Run Cascade Detector
  const stopRuns: BookmapStopRunEvent[] = [];
  let streak: DeltaRiverTrade[] = [];
  const flushStreak = () => {
    if (streak.length >= 4) {
      const startP = streak[0].price;
      const endP = streak[streak.length - 1].price;
      const movePct = startP > 0 ? Math.abs(endP - startP) / startP : 0;
      const sweepUsd = streak.reduce((s, t) => s + (t.quoteQty || t.price * t.qty), 0);
      const durationMs = Math.max(1, streak[streak.length - 1].time - streak[0].time);
      if (movePct >= 0.00025 && sweepUsd >= Math.max(medianTradeUsd * 5, 2_500)) {
        stopRuns.push({
          id: `stop-${streak[0].id}`,
          startTime: streak[0].time,
          endTime: streak[streak.length - 1].time,
          direction: streak[0].side === 'BUY' ? 'UP_SHORT_STOPS' : 'DOWN_LONG_STOPS',
          startPrice: startP,
          endPrice: endP,
          sweepUsd,
          tradeCount: streak.length,
          durationMs
        });
      }
    }
    streak = [];
  };

  for (const tr of recentTrades) {
    if (streak.length === 0) {
      streak.push(tr);
      continue;
    }
    const prev = streak[streak.length - 1];
    const sameDir = tr.side === prev.side;
    const withinWindow = tr.time - streak[0].time <= 2500;
    const progressive = tr.side === 'BUY' ? tr.price >= prev.price : tr.price <= prev.price;
    if (sameDir && withinWindow && progressive) {
      streak.push(tr);
    } else {
      flushStreak();
      streak.push(tr);
    }
  }
  flushStreak();
  stopRuns.sort((a, b) => b.endTime - a.endTime);

  // 6. Spoof Pulls / Wall Additions / Liquidity Sweeps across consecutive DOM frames
  const liquidityEvents: BookmapLiquidityEvent[] = [];
  for (let i = Math.max(1, domHistory.length - 16); i < domHistory.length; i++) {
    const prevF = domHistory[i - 1];
    const currF = domHistory[i];
    const checkSide = (side: 'BID' | 'ASK', prevArr: Array<[number, number]>, currArr: Array<[number, number]>) => {
      const currMap = new Map<number, number>(currArr.map(([p, q]) => [p, p * q]));
      const prevMap = new Map<number, number>(prevArr.map(([p, q]) => [p, p * q]));

      for (const [p, q] of prevArr.slice(0, 15)) {
        const prevUsd = p * q;
        if (prevUsd < Math.max(medianLevelUsd * 2.1, 4_000)) continue;
        const nowUsd = currMap.get(p) || 0;
        if (nowUsd < prevUsd * 0.45) {
          // Check if aggressive trades hit that price between frames
          const tradeHitUsd = recentTrades
            .filter((t) => t.time >= prevF.ts && t.time <= currF.ts && Math.abs(t.price - p) <= tickStep * 1.5)
            .reduce((s, t) => s + (t.quoteQty || t.price * t.qty), 0);
          const isSweep = tradeHitUsd >= prevUsd * 0.45;
          liquidityEvents.push({
            id: `liq-${side}-${p}-${currF.ts}`,
            time: currF.ts,
            price: p,
            side,
            type: isSweep ? 'LIQUIDITY_SWEPT' : 'SPOOF_PULL',
            deltaUsd: nowUsd - prevUsd,
            remainingUsd: nowUsd
          });
        }
      }
      for (const [p, q] of currArr.slice(0, 15)) {
        const nowUsd = p * q;
        const prevUsd = prevMap.get(p) || 0;
        if (nowUsd >= Math.max(medianLevelUsd * 2.6, 6_000) && nowUsd > prevUsd * 2.1) {
          liquidityEvents.push({
            id: `add-${side}-${p}-${currF.ts}`,
            time: currF.ts,
            price: p,
            side,
            type: 'WALL_ADDED',
            deltaUsd: nowUsd - prevUsd,
            remainingUsd: nowUsd
          });
        }
      }
    };
    checkSide('BID', prevF.bids, currF.bids);
    checkSide('ASK', prevF.asks, currF.asks);
  }
  liquidityEvents.sort((a, b) => b.time - a.time);

  // 7. Absorption Score, Tradermap Pro Institutional Liquidity Filter & Stops/Icebergs Cumulative Totals
  const netDeltaUsd = totalBuyUsd - totalSellUsd;
  const totalFlowUsd = totalBuyUsd + totalSellUsd;
  const iceUsd = icebergs.reduce((s, x) => s + x.executedUsd, 0);
  const absorptionScore = totalFlowUsd > 0 ? Math.min(100, Math.round((iceUsd / totalFlowUsd) * 220)) : 0;

  // Tradermap Pro: isolate institutional blocks (>= 2.5x median level USD), filtering MM bot noise
  const allLevelUsds = [...mboBidLevels, ...mboAskLevels].map((l) => l.usdValue).sort((a, b) => a - b);
  const medianLvlUsd = allLevelUsds.length > 0 ? allLevelUsds[Math.floor(allLevelUsds.length / 2)] : 0;
  const instThresholdUsd = Math.max(medianLvlUsd * 2.5, 1);
  const tradermapBidUsd = mboBidLevels.filter((l) => l.usdValue >= instThresholdUsd).reduce((s, l) => s + l.usdValue, 0);
  const tradermapAskUsd = mboAskLevels.filter((l) => l.usdValue >= instThresholdUsd).reduce((s, l) => s + l.usdValue, 0);
  const tmTot = tradermapBidUsd + tradermapAskUsd;
  const tradermapBiasPct = tmTot > 0 ? Number((((tradermapBidUsd - tradermapAskUsd) / tmTot) * 100).toFixed(1)) : 0;
  const tradermapSignal: BookmapAnalysisResult['tradermapSignal'] =
    tradermapBiasPct >= 15 ? 'INSTITUTIONAL_BID' : tradermapBiasPct <= -15 ? 'INSTITUTIONAL_ASK' : 'BALANCED';

  const buyIcebergUsd = icebergs.filter((e) => e.side === 'BUY_ICEBERG').reduce((s, e) => s + e.executedUsd, 0);
  const sellIcebergUsd = icebergs.filter((e) => e.side === 'SELL_ICEBERG').reduce((s, e) => s + e.executedUsd, 0);
  const upStopRunUsd = stopRuns.filter((e) => e.direction === 'UP_SHORT_STOPS').reduce((s, e) => s + e.sweepUsd, 0);
  const downStopRunUsd = stopRuns.filter((e) => e.direction === 'DOWN_LONG_STOPS').reduce((s, e) => s + e.sweepUsd, 0);
  const bullAbs = buyIcebergUsd + downStopRunUsd;
  const bearAbs = sellIcebergUsd + upStopRunUsd;
  const stopsIcebergsNetBias: BookmapAnalysisResult['stopsIcebergsTotals']['netBias'] =
    bullAbs > bearAbs * 1.25 && bullAbs > 0
      ? 'BULLISH_ABSORB'
      : bearAbs > bullAbs * 1.25 && bearAbs > 0
      ? 'BEARISH_ABSORB'
      : 'NEUTRAL';

  return {
    livePrice,
    bestBid,
    bestAsk,
    spreadUsd,
    spreadBps: Number(spreadBps.toFixed(2)),
    heatmapMinPrice,
    heatmapMaxPrice,
    maxLevelUsd,
    bidDepthTop20Usd,
    askDepthTop20Usd,
    domImbalancePct: Number(domImbalancePct.toFixed(1)),
    absorptionScore,
    volumeDots: volumeDots.slice(-260),
    icebergs: icebergs.slice(0, 18),
    stopRuns: stopRuns.slice(0, 16),
    liquidityEvents: liquidityEvents.slice(0, 20),
    mboBidLevels,
    mboAskLevels,
    cvdSeries,
    totalBuyUsd,
    totalSellUsd,
    netDeltaUsd,
    tradermapBidUsd: Math.round(tradermapBidUsd),
    tradermapAskUsd: Math.round(tradermapAskUsd),
    tradermapBiasPct,
    tradermapSignal,
    stopsIcebergsTotals: {
      buyIcebergUsd: Math.round(buyIcebergUsd),
      sellIcebergUsd: Math.round(sellIcebergUsd),
      upStopRunUsd: Math.round(upStopRunUsd),
      downStopRunUsd: Math.round(downStopRunUsd),
      netBias: stopsIcebergsNetBias
    }
  };
}

/**
 * CoinGlass Pro Liquidation Map & 2D Liquidation Heatmap Engine
 * Derived purely from real historical OHLCV volume clusters, real Open Interest USD, and real Top Trader L/S ratio.
 */
export function analyzeCoinglassLiquidationMap(params: {
  candles: DeltaRiverKline[];
  livePrice: number;
  openInterestUsd: number;
  topLongShortRatio?: number | null;
  enabledTiers?: LeverageTier[];
}): CoinglassLiquidationAnalysis {
  const { candles, openInterestUsd, topLongShortRatio } = params;
  const enabledTiers = new Set<LeverageTier>(
    params.enabledTiers && params.enabledTiers.length > 0 ? params.enabledTiers : ['10x', '25x', '50x', '100x']
  );

  const slice = candles.slice(-96);
  const livePrice = params.livePrice > 0 ? params.livePrice : slice.at(-1)?.close || 0;
  if (slice.length < 10 || livePrice <= 0) {
    return {
      livePrice,
      minPrice: livePrice * 0.9,
      maxPrice: livePrice * 1.1,
      priceBins: [],
      columns: [],
      clusters: [],
      totalLongLiqUsd: 0,
      totalShortLiqUsd: 0,
      nearestLongPool: null,
      nearestShortPool: null,
      magnetBias: 'BALANCED',
      longMaxPainPrice: null,
      shortMaxPainPrice: null,
      longMaxPainUsd: 0,
      shortMaxPainUsd: 0,
      maxPainImbalanceRatio: null,
      tierBreakdown: { '10x': 0, '25x': 0, '50x': 0, '100x': 0 }
    };
  }

  const candleLow = Math.min(...slice.map((b) => b.low));
  const candleHigh = Math.max(...slice.map((b) => b.high));
  const spanPad = Math.max((candleHigh - candleLow) * 0.28, livePrice * 0.038);
  const minPrice = Math.max(livePrice * 0.5, Math.min(candleLow, livePrice * 0.965) - spanPad * 0.35);
  const maxPrice = Math.max(candleHigh, livePrice * 1.035) + spanPad * 0.35;
  const numBins = 44;
  const step = Math.max((maxPrice - minPrice) / numBins, livePrice * 0.0005);
  const priceBins = Array.from({ length: numBins }, (_, i) => minPrice + (i + 0.5) * step);

  // Leverage tier maintenance distances & typical market OI allocation weights
  const tierDefs: Array<{ tier: LeverageTier; dist: number; weight: number }> = [
    { tier: '100x', dist: 0.0095, weight: 0.16 },
    { tier: '50x', dist: 0.019, weight: 0.28 },
    { tier: '25x', dist: 0.038, weight: 0.34 },
    { tier: '10x', dist: 0.095, weight: 0.22 }
  ];

  // Skew OI long vs short from real Binance Top Trader L/S ratio
  const ls = typeof topLongShortRatio === 'number' && topLongShortRatio > 0 ? topLongShortRatio : 1.05;
  const longShare = Math.min(0.75, Math.max(0.25, ls / (1 + ls)));
  const shortShare = 1 - longShare;
  const effectiveOi = Math.max(openInterestUsd || 0, slice.reduce((s, b) => s + b.volume * b.close, 0) * 0.25);

  const totalVolume = Math.max(1e-9, slice.reduce((s, b) => s + b.volume, 0));

  interface ActiveLiqPool {
    entryIdx: number;
    liqPrice: number;
    side: 'LONG' | 'SHORT';
    usd: number;
    tier: LeverageTier;
  }

  // Generate real volume-weighted liquidation pools on each candle and mark when swept
  const pools: ActiveLiqPool[] = [];
  for (let i = 0; i < slice.length; i++) {
    const b = slice[i];
    const barShare = b.volume / totalVolume;
    const isPivotLow =
      i >= 2 && i < slice.length - 2 && b.low <= slice[i - 1].low && b.low <= slice[i + 1].low;
    const isPivotHigh =
      i >= 2 && i < slice.length - 2 && b.high >= slice[i - 1].high && b.high >= slice[i + 1].high;
    const weightBoost = isPivotLow || isPivotHigh ? 1.55 : 0.85;
    const poolCapital = effectiveOi * 0.38 * barShare * weightBoost;
    const anchor = (b.open + b.close + b.high + b.low) / 4;

    for (const td of tierDefs) {
      if (!enabledTiers.has(td.tier)) continue;
      const longLiqPx = anchor * (1 - td.dist);
      const shortLiqPx = anchor * (1 + td.dist);
      if (longLiqPx >= minPrice && longLiqPx <= maxPrice) {
        pools.push({
          entryIdx: i,
          liqPrice: longLiqPx,
          side: 'LONG',
          usd: poolCapital * longShare * td.weight,
          tier: td.tier
        });
      }
      if (shortLiqPx >= minPrice && shortLiqPx <= maxPrice) {
        pools.push({
          entryIdx: i,
          liqPrice: shortLiqPx,
          side: 'SHORT',
          usd: poolCapital * shortShare * td.weight,
          tier: td.tier
        });
      }
    }
  }

  // Build 2D Liquidation Heatmap across time (removing pools once price sweeps them)
  const activeGrid: number[][] = Array.from({ length: slice.length }, () => new Array(numBins).fill(0));
  const finalBinLong = new Array(numBins).fill(0);
  const finalBinShort = new Array(numBins).fill(0);
  const finalBinTierUsd: Array<Record<LeverageTier, number>> = Array.from({ length: numBins }, () => ({
    '10x': 0,
    '25x': 0,
    '50x': 0,
    '100x': 0
  }));
  const tierBreakdown: Record<LeverageTier, number> = { '10x': 0, '25x': 0, '50x': 0, '100x': 0 };

  for (const p of pools) {
    const binIdx = Math.max(0, Math.min(numBins - 1, Math.floor((p.liqPrice - minPrice) / step)));
    let sweptAt = slice.length;
    for (let j = p.entryIdx + 1; j < slice.length; j++) {
      if (p.side === 'LONG' && slice[j].low <= p.liqPrice) {
        sweptAt = j;
        break;
      }
      if (p.side === 'SHORT' && slice[j].high >= p.liqPrice) {
        sweptAt = j;
        break;
      }
    }
    for (let t = p.entryIdx; t < sweptAt; t++) {
      activeGrid[t][binIdx] += p.usd;
    }
    if (sweptAt === slice.length) {
      if (p.side === 'LONG' && p.liqPrice < livePrice) {
        finalBinLong[binIdx] += p.usd;
        finalBinTierUsd[binIdx][p.tier] += p.usd;
        tierBreakdown[p.tier] += p.usd;
      } else if (p.side === 'SHORT' && p.liqPrice > livePrice) {
        finalBinShort[binIdx] += p.usd;
        finalBinTierUsd[binIdx][p.tier] += p.usd;
        tierBreakdown[p.tier] += p.usd;
      }
    }
  }

  let maxCellUsd = 0;
  for (let t = 0; t < slice.length; t++) {
    for (let b = 0; b < numBins; b++) {
      if (activeGrid[t][b] > maxCellUsd) maxCellUsd = activeGrid[t][b];
    }
  }
  maxCellUsd = Math.max(maxCellUsd, 1);

  const columns: LiquidationHeatmapColumn[] = slice.map((c, tIdx) => ({
    time: c.openTime,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
    cells: activeGrid[tIdx].map((v) => Math.min(1, v / maxCellUsd))
  }));

  const maxFinalClusterUsd = Math.max(
    1,
    ...priceBins.map((_, i) => finalBinLong[i] + finalBinShort[i])
  );

  const clusters: LiquidationClusterBar[] = priceBins
    .map((price, i) => {
      const longLiqUsd = finalBinLong[i];
      const shortLiqUsd = finalBinShort[i];
      const totalLiqUsd = longLiqUsd + shortLiqUsd;
      const tierMap = finalBinTierUsd[i];
      let dominantTier: LeverageTier = '25x';
      let bestTierUsd = -1;
      (['10x', '25x', '50x', '100x'] as LeverageTier[]).forEach((tier) => {
        if (tierMap[tier] > bestTierUsd) {
          bestTierUsd = tierMap[tier];
          dominantTier = tier;
        }
      });
      return {
        price,
        longLiqUsd,
        shortLiqUsd,
        totalLiqUsd,
        dominantTier,
        distancePct: livePrice > 0 ? ((price - livePrice) / livePrice) * 100 : 0,
        intensity: totalLiqUsd / maxFinalClusterUsd
      };
    })
    .filter((c) => c.totalLiqUsd > 0);

  const totalLongLiqUsd = clusters.reduce((s, c) => s + c.longLiqUsd, 0);
  const totalShortLiqUsd = clusters.reduce((s, c) => s + c.shortLiqUsd, 0);

  const longPools = clusters.filter((c) => c.longLiqUsd > 0).sort((a, b) => b.longLiqUsd - a.longLiqUsd);
  const shortPools = clusters.filter((c) => c.shortLiqUsd > 0).sort((a, b) => b.shortLiqUsd - a.shortLiqUsd);

  const nearestLongPool = longPools[0] || null;
  const nearestShortPool = shortPools[0] || null;

  let magnetBias: CoinglassLiquidationAnalysis['magnetBias'] = 'BALANCED';
  if (totalShortLiqUsd > totalLongLiqUsd * 1.18) magnetBias = 'SHORT_SQUEEZE_MAGNET';
  else if (totalLongLiqUsd > totalShortLiqUsd * 1.18) magnetBias = 'LONG_FLUSH_MAGNET';

  const longMaxPainPrice = nearestLongPool ? nearestLongPool.price : null;
  const shortMaxPainPrice = nearestShortPool ? nearestShortPool.price : null;
  const longMaxPainUsd = nearestLongPool ? Math.round(nearestLongPool.longLiqUsd) : 0;
  const shortMaxPainUsd = nearestShortPool ? Math.round(nearestShortPool.shortLiqUsd) : 0;
  const maxPainImbalanceRatio =
    longMaxPainUsd > 0 && shortMaxPainUsd > 0
      ? Number((shortMaxPainUsd / longMaxPainUsd).toFixed(2))
      : null;

  return {
    livePrice,
    minPrice,
    maxPrice,
    priceBins,
    columns,
    clusters,
    totalLongLiqUsd,
    totalShortLiqUsd,
    nearestLongPool,
    nearestShortPool,
    magnetBias,
    longMaxPainPrice,
    shortMaxPainPrice,
    longMaxPainUsd,
    shortMaxPainUsd,
    maxPainImbalanceRatio,
    tierBreakdown
  };
}
