import { useEffect, useRef, useState, useCallback } from 'react';
import type {
  DeltaRiverKline,
  DeltaRiverTrade,
  DeltaRiverDepthSnapshot
} from '../engine/deltaRiverEngine';

export type DeltaRiverFeedStatus = 'CONNECTING' | 'LIVE_WS' | 'REST_FALLBACK' | 'RECONNECTING' | 'STALE' | 'DISCONNECTED' | 'ERROR';

export interface DomHistoryFrame {
  ts: number;
  bids: Array<[number, number]>;
  asks: Array<[number, number]>;
  bestBid: number;
  bestAsk: number;
}

const MAX_TRADES_BUFFER = 800;
const MAX_DOM_HISTORY = 48;
const STALE_THRESHOLD_MS = 12_000;

export function intervalToMsClient(tf: string): number {
  switch (tf) {
    case '1m': return 60_000;
    case '5m': return 300_000;
    case '15m': return 900_000;
    case '1h': return 3_600_000;
    case '4h': return 14_400_000;
    case '1d': return 86_400_000;
    default: return 900_000;
  }
}

function parseKlineRows(raw: unknown): DeltaRiverKline[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((r: any) => ({
      openTime: Number(r[0]),
      open: parseFloat(r[1]),
      high: parseFloat(r[2]),
      low: parseFloat(r[3]),
      close: parseFloat(r[4]),
      volume: parseFloat(r[5]),
      takerBuyBaseVol: Number.isFinite(parseFloat(r[9])) ? parseFloat(r[9]) : parseFloat(r[5]) * 0.5
    }))
    .filter((k) => Number.isFinite(k.openTime) && Number.isFinite(k.close) && k.close > 0);
}

export function useDeltaRiverFeed(symbol: string, timeframe: string) {
  const cleanSymbol = symbol.trim().toUpperCase();
  const [klines, setKlines] = useState<DeltaRiverKline[]>([]);
  const [trades, setTrades] = useState<DeltaRiverTrade[]>([]);
  const [depth, setDepth] = useState<DeltaRiverDepthSnapshot | null>(null);
  const [prevDepth, setPrevDepth] = useState<DeltaRiverDepthSnapshot | null>(null);
  const [domHistory, setDomHistory] = useState<DomHistoryFrame[]>([]);
  const [feedStatus, setFeedStatus] = useState<DeltaRiverFeedStatus>('CONNECTING');
  const [feedSource, setFeedSource] = useState<string>('initializing');
  const [lastUpdateAt, setLastUpdateAt] = useState<number>(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [livePrice, setLivePrice] = useState<number>(0);

  const seenTradeIdsRef = useRef<Set<string>>(new Set());
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectAttemptRef = useRef<number>(0);
  const lastDepthRef = useRef<DeltaRiverDepthSnapshot | null>(null);
  const lastUpdateRef = useRef<number>(0);
  const reqIdRef = useRef<number>(0);
  const unmountedRef = useRef<boolean>(false);

  const pushDomHistory = useCallback((snap: DeltaRiverDepthSnapshot) => {
    if (!snap.bids.length || !snap.asks.length) return;
    setDomHistory((prev) => {
      const next: DomHistoryFrame[] = [
        ...prev,
        {
          ts: snap.ts,
          bids: snap.bids.slice(0, 20),
          asks: snap.asks.slice(0, 20),
          bestBid: snap.bids[0][0],
          bestAsk: snap.asks[0][0]
        }
      ];
      return next.length > MAX_DOM_HISTORY ? next.slice(next.length - MAX_DOM_HISTORY) : next;
    });
  }, []);

  const mergeDedupedTrades = useCallback((incoming: DeltaRiverTrade[]) => {
    if (!incoming.length) return;
    const seen = seenTradeIdsRef.current;
    const fresh: DeltaRiverTrade[] = [];
    for (const tr of incoming) {
      if (!tr.id || seen.has(tr.id)) continue;
      seen.add(tr.id);
      fresh.push(tr);
    }
    if (!fresh.length) return;
    if (seen.size > MAX_TRADES_BUFFER * 3) {
      // Prune oldest seen keys while keeping recent buffer clean
      const arr = Array.from(seen);
      seenTradeIdsRef.current = new Set(arr.slice(arr.length - MAX_TRADES_BUFFER * 2));
    }
    const latestTrade = fresh[fresh.length - 1];
    if (latestTrade?.price > 0) setLivePrice(latestTrade.price);
    setTrades((prev) => {
      const merged = [...prev, ...fresh].sort((a, b) => a.time - b.time);
      return merged.length > MAX_TRADES_BUFFER ? merged.slice(merged.length - MAX_TRADES_BUFFER) : merged;
    });
  }, []);

  const fetchRestSnapshot = useCallback(async (isInitial = false) => {
    if (unmountedRef.current) return;
    const myReqId = reqIdRef.current;
    if (isInitial) setLoading(true);
    try {
      const [kRes, tRes, dRes] = await Promise.allSettled([
        fetch(`/api/binance/klines?symbol=${encodeURIComponent(cleanSymbol)}&interval=${encodeURIComponent(timeframe)}&limit=180`),
        fetch(`/api/deltariver/aggtrades?symbol=${encodeURIComponent(cleanSymbol)}&limit=400`),
        fetch(`/api/deltariver/depth?symbol=${encodeURIComponent(cleanSymbol)}&limit=100`)
      ]);

      // Ignore stale responses if the user switched symbol/timeframe mid-flight
      if (unmountedRef.current || myReqId !== reqIdRef.current) return;

      let anyOk = false;
      if (kRes.status === 'fulfilled' && kRes.value.ok) {
        const parsed = parseKlineRows(await kRes.value.json());
        if (!unmountedRef.current && myReqId === reqIdRef.current && parsed.length > 0) {
          setKlines(parsed);
          setLivePrice((prev) => (prev > 0 ? prev : parsed[parsed.length - 1].close));
          anyOk = true;
        }
      }
      if (tRes.status === 'fulfilled' && tRes.value.ok) {
        const tj = await tRes.value.json();
        if (!unmountedRef.current && myReqId === reqIdRef.current && Array.isArray(tj?.trades) && tj.trades.length > 0) {
          mergeDedupedTrades(tj.trades);
          if (tj.source) setFeedSource(String(tj.source));
          anyOk = true;
        }
      }
      if (dRes.status === 'fulfilled' && dRes.value.ok) {
        const dj = await dRes.value.json();
        if (!unmountedRef.current && myReqId === reqIdRef.current && Array.isArray(dj?.bids) && Array.isArray(dj?.asks) && dj.bids.length > 0) {
          const snap: DeltaRiverDepthSnapshot = {
            symbol: cleanSymbol,
            source: String(dj.source || 'rest'),
            lastUpdateId: Number(dj.lastUpdateId || 0),
            ts: Number(dj.ts || Date.now()),
            bids: dj.bids,
            asks: dj.asks
          };
          setPrevDepth(lastDepthRef.current);
          lastDepthRef.current = snap;
          setDepth(snap);
          pushDomHistory(snap);
          setFeedSource(snap.source);
          anyOk = true;
        }
      }

      if (unmountedRef.current || myReqId !== reqIdRef.current) return;

      if (anyOk) {
        const now = Date.now();
        lastUpdateRef.current = now;
        setLastUpdateAt(now);
        setErrorMessage(null);
        setFeedStatus((prev) => (prev === 'LIVE_WS' ? 'LIVE_WS' : 'REST_FALLBACK'));
      } else {
        setErrorMessage('Unable to reach Binance or Bybit market feeds.');
        setFeedStatus('ERROR');
      }
    } catch (err: any) {
      if (unmountedRef.current || myReqId !== reqIdRef.current) return;
      setErrorMessage(err?.message || 'Feed connection error');
      setFeedStatus('ERROR');
    } finally {
      if (isInitial && !unmountedRef.current && myReqId === reqIdRef.current) {
        setLoading(false);
      }
    }
  }, [cleanSymbol, timeframe, mergeDedupedTrades, pushDomHistory]);

  // Reset buffers on symbol/timeframe change
  useEffect(() => {
    unmountedRef.current = false;
    reqIdRef.current += 1;
    lastUpdateRef.current = 0;
    seenTradeIdsRef.current.clear();
    lastDepthRef.current = null;
    setKlines([]);
    setTrades([]);
    setDepth(null);
    setPrevDepth(null);
    setDomHistory([]);
    setLivePrice(0);
    setLastUpdateAt(0);
    setErrorMessage(null);
    setFeedStatus('CONNECTING');
    reconnectAttemptRef.current = 0;

    void fetchRestSnapshot(true);

    // Connect Binance public combined WebSocket (aggTrade + depth20@100ms)
    let reconnectTimer: number | null = null;
    let lastDomPush = 0;
    const symLower = cleanSymbol.toLowerCase();

    const connectWs = () => {
      if (unmountedRef.current) return;
      try {
        const ws = new WebSocket(
          `wss://stream.binance.com:9443/stream?streams=${symLower}@aggTrade/${symLower}@depth20@100ms`
        );
        wsRef.current = ws;

        ws.onopen = () => {
          if (unmountedRef.current) {
            ws.close();
            return;
          }
          reconnectAttemptRef.current = 0;
          setFeedStatus('LIVE_WS');
          setFeedSource('binance-ws');
          setErrorMessage(null);
        };

        ws.onmessage = (evt) => {
          if (unmountedRef.current) return;
          try {
            const msg = JSON.parse(evt.data);
            const stream = String(msg?.stream || '');
            const payload = msg?.data;
            if (!payload) return;

            if (stream.endsWith('@aggTrade')) {
              const price = parseFloat(payload.p);
              const qty = parseFloat(payload.q);
              const isBuyerMaker = Boolean(payload.m);
              if (Number.isFinite(price) && Number.isFinite(qty) && qty > 0) {
                const trade: DeltaRiverTrade = {
                  id: String(payload.a),
                  price,
                  qty,
                  quoteQty: price * qty,
                  time: Number(payload.T || Date.now()),
                  isBuyerMaker,
                  side: isBuyerMaker ? 'SELL' : 'BUY'
                };
                mergeDedupedTrades([trade]);
                const now = Date.now();
                lastUpdateRef.current = now;
                setLastUpdateAt(now);
                setFeedStatus('LIVE_WS');
              }
            } else if (stream.includes('@depth')) {
              const now = Date.now();
              if (now - lastDomPush < 450) return; // Smooth UI render cadence (~2Hz)
              lastDomPush = now;
              const bids: Array<[number, number]> = Array.isArray(payload.bids)
                ? payload.bids.map((r: [string, string]) => [parseFloat(r[0]), parseFloat(r[1])])
                : [];
              const asks: Array<[number, number]> = Array.isArray(payload.asks)
                ? payload.asks.map((r: [string, string]) => [parseFloat(r[0]), parseFloat(r[1])])
                : [];
              if (bids.length > 0 && asks.length > 0) {
                const snap: DeltaRiverDepthSnapshot = {
                  symbol: cleanSymbol,
                  source: 'binance-ws',
                  lastUpdateId: Number(payload.lastUpdateId || 0),
                  ts: now,
                  bids,
                  asks
                };
                setPrevDepth(lastDepthRef.current);
                lastDepthRef.current = snap;
                setDepth(snap);
                pushDomHistory(snap);
                lastUpdateRef.current = now;
                setLastUpdateAt(now);
              }
            }
          } catch {
            // Ignore malformed frame
          }
        };

        ws.onerror = () => {
          if (!unmountedRef.current) {
            setFeedStatus('REST_FALLBACK');
          }
        };

        ws.onclose = () => {
          if (unmountedRef.current) return;
          reconnectAttemptRef.current += 1;
          if (reconnectAttemptRef.current <= 5) {
            setFeedStatus('RECONNECTING');
            const delay = Math.min(15_000, 1_500 * Math.pow(1.6, reconnectAttemptRef.current));
            reconnectTimer = window.setTimeout(connectWs, delay);
          } else {
            setFeedStatus('REST_FALLBACK');
          }
        };
      } catch {
        setFeedStatus('REST_FALLBACK');
      }
    };

    connectWs();

    // Periodic REST poll keeps klines fresh and acts as seamless WS fallback
    const restPollTimer = window.setInterval(() => {
      void fetchRestSnapshot(false);
    }, 6_000);

    // Staleness guard: never display stale DOM/volume as LIVE
    const staleTimer = window.setInterval(() => {
      const ts = lastUpdateRef.current;
      if (ts > 0 && Date.now() - ts > STALE_THRESHOLD_MS) {
        setFeedStatus('STALE');
      }
    }, 3_000);

    return () => {
      unmountedRef.current = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      window.clearInterval(restPollTimer);
      window.clearInterval(staleTimer);
      if (wsRef.current) {
        try { wsRef.current.close(); } catch { /* ignore */ }
        wsRef.current = null;
      }
    };
  }, [cleanSymbol, timeframe, fetchRestSnapshot, mergeDedupedTrades, pushDomHistory]);

  const isStale = lastUpdateAt > 0 && Date.now() - lastUpdateAt > STALE_THRESHOLD_MS;

  return {
    klines,
    trades,
    depth,
    prevDepth,
    domHistory,
    livePrice,
    feedStatus,
    feedSource,
    lastUpdateAt,
    isStale,
    errorMessage,
    loading,
    refreshNow: () => fetchRestSnapshot(false)
  };
}
