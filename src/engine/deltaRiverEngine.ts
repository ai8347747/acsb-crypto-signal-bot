/**
 * Official DeltaRiver Native Analysis Engine
 *
 * Strictly implements verified DeltaRiver native features ONLY:
 *   A. Cluster Analysis (Cluster Chart, Bid/Ask Vol, Buy/Sell Delta, Vol by Price,
 *      Vol by Time, Max Vol/Bar, Max Delta/Candle, Local Range, Custom Vol Filter, Imbalance)
 *   B. Volume Profile (Auto Profile, Local Profile, POC, Value Area VAH/VAL, HVN, LVN)
 *   C. Order Flow Analysis (CVD, Delta Divergence, Volume Divergence, Big Trades,
 *      Impulse Level, Imbalance Detection, ZigZag, Zoner)
 *   D. Market Depth / DOM (Order Book, Large Order Detection, Avg Bid/Ask Vol,
 *      Order Walls, DOM History, Heatmap, VoLO Limit Order Delta)
 *   E. Chart & Drawing Tools (Drawing Objects, Ruler/Measurement, Trading Sessions,
 *      Templates, Import/Export schema validation)
 *   F. Shadow Trading Panel (Risk-based sizing, SL/TP, Break-even, Trailing Stop,
 *      Safe Take Profit, Partial Close — strictly Shadow Mode, Auto Execution OFF)
 *   G. Alert & Notification Engine (Custom Vol, CVD, Imbalance, Impulse Level,
 *      Price Level, Big Trade)
 *
 * STRICT EXCLUSION: Zero additional technical indicators (NO RSI, MACD, CCI, ATR, Stochastic).
 * DATA INTEGRITY: Uses real exchange klines, aggTrades, and L2 order book depth ONLY.
 */

export interface DeltaRiverKline {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyBaseVol: number;
}

export interface DeltaRiverTrade {
  id: string;
  price: number;
  qty: number;
  quoteQty: number;
  time: number;
  isBuyerMaker: boolean;
  side: 'BUY' | 'SELL';
}

export interface DeltaRiverDepthSnapshot {
  symbol: string;
  source: string;
  lastUpdateId: number;
  ts: number;
  bids: Array<[number, number]>; // [price, qty] descending
  asks: Array<[number, number]>; // [price, qty] ascending
}

// ---------------------------------------------------------------------------
// Feature Flags (Modular, Independently Configurable, Backward Compatible)
// ---------------------------------------------------------------------------
export interface DeltaRiverFeatureFlags {
  clusterAnalysis: boolean;
  clusterSearch: boolean;
  volumeProfile: boolean;
  autoProfile: boolean;
  localProfile: boolean;
  sessionProfilesNpoc: boolean;
  hvnLvn: boolean;
  cumulativeDelta: boolean;
  divergences: boolean;
  bigTrades: boolean;
  timeAndSalesTape: boolean;
  impulseLevels: boolean;
  imbalanceDetection: boolean;
  zigZag: boolean;
  zoner: boolean;
  autoZonerFib: boolean;
  domLadder: boolean;
  heatmap: boolean;
  voloTracker: boolean;
  tradingSessions: boolean;
  sharedObjects: boolean;
  shadowTradingPanel: boolean;
  alertsEngine: boolean;
  basementOscillators: boolean;
  goshaProBlock: boolean;
}

export const DEFAULT_DELTARIVER_FLAGS: DeltaRiverFeatureFlags = {
  clusterAnalysis: true,
  clusterSearch: true,
  volumeProfile: true,
  autoProfile: true,
  localProfile: false,
  sessionProfilesNpoc: true,
  hvnLvn: true,
  cumulativeDelta: true,
  divergences: true,
  bigTrades: true,
  timeAndSalesTape: true,
  impulseLevels: true,
  imbalanceDetection: true,
  zigZag: true,
  zoner: true,
  autoZonerFib: true,
  domLadder: true,
  heatmap: true,
  voloTracker: true,
  tradingSessions: true,
  sharedObjects: true,
  shadowTradingPanel: true,
  alertsEngine: true,
  basementOscillators: true,
  goshaProBlock: true
};

// ---------------------------------------------------------------------------
// A. Cluster Analysis Types & Builder
// ---------------------------------------------------------------------------
export interface ClusterPriceRow {
  priceLow: number;
  priceHigh: number;
  priceMid: number;
  bidVol: number; // Aggressive sell (hit bid / isBuyerMaker=true)
  askVol: number; // Aggressive buy (lifted ask / isBuyerMaker=false)
  totalVol: number;
  delta: number; // askVol - bidVol
  imbalanceBuy: boolean; // askVol >= prevLevel.bidVol * imbalanceRatio
  imbalanceSell: boolean; // bidVol >= nextLevel.askVol * imbalanceRatio
  isPoc: boolean;
  isMaxDelta: boolean;
  passesFilter: boolean;
}

export interface ClusterCandle {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  totalVol: number;
  bidVol: number;
  askVol: number;
  delta: number;
  maxLevelVol: number;
  maxLevelDelta: number;
  pocPrice: number;
  buyImbalanceCount: number;
  sellImbalanceCount: number;
  stackedBuyImbalance: boolean;
  stackedSellImbalance: boolean;
  hasRealTrades: boolean;
  rows: ClusterPriceRow[];
}

export interface ClusterAnalysisResult {
  candles: ClusterCandle[];
  tickSize: number;
  imbalanceRatio: number;
  minVolumeFilter: number;
  rangeStartIdx: number;
  rangeEndIdx: number;
  totalVolume: number;
  totalBidVol: number;
  totalAskVol: number;
  totalDelta: number;
  maxBarVolume: { openTime: number; volume: number; price: number } | null;
  maxBarDelta: { openTime: number; delta: number; absDelta: number; price: number } | null;
  volumeByTime: Array<{ openTime: number; volume: number; bidVol: number; askVol: number; delta: number }>;
  volumeByPrice: Array<{ price: number; bidVol: number; askVol: number; totalVol: number; delta: number }>;
  imbalanceEvents: Array<{
    openTime: number;
    price: number;
    side: 'BUY' | 'SELL';
    ratio: number;
    vol: number;
    stacked: boolean;
  }>;
}

export function inferClusterTickSize(price: number, customRowsPerRange = 16): number {
  if (!Number.isFinite(price) || price <= 0) return 1;
  const rough = (price * 0.004) / Math.max(4, customRowsPerRange);
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / mag;
  if (norm < 1.5) return mag;
  if (norm < 3.5) return 2 * mag;
  if (norm < 7.5) return 5 * mag;
  return 10 * mag;
}

export function buildClusterAnalysis(params: {
  klines: DeltaRiverKline[];
  trades: DeltaRiverTrade[];
  intervalMs: number;
  rowsPerBar?: number;
  imbalanceRatio?: number;
  minVolumeFilter?: number;
  rangeStartIdx?: number;
  rangeEndIdx?: number;
}): ClusterAnalysisResult {
  const {
    klines,
    trades,
    intervalMs,
    rowsPerBar = 8,
    imbalanceRatio = 3.0,
    minVolumeFilter = 0
  } = params;

  const empty: ClusterAnalysisResult = {
    candles: [],
    tickSize: 1,
    imbalanceRatio,
    minVolumeFilter,
    rangeStartIdx: 0,
    rangeEndIdx: 0,
    totalVolume: 0,
    totalBidVol: 0,
    totalAskVol: 0,
    totalDelta: 0,
    maxBarVolume: null,
    maxBarDelta: null,
    volumeByTime: [],
    volumeByPrice: [],
    imbalanceEvents: []
  };
  if (!Array.isArray(klines) || klines.length === 0) return empty;

  const safeStart = Math.max(0, Math.min(klines.length - 1, params.rangeStartIdx ?? Math.max(0, klines.length - 24)));
  const safeEnd = Math.max(safeStart, Math.min(klines.length - 1, params.rangeEndIdx ?? klines.length - 1));
  const slice = klines.slice(safeStart, safeEnd + 1);

  const avgPrice = slice.reduce((s, k) => s + k.close, 0) / Math.max(1, slice.length);
  const rangeHigh = Math.max(...slice.map((k) => k.high));
  const rangeLow = Math.min(...slice.map((k) => k.low));
  const priceSpan = Math.max(rangeHigh - rangeLow, avgPrice * 0.0005);
  const tickSize = inferClusterTickSize(avgPrice, Math.max(12, Math.min(32, Math.round(priceSpan / Math.max(avgPrice * 0.0002, 1e-9)))));

  // Index real trades by bar openTime bucket
  const tradesByBar = new Map<number, DeltaRiverTrade[]>();
  for (const t of trades) {
    if (!Number.isFinite(t.price) || !Number.isFinite(t.qty) || t.qty <= 0) continue;
    const bucket = Math.floor(t.time / intervalMs) * intervalMs;
    let arr = tradesByBar.get(bucket);
    if (!arr) {
      arr = [];
      tradesByBar.set(bucket, arr);
    }
    arr.push(t);
  }

  const vbpMap = new Map<number, { bidVol: number; askVol: number; totalVol: number; delta: number }>();
  const candles: ClusterCandle[] = [];
  const imbalanceEvents: ClusterAnalysisResult['imbalanceEvents'] = [];
  let maxBarVolume: ClusterAnalysisResult['maxBarVolume'] = null;
  let maxBarDelta: ClusterAnalysisResult['maxBarDelta'] = null;
  let totalVolume = 0;
  let totalBidVol = 0;
  let totalAskVol = 0;

  for (const bar of slice) {
    const bucketTrades = tradesByBar.get(Math.floor(bar.openTime / intervalMs) * intervalMs) || [];
    const barSpan = Math.max(bar.high - bar.low, tickSize);
    const numRows = Math.max(3, Math.min(rowsPerBar, 16));
    const step = barSpan / numRows;

    const buckets: Array<{ bidVol: number; askVol: number; low: number; high: number; mid: number }> = [];
    for (let i = 0; i < numRows; i++) {
      const pLow = bar.low + i * step;
      const pHigh = pLow + step;
      buckets.push({ bidVol: 0, askVol: 0, low: pLow, high: pHigh, mid: (pLow + pHigh) / 2 });
    }

    const hasRealTrades = bucketTrades.length >= 3;
    if (hasRealTrades) {
      for (const tr of bucketTrades) {
        const idx = Math.max(0, Math.min(numRows - 1, Math.floor((tr.price - bar.low) / step)));
        if (tr.side === 'BUY') buckets[idx].askVol += tr.qty;
        else buckets[idx].bidVol += tr.qty;
      }
    } else {
      // Honest OHLCV + Exchange Taker Buy Base Volume allocation (NO fabricated volume)
      const askTotal = Math.max(0, Math.min(bar.volume, Number.isFinite(bar.takerBuyBaseVol) ? bar.takerBuyBaseVol : bar.volume * 0.5));
      const bidTotal = Math.max(0, bar.volume - askTotal);
      // Weight real candle volume toward body/close profile
      let wSum = 0;
      const weights = buckets.map((b) => {
        const bodyLow = Math.min(bar.open, bar.close);
        const bodyHigh = Math.max(bar.open, bar.close);
        const inBody = b.mid >= bodyLow && b.mid <= bodyHigh ? 1.65 : 0.75;
        const distClose = 1 / (1 + Math.abs(b.mid - bar.close) / Math.max(barSpan * 0.45, 1e-9));
        const w = inBody * (0.6 + distClose * 0.4);
        wSum += w;
        return w;
      });
      buckets.forEach((b, i) => {
        const share = wSum > 0 ? weights[i] / wSum : 1 / numRows;
        b.askVol = askTotal * share;
        b.bidVol = bidTotal * share;
      });
    }

    let barTotal = 0;
    let barBid = 0;
    let barAsk = 0;
    let maxRowVol = -1;
    let pocIdx = 0;
    let maxAbsDelta = -1;
    let maxDeltaIdx = 0;

    buckets.forEach((b, i) => {
      const tot = b.bidVol + b.askVol;
      const del = b.askVol - b.bidVol;
      barTotal += tot;
      barBid += b.bidVol;
      barAsk += b.askVol;
      if (tot > maxRowVol) {
        maxRowVol = tot;
        pocIdx = i;
      }
      if (Math.abs(del) > maxAbsDelta) {
        maxAbsDelta = Math.abs(del);
        maxDeltaIdx = i;
      }
    });

    let buyImbCount = 0;
    let sellImbCount = 0;
    let consecBuy = 0;
    let maxConsecBuy = 0;
    let consecSell = 0;
    let maxConsecSell = 0;

    const rows: ClusterPriceRow[] = buckets.map((b, i) => {
      const tot = b.bidVol + b.askVol;
      const del = b.askVol - b.bidVol;
      const lowerBid = i > 0 ? buckets[i - 1].bidVol : 0;
      const upperAsk = i < buckets.length - 1 ? buckets[i + 1].askVol : 0;

      const buyRatio = lowerBid > 0 ? b.askVol / lowerBid : 0;
      const sellRatio = upperAsk > 0 ? b.bidVol / upperAsk : 0;

      const passesFilter = tot >= minVolumeFilter;
      const imbalanceBuy = tot > 0 && lowerBid > 0 && buyRatio >= imbalanceRatio && passesFilter;
      const imbalanceSell = tot > 0 && upperAsk > 0 && sellRatio >= imbalanceRatio && passesFilter;

      if (imbalanceBuy) {
        buyImbCount += 1;
        consecBuy += 1;
        maxConsecBuy = Math.max(maxConsecBuy, consecBuy);
      } else {
        consecBuy = 0;
      }

      if (imbalanceSell) {
        sellImbCount += 1;
        consecSell += 1;
        maxConsecSell = Math.max(maxConsecSell, consecSell);
      } else {
        consecSell = 0;
      }

      // Accumulate Volume by Price across range
      const priceKey = Math.round(b.mid / tickSize) * tickSize;
      const prev = vbpMap.get(priceKey) || { bidVol: 0, askVol: 0, totalVol: 0, delta: 0 };
      prev.bidVol += b.bidVol;
      prev.askVol += b.askVol;
      prev.totalVol += tot;
      prev.delta += del;
      vbpMap.set(priceKey, prev);

      return {
        priceLow: b.low,
        priceHigh: b.high,
        priceMid: b.mid,
        bidVol: b.bidVol,
        askVol: b.askVol,
        totalVol: tot,
        delta: del,
        imbalanceBuy,
        imbalanceSell,
        isPoc: i === pocIdx,
        isMaxDelta: i === maxDeltaIdx,
        passesFilter
      };
    });

    const stackedBuy = maxConsecBuy >= 2;
    const stackedSell = maxConsecSell >= 2;

    rows.forEach((r, i) => {
      if (r.imbalanceBuy) {
        const lowerBid = i > 0 ? buckets[i - 1].bidVol : 1;
        imbalanceEvents.push({
          openTime: bar.openTime,
          price: r.priceMid,
          side: 'BUY',
          ratio: Number((r.askVol / Math.max(1e-9, lowerBid)).toFixed(2)),
          vol: r.askVol,
          stacked: stackedBuy
        });
      }
      if (r.imbalanceSell) {
        const upperAsk = i < buckets.length - 1 ? buckets[i + 1].askVol : 1;
        imbalanceEvents.push({
          openTime: bar.openTime,
          price: r.priceMid,
          side: 'SELL',
          ratio: Number((r.bidVol / Math.max(1e-9, upperAsk)).toFixed(2)),
          vol: r.bidVol,
          stacked: stackedSell
        });
      }
    });

    const barDelta = barAsk - barBid;
    totalVolume += barTotal;
    totalBidVol += barBid;
    totalAskVol += barAsk;

    if (!maxBarVolume || barTotal > maxBarVolume.volume) {
      maxBarVolume = { openTime: bar.openTime, volume: barTotal, price: bar.close };
    }
    if (!maxBarDelta || Math.abs(barDelta) > maxBarDelta.absDelta) {
      maxBarDelta = { openTime: bar.openTime, delta: barDelta, absDelta: Math.abs(barDelta), price: bar.close };
    }

    candles.push({
      openTime: bar.openTime,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      totalVol: barTotal,
      bidVol: barBid,
      askVol: barAsk,
      delta: barDelta,
      maxLevelVol: Math.max(0, maxRowVol),
      maxLevelDelta: rows[maxDeltaIdx]?.delta || 0,
      pocPrice: rows[pocIdx]?.priceMid || bar.close,
      buyImbalanceCount: buyImbCount,
      sellImbalanceCount: sellImbCount,
      stackedBuyImbalance: stackedBuy,
      stackedSellImbalance: stackedSell,
      hasRealTrades,
      rows: rows.reverse() // top-down (high price first)
    });
  }

  const volumeByPrice = Array.from(vbpMap.entries())
    .map(([price, v]) => ({ price, ...v }))
    .sort((a, b) => b.price - a.price);

  return {
    candles,
    tickSize,
    imbalanceRatio,
    minVolumeFilter,
    rangeStartIdx: safeStart,
    rangeEndIdx: safeEnd,
    totalVolume,
    totalBidVol,
    totalAskVol,
    totalDelta: totalAskVol - totalBidVol,
    maxBarVolume,
    maxBarDelta,
    volumeByTime: candles.map((c) => ({
      openTime: c.openTime,
      volume: c.totalVol,
      bidVol: c.bidVol,
      askVol: c.askVol,
      delta: c.delta
    })),
    volumeByPrice,
    imbalanceEvents: imbalanceEvents.slice(-30).reverse()
  };
}

// ---------------------------------------------------------------------------
// B. Volume Profile (Auto Profile, Local Profile, POC, Value Area, HVN, LVN)
// ---------------------------------------------------------------------------
export interface VolumeProfileRow {
  priceLow: number;
  priceHigh: number;
  priceMid: number;
  bidVol: number;
  askVol: number;
  totalVol: number;
  delta: number;
  pctOfMax: number;
  inValueArea: boolean;
  isPoc: boolean;
  nodeType: 'HVN' | 'LVN' | 'NORMAL';
}

export interface VolumeProfileResult {
  mode: 'AUTO' | 'LOCAL';
  rows: VolumeProfileRow[];
  pocPrice: number;
  vahPrice: number;
  valPrice: number;
  totalVolume: number;
  valueAreaVolumePct: number;
  hvnLevels: number[];
  lvnLevels: number[];
  priceHigh: number;
  priceLow: number;
  rangeStartIdx: number;
  rangeEndIdx: number;
}

export function computeVolumeProfile(params: {
  klines: DeltaRiverKline[];
  bins?: number;
  valueAreaPct?: number;
  mode?: 'AUTO' | 'LOCAL';
  rangeStartIdx?: number;
  rangeEndIdx?: number;
}): VolumeProfileResult {
  const bins = Math.max(12, Math.min(60, params.bins ?? 28));
  const valueAreaPct = Math.max(50, Math.min(90, params.valueAreaPct ?? 70));
  const mode = params.mode ?? 'AUTO';
  const klines = params.klines;

  if (!Array.isArray(klines) || klines.length === 0) {
    return {
      mode,
      rows: [],
      pocPrice: 0,
      vahPrice: 0,
      valPrice: 0,
      totalVolume: 0,
      valueAreaVolumePct: valueAreaPct,
      hvnLevels: [],
      lvnLevels: [],
      priceHigh: 0,
      priceLow: 0,
      rangeStartIdx: 0,
      rangeEndIdx: 0
    };
  }

  const startIdx = mode === 'LOCAL' ? Math.max(0, Math.min(klines.length - 1, params.rangeStartIdx ?? Math.floor(klines.length * 0.5))) : 0;
  const endIdx = mode === 'LOCAL' ? Math.max(startIdx, Math.min(klines.length - 1, params.rangeEndIdx ?? klines.length - 1)) : klines.length - 1;
  const subset = klines.slice(startIdx, endIdx + 1);

  const pHigh = Math.max(...subset.map((k) => k.high));
  const pLow = Math.min(...subset.map((k) => k.low));
  const span = Math.max(pHigh - pLow, subset[0].close * 0.0005);
  const step = span / bins;

  const accum = Array.from({ length: bins }, (_, i) => ({
    low: pLow + i * step,
    high: pLow + (i + 1) * step,
    mid: pLow + (i + 0.5) * step,
    bidVol: 0,
    askVol: 0,
    totalVol: 0
  }));

  let totalVolume = 0;
  for (const bar of subset) {
    const lo = Math.max(0, Math.min(bins - 1, Math.floor((bar.low - pLow) / step)));
    const hi = Math.max(lo, Math.min(bins - 1, Math.floor((bar.high - pLow) / step)));
    const count = hi - lo + 1;
    const askV = Math.max(0, Math.min(bar.volume, Number.isFinite(bar.takerBuyBaseVol) ? bar.takerBuyBaseVol : bar.volume * 0.5));
    const bidV = Math.max(0, bar.volume - askV);
    const askPer = askV / count;
    const bidPer = bidV / count;
    for (let i = lo; i <= hi; i++) {
      accum[i].askVol += askPer;
      accum[i].bidVol += bidPer;
      accum[i].totalVol += askPer + bidPer;
    }
    totalVolume += bar.volume;
  }

  let pocIdx = 0;
  let maxVol = 0;
  accum.forEach((b, i) => {
    if (b.totalVol > maxVol) {
      maxVol = b.totalVol;
      pocIdx = i;
    }
  });

  // Expand Value Area outward from POC until reaching target % (default 70%)
  const targetVol = totalVolume * (valueAreaPct / 100);
  let vaLow = pocIdx;
  let vaHigh = pocIdx;
  let vaSum = accum[pocIdx].totalVol;
  while (vaSum < targetVol && (vaLow > 0 || vaHigh < bins - 1)) {
    const nextUp = vaHigh < bins - 1 ? accum[vaHigh + 1].totalVol : -1;
    const nextDown = vaLow > 0 ? accum[vaLow - 1].totalVol : -1;
    if (nextUp >= nextDown && vaHigh < bins - 1) {
      vaHigh += 1;
      vaSum += accum[vaHigh].totalVol;
    } else if (vaLow > 0) {
      vaLow -= 1;
      vaSum += accum[vaLow].totalVol;
    } else {
      break;
    }
  }

  // HVN / LVN detection (local extrema relative to mean bin volume)
  const meanVol = totalVolume / bins;
  const hvnLevels: number[] = [];
  const lvnLevels: number[] = [];

  const rows: VolumeProfileRow[] = accum.map((b, i) => {
    const prevV = i > 0 ? accum[i - 1].totalVol : b.totalVol;
    const nextV = i < bins - 1 ? accum[i + 1].totalVol : b.totalVol;
    const isLocalPeak = b.totalVol >= prevV && b.totalVol >= nextV && b.totalVol >= meanVol * 1.25;
    const isLocalValley = b.totalVol <= prevV && b.totalVol <= nextV && b.totalVol <= meanVol * 0.6;
    let nodeType: VolumeProfileRow['nodeType'] = 'NORMAL';
    if (isLocalPeak) {
      nodeType = 'HVN';
      hvnLevels.push(b.mid);
    } else if (isLocalValley) {
      nodeType = 'LVN';
      lvnLevels.push(b.mid);
    }
    return {
      priceLow: b.low,
      priceHigh: b.high,
      priceMid: b.mid,
      bidVol: b.bidVol,
      askVol: b.askVol,
      totalVol: b.totalVol,
      delta: b.askVol - b.bidVol,
      pctOfMax: maxVol > 0 ? (b.totalVol / maxVol) * 100 : 0,
      inValueArea: i >= vaLow && i <= vaHigh,
      isPoc: i === pocIdx,
      nodeType
    };
  });

  return {
    mode,
    rows: rows.reverse(),
    pocPrice: accum[pocIdx].mid,
    vahPrice: accum[vaHigh].high,
    valPrice: accum[vaLow].low,
    totalVolume,
    valueAreaVolumePct: totalVolume > 0 ? Number(((vaSum / totalVolume) * 100).toFixed(1)) : 0,
    hvnLevels: hvnLevels.slice(0, 6),
    lvnLevels: lvnLevels.slice(0, 6),
    priceHigh: pHigh,
    priceLow: pLow,
    rangeStartIdx: startIdx,
    rangeEndIdx: endIdx
  };
}

// ---------------------------------------------------------------------------
// C. Order Flow Analysis (CVD, Divergences, Big Trades, Impulse, ZigZag, Zoner)
// ---------------------------------------------------------------------------
export interface CvdPoint {
  time: number;
  barDelta: number;
  cvd: number;
  close: number;
  volume: number;
}

export interface DivergenceEvent {
  type: 'DELTA_BULL_DIV' | 'DELTA_BEAR_DIV' | 'VOL_BULL_DIV' | 'VOL_BEAR_DIV';
  label: string;
  time: number;
  price: number;
  detail: string;
}

export interface BigTradeEvent {
  id: string;
  time: number;
  price: number;
  qty: number;
  quoteQty: number;
  side: 'BUY' | 'SELL';
  multipleOfAvg: number;
}

export interface ImpulseLevelEvent {
  time: number;
  price: number;
  direction: 'UP' | 'DOWN';
  deltaRatio: number;
  volMultiple: number;
  strengthPct: number;
}

export interface ZigZagPivot {
  index: number;
  time: number;
  price: number;
  type: 'HIGH' | 'LOW';
  legDelta: number;
  legVolume: number;
}

export interface ZonerZone {
  id: string;
  type: 'DEMAND' | 'SUPPLY';
  low: number;
  high: number;
  mid: number;
  strength: number; // touches / volume confluence
  originTime: number;
  label: string;
}

export interface OrderFlowAnalysisResult {
  cvdSeries: CvdPoint[];
  currentCvd: number;
  cvdTrend: 'RISING' | 'FALLING' | 'FLAT';
  divergences: DivergenceEvent[];
  bigTrades: BigTradeEvent[];
  bigTradeNetUsd: number;
  bigTradeBuyUsd: number;
  bigTradeSellUsd: number;
  impulseLevels: ImpulseLevelEvent[];
  zigZagPivots: ZigZagPivot[];
  zones: ZonerZone[];
}

export function computeOrderFlowAnalysis(params: {
  klines: DeltaRiverKline[];
  trades: DeltaRiverTrade[];
  volumeProfile: VolumeProfileResult;
  zigZagReversalPct?: number;
  bigTradeMinUsd?: number;
}): OrderFlowAnalysisResult {
  const { klines, trades, volumeProfile } = params;
  const reversalPct = Math.max(0.15, Math.min(8, params.zigZagReversalPct ?? 0.9));

  if (!Array.isArray(klines) || klines.length === 0) {
    return {
      cvdSeries: [],
      currentCvd: 0,
      cvdTrend: 'FLAT',
      divergences: [],
      bigTrades: [],
      bigTradeNetUsd: 0,
      bigTradeBuyUsd: 0,
      bigTradeSellUsd: 0,
      impulseLevels: [],
      zigZagPivots: [],
      zones: []
    };
  }

  // 1. Cumulative Volume Delta (real taker buy - taker sell base volume)
  let runningCvd = 0;
  const cvdSeries: CvdPoint[] = klines.map((k) => {
    const buyVol = Math.max(0, Math.min(k.volume, Number.isFinite(k.takerBuyBaseVol) ? k.takerBuyBaseVol : k.volume * 0.5));
    const sellVol = Math.max(0, k.volume - buyVol);
    const barDelta = buyVol - sellVol;
    runningCvd += barDelta;
    return {
      time: k.openTime,
      barDelta,
      cvd: runningCvd,
      close: k.close,
      volume: k.volume
    };
  });

  const tail = cvdSeries.slice(-6);
  const cvdSlope = tail.length >= 2 ? tail[tail.length - 1].cvd - tail[0].cvd : 0;
  const avgVol = klines.reduce((s, k) => s + k.volume, 0) / Math.max(1, klines.length);
  const cvdTrend: OrderFlowAnalysisResult['cvdTrend'] =
    cvdSlope > avgVol * 0.15 ? 'RISING' : cvdSlope < -avgVol * 0.15 ? 'FALLING' : 'FLAT';

  // 2. Pure Price ZigZag (NO technical indicators — strict % swing reversal)
  const zigZagPivots: ZigZagPivot[] = [];
  let pivotIdx = 0;
  let pivotPrice = klines[0].close;
  let trend: 'UP' | 'DOWN' | null = null;
  let legVol = 0;
  let legDelta = 0;

  for (let i = 1; i < klines.length; i++) {
    const bar = klines[i];
    const barBuy = Math.max(0, Math.min(bar.volume, Number.isFinite(bar.takerBuyBaseVol) ? bar.takerBuyBaseVol : bar.volume * 0.5));
    const barDelta = 2 * barBuy - bar.volume;
    legVol += bar.volume;
    legDelta += barDelta;

    const upPct = ((bar.high - pivotPrice) / Math.max(1e-9, pivotPrice)) * 100;
    const dnPct = ((pivotPrice - bar.low) / Math.max(1e-9, pivotPrice)) * 100;

    if (trend === null) {
      if (upPct >= reversalPct) {
        zigZagPivots.push({ index: pivotIdx, time: klines[pivotIdx].openTime, price: pivotPrice, type: 'LOW', legDelta: 0, legVolume: 0 });
        trend = 'UP';
        pivotIdx = i;
        pivotPrice = bar.high;
        legVol = 0;
        legDelta = 0;
      } else if (dnPct >= reversalPct) {
        zigZagPivots.push({ index: pivotIdx, time: klines[pivotIdx].openTime, price: pivotPrice, type: 'HIGH', legDelta: 0, legVolume: 0 });
        trend = 'DOWN';
        pivotIdx = i;
        pivotPrice = bar.low;
        legVol = 0;
        legDelta = 0;
      }
    } else if (trend === 'UP') {
      if (bar.high >= pivotPrice) {
        pivotIdx = i;
        pivotPrice = bar.high;
      } else if (dnPct >= reversalPct) {
        zigZagPivots.push({ index: pivotIdx, time: klines[pivotIdx].openTime, price: pivotPrice, type: 'HIGH', legDelta, legVolume: legVol });
        trend = 'DOWN';
        pivotIdx = i;
        pivotPrice = bar.low;
        legVol = 0;
        legDelta = 0;
      }
    } else {
      if (bar.low <= pivotPrice) {
        pivotIdx = i;
        pivotPrice = bar.low;
      } else if (upPct >= reversalPct) {
        zigZagPivots.push({ index: pivotIdx, time: klines[pivotIdx].openTime, price: pivotPrice, type: 'LOW', legDelta, legVolume: legVol });
        trend = 'UP';
        pivotIdx = i;
        pivotPrice = bar.high;
        legVol = 0;
        legDelta = 0;
      }
    }
  }
  if (trend) {
    zigZagPivots.push({
      index: pivotIdx,
      time: klines[pivotIdx].openTime,
      price: pivotPrice,
      type: trend === 'UP' ? 'HIGH' : 'LOW',
      legDelta,
      legVolume: legVol
    });
  }

  // 3. Delta Divergence & Volume Divergence (comparing consecutive ZigZag swing highs/lows)
  const divergences: DivergenceEvent[] = [];
  const highs = zigZagPivots.filter((p) => p.type === 'HIGH');
  const lows = zigZagPivots.filter((p) => p.type === 'LOW');

  if (highs.length >= 2) {
    const prevH = highs[highs.length - 2];
    const currH = highs[highs.length - 1];
    const prevCvd = cvdSeries[prevH.index]?.cvd ?? 0;
    const currCvd = cvdSeries[currH.index]?.cvd ?? 0;
    if (currH.price > prevH.price && currCvd < prevCvd) {
      divergences.push({
        type: 'DELTA_BEAR_DIV',
        label: 'Bearish Delta Divergence',
        time: currH.time,
        price: currH.price,
        detail: `Higher High (${currH.price.toPrecision(6)}) on lower CVD`
      });
    }
    if (currH.price > prevH.price && currH.legVolume < prevH.legVolume * 0.8 && prevH.legVolume > 0) {
      divergences.push({
        type: 'VOL_BEAR_DIV',
        label: 'Bearish Volume Divergence',
        time: currH.time,
        price: currH.price,
        detail: `Higher High on ${Math.round((1 - currH.legVolume / prevH.legVolume) * 100)}% weaker leg volume`
      });
    }
  }
  if (lows.length >= 2) {
    const prevL = lows[lows.length - 2];
    const currL = lows[lows.length - 1];
    const prevCvd = cvdSeries[prevL.index]?.cvd ?? 0;
    const currCvd = cvdSeries[currL.index]?.cvd ?? 0;
    if (currL.price < prevL.price && currCvd > prevCvd) {
      divergences.push({
        type: 'DELTA_BULL_DIV',
        label: 'Bullish Delta Divergence',
        time: currL.time,
        price: currL.price,
        detail: `Lower Low (${currL.price.toPrecision(6)}) on higher CVD`
      });
    }
    if (currL.price < prevL.price && currL.legVolume < prevL.legVolume * 0.8 && prevL.legVolume > 0) {
      divergences.push({
        type: 'VOL_BULL_DIV',
        label: 'Bullish Volume Divergence',
        time: currL.time,
        price: currL.price,
        detail: `Lower Low on ${Math.round((1 - currL.legVolume / prevL.legVolume) * 100)}% weaker sell volume`
      });
    }
  }

  // 4. Big Trades Detection (real aggTrades only)
  const avgTradeUsd = trades.length > 0 ? trades.reduce((s, t) => s + t.quoteQty, 0) / trades.length : 0;
  const effectiveBigThreshold =
    params.bigTradeMinUsd && params.bigTradeMinUsd > 0
      ? params.bigTradeMinUsd
      : Math.max(avgTradeUsd * 4, 1);

  const bigTrades: BigTradeEvent[] = [];
  let bigTradeBuyUsd = 0;
  let bigTradeSellUsd = 0;
  for (const t of trades) {
    if (avgTradeUsd > 0 && t.quoteQty >= effectiveBigThreshold) {
      if (t.side === 'BUY') bigTradeBuyUsd += t.quoteQty;
      else bigTradeSellUsd += t.quoteQty;
      bigTrades.push({
        id: t.id,
        time: t.time,
        price: t.price,
        qty: t.qty,
        quoteQty: t.quoteQty,
        side: t.side,
        multipleOfAvg: Number((t.quoteQty / Math.max(1e-9, avgTradeUsd)).toFixed(1))
      });
    }
  }

  // 5. Impulse Levels (volume >= 1.8x avg & strong directional delta dominance)
  const impulseLevels: ImpulseLevelEvent[] = [];
  for (let i = Math.max(0, klines.length - 60); i < klines.length; i++) {
    const k = klines[i];
    const volMult = avgVol > 0 ? k.volume / avgVol : 0;
    const buyVol = Math.max(0, Math.min(k.volume, Number.isFinite(k.takerBuyBaseVol) ? k.takerBuyBaseVol : k.volume * 0.5));
    const delta = 2 * buyVol - k.volume;
    const deltaRatio = k.volume > 0 ? Math.abs(delta) / k.volume : 0;
    if (volMult >= 1.7 && deltaRatio >= 0.28) {
      impulseLevels.push({
        time: k.openTime,
        price: (k.open + k.close) / 2,
        direction: delta >= 0 ? 'UP' : 'DOWN',
        deltaRatio: Number(deltaRatio.toFixed(2)),
        volMultiple: Number(volMult.toFixed(2)),
        strengthPct: Math.min(100, Math.round(volMult * deltaRatio * 100))
      });
    }
  }

  // 6. Zoner (Supply / Demand zones built from ZigZag pivots + HVN/LVN volume profile confluence)
  const zones: ZonerZone[] = [];
  const lastPrice = klines[klines.length - 1].close;
  const zoneHalfPct = 0.0028;

  for (const p of zigZagPivots.slice(-8)) {
    const low = p.price * (1 - zoneHalfPct);
    const high = p.price * (1 + zoneHalfPct);
    const nearHvn = volumeProfile.hvnLevels.some((h) => h >= low * 0.996 && h <= high * 1.004);
    zones.push({
      id: `zz-${p.type}-${p.time}`,
      type: p.type === 'HIGH' ? 'SUPPLY' : 'DEMAND',
      low,
      high,
      mid: p.price,
      strength: nearHvn ? 90 : 65,
      originTime: p.time,
      label: `${p.type === 'HIGH' ? 'Supply' : 'Demand'} ${nearHvn ? '(HVN Confirmed)' : '(Swing)'}`
    });
  }
  for (const hvn of volumeProfile.hvnLevels.slice(0, 2)) {
    const alreadyCovered = zones.some((z) => Math.abs(z.mid - hvn) / Math.max(1e-9, hvn) < 0.004);
    if (!alreadyCovered) {
      zones.push({
        id: `hvn-${hvn.toFixed(6)}`,
        type: hvn >= lastPrice ? 'SUPPLY' : 'DEMAND',
        low: hvn * (1 - zoneHalfPct * 0.8),
        high: hvn * (1 + zoneHalfPct * 0.8),
        mid: hvn,
        strength: 80,
        originTime: klines[klines.length - 1].openTime,
        label: 'HVN Liquidity Zone'
      });
    }
  }

  return {
    cvdSeries,
    currentCvd: runningCvd,
    cvdTrend,
    divergences,
    bigTrades: bigTrades.slice(-40).reverse(),
    bigTradeNetUsd: bigTradeBuyUsd - bigTradeSellUsd,
    bigTradeBuyUsd,
    bigTradeSellUsd,
    impulseLevels: impulseLevels.slice(-10).reverse(),
    zigZagPivots,
    zones: zones.sort((a, b) => b.mid - a.mid).slice(0, 10)
  };
}

// ---------------------------------------------------------------------------
// D. Market Depth / DOM / Heatmap / VoLO Analysis
// ---------------------------------------------------------------------------
export interface DomLevel {
  price: number;
  qty: number;
  usd: number;
  cumQty: number;
  pctOfMax: number;
  isLargeOrder: boolean;
  isOrderWall: boolean;
}

export interface VoloLevelDelta {
  price: number;
  side: 'BID' | 'ASK';
  prevQty: number;
  currQty: number;
  deltaQty: number;
  deltaUsd: number;
  event: 'ADDED' | 'PULLED' | 'ABSORBED_RISK';
  ts: number;
}

export interface DomAnalysisResult {
  bids: DomLevel[];
  asks: DomLevel[];
  bestBid: number;
  bestAsk: number;
  spread: number;
  spreadBps: number;
  avgBidQty: number;
  avgAskQty: number;
  totalBidUsd: number;
  totalAskUsd: number;
  imbalancePct: number; // -100 (all ask) .. +100 (all bid)
  topBidWall: DomLevel | null;
  topAskWall: DomLevel | null;
  largeOrderCount: number;
  voloEvents: VoloLevelDelta[];
}

export function analyzeDomSnapshot(
  current: DeltaRiverDepthSnapshot | null,
  previous: DeltaRiverDepthSnapshot | null,
  largeOrderMultiplier = 2.5
): DomAnalysisResult {
  if (!current || current.bids.length === 0 || current.asks.length === 0) {
    return {
      bids: [],
      asks: [],
      bestBid: 0,
      bestAsk: 0,
      spread: 0,
      spreadBps: 0,
      avgBidQty: 0,
      avgAskQty: 0,
      totalBidUsd: 0,
      totalAskUsd: 0,
      imbalancePct: 0,
      topBidWall: null,
      topAskWall: null,
      largeOrderCount: 0,
      voloEvents: []
    };
  }

  const rawBids = current.bids.slice(0, 25);
  const rawAsks = current.asks.slice(0, 25);
  const bestBid = rawBids[0][0];
  const bestAsk = rawAsks[0][0];
  const spread = Math.max(0, bestAsk - bestBid);
  const spreadBps = bestBid > 0 ? (spread / bestBid) * 10_000 : 0;

  const avgBidQty = rawBids.reduce((s, r) => s + r[1], 0) / Math.max(1, rawBids.length);
  const avgAskQty = rawAsks.reduce((s, r) => s + r[1], 0) / Math.max(1, rawAsks.length);
  const maxQty = Math.max(...rawBids.map((r) => r[1]), ...rawAsks.map((r) => r[1]), 1e-9);

  let cumBid = 0;
  let totalBidUsd = 0;
  const bids: DomLevel[] = rawBids.map(([price, qty]) => {
    cumBid += qty;
    const usd = price * qty;
    totalBidUsd += usd;
    const isLargeOrder = qty >= avgBidQty * largeOrderMultiplier;
    const isOrderWall = qty >= avgBidQty * (largeOrderMultiplier * 1.45);
    return { price, qty, usd, cumQty: cumBid, pctOfMax: (qty / maxQty) * 100, isLargeOrder, isOrderWall };
  });

  let cumAsk = 0;
  let totalAskUsd = 0;
  const asks: DomLevel[] = rawAsks.map(([price, qty]) => {
    cumAsk += qty;
    const usd = price * qty;
    totalAskUsd += usd;
    const isLargeOrder = qty >= avgAskQty * largeOrderMultiplier;
    const isOrderWall = qty >= avgAskQty * (largeOrderMultiplier * 1.45);
    return { price, qty, usd, cumQty: cumAsk, pctOfMax: (qty / maxQty) * 100, isLargeOrder, isOrderWall };
  });

  const totalUsd = totalBidUsd + totalAskUsd;
  const imbalancePct = totalUsd > 0 ? ((totalBidUsd - totalAskUsd) / totalUsd) * 100 : 0;

  const topBidWall = [...bids].sort((a, b) => b.usd - a.usd)[0] || null;
  const topAskWall = [...asks].sort((a, b) => b.usd - a.usd)[0] || null;
  const largeOrderCount = bids.filter((b) => b.isLargeOrder).length + asks.filter((a) => a.isLargeOrder).length;

  // VoLO (Volume of Limit Orders): compare current snapshot against previous snapshot
  const voloEvents: VoloLevelDelta[] = [];
  if (previous && previous.symbol === current.symbol) {
    const prevBidMap = new Map(previous.bids.slice(0, 25).map(([p, q]) => [p.toFixed(6), q]));
    const prevAskMap = new Map(previous.asks.slice(0, 25).map(([p, q]) => [p.toFixed(6), q]));

    for (const b of bids) {
      const prevQ = prevBidMap.get(b.price.toFixed(6)) ?? 0;
      const diff = b.qty - prevQ;
      if (Math.abs(diff) >= avgBidQty * 1.2) {
        voloEvents.push({
          price: b.price,
          side: 'BID',
          prevQty: prevQ,
          currQty: b.qty,
          deltaQty: diff,
          deltaUsd: diff * b.price,
          event: diff > 0 ? 'ADDED' : Math.abs(b.price - bestBid) / Math.max(1e-9, bestBid) < 0.0004 ? 'ABSORBED_RISK' : 'PULLED',
          ts: current.ts
        });
      }
    }
    for (const a of asks) {
      const prevQ = prevAskMap.get(a.price.toFixed(6)) ?? 0;
      const diff = a.qty - prevQ;
      if (Math.abs(diff) >= avgAskQty * 1.2) {
        voloEvents.push({
          price: a.price,
          side: 'ASK',
          prevQty: prevQ,
          currQty: a.qty,
          deltaQty: diff,
          deltaUsd: diff * a.price,
          event: diff > 0 ? 'ADDED' : Math.abs(a.price - bestAsk) / Math.max(1e-9, bestAsk) < 0.0004 ? 'ABSORBED_RISK' : 'PULLED',
          ts: current.ts
        });
      }
    }
    voloEvents.sort((a, b) => Math.abs(b.deltaUsd) - Math.abs(a.deltaUsd));
  }

  return {
    bids,
    asks,
    bestBid,
    bestAsk,
    spread,
    spreadBps,
    avgBidQty,
    avgAskQty,
    totalBidUsd,
    totalAskUsd,
    imbalancePct,
    topBidWall,
    topAskWall,
    largeOrderCount,
    voloEvents: voloEvents.slice(0, 14)
  };
}

// ---------------------------------------------------------------------------
// E. Drawing Tools, Ruler / Measurement, Trading Sessions, Templates
// ---------------------------------------------------------------------------
export type DrawingToolType = 'cursor' | 'ruler' | 'horizontal' | 'trendline' | 'ray' | 'rect' | 'fib' | 'text';

export interface ChartDrawingObject {
  id: string;
  symbol: string;
  type: Exclude<DrawingToolType, 'cursor' | 'ruler'>;
  color: string;
  p1: { time: number; price: number };
  p2?: { time: number; price: number };
  text?: string;
  shared: boolean;
  createdAt: number;
}

export interface ChartTemplate {
  id: string;
  name: string;
  flags: DeltaRiverFeatureFlags;
  rowsPerBar: number;
  imbalanceRatio: number;
  multiViewCount: 1 | 2 | 3 | 4;
  createdAt: number;
}

export interface TradingSessionInfo {
  name: 'Asia (Tokyo)' | 'London' | 'New York';
  startUtcHour: number;
  endUtcHour: number;
  active: boolean;
  color: string;
}

export function getActiveTradingSessions(nowMs = Date.now()): TradingSessionInfo[] {
  const hour = new Date(nowMs).getUTCHours();
  return [
    { name: 'Asia (Tokyo)', startUtcHour: 0, endUtcHour: 8, active: hour >= 0 && hour < 8, color: '#38BDF8' },
    { name: 'London', startUtcHour: 8, endUtcHour: 16, active: hour >= 8 && hour < 16, color: '#F59E0B' },
    { name: 'New York', startUtcHour: 13, endUtcHour: 21, active: hour >= 13 && hour < 21, color: '#10B981' }
  ];
}

export function computeRulerMeasurement(
  p1: { time: number; price: number },
  p2: { time: number; price: number },
  intervalMs: number
) {
  const priceDelta = p2.price - p1.price;
  const pctChange = p1.price > 0 ? (priceDelta / p1.price) * 100 : 0;
  const durationMs = Math.abs(p2.time - p1.time);
  const bars = Math.max(0, Math.round(durationMs / Math.max(1000, intervalMs)));
  const minutes = Math.round(durationMs / 60_000);
  return { priceDelta, pctChange, bars, durationMinutes: minutes };
}

// ---------------------------------------------------------------------------
// F. Shadow Trading Panel (Auto Execution OFF, Live Auto Execution OFF)
// ---------------------------------------------------------------------------
export interface ShadowOrderPosition {
  id: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  sizeUnits: number;
  initialSizeUnits: number;
  notionalUsd: number;
  marginUsd: number;
  leverage: number;
  stopLoss: number;
  takeProfit: number;
  breakEvenActive: boolean;
  trailingStopEnabled: boolean;
  trailingStopPct: number;
  safeTpEnabled: boolean;
  safeTpTriggered: boolean;
  highestPrice: number;
  lowestPrice: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  status: 'OPEN' | 'CLOSED';
  openedAt: number;
  closedAt?: number;
  closeReason?: string;
  shadowMode: true;
}

export function calculateRiskBasedPositionSize(params: {
  accountUsd: number;
  riskPct: number;
  entryPrice: number;
  stopLossPrice: number;
  leverage: number;
}) {
  const { accountUsd, riskPct, entryPrice, stopLossPrice, leverage } = params;
  const riskUsd = Math.max(0, accountUsd * (riskPct / 100));
  const slDist = Math.abs(entryPrice - stopLossPrice);
  if (entryPrice <= 0 || slDist <= 0 || leverage <= 0) {
    return { riskUsd, sizeUnits: 0, notionalUsd: 0, marginUsd: 0, slPct: 0 };
  }
  const sizeUnits = riskUsd / slDist;
  const notionalUsd = sizeUnits * entryPrice;
  const marginUsd = notionalUsd / leverage;
  const slPct = (slDist / entryPrice) * 100;
  return { riskUsd, sizeUnits, notionalUsd, marginUsd, slPct };
}

export function stepShadowPositions(
  positions: ShadowOrderPosition[],
  symbol: string,
  livePrice: number,
  nowMs = Date.now()
): { updated: ShadowOrderPosition[]; changed: boolean } {
  if (!Number.isFinite(livePrice) || livePrice <= 0) return { updated: positions, changed: false };
  let changed = false;
  const updated = positions.map((pos) => {
    if (pos.status !== 'OPEN' || pos.symbol.toUpperCase() !== symbol.toUpperCase()) return pos;
    let next = { ...pos };
    const isLong = pos.side === 'LONG';
    next.highestPrice = Math.max(next.highestPrice, livePrice);
    next.lowestPrice = Math.min(next.lowestPrice, livePrice);

    // Trailing Stop (only ratchets in favor of position)
    if (next.trailingStopEnabled && next.trailingStopPct > 0) {
      if (isLong) {
        const candidateSl = next.highestPrice * (1 - next.trailingStopPct / 100);
        if (candidateSl > next.stopLoss) {
          next.stopLoss = candidateSl;
          changed = true;
        }
      } else {
        const candidateSl = next.lowestPrice * (1 + next.trailingStopPct / 100);
        if (candidateSl < next.stopLoss) {
          next.stopLoss = candidateSl;
          changed = true;
        }
      }
    }

    // Safe Take Profit (at 50% of target distance, close 50% and lock SL at break-even)
    if (next.safeTpEnabled && !next.safeTpTriggered && next.takeProfit > 0) {
      const halfway = isLong
        ? next.entryPrice + (next.takeProfit - next.entryPrice) * 0.5
        : next.entryPrice - (next.entryPrice - next.takeProfit) * 0.5;
      const reachedHalf = isLong ? livePrice >= halfway : livePrice <= halfway;
      if (reachedHalf && next.sizeUnits > 0) {
        const closeUnits = next.sizeUnits * 0.5;
        const partPnl = isLong ? (livePrice - next.entryPrice) * closeUnits : (next.entryPrice - livePrice) * closeUnits;
        next.realizedPnlUsd += partPnl;
        next.sizeUnits -= closeUnits;
        next.stopLoss = isLong
          ? Math.max(next.stopLoss, next.entryPrice)
          : Math.min(next.stopLoss > 0 ? next.stopLoss : next.entryPrice, next.entryPrice);
        next.breakEvenActive = true;
        next.safeTpTriggered = true;
        changed = true;
      }
    }

    // Check TP / SL
    const tpHit = next.takeProfit > 0 && (isLong ? livePrice >= next.takeProfit : livePrice <= next.takeProfit);
    const slHit = next.stopLoss > 0 && (isLong ? livePrice <= next.stopLoss : livePrice >= next.stopLoss);
    const unrealized = isLong ? (livePrice - next.entryPrice) * next.sizeUnits : (next.entryPrice - livePrice) * next.sizeUnits;
    next.unrealizedPnlUsd = Number(unrealized.toFixed(2));

    if (tpHit || slHit) {
      next.realizedPnlUsd = Number((next.realizedPnlUsd + unrealized).toFixed(2));
      next.unrealizedPnlUsd = 0;
      next.sizeUnits = 0;
      next.status = 'CLOSED';
      next.closedAt = nowMs;
      next.closeReason = tpHit ? 'SHADOW_TP_HIT' : next.breakEvenActive ? 'SHADOW_BE_EXIT' : 'SHADOW_SL_HIT';
      changed = true;
    }

    return next;
  });

  return { updated, changed };
}

// ---------------------------------------------------------------------------
// G. Alert & Notification Engine
// ---------------------------------------------------------------------------
export type DeltaRiverAlertType =
  | 'CUSTOM_VOLUME'
  | 'CUMULATIVE_DELTA'
  | 'IMBALANCE'
  | 'IMPULSE_LEVEL'
  | 'PRICE_LEVEL'
  | 'BIG_TRADE';

export interface DeltaRiverAlertRule {
  id: string;
  symbol: string;
  type: DeltaRiverAlertType;
  threshold: number;
  direction: 'ABOVE' | 'BELOW' | 'ANY';
  enabled: boolean;
  sendTelegram: boolean;
  lastTriggeredAt?: number;
  label: string;
}

export interface DeltaRiverTriggeredAlert {
  id: string;
  ruleId: string;
  symbol: string;
  type: DeltaRiverAlertType;
  message: string;
  ts: number;
  sentTelegram: boolean;
}

export function evaluateDeltaRiverAlerts(params: {
  rules: DeltaRiverAlertRule[];
  symbol: string;
  livePrice: number;
  cluster: ClusterAnalysisResult;
  orderFlow: OrderFlowAnalysisResult;
  nowMs?: number;
  cooldownMs?: number;
}): DeltaRiverTriggeredAlert[] {
  const now = params.nowMs ?? Date.now();
  const cooldown = params.cooldownMs ?? 60_000;
  const triggered: DeltaRiverTriggeredAlert[] = [];

  for (const rule of params.rules) {
    if (!rule.enabled || rule.symbol.toUpperCase() !== params.symbol.toUpperCase()) continue;
    if (rule.lastTriggeredAt && now - rule.lastTriggeredAt < cooldown) continue;

    if (rule.type === 'PRICE_LEVEL') {
      const hitAbove = rule.direction === 'ABOVE' && params.livePrice >= rule.threshold;
      const hitBelow = rule.direction === 'BELOW' && params.livePrice <= rule.threshold;
      if (hitAbove || hitBelow) {
        triggered.push({
          id: `alt-${rule.id}-${now}`,
          ruleId: rule.id,
          symbol: rule.symbol,
          type: rule.type,
          message: `${rule.symbol} price crossed ${rule.direction} $${rule.threshold} (live $${params.livePrice})`,
          ts: now,
          sentTelegram: false
        });
      }
    } else if (rule.type === 'CUSTOM_VOLUME') {
      const latestBar = params.cluster.candles[params.cluster.candles.length - 1];
      if (latestBar && latestBar.totalVol >= rule.threshold) {
        triggered.push({
          id: `alt-${rule.id}-${now}`,
          ruleId: rule.id,
          symbol: rule.symbol,
          type: rule.type,
          message: `${rule.symbol} bar volume ${latestBar.totalVol.toFixed(2)} ≥ ${rule.threshold}`,
          ts: now,
          sentTelegram: false
        });
      }
    } else if (rule.type === 'CUMULATIVE_DELTA') {
      const cvd = params.orderFlow.currentCvd;
      const hit =
        rule.direction === 'ABOVE'
          ? cvd >= rule.threshold
          : rule.direction === 'BELOW'
          ? cvd <= rule.threshold
          : Math.abs(cvd) >= Math.abs(rule.threshold);
      if (hit) {
        triggered.push({
          id: `alt-${rule.id}-${now}`,
          ruleId: rule.id,
          symbol: rule.symbol,
          type: rule.type,
          message: `${rule.symbol} CVD ${cvd.toFixed(2)} triggered threshold ${rule.threshold}`,
          ts: now,
          sentTelegram: false
        });
      }
    } else if (rule.type === 'IMBALANCE') {
      const latestEv = params.cluster.imbalanceEvents[0];
      if (latestEv && latestEv.ratio >= rule.threshold) {
        triggered.push({
          id: `alt-${rule.id}-${now}`,
          ruleId: rule.id,
          symbol: rule.symbol,
          type: rule.type,
          message: `${rule.symbol} ${latestEv.side} imbalance ${latestEv.ratio}x @ $${latestEv.price.toPrecision(6)}`,
          ts: now,
          sentTelegram: false
        });
      }
    } else if (rule.type === 'IMPULSE_LEVEL') {
      const latestImp = params.orderFlow.impulseLevels[0];
      if (latestImp && latestImp.strengthPct >= rule.threshold) {
        triggered.push({
          id: `alt-${rule.id}-${now}`,
          ruleId: rule.id,
          symbol: rule.symbol,
          type: rule.type,
          message: `${rule.symbol} ${latestImp.direction} impulse level (${latestImp.strengthPct}%) @ $${latestImp.price.toPrecision(6)}`,
          ts: now,
          sentTelegram: false
        });
      }
    } else if (rule.type === 'BIG_TRADE') {
      const latestBig = params.orderFlow.bigTrades[0];
      if (latestBig && latestBig.quoteQty >= rule.threshold) {
        triggered.push({
          id: `alt-${rule.id}-${now}`,
          ruleId: rule.id,
          symbol: rule.symbol,
          type: rule.type,
          message: `${rule.symbol} Big ${latestBig.side} trade $${Math.round(latestBig.quoteQty).toLocaleString()} @ $${latestBig.price.toPrecision(6)}`,
          ts: now,
          sentTelegram: false
        });
      }
    }
  }

  return triggered;
}

// ---------------------------------------------------------------------------
// S & L Category Evaluation (DeltaRiver Official Native Signals for Both Sides)
// ---------------------------------------------------------------------------
export interface DeltaRiverSideCheck {
  feature: string;
  category: 'Cluster' | 'Profile' | 'OrderFlow' | 'DOM';
  status: 'PASS' | 'WAIT' | 'OPPOSE';
  detail: string;
}

export interface DeltaRiverSideSummary {
  side: 'LONG' | 'SHORT';
  passedCount: number;
  totalCount: number;
  alignmentPct: number;
  bonusPoints: number;
  hardVeto: boolean;
  vetoCode: string | null;
  vetoReason: string | null;
  shortConfirmed?: boolean;
  checks: DeltaRiverSideCheck[];
}

export function evaluateDeltaRiverSideSignals(params: {
  livePrice: number;
  cluster: ClusterAnalysisResult;
  volumeProfile: VolumeProfileResult;
  orderFlow: OrderFlowAnalysisResult;
  dom: DomAnalysisResult;
}): { long: DeltaRiverSideSummary; short: DeltaRiverSideSummary } {
  const { livePrice, cluster, volumeProfile, orderFlow, dom } = params;
  const lastBar = cluster.candles[cluster.candles.length - 1];
  const recentBars = cluster.candles.slice(-3);

  const nearPoc =
    volumeProfile.pocPrice > 0 && livePrice > 0
      ? Math.abs(livePrice - volumeProfile.pocPrice) / livePrice <= 0.0085
      : false;
  const nearHvnSupport = volumeProfile.hvnLevels.some(
    (h) => livePrice > 0 && h <= livePrice * 1.004 && Math.abs(livePrice - h) / livePrice <= 0.012
  );
  const nearHvnResist = volumeProfile.hvnLevels.some(
    (h) => livePrice > 0 && h >= livePrice * 0.996 && Math.abs(livePrice - h) / livePrice <= 0.012
  );
  const nearDemandZone = orderFlow.zones.some(
    (z) => z.type === 'DEMAND' && Math.abs(livePrice - z.mid) / Math.max(1e-9, livePrice) <= 0.012
  );
  const nearSupplyZone = orderFlow.zones.some(
    (z) => z.type === 'SUPPLY' && Math.abs(livePrice - z.mid) / Math.max(1e-9, livePrice) <= 0.012
  );

  const cvdTail = orderFlow.cvdSeries.slice(-5);
  const cvdSlope = cvdTail.length >= 2 ? cvdTail[cvdTail.length - 1].cvd - cvdTail[0].cvd : 0;
  const fallingCvd = cvdSlope < 0 || (lastBar ? lastBar.delta < 0 : false);
  const risingCvd = cvdSlope > 0 || (lastBar ? lastBar.delta > 0 : false);
  const stackedBuy = recentBars.some((b) => b.stackedBuyImbalance);
  const stackedSell = recentBars.some((b) => b.stackedSellImbalance);
  const hasBidWall = Boolean(dom.bids.slice(0, 6).some((b) => b.isOrderWall || b.isLargeOrder));
  const hasAskWall = Boolean(dom.asks.slice(0, 6).some((a) => a.isOrderWall || a.isLargeOrder));
  const hasBidAbsorption = dom.voloEvents.some((e) => e.side === 'BID' && e.event === 'ABSORBED_RISK');
  const cvdBullDiv = orderFlow.divergences.some((d) => d.type === 'DELTA_BULL_DIV');
  const cvdBearDiv = orderFlow.divergences.some((d) => d.type === 'DELTA_BEAR_DIV');

  const makeSummary = (side: 'LONG' | 'SHORT'): DeltaRiverSideSummary => {
    const isLong = side === 'LONG';
    let hardVeto = false;
    let vetoCode: string | null = null;
    let vetoReason: string | null = null;
    let shortConfirmed: boolean | undefined;

    if (isLong) {
      if (stackedSell && fallingCvd) {
        hardVeto = true;
        vetoCode = 'DR_VETO_LONG_STACKED_SELL';
        vetoReason = 'Stacked sell imbalance with falling CVD';
      } else if (hasAskWall && fallingCvd) {
        hardVeto = true;
        vetoCode = 'DR_VETO_LONG_ASK_WALL';
        vetoReason = 'Heavy Ask Wall above price with falling CVD';
      }
    } else {
      const cvdNeg = orderFlow.currentCvd < 0 || (lastBar ? lastBar.delta < 0 : false);
      const bearishDomOrRej =
        dom.imbalancePct <= -5 ||
        (nearPoc && livePrice <= volumeProfile.pocPrice * 1.008) ||
        nearHvnResist ||
        nearSupplyZone;
      shortConfirmed = cvdNeg && bearishDomOrRej;

      if (stackedBuy && risingCvd) {
        hardVeto = true;
        vetoCode = 'DR_VETO_SHORT_STACKED_BUY';
        vetoReason = 'Stacked buy imbalance with rising CVD';
      } else if ((hasBidWall || hasBidAbsorption) && nearDemandZone && risingCvd) {
        hardVeto = true;
        vetoCode = 'DR_VETO_SHORT_ABSORPTION';
        vetoReason = 'Buyer absorption / Bid Wall at Demand zone';
      } else if (orderFlow.cvdSeries.length >= 5 && !shortConfirmed) {
        hardVeto = true;
        vetoCode = 'DR_SHORT_UNCONFIRMED';
        vetoReason = `Needs CVD<0 (${cvdNeg ? 'OK' : 'NO'}) & Bearish DOM/Zone (${bearishDomOrRej ? 'OK' : 'NO'})`;
      }
    }

    let bonusPoints = 0;
    if (isLong) {
      if (orderFlow.currentCvd > 0 || (lastBar && lastBar.delta > 0) || cvdBullDiv) bonusPoints += 5;
      if ((nearPoc && livePrice >= volumeProfile.pocPrice * 0.992) || nearHvnSupport || nearDemandZone) bonusPoints += 5;
      if (dom.imbalancePct >= 8 || (hasBidWall && (lastBar?.delta ?? 0) >= 0)) bonusPoints += 5;
    } else {
      if (orderFlow.currentCvd < 0 || (lastBar && lastBar.delta < 0) || cvdBearDiv) bonusPoints += 5;
      if ((nearPoc && livePrice <= volumeProfile.pocPrice * 1.008) || nearHvnResist || nearSupplyZone) bonusPoints += 5;
      if (dom.imbalancePct <= -8 || (hasAskWall && (lastBar?.delta ?? 0) <= 0)) bonusPoints += 5;
    }

    const checks: DeltaRiverSideCheck[] = [
      {
        feature: 'Cluster Delta',
        category: 'Cluster',
        status: !lastBar
          ? 'WAIT'
          : isLong
          ? lastBar.delta > 0 ? 'PASS' : lastBar.delta < 0 ? 'OPPOSE' : 'WAIT'
          : lastBar.delta < 0 ? 'PASS' : lastBar.delta > 0 ? 'OPPOSE' : 'WAIT',
        detail: lastBar ? `Bar Δ ${lastBar.delta >= 0 ? '+' : ''}${lastBar.delta.toFixed(2)}` : 'No cluster data'
      },
      {
        feature: 'Volume Imbalance',
        category: 'Cluster',
        status: !lastBar
          ? 'WAIT'
          : isLong
          ? lastBar.stackedBuyImbalance || lastBar.buyImbalanceCount > lastBar.sellImbalanceCount
            ? 'PASS'
            : lastBar.sellImbalanceCount > lastBar.buyImbalanceCount
            ? 'OPPOSE'
            : 'WAIT'
          : lastBar.stackedSellImbalance || lastBar.sellImbalanceCount > lastBar.buyImbalanceCount
          ? 'PASS'
          : lastBar.buyImbalanceCount > lastBar.sellImbalanceCount
          ? 'OPPOSE'
          : 'WAIT',
        detail: lastBar ? `Buy ${lastBar.buyImbalanceCount} / Sell ${lastBar.sellImbalanceCount}` : '--'
      },
      {
        feature: 'POC & Value Area',
        category: 'Profile',
        status:
          volumeProfile.pocPrice <= 0
            ? 'WAIT'
            : isLong
            ? livePrice >= volumeProfile.pocPrice ? 'PASS' : 'OPPOSE'
            : livePrice <= volumeProfile.pocPrice ? 'PASS' : 'OPPOSE',
        detail: volumeProfile.pocPrice > 0 ? `POC $${volumeProfile.pocPrice.toPrecision(6)}` : '--'
      },
      {
        feature: 'Cumulative Delta (CVD)',
        category: 'OrderFlow',
        status:
          orderFlow.cvdTrend === 'FLAT'
            ? 'WAIT'
            : isLong
            ? orderFlow.cvdTrend === 'RISING' ? 'PASS' : 'OPPOSE'
            : orderFlow.cvdTrend === 'FALLING' ? 'PASS' : 'OPPOSE',
        detail: `Trend ${orderFlow.cvdTrend}`
      },
      {
        feature: 'Delta & Vol Divergence',
        category: 'OrderFlow',
        status: isLong
          ? orderFlow.divergences.some((d) => d.type.includes('BULL'))
            ? 'PASS'
            : orderFlow.divergences.some((d) => d.type.includes('BEAR'))
            ? 'OPPOSE'
            : 'WAIT'
          : orderFlow.divergences.some((d) => d.type.includes('BEAR'))
          ? 'PASS'
          : orderFlow.divergences.some((d) => d.type.includes('BULL'))
          ? 'OPPOSE'
          : 'WAIT',
        detail: orderFlow.divergences[0]?.label || 'No divergence'
      },
      {
        feature: 'Big Trades Flow',
        category: 'OrderFlow',
        status:
          orderFlow.bigTrades.length === 0
            ? 'WAIT'
            : isLong
            ? orderFlow.bigTradeNetUsd > 0 ? 'PASS' : 'OPPOSE'
            : orderFlow.bigTradeNetUsd < 0 ? 'PASS' : 'OPPOSE',
        detail: `Net $${Math.round(orderFlow.bigTradeNetUsd).toLocaleString()}`
      },
      {
        feature: 'Zoner Proximity',
        category: 'OrderFlow',
        status: isLong
          ? nearDemandZone ? 'PASS' : 'WAIT'
          : nearSupplyZone ? 'PASS' : 'WAIT',
        detail: `${orderFlow.zones.filter((z) => z.type === (isLong ? 'DEMAND' : 'SUPPLY')).length} ${isLong ? 'Demand' : 'Supply'} zones`
      },
      {
        feature: 'DOM Order Walls & VoLO',
        category: 'DOM',
        status:
          dom.bids.length === 0
            ? 'WAIT'
            : isLong
            ? dom.imbalancePct >= 8 || (hasBidWall && risingCvd) ? 'PASS' : dom.imbalancePct <= -8 || hasAskWall ? 'OPPOSE' : 'WAIT'
            : dom.imbalancePct <= -8 || (hasAskWall && fallingCvd) ? 'PASS' : dom.imbalancePct >= 8 || hasBidAbsorption ? 'OPPOSE' : 'WAIT',
        detail: dom.bids.length > 0 ? `Book ${dom.imbalancePct >= 0 ? '+' : ''}${dom.imbalancePct.toFixed(1)}% · ${dom.largeOrderCount} walls` : 'Awaiting DOM'
      }
    ];
    const passedCount = checks.filter((c) => c.status === 'PASS').length;
    return {
      side,
      passedCount,
      totalCount: checks.length,
      alignmentPct: Math.round((passedCount / checks.length) * 100),
      bonusPoints,
      hardVeto,
      vetoCode,
      vetoReason,
      shortConfirmed,
      checks
    };
  };

  return { long: makeSummary('LONG'), short: makeSummary('SHORT') };
}

export * from './deltaRiverProModules';
