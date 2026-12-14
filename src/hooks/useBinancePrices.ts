import { useState, useEffect, useRef, useCallback, useMemo } from 'react';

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
  source: 'WebSocket' | 'REST' | 'Initial';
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

// Pass through exact real Binance market price 1:1 so signals and live ticker feeds match real market movements
export function calibrateToRealMarket(_symbol: string, rawPrice: number): number {
  return rawPrice;
}

export function useBinancePrices(inputSymbols: string[] = DEFAULT_SYMBOLS) {
  const symbolsKey = inputSymbols.map(s => s.replace(/[^A-Za-z0-9]/g, '').toUpperCase()).sort().join(',');

  const symbols = useMemo(() => {
    const set = new Set<string>();
    symbolsKey.split(',').filter(Boolean).forEach(s => {
      set.add(s.endsWith('USDT') || s.endsWith('USD') ? s : `${s}USDT`);
    });
    return Array.from(set);
  }, [symbolsKey]);

  // Zero hardcoded mock prices: state starts empty and hydrates strictly via public Binance REST & WebSocket
  const [prices, setPrices] = useState<Record<string, PriceTick>>({});

  const [isConnected, setIsConnected] = useState(false);
  const [isWebSocketActive, setIsWebSocketActive] = useState(false);
  const [lastTickTime, setLastTickTime] = useState<number>(Date.now());
  const [pollError, setPollError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Normalize symbol (e.g. "BTC/USDT" -> "BTCUSDT")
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

  // Update single symbol state (used by real-time WebSocket trade ticks)
  const updatePriceData = useCallback((symbol: string, rawPrice: number, change24h?: number, high?: number, low?: number, source: 'WebSocket' | 'REST' = 'REST') => {
    const norm = normalizeSymbol(symbol);
    const finalPrice = calibrateToRealMarket(norm, rawPrice);

    setPrices(prev => {
      const current = prev[norm];
      const oldPrice = current ? current.price : finalPrice;
      const tick: 'up' | 'down' | 'none' = finalPrice > oldPrice ? 'up' : finalPrice < oldPrice ? 'down' : 'none';

      return {
        ...prev,
        [norm]: {
          symbol: norm,
          price: finalPrice,
          rawApiPrice: rawPrice,
          change24h: change24h !== undefined ? change24h : (current ? current.change24h : 0),
          high24h: high ? calibrateToRealMarket(norm, high) : (current && current.high24h > 0 ? Math.max(current.high24h, finalPrice) : finalPrice),
          low24h: low ? calibrateToRealMarket(norm, low) : (current && current.low24h > 0 ? Math.min(current.low24h, finalPrice) : finalPrice),
          volume24h: current ? current.volume24h : '--',
          tickDirection: tick,
          lastUpdated: Date.now(),
          source
        }
      };
    });
    setLastTickTime(Date.now());
    setIsConnected(true);
  }, [normalizeSymbol]);

  // Batch update multiple symbols in one React render pass (used by 5s REST polling)
  const batchUpdatePrices = useCallback((items: Array<{ symbol: string; rawPrice: number }>) => {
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
          source: 'REST'
        };
      });
      return next;
    });
    setLastTickTime(now);
    setIsConnected(true);
  }, [normalizeSymbol]);

  // Batch update 24hr stats (real change24h, high24h, low24h, quoteVolume from Binance)
  const batchUpdate24hrStats = useCallback((items: Array<{
    symbol: string;
    lastPrice: number;
    change24h: number;
    high24h: number;
    low24h: number;
    quoteVolume: number;
  }>) => {
    if (items.length === 0) return;
    const now = Date.now();
    setPrices(prev => {
      const next = { ...prev };
      items.forEach(item => {
        const norm = normalizeSymbol(item.symbol);
        const current = prev[norm];
        const livePrice = current && current.price > 0 ? current.price : item.lastPrice;
        if (!livePrice || livePrice <= 0) return;
        next[norm] = {
          symbol: norm,
          price: livePrice,
          rawApiPrice: current ? current.rawApiPrice : item.lastPrice,
          change24h: item.change24h,
          high24h: item.high24h > 0 ? item.high24h : livePrice,
          low24h: item.low24h > 0 ? item.low24h : livePrice,
          volume24h: formatVolumeUsd(item.quoteVolume),
          tickDirection: current ? current.tickDirection : 'none',
          lastUpdated: current ? Math.max(current.lastUpdated, now) : now,
          source: current ? current.source : 'REST'
        };
      });
      return next;
    });
    setIsConnected(true);
  }, [normalizeSymbol, formatVolumeUsd]);

  // REST Polling Function: Polls Binance Public REST API for tracked symbols
  const fetchBinanceRestPrices = useCallback(async () => {
    if (symbols.length === 0) return;

    const applyTickerArray = (data: Array<{ symbol: string; price: string }>) => {
      const symbolSet = new Set(symbols);
      const updates: Array<{ symbol: string; rawPrice: number }> = [];
      data.forEach((item) => {
        if (symbolSet.has(item.symbol)) {
          const raw = parseFloat(item.price);
          if (!isNaN(raw) && raw > 0) {
            updates.push({ symbol: item.symbol, rawPrice: raw });
          }
        }
      });
      batchUpdatePrices(updates);
      setPollError(null);
    };

    try {
      // 1. Try targeted Binance batch if <= 10 symbols, otherwise fetch full ticker list so non-Binance-spot pairs don't 400 the batch
      if (symbols.length <= 10) {
        const encodedSymbols = encodeURIComponent(JSON.stringify(symbols));
        const res = await fetch(`https://api.binance.com/api/v3/ticker/price?symbols=${encodedSymbols}`);
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data)) {
            applyTickerArray(data);
            return;
          }
        }
      }

      // 2. Direct full Binance ticker endpoint
      const allRes = await fetch('https://api.binance.com/api/v3/ticker/price');
      if (allRes.ok) {
        const allData = await allRes.json();
        if (Array.isArray(allData)) {
          applyTickerArray(allData);
          return;
        }
      }

      // 3. Official Binance data mirror fallback (bypasses HTTP 451 geo-restrictions)
      const mirrorRes = await fetch('https://data-api.binance.vision/api/v3/ticker/price');
      if (mirrorRes.ok) {
        const mirrorData = await mirrorRes.json();
        if (Array.isArray(mirrorData)) {
          applyTickerArray(mirrorData);
          return;
        }
      }
      throw new Error(`Binance REST returned ${allRes.status}`);
    } catch {
      // 4. Fallback to local server proxy endpoint if direct browser call hits CORS/rate-limit
      try {
        const proxyRes = await fetch('/api/binance/prices');
        if (proxyRes.ok) {
          const proxyData = await proxyRes.json();
          if (Array.isArray(proxyData)) {
            applyTickerArray(proxyData);
            return;
          }
        }
        throw new Error(`Proxy returned ${proxyRes.status}`);
      } catch (err: any) {
        setPollError(err?.message || 'Unable to reach Binance API. Retrying...');
        setIsConnected(false);
      }
    }
  }, [symbols, batchUpdatePrices]);

  // Fetch 24hr stats (real 24h % change, high, low, volume) from Binance Public API
  const fetchBinance24hrStats = useCallback(async () => {
    if (symbols.length === 0) return;
    const symbolSet = new Set(symbols);

    const apply24hrArray = (data: any[]) => {
      const updates: Array<{
        symbol: string;
        lastPrice: number;
        change24h: number;
        high24h: number;
        low24h: number;
        quoteVolume: number;
      }> = [];
      data.forEach(d => {
        if (d && symbolSet.has(d.symbol)) {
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
        batchUpdate24hrStats(updates);
      }
    };

    for (const url of [
      'https://api.binance.com/api/v3/ticker/24hr',
      'https://data-api.binance.vision/api/v3/ticker/24hr',
      '/api/binance/ticker24hr'
    ]) {
      try {
        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data)) {
            apply24hrArray(data);
            return;
          }
        }
      } catch {
        // Try next endpoint
      }
    }
  }, [symbols, batchUpdate24hrStats]);

  // WebSocket Connection + 5s REST Polling + 30s 24hr Stats Polling
  useEffect(() => {
    if (symbols.length === 0) return;
    let isMounted = true;

    // Fetch immediately on mount
    fetchBinanceRestPrices();
    fetchBinance24hrStats();

    // Setup Binance WebSocket multi-stream for real-time trade ticks
    const streamParams = symbols.map(s => `${s.toLowerCase()}@trade`).join('/');
    const wsUrl = `wss://stream.binance.com:9443/stream?streams=${streamParams}`;

    function connectWebSocket() {
      if (!isMounted) return;
      try {
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          if (!isMounted) return;
          setIsWebSocketActive(true);
          setIsConnected(true);
          setPollError(null);
        };

        ws.onmessage = (event) => {
          if (!isMounted) return;
          try {
            const msg = JSON.parse(event.data);
            if (msg && msg.data) {
              const d = msg.data;
              const sym = d.s; // Symbol (e.g. "BTCUSDT")
              const p = parseFloat(d.p); // Trade price
              if (sym && !isNaN(p) && p > 0) {
                updatePriceData(sym, p, undefined, undefined, undefined, 'WebSocket');
              }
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

    // Continuous REST polling every 5 seconds & 24hr stats every 30 seconds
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
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [symbols, fetchBinanceRestPrices, fetchBinance24hrStats, updatePriceData]);

  // Helper method to look up a price for any coin format (e.g. "BTC", "BTC/USDT", "BTCUSDT")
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
