import { useState, useEffect, useRef, useCallback, useMemo } from 'react';

export type PriceSource = 'WebSocket' | 'REST' | 'Futures' | 'CoinGecko' | 'CoinPaprika' | 'OKX' | 'DB';

async function fetchWithTimeout(url: string, timeoutMs = 4500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export interface PriceTick {
  symbol: string;
  price: number;
  rawApiPrice: number;
  change24h: number;
  high24h: number;
  low24h: number;
  volume24h: string;
  tickDirection: 'up' | 'down' | 'none';
  lastUpdated: number;
  source: PriceSource;
}

const DEFAULT_SYMBOLS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'XRPUSDT',
  'BNBUSDT',
  'DOGEUSDT',
  'ADAUSDT'
];

// Symbol -> CoinGecko coin slug map (identifiers only; zero prices)
const COINGECKO_ID_MAP: Record<string, string> = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  SOL: 'solana',
  BNB: 'binancecoin',
  XRP: 'ripple',
  ADA: 'cardano',
  DOGE: 'dogecoin',
  SUI: 'sui',
  PEPE: 'pepe',
  AVAX: 'avalanche-2',
  LINK: 'chainlink',
  NEAR: 'near',
  TAO: 'bittensor',
  ONDO: 'ondo-finance',
  AAVE: 'aave',
  WIF: 'dogwifcoin',
  RENDER: 'render-token',
  FET: 'fetch-ai',
  UNI: 'uniswap',
  INJ: 'injective-protocol',
  JUP: 'jupiter-exchange-solana',
  PYTH: 'pyth-network',
  SEI: 'sei-network',
  STX: 'blockstack',
  XLM: 'stellar',
  HBAR: 'hedera-hashgraph',
  OP: 'optimism',
  WLD: 'worldcoin-wld',
  LTC: 'litecoin',
  CRV: 'curve-dao-token',
  BONK: 'bonk',
  ICP: 'internet-computer',
  APT: 'aptos',
  FLOKI: 'floki',
  GALA: 'gala',
  LDO: 'lido-dao',
  TIA: 'celestia',
  SAND: 'the-sandbox',
  ATOM: 'cosmos',
  AXS: 'axie-infinity',
  RUNE: 'thorchain',
  MANA: 'decentraland',
  ALGO: 'algorand',
  ARB: 'arbitrum',
  SHIB: 'shiba-inu',
  FIL: 'filecoin',
  VET: 'vechain',
  DOT: 'polkadot',
  TON: 'the-open-network',
  TRX: 'tron'
};

// Pass through exact real market price 1:1
export function calibrateToRealMarket(_symbol: string, rawPrice: number): number {
  return rawPrice;
}

export function useBinancePrices(
  inputSymbols: string[] = DEFAULT_SYMBOLS,
  fallbackPrices?: Record<string, number>
) {
  const symbolsKey = inputSymbols.map(s => s.replace(/[^A-Za-z0-9]/g, '').toUpperCase()).sort().join(',');

  const symbols = useMemo(() => {
    const set = new Set<string>();
    symbolsKey.split(',').filter(Boolean).forEach(s => {
      set.add(s.endsWith('USDT') || s.endsWith('USD') ? s : `${s}USDT`);
    });
    return Array.from(set);
  }, [symbolsKey]);

  const fallbackPricesRef = useRef<Record<string, number>>({});
  useEffect(() => {
    fallbackPricesRef.current = fallbackPrices || {};
  }, [fallbackPrices]);

  // Starts empty and hydrates strictly from live exchange APIs (falling back to last known DB price only if live API misses a symbol)
  const [prices, setPrices] = useState<Record<string, PriceTick>>({});

  const [isConnected, setIsConnected] = useState(false);
  const [isWebSocketActive, setIsWebSocketActive] = useState(false);
  const [lastTickTime, setLastTickTime] = useState<number>(Date.now());
  const [pollError, setPollError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wsEndpointIdxRef = useRef<number>(0);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingWsTicksRef = useRef<Record<string, { price: number; ts: number }>>({});
  const wsFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isConnectedRef = useRef(false);
  const pollErrorRef = useRef<string | null>(null);

  const markConnectionHealthy = useCallback((now: number) => {
    setLastTickTime(now);
    if (!isConnectedRef.current) {
      isConnectedRef.current = true;
      setIsConnected(true);
    }
    if (pollErrorRef.current !== null) {
      pollErrorRef.current = null;
      setPollError(null);
    }
  }, []);

  const markConnectionError = useCallback(() => {
    if (pollErrorRef.current !== 'API Connection Error') {
      pollErrorRef.current = 'API Connection Error';
      setPollError('API Connection Error');
    }
    if (isConnectedRef.current) {
      isConnectedRef.current = false;
      setIsConnected(false);
    }
  }, []);

  const normalizeSymbol = useCallback((sym: string): string => {
    return sym.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  }, []);

  const formatVolumeUsd = useCallback((quoteVol: number): string => {
    if (!Number.isFinite(quoteVol) || quoteVol <= 0) return '--';
    if (quoteVol >= 1e9) return `$${(quoteVol / 1e9).toFixed(2)}B`;
    if (quoteVol >= 1e6) return `$${(quoteVol / 1e6).toFixed(1)}M`;
    if (quoteVol >= 1e3) return `$${(quoteVol / 1e3).toFixed(1)}K`;
    return `$${quoteVol.toFixed(0)}`;
  }, []);

  const flushPendingWsTicks = useCallback(() => {
    wsFlushTimerRef.current = null;
    const queued = pendingWsTicksRef.current;
    const entries = Object.entries(queued);
    if (entries.length === 0) return;
    pendingWsTicksRef.current = {};
    const now = Date.now();

    setPrices(prev => {
      const next = { ...prev };
      entries.forEach(([norm, { price: rawPrice, ts }]) => {
        const finalPrice = calibrateToRealMarket(norm, rawPrice);
        const current = prev[norm];
        const oldPrice = current ? current.price : finalPrice;
        const tick: 'up' | 'down' | 'none' =
          finalPrice > oldPrice ? 'up' : finalPrice < oldPrice ? 'down' : 'none';

        next[norm] = {
          symbol: norm,
          price: finalPrice,
          rawApiPrice: rawPrice,
          change24h: current ? current.change24h : 0,
          high24h: current && current.high24h > 0 ? Math.max(current.high24h, finalPrice) : finalPrice,
          low24h: current && current.low24h > 0 ? Math.min(current.low24h, finalPrice) : finalPrice,
          volume24h: current ? current.volume24h : '--',
          tickDirection: tick,
          lastUpdated: ts,
          source: 'WebSocket'
        };
      });
      return next;
    });
    markConnectionHealthy(now);
  }, [markConnectionHealthy]);

  const queueWsPriceTick = useCallback((symbol: string, rawPrice: number) => {
    const norm = normalizeSymbol(symbol);
    if (!norm) return;
    pendingWsTicksRef.current[norm] = { price: rawPrice, ts: Date.now() };
    if (!wsFlushTimerRef.current) {
      wsFlushTimerRef.current = setTimeout(flushPendingWsTicks, 400);
    }
  }, [normalizeSymbol, flushPendingWsTicks]);

  // Batch update multiple symbol prices in one React render pass
  const batchUpdatePrices = useCallback((items: Array<{ symbol: string; rawPrice: number }>, source: PriceSource = 'REST') => {
    if (items.length === 0) return;
    const now = Date.now();

    setPrices(prev => {
      const next = { ...prev };
      items.forEach(({ symbol, rawPrice }) => {
        const norm = normalizeSymbol(symbol);
        const finalPrice = calibrateToRealMarket(norm, rawPrice);
        const current = prev[norm];
        const oldPrice = current ? current.price : finalPrice;
        const tick: 'up' | 'down' | 'none' = finalPrice > oldPrice ? 'up' : finalPrice < oldPrice ? 'down' : 'none';

        next[norm] = {
          symbol: norm,
          price: finalPrice,
          rawApiPrice: rawPrice,
          change24h: current ? current.change24h : 0,
          high24h: current && current.high24h > 0 ? Math.max(current.high24h, finalPrice) : finalPrice,
          low24h: current && current.low24h > 0 ? Math.min(current.low24h, finalPrice) : finalPrice,
          volume24h: current ? current.volume24h : '--',
          tickDirection: tick,
          lastUpdated: now,
          source
        };
      });
      return next;
    });
    markConnectionHealthy(now);
  }, [normalizeSymbol, markConnectionHealthy]);

  // Batch update full 24hr stats (real price, change24h, high24h, low24h, quoteVolume)
  const batchUpdate24hrStats = useCallback((items: Array<{
    symbol: string;
    lastPrice: number;
    change24h: number;
    high24h: number;
    low24h: number;
    quoteVolume: number;
  }>, source: PriceSource = 'REST', overwritePrice = false) => {
    if (items.length === 0) return;
    const now = Date.now();
    setPrices(prev => {
      const next = { ...prev };
      items.forEach(item => {
        const norm = normalizeSymbol(item.symbol);
        const current = prev[norm];
        const livePrice = overwritePrice || !current || current.price <= 0 || current.source === 'DB'
          ? item.lastPrice
          : current.price;
        if (!livePrice || livePrice <= 0) return;
        const oldPrice = current ? current.price : livePrice;
        const tick: 'up' | 'down' | 'none' = overwritePrice
          ? (livePrice > oldPrice ? 'up' : livePrice < oldPrice ? 'down' : 'none')
          : (current ? current.tickDirection : 'none');

        next[norm] = {
          symbol: norm,
          price: livePrice,
          rawApiPrice: overwritePrice ? item.lastPrice : (current ? current.rawApiPrice : item.lastPrice),
          change24h: item.change24h,
          high24h: item.high24h > 0 ? item.high24h : livePrice,
          low24h: item.low24h > 0 ? item.low24h : livePrice,
          volume24h: item.quoteVolume > 0 ? formatVolumeUsd(item.quoteVolume) : (current ? current.volume24h : '--'),
          tickDirection: tick,
          lastUpdated: now,
          source: current?.source === 'WebSocket' ? 'WebSocket' : source
        };
      });
      return next;
    });
    markConnectionHealthy(now);
  }, [normalizeSymbol, formatVolumeUsd, markConnectionHealthy]);

  // Helper: fetch CORS-friendly CoinGecko market + simple price data for tracked symbols
  const fetchCoinGeckoBackup = useCallback(async (includeStats: boolean): Promise<boolean> => {
    const symbolSet = new Set(symbols);
    const updates: Array<{
      symbol: string;
      lastPrice: number;
      change24h: number;
      high24h: number;
      low24h: number;
      quoteVolume: number;
    }> = [];
    const foundSymbols = new Set<string>();

    try {
      const url = 'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=150&page=1&price_change_percentage=24h';
      const res = await fetchWithTimeout(url, 4500);
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list)) {
          const byBase = new Map<string, any>();
          list.forEach((coin: any) => {
            const base = typeof coin?.symbol === 'string' ? coin.symbol.toUpperCase() : '';
            if (base && !byBase.has(base)) {
              byBase.set(base, coin);
            }
          });
          symbols.forEach(sym => {
            const base = sym.replace(/USDT$|USD$/i, '').toUpperCase();
            const coin = byBase.get(base);
            const p = Number(coin?.current_price);
            if (Number.isFinite(p) && p > 0 && symbolSet.has(sym)) {
              foundSymbols.add(sym);
              updates.push({
                symbol: sym,
                lastPrice: p,
                change24h: Number(coin?.price_change_percentage_24h) || 0,
                high24h: Number(coin?.high_24h) > 0 ? Number(coin.high_24h) : p,
                low24h: Number(coin?.low_24h) > 0 ? Number(coin.low_24h) : p,
                quoteVolume: Number(coin?.total_volume) || 0
              });
            }
          });
        }
      }
    } catch {
      // Try simple/price below
    }

    // Check any missing symbols via mapped CoinGecko IDs
    const missing = symbols.filter(s => !foundSymbols.has(s));
    const missingIds = Array.from(
      new Set(
        missing
          .map(s => COINGECKO_ID_MAP[s.replace(/USDT$|USD$/i, '').toUpperCase()])
          .filter(Boolean)
      )
    );
    if (missingIds.length > 0) {
      try {
        const simpleUrl = `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(missingIds.join(','))}&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true`;
        const simpleRes = await fetchWithTimeout(simpleUrl, 4500);
        if (simpleRes.ok) {
          const simpleJson = await simpleRes.json();
          missing.forEach(sym => {
            const id = COINGECKO_ID_MAP[sym.replace(/USDT$|USD$/i, '').toUpperCase()];
            const entry = id ? simpleJson?.[id] : null;
            const p = Number(entry?.usd);
            if (Number.isFinite(p) && p > 0) {
              foundSymbols.add(sym);
              updates.push({
                symbol: sym,
                lastPrice: p,
                change24h: Number(entry?.usd_24h_change) || 0,
                high24h: p,
                low24h: p,
                quoteVolume: Number(entry?.usd_24h_vol) || 0
              });
            }
          });
        }
      } catch {
        // Ignore simple price fallback error
      }
    }

    if (updates.length > 0) {
      if (includeStats) {
        batchUpdate24hrStats(updates, 'CoinGecko', true);
      } else {
        batchUpdatePrices(
          updates.map(u => ({ symbol: u.symbol, rawPrice: u.lastPrice })),
          'CoinGecko'
        );
      }
      return true;
    }
    return false;
  }, [symbols, batchUpdate24hrStats, batchUpdatePrices]);

  // Helper: fetch CORS-friendly OKX SPOT public tickers backup
  const fetchOkxBackup = useCallback(async (includeStats: boolean): Promise<boolean> => {
    try {
      const res = await fetchWithTimeout('https://www.okx.com/api/v5/market/tickers?instType=SPOT', 4500);
      if (!res.ok) return false;
      const json = await res.json();
      const rows = Array.isArray(json?.data) ? json.data : [];
      if (!rows.length) return false;

      const byPair = new Map<string, any>();
      rows.forEach((r: any) => {
        if (typeof r?.instId === 'string' && r.instId.endsWith('-USDT')) {
          byPair.set(r.instId.replace('-', '').toUpperCase(), r);
        }
      });

      const updates: Array<{
        symbol: string;
        lastPrice: number;
        change24h: number;
        high24h: number;
        low24h: number;
        quoteVolume: number;
      }> = [];

      symbols.forEach(sym => {
        const t = byPair.get(sym);
        if (!t) return;
        const last = parseFloat(t.last);
        const open24 = parseFloat(t.open24h);
        const high24 = parseFloat(t.high24h);
        const low24 = parseFloat(t.low24h);
        const volCcy = parseFloat(t.volCcy24h);
        if (Number.isFinite(last) && last > 0) {
          const chg = Number.isFinite(open24) && open24 > 0 ? ((last - open24) / open24) * 100 : 0;
          updates.push({
            symbol: sym,
            lastPrice: last,
            change24h: chg,
            high24h: Number.isFinite(high24) && high24 > 0 ? high24 : last,
            low24h: Number.isFinite(low24) && low24 > 0 ? low24 : last,
            quoteVolume: Number.isFinite(volCcy) && volCcy > 0 ? volCcy : 0
          });
        }
      });

      if (updates.length > 0) {
        if (includeStats) {
          batchUpdate24hrStats(updates, 'OKX', true);
        } else {
          batchUpdatePrices(
            updates.map(u => ({ symbol: u.symbol, rawPrice: u.lastPrice })),
            'OKX'
          );
        }
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [symbols, batchUpdate24hrStats, batchUpdatePrices]);

  // Helper: fetch CORS-friendly CoinPaprika public tickers backup
  const fetchCoinPaprikaBackup = useCallback(async (includeStats: boolean): Promise<boolean> => {
    try {
      const res = await fetchWithTimeout('https://api.coinpaprika.com/v1/tickers?limit=250', 4500);
      if (!res.ok) return false;
      const rows = await res.json();
      if (!Array.isArray(rows) || !rows.length) return false;

      const byBase = new Map<string, any>();
      rows.forEach((r: any) => {
        const base = typeof r?.symbol === 'string' ? r.symbol.toUpperCase() : '';
        if (base && !byBase.has(base)) {
          byBase.set(base, r);
        }
      });

      const updates: Array<{
        symbol: string;
        lastPrice: number;
        change24h: number;
        high24h: number;
        low24h: number;
        quoteVolume: number;
      }> = [];

      symbols.forEach(sym => {
        const base = sym.replace(/USDT$|USD$/i, '').toUpperCase();
        const item = byBase.get(base);
        const usd = item?.quotes?.USD;
        const p = Number(usd?.price);
        if (Number.isFinite(p) && p > 0) {
          updates.push({
            symbol: sym,
            lastPrice: p,
            change24h: Number(usd?.percent_change_24h) || 0,
            high24h: p,
            low24h: p,
            quoteVolume: Number(usd?.volume_24h) || 0
          });
        }
      });

      if (updates.length > 0) {
        if (includeStats) {
          batchUpdate24hrStats(updates, 'CoinPaprika', true);
        } else {
          batchUpdatePrices(
            updates.map(u => ({ symbol: u.symbol, rawPrice: u.lastPrice })),
            'CoinPaprika'
          );
        }
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [symbols, batchUpdate24hrStats, batchUpdatePrices]);

  // REST Polling Function: Merge Binance Futures -> Spot -> Vision -> Server Proxy -> Public Backups -> Last Known DB Price
  const fetchBinanceRestPrices = useCallback(async () => {
    if (symbols.length === 0) return;

    const symbolSet = new Set(symbols);
    const mergedMap = new Map<string, { price: number; source: PriceSource }>();

    const mergeTickerArray = (data: Array<{ symbol: string; price: string }>, source: PriceSource) => {
      if (!Array.isArray(data)) return;
      data.forEach((item) => {
        if (item?.symbol && symbolSet.has(item.symbol) && !mergedMap.has(item.symbol)) {
          const raw = parseFloat(item.price);
          if (Number.isFinite(raw) && raw > 0) {
            mergedMap.set(item.symbol, { price: raw, source });
          }
        }
      });
    };

    try {
      // 1. Primary: Binance Futures (USDT-M perp — covers PIEVERSEUSDT, PUMPUSDT, and all bot signals)
      //    and Binance Spot / Vision in parallel; Futures takes priority for matching symbols.
      const [fapiRes, spotRes] = await Promise.all([
        fetchWithTimeout('https://fapi.binance.com/fapi/v1/ticker/price', 4500)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
        (async () => {
          if (symbols.length <= 10) {
            const encodedSymbols = encodeURIComponent(JSON.stringify(symbols));
            const r = await fetchWithTimeout(
              `https://api.binance.com/api/v3/ticker/price?symbols=${encodedSymbols}`,
              4000
            ).catch(() => null);
            if (r?.ok) {
              const d = await r.json().catch(() => null);
              if (Array.isArray(d) && d.length > 0) return d;
            }
          }
          for (const endpoint of [
            'https://api.binance.com/api/v3/ticker/price',
            'https://data-api.binance.vision/api/v3/ticker/price'
          ]) {
            const r = await fetchWithTimeout(endpoint, 4500).catch(() => null);
            if (r?.ok) {
              const d = await r.json().catch(() => null);
              if (Array.isArray(d) && d.length > 0) return d;
            }
          }
          return null;
        })()
      ]);

      if (Array.isArray(fapiRes)) mergeTickerArray(fapiRes, 'Futures');
      if (Array.isArray(spotRes)) mergeTickerArray(spotRes, 'REST');

      // 2. If any tracked symbol is still missing (e.g., CORS/geo-block on fapi.binance.com), hit server proxy /api/binance/prices
      if (mergedMap.size < symbols.length) {
        const proxyRes = await fetchWithTimeout('/api/binance/prices', 5000)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);
        if (Array.isArray(proxyRes)) {
          mergeTickerArray(proxyRes, 'Futures');
        }
      }

      if (mergedMap.size > 0) {
        const futuresUpdates: Array<{ symbol: string; rawPrice: number }> = [];
        const restUpdates: Array<{ symbol: string; rawPrice: number }> = [];
        mergedMap.forEach((val, sym) => {
          if (val.source === 'Futures') futuresUpdates.push({ symbol: sym, rawPrice: val.price });
          else restUpdates.push({ symbol: sym, rawPrice: val.price });
        });
        if (futuresUpdates.length > 0) batchUpdatePrices(futuresUpdates, 'Futures');
        if (restUpdates.length > 0) batchUpdatePrices(restUpdates, 'REST');
      }

      // 3. Apply public CORS-friendly backups only if exchange APIs returned zero prices
      if (mergedMap.size === 0) {
        const okGecko = await fetchCoinGeckoBackup(false);
        const okOkx = okGecko ? true : await fetchOkxBackup(false);
        const okPaprika = okOkx ? true : await fetchCoinPaprikaBackup(false);
        if (!okPaprika) {
          markConnectionError();
        }
      }

      // 4. Fill any still-missing symbol with its last known DB price (never overwrite live exchange ticks)
      const fb = fallbackPricesRef.current;
      const missingFallbackUpdates: Array<{ symbol: string; rawPrice: number }> = [];
      symbols.forEach((sym) => {
        if (!mergedMap.has(sym)) {
          const fbPrice = Number(fb[sym]);
          if (Number.isFinite(fbPrice) && fbPrice > 0) {
            missingFallbackUpdates.push({ symbol: sym, rawPrice: fbPrice });
          }
        }
      });
      if (missingFallbackUpdates.length > 0) {
        const now = Date.now();
        setPrices((prev) => {
          let changed = false;
          const next = { ...prev };
          missingFallbackUpdates.forEach(({ symbol, rawPrice }) => {
            const norm = normalizeSymbol(symbol);
            const cur = prev[norm];
            // Only populate if we have NO live price at all
            if (!cur || cur.price <= 0) {
              changed = true;
              next[norm] = {
                symbol: norm,
                price: rawPrice,
                rawApiPrice: rawPrice,
                change24h: 0,
                high24h: rawPrice,
                low24h: rawPrice,
                volume24h: '--',
                tickDirection: 'none',
                lastUpdated: now,
                source: 'DB'
              };
            }
          });
          return changed ? next : prev;
        });
      }
    } catch {
      markConnectionError();
    }
  }, [symbols, normalizeSymbol, batchUpdatePrices, fetchCoinGeckoBackup, fetchOkxBackup, fetchCoinPaprikaBackup, markConnectionError]);

  // Fetch 24hr stats (Futures + Spot merged with timeout) or CORS-friendly public backups
  const fetchBinance24hrStats = useCallback(async () => {
    if (symbols.length === 0) return;
    const symbolSet = new Set(symbols);
    const mergedUpdates = new Map<string, {
      symbol: string;
      lastPrice: number;
      change24h: number;
      high24h: number;
      low24h: number;
      quoteVolume: number;
    }>();

    const merge24hrArray = (data: any[]) => {
      if (!Array.isArray(data)) return;
      data.forEach(d => {
        if (d && d.symbol && symbolSet.has(d.symbol) && !mergedUpdates.has(d.symbol)) {
          const lastPrice = parseFloat(d.lastPrice);
          const change24h = parseFloat(d.priceChangePercent);
          const high24h = parseFloat(d.highPrice);
          const low24h = parseFloat(d.lowPrice);
          const quoteVolume = parseFloat(d.quoteVolume);
          if (Number.isFinite(lastPrice) && lastPrice > 0) {
            mergedUpdates.set(d.symbol, {
              symbol: d.symbol,
              lastPrice,
              change24h: Number.isFinite(change24h) ? change24h : 0,
              high24h: Number.isFinite(high24h) ? high24h : lastPrice,
              low24h: Number.isFinite(low24h) ? low24h : lastPrice,
              quoteVolume: Number.isFinite(quoteVolume) ? quoteVolume : 0
            });
          }
        }
      });
    };

    for (const url of [
      'https://fapi.binance.com/fapi/v1/ticker/24hr',
      'https://api.binance.com/api/v3/ticker/24hr',
      'https://data-api.binance.vision/api/v3/ticker/24hr',
      '/api/binance/ticker24hr'
    ]) {
      try {
        const res = await fetchWithTimeout(url, 4500);
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data)) {
            merge24hrArray(data);
          }
        }
      } catch {
        // Try next endpoint
      }
      if (mergedUpdates.size >= symbols.length) break;
    }

    if (mergedUpdates.size > 0) {
      batchUpdate24hrStats(Array.from(mergedUpdates.values()), 'REST', false);
      return;
    }

    if (await fetchCoinGeckoBackup(true)) return;
    if (await fetchOkxBackup(true)) return;
    await fetchCoinPaprikaBackup(true);
  }, [symbols, batchUpdate24hrStats, fetchCoinGeckoBackup, fetchOkxBackup, fetchCoinPaprikaBackup]);

  // WebSocket Connection + 5s REST Polling + 30s 24hr Stats Polling
  useEffect(() => {
    if (symbols.length === 0) return;
    let isMounted = true;

    fetchBinanceRestPrices();
    fetchBinance24hrStats();

    const streamParams = symbols.map(s => `${s.toLowerCase()}@trade`).join('/');
    const wsEndpoints = [
      `wss://stream.binance.com:9443/stream?streams=${streamParams}`,
      `wss://data-stream.binance.vision/stream?streams=${streamParams}`
    ];

    function connectWebSocket() {
      if (!isMounted) return;
      const wsUrl = wsEndpoints[wsEndpointIdxRef.current % wsEndpoints.length];
      wsEndpointIdxRef.current += 1;

      try {
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          if (!isMounted) return;
          setIsWebSocketActive(true);
          markConnectionHealthy(Date.now());
        };

        ws.onmessage = (event) => {
          if (!isMounted) return;
          try {
            const msg = JSON.parse(event.data);
            const d = msg?.data || msg;
            const sym = d?.s;
            const p = parseFloat(d?.p);
            if (sym && !isNaN(p) && p > 0) {
              queueWsPriceTick(sym, p);
            }
          } catch (err) {
            console.error('Error parsing Binance WS message:', err);
          }
        };

        ws.onerror = () => {
          if (!isMounted) return;
          setIsWebSocketActive(false);
          fetchBinanceRestPrices();
        };

        ws.onclose = () => {
          if (!isMounted) return;
          setIsWebSocketActive(false);
          reconnectTimeoutRef.current = setTimeout(() => {
            if (isMounted) {
              connectWebSocket();
            }
          }, 4000);
        };
      } catch (err) {
        console.error('Failed to initialize Binance WebSocket:', err);
        setIsWebSocketActive(false);
      }
    }

    connectWebSocket();

    const pollInterval = setInterval(() => {
      fetchBinanceRestPrices();
    }, 5000);
    const statsInterval = setInterval(() => {
      fetchBinance24hrStats();
    }, 30000);

    return () => {
      isMounted = false;
      clearInterval(pollInterval);
      clearInterval(statsInterval);
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }
      if (wsFlushTimerRef.current) {
        clearTimeout(wsFlushTimerRef.current);
        wsFlushTimerRef.current = null;
      }
      pendingWsTicksRef.current = {};
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [symbols, fetchBinanceRestPrices, fetchBinance24hrStats, queueWsPriceTick, markConnectionHealthy]);

  const getLivePrice = useCallback((coinOrPair: string): number => {
    let norm = normalizeSymbol(coinOrPair);
    if (!norm.endsWith('USDT') && !norm.endsWith('USD')) {
      norm += 'USDT';
    }
    return prices[norm]?.price || 0;
  }, [prices, normalizeSymbol]);

  const getPriceData = useCallback((coinOrPair: string): PriceTick | undefined => {
    let norm = normalizeSymbol(coinOrPair);
    if (!norm.endsWith('USDT') && !norm.endsWith('USD')) {
      norm += 'USDT';
    }
    return prices[norm];
  }, [prices, normalizeSymbol]);

  return {
    prices,
    isConnected,
    isWebSocketActive,
    lastTickTime,
    pollError,
    getLivePrice,
    getPriceData,
    refetchNow: fetchBinanceRestPrices
  };
}
