/**
 * Shared Triad Order-Flow, Liquidity & Derivatives Verification Engine (TRIAD_V3)
 *
 * Unifies:
 *   1. DeltaRiver (Volume Profile POC/VAH/VAL/HVN, Naked nPOC magnet, CVD + 20-bar CVD + Slope,
 *      CVD Divergence, Stacked Imbalance, Unfinished Auction, Cluster Search Climax, Tape Velocity)
 *   2. Bookmap Global+ (50-level MBO Depth, Real Order Count, Iceberg Asymmetry, Stop-Run Cascades,
 *      Whale Volume Dots, Spread bps Health, Directional Absorption Score)
 *   3. CoinGlass Pro (Multi-venue Binance + Bybit + OKX + Gate.io + Bitget Funding/APR Spread,
 *      OI History & Change %, Long/Short Ratio Crowding, Taker Buy/Sell Ratio, Real Liquidation Prints
 *      & Expanded Unswept SL-Magnet Zones 0.35%..2.20%)
 *
 * Used by BOTH:
 *   - bot_worker.js (GitHub Actions + Supabase Classic Scanner)
 *   - worker/scannerService.ts (Server-side TypeScript Scanner)
 *   - src/engine/deltaRiverEngine.ts (re-exported for parity)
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

  const [tradesRes, depthRes] = await Promise.allSettled([
    (async () => {
      for (const host of BINANCE_SPOT_HOSTS) {
        const d = await fetchJsonTimeout(`${host}/api/v3/aggTrades?symbol=${encodeURIComponent(cleanSym)}&limit=300`, timeoutMs);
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
      const f = await fetchJsonTimeout(`https://fapi.binance.com/fapi/v1/aggTrades?symbol=${encodeURIComponent(cleanSym)}&limit=300`, timeoutMs);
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
        `https://api.bybit.com/v5/market/recent-trade?category=linear&symbol=${encodeURIComponent(cleanSym)}&limit=250`,
        timeoutMs
      );
      const bList = Array.isArray(by?.result?.list) ? by.result.list : [];
      if (bList.length > 0) {
        return {
          source: 'bybit-linear',
          list: bList
            .map((t) => {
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
            .sort((a, b) => a.time - b.time)
        };
      }
      if (cleanSym.endsWith('USDT')) {
        const base = cleanSym.replace(/USDT$/, '');
        const [okx, ctVal] = await Promise.all([
          fetchJsonTimeout(
            `https://www.okx.com/api/v5/market/trades?instId=${encodeURIComponent(okxInstId)}&limit=300`,
            timeoutMs
          ),
          getOkxSwapCtVal(okxInstId, timeoutMs)
        ]);
        const oList = Array.isArray(okx?.data) ? okx.data : [];
        if (oList.length > 0) {
          return {
            source: 'okx-swap',
            list: oList
              .map((t) => {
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
              .sort((a, b) => a.time - b.time)
          };
        }
        const gateTrades = await fetchJsonTimeout(
          `https://api.gateio.ws/api/v4/futures/usdt/trades?contract=${encodeURIComponent(`${base}_USDT`)}&limit=200`,
          timeoutMs
        );
        if (Array.isArray(gateTrades) && gateTrades.length > 0) {
          return {
            source: 'gate-futures',
            list: gateTrades
              .map((t) => {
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
              .sort((a, b) => a.time - b.time)
          };
        }
        const bg = await fetchJsonTimeout(
          `https://api.bitget.com/api/v2/mix/market/fills?productType=USDT-FUTURES&symbol=${encodeURIComponent(cleanSym)}&limit=150`,
          timeoutMs
        );
        const bgList = Array.isArray(bg?.data) ? bg.data : [];
        if (bgList.length > 0) {
          return {
            source: 'bitget-futures',
            list: bgList
              .map((t) => {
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
              .sort((a, b) => a.time - b.time)
          };
        }
      }
      return null;
    })(),
    (async () => {
      for (const host of BINANCE_SPOT_HOSTS) {
        const d = await fetchJsonTimeout(`${host}/api/v3/depth?symbol=${encodeURIComponent(cleanSym)}&limit=50`, timeoutMs);
        if (Array.isArray(d?.bids) && Array.isArray(d?.asks) && d.bids.length > 0 && d.asks.length > 0) {
          return {
            source: 'binance-spot',
            bids: d.bids.map((r) => [toNum(r[0]), toNum(r[1])]),
            asks: d.asks.map((r) => [toNum(r[0]), toNum(r[1])]),
            ts: Date.now()
          };
        }
      }
      const f = await fetchJsonTimeout(`https://fapi.binance.com/fapi/v1/depth?symbol=${encodeURIComponent(cleanSym)}&limit=50`, timeoutMs);
      if (Array.isArray(f?.bids) && Array.isArray(f?.asks) && f.bids.length > 0 && f.asks.length > 0) {
        return {
          source: 'binance-futures',
          bids: f.bids.map((r) => [toNum(r[0]), toNum(r[1])]),
          asks: f.asks.map((r) => [toNum(r[0]), toNum(r[1])]),
          ts: Date.now()
        };
      }
      const by = await fetchJsonTimeout(
        `https://api.bybit.com/v5/market/orderbook?category=linear&symbol=${encodeURIComponent(cleanSym)}&limit=50`,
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
        // OKX books returns [price, qty, liqOrders, realOrderCount] — true MBO queue counts!
        const [okxBook, ctVal] = await Promise.all([
          fetchJsonTimeout(
            `https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(okxInstId)}&sz=50`,
            timeoutMs
          ),
          getOkxSwapCtVal(okxInstId, timeoutMs)
        ]);
        const ob = Array.isArray(okxBook?.data) ? okxBook.data[0] : null;
        if (Array.isArray(ob?.bids) && Array.isArray(ob?.asks) && ob.bids.length > 0 && ob.asks.length > 0) {
          return {
            source: 'okx-swap',
            bids: ob.bids.map((r) => [toNum(r[0]), toNum(r[1]) * ctVal, Math.max(1, toNum(r[3], 1))]),
            asks: ob.asks.map((r) => [toNum(r[0]), toNum(r[1]) * ctVal, Math.max(1, toNum(r[3], 1))]),
            ts: toNum(ob.ts, Date.now())
          };
        }
        const gateBook = await fetchJsonTimeout(
          `https://api.gateio.ws/api/v4/futures/usdt/order_book?contract=${encodeURIComponent(`${base}_USDT`)}&limit=30`,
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
 * Computes DeltaRiver (POC/VAH/VAL/HVN/nPOC, CVD, Divergence, Stacked Imbalance, Unfinished Auction,
 * Cluster Search Climax, Tape Velocity) + Bookmap Global+ (50-level MBO, Iceberg Asymmetry, Stop-Run
 * Cascades, Whale Volume Dots, Spread bps, Absorption Score).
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
      drCoreBonus: 0,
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
      hardVeto: false,
      vetoCode: null,
      vetoReason: null,
      longConfirmed: false,
      shortConfirmed: false,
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

  // 1B. Naked POC (nPOC) Untested Prior-Session Magnet Detection
  let nakedPocPrice = null;
  let nakedPocOpposing = false;
  if (bars.length >= 45) {
    const priorBars = bars.slice(0, bars.length - 20);
    const recentCheck = bars.slice(bars.length - 20);
    const ppHigh = Math.max(...priorBars.map((b) => b.high));
    const ppLow = Math.min(...priorBars.map((b) => b.low));
    const ppStep = Math.max((ppHigh - ppLow) / 18, price * 0.0005);
    const ppBins = new Array(18).fill(0);
    for (const b of priorBars) {
      const mid = (b.high + b.low + b.close) / 3;
      const idx = Math.max(0, Math.min(17, Math.floor((mid - ppLow) / ppStep)));
      ppBins[idx] += b.volume;
    }
    let bestPp = 0;
    for (let i = 1; i < ppBins.length; i++) if (ppBins[i] > ppBins[bestPp]) bestPp = i;
    const candNpoc = ppLow + (bestPp + 0.5) * ppStep;
    const touchedRecently = recentCheck.some((b) => b.low <= candNpoc && b.high >= candNpoc);
    if (!touchedRecently && candNpoc > 0) {
      nakedPocPrice = candNpoc;
      const distPct = ((price - candNpoc) / price) * 100;
      if (isLong && distPct >= 0.45 && distPct <= 2.4) nakedPocOpposing = true;
      if (!isLong && distPct <= -0.45 && distPct >= -2.4) nakedPocOpposing = true;
    }
  }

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
  let tapeBuyUsd = 0;
  let tapeSellUsd = 0;
  let tapeVelocityTps = 0;
  let whaleBuyUsd = 0;
  let whaleSellUsd = 0;
  let whaleCount = 0;

  if (Array.isArray(trades) && trades.length >= 10) {
    const avgTrUsd =
      trades.reduce((s, t) => s + (toNum(t.quoteQty) || toNum(t.price) * toNum(t.qty)), 0) /
      Math.max(1, trades.length);
    const whaleFloorUsd = Math.max(avgTrUsd * 3.5, 1800);
    for (const t of trades) {
      const q = toNum(t.qty);
      const usd = toNum(t.quoteQty) || toNum(t.price) * q;
      if (t.side === 'BUY') {
        liveTradeDelta += q;
        tapeBuyUsd += usd;
        if (usd >= whaleFloorUsd) {
          whaleBuyUsd += usd;
          whaleCount += 1;
        }
      } else {
        liveTradeDelta -= q;
        tapeSellUsd += usd;
        if (usd >= whaleFloorUsd) {
          whaleSellUsd += usd;
          whaleCount += 1;
        }
      }
    }
    const tail = trades.slice(-60);
    const dtMs = Math.max(1000, toNum(tail[tail.length - 1]?.time) - toNum(tail[0]?.time));
    tapeVelocityTps = Number((tail.length / (dtMs / 1000)).toFixed(2));
  }
  const clusterDelta = trades.length >= 10 ? liveTradeDelta : cvdSeries[cvdSeries.length - 1].barDelta;
  const tapeSkewPct =
    tapeBuyUsd + tapeSellUsd > 0 ? ((tapeBuyUsd - tapeSellUsd) / (tapeBuyUsd + tapeSellUsd)) * 100 : 0;

  // 2B. Unfinished Auction (Delta Finish) & Cluster Search Climax Absorption Bar
  const lastBar = bars[bars.length - 1];
  const lastRange = Math.max(lastBar.high - lastBar.low, price * 0.0001);
  const lastClosePos = (lastBar.close - lastBar.low) / lastRange;
  const lastBuyRatio = lastBar.volume > 0 ? lastBar.takerBuyBaseVol / lastBar.volume : 0.5;
  const volTail = bars.slice(-21, -1);
  const avgVol20 = volTail.length > 0 ? volTail.reduce((s, b) => s + b.volume, 0) / volTail.length : lastBar.volume;
  const climaxVol = avgVol20 > 0 && lastBar.volume >= avgVol20 * 2.2;
  const unfinishedHighAuction = lastClosePos >= 0.92 && lastBuyRatio <= 0.44;
  const unfinishedLowAuction = lastClosePos <= 0.08 && lastBuyRatio >= 0.56;
  const buyingClimaxTrap = climaxVol && lastClosePos <= 0.38 && lastBar.close <= lastBar.open;
  const sellingClimaxTrap = climaxVol && lastClosePos >= 0.62 && lastBar.close >= lastBar.open;

  // Check swing CVD divergence (last 90 bars split)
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

  // 4. DOM Imbalance, Spread bps, MBO Institutional Queue & Large Wall Check
  let domImbalancePct = 0;
  let spreadBps = 0;
  let hasBidWall = false;
  let hasAskWall = false;
  let mboInstBidUsd = 0;
  let mboInstAskUsd = 0;
  if (depth && Array.isArray(depth.bids) && Array.isArray(depth.asks) && depth.bids.length > 0 && depth.asks.length > 0) {
    const bids = depth.bids.slice(0, 35);
    const asks = depth.asks.slice(0, 35);
    const bestBid = toNum(bids[0]?.[0], price);
    const bestAsk = toNum(asks[0]?.[0], price);
    if (bestBid > 0 && bestAsk >= bestBid) {
      spreadBps = Number((((bestAsk - bestBid) / price) * 10_000).toFixed(2));
    }
    const top20Bids = bids.slice(0, 20);
    const top20Asks = asks.slice(0, 20);
    const bidUsd = top20Bids.reduce((s, r) => s + toNum(r[0]) * toNum(r[1]), 0);
    const askUsd = top20Asks.reduce((s, r) => s + toNum(r[0]) * toNum(r[1]), 0);
    const avgBid = top20Bids.reduce((s, r) => s + toNum(r[1]), 0) / Math.max(1, top20Bids.length);
    const avgAsk = top20Asks.reduce((s, r) => s + toNum(r[1]), 0) / Math.max(1, top20Asks.length);
    hasBidWall = top20Bids.slice(0, 6).some((r) => toNum(r[1]) >= avgBid * 3.2);
    hasAskWall = top20Asks.slice(0, 6).some((r) => toNum(r[1]) >= avgAsk * 3.2);
    domImbalancePct = bidUsd + askUsd > 0 ? ((bidUsd - askUsd) / (bidUsd + askUsd)) * 100 : 0;

    // Institutional queue detection (when OKX real order count r[2] is available)
    const allLevelsUsd = [...top20Bids, ...top20Asks].map((r) => toNum(r[0]) * toNum(r[1])).sort((a, b) => a - b);
    const medUsd = allLevelsUsd.length > 0 ? allLevelsUsd[Math.floor(allLevelsUsd.length / 2)] : 1000;
    for (const r of top20Bids) {
      const usd = toNum(r[0]) * toNum(r[1]);
      const ordCnt = Math.max(1, toNum(r[2], 2));
      if (usd >= medUsd * 2.5 && usd / ordCnt >= medUsd * 1.4) mboInstBidUsd += usd;
    }
    for (const r of top20Asks) {
      const usd = toNum(r[0]) * toNum(r[1]);
      const ordCnt = Math.max(1, toNum(r[2], 2));
      if (usd >= medUsd * 2.5 && usd / ordCnt >= medUsd * 1.4) mboInstAskUsd += usd;
    }
  }

  // 5. Recent CVD slope + Recent 20-bar CVD window + Stacked Imbalance detection
  const cvdTail = cvdSeries.slice(-5);
  const cvdSlope = cvdTail.length >= 2 ? cvdTail[cvdTail.length - 1].cvd - cvdTail[0].cvd : 0;
  const recentWindow20 = cvdSeries.slice(-20);
  const recentCvd = recentWindow20.reduce((s, r) => s + r.barDelta, 0);
  const fallingCvd = cvdSlope < 0 || clusterDelta < 0;
  const risingCvd = cvdSlope > 0 || clusterDelta > 0;
  // Meaningful opposing pressure — ignore tiny ±1%–3% order-book flickers!
  const hasLiveTape = Array.isArray(trades) && trades.length >= 20;
  const opposingBearPressure =
    (fallingCvd && (hasLiveTape ? tapeSkewPct < -6 : recentCvd < 0)) ||
    domImbalancePct < -10.0;
  const opposingBullPressure =
    (risingCvd && (hasLiveTape ? tapeSkewPct > 6 : recentCvd > 0)) ||
    domImbalancePct > 10.0;
  const wallBearConfirm = (cvdSlope < 0 && clusterDelta < 0) || domImbalancePct < -12.0;
  const wallBullConfirm = (cvdSlope > 0 && clusterDelta > 0) || domImbalancePct > 12.0;

  let stackedBuyImbalance = false;
  let stackedSellImbalance = false;
  const recentBarsForStack = bars.slice(-3);
  if (Array.isArray(trades) && trades.length >= 25) {
    const recentPrices = trades.slice(-120);
    const totalTapeQty = recentPrices.reduce((s, t) => s + toNum(t.qty), 0);
    const minBucketQty = totalTapeQty * 0.03; // Filter out stray 1-trade noise buckets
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
      if (tBuckets[i].buy >= minBucketQty && prevSell > 0 && tBuckets[i].buy >= prevSell * 3.0) {
        conBuy += 1;
        if (conBuy >= 2) stackedBuyImbalance = true;
      } else {
        conBuy = 0;
      }
      if (tBuckets[i].sell >= minBucketQty && nextBuy > 0 && tBuckets[i].sell >= nextBuy * 3.0) {
        conSell += 1;
        if (conSell >= 2) stackedSellImbalance = true;
      } else {
        conSell = 0;
      }
    }
  } else if (recentBarsForStack.length >= 2) {
    const buyDominantBars = recentBarsForStack.filter((b) => b.volume > 0 && b.takerBuyBaseVol / b.volume >= 0.75).length;
    const sellDominantBars = recentBarsForStack.filter((b) => b.volume > 0 && b.takerBuyBaseVol / b.volume <= 0.25).length;
    stackedBuyImbalance = buyDominantBars >= 2;
    stackedSellImbalance = sellDominantBars >= 2;
  }

  // 6. Hard Order-Flow Vetoes, Value Area Extension & Symmetric Confirmation
  // Fix: initialize BOTH flags to false so LONG never falsely logs shortConfirmed: true (and vice versa)
  let hardVeto = false;
  let vetoCode = null;
  let vetoReason = null;
  let shortConfirmed = false;
  let longConfirmed = false;

  // Matched to -25% SL / +12% TP policy at 5x leverage (+2.5% target / -5.0% SL spot move)
  const MAX_POC_DIST_PCT = 0.042;

  if (isLong) {
    const liveBuyerFlow = (hasLiveTape && tapeSkewPct >= 6) || clusterDelta > 0;
    const hasPosRecentCvd = (recentCvd > 0 || runningCvd > 0) && cvdSlope >= 0;
    const hasFreshReclaimFlow = (cvdSlope > 0 || tapeSkewPct >= 6) && liveBuyerFlow && domImbalancePct >= -4.0;
    const strongBidAbsorption = domImbalancePct >= 10 && (clusterDelta > 0 || tapeSkewPct >= 0);
    longConfirmed = !(stackedSellImbalance && opposingBearPressure) && (
      hasPosRecentCvd || hasFreshReclaimFlow || strongBidAbsorption || (nearPoc && domImbalancePct >= 4)
    );

    if (stackedSellImbalance && opposingBearPressure) {
      hardVeto = true;
      vetoCode = 'DR_VETO_LONG_STACKED_SELL';
      vetoReason = 'Blocked LONG: Validated stacked sell imbalance with strong opposing flow';
    } else if (hasAskWall && wallBearConfirm) {
      hardVeto = true;
      vetoCode = 'DR_VETO_LONG_ASK_WALL';
      vetoReason = 'Blocked LONG: Dominant Ask Wall directly above entry with active selling flow';
    } else if (recentCvd < 0 && clusterDelta < 0 && cvdSlope <= 0 && tapeSkewPct < -6) {
      hardVeto = true;
      vetoCode = 'DR_VETO_LONG_NEG_FLOW';
      vetoReason = `Blocked LONG: Both CVD (${recentCvd.toFixed(0)}) and live tape (${tapeSkewPct.toFixed(1)}%) are strongly negative`;
    } else if (buyingClimaxTrap) {
      hardVeto = true;
      vetoCode = 'DR_VETO_LONG_BUY_CLIMAX';
      vetoReason = 'Blocked LONG: Cluster Search buying-climax exhaustion bar detected';
    } else if (pocPrice > 0 && (price - pocPrice) / pocPrice > MAX_POC_DIST_PCT) {
      hardVeto = true;
      vetoCode = 'DR_VETO_LONG_SL_ABOVE_POC';
      vetoReason = `Blocked LONG: Parabolic extension +${(((price - pocPrice) / pocPrice) * 100).toFixed(2)}% above POC ($${pocPrice.toFixed(6)})`;
    } else if (!longConfirmed) {
      hardVeto = true;
      vetoCode = 'DR_LONG_UNCONFIRMED';
      vetoReason = `Blocked LONG: Insufficient bullish order flow (CVD=${runningCvd.toFixed(0)}, Tape=${tapeSkewPct.toFixed(1)}%, Delta=${clusterDelta.toFixed(0)}, DOM=${domImbalancePct.toFixed(1)}%)`;
    }
  } else {
    const pocHvnSupplyRejection =
      (nearPoc && price <= pocPrice * 1.008) || nearHvnResist || nearSupplyZone;
    const liveSellerFlow = (hasLiveTape && tapeSkewPct <= -6) || clusterDelta < 0;
    const cvdNeg = recentCvd < 0 || (clusterDelta < 0 && cvdSlope <= 0) || (hasLiveTape && tapeSkewPct <= -6);
    const bearishOrderFlowOrDom =
      domImbalancePct <= -3 ||
      (hasLiveTape && tapeSkewPct <= -6) ||
      (pocHvnSupplyRejection && domImbalancePct <= 5) ||
      (cvdSlope < 0 && clusterDelta < 0) ||
      (runningCvd < 0 && liveSellerFlow && domImbalancePct <= 5);
    shortConfirmed = !(stackedBuyImbalance && opposingBullPressure) && cvdNeg && bearishOrderFlowOrDom;

    if (stackedBuyImbalance && opposingBullPressure) {
      hardVeto = true;
      vetoCode = 'DR_VETO_SHORT_STACKED_BUY';
      vetoReason = 'Blocked SHORT: Validated stacked buy imbalance with strong opposing flow (squeeze risk)';
    } else if (hasBidWall && nearDemandZone && wallBullConfirm) {
      hardVeto = true;
      vetoCode = 'DR_VETO_SHORT_ABSORPTION';
      vetoReason = 'Blocked SHORT: Dominant Bid Wall absorption at Demand zone with active buying flow';
    } else if (sellingClimaxTrap) {
      hardVeto = true;
      vetoCode = 'DR_VETO_SHORT_SELL_CLIMAX';
      vetoReason = 'Blocked SHORT: Cluster Search selling-climax exhaustion bar detected';
    } else if (pocPrice > 0 && (pocPrice - price) / pocPrice > MAX_POC_DIST_PCT) {
      hardVeto = true;
      vetoCode = 'DR_VETO_SHORT_SL_BELOW_POC';
      vetoReason = `Blocked SHORT: Parabolic extension -${(((pocPrice - price) / pocPrice) * 100).toFixed(2)}% below POC ($${pocPrice.toFixed(6)})`;
    } else if (!shortConfirmed) {
      hardVeto = true;
      vetoCode = 'DR_SHORT_UNCONFIRMED';
      vetoReason = `Blocked SHORT: Needs negative flow/tape (${cvdNeg ? 'OK' : 'NO'}) & bearish DOM/Supply (${bearishOrderFlowOrDom ? 'OK' : 'NO'})`;
    }
  }

  // 6B. Bookmap Global+ Layer: Iceberg Asymmetry, Stop-Run Cascades, Whale Dots, Spread & MBO Walls
  const bmBookLevels = [];
  if (depth && Array.isArray(depth.bids) && Array.isArray(depth.asks)) {
    for (const r of depth.bids.slice(0, 30)) {
      if (toNum(r[0]) > 0 && toNum(r[1]) > 0) bmBookLevels.push(toNum(r[0]) * toNum(r[1]));
    }
    for (const r of depth.asks.slice(0, 30)) {
      if (toNum(r[0]) > 0 && toNum(r[1]) > 0) bmBookLevels.push(toNum(r[0]) * toNum(r[1]));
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
    for (const r of depth.bids.slice(0, 18)) {
      const px = toNum(r[0]);
      const usd = px * toNum(r[1]);
      if (px > 0 && px <= price && (price - px) / price <= 0.0085 && usd >= bmWallThresholdUsd) {
        majorBidWallNear = true;
        if (usd > majorBidWallUsd) majorBidWallUsd = usd;
      }
    }
    for (const r of depth.asks.slice(0, 18)) {
      const px = toNum(r[0]);
      const usd = px * toNum(r[1]);
      if (px > 0 && px >= price && (px - price) / price <= 0.0085 && usd >= bmWallThresholdUsd) {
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
    const recentBmTrades = trades.slice(-300);
    const bmTickStep = Math.max(price * 0.00018, 1e-8);
    const bmDepthMap = new Map();
    if (depth && Array.isArray(depth.bids) && Array.isArray(depth.asks)) {
      for (const r of [...depth.bids.slice(0, 30), ...depth.asks.slice(0, 30)]) {
        const k = String(Math.round(toNum(r[0]) / bmTickStep));
        bmDepthMap.set(k, (bmDepthMap.get(k) || 0) + toNum(r[0]) * toNum(r[1]));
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
      // Require institutional absorption scale so 5 tiny fills never trigger a false iceberg veto
      if (row.fills >= 8 && execUsd >= Math.max(avgTrUsd * 8, 8000) && ratio >= 1.85) {
        const nearEntry = Math.abs(row.price - price) / price <= 0.0085;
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

  // Directional Bookmap Absorption Score (-100..+100)
  const whaleDenom = Math.max(1, whaleBuyUsd + whaleSellUsd);
  const whaleBiasPct = whaleCount > 0 ? Number((((whaleBuyUsd - whaleSellUsd) / whaleDenom) * 100).toFixed(1)) : 0;
  const wallDenom = Math.max(1, majorBidWallUsd + majorAskWallUsd);
  const wallBias = majorBidWallUsd + majorAskWallUsd > 0 ? (majorBidWallUsd - majorAskWallUsd) / wallDenom : 0;
  const icebergBias =
    buyIcebergCount + sellIcebergCount > 0
      ? (buyIcebergCount - sellIcebergCount) / (buyIcebergCount + sellIcebergCount)
      : 0;
  const absorptionScore = Math.round(
    Math.max(-100, Math.min(100, icebergBias * 45 + wallBias * 30 + (domImbalancePct / 100) * 15 + (whaleBiasPct / 100) * 10))
  );

  // Bookmap SL-Protection Vetoes (tightened to catch opposing iceberg asymmetry + wide spreads)
  if (!hardVeto && trades.length >= 12 && depth && Array.isArray(depth.bids) && Array.isArray(depth.asks)) {
    if (spreadBps >= 22) {
      hardVeto = true;
      vetoCode = 'BM_VETO_WIDE_SPREAD';
      vetoReason = `Bookmap blocked ${isLong ? 'LONG' : 'SHORT'}: Illiquid spread ${spreadBps.toFixed(1)} bps (SL wick risk)`;
    } else if (
      isLong &&
      majorAskWallNear &&
      majorAskWallUsd > majorBidWallUsd * 1.35 &&
      ((clusterDelta < 0 && domImbalancePct < 5) || (hasSellIcebergNear && domImbalancePct < -2) || runningCvd < 0)
    ) {
      hardVeto = true;
      vetoCode = 'BM_VETO_LONG_ASK_WALL_ICEBERG';
      vetoReason = `Bookmap blocked LONG: Dominant Ask Wall ($${Math.round(majorAskWallUsd)}) + selling pressure right above entry`;
    } else if (
      isLong &&
      sellIcebergCount >= 1 &&
      buyIcebergCount === 0 &&
      (sellIcebergCount >= 2 || (domImbalancePct < -6 && tapeSkewPct < -5) || whaleSellUsd > whaleBuyUsd * 1.5)
    ) {
      hardVeto = true;
      vetoCode = 'BM_VETO_LONG_SELL_ICEBERG';
      vetoReason = `Bookmap blocked LONG: ${sellIcebergCount} institutional Sell Iceberg(s) with opposing pressure`;
    } else if (
      !isLong &&
      majorBidWallNear &&
      majorBidWallUsd > majorAskWallUsd * 1.35 &&
      ((clusterDelta > 0 && domImbalancePct > -5) || (hasBuyIcebergNear && domImbalancePct > 2) || runningCvd > 0)
    ) {
      hardVeto = true;
      vetoCode = 'BM_VETO_SHORT_BID_WALL_ICEBERG';
      vetoReason = `Bookmap blocked SHORT: Dominant Bid Wall ($${Math.round(majorBidWallUsd)}) + buy absorption right below entry`;
    } else if (
      !isLong &&
      buyIcebergCount >= 1 &&
      sellIcebergCount === 0 &&
      (buyIcebergCount >= 2 || (domImbalancePct > 6 && tapeSkewPct > 5) || whaleBuyUsd > whaleSellUsd * 1.5)
    ) {
      hardVeto = true;
      vetoCode = 'BM_VETO_SHORT_BUY_ICEBERG';
      vetoReason = `Bookmap blocked SHORT: ${buyIcebergCount} institutional Buy Iceberg(s) with opposing pressure`;
    }
  }

  // Bookmap Pillar Score (0..5 pts)
  let bookmapBonusPoints = 0;
  const bookmapTags = [];
  if (isLong) {
    if ((buyIcebergCount > 0 && sellIcebergCount === 0) || downStopRunCount > 0) {
      bookmapBonusPoints += 2;
      bookmapTags.push(buyIcebergCount > 0 ? 'BM Buy Iceberg' : 'BM Stop Sweep');
    }
    if ((majorBidWallNear && !majorAskWallNear) || (mboInstBidUsd > mboInstAskUsd * 1.4 && mboInstBidUsd > 0)) {
      bookmapBonusPoints += 2;
      bookmapTags.push(majorBidWallNear ? 'BM Bid Wall' : 'BM MBO Bid');
    }
    if ((whaleCount >= 2 && whaleBuyUsd >= whaleSellUsd * 1.25) || (absorptionScore >= 20 && spreadBps <= 12)) {
      bookmapBonusPoints += 1;
      bookmapTags.push(whaleBuyUsd >= whaleSellUsd * 1.25 ? 'BM Whale Buy' : 'BM Absorption+');
    }
  } else {
    if ((sellIcebergCount > 0 && buyIcebergCount === 0) || upStopRunCount > 0) {
      bookmapBonusPoints += 2;
      bookmapTags.push(sellIcebergCount > 0 ? 'BM Sell Iceberg' : 'BM Stop Sweep');
    }
    if ((majorAskWallNear && !majorBidWallNear) || (mboInstAskUsd > mboInstBidUsd * 1.4 && mboInstAskUsd > 0)) {
      bookmapBonusPoints += 2;
      bookmapTags.push(majorAskWallNear ? 'BM Ask Wall' : 'BM MBO Ask');
    }
    if ((whaleCount >= 2 && whaleSellUsd >= whaleBuyUsd * 1.25) || (absorptionScore <= -20 && spreadBps <= 12)) {
      bookmapBonusPoints += 1;
      bookmapTags.push(whaleSellUsd >= whaleBuyUsd * 1.25 ? 'BM Whale Sell' : 'BM Absorption-');
    }
  }

  // DeltaRiver Core Pillar Score (0..10 pts) — NEVER award points against opposing wall/stacked flow!
  let drCoreBonus = 0;
  const matchedTags = [];
  const drBlockedByConflict = isLong
    ? (stackedSellImbalance && opposingBearPressure) || (hasAskWall && domImbalancePct < -12)
    : (stackedBuyImbalance && opposingBullPressure) || (hasBidWall && domImbalancePct > 12);

  if (!drBlockedByConflict) {
    if (isLong) {
      if (runningCvd > 0 && cvdSlope >= 0) {
        drCoreBonus += 4;
        matchedTags.push(cvdBullDiv ? 'Bull Delta Div' : 'CVD+');
      } else if (cvdBullDiv && clusterDelta > 0) {
        drCoreBonus += 3;
        matchedTags.push('Bull Delta Div');
      } else if (clusterDelta > 0 && runningCvd >= 0) {
        drCoreBonus += 2;
        matchedTags.push('Delta+');
      }
      if (((nearPoc && price >= pocPrice * 0.992) || nearHvnSupport || nearDemandZone) && !nakedPocOpposing && (runningCvd >= 0 || domImbalancePct >= 0)) {
        drCoreBonus += 3;
        if (nearPoc && price >= pocPrice * 0.992) matchedTags.push('POC Support');
        else if (nearHvnSupport) matchedTags.push('HVN Support');
        else matchedTags.push('Demand Zone');
      }
      if (domImbalancePct >= 8 || (hasBidWall && clusterDelta >= 0)) {
        drCoreBonus += 2;
        matchedTags.push(domImbalancePct >= 8 ? 'DOM Bullish' : 'Buyer Absorption');
      }
      if (tapeSkewPct >= 8 && !unfinishedHighAuction && !buyingClimaxTrap) {
        drCoreBonus += 1;
        matchedTags.push('Tape Buy+');
      }
    } else {
      if (runningCvd < 0 && cvdSlope <= 0) {
        drCoreBonus += 4;
        matchedTags.push(cvdBearDiv ? 'Bear Delta Div' : 'CVD-');
      } else if (cvdBearDiv && clusterDelta < 0) {
        drCoreBonus += 3;
        matchedTags.push('Bear Delta Div');
      } else if (clusterDelta < 0 && runningCvd <= 0) {
        drCoreBonus += 2;
        matchedTags.push('Delta-');
      }
      if (((nearPoc && price <= pocPrice * 1.008) || nearHvnResist || nearSupplyZone) && !nakedPocOpposing && (runningCvd <= 0 || domImbalancePct <= 0)) {
        drCoreBonus += 3;
        if (nearPoc && price <= pocPrice * 1.008) matchedTags.push('POC Resist');
        else if (nearHvnResist) matchedTags.push('HVN Resist');
        else matchedTags.push('Supply Zone');
      }
      if (domImbalancePct <= -8 || (hasAskWall && clusterDelta <= 0)) {
        drCoreBonus += 2;
        matchedTags.push(domImbalancePct <= -8 ? 'DOM Bearish' : 'Ask Wall');
      }
      if (tapeSkewPct <= -8 && !unfinishedLowAuction && !sellingClimaxTrap) {
        drCoreBonus += 1;
        matchedTags.push('Tape Sell-');
      }
    }
  }

  for (const bt of bookmapTags) {
    if (!matchedTags.includes(bt)) matchedTags.push(bt);
  }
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
    unfinishedHighAuction,
    unfinishedLowAuction,
    buyingClimaxTrap,
    sellingClimaxTrap,
    nakedPocPrice,
    nakedPocOpposing,
    tapeVelocityTps,
    tapeSkewPct: Number(tapeSkewPct.toFixed(1)),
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
      spreadBps,
      whaleBuyUsd: Math.round(whaleBuyUsd),
      whaleSellUsd: Math.round(whaleSellUsd),
      whaleBiasPct,
      absorptionScore,
      mboInstBidUsd: Math.round(mboInstBidUsd),
      mboInstAskUsd: Math.round(mboInstAskUsd),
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
      : `DR +${drCoreBonus} / BM +${bookmapBonusPoints} (${feedMode}) · ${tagsLabel}`
  };
}

/**
 * Convenience wrapper for bot_worker.js and scannerService.ts.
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
 * and Account Long/Short Ratio.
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
 * Includes verified OKX period=5m taker/LS/OI-history and Gate.io contract_stats fallbacks so
 * oiChangePct, topLongShortRatio, takerBuySellRatio, and real liquidation USD work even when
 * Binance and Bybit are geo-blocked inside CI runners.
 */
export async function fetchCoinglassFinalistIntel(symbol, timeoutMs = 3500) {
  const cleanSym = String(symbol || '').trim().toUpperCase();
  const baseAsset = cleanSym.replace(/USDT$/, '');
  const okxSwapId = `${baseAsset}-USDT-SWAP`;
  const gateContract = `${baseAsset}_USDT`;
  const empty = {
    symbol: cleanSym,
    avgFundingPct: null,
    fundingSpreadAprPct: null,
    binanceFundingPct: null,
    bybitFundingPct: null,
    okxFundingPct: null,
    gateFundingPct: null,
    bitgetFundingPct: null,
    aggregatedOiUsd: 0,
    oiChangePct: null,
    topLongShortRatio: null,
    takerBuySellRatio: null,
    recentLongLiqUsd: 0,
    recentShortLiqUsd: 0,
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
    okxOiHistRes,
    okxFundRes,
    okxTakerRes,
    okxLsRes,
    gateContractRes,
    gateStatsRes,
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
    fetchJsonTimeout(`https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history?instId=${encodeURIComponent(okxSwapId)}&period=15m&limit=6`, timeoutMs),
    fetchJsonTimeout(`https://www.okx.com/api/v5/public/funding-rate?instId=${encodeURIComponent(okxSwapId)}`, timeoutMs),
    // OKX rubik taker-volume supports ONLY [5m, 1H, 1D] — period=15m previously returned HTTP 400!
    fetchJsonTimeout(`https://www.okx.com/api/v5/rubik/stat/taker-volume?ccy=${encodeURIComponent(baseAsset)}&instType=CONTRACTS&period=5m`, timeoutMs),
    fetchJsonTimeout(`https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${encodeURIComponent(baseAsset)}&period=5m`, timeoutMs),
    fetchJsonTimeout(`https://api.gateio.ws/api/v4/futures/usdt/contracts/${encodeURIComponent(gateContract)}`, timeoutMs),
    fetchJsonTimeout(`https://api.gateio.ws/api/v4/futures/usdt/contract_stats?contract=${encodeURIComponent(gateContract)}&interval=15m&limit=6`, timeoutMs),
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
  const fundingSpreadAprPct =
    fVals.length >= 2
      ? Number(((Math.max(...fVals) - Math.min(...fVals)) * 3 * 365).toFixed(1))
      : null;

  // OI change % fallback chain: Binance -> Bybit -> OKX open-interest-history -> Gate.io contract_stats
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
  if (oiChangePct === null && okxOiHistRes.status === 'fulfilled' && Array.isArray(okxOiHistRes.value?.data)) {
    const list = okxOiHistRes.value.data; // newest first: [ts, oiContracts, oiCcy, oiUsd]
    if (list.length >= 2) {
      const newest = toNum(list[0]?.[3] || list[0]?.[2], 0);
      const oldest = toNum(list[list.length - 1]?.[3] || list[list.length - 1]?.[2], 0);
      if (oldest > 0 && newest > 0) oiChangePct = Number((((newest - oldest) / oldest) * 100).toFixed(2));
    }
  }
  const gateStats = gateStatsRes.status === 'fulfilled' && Array.isArray(gateStatsRes.value) ? gateStatsRes.value : [];
  if (oiChangePct === null && gateStats.length >= 2) {
    const oldest = toNum(gateStats[0]?.open_interest_usd || gateStats[0]?.open_interest, 0);
    const newest = toNum(gateStats[gateStats.length - 1]?.open_interest_usd || gateStats[gateStats.length - 1]?.open_interest, 0);
    if (oldest > 0 && newest > 0) oiChangePct = Number((((newest - oldest) / oldest) * 100).toFixed(2));
  }

  // Real liquidation flush prints from Gate.io contract_stats
  let recentLongLiqUsd = 0;
  let recentShortLiqUsd = 0;
  for (const row of gateStats.slice(-4)) {
    recentLongLiqUsd += toNum(row?.long_liq_usd, 0);
    recentShortLiqUsd += toNum(row?.short_liq_usd, 0);
  }

  // Top Long/Short ratio fallback chain: Binance -> Bybit -> Gate.io top_lsr_size -> OKX long-short-account-ratio
  let topLongShortRatio = null;
  const bnTopLs = bnTopLsRes.status === 'fulfilled' && Array.isArray(bnTopLsRes.value) ? bnTopLsRes.value[0] : null;
  if (bnTopLs?.longShortRatio && Number(bnTopLs.longShortRatio) > 0) {
    topLongShortRatio = Number(Number(bnTopLs.longShortRatio).toFixed(3));
  } else if (bybLsRes.status === 'fulfilled' && Array.isArray(bybLsRes.value?.result?.list) && bybLsRes.value.result.list[0]) {
    const row = bybLsRes.value.result.list[0];
    const b = toNum(row.buyRatio, 0);
    const s = toNum(row.sellRatio, 0);
    if (s > 0) topLongShortRatio = Number((b / s).toFixed(3));
  } else if (gateStats.length > 0) {
    const latestGate = gateStats[gateStats.length - 1];
    const topLs = toNum(latestGate?.top_lsr_size, 0);
    if (topLs > 0) topLongShortRatio = Number(topLs.toFixed(3));
  }
  if (topLongShortRatio === null && okxLsRes.status === 'fulfilled' && Array.isArray(okxLsRes.value?.data) && okxLsRes.value.data.length > 0) {
    const ratioVal = toNum(okxLsRes.value.data[0]?.[1], 0);
    if (ratioVal > 0) topLongShortRatio = Number(ratioVal.toFixed(3));
  }

  // Taker Buy/Sell ratio fallback chain: Binance -> OKX (sum of last 3 x 5m = true 15m!) -> Gate.io lsr_taker
  let takerBuySellRatio = null;
  const bnTaker = bnTakerRes.status === 'fulfilled' && Array.isArray(bnTakerRes.value) ? bnTakerRes.value : [];
  if (bnTaker.length > 0) {
    const latest = bnTaker[bnTaker.length - 1];
    const r = toNum(latest?.buySellRatio, 0);
    if (r > 0) takerBuySellRatio = Number(r.toFixed(3));
  } else if (okxTakerRes.status === 'fulfilled' && Array.isArray(okxTakerRes.value?.data) && okxTakerRes.value.data.length > 0) {
    // OKX rubik taker-volume row: [ts, sellVol, buyVol], newest first; aggregate 3x5m = 15m window
    const slice = okxTakerRes.value.data.slice(0, 3);
    const sellVol = slice.reduce((s, r) => s + toNum(r?.[1], 0), 0);
    const buyVol = slice.reduce((s, r) => s + toNum(r?.[2], 0), 0);
    if (sellVol > 0 && buyVol > 0) takerBuySellRatio = Number((buyVol / sellVol).toFixed(3));
  }
  if (takerBuySellRatio === null && gateStats.length > 0) {
    for (let i = gateStats.length - 1; i >= 0; i--) {
      const r = toNum(gateStats[i]?.lsr_taker, 0);
      if (r > 0) {
        takerBuySellRatio = Number(r.toFixed(3));
        break;
      }
    }
  }

  return {
    symbol: cleanSym,
    avgFundingPct,
    fundingSpreadAprPct,
    binanceFundingPct,
    bybitFundingPct,
    okxFundingPct,
    gateFundingPct,
    bitgetFundingPct,
    aggregatedOiUsd: Math.round(bnOiUsd + bybitOiUsd + okxOiUsd + gateOiUsd + bitgetOiUsd),
    oiChangePct,
    topLongShortRatio,
    takerBuySellRatio,
    recentLongLiqUsd: Math.round(recentLongLiqUsd),
    recentShortLiqUsd: Math.round(recentShortLiqUsd),
    sources
  };
}

/**
 * CoinGlass Pro Unswept Liquidation Map Magnet, Real Liquidation Prints, Crowding & SL-Trap Evaluator.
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
      recentLongLiqUsd: toNum(intel?.recentLongLiqUsd, 0),
      recentShortLiqUsd: toNum(intel?.recentShortLiqUsd, 0),
      fundingSpreadAprPct: intel?.fundingSpreadAprPct ?? null,
      longShortCrowdingBias: 'NEUTRAL',
      avgFundingPct: intel?.avgFundingPct ?? null,
      oiChangePct: intel?.oiChangePct ?? null,
      takerBuySellRatio: intel?.takerBuySellRatio ?? null,
      topLongShortRatio: intel?.topLongShortRatio ?? null,
      aggregatedOiUsd: intel?.aggregatedOiUsd ?? 0,
      sources: intel?.sources || [],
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
  // Cap structural L/S share to [0.42, 0.58] so crypto's persistent 1.5-2.3 long bias
  // does NOT permanently skew every single coin's SL zone 3x-5x against LONG setups!
  const ls = intel?.topLongShortRatio > 0 ? intel.topLongShortRatio : 1.05;
  const longShare = Math.min(0.58, Math.max(0.42, ls / (1 + ls)));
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
          // Expanded to 0.35%..2.20% to cover actual 5x SL (-1.50% spot)
          if (distPct >= 0.35 && distPct <= 2.20) longSlZoneUsd += usd;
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
          if (distPct >= 0.35 && distPct <= 2.20) shortSlZoneUsd += usd;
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
  const topLs = intel?.topLongShortRatio ?? null;
  const recentLongLiqUsd = toNum(intel?.recentLongLiqUsd, 0);
  const recentShortLiqUsd = toNum(intel?.recentShortLiqUsd, 0);

  // Calibrated to crypto futures baseline where 1.6-2.3 L/S is normal on liquid majors
  const longShortCrowdingBias =
    topLs !== null && topLs >= 2.6 ? 'CROWDED_LONG' : topLs !== null && topLs <= 0.38 ? 'CROWDED_SHORT' : 'NEUTRAL';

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

  if (!hardVeto && isLong && longShortCrowdingBias === 'CROWDED_LONG' && (avgFund === null || avgFund >= 0.01 || magnetBias === 'LONG_FLUSH_MAGNET')) {
    hardVeto = true;
    vetoCode = 'CG_VETO_CROWDED_LS';
    vetoReason = `CoinGlass blocked LONG: Crowded longs (L/S ${topLs}) prone to flush`;
  } else if (!hardVeto && !isLong && longShortCrowdingBias === 'CROWDED_SHORT' && (avgFund === null || avgFund <= -0.01 || magnetBias === 'SHORT_SQUEEZE_MAGNET')) {
    hardVeto = true;
    vetoCode = 'CG_VETO_CROWDED_LS';
    vetoReason = `CoinGlass blocked SHORT: Crowded shorts (L/S ${topLs}) prone to squeeze`;
  }

  // Tightened liquidation magnet veto — catches heavy flush/squeeze traps even if Binance taker/funding is missing!
  if (!hardVeto && isLong && magnetBias === 'LONG_FLUSH_MAGNET') {
    const heavyTotalSkew = totalLongLiqUsd >= totalShortLiqUsd * 1.6;
    const heavyNearSlPool = longSlZoneUsd > shortSlZoneUsd * 1.5 && longSlZoneUsd > 0;
    const weakTakerOrFund = (takerRatio !== null && takerRatio < 0.96) || (avgFund !== null && avgFund >= 0.008);
    if ((heavyTotalSkew && weakTakerOrFund) || (heavyNearSlPool && (takerRatio === null || takerRatio < 0.95) && (avgFund === null || avgFund >= 0.009))) {
      hardVeto = true;
      vetoCode = 'CG_VETO_LONG_FLUSH_TRAP';
      vetoReason = `CoinGlass blocked LONG: ${totalShortLiqUsd > 0 ? (totalLongLiqUsd / totalShortLiqUsd).toFixed(1) : '2+'}× Long-Flush liq magnet below entry (fund=${avgFund ?? 'n/a'}%, taker=${takerRatio ?? 'n/a'})`;
    }
  } else if (!hardVeto && !isLong && magnetBias === 'SHORT_SQUEEZE_MAGNET') {
    const heavyTotalSkew = totalShortLiqUsd >= totalLongLiqUsd * 1.6;
    const heavyNearSlPool = shortSlZoneUsd > longSlZoneUsd * 1.5 && shortSlZoneUsd > 0;
    const strongTakerOrFund = (takerRatio !== null && takerRatio > 1.04) || (avgFund !== null && avgFund <= -0.008);
    if ((heavyTotalSkew && strongTakerOrFund) || (heavyNearSlPool && (takerRatio === null || takerRatio > 1.05) && (avgFund === null || avgFund <= -0.009))) {
      hardVeto = true;
      vetoCode = 'CG_VETO_SHORT_SQUEEZE_TRAP';
      vetoReason = `CoinGlass blocked SHORT: ${totalLongLiqUsd > 0 ? (totalShortLiqUsd / totalLongLiqUsd).toFixed(1) : '2+'}× Short-Squeeze liq magnet above entry (fund=${avgFund ?? 'n/a'}%, taker=${takerRatio ?? 'n/a'})`;
    }
  }

  // Local SL-Zone Skew Guard — requires extreme 2.8x structural skew PLUS weak taker/funding confirmation
  if (
    !hardVeto &&
    isLong &&
    longSlZoneUsd >= 250_000 &&
    longSlZoneUsd >= Math.max(shortSlZoneUsd, 1) * 2.8 &&
    ((takerRatio !== null && takerRatio < 0.92) || (avgFund !== null && avgFund >= 0.015))
  ) {
    hardVeto = true;
    vetoCode = 'CG_VETO_LONG_SL_POOL_SKEW';
    vetoReason = `CoinGlass blocked LONG: Local SL zone has ${(longSlZoneUsd / Math.max(shortSlZoneUsd, 1)).toFixed(1)}× more long liqs with weak taker/high funding`;
  } else if (
    !hardVeto &&
    !isLong &&
    shortSlZoneUsd >= 250_000 &&
    shortSlZoneUsd >= Math.max(longSlZoneUsd, 1) * 2.8 &&
    ((takerRatio !== null && takerRatio > 1.08) || (avgFund !== null && avgFund <= -0.015))
  ) {
    hardVeto = true;
    vetoCode = 'CG_VETO_SHORT_SL_POOL_SKEW';
    vetoReason = `CoinGlass blocked SHORT: Local SL zone has ${(shortSlZoneUsd / Math.max(longSlZoneUsd, 1)).toFixed(1)}× more short liqs with strong taker/negative funding`;
  }

  // Real Gate.io liquidation cascade guard
  if (!hardVeto && isLong && recentLongLiqUsd >= 25_000 && recentLongLiqUsd > recentShortLiqUsd * 2.5) {
    hardVeto = true;
    vetoCode = 'CG_VETO_ACTIVE_LONG_FLUSH';
    vetoReason = `CoinGlass blocked LONG: Active long liquidations ($${Math.round(recentLongLiqUsd).toLocaleString()}) outweigh shorts`;
  } else if (!hardVeto && !isLong && recentShortLiqUsd >= 25_000 && recentShortLiqUsd > recentLongLiqUsd * 2.5) {
    hardVeto = true;
    vetoCode = 'CG_VETO_ACTIVE_SHORT_SQUEEZE';
    vetoReason = `CoinGlass blocked SHORT: Active short liquidations ($${Math.round(recentShortLiqUsd).toLocaleString()}) outweigh longs`;
  }

  // Extreme taker imbalance guard (ignores minor 15m noise prints)
  if (!hardVeto && isLong && takerRatio !== null && takerRatio > 0 && takerRatio < 0.65) {
    hardVeto = true;
    vetoCode = 'CG_VETO_LONG_WEAK_TAKER';
    vetoReason = `CoinGlass blocked LONG: Weak taker buy/sell ratio (${takerRatio})`;
  } else if (!hardVeto && !isLong && takerRatio !== null && takerRatio > 1.50) {
    hardVeto = true;
    vetoCode = 'CG_VETO_SHORT_STRONG_TAKER';
    vetoReason = `CoinGlass blocked SHORT: Strong buyer taker ratio (${takerRatio})`;
  }
  if (!hardVeto && isLong && oiChg !== null && oiChg < -0.25 && (takerRatio === null || takerRatio < 1.0)) {
    hardVeto = true;
    vetoCode = 'CG_VETO_LONG_OI_OUTFLOW';
    vetoReason = `CoinGlass blocked LONG: Declining OI (${oiChg}%) without buyer taker dominance`;
  } else if (!hardVeto && !isLong && oiChg !== null && oiChg < -0.25 && (takerRatio === null || takerRatio > 1.0)) {
    hardVeto = true;
    vetoCode = 'CG_VETO_SHORT_OI_OUTFLOW';
    vetoReason = `CoinGlass blocked SHORT: Declining OI (${oiChg}%) without seller taker dominance`;
  }

  // Reject non-crypto/commodity tickers returning zero real futures derivatives telemetry
  if (!hardVeto && intel && oiChg === null && takerRatio === null && toNum(intel.aggregatedOiUsd, 0) <= 0) {
    hardVeto = true;
    vetoCode = 'CG_VETO_NO_DERIVATIVES_DATA';
    vetoReason = `CoinGlass blocked ${isLong ? 'LONG' : 'SHORT'}: Missing futures OI/taker telemetry`;
  }

  // CoinGlass Pillar Score (0..5 pts)
  let bonusPoints = 0;
  const tags = [];
  if (isLong && magnetBias === 'SHORT_SQUEEZE_MAGNET') {
    bonusPoints += 2;
    tags.push('CG Squeeze Magnet');
  } else if (!isLong && magnetBias === 'LONG_FLUSH_MAGNET') {
    bonusPoints += 2;
    tags.push('CG Flush Magnet');
  }

  if (oiChg !== null && oiChg >= 0.25) {
    bonusPoints += 1;
    tags.push(`OI +${oiChg.toFixed(1)}%`);
  }

  if (takerRatio !== null) {
    if (isLong && takerRatio >= 1.05) {
      bonusPoints += 1;
      tags.push(`Taker ${takerRatio.toFixed(2)}`);
    } else if (!isLong && takerRatio <= 0.95) {
      bonusPoints += 1;
      tags.push(`Taker ${takerRatio.toFixed(2)}`);
    }
  }

  if (avgFund !== null) {
    if (isLong && avgFund <= 0.012 && longShortCrowdingBias !== 'CROWDED_LONG') {
      bonusPoints += 1;
      tags.push(`Fund ${avgFund.toFixed(3)}%`);
    } else if (!isLong && avgFund >= -0.012 && longShortCrowdingBias !== 'CROWDED_SHORT') {
      bonusPoints += 1;
      tags.push(`Fund ${avgFund.toFixed(3)}%`);
    }
  }

  return {
    magnetBias,
    totalLongLiqUsd: Math.round(totalLongLiqUsd),
    totalShortLiqUsd: Math.round(totalShortLiqUsd),
    longSlZoneUsd: Math.round(longSlZoneUsd),
    shortSlZoneUsd: Math.round(shortSlZoneUsd),
    recentLongLiqUsd: Math.round(recentLongLiqUsd),
    recentShortLiqUsd: Math.round(recentShortLiqUsd),
    fundingSpreadAprPct: intel?.fundingSpreadAprPct ?? null,
    longShortCrowdingBias,
    avgFundingPct: avgFund,
    oiChangePct: oiChg,
    takerBuySellRatio: takerRatio,
    topLongShortRatio: topLs,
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
 * Full Triad Finalist Verification (DeltaRiver + Bookmap Global+ + CoinGlass Pro — TRIAD_V3)
 * Runs parallel public exchange fetches for candidate pairs and returns unified bonus + veto guard.
 */
export async function evaluateTriadFinalistSafe({
  symbol,
  direction,
  livePrice,
  klines,
  timeoutMs = 3500
}) {
  const isLong = String(direction || '').toUpperCase() === 'LONG';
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

  // Rebalanced Triad score: DeltaRiver (0..10) + Bookmap (0..5) + CoinGlass (0..5) = 0..20
  const triadBonusPoints = Math.max(
    0,
    Math.min(20, (drAndBm.drCoreBonus || 0) + (drAndBm.bookmap?.bookmapBonusPoints || 0) + (cg.bonusPoints || 0))
  );
  const clampedDisplayBonus = Math.max(0, Math.min(15, triadBonusPoints));

  // Strict pillar confirmation — no opposing signals allowed to count as confirmed!
  const drConfirmed =
    (drAndBm.drCoreBonus || 0) >= 5 &&
    (isLong ? !drAndBm.stackedSellImbalance && drAndBm.longConfirmed : !drAndBm.stackedBuyImbalance && drAndBm.shortConfirmed);
  const bmConfirmed =
    (drAndBm.bookmap?.bookmapBonusPoints || 0) >= 2 &&
    (isLong
      ? (drAndBm.bookmap?.sellIcebergCount || 0) === 0
      : (drAndBm.bookmap?.buyIcebergCount || 0) === 0);
  const localSlBalanced = isLong
    ? cg.longSlZoneUsd < Math.max(cg.shortSlZoneUsd, 1) * 2.2
    : cg.shortSlZoneUsd < Math.max(cg.longSlZoneUsd, 1) * 2.2;
  const cgConfirmed =
    (cg.bonusPoints || 0) >= 2 &&
    (isLong ? cg.magnetBias !== 'LONG_FLUSH_MAGNET' || cg.bonusPoints >= 3 : cg.magnetBias !== 'SHORT_SQUEEZE_MAGNET' || cg.bonusPoints >= 3) &&
    localSlBalanced;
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
