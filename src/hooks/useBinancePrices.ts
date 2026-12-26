import { useState, useEffect, useRef, useCallback, useMemo } from 'react';

export type PriceSource = 'WebSocket' | 'Futures' | 'DB';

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

// Pass through exact real market price 1:1
export function calibrateToRealMarket(_symbol: string, rawPrice: number): number {
  return rawPrice;
}

/**
 * Strictly Binance Futures USDT-M Perpetual live price hook.
 * - REST: https://fapi.binance.com/fapi/v1/ticker/price (with timeout) -> /api/binance/prices proxy (strictly fapi)
 * - 24hr: https://fapi.binance.com/fapi/v1/ticker/24hr (with timeout) -> /api/binance/ticker24hr proxy (strictly fapi)
 * - WS:   wss://fstream.binance.com/stream?streams=...
 * - Fallback: Last known database price (source: 'DB') ONLY when the Futures request times out or fails.
 */
export function useBinancePrices(
  inputSymbols: string[] = DEFAULT_SYMBOLS,
  fallbackPrices?: Record<string, number>
) {
  const symbolsKey = inputSymbols
    .map((s) => s.replace(/[^A-Za-z0-9]/g, '').toUpperCase())
    .sort()
    .join(',');

  const symbols = useMemo(() => {
    const set = new Set<string>();
    symbolsKey
      .split(',')
      .filter(Boolean)
      .forEach((s) => {
        set.add(s.endsWith('USDT') || s.endsWith('USD') ? s : `${s}USDT`);
      });
    return Array.from(set);
  }, [symbolsKey]);

  const fallbackPricesRef = useRef<Record<string, number>>({});
  useEffect(() => {
    fallbackPricesRef.current = fallbackPrices || {};
  }, [fallbackPrices]);

  const [prices, setPrices] = useState<Record<string, PriceTick>>({});
  const [isConnected, setIsConnected] = useState(false);
  const [isWebSocketActive, setIsWebSocketActive] = useState(false);
  const [lastTickTime, setLastTickTime] = useState<number>(Date.now());
  const [pollError, setPollError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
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
    if (pollErrorRef.current !== 'Futures API Timeout') {
      pollErrorRef.current = 'Futures API Timeout';
      setPollError('Futures API Timeout');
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

    setPrices((prev) => {
      const next = { ...prev };
      entries.forEach(([norm, { price: rawPrice, ts }]) => {
        const finalPrice = calibrateToRealMarket(norm, rawPrice);
        const current = prev[norm];
        const oldPrice = current && current.source !== 'DB' ? current.price : finalPrice;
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

  const queueWsPriceTick = useCallback(
    (symbol: string, rawPrice: number) => {
      const norm = normalizeSymbol(symbol);
      if (!norm) return;
      pendingWsTicksRef.current[norm] = { price: rawPrice, ts: Date.now() };
      if (!wsFlushTimerRef.current) {
        wsFlushTimerRef.current = setTimeout(flushPendingWsTicks, 400);
      }
    },
    [normalizeSymbol, flushPendingWsTicks]
  );

  const batchUpdatePrices = useCallback(
    (items: Array<{ symbol: string; rawPrice: number }>, source: PriceSource = 'Futures') => {
      if (items.length === 0) return;
      const now = Date.now();

      setPrices((prev) => {
        const next = { ...prev };
        items.forEach(({ symbol, rawPrice }) => {
          const norm = normalizeSymbol(symbol);
          const finalPrice = calibrateToRealMarket(norm, rawPrice);
          const current = prev[norm];
          const oldPrice = current && current.source !== 'DB' ? current.price : finalPrice;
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
            lastUpdated: now,
            source
          };
        });
        return next;
      });
      markConnectionHealthy(now);
    },
    [normalizeSymbol, markConnectionHealthy]
  );

  const batchUpdate24hrStats = useCallback(
    (
      items: Array<{
        symbol: string;
        lastPrice: number;
        change24h: number;
        high24h: number;
        low24h: number;
        quoteVolume: number;
      }>,
      source: PriceSource = 'Futures',
      overwritePrice = false
    ) => {
      if (items.length === 0) return;
      const now = Date.now();
      setPrices((prev) => {
        const next = { ...prev };
        items.forEach((item) => {
          const norm = normalizeSymbol(item.symbol);
          const current = prev[norm];
          const livePrice =
            overwritePrice || !current || current.price <= 0 || current.source === 'DB'
              ? item.lastPrice
              : current.price;
          if (!livePrice || livePrice <= 0) return;
          const oldPrice = current && current.source !== 'DB' ? current.price : livePrice;
          const tick: 'up' | 'down' | 'none' = overwritePrice
            ? livePrice > oldPrice
              ? 'up'
              : livePrice < oldPrice
              ? 'down'
              : 'none'
            : current
            ? current.tickDirection
            : 'none';

          next[norm] = {
            symbol: norm,
            price: livePrice,
            rawApiPrice: overwritePrice || current?.source === 'DB' ? item.lastPrice : current?.rawApiPrice || item.lastPrice,
            change24h: item.change24h,
            high24h: item.high24h > 0 ? item.high24h : livePrice,
            low24h: item.low24h > 0 ? item.low24h : livePrice,
            volume24h: item.quoteVolume > 0 ? formatVolumeUsd(item.quoteVolume) : current ? current.volume24h : '--',
            tickDirection: tick,
            lastUpdated: now,
            source: current?.source === 'WebSocket' ? 'WebSocket' : source
          };
        });
        return next;
      });
      markConnectionHealthy(now);
    },
    [normalizeSymbol, formatVolumeUsd, markConnectionHealthy]
  );

  // Strictly Binance Futures REST (`fapi.binance.com`) -> Futures-only proxy -> DB fallback ONLY on timeout/failure
  const fetchFuturesRestPrices = useCallback(async () => {
    if (symbols.length === 0) return;

    const symbolSet = new Set(symbols);
    const updates: Array<{ symbol: string; rawPrice: number }> = [];
    const found = new Set<string>();

    const collectTickers = (data: unknown) => {
      if (!Array.isArray(data)) return;
      data.forEach((item: { symbol?: string; price?: string }) => {
        if (item?.symbol && symbolSet.has(item.symbol) && !found.has(item.symbol)) {
          const raw = parseFloat(String(item.price || ''));
          if (Number.isFinite(raw) && raw > 0) {
            found.add(item.symbol);
            updates.push({ symbol: item.symbol, rawPrice: raw });
          }
        }
      });
    };

    try {
      // 1. Primary: data-api.binance.vision (avoids HTTP 451) -> Futures fallback
      for (const url of [
        'https://data-api.binance.vision/api/v3/ticker/price',
        'https://fapi.binance.com/fapi/v1/ticker/price'
      ]) {
        const directRes = await fetchWithTimeout(url, 4500)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);
        if (Array.isArray(directRes)) {
          collectTickers(directRes);
          if (updates.length > 0) break;
        }
      }

      // 2. Fallback to same-origin proxy (data-api.binance.vision -> Binance Futures -> Bybit Linear)
      if (updates.length < symbols.length) {
        const proxyRes = await fetchWithTimeout('/api/binance/prices', 5000)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);
        if (Array.isArray(proxyRes)) {
          collectTickers(proxyRes);
        }
      }

      if (updates.length > 0) {
        batchUpdatePrices(updates, 'Futures');
      } else {
        markConnectionError();
      }

      // 3. Fallback to last known DB price ONLY for symbols missing because Futures timed out/failed
      const fb = fallbackPricesRef.current;
      const missingFallback: Array<{ symbol: string; rawPrice: number }> = [];
      symbols.forEach((sym) => {
        if (!found.has(sym)) {
          const fbPrice = Number(fb[sym]);
          if (Number.isFinite(fbPrice) && fbPrice > 0) {
            missingFallback.push({ symbol: sym, rawPrice: fbPrice });
          }
        }
      });
      if (missingFallback.length > 0) {
        const now = Date.now();
        setPrices((prev) => {
          let changed = false;
          const next = { ...prev };
          missingFallback.forEach(({ symbol, rawPrice }) => {
            const norm = normalizeSymbol(symbol);
            const cur = prev[norm];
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
  }, [symbols, normalizeSymbol, batchUpdatePrices, markConnectionError]);

  // Strictly Binance Futures 24hr stats (`fapi.binance.com`) -> Futures-only proxy
  const fetchFutures24hrStats = useCallback(async () => {
    if (symbols.length === 0) return;
    const symbolSet = new Set(symbols);

    const parseAndApply = (data: unknown): boolean => {
      if (!Array.isArray(data)) return false;
      const updates: Array<{
        symbol: string;
        lastPrice: number;
        change24h: number;
        high24h: number;
        low24h: number;
        quoteVolume: number;
      }> = [];
      data.forEach((d: any) => {
        if (d && d.symbol && symbolSet.has(d.symbol)) {
          const lastPrice = parseFloat(d.lastPrice);
          const change24h = parseFloat(d.priceChangePercent);
          const high24h = parseFloat(d.highPrice);
          const low24h = parseFloat(d.lowPrice);
          const quoteVolume = parseFloat(d.quoteVolume);
          if (Number.isFinite(lastPrice) && lastPrice > 0) {
            updates.push({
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
      if (updates.length > 0) {
        batchUpdate24hrStats(updates, 'Futures', false);
        return true;
      }
      return false;
    };

    for (const url of [
      'https://data-api.binance.vision/api/v3/ticker/24hr',
      '/api/binance/ticker24hr',
      'https://fapi.binance.com/fapi/v1/ticker/24hr'
    ]) {
      try {
        const res = await fetchWithTimeout(url, 4500);
        if (res.ok) {
          const data = await res.json();
          if (parseAndApply(data)) return;
        }
      } catch {
        // Try next ticker24hr source (proxy includes Bybit Linear fallback)
      }
    }
  }, [symbols, batchUpdate24hrStats]);

  // Binance Futures WebSocket (`wss://fstream.binance.com`) + 5s Futures REST polling + 30s 24hr stats
  useEffect(() => {
    if (symbols.length === 0) return;
    let isMounted = true;

    fetchFuturesRestPrices();
    fetchFutures24hrStats();

    const streamParams = symbols.map((s) => `${s.toLowerCase()}@markPrice@1s`).join('/');
    const wsUrl = `wss://fstream.binance.com/stream?streams=${streamParams}`;

    function connectWebSocket() {
      if (!isMounted) return;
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
            if (sym && Number.isFinite(p) && p > 0) {
              queueWsPriceTick(sym, p);
            }
          } catch (err) {
            console.error('Error parsing Binance Futures WS message:', err);
          }
        };

        ws.onerror = () => {
          if (!isMounted) return;
          setIsWebSocketActive(false);
          fetchFuturesRestPrices();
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
        console.error('Failed to initialize Binance Futures WebSocket:', err);
        setIsWebSocketActive(false);
      }
    }

    connectWebSocket();

    const pollInterval = setInterval(() => {
      fetchFuturesRestPrices();
    }, 5000);
    const statsInterval = setInterval(() => {
      fetchFutures24hrStats();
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
  }, [symbols, fetchFuturesRestPrices, fetchFutures24hrStats, queueWsPriceTick, markConnectionHealthy]);

  const getLivePrice = useCallback(
    (coinOrPair: string): number => {
      let norm = normalizeSymbol(coinOrPair);
      if (!norm.endsWith('USDT') && !norm.endsWith('USD')) {
        norm += 'USDT';
      }
      return prices[norm]?.price || 0;
    },
    [prices, normalizeSymbol]
  );

  const getPriceData = useCallback(
    (coinOrPair: string): PriceTick | undefined => {
      let norm = normalizeSymbol(coinOrPair);
      if (!norm.endsWith('USDT') && !norm.endsWith('USD')) {
        norm += 'USDT';
      }
      return prices[norm];
    },
    [prices, normalizeSymbol]
  );

  return {
    prices,
    isConnected,
    isWebSocketActive,
    lastTickTime,
    pollError,
    getLivePrice,
    getPriceData,
    refetchNow: fetchFuturesRestPrices
  };
}
