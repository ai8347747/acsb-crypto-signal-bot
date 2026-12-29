export interface OpenInterestSnapshot {
  symbol: string;
  latestOi: number;
  prevOi: number;
  oiDeltaPct: number;
  history: number[];
}

export interface BybitOpenInterestSnapshot {
  symbol: string;
  latestOi: number;
  oiDeltaPct: number;
}

export interface TopTraderRatioSnapshot {
  symbol: string;
  longAccountPct: number;
  shortAccountPct: number;
  longShortRatio: number;
}

export interface FundingRateSnapshot {
  symbol: string;
  latestRatePct: number;
  meanRatePct: number;
  stdDevPct: number;
  zScore: number;
  historyPct: number[];
}

export interface OrderBookImbalanceSnapshot {
  symbol: string;
  obi: number; // [-1, +1]
  bidVolTop20: number;
  askVolTop20: number;
  fetchedAt: number;
}

export interface DeribitOptionsSnapshot {
  currency: string;
  avgIvPct: number;
  totalOiBtc: number;
  putCallRatio: number;
}

export interface FearGreedSnapshot {
  value: number;
  classification: string;
  riskMultiplier: number; // 0.65x during Extreme Fear (<20) or Extreme Greed (>80)
}

export interface BtcDominanceSnapshot {
  btcDominancePct: number;
  ethDominancePct: number;
  marketCapChange24hPct: number;
}

export interface SpotPerpBasisSnapshot {
  symbol: string;
  spotPrice: number;
  perpPrice: number;
  basisPct: number;
  backwardation: boolean;
}

export interface AggTradeTick {
  price: number;
  qty: number;
  time: number;
  isBuyerMaker: boolean;
}

export interface InstitutionalPublicFeeds {
  symbol: string;
  fetchedAt: number;
  openInterest: OpenInterestSnapshot | null;
  bybitOi: BybitOpenInterestSnapshot | null;
  topLongShort: TopTraderRatioSnapshot | null;
  funding: FundingRateSnapshot | null;
  orderBook: OrderBookImbalanceSnapshot | null;
  orderBookRaw?: { bids: Array<[number, number]>; asks: Array<[number, number]> } | null;
  spotPerpBasis: SpotPerpBasisSnapshot | null;
  aggTrades: AggTradeTick[];
  deribit: DeribitOptionsSnapshot | null;
  fearGreed: FearGreedSnapshot | null;
  btcDominance: BtcDominanceSnapshot | null;
}

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry<unknown>>();
const FAPI_BASE = 'https://fapi.binance.com';
const BYBIT_BASE = 'https://api.bybit.com';
const OKX_BASE = 'https://www.okx.com';
const GATE_BASE = 'https://api.gateio.ws';
const BITGET_BASE = 'https://api.bitget.com';
const BYBIT_OI_URL = `${BYBIT_BASE}/v5/market/open-interest`;
const DERIBIT_URL =
  'https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=BTC&kind=option';
const FNG_URL = 'https://api.alternative.me/fng/?limit=2';
const COINGECKO_GLOBAL_URL = 'https://api.coingecko.com/api/v3/global';

const okxCtValCache = new Map<string, number>();

async function getOkxSwapCtVal(baseAsset: string): Promise<number> {
  const base = baseAsset.toUpperCase();
  const cached = okxCtValCache.get(base);
  if (cached && cached > 0) return cached;
  const res = await fetchJsonSafe<{ data?: Array<{ instId?: string; ctVal?: string }> }>(
    `${OKX_BASE}/api/v5/public/instruments?instType=SWAP`,
    6000
  );
  if (Array.isArray(res?.data)) {
    for (const item of res.data) {
      const id = String(item?.instId || '');
      if (id.endsWith('-USDT-SWAP')) {
        const asset = id.replace(/-USDT-SWAP$/, '').toUpperCase();
        const ctVal = parseFloat(String(item?.ctVal || ''));
        if (asset && Number.isFinite(ctVal) && ctVal > 0) {
          okxCtValCache.set(asset, ctVal);
        }
      }
    }
  }
  return okxCtValCache.get(base) || (base === 'BTC' ? 0.01 : base === 'ETH' ? 0.1 : 1);
}

function toBaseAsset(symbol: string): string {
  return String(symbol || '').toUpperCase().replace(/USDT$/, '');
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 6000): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function getCached<T>(key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.data as T;
}

function setCached<T>(key: string, data: T, ttlMs: number): void {
  cache.set(key, { data, expiresAt: Date.now() + ttlMs });
}

export async function fetchOpenInterestHist(symbol: string): Promise<OpenInterestSnapshot | null> {
  const sym = symbol.toUpperCase();
  const base = toBaseAsset(sym);
  const cacheKey = `oi:${sym}`;
  const hit = getCached<OpenInterestSnapshot>(cacheKey);
  if (hit) return hit;

  let history: number[] = [];
  const rows = await fetchJsonSafe<Array<{ sumOpenInterest: string; sumOpenInterestValue: string }>>(
    `${FAPI_BASE}/futures/data/openInterestHist?symbol=${encodeURIComponent(sym)}&period=15m&limit=30`
  );
  if (Array.isArray(rows) && rows.length >= 2) {
    history = rows
      .map((r) => parseFloat(r.sumOpenInterest))
      .filter((v) => Number.isFinite(v) && v > 0);
  }

  // Fallback: Bybit V5 Linear
  if (history.length < 4) {
    const bybit = await fetchJsonSafe<{
      result?: { list?: Array<{ openInterest: string; timestamp: string }> };
    }>(`${BYBIT_OI_URL}?category=linear&symbol=${encodeURIComponent(sym)}&intervalTime=15min&limit=30`);
    const list = bybit?.result?.list;
    if (Array.isArray(list) && list.length >= 2) {
      history = [...list]
        .reverse()
        .map((x) => parseFloat(x.openInterest))
        .filter((v) => Number.isFinite(v) && v > 0);
    }
  }

  // Fallback: OKX SWAP OI history (/api/v5/rubik/stat/contracts/open-interest-volume)
  if (history.length < 4) {
    const okxHist = await fetchJsonSafe<{ data?: Array<[string, string, string]> }>(
      `${OKX_BASE}/api/v5/rubik/stat/contracts/open-interest-volume?ccy=${encodeURIComponent(base)}&period=15m`
    );
    if (Array.isArray(okxHist?.data) && okxHist.data.length >= 2) {
      history = [...okxHist.data]
        .reverse()
        .slice(-30)
        .map((r) => parseFloat(String(r?.[1] || '0')))
        .filter((v) => Number.isFinite(v) && v > 0);
    }
  }

  // Fallback: Gate.io Futures contract stats
  if (history.length < 4) {
    const gateStats = await fetchJsonSafe<Array<{ open_interest_usd?: string | number }>>(
      `${GATE_BASE}/api/v4/futures/usdt/contract_stats?contract=${encodeURIComponent(base + '_USDT')}&interval=15m&limit=30`
    );
    if (Array.isArray(gateStats) && gateStats.length >= 2) {
      history = gateStats
        .map((r) => parseFloat(String(r?.open_interest_usd || '0')))
        .filter((v) => Number.isFinite(v) && v > 0);
    }
  }

  if (history.length < 2) return null;

  const latestOi = history[history.length - 1];
  const prevOi = history[Math.max(0, history.length - 4)];
  const oiDeltaPct = prevOi > 0 ? ((latestOi - prevOi) / prevOi) * 100 : 0;

  const result: OpenInterestSnapshot = {
    symbol: sym,
    latestOi,
    prevOi,
    oiDeltaPct: Number(oiDeltaPct.toFixed(3)),
    history
  };
  setCached(cacheKey, result, 60_000);
  return result;
}

export async function fetchBybitOpenInterest(
  symbol: string
): Promise<BybitOpenInterestSnapshot | null> {
  const sym = symbol.toUpperCase();
  const base = toBaseAsset(sym);
  const cacheKey = `bybit_oi:${sym}`;
  const hit = getCached<BybitOpenInterestSnapshot>(cacheKey);
  if (hit) return hit;

  const json = await fetchJsonSafe<{
    result?: { list?: Array<{ openInterest: string; timestamp: string }> };
  }>(`${BYBIT_OI_URL}?category=linear&symbol=${encodeURIComponent(sym)}&intervalTime=15min&limit=10`);

  const list = json?.result?.list;
  let ordered: number[] = Array.isArray(list)
    ? [...list]
        .reverse()
        .map((x) => parseFloat(x.openInterest))
        .filter((v) => Number.isFinite(v) && v > 0)
    : [];

  if (ordered.length < 2) {
    const okxSnap = await fetchJsonSafe<{ data?: Array<{ oi?: string; oiCcy?: string }> }>(
      `${OKX_BASE}/api/v5/public/open-interest?instType=SWAP&instId=${encodeURIComponent(base + '-USDT-SWAP')}`
    );
    const val = parseFloat(String(okxSnap?.data?.[0]?.oiCcy || okxSnap?.data?.[0]?.oi || '0'));
    if (Number.isFinite(val) && val > 0) {
      ordered = [val, val];
    }
  }

  if (ordered.length < 2) return null;

  const latestOi = ordered[ordered.length - 1];
  const prevOi = ordered[Math.max(0, ordered.length - 4)];
  const oiDeltaPct = prevOi > 0 ? ((latestOi - prevOi) / prevOi) * 100 : 0;

  const result: BybitOpenInterestSnapshot = {
    symbol: sym,
    latestOi,
    oiDeltaPct: Number(oiDeltaPct.toFixed(3))
  };
  setCached(cacheKey, result, 60_000);
  return result;
}

export async function fetchTopLongShortRatio(
  symbol: string
): Promise<TopTraderRatioSnapshot | null> {
  const sym = symbol.toUpperCase();
  const base = toBaseAsset(sym);
  const cacheKey = `tls:${sym}`;
  const hit = getCached<TopTraderRatioSnapshot>(cacheKey);
  if (hit) return hit;

  let rows = await fetchJsonSafe<
    Array<{ longShortRatio: string; longAccount: string; shortAccount: string }>
  >(
    `${FAPI_BASE}/futures/data/topLongShortAccountRatio?symbol=${encodeURIComponent(
      sym
    )}&period=15m&limit=10`
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    rows = await fetchJsonSafe<
      Array<{ longShortRatio: string; longAccount: string; shortAccount: string }>
    >(
      `${FAPI_BASE}/futures/data/topLongShortPositionRatio?symbol=${encodeURIComponent(
        sym
      )}&period=15m&limit=10`
    );
  }
  if (Array.isArray(rows) && rows.length > 0) {
    const latest = rows[rows.length - 1];
    const result: TopTraderRatioSnapshot = {
      symbol: sym,
      longAccountPct: Number((parseFloat(latest.longAccount) * 100).toFixed(2)),
      shortAccountPct: Number((parseFloat(latest.shortAccount) * 100).toFixed(2)),
      longShortRatio: Number(parseFloat(latest.longShortRatio).toFixed(3))
    };
    setCached(cacheKey, result, 60_000);
    return result;
  }

  // Fallback: Bybit V5 Public Account Long/Short Ratio
  const bybitRatio = await fetchJsonSafe<{
    result?: { list?: Array<{ buyRatio?: string; sellRatio?: string }> };
  }>(`${BYBIT_BASE}/v5/market/account-ratio?category=linear&symbol=${encodeURIComponent(sym)}&period=15min&limit=5`);
  const bLatest = bybitRatio?.result?.list?.[0];
  if (bLatest?.buyRatio && bLatest?.sellRatio) {
    const buyR = parseFloat(bLatest.buyRatio);
    const sellR = parseFloat(bLatest.sellRatio);
    if (Number.isFinite(buyR) && Number.isFinite(sellR) && sellR > 0) {
      const result: TopTraderRatioSnapshot = {
        symbol: sym,
        longAccountPct: Number((buyR * 100).toFixed(2)),
        shortAccountPct: Number((sellR * 100).toFixed(2)),
        longShortRatio: Number((buyR / sellR).toFixed(3))
      };
      setCached(cacheKey, result, 60_000);
      return result;
    }
  }

  // Fallback: OKX Rubik Long/Short Account Ratio
  const okxLs = await fetchJsonSafe<{ data?: Array<[string, string]> }>(
    `${OKX_BASE}/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${encodeURIComponent(base)}&period=15m`
  );
  const ratioVal = parseFloat(String(okxLs?.data?.[0]?.[1] || '0'));
  if (Number.isFinite(ratioVal) && ratioVal > 0) {
    const longPct = (ratioVal / (1 + ratioVal)) * 100;
    const result: TopTraderRatioSnapshot = {
      symbol: sym,
      longAccountPct: Number(longPct.toFixed(2)),
      shortAccountPct: Number((100 - longPct).toFixed(2)),
      longShortRatio: Number(ratioVal.toFixed(3))
    };
    setCached(cacheKey, result, 60_000);
    return result;
  }

  return null;
}

export async function fetchFundingRateZScore(symbol: string): Promise<FundingRateSnapshot | null> {
  const sym = symbol.toUpperCase();
  const base = toBaseAsset(sym);
  const cacheKey = `funding:${sym}`;
  const hit = getCached<FundingRateSnapshot>(cacheKey);
  if (hit) return hit;

  let ratesPct: number[] = [];
  const rows = await fetchJsonSafe<Array<{ fundingRate: string }>>(
    `${FAPI_BASE}/fapi/v1/fundingRate?symbol=${encodeURIComponent(sym)}&limit=30`
  );
  if (Array.isArray(rows) && rows.length > 0) {
    ratesPct = rows
      .map((r) => parseFloat(r.fundingRate) * 100)
      .filter((v) => Number.isFinite(v));
  }

  // Fallback: Bybit V5 Linear Funding History
  if (ratesPct.length < 3) {
    const bybitFunding = await fetchJsonSafe<{
      result?: { list?: Array<{ fundingRate?: string }> };
    }>(`${BYBIT_BASE}/v5/market/funding/history?category=linear&symbol=${encodeURIComponent(sym)}&limit=30`);
    const bList = bybitFunding?.result?.list;
    if (Array.isArray(bList) && bList.length > 0) {
      ratesPct = [...bList]
        .reverse()
        .map((r) => parseFloat(String(r.fundingRate || '')) * 100)
        .filter((v) => Number.isFinite(v));
    }
  }

  // Fallback: OKX SWAP Funding Rate History
  if (ratesPct.length < 3) {
    const okxFund = await fetchJsonSafe<{ data?: Array<{ fundingRate?: string }> }>(
      `${OKX_BASE}/api/v5/public/funding-rate-history?instId=${encodeURIComponent(base + '-USDT-SWAP')}&limit=30`
    );
    if (Array.isArray(okxFund?.data) && okxFund.data.length > 0) {
      ratesPct = [...okxFund.data]
        .reverse()
        .map((r) => parseFloat(String(r?.fundingRate || '')) * 100)
        .filter((v) => Number.isFinite(v));
    }
  }

  // Fallback: Gate.io Futures Funding Rate History
  if (ratesPct.length < 3) {
    const gateFund = await fetchJsonSafe<Array<{ r?: string }>>(
      `${GATE_BASE}/api/v4/futures/usdt/funding_rate?contract=${encodeURIComponent(base + '_USDT')}&limit=30`
    );
    if (Array.isArray(gateFund) && gateFund.length > 0) {
      ratesPct = [...gateFund]
        .reverse()
        .map((x) => parseFloat(String(x?.r || '')) * 100)
        .filter((v) => Number.isFinite(v));
    }
  }

  if (ratesPct.length === 0) return null;

  const latestRatePct = ratesPct[ratesPct.length - 1];
  const meanRatePct = ratesPct.reduce((a, b) => a + b, 0) / ratesPct.length;
  const variance =
    ratesPct.reduce((acc, v) => acc + (v - meanRatePct) ** 2, 0) / ratesPct.length;
  const stdDevPct = Math.sqrt(variance);
  const zScore = stdDevPct > 1e-6 ? (latestRatePct - meanRatePct) / stdDevPct : 0;

  const result: FundingRateSnapshot = {
    symbol: sym,
    latestRatePct: Number(latestRatePct.toFixed(5)),
    meanRatePct: Number(meanRatePct.toFixed(5)),
    stdDevPct: Number(stdDevPct.toFixed(5)),
    zScore: Number(zScore.toFixed(3)),
    historyPct: ratesPct
  };
  setCached(cacheKey, result, 90_000);
  return result;
}

export interface OrderBookFullSnapshot extends OrderBookImbalanceSnapshot {
  bids: Array<[number, number]>;
  asks: Array<[number, number]>;
}

export async function fetchOrderBookImbalanceSnapshot(
  symbol: string
): Promise<OrderBookFullSnapshot | null> {
  const sym = symbol.toUpperCase();
  const base = toBaseAsset(sym);
  const cacheKey = `obi:${sym}`;
  const hit = getCached<OrderBookFullSnapshot>(cacheKey);
  if (hit) return hit;

  let parsedBids: Array<[number, number]> | null = null;
  let parsedAsks: Array<[number, number]> | null = null;

  const spotDepth = await fetchJsonSafe<{
    bids?: Array<[string, string]>;
    asks?: Array<[string, string]>;
  }>(`https://data-api.binance.vision/api/v3/depth?symbol=${encodeURIComponent(sym)}&limit=20`);
  if (spotDepth?.bids?.length && spotDepth?.asks?.length) {
    parsedBids = spotDepth.bids.slice(0, 20).map((r) => [parseFloat(r[0]), parseFloat(r[1])]);
    parsedAsks = spotDepth.asks.slice(0, 20).map((r) => [parseFloat(r[0]), parseFloat(r[1])]);
  }

  if (!parsedBids || !parsedAsks) {
    const fapiDepth = await fetchJsonSafe<{
      bids?: Array<[string, string]>;
      asks?: Array<[string, string]>;
    }>(`${FAPI_BASE}/fapi/v1/depth?symbol=${encodeURIComponent(sym)}&limit=20`);
    if (fapiDepth?.bids?.length && fapiDepth?.asks?.length) {
      parsedBids = fapiDepth.bids.slice(0, 20).map((r) => [parseFloat(r[0]), parseFloat(r[1])]);
      parsedAsks = fapiDepth.asks.slice(0, 20).map((r) => [parseFloat(r[0]), parseFloat(r[1])]);
    }
  }

  if (!parsedBids || !parsedAsks) {
    const bybitOb = await fetchJsonSafe<{
      result?: { b?: Array<[string, string]>; a?: Array<[string, string]> };
    }>(`${BYBIT_BASE}/v5/market/orderbook?category=linear&symbol=${encodeURIComponent(sym)}&limit=25`);
    if (bybitOb?.result?.b?.length && bybitOb?.result?.a?.length) {
      parsedBids = bybitOb.result.b.slice(0, 20).map((r) => [parseFloat(r[0]), parseFloat(r[1])]);
      parsedAsks = bybitOb.result.a.slice(0, 20).map((r) => [parseFloat(r[0]), parseFloat(r[1])]);
    }
  }

  if (!parsedBids || !parsedAsks) {
    const okxOb = await fetchJsonSafe<{
      data?: Array<{ bids?: Array<string[]>; asks?: Array<string[]> }>;
    }>(`${OKX_BASE}/api/v5/market/books?instId=${encodeURIComponent(base + '-USDT-SWAP')}&sz=20`);
    const b0 = okxOb?.data?.[0];
    if (b0?.bids?.length && b0?.asks?.length) {
      const ctVal = await getOkxSwapCtVal(base);
      parsedBids = b0.bids.slice(0, 20).map((r) => [parseFloat(r[0]), parseFloat(r[1]) * ctVal]);
      parsedAsks = b0.asks.slice(0, 20).map((r) => [parseFloat(r[0]), parseFloat(r[1]) * ctVal]);
    }
  }

  if (!parsedBids || !parsedAsks) {
    const gateOb = await fetchJsonSafe<{
      bids?: Array<{ p?: string; s?: number }>;
      asks?: Array<{ p?: string; s?: number }>;
    }>(`${GATE_BASE}/api/v4/futures/usdt/order_book?contract=${encodeURIComponent(base + '_USDT')}&limit=20`);
    if (gateOb?.bids?.length && gateOb?.asks?.length) {
      parsedBids = gateOb.bids.slice(0, 20).map((r) => [parseFloat(String(r.p || '0')), Number(r.s || 0)]);
      parsedAsks = gateOb.asks.slice(0, 20).map((r) => [parseFloat(String(r.p || '0')), Number(r.s || 0)]);
    }
  }

  if (!parsedBids || !parsedAsks) return null;
  parsedBids = parsedBids.filter(([p, q]) => Number.isFinite(p) && Number.isFinite(q) && p > 0 && q >= 0);
  parsedAsks = parsedAsks.filter(([p, q]) => Number.isFinite(p) && Number.isFinite(q) && p > 0 && q >= 0);
  if (parsedBids.length === 0 || parsedAsks.length === 0) return null;

  const bidVolTop20 = parsedBids.reduce((s, row) => s + row[1], 0);
  const askVolTop20 = parsedAsks.reduce((s, row) => s + row[1], 0);
  const denom = bidVolTop20 + askVolTop20;
  const obi = denom > 1e-9 ? (bidVolTop20 - askVolTop20) / denom : 0;

  const result: OrderBookFullSnapshot = {
    symbol: sym,
    obi: Number(obi.toFixed(4)),
    bidVolTop20: Number(bidVolTop20.toFixed(2)),
    askVolTop20: Number(askVolTop20.toFixed(2)),
    bids: parsedBids,
    asks: parsedAsks,
    fetchedAt: Date.now()
  };
  setCached(cacheKey, result, 12_000);
  return result;
}

export async function fetchSpotPerpBasis(symbol: string): Promise<SpotPerpBasisSnapshot | null> {
  const sym = symbol.toUpperCase();
  const base = toBaseAsset(sym);
  const cacheKey = `basis:${sym}`;
  const hit = getCached<SpotPerpBasisSnapshot>(cacheKey);
  if (hit) return hit;

  const [spotRes, perpRes] = await Promise.all([
    fetchJsonSafe<{ price?: string }>(`https://data-api.binance.vision/api/v3/ticker/price?symbol=${encodeURIComponent(sym)}`).then(async (r) => {
      if (r?.price) return r;
      const okxSpot = await fetchJsonSafe<{ data?: Array<{ last?: string }> }>(
        `${OKX_BASE}/api/v5/market/ticker?instId=${encodeURIComponent(base + '-USDT')}`
      );
      const p = okxSpot?.data?.[0]?.last;
      return p ? { price: p } : null;
    }),
    fetchJsonSafe<{ price?: string }>(`${FAPI_BASE}/fapi/v1/ticker/price?symbol=${encodeURIComponent(sym)}`).then(async (r) => {
      if (r?.price) return r;
      const okxPerp = await fetchJsonSafe<{ data?: Array<{ last?: string }> }>(
        `${OKX_BASE}/api/v5/market/ticker?instId=${encodeURIComponent(base + '-USDT-SWAP')}`
      );
      const okxP = okxPerp?.data?.[0]?.last;
      if (okxP) return { price: okxP };
      const bybit = await fetchJsonSafe<{ result?: { list?: Array<{ lastPrice?: string }> } }>(
        `${BYBIT_BASE}/v5/market/tickers?category=linear&symbol=${encodeURIComponent(sym)}`
      );
      const p = bybit?.result?.list?.[0]?.lastPrice;
      return p ? { price: p } : null;
    })
  ]);

  const spotPrice = spotRes?.price ? parseFloat(spotRes.price) : NaN;
  const perpPrice = perpRes?.price ? parseFloat(perpRes.price) : NaN;
  if (!Number.isFinite(spotPrice) || spotPrice <= 0 || !Number.isFinite(perpPrice) || perpPrice <= 0) {
    return null;
  }

  const basisPct = ((perpPrice - spotPrice) / spotPrice) * 100;
  const result: SpotPerpBasisSnapshot = {
    symbol: sym,
    spotPrice,
    perpPrice,
    basisPct: Number(basisPct.toFixed(4)),
    backwardation: basisPct < -0.05
  };
  setCached(cacheKey, result, 15_000);
  return result;
}

export async function fetchAggTrades(symbol: string, limit = 500): Promise<AggTradeTick[]> {
  const sym = symbol.toUpperCase();
  const base = toBaseAsset(sym);
  const safeLimit = Math.min(Math.max(limit, 50), 1000);
  const cacheKey = `agg:${sym}:${safeLimit}`;
  const hit = getCached<AggTradeTick[]>(cacheKey);
  if (hit) return hit;

  let parsed: AggTradeTick[] = [];

  const spotRows = await fetchJsonSafe<Array<{ p: string; q: string; T: number; m: boolean }>>(
    `https://data-api.binance.vision/api/v3/aggTrades?symbol=${encodeURIComponent(sym)}&limit=${safeLimit}`
  );
  if (Array.isArray(spotRows) && spotRows.length > 0) {
    parsed = spotRows.map((r) => ({
      price: parseFloat(r.p),
      qty: parseFloat(r.q),
      time: Number(r.T),
      isBuyerMaker: Boolean(r.m)
    }));
  }

  if (parsed.length === 0) {
    const fapiRows = await fetchJsonSafe<Array<{ p: string; q: string; T: number; m: boolean }>>(
      `${FAPI_BASE}/fapi/v1/aggTrades?symbol=${encodeURIComponent(sym)}&limit=${safeLimit}`
    );
    if (Array.isArray(fapiRows) && fapiRows.length > 0) {
      parsed = fapiRows.map((r) => ({
        price: parseFloat(r.p),
        qty: parseFloat(r.q),
        time: Number(r.T),
        isBuyerMaker: Boolean(r.m)
      }));
    }
  }

  if (parsed.length === 0) {
    const okxTrades = await fetchJsonSafe<{
      data?: Array<{ px?: string; sz?: string; ts?: string; side?: string }>;
    }>(`${OKX_BASE}/api/v5/market/trades?instId=${encodeURIComponent(base + '-USDT-SWAP')}&limit=${Math.min(safeLimit, 500)}`);
    if (Array.isArray(okxTrades?.data) && okxTrades.data.length > 0) {
      const ctVal = await getOkxSwapCtVal(base);
      parsed = okxTrades.data
        .map((t) => ({
          price: parseFloat(String(t.px || '0')),
          qty: parseFloat(String(t.sz || '0')) * ctVal,
          time: Number(t.ts || 0),
          isBuyerMaker: String(t.side || '').toLowerCase() === 'sell'
        }))
        .sort((a, b) => a.time - b.time);
    }
  }

  if (parsed.length === 0) {
    const bybitTrades = await fetchJsonSafe<{
      result?: { list?: Array<{ price?: string; size?: string; time?: string; side?: string }> };
    }>(`${BYBIT_BASE}/v5/market/recent-trade?category=linear&symbol=${encodeURIComponent(sym)}&limit=${safeLimit}`);
    if (Array.isArray(bybitTrades?.result?.list) && bybitTrades.result.list.length > 0) {
      parsed = bybitTrades.result.list
        .map((t) => ({
          price: parseFloat(String(t.price || '0')),
          qty: parseFloat(String(t.size || '0')),
          time: Number(t.time || 0),
          isBuyerMaker: String(t.side || '').toLowerCase() === 'sell'
        }))
        .sort((a, b) => a.time - b.time);
    }
  }

  if (parsed.length === 0) {
    const gateTrades = await fetchJsonSafe<Array<{ price?: string; size?: number; create_time_ms?: number }>>(
      `${GATE_BASE}/api/v4/futures/usdt/trades?contract=${encodeURIComponent(base + '_USDT')}&limit=${Math.min(safeLimit, 500)}`
    );
    if (Array.isArray(gateTrades) && gateTrades.length > 0) {
      parsed = gateTrades
        .map((t) => {
          const sz = Number(t.size || 0);
          return {
            price: parseFloat(String(t.price || '0')),
            qty: Math.abs(sz),
            time: Math.round(Number(t.create_time_ms || 0)),
            isBuyerMaker: sz < 0
          };
        })
        .sort((a, b) => a.time - b.time);
    }
  }

  if (parsed.length === 0) {
    const bgTrades = await fetchJsonSafe<{ data?: Array<{ price?: string; size?: string; ts?: string; side?: string }> }>(
      `${BITGET_BASE}/api/v2/mix/market/fills?symbol=${encodeURIComponent(sym)}&productType=USDT-FUTURES&limit=${Math.min(safeLimit, 500)}`
    );
    if (Array.isArray(bgTrades?.data) && bgTrades.data.length > 0) {
      parsed = bgTrades.data
        .map((t) => ({
          price: parseFloat(String(t.price || '0')),
          qty: parseFloat(String(t.size || '0')),
          time: Number(t.ts || 0),
          isBuyerMaker: String(t.side || '').toLowerCase() === 'sell'
        }))
        .sort((a, b) => a.time - b.time);
    }
  }

  parsed = parsed.filter((t) => Number.isFinite(t.price) && Number.isFinite(t.qty) && t.price > 0 && t.qty > 0 && t.time > 0);
  if (parsed.length > 0) {
    setCached(cacheKey, parsed, 10_000);
  }
  return parsed;
}

export async function fetchDeribitOptionsSummary(): Promise<DeribitOptionsSnapshot | null> {
  const cacheKey = 'deribit:btc';
  const hit = getCached<DeribitOptionsSnapshot>(cacheKey);
  if (hit) return hit;

  const json = await fetchJsonSafe<{
    result?: Array<{
      instrument_name: string;
      mark_iv?: number;
      open_interest?: number;
    }>;
  }>(DERIBIT_URL);
  const list = json?.result;
  if (!Array.isArray(list) || list.length === 0) return null;

  let ivSum = 0;
  let ivCount = 0;
  let callOi = 0;
  let putOi = 0;

  for (const item of list) {
    if (typeof item.mark_iv === 'number' && item.mark_iv > 0 && item.mark_iv < 300) {
      ivSum += item.mark_iv;
      ivCount++;
    }
    const oi = typeof item.open_interest === 'number' ? item.open_interest : 0;
    if (item.instrument_name?.endsWith('-C')) callOi += oi;
    else if (item.instrument_name?.endsWith('-P')) putOi += oi;
  }

  const result: DeribitOptionsSnapshot = {
    currency: 'BTC',
    avgIvPct: ivCount > 0 ? Number((ivSum / ivCount).toFixed(1)) : 0,
    totalOiBtc: Number((callOi + putOi).toFixed(0)),
    putCallRatio: callOi > 0 ? Number((putOi / callOi).toFixed(2)) : 1
  };
  setCached(cacheKey, result, 180_000);
  return result;
}

export async function fetchFearGreedIndex(): Promise<FearGreedSnapshot | null> {
  const cacheKey = 'fng:global';
  const hit = getCached<FearGreedSnapshot>(cacheKey);
  if (hit) return hit;

  const json = await fetchJsonSafe<{
    data?: Array<{ value: string; value_classification: string }>;
  }>(FNG_URL);
  const row = json?.data?.[0];
  if (!row) return null;

  const value = parseInt(row.value, 10);
  if (!Number.isFinite(value)) return null;

  const riskMultiplier = value > 80 || value < 20 ? 0.65 : 1.0;

  const result: FearGreedSnapshot = {
    value,
    classification: row.value_classification || 'Neutral',
    riskMultiplier
  };
  setCached(cacheKey, result, 300_000);
  return result;
}

export async function fetchBtcDominanceGlobal(): Promise<BtcDominanceSnapshot | null> {
  const cacheKey = 'cg:global_btc_d';
  const hit = getCached<BtcDominanceSnapshot>(cacheKey);
  if (hit) return hit;

  const json = await fetchJsonSafe<{
    data?: {
      market_cap_percentage?: { btc?: number; eth?: number };
      market_cap_change_percentage_24h_usd?: number;
    };
  }>(COINGECKO_GLOBAL_URL);

  const btcD = Number(json?.data?.market_cap_percentage?.btc || 0);
  if (!Number.isFinite(btcD) || btcD <= 0) return null;

  const result: BtcDominanceSnapshot = {
    btcDominancePct: Number(btcD.toFixed(2)),
    ethDominancePct: Number(Number(json?.data?.market_cap_percentage?.eth || 0).toFixed(2)),
    marketCapChange24hPct: Number(Number(json?.data?.market_cap_change_percentage_24h_usd || 0).toFixed(2))
  };
  setCached(cacheKey, result, 300_000);
  return result;
}

export async function fetchInstitutionalPublicFeeds(
  symbol: string
): Promise<InstitutionalPublicFeeds> {
  const sym = symbol.toUpperCase();
  const [
    openInterest,
    bybitOi,
    topLongShort,
    funding,
    orderBook,
    spotPerpBasis,
    aggTrades,
    deribit,
    fearGreed,
    btcDominance
  ] = await Promise.all([
    fetchOpenInterestHist(sym),
    fetchBybitOpenInterest(sym),
    fetchTopLongShortRatio(sym),
    fetchFundingRateZScore(sym),
    fetchOrderBookImbalanceSnapshot(sym),
    fetchSpotPerpBasis(sym),
    fetchAggTrades(sym, 500),
    fetchDeribitOptionsSummary(),
    fetchFearGreedIndex(),
    fetchBtcDominanceGlobal()
  ]);

  return {
    symbol: sym,
    fetchedAt: Date.now(),
    openInterest,
    bybitOi,
    topLongShort,
    funding,
    orderBook,
    orderBookRaw: orderBook ? { bids: orderBook.bids, asks: orderBook.asks } : null,
    spotPerpBasis,
    aggTrades,
    deribit,
    fearGreed,
    btcDominance
  };
}
