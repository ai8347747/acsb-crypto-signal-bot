/**
 * Shared Non-Blocking DeltaRiver Order Flow Confidence Bonus Layer
 *
 * Used by BOTH:
 *   - bot_worker.js (GitHub Actions + Supabase Classic Scanner)
 *   - worker/scannerService.ts (Server-side TypeScript Scanner)
 *   - src/engine/deltaRiverEngine.ts (re-exported for parity)
 *
 * STRICT RULES:
 *   - NEVER blocks valid technical setups when feeds are stale/offline.
 *   - NEVER modifies LONG Specialist (24-step) or SHORT Specialist (32-step) hard gates.
 *   - Max bonus: +15 points (3 × 5 pts).
 *   - ZERO extra technical indicators (no RSI, MACD, CCI, ATR, Stochastic).
 */

const BINANCE_SPOT_HOSTS = [
  'https://data-api.binance.vision',
  'https://api.binance.com'
];

function toNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeDeltaRiverKlines(rawKlines) {
  if (!Array.isArray(rawKlines)) return [];
  return rawKlines
    .map((k) => {
      if (Array.isArray(k)) {
        const vol = toNum(k[5], 0);
        const taker = Number.isFinite(Number(k[9])) ? toNum(k[9], vol * 0.5) : vol * 0.5;
        return {
          openTime: toNum(k[0], 0),
          open: toNum(k[1], 0),
          high: toNum(k[2], 0),
          low: toNum(k[3], 0),
          close: toNum(k[4], 0),
          volume: vol,
          takerBuyBaseVol: taker
        };
      }
      const vol = toNum(k?.volume, 0);
      const taker = Number.isFinite(Number(k?.takerBuyBaseVol))
        ? toNum(k.takerBuyBaseVol, vol * 0.5)
        : vol * 0.5;
      return {
        openTime: toNum(k?.openTime ?? k?.time, 0),
        open: toNum(k?.open, 0),
        high: toNum(k?.high, 0),
        low: toNum(k?.low, 0),
        close: toNum(k?.close, 0),
        volume: vol,
        takerBuyBaseVol: taker
      };
    })
    .filter((k) => k.close > 0 && k.high >= k.low);
}

async function fetchJsonTimeout(url, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const okxCtValCache = { map: new Map(), fetchedAtMs: 0 };

async function getOkxSwapCtVal(instId, timeoutMs = 3000) {
  const now = Date.now();
  if (okxCtValCache.map.size === 0 || now - okxCtValCache.fetchedAtMs > 60 * 60_000) {
    const res = await fetchJsonTimeout('https://www.okx.com/api/v5/public/instruments?instType=SWAP', timeoutMs);
    if (Array.isArray(res?.data) && res.data.length > 0) {
      const nextMap = new Map();
      for (const inst of res.data) {
        const id = String(inst?.instId || '').toUpperCase();
        const ctVal = toNum(inst?.ctVal, 0);
        if (id && ctVal > 0) nextMap.set(id, ctVal);
      }
      if (nextMap.size > 0) {
        okxCtValCache.map = nextMap;
        okxCtValCache.fetchedAtMs = now;
      }
    }
  }
  return okxCtValCache.map.get(String(instId || '').toUpperCase()) || 1;
}

export async function fetchLightweightDeltaRiverMarketData(symbol, options = {}) {
  const cleanSym = String(symbol || '').trim().toUpperCase();
  const timeoutMs = Math.max(1500, Math.min(6000, Number(options.timeoutMs || 3500)));
  if (!/^[A-Z0-9]{4,20}$/.test(cleanSym)) {
    return { trades: [], depth: null, tradesSource: 'TAKER', depthSource: 'NONE', stale: true };
  }

  let trades = [];
  let tradesSource = 'TAKER';
  let depth = null;
  let depthSource = 'NONE';
  const okxInstId = cleanSym.endsWith('USDT') ? `${cleanSym.replace(/USDT$/, '')}-USDT-SWAP` : '';

  // Run aggTrades and depth20 in parallel with safe exchange fallback
  const [tradesRes, depthRes] = await Promise.allSettled([
    (async () => {
      for (const host of BINANCE_SPOT_HOSTS) {
        const d = await fetchJsonTimeout(`${host}/api/v3/aggTrades?symbol=${encodeURIComponent(cleanSym)}&limit=250`, timeoutMs);
        if (Array.isArray(d) && d.length > 0) {
          return {
            source: 'binance-spot',
            list: d.map((t) => ({
              id: String(t.a),
              price: toNum(t.p),
              qty: toNum(t.q),
              quoteQty: toNum(t.p) * toNum(t.q),
              time: toNum(t.T),
              isBuyerMaker: Boolean(t.m),
              side: t.m ? 'SELL' : 'BUY'
            }))
          };
        }
      }
      const f = await fetchJsonTimeout(`https://fapi.binance.com/fapi/v1/aggTrades?symbol=${encodeURIComponent(cleanSym)}&limit=250`, timeoutMs);
      if (Array.isArray(f) && f.length > 0) {
        return {
          source: 'binance-futures',
          list: f.map((t) => ({
            id: String(t.a),
            price: toNum(t.p),
            qty: toNum(t.q),
            quoteQty: toNum(t.p) * toNum(t.q),
            time: toNum(t.T),
            isBuyerMaker: Boolean(t.m),
            side: t.m ? 'SELL' : 'BUY'
          }))
        };
      }
      const by = await fetchJsonTimeout(
        `https://api.bybit.com/v5/market/recent-trade?category=linear&symbol=${encodeURIComponent(cleanSym)}&limit=200`,
        timeoutMs
      );
      const bList = Array.isArray(by?.result?.list) ? by.result.list : [];
      if (bList.length > 0) {
        return {
          source: 'bybit-linear',
          list: bList.map((t) => {
            const p = toNum(t.price);
            const q = toNum(t.size);
            const isSell = String(t.side || '').toLowerCase() === 'sell';
            return {
              id: String(t.execId || `${t.time}-${t.price}`),
              price: p,
              qty: q,
              quoteQty: p * q,
              time: toNum(t.time),
              isBuyerMaker: isSell,
              side: isSell ? 'SELL' : 'BUY'
            };
          })
        };
      }
      if (cleanSym.endsWith('USDT')) {
        const base = cleanSym.replace(/USDT$/, '');
        const [okx, ctVal] = await Promise.all([
          fetchJsonTimeout(
            `https://www.okx.com/api/v5/market/trades?instId=${encodeURIComponent(okxInstId)}&limit=100`,
            timeoutMs
          ),
          getOkxSwapCtVal(okxInstId, timeoutMs)
        ]);
        const oList = Array.isArray(okx?.data) ? okx.data : [];
        if (oList.length > 0) {
          return {
            source: 'okx-swap',
            list: oList.map((t) => {
              const p = toNum(t.px);
              const q = toNum(t.sz) * ctVal;
              const isSell = String(t.side || '').toLowerCase() === 'sell';
              return {
                id: String(t.tradeId || `${t.ts}-${t.px}`),
                price: p,
                qty: q,
                quoteQty: p * q,
                time: toNum(t.ts),
                isBuyerMaker: isSell,
                side: isSell ? 'SELL' : 'BUY'
              };
            })
          };
        }
        const gateTrades = await fetchJsonTimeout(
          `https://api.gateio.ws/api/v4/futures/usdt/trades?contract=${encodeURIComponent(`${base}_USDT`)}&limit=100`,
          timeoutMs
        );
        if (Array.isArray(gateTrades) && gateTrades.length > 0) {
          return {
            source: 'gate-futures',
            list: gateTrades.map((t) => {
              const p = toNum(t.price);
              const signedSz = toNum(t.size);
              const isSell = signedSz < 0;
              const q = Math.abs(signedSz);
              return {
                id: String(t.id || `${t.create_time_ms}-${t.price}`),
                price: p,
                qty: q,
                quoteQty: p * q,
                time: toNum(t.create_time_ms, toNum(t.create_time) * 1000),
                isBuyerMaker: isSell,
                side: isSell ? 'SELL' : 'BUY'
              };
            })
          };
        }
        const bg = await fetchJsonTimeout(
          `https://api.bitget.com/api/v2/mix/market/fills?productType=USDT-FUTURES&symbol=${encodeURIComponent(cleanSym)}&limit=100`,
          timeoutMs
        );
        const bgList = Array.isArray(bg?.data) ? bg.data : [];
        if (bgList.length > 0) {
          return {
            source: 'bitget-futures',
            list: bgList.map((t) => {
              const p = toNum(t.price);
              const q = toNum(t.size);
              const isSell = String(t.side || '').toLowerCase() === 'sell';
              return {
                id: String(t.tradeId || `${t.ts}-${t.price}`),
                price: p,
                qty: q,
                quoteQty: p * q,
                time: toNum(t.ts),
                isBuyerMaker: isSell,
                side: isSell ? 'SELL' : 'BUY'
              };
            })
          };
        }
      }
      return null;
    })(),
    (async () => {
      for (const host of BINANCE_SPOT_HOSTS) {
        const d = await fetchJsonTimeout(`${host}/api/v3/depth?symbol=${encodeURIComponent(cleanSym)}&limit=20`, timeoutMs);
        if (Array.isArray(d?.bids) && Array.isArray(d?.asks) && d.bids.length > 0 && d.asks.length > 0) {
          return {
            source: 'binance-spot',
            bids: d.bids.map((r) => [toNum(r[0]), toNum(r[1])]),
            asks: d.asks.map((r) => [toNum(r[0]), toNum(r[1])]),
            ts: Date.now()
          };
        }
      }
      const f = await fetchJsonTimeout(`https://fapi.binance.com/fapi/v1/depth?symbol=${encodeURIComponent(cleanSym)}&limit=20`, timeoutMs);
      if (Array.isArray(f?.bids) && Array.isArray(f?.asks) && f.bids.length > 0 && f.asks.length > 0) {
        return {
          source: 'binance-futures',
          bids: f.bids.map((r) => [toNum(r[0]), toNum(r[1])]),
          asks: f.asks.map((r) => [toNum(r[0]), toNum(r[1])]),
          ts: Date.now()
        };
      }
      const by = await fetchJsonTimeout(
        `https://api.bybit.com/v5/market/orderbook?category=linear&symbol=${encodeURIComponent(cleanSym)}&limit=25`,
        timeoutMs
      );
      if (Array.isArray(by?.result?.b) && Array.isArray(by?.result?.a) && by.result.b.length > 0 && by.result.a.length > 0) {
        return {
          source: 'bybit-linear',
          bids: by.result.b.map((r) => [toNum(r[0]), toNum(r[1])]),
          asks: by.result.a.map((r) => [toNum(r[0]), toNum(r[1])]),
          ts: toNum(by.result.ts, Date.now())
        };
      }
      if (cleanSym.endsWith('USDT')) {
        const base = cleanSym.replace(/USDT$/, '');
        const [okxBook, ctVal] = await Promise.all([
          fetchJsonTimeout(
            `https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(okxInstId)}&sz=20`,
            timeoutMs
          ),
          getOkxSwapCtVal(okxInstId, timeoutMs)
        ]);
        const ob = Array.isArray(okxBook?.data) ? okxBook.data[0] : null;
        if (Array.isArray(ob?.bids) && Array.isArray(ob?.asks) && ob.bids.length > 0 && ob.asks.length > 0) {
          return {
            source: 'okx-swap',
            bids: ob.bids.map((r) => [toNum(r[0]), toNum(r[1]) * ctVal]),
            asks: ob.asks.map((r) => [toNum(r[0]), toNum(r[1]) * ctVal]),
            ts: toNum(ob.ts, Date.now())
          };
        }
        const gateBook = await fetchJsonTimeout(
          `https://api.gateio.ws/api/v4/futures/usdt/order_book?contract=${encodeURIComponent(`${base}_USDT`)}&limit=20`,
          timeoutMs
        );
        if (Array.isArray(gateBook?.bids) && Array.isArray(gateBook?.asks) && gateBook.bids.length > 0 && gateBook.asks.length > 0) {
          return {
            source: 'gate-futures',
            bids: gateBook.bids.map((r) => [toNum(r.p), toNum(r.s)]),
            asks: gateBook.asks.map((r) => [toNum(r.p), toNum(r.s)]),
            ts: Date.now()
          };
        }
        const bgBook = await fetchJsonTimeout(
          `https://api.bitget.com/api/v2/mix/market/merge-depth?productType=USDT-FUTURES&symbol=${encodeURIComponent(cleanSym)}&limit=15`,
          timeoutMs
        );
        const bb = bgBook?.data;
        if (Array.isArray(bb?.bids) && Array.isArray(bb?.asks) && bb.bids.length > 0 && bb.asks.length > 0) {
          return {
            source: 'bitget-futures',
            bids: bb.bids.map((r) => [toNum(r[0]), toNum(r[1])]),
            asks: bb.asks.map((r) => [toNum(r[0]), toNum(r[1])]),
            ts: toNum(bb.ts, Date.now())
          };
        }
      }
      return null;
    })()
  ]);

  if (tradesRes.status === 'fulfilled' && tradesRes.value) {
    trades = tradesRes.value.list;
    tradesSource = tradesRes.value.source;
  }
  if (depthRes.status === 'fulfilled' && depthRes.value) {
    depth = depthRes.value;
    depthSource = depthRes.value.source;
  }

  return {
    trades,
    depth,
    tradesSource,
    depthSource,
    stale: trades.length === 0 && !depth
  };
}

/**
 * Pure Volume Profile (POC, VAH, VAL, HVN) + CVD + Divergence + Zoner + DOM bonus evaluator.
 * Strictly zero additional technical indicators.
 */
export function computeDeltaRiverBonusFromSnapshot({
  direction,
  livePrice,
  klines,
  trades = [],
  depth = null,
  tradesSource = 'TAKER',
  depthSource = 'NONE',
  stale = false
}) {
  const isLong = String(direction || '').toUpperCase() === 'LONG';
  const bars = normalizeDeltaRiverKlines(klines).slice(-90);
  const price = toNum(livePrice, bars[bars.length - 1]?.close || 0);

  if (bars.length < 5 || price <= 0) {
    return {
      bonusPoints: 0,
      maxBonus: 15,
      matchedTags: [],
      feedMode: stale ? 'STALE' : 'TAKER',
      stale: true,
      tradesSource,
      depthSource,
      cvd: 0,
      cvdBullDiv: false,
      cvdBearDiv: false,
      clusterDelta: 0,
      domImbalancePct: 0,
      volumeProfile: { pocPrice: price, vahPrice: price, valPrice: price, hvnLevels: [], rows: [] },
      summaryLine: 'DeltaRiver fallback (insufficient candles)'
    };
  }

  // 1. Volume Profile (24 bins, 70% Value Area, HVN detection)
  const bins = 24;
  const pHigh = Math.max(...bars.map((b) => b.high));
  const pLow = Math.min(...bars.map((b) => b.low));
  const span = Math.max(pHigh - pLow, price * 0.0005);
  const step = span / bins;
  const accum = Array.from({ length: bins }, (_, i) => ({
    low: pLow + i * step,
    high: pLow + (i + 1) * step,
    mid: pLow + (i + 0.5) * step,
    totalVol: 0,
    bidVol: 0,
    askVol: 0
  }));

  let totalVol = 0;
  for (const b of bars) {
    const lo = Math.max(0, Math.min(bins - 1, Math.floor((b.low - pLow) / step)));
    const hi = Math.max(lo, Math.min(bins - 1, Math.floor((b.high - pLow) / step)));
    const count = hi - lo + 1;
    const askV = Math.max(0, Math.min(b.volume, b.takerBuyBaseVol));
    const bidV = Math.max(0, b.volume - askV);
    for (let i = lo; i <= hi; i++) {
      accum[i].askVol += askV / count;
      accum[i].bidVol += bidV / count;
      accum[i].totalVol += b.volume / count;
    }
    totalVol += b.volume;
  }

  let pocIdx = 0;
  let maxBinVol = -1;
  accum.forEach((bin, i) => {
    if (bin.totalVol > maxBinVol) {
      maxBinVol = bin.totalVol;
      pocIdx = i;
    }
  });
  const pocPrice = accum[pocIdx].mid;

  // Value Area (70% around POC)
  const targetVol = totalVol * 0.7;
  let vaLow = pocIdx;
  let vaHigh = pocIdx;
  let vaSum = accum[pocIdx].totalVol;
  while (vaSum < targetVol && (vaLow > 0 || vaHigh < bins - 1)) {
    const nextUp = vaHigh < bins - 1 ? accum[vaHigh + 1].totalVol : -1;
    const nextDn = vaLow > 0 ? accum[vaLow - 1].totalVol : -1;
    if (nextUp >= nextDn && vaHigh < bins - 1) {
      vaHigh += 1;
      vaSum += accum[vaHigh].totalVol;
    } else if (vaLow > 0) {
      vaLow -= 1;
      vaSum += accum[vaLow].totalVol;
    } else {
      break;
    }
  }
  const vahPrice = accum[vaHigh].high;
  const valPrice = accum[vaLow].low;

  const meanBin = totalVol / bins;
  const hvnLevels = accum
    .filter((bin, i) => {
      const prev = i > 0 ? accum[i - 1].totalVol : bin.totalVol;
      const next = i < bins - 1 ? accum[i + 1].totalVol : bin.totalVol;
      return bin.totalVol >= prev && bin.totalVol >= next && bin.totalVol >= meanBin * 1.25;
    })
    .map((b) => b.mid)
    .slice(0, 6);

  // 2. Cumulative Delta (CVD) & Recent Bar Cluster Delta
  let runningCvd = 0;
  const cvdSeries = bars.map((b) => {
    const askV = Math.max(0, Math.min(b.volume, b.takerBuyBaseVol));
    const barDelta = 2 * askV - b.volume;
    runningCvd += barDelta;
    return { close: b.close, low: b.low, high: b.high, barDelta, cvd: runningCvd };
  });

  // Override latest delta with live aggTrades if available (more responsive!)
  let liveTradeDelta = 0;
  if (Array.isArray(trades) && trades.length >= 10) {
    for (const t of trades) {
      if (t.side === 'BUY') liveTradeDelta += toNum(t.qty);
      else liveTradeDelta -= toNum(t.qty);
    }
  }
  const clusterDelta = trades.length >= 10 ? liveTradeDelta : cvdSeries[cvdSeries.length - 1].barDelta;

  // Check simple swing CVD divergence (last 30 bars split in two halves)
  const midSplit = Math.max(1, Math.floor(cvdSeries.length * 0.55));
  const firstHalf = cvdSeries.slice(0, midSplit);
  const secondHalf = cvdSeries.slice(midSplit);
  const min1 = firstHalf.reduce((m, x) => (x.low < m.low ? x : m), firstHalf[0]);
  const min2 = secondHalf.reduce((m, x) => (x.low < m.low ? x : m), secondHalf[0]);
  const max1 = firstHalf.reduce((m, x) => (x.high > m.high ? x : m), firstHalf[0]);
  const max2 = secondHalf.reduce((m, x) => (x.high > m.high ? x : m), secondHalf[0]);

  const cvdBullDiv = min2.low < min1.low && min2.cvd > min1.cvd;
  const cvdBearDiv = max2.high > max1.high && max2.cvd < max1.cvd;

  // 3. Zoner Demand / Supply zones from swing lows/highs
  const swingLowPrice = min2.low;
  const swingHighPrice = max2.high;
  const nearPoc = Math.abs(price - pocPrice) / price <= 0.0085;
  const nearHvnSupport = hvnLevels.some((h) => h <= price * 1.004 && Math.abs(price - h) / price <= 0.012);
  const nearHvnResist = hvnLevels.some((h) => h >= price * 0.996 && Math.abs(price - h) / price <= 0.012);
  const nearDemandZone = price >= swingLowPrice * 0.995 && price <= swingLowPrice * 1.015;
  const nearSupplyZone = price <= swingHighPrice * 1.005 && price >= swingHighPrice * 0.985;

  // 4. DOM Imbalance & Large Wall / Absorption Check
  let domImbalancePct = 0;
  let hasBidWall = false;
  let hasAskWall = false;
  if (depth && Array.isArray(depth.bids) && Array.isArray(depth.asks) && depth.bids.length > 0 && depth.asks.length > 0) {
    const bids = depth.bids.slice(0, 20);
    const asks = depth.asks.slice(0, 20);
    const bidUsd = bids.reduce((s, [p, q]) => s + p * q, 0);
    const askUsd = asks.reduce((s, [p, q]) => s + p * q, 0);
    const avgBid = bids.reduce((s, [, q]) => s + q, 0) / Math.max(1, bids.length);
    const avgAsk = asks.reduce((s, [, q]) => s + q, 0) / Math.max(1, asks.length);
    hasBidWall = bids.slice(0, 6).some(([, q]) => q >= avgBid * 2.4);
    hasAskWall = asks.slice(0, 6).some(([, q]) => q >= avgAsk * 2.4);
    domImbalancePct = bidUsd + askUsd > 0 ? ((bidUsd - askUsd) / (bidUsd + askUsd)) * 100 : 0;
  }

  // 5. Recent CVD slope + Recent 20-bar CVD window + Stacked Imbalance detection
  const cvdTail = cvdSeries.slice(-5);
  const cvdSlope = cvdTail.length >= 2 ? cvdTail[cvdTail.length - 1].cvd - cvdTail[0].cvd : 0;
  const recentWindow20 = cvdSeries.slice(-20);
  const recentCvd = recentWindow20.reduce((s, r) => s + r.barDelta, 0);
  const fallingCvd = cvdSlope < 0 || clusterDelta < 0;
  const risingCvd = cvdSlope > 0 || clusterDelta > 0;

  let stackedBuyImbalance = false;
  let stackedSellImbalance = false;
  const recentBarsForStack = bars.slice(-3);
  if (Array.isArray(trades) && trades.length >= 15) {
    const recentPrices = trades.slice(-80);
    const minTp = Math.min(...recentPrices.map((t) => toNum(t.price)));
    const maxTp = Math.max(...recentPrices.map((t) => toNum(t.price)));
    const bCount = 8;
    const tStep = Math.max((maxTp - minTp) / bCount, price * 0.0001);
    const tBuckets = Array.from({ length: bCount }, () => ({ buy: 0, sell: 0 }));
    for (const t of recentPrices) {
      const idx = Math.max(0, Math.min(bCount - 1, Math.floor((toNum(t.price) - minTp) / tStep)));
      if (t.side === 'BUY') tBuckets[idx].buy += toNum(t.qty);
      else tBuckets[idx].sell += toNum(t.qty);
    }
    let conBuy = 0;
    let conSell = 0;
    for (let i = 0; i < bCount; i++) {
      const prevSell = i > 0 ? tBuckets[i - 1].sell : 0;
      const nextBuy = i < bCount - 1 ? tBuckets[i + 1].buy : 0;
      if (prevSell > 0 && tBuckets[i].buy >= prevSell * 2.5) {
        conBuy += 1;
        if (conBuy >= 2) stackedBuyImbalance = true;
      } else {
        conBuy = 0;
      }
      if (nextBuy > 0 && tBuckets[i].sell >= nextBuy * 2.5) {
        conSell += 1;
        if (conSell >= 2) stackedSellImbalance = true;
      } else {
        conSell = 0;
      }
    }
  } else if (recentBarsForStack.length >= 2) {
    // Fallback stacked pressure check on consecutive completed taker bars
    const buyDominantBars = recentBarsForStack.filter((b) => b.volume > 0 && b.takerBuyBaseVol / b.volume >= 0.72).length;
    const sellDominantBars = recentBarsForStack.filter((b) => b.volume > 0 && b.takerBuyBaseVol / b.volume <= 0.28).length;
    stackedBuyImbalance = buyDominantBars >= 2;
    stackedSellImbalance = sellDominantBars >= 2;
  }

  // 6. Hard Order-Flow Vetoes, Value Area Extension Vetoes & Symmetric Confirmation
  let hardVeto = false;
  let vetoCode = null;
  let vetoReason = null;
  let shortConfirmed = true;
  let longConfirmed = true;

  // Parabolic Volume Profile extension guard (2.4% max away from POC prevents extreme mean-reversion traps without choking clean setups)
  const MAX_POC_DIST_PCT = 0.024;

  if (isLong) {
    const hasPosRecentCvd = (recentCvd > 0 || runningCvd > 0) && cvdSlope >= 0;
    const hasFreshReclaimFlow = cvdSlope > 0 && clusterDelta > 0;
    const strongBidAbsorption = domImbalancePct >= 15 && clusterDelta > 0;
    longConfirmed = recentCvd >= 0
      ? (hasPosRecentCvd || clusterDelta > 0 || domImbalancePct >= 8)
      : (hasFreshReclaimFlow || strongBidAbsorption);

    if (stackedSellImbalance && fallingCvd) {
      hardVeto = true;
      vetoCode = 'DR_VETO_LONG_STACKED_SELL';
      vetoReason = 'Blocked LONG: Stacked sell imbalance with falling CVD';
    } else if (hasAskWall && fallingCvd) {
      hardVeto = true;
      vetoCode = 'DR_VETO_LONG_ASK_WALL';
      vetoReason = 'Blocked LONG: Heavy Ask Wall directly above entry with falling CVD';
    } else if (recentCvd < 0 && clusterDelta < 0 && cvdSlope <= 0) {
      hardVeto = true;
      vetoCode = 'DR_VETO_LONG_NEG_FLOW';
      vetoReason = `Blocked LONG: Both 20-bar CVD (${recentCvd.toFixed(0)}) and recent Delta (${clusterDelta.toFixed(0)}) are negative`;
    } else if (recentCvd < 0 && cvdSlope <= 0 && domImbalancePct < 15) {
      hardVeto = true;
      vetoCode = 'DR_VETO_LONG_NEG_CVD';
      vetoReason = `Blocked LONG: Negative 20-bar CVD (${recentCvd.toFixed(0)}) without strong bid absorption (DOM ${domImbalancePct.toFixed(1)}%)`;
    } else if (pocPrice > 0 && (price - pocPrice) / pocPrice > MAX_POC_DIST_PCT) {
      hardVeto = true;
      vetoCode = 'DR_VETO_LONG_SL_ABOVE_POC';
      vetoReason = `Blocked LONG: Parabolic extension +${(((price - pocPrice) / pocPrice) * 100).toFixed(2)}% above POC ($${pocPrice.toFixed(6)})`;
    } else if (!longConfirmed) {
      hardVeto = true;
      vetoCode = 'DR_LONG_UNCONFIRMED';
      vetoReason = `Blocked LONG: Insufficient bullish order flow (RecentCVD=${recentCvd.toFixed(0)}, Delta=${clusterDelta.toFixed(0)}, DOM=${domImbalancePct.toFixed(1)}%)`;
    }
  } else {
    const pocHvnSupplyRejection =
      (nearPoc && price <= pocPrice * 1.008) || nearHvnResist || nearSupplyZone;
    const cvdNeg = recentCvd < 0 || (clusterDelta < 0 && cvdSlope < 0);
    const bearishOrderFlowOrDom =
      domImbalancePct <= -3 ||
      (pocHvnSupplyRejection && domImbalancePct <= 2) ||
      (cvdSlope < 0 && clusterDelta < 0);
    shortConfirmed = cvdNeg && bearishOrderFlowOrDom;

    if (stackedBuyImbalance && risingCvd) {
      hardVeto = true;
      vetoCode = 'DR_VETO_SHORT_STACKED_BUY';
      vetoReason = 'Blocked SHORT: Stacked buy imbalance with rising CVD (squeeze risk)';
    } else if (hasBidWall && nearDemandZone && risingCvd) {
      hardVeto = true;
      vetoCode = 'DR_VETO_SHORT_ABSORPTION';
      vetoReason = 'Blocked SHORT: Buyer absorption (VoLO/Bid Wall) at Demand zone with rising CVD';
    } else if (pocPrice > 0 && (pocPrice - price) / pocPrice > MAX_POC_DIST_PCT) {
      hardVeto = true;
      vetoCode = 'DR_VETO_SHORT_SL_BELOW_POC';
      vetoReason = `Blocked SHORT: Parabolic extension -${(((pocPrice - price) / pocPrice) * 100).toFixed(2)}% below POC ($${pocPrice.toFixed(6)})`;
    } else if (!shortConfirmed) {
      hardVeto = true;
      vetoCode = 'DR_SHORT_UNCONFIRMED';
      vetoReason = `Blocked SHORT: Needs recent CVD<0 (${cvdNeg ? 'OK' : 'NO'}) & Bearish flow/DOM/Supply (${bearishOrderFlowOrDom ? 'OK' : 'NO'})`;
    }
  }

  // 6B. Bookmap Global+ Layer: Iceberg Absorption, Stop-Run Cascades & MBO Near-Entry Walls
  const bmBookLevels = [];
  if (depth && Array.isArray(depth.bids) && Array.isArray(depth.asks)) {
    for (const [p, q] of depth.bids.slice(0, 20)) {
      if (toNum(p) > 0 && toNum(q) > 0) bmBookLevels.push(toNum(p) * toNum(q));
    }
    for (const [p, q] of depth.asks.slice(0, 20)) {
      if (toNum(p) > 0 && toNum(q) > 0) bmBookLevels.push(toNum(p) * toNum(q));
    }
  }
  bmBookLevels.sort((a, b) => a - b);
  const bmMedianLevelUsd = bmBookLevels.length > 0 ? bmBookLevels[Math.floor(bmBookLevels.length / 2)] : 1000;
  const bmWallThresholdUsd = Math.max(bmMedianLevelUsd * 3.8, 3500);

  let majorBidWallNear = false;
  let majorAskWallNear = false;
  let majorBidWallUsd = 0;
  let majorAskWallUsd = 0;
  if (depth && Array.isArray(depth.bids) && Array.isArray(depth.asks)) {
    for (const [p, q] of depth.bids.slice(0, 12)) {
      const px = toNum(p);
      const usd = px * toNum(q);
      if (px > 0 && px <= price && (price - px) / price <= 0.0065 && usd >= bmWallThresholdUsd) {
        majorBidWallNear = true;
        if (usd > majorBidWallUsd) majorBidWallUsd = usd;
      }
    }
    for (const [p, q] of depth.asks.slice(0, 12)) {
      const px = toNum(p);
      const usd = px * toNum(q);
      if (px > 0 && px >= price && (px - price) / price <= 0.0065 && usd >= bmWallThresholdUsd) {
        majorAskWallNear = true;
        if (usd > majorAskWallUsd) majorAskWallUsd = usd;
      }
    }
  }

  let buyIcebergCount = 0;
  let sellIcebergCount = 0;
  let hasBuyIcebergNear = false;
  let hasSellIcebergNear = false;
  let upStopRunCount = 0;
  let downStopRunCount = 0;

  if (Array.isArray(trades) && trades.length >= 12) {
    const recentBmTrades = trades.slice(-250);
    const bmTickStep = Math.max(price * 0.00018, 1e-8);
    const bmDepthMap = new Map();
    if (depth && Array.isArray(depth.bids) && Array.isArray(depth.asks)) {
      for (const [p, q] of [...depth.bids.slice(0, 20), ...depth.asks.slice(0, 20)]) {
        const k = String(Math.round(toNum(p) / bmTickStep));
        bmDepthMap.set(k, (bmDepthMap.get(k) || 0) + toNum(p) * toNum(q));
      }
    }
    const avgTrUsd =
      recentBmTrades.reduce((s, t) => s + (toNum(t.quoteQty) || toNum(t.price) * toNum(t.qty)), 0) /
      Math.max(1, recentBmTrades.length);
    const byTick = new Map();
    for (const tr of recentBmTrades) {
      const px = toNum(tr.price);
      if (px <= 0) continue;
      const k = String(Math.round(px / bmTickStep));
      const cur = byTick.get(k) || { price: px, buyUsd: 0, sellUsd: 0, fills: 0 };
      const usd = toNum(tr.quoteQty) || px * toNum(tr.qty);
      if (tr.side === 'BUY') cur.buyUsd += usd;
      else cur.sellUsd += usd;
      cur.fills += 1;
      byTick.set(k, cur);
    }
    for (const [k, row] of byTick.entries()) {
      const visUsd = bmDepthMap.get(k) || bmWallThresholdUsd * 0.75;
      const isSellIceberg = row.buyUsd > row.sellUsd * 1.25 && price <= row.price * 1.0015;
      const isBuyIceberg = row.sellUsd > row.buyUsd * 1.25 && price >= row.price * 0.9985;
      if (!isSellIceberg && !isBuyIceberg) continue;
      const execUsd = Math.max(row.buyUsd, row.sellUsd);
      const ratio = visUsd > 0 ? execUsd / visUsd : 0;
      if (row.fills >= 5 && execUsd >= Math.max(avgTrUsd * 5, 3500) && ratio >= 1.35) {
        const nearEntry = Math.abs(row.price - price) / price <= 0.0065;
        if (isBuyIceberg) {
          buyIcebergCount += 1;
          if (nearEntry) hasBuyIcebergNear = true;
        } else {
          sellIcebergCount += 1;
          if (nearEntry) hasSellIcebergNear = true;
        }
      }
    }

    // Stop-Run Cascade detector (>=4 progressive sweeps within 2500ms)
    let streak = [];
    const flushBmStreak = () => {
      if (streak.length >= 4) {
        const p0 = toNum(streak[0].price);
        const p1 = toNum(streak[streak.length - 1].price);
        const movePct = p0 > 0 ? Math.abs(p1 - p0) / p0 : 0;
        const sweepUsd = streak.reduce((s, t) => s + (toNum(t.quoteQty) || toNum(t.price) * toNum(t.qty)), 0);
        if (movePct >= 0.00025 && sweepUsd >= Math.max(avgTrUsd * 5, 2500)) {
          if (streak[0].side === 'BUY') upStopRunCount += 1;
          else downStopRunCount += 1;
        }
      }
      streak = [];
    };
    for (const tr of recentBmTrades) {
      if (streak.length === 0) {
        streak.push(tr);
        continue;
      }
      const prev = streak[streak.length - 1];
      const sameDir = tr.side === prev.side;
      const withinWin = toNum(tr.time) - toNum(streak[0].time) <= 2500;
      const prog = tr.side === 'BUY' ? toNum(tr.price) >= toNum(prev.price) : toNum(tr.price) <= toNum(prev.price);
      if (sameDir && withinWin && prog) streak.push(tr);
      else {
        flushBmStreak();
        streak.push(tr);
      }
    }
    flushBmStreak();
  }

  // Bookmap SL-Protection Vetoes (only when dominant opposing resting wall + absorption/delta trap confirm directly at entry)
  if (!hardVeto && trades.length >= 12 && depth && Array.isArray(depth.bids) && Array.isArray(depth.asks)) {
    if (
      isLong &&
      majorAskWallNear &&
      majorAskWallUsd > majorBidWallUsd * 1.35 &&
      ((clusterDelta < 0 && domImbalancePct < 5) || (hasSellIcebergNear && domImbalancePct < -5))
    ) {
      hardVeto = true;
      vetoCode = 'BM_VETO_LONG_ASK_WALL_ICEBERG';
      vetoReason = `Bookmap blocked LONG: Dominant Ask Wall ($${Math.round(majorAskWallUsd)}) + selling pressure right above entry`;
    } else if (
      !isLong &&
      majorBidWallNear &&
      majorBidWallUsd > majorAskWallUsd * 1.35 &&
      ((clusterDelta > 0 && domImbalancePct > -5) || (hasBuyIcebergNear && domImbalancePct > 5))
    ) {
      hardVeto = true;
      vetoCode = 'BM_VETO_SHORT_BID_WALL_ICEBERG';
      vetoReason = `Bookmap blocked SHORT: Dominant Bid Wall ($${Math.round(majorBidWallUsd)}) + buy absorption right below entry`;
    }
  }

  let bookmapBonusPoints = 0;
  const bookmapTags = [];
  if (isLong) {
    if (buyIcebergCount > 0 || downStopRunCount > 0) {
      bookmapBonusPoints += 3;
      bookmapTags.push(buyIcebergCount > 0 ? 'BM Buy Iceberg' : 'BM Stop Sweep');
    }
    if (majorBidWallNear && !majorAskWallNear) {
      bookmapBonusPoints += 2;
      bookmapTags.push('BM Bid Wall');
    }
  } else {
    if (sellIcebergCount > 0 || upStopRunCount > 0) {
      bookmapBonusPoints += 3;
      bookmapTags.push(sellIcebergCount > 0 ? 'BM Sell Iceberg' : 'BM Stop Sweep');
    }
    if (majorAskWallNear && !majorBidWallNear) {
      bookmapBonusPoints += 2;
      bookmapTags.push('BM Ask Wall');
    }
  }

  // Compute Bonus Score (0 to +15 max: DeltaRiver 0..15 + Bookmap 0..5 clamped cleanly to 15)
  let bonusPoints = 0;
  const matchedTags = [];

  if (isLong) {
    if (runningCvd > 0 && cvdSlope >= 0) {
      bonusPoints += 5;
      matchedTags.push(cvdBullDiv ? 'Bull Delta Div' : 'CVD+');
    } else if (cvdBullDiv && clusterDelta > 0) {
      bonusPoints += 3;
      matchedTags.push('Bull Delta Div');
    } else if (clusterDelta > 0) {
      bonusPoints += 2;
      matchedTags.push('Delta+');
    }
    if ((nearPoc && price >= pocPrice * 0.992) || nearHvnSupport || nearDemandZone) {
      bonusPoints += 5;
      if (nearPoc && price >= pocPrice * 0.992) matchedTags.push('POC Support');
      else if (nearHvnSupport) matchedTags.push('HVN Support');
      else matchedTags.push('Demand Zone');
    }
    if (domImbalancePct >= 10 || (hasBidWall && clusterDelta >= 0)) {
      bonusPoints += 5;
      matchedTags.push(domImbalancePct >= 10 ? 'DOM Bullish' : 'Buyer Absorption');
    }
  } else {
    if (runningCvd < 0 && cvdSlope <= 0) {
      bonusPoints += 5;
      matchedTags.push(cvdBearDiv ? 'Bear Delta Div' : 'CVD-');
    } else if (cvdBearDiv && clusterDelta < 0) {
      bonusPoints += 3;
      matchedTags.push('Bear Delta Div');
    } else if (clusterDelta < 0) {
      bonusPoints += 2;
      matchedTags.push('Delta-');
    }
    if ((nearPoc && price <= pocPrice * 1.008) || nearHvnResist || nearSupplyZone) {
      bonusPoints += 5;
      if (nearPoc && price <= pocPrice * 1.008) matchedTags.push('POC Resist');
      else if (nearHvnResist) matchedTags.push('HVN Resist');
      else matchedTags.push('Supply Zone');
    }
    if (domImbalancePct <= -10 || (hasAskWall && clusterDelta <= 0)) {
      bonusPoints += 5;
      matchedTags.push(domImbalancePct <= -10 ? 'DOM Bearish' : 'Ask Wall');
    }
  }

  for (const bt of bookmapTags) {
    if (!matchedTags.includes(bt)) matchedTags.push(bt);
  }
  const drCoreBonus = bonusPoints;
  const clampedBonus = Math.max(0, Math.min(15, drCoreBonus + bookmapBonusPoints));
  const feedMode = stale ? 'STALE' : trades.length >= 10 ? 'LIVE' : 'TAKER';
  const tagsLabel = matchedTags.length > 0 ? matchedTags.join(', ') : 'No bonus confluence';

  return {
    bonusPoints: clampedBonus,
    drCoreBonus,
    maxBonus: 15,
    matchedTags,
    feedMode,
    stale: Boolean(stale),
    tradesSource,
    depthSource,
    cvd: Number(runningCvd.toFixed(2)),
    cvdSlope: Number(cvdSlope.toFixed(2)),
    cvdBullDiv,
    cvdBearDiv,
    fallingCvd,
    risingCvd,
    stackedBuyImbalance,
    stackedSellImbalance,
    hasBidWall,
    hasAskWall,
    hardVeto,
    vetoCode,
    vetoReason,
    longConfirmed,
    shortConfirmed,
    clusterDelta: Number(clusterDelta.toFixed(2)),
    domImbalancePct: Number(domImbalancePct.toFixed(1)),
    bookmap: {
      buyIcebergCount,
      sellIcebergCount,
      upStopRunCount,
      downStopRunCount,
      majorBidWallNear,
      majorAskWallNear,
      majorBidWallUsd: Math.round(majorBidWallUsd),
      majorAskWallUsd: Math.round(majorAskWallUsd),
      bookmapBonusPoints,
      bookmapTags
    },
    volumeProfile: {
      pocPrice,
      vahPrice,
      valPrice,
      hvnLevels,
      rows: accum.map((a) => ({
        priceMid: a.mid,
        totalVol: a.totalVol,
        inValueArea: a.mid >= valPrice && a.mid <= vahPrice,
        isPoc: Math.abs(a.mid - pocPrice) < step * 0.5
      }))
    },
    summaryLine: hardVeto
      ? `${vetoCode}: ${vetoReason}`
      : `DR +${clampedBonus} (${feedMode}) · ${tagsLabel}`
  };
}

/**
 * Convenience wrapper for bot_worker.js and scannerService.ts:
 * fetches lightweight live aggTrades + depth20 with safe timeout fallback and never throws.
 */
export async function evaluateDeltaRiverBonusSafe({ symbol, direction, livePrice, klines, timeoutMs = 3500 }) {
  try {
    const market = await fetchLightweightDeltaRiverMarketData(symbol, { timeoutMs });
    return computeDeltaRiverBonusFromSnapshot({
      direction,
      livePrice,
      klines,
      trades: market.trades,
      depth: market.depth,
      tradesSource: market.tradesSource,
      depthSource: market.depthSource,
      stale: market.stale
    });
  } catch {
    return computeDeltaRiverBonusFromSnapshot({
      direction,
      livePrice,
      klines,
      trades: [],
      depth: null,
      tradesSource: 'TAKER',
      depthSource: 'NONE',
      stale: true
    });
  }
}

/**
 * Bybit Linear public API fallback for Futures Funding Rate (%), Open Interest change (%),
 * and Account Long/Short Ratio — works cleanly inside geo-blocked GitHub Actions runners.
 */
export async function fetchBybitFuturesSentimentFallback(symbol, timeoutMs = 4500) {
  const cleanSym = String(symbol || '').trim().toUpperCase();
  const out = { fundingRatePct: null, oiChangePct: null, topLongShortRatio: null, source: null };
  if (!/^[A-Z0-9]{4,20}$/.test(cleanSym)) return out;

  const [tickerRes, oiRes, lsRes] = await Promise.allSettled([
    fetchJsonTimeout(`https://api.bybit.com/v5/market/tickers?category=linear&symbol=${encodeURIComponent(cleanSym)}`, timeoutMs),
    fetchJsonTimeout(`https://api.bybit.com/v5/market/open-interest?category=linear&symbol=${encodeURIComponent(cleanSym)}&intervalTime=15min&limit=5`, timeoutMs),
    fetchJsonTimeout(`https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=${encodeURIComponent(cleanSym)}&period=15min&limit=2`, timeoutMs)
  ]);

  if (tickerRes.status === 'fulfilled') {
    const item = tickerRes.value?.result?.list?.[0];
    const fr = Number(item?.fundingRate);
    if (Number.isFinite(fr)) {
      out.fundingRatePct = Number((fr * 100).toFixed(4));
      out.source = 'bybit-linear';
    }
  }
  if (oiRes.status === 'fulfilled') {
    const list = oiRes.value?.result?.list;
    if (Array.isArray(list) && list.length >= 2) {
      // Bybit returns newest first
      const newest = Number(list[0]?.openInterest);
      const oldest = Number(list[list.length - 1]?.openInterest);
      if (Number.isFinite(newest) && Number.isFinite(oldest) && oldest > 0) {
        out.oiChangePct = Number((((newest - oldest) / oldest) * 100).toFixed(2));
        out.source = 'bybit-linear';
      }
    }
  }
  if (lsRes.status === 'fulfilled') {
    const item = lsRes.value?.result?.list?.[0];
    const buyR = Number(item?.buyRatio);
    const sellR = Number(item?.sellRatio);
    if (Number.isFinite(buyR) && Number.isFinite(sellR) && sellR > 0) {
      out.topLongShortRatio = Number((buyR / sellR).toFixed(3));
      out.source = 'bybit-linear';
    }
  }
  return out;
}

/**
 * CoinGlass Pro Multi-Venue Live Derivatives Collector (Binance + Bybit + OKX + Gate.io + Bitget).
 * Pure public APIs with strict per-venue timeout and fail-open behavior inside geo-restricted runners.
 */
export async function fetchCoinglassFinalistIntel(symbol, timeoutMs = 3500) {
  const cleanSym = String(symbol || '').trim().toUpperCase();
  const baseAsset = cleanSym.replace(/USDT$/, '');
  const okxSwapId = `${baseAsset}-USDT-SWAP`;
  const gateContract = `${baseAsset}_USDT`;
  const empty = {
    symbol: cleanSym,
    avgFundingPct: null,
    binanceFundingPct: null,
    bybitFundingPct: null,
    okxFundingPct: null,
    aggregatedOiUsd: 0,
    oiChangePct: null,
    topLongShortRatio: null,
    takerBuySellRatio: null,
    sources: []
  };
  if (!/^[A-Z0-9]{4,20}$/.test(cleanSym)) return empty;

  const [
    bnPremRes,
    bnOiHistRes,
    bnTopLsRes,
    bnTakerRes,
    bybTickerRes,
    bybOiRes,
    bybLsRes,
    okxOiRes,
    okxFundRes,
    okxTakerRes,
    gateContractRes,
    bitgetTickerRes
  ] = await Promise.allSettled([
    fetchJsonTimeout(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${encodeURIComponent(cleanSym)}`, timeoutMs),
    fetchJsonTimeout(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${encodeURIComponent(cleanSym)}&period=15m&limit=6`, timeoutMs),
    fetchJsonTimeout(`https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=${encodeURIComponent(cleanSym)}&period=15m&limit=1`, timeoutMs),
    fetchJsonTimeout(`https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=${encodeURIComponent(cleanSym)}&period=15m&limit=2`, timeoutMs),
    fetchJsonTimeout(`https://api.bybit.com/v5/market/tickers?category=linear&symbol=${encodeURIComponent(cleanSym)}`, timeoutMs),
    fetchJsonTimeout(`https://api.bybit.com/v5/market/open-interest?category=linear&symbol=${encodeURIComponent(cleanSym)}&intervalTime=15min&limit=6`, timeoutMs),
    fetchJsonTimeout(`https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=${encodeURIComponent(cleanSym)}&period=15min&limit=1`, timeoutMs),
    fetchJsonTimeout(`https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${encodeURIComponent(okxSwapId)}`, timeoutMs),
    fetchJsonTimeout(`https://www.okx.com/api/v5/public/funding-rate?instId=${encodeURIComponent(okxSwapId)}`, timeoutMs),
    fetchJsonTimeout(`https://www.okx.com/api/v5/rubik/stat/taker-volume?ccy=${encodeURIComponent(baseAsset)}&instType=CONTRACTS&period=15m`, timeoutMs),
    fetchJsonTimeout(`https://api.gateio.ws/api/v4/futures/usdt/contracts/${encodeURIComponent(gateContract)}`, timeoutMs),
    fetchJsonTimeout(`https://api.bitget.com/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${encodeURIComponent(cleanSym)}`, timeoutMs)
  ]);

  const sources = [];
  const bnPrem = bnPremRes.status === 'fulfilled' ? bnPremRes.value : null;
  const binanceFundingPct =
    bnPrem?.lastFundingRate !== undefined && Number.isFinite(Number(bnPrem.lastFundingRate))
      ? Number((Number(bnPrem.lastFundingRate) * 100).toFixed(4))
      : null;
  if (binanceFundingPct !== null) sources.push('Binance');

  const bybTicker = bybTickerRes.status === 'fulfilled' ? bybTickerRes.value?.result?.list?.[0] : null;
  const bybitFundingPct =
    bybTicker?.fundingRate !== undefined && Number.isFinite(Number(bybTicker.fundingRate))
      ? Number((Number(bybTicker.fundingRate) * 100).toFixed(4))
      : null;
  const bybitOiUsd = bybTicker?.openInterestValue ? toNum(bybTicker.openInterestValue, 0) : 0;
  if (bybitFundingPct !== null || bybitOiUsd > 0) sources.push('Bybit');

  const okxFundRow = okxFundRes.status === 'fulfilled' ? okxFundRes.value?.data?.[0] : null;
  const okxFundingPct =
    okxFundRow?.fundingRate !== undefined && Number.isFinite(Number(okxFundRow.fundingRate))
      ? Number((Number(okxFundRow.fundingRate) * 100).toFixed(4))
      : null;
  const okxOiRow = okxOiRes.status === 'fulfilled' ? okxOiRes.value?.data?.[0] : null;
  const okxOiUsd = okxOiRow?.oiUsd ? toNum(okxOiRow.oiUsd, 0) : 0;
  if (okxFundingPct !== null || okxOiUsd > 0) sources.push('OKX');

  const gateRow = gateContractRes.status === 'fulfilled' ? gateContractRes.value : null;
  const gateFundingPct =
    gateRow?.funding_rate !== undefined && Number.isFinite(Number(gateRow.funding_rate))
      ? Number((Number(gateRow.funding_rate) * 100).toFixed(4))
      : null;
  const gateOiUsd =
    gateRow?.position_size && gateRow?.mark_price && gateRow?.quanto_multiplier
      ? toNum(gateRow.position_size, 0) * toNum(gateRow.quanto_multiplier, 1) * toNum(gateRow.mark_price, 0)
      : 0;
  if (gateFundingPct !== null || gateOiUsd > 0) sources.push('Gate.io');

  const bitgetRow = bitgetTickerRes.status === 'fulfilled' ? bitgetTickerRes.value?.data?.[0] : null;
  const bitgetFundingPct =
    bitgetRow?.fundingRate !== undefined && Number.isFinite(Number(bitgetRow.fundingRate))
      ? Number((Number(bitgetRow.fundingRate) * 100).toFixed(4))
      : null;
  const bitgetOiUsd =
    bitgetRow?.holdingAmount && bitgetRow?.lastPr
      ? toNum(bitgetRow.holdingAmount, 0) * toNum(bitgetRow.lastPr, 0)
      : 0;
  if (bitgetFundingPct !== null || bitgetOiUsd > 0) sources.push('Bitget');

  const fVals = [binanceFundingPct, bybitFundingPct, okxFundingPct, gateFundingPct, bitgetFundingPct].filter(
    (v) => v !== null && Number.isFinite(v)
  );
  const avgFundingPct = fVals.length > 0 ? Number((fVals.reduce((s, x) => s + x, 0) / fVals.length).toFixed(4)) : null;

  let bnOiUsd = 0;
  let oiChangePct = null;
  const bnOiHist = bnOiHistRes.status === 'fulfilled' && Array.isArray(bnOiHistRes.value) ? bnOiHistRes.value : [];
  if (bnOiHist.length >= 2) {
    const first = toNum(bnOiHist[0]?.sumOpenInterestValue || bnOiHist[0]?.sumOpenInterest, 0);
    const last = toNum(bnOiHist[bnOiHist.length - 1]?.sumOpenInterestValue || bnOiHist[bnOiHist.length - 1]?.sumOpenInterest, 0);
    bnOiUsd = toNum(bnOiHist[bnOiHist.length - 1]?.sumOpenInterestValue, 0);
    if (first > 0 && last > 0) oiChangePct = Number((((last - first) / first) * 100).toFixed(2));
  }
  if (oiChangePct === null && bybOiRes.status === 'fulfilled' && Array.isArray(bybOiRes.value?.result?.list)) {
    const list = bybOiRes.value.result.list;
    if (list.length >= 2) {
      const newest = toNum(list[0]?.openInterest, 0);
      const oldest = toNum(list[list.length - 1]?.openInterest, 0);
      if (oldest > 0 && newest > 0) oiChangePct = Number((((newest - oldest) / oldest) * 100).toFixed(2));
    }
  }

  let topLongShortRatio = null;
  const bnTopLs = bnTopLsRes.status === 'fulfilled' && Array.isArray(bnTopLsRes.value) ? bnTopLsRes.value[0] : null;
  if (bnTopLs?.longShortRatio && Number(bnTopLs.longShortRatio) > 0) {
    topLongShortRatio = Number(Number(bnTopLs.longShortRatio).toFixed(3));
  } else if (bybLsRes.status === 'fulfilled' && Array.isArray(bybLsRes.value?.result?.list) && bybLsRes.value.result.list[0]) {
    const row = bybLsRes.value.result.list[0];
    const b = toNum(row.buyRatio, 0);
    const s = toNum(row.sellRatio, 0);
    if (s > 0) topLongShortRatio = Number((b / s).toFixed(3));
  }

  let takerBuySellRatio = null;
  const bnTaker = bnTakerRes.status === 'fulfilled' && Array.isArray(bnTakerRes.value) ? bnTakerRes.value : [];
  if (bnTaker.length > 0) {
    const latest = bnTaker[bnTaker.length - 1];
    const r = toNum(latest?.buySellRatio, 0);
    if (r > 0) takerBuySellRatio = Number(r.toFixed(3));
  } else if (okxTakerRes.status === 'fulfilled' && Array.isArray(okxTakerRes.value?.data) && okxTakerRes.value.data.length > 0) {
    const row = okxTakerRes.value.data[0];
    // OKX rubik taker-volume row: [ts, sellVol, buyVol]
    const sellVol = toNum(row?.[1], 0);
    const buyVol = toNum(row?.[2], 0);
    if (sellVol > 0 && buyVol > 0) takerBuySellRatio = Number((buyVol / sellVol).toFixed(3));
  }

  return {
    symbol: cleanSym,
    avgFundingPct,
    binanceFundingPct,
    bybitFundingPct,
    okxFundingPct,
    gateFundingPct,
    bitgetFundingPct,
    aggregatedOiUsd: Math.round(bnOiUsd + bybitOiUsd + okxOiUsd + gateOiUsd + bitgetOiUsd),
    oiChangePct,
    topLongShortRatio,
    takerBuySellRatio,
    sources
  };
}

/**
 * CoinGlass Pro Unswept Liquidation Map Magnet & SL-Trap Evaluator.
 */
export function evaluateCoinGlassLiqAndDerivatives({
  direction,
  livePrice,
  klines,
  intel = null
}) {
  const isLong = String(direction || '').toUpperCase() === 'LONG';
  const bars = normalizeDeltaRiverKlines(klines).slice(-96);
  const px = toNum(livePrice, bars[bars.length - 1]?.close || 0);

  if (bars.length < 10 || px <= 0) {
    return {
      magnetBias: 'BALANCED',
      totalLongLiqUsd: 0,
      totalShortLiqUsd: 0,
      longSlZoneUsd: 0,
      shortSlZoneUsd: 0,
      bonusPoints: 0,
      hardVeto: false,
      vetoCode: null,
      vetoReason: null,
      tags: []
    };
  }

  const tierDefs = [
    { dist: 0.0095, weight: 0.16 },
    { dist: 0.019, weight: 0.28 },
    { dist: 0.038, weight: 0.34 },
    { dist: 0.095, weight: 0.22 }
  ];
  const ls = intel?.topLongShortRatio > 0 ? intel.topLongShortRatio : 1.05;
  const longShare = Math.min(0.75, Math.max(0.25, ls / (1 + ls)));
  const shortShare = 1 - longShare;
  const effectiveOi = Math.max(
    toNum(intel?.aggregatedOiUsd, 0),
    bars.reduce((s, b) => s + b.volume * b.close, 0) * 0.25
  );
  const totVol = Math.max(1e-9, bars.reduce((s, b) => s + b.volume, 0));

  let totalLongLiqUsd = 0;
  let totalShortLiqUsd = 0;
  let longSlZoneUsd = 0;
  let shortSlZoneUsd = 0;

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const barShare = b.volume / totVol;
    const isPivotLow = i >= 2 && i < bars.length - 2 && b.low <= bars[i - 1].low && b.low <= bars[i + 1].low;
    const isPivotHigh = i >= 2 && i < bars.length - 2 && b.high >= bars[i - 1].high && b.high >= bars[i + 1].high;
    const poolCap = effectiveOi * 0.38 * barShare * (isPivotLow || isPivotHigh ? 1.55 : 0.85);
    const anchor = (b.open + b.close + b.high + b.low) / 4;

    for (const td of tierDefs) {
      const longLiqPx = anchor * (1 - td.dist);
      if (longLiqPx < px) {
        let swept = false;
        for (let j = i + 1; j < bars.length; j++) {
          if (bars[j].low <= longLiqPx) {
            swept = true;
            break;
          }
        }
        if (!swept) {
          const usd = poolCap * longShare * td.weight;
          totalLongLiqUsd += usd;
          const distPct = ((px - longLiqPx) / px) * 100;
          if (distPct >= 0.35 && distPct <= 1.25) longSlZoneUsd += usd;
        }
      }

      const shortLiqPx = anchor * (1 + td.dist);
      if (shortLiqPx > px) {
        let swept = false;
        for (let j = i + 1; j < bars.length; j++) {
          if (bars[j].high >= shortLiqPx) {
            swept = true;
            break;
          }
        }
        if (!swept) {
          const usd = poolCap * shortShare * td.weight;
          totalShortLiqUsd += usd;
          const distPct = ((shortLiqPx - px) / px) * 100;
          if (distPct >= 0.35 && distPct <= 1.25) shortSlZoneUsd += usd;
        }
      }
    }
  }

  let magnetBias = 'BALANCED';
  if (totalShortLiqUsd > totalLongLiqUsd * 1.18) magnetBias = 'SHORT_SQUEEZE_MAGNET';
  else if (totalLongLiqUsd > totalShortLiqUsd * 1.18) magnetBias = 'LONG_FLUSH_MAGNET';

  let hardVeto = false;
  let vetoCode = null;
  let vetoReason = null;
  const avgFund = intel?.avgFundingPct ?? null;
  const takerRatio = intel?.takerBuySellRatio ?? null;
  const oiChg = intel?.oiChangePct ?? null;

  if (avgFund !== null) {
    if (isLong && avgFund >= 0.035) {
      hardVeto = true;
      vetoCode = 'CG_VETO_CROWDED_FUNDING';
      vetoReason = `CoinGlass blocked LONG: Multi-venue funding +${avgFund}% crowded`;
    } else if (!isLong && avgFund <= -0.035) {
      hardVeto = true;
      vetoCode = 'CG_VETO_CROWDED_FUNDING';
      vetoReason = `CoinGlass blocked SHORT: Multi-venue funding ${avgFund}% crowded`;
    }
  }

  if (!hardVeto && isLong && magnetBias === 'LONG_FLUSH_MAGNET' && longSlZoneUsd > shortSlZoneUsd * 1.85) {
    if ((takerRatio !== null && takerRatio < 0.92) && (avgFund !== null && avgFund > 0.012)) {
      hardVeto = true;
      vetoCode = 'CG_VETO_LONG_FLUSH_TRAP';
      vetoReason = `CoinGlass blocked LONG: Heavy -0.9% Long-Flush SL pool + weak taker (${takerRatio}) & +${avgFund}% funding`;
    }
  } else if (!hardVeto && !isLong && magnetBias === 'SHORT_SQUEEZE_MAGNET' && shortSlZoneUsd > longSlZoneUsd * 1.85) {
    if ((takerRatio !== null && takerRatio > 1.08) && (avgFund !== null && avgFund < -0.012)) {
      hardVeto = true;
      vetoCode = 'CG_VETO_SHORT_SQUEEZE_TRAP';
      vetoReason = `CoinGlass blocked SHORT: Heavy +0.9% Short-Squeeze SL pool + strong taker (${takerRatio}) & ${avgFund}% funding`;
    }
  }

  let bonusPoints = 0;
  const tags = [];
  if (isLong && magnetBias === 'SHORT_SQUEEZE_MAGNET') {
    bonusPoints += 4;
    tags.push('CG Squeeze Magnet');
  } else if (!isLong && magnetBias === 'LONG_FLUSH_MAGNET') {
    bonusPoints += 4;
    tags.push('CG Flush Magnet');
  }

  if (oiChg !== null && oiChg >= 0.35) {
    bonusPoints += 2;
    tags.push(`OI +${oiChg.toFixed(1)}%`);
  }

  if (takerRatio !== null) {
    if (isLong && takerRatio >= 1.05) {
      bonusPoints += 2;
      tags.push(`Taker ${takerRatio.toFixed(2)}`);
    } else if (!isLong && takerRatio <= 0.95) {
      bonusPoints += 2;
      tags.push(`Taker ${takerRatio.toFixed(2)}`);
    }
  }

  return {
    magnetBias,
    totalLongLiqUsd: Math.round(totalLongLiqUsd),
    totalShortLiqUsd: Math.round(totalShortLiqUsd),
    longSlZoneUsd: Math.round(longSlZoneUsd),
    shortSlZoneUsd: Math.round(shortSlZoneUsd),
    avgFundingPct: avgFund,
    oiChangePct: oiChg,
    takerBuySellRatio: takerRatio,
    topLongShortRatio: intel?.topLongShortRatio ?? null,
    aggregatedOiUsd: intel?.aggregatedOiUsd ?? 0,
    sources: intel?.sources || [],
    bonusPoints,
    hardVeto,
    vetoCode,
    vetoReason,
    tags
  };
}

/**
 * Full Triad Finalist Verification (DeltaRiver + Bookmap Global+ + CoinGlass Pro)
 * Runs parallel public exchange fetches for candidate pairs and returns unified bonus + veto guard.
 */
export async function evaluateTriadFinalistSafe({
  symbol,
  direction,
  livePrice,
  klines,
  timeoutMs = 3500
}) {
  const [marketRes, cgIntelRes] = await Promise.allSettled([
    fetchLightweightDeltaRiverMarketData(symbol, { timeoutMs }),
    fetchCoinglassFinalistIntel(symbol, timeoutMs)
  ]);

  const market =
    marketRes.status === 'fulfilled'
      ? marketRes.value
      : { trades: [], depth: null, tradesSource: 'TAKER', depthSource: 'NONE', stale: true };
  const cgIntel = cgIntelRes.status === 'fulfilled' ? cgIntelRes.value : null;

  const drAndBm = computeDeltaRiverBonusFromSnapshot({
    direction,
    livePrice,
    klines,
    trades: market.trades,
    depth: market.depth,
    tradesSource: market.tradesSource,
    depthSource: market.depthSource,
    stale: market.stale
  });

  const cg = evaluateCoinGlassLiqAndDerivatives({
    direction,
    livePrice,
    klines,
    intel: cgIntel
  });

  const hardVeto = Boolean(drAndBm.hardVeto || cg.hardVeto);
  const vetoCode = drAndBm.hardVeto ? drAndBm.vetoCode : cg.hardVeto ? cg.vetoCode : null;
  const vetoReason = drAndBm.hardVeto ? drAndBm.vetoReason : cg.hardVeto ? cg.vetoReason : null;

  const combinedTags = [...drAndBm.matchedTags];
  for (const t of cg.tags) {
    if (!combinedTags.includes(t)) combinedTags.push(t);
  }

  const triadBonusPoints = Math.max(0, Math.min(20, (drAndBm.bonusPoints || 0) + (cg.bonusPoints || 0)));
  const clampedDisplayBonus = Math.max(0, Math.min(15, triadBonusPoints));

  const drConfirmed = (drAndBm.drCoreBonus || 0) >= 5;
  const bmConfirmed = (drAndBm.bookmap?.bookmapBonusPoints || 0) >= 2;
  const cgConfirmed = (cg.bonusPoints || 0) >= 2;
  const confirmedPillars = (drConfirmed ? 1 : 0) + (bmConfirmed ? 1 : 0) + (cgConfirmed ? 1 : 0);

  return {
    ...drAndBm,
    bonusPoints: clampedDisplayBonus,
    triadBonusPoints,
    confirmedPillars,
    matchedTags: combinedTags.slice(0, 6),
    hardVeto,
    vetoCode,
    vetoReason,
    coinglass: cg,
    summaryLine: hardVeto
      ? `${vetoCode}: ${vetoReason}`
      : `Triad +${triadBonusPoints} (${drAndBm.feedMode}, ${confirmedPillars}/3) · ${combinedTags.slice(0, 5).join(', ') || 'Verified'}`
  };
}

