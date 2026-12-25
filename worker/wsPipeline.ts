import WebSocket from 'ws';
import type { UnifiedKlineBar } from '../src/engine/unifiedConfluence';

export type WorkerTimeframe = '1m' | '5m' | '15m' | '1h' | '4h';

export const TOP_50_FUTURES_PAIRS: string[] = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT',
  'DOGEUSDT', 'ADAUSDT', 'SUIUSDT', 'AVAXUSDT', 'LINKUSDT',
  'DOTUSDT', 'TRXUSDT', 'TONUSDT', 'SHIBUSDT', 'LTCUSDT',
  'BCHUSDT', 'NEARUSDT', 'APTUSDT', 'UNIUSDT', 'ICPUSDT',
  'PEPEUSDT', 'WIFUSDT', 'ARBUSDT', 'OPUSDT', 'INJUSDT',
  'FILUSDT', 'ETCUSDT', 'ATOMUSDT', 'RENDERUSDT', 'FETUSDT',
  'AAVEUSDT', 'TAOUSDT', 'STXUSDT', 'SEIUSDT', 'IMXUSDT',
  'GRTUSDT', 'TIAUSDT', 'RUNEUSDT', 'MKRUSDT', 'LDOUSDT',
  'JUPUSDT', 'ENAUSDT', 'ONDOUSDT', 'ORDIUSDT', 'PENDLEUSDT',
  'PYTHUSDT', 'BONKUSDT', 'FLOKIUSDT', 'GALAUSDT', 'FTMUSDT'
];

const TIMEFRAMES: WorkerTimeframe[] = ['1m', '5m', '15m', '1h', '4h'];
const MAX_BUFFER_CANDLES = 500;
const BINANCE_REST_HOSTS = [
  'https://data-api.binance.vision',
  'https://fapi.binance.com',
  'https://api.binance.com'
];

export interface AggTradeTick {
  symbol: string;
  price: number;
  qty: number;
  isBuyerMaker: boolean; // false => aggressive taker BUY; true => aggressive taker SELL
  timestamp: number;
}

export interface OrderBookDepthSnapshot {
  obi: number;
  bidVolTop20: number;
  askVolTop20: number;
  updatedAt: number;
}

export class RollingBuffer500 {
  private readonly store = new Map<string, UnifiedKlineBar[]>();
  private readonly cvdAccumulator = new Map<string, number>();
  private readonly depthStore = new Map<string, OrderBookDepthSnapshot>();
  private readonly liquidations = new Map<string, Array<{ side: string; notional: number; ts: number }>>();

  private key(symbol: string, tf: WorkerTimeframe): string {
    return `${symbol.toUpperCase()}:${tf}`;
  }

  public seed(symbol: string, tf: WorkerTimeframe, bars: UnifiedKlineBar[]): void {
    const trimmed = bars.slice(-MAX_BUFFER_CANDLES);
    this.store.set(this.key(symbol, tf), trimmed);
  }

  public get(symbol: string, tf: WorkerTimeframe): UnifiedKlineBar[] {
    return this.store.get(this.key(symbol, tf)) || [];
  }

  public upsertBar(symbol: string, tf: WorkerTimeframe, bar: UnifiedKlineBar): void {
    const k = this.key(symbol, tf);
    const list = this.store.get(k) || [];
    if (list.length === 0) {
      this.store.set(k, [bar]);
      return;
    }
    const last = list[list.length - 1];
    if (last.openTime === bar.openTime) {
      const mergedBuy = bar.takerBuyBaseVol > 0 ? bar.takerBuyBaseVol : last.takerBuyBaseVol;
      list[list.length - 1] = { ...bar, takerBuyBaseVol: mergedBuy };
    } else if (bar.openTime > last.openTime) {
      list.push(bar);
      if (list.length > MAX_BUFFER_CANDLES) {
        list.splice(0, list.length - MAX_BUFFER_CANDLES);
      }
    }
    this.store.set(k, list);
  }

  public applyAggTrade(tick: AggTradeTick): void {
    const sym = tick.symbol.toUpperCase();
    const signedDelta = tick.isBuyerMaker ? -tick.qty : tick.qty;
    this.cvdAccumulator.set(sym, (this.cvdAccumulator.get(sym) || 0) + signedDelta);

    for (const tf of TIMEFRAMES) {
      const list = this.store.get(this.key(sym, tf));
      if (list && list.length > 0) {
        const last = list[list.length - 1];
        if (!tick.isBuyerMaker) {
          last.takerBuyBaseVol += tick.qty;
        }
        last.close = tick.price;
        if (tick.price > last.high) last.high = tick.price;
        if (tick.price < last.low) last.low = tick.price;
      }
    }
  }

  public updateDepth(symbol: string, bids: Array<[string, string]>, asks: Array<[string, string]>): void {
    const sym = symbol.toUpperCase();
    const bidVolTop20 = bids.slice(0, 20).reduce((s, r) => s + (parseFloat(r[1]) || 0), 0);
    const askVolTop20 = asks.slice(0, 20).reduce((s, r) => s + (parseFloat(r[1]) || 0), 0);
    const denom = bidVolTop20 + askVolTop20;
    const obi = denom > 1e-9 ? (bidVolTop20 - askVolTop20) / denom : 0;
    this.depthStore.set(sym, {
      obi: Number(obi.toFixed(4)),
      bidVolTop20: Number(bidVolTop20.toFixed(2)),
      askVolTop20: Number(askVolTop20.toFixed(2)),
      updatedAt: Date.now()
    });
  }

  public getDepth(symbol: string): OrderBookDepthSnapshot | null {
    return this.depthStore.get(symbol.toUpperCase()) || null;
  }

  public recordForceOrder(symbol: string, side: string, notional: number, ts: number): void {
    const sym = symbol.toUpperCase();
    const list = this.liquidations.get(sym) || [];
    list.push({ side, notional, ts });
    if (list.length > 100) list.splice(0, list.length - 100);
    this.liquidations.set(sym, list);
  }

  public getLiveCvd(symbol: string): number {
    return this.cvdAccumulator.get(symbol.toUpperCase()) || 0;
  }
}

export interface WsPipelineCallbacks {
  onCandleClosed: (symbol: string, tf: WorkerTimeframe, bars: UnifiedKlineBar[]) => Promise<void> | void;
  onPriceTick?: (symbol: string, price: number, timestamp: number) => Promise<void> | void;
  onStatusChange?: (provider: 'BINANCE_WS' | 'BYBIT_WS' | 'RECONNECTING') => void;
}

export class FuturesWebSocketPipeline {
  public readonly buffer = new RollingBuffer500();
  private readonly symbols: string[];
  private readonly callbacks: WsPipelineCallbacks;
  private sockets: WebSocket[] = [];
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(symbols: string[], callbacks: WsPipelineCallbacks) {
    this.symbols = symbols.map((s) => s.toUpperCase());
    this.callbacks = callbacks;
  }

  public async start(): Promise<void> {
    this.stopped = false;
    await this.backfillAllBuffers();
    this.connectStream();
  }

  public stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.closeAllSockets();
  }

  private closeAllSockets(): void {
    for (const ws of this.sockets) {
      ws.removeAllListeners();
      try {
        ws.close();
      } catch {
        // Ignore close error
      }
    }
    this.sockets = [];
  }

  // Concurrency-bounded parallel REST backfill for 50 pairs x 5 timeframes (500 candles)
  private async backfillAllBuffers(): Promise<void> {
    const concurrency = 6;
    for (let i = 0; i < this.symbols.length; i += concurrency) {
      const batch = this.symbols.slice(i, i + concurrency);
      await Promise.all(
        batch.map(async (sym) => {
          const results = await Promise.all(
            TIMEFRAMES.map(async (tf) => ({
              tf,
              bars: await this.fetchRestBackfill(sym, tf, MAX_BUFFER_CANDLES)
            }))
          );
          for (const { tf, bars } of results) {
            if (bars.length > 0) {
              this.buffer.seed(sym, tf, bars);
            }
          }
        })
      );
    }
  }

  private async fetchRestBackfill(
    symbol: string,
    tf: WorkerTimeframe,
    limit: number
  ): Promise<UnifiedKlineBar[]> {
    for (const host of BINANCE_REST_HOSTS) {
      const endpoint = host.includes('fapi')
        ? `${host}/fapi/v1/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`
        : `${host}/api/v3/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`;
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 8000);
        const res = await fetch(endpoint, { signal: ctrl.signal });
        clearTimeout(t);
        if (!res.ok) continue;
        const raw = (await res.json()) as unknown[];
        if (!Array.isArray(raw) || raw.length === 0) continue;
        return raw.map((row: any) => ({
          openTime: Number(row[0]),
          open: parseFloat(row[1]),
          high: parseFloat(row[2]),
          low: parseFloat(row[3]),
          close: parseFloat(row[4]),
          volume: parseFloat(row[5]),
          takerBuyBaseVol: parseFloat(row[9] || 0)
        }));
      } catch {
        // Try next mirror
      }
    }
    // Fallback: Bybit public Futures API (/v5/market/kline)
    try {
      const bybitInterval = tf === '1m' ? '1' : tf === '5m' ? '5' : tf === '15m' ? '15' : tf === '1h' ? '60' : '240';
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      const res = await fetch(
        `https://api.bybit.com/v5/market/kline?category=linear&symbol=${encodeURIComponent(symbol)}&interval=${bybitInterval}&limit=${Math.min(1000, limit)}`,
        { signal: ctrl.signal }
      );
      clearTimeout(t);
      if (res.ok) {
        const json = (await res.json()) as { result?: { list?: unknown[][] } };
        const list = Array.isArray(json?.result?.list) ? json.result.list : [];
        if (list.length > 0) {
          return list
            .map((row: any[]) => {
              const open = parseFloat(row[1]);
              const close = parseFloat(row[4]);
              const volume = parseFloat(row[5]);
              return {
                openTime: Number(row[0]),
                open,
                high: parseFloat(row[2]),
                low: parseFloat(row[3]),
                close,
                volume,
                takerBuyBaseVol: close >= open ? volume * 0.52 : volume * 0.48
              };
            })
            .filter((b) => Number.isFinite(b.openTime) && Number.isFinite(b.close) && b.close > 0)
            .sort((a, b) => a.openTime - b.openTime);
        }
      }
    } catch {
      // Non-fatal fallback
    }
    return [];
  }

  private connectStream(): void {
    if (this.stopped) return;
    this.closeAllSockets();
    const useBybit = this.reconnectAttempt % 3 === 2;
    if (!useBybit) {
      this.connectBinanceFuturesWs();
    } else {
      this.connectBybitLinearWs();
    }
  }

  private connectBinanceFuturesWs(): void {
    // Chunk into groups of 25 symbols for reliability across 50 pairs + @depth20@100ms + !forceOrder@arr
    const chunkSize = 25;
    for (let i = 0; i < this.symbols.length; i += chunkSize) {
      const group = this.symbols.slice(i, i + chunkSize);
      const streams: string[] = [];
      for (const sym of group) {
        const lower = sym.toLowerCase();
        for (const tf of TIMEFRAMES) {
          streams.push(`${lower}@kline_${tf}`);
        }
        streams.push(`${lower}@aggTrade`);
        streams.push(`${lower}@depth20@100ms`);
      }
      if (i === 0) {
        streams.push('!forceOrder@arr');
      }

      const url = `wss://fstream.binance.com/stream?streams=${streams.join('/')}`;
      const ws = new WebSocket(url);
      this.sockets.push(ws);

      ws.on('open', () => {
        this.reconnectAttempt = 0;
        this.callbacks.onStatusChange?.('BINANCE_WS');
      });

      ws.on('message', async (rawBuf) => {
        try {
          const msg = JSON.parse(rawBuf.toString());
          const data = msg?.data;
          if (!data) return;

          if (data.e === 'aggTrade') {
            const tick: AggTradeTick = {
              symbol: String(data.s),
              price: parseFloat(data.p),
              qty: parseFloat(data.q),
              isBuyerMaker: Boolean(data.m),
              timestamp: Number(data.T || Date.now())
            };
            this.buffer.applyAggTrade(tick);
            await this.callbacks.onPriceTick?.(tick.symbol, tick.price, tick.timestamp);
            return;
          }

          if (data.e === 'depthUpdate' || (Array.isArray(data.b) && Array.isArray(data.a)) || (Array.isArray(data.bids) && Array.isArray(data.asks))) {
            const streamSym = String(data.s || String(msg?.stream || '').split('@')[0]).toUpperCase();
            const bids = (data.b || data.bids || []) as Array<[string, string]>;
            const asks = (data.a || data.asks || []) as Array<[string, string]>;
            if (streamSym && (bids.length || asks.length)) {
              this.buffer.updateDepth(streamSym, bids, asks);
            }
            return;
          }

          if (data.e === 'forceOrder' && data.o) {
            const o = data.o;
            const qty = parseFloat(o.q || '0');
            const px = parseFloat(o.ap || o.p || '0');
            this.buffer.recordForceOrder(String(o.s || ''), String(o.S || 'SELL'), qty * px, Number(data.E || Date.now()));
            return;
          }

          if (data.e === 'kline' && data.k) {
            const k = data.k;
            const symbol = String(k.s || data.s).toUpperCase();
            const tf = String(k.i) as WorkerTimeframe;
            const bar: UnifiedKlineBar = {
              openTime: Number(k.t),
              open: parseFloat(k.o),
              high: parseFloat(k.h),
              low: parseFloat(k.l),
              close: parseFloat(k.c),
              volume: parseFloat(k.v),
              takerBuyBaseVol: parseFloat(k.V || 0)
            };
            this.buffer.upsertBar(symbol, tf, bar);
            if (k.x === true) {
              await this.callbacks.onCandleClosed(symbol, tf, this.buffer.get(symbol, tf));
            }
          }
        } catch {
          // Ignore malformed frame
        }
      });

      ws.on('error', () => ws.close());
      ws.on('close', () => this.scheduleReconnect());
    }

    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      for (const s of this.sockets) {
        if (s.readyState === WebSocket.OPEN) s.ping();
      }
    }, 25_000);
  }

  private connectBybitLinearWs(): void {
    const ws = new WebSocket('wss://stream.bybit.com/v5/public/linear');
    this.sockets.push(ws);
    const tfMap: Record<WorkerTimeframe, string> = {
      '1m': '1',
      '5m': '5',
      '15m': '15',
      '1h': '60',
      '4h': '240'
    };

    ws.on('open', () => {
      this.reconnectAttempt = 0;
      this.callbacks.onStatusChange?.('BYBIT_WS');
      const args: string[] = [];
      for (const sym of this.symbols) {
        for (const tf of TIMEFRAMES) {
          args.push(`kline.${tfMap[tf]}.${sym}`);
        }
        args.push(`publicTrade.${sym}`);
      }
      // Bybit allows up to 10 args per subscribe frame safely
      for (let i = 0; i < args.length; i += 10) {
        ws.send(JSON.stringify({ op: 'subscribe', args: args.slice(i, i + 10) }));
      }

      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ op: 'ping' }));
        }
      }, 20_000);
    });

    ws.on('message', async (rawBuf) => {
      try {
        const msg = JSON.parse(rawBuf.toString());
        const topic = String(msg?.topic || '');
        const rows = Array.isArray(msg?.data) ? msg.data : [];
        if (!topic || rows.length === 0) return;

        if (topic.startsWith('publicTrade.')) {
          const sym = topic.split('.')[1];
          for (const t of rows) {
            const tick: AggTradeTick = {
              symbol: sym,
              price: parseFloat(t.p),
              qty: parseFloat(t.v),
              isBuyerMaker: t.S === 'Sell',
              timestamp: Number(t.T || Date.now())
            };
            this.buffer.applyAggTrade(tick);
            await this.callbacks.onPriceTick?.(sym, tick.price, tick.timestamp);
          }
          return;
        }

        if (topic.startsWith('kline.')) {
          const [, bybitTf, sym] = topic.split('.');
          const reverseTf = (Object.entries(tfMap).find(([, v]) => v === bybitTf)?.[0] ||
            '15m') as WorkerTimeframe;
          for (const row of rows) {
            const bar: UnifiedKlineBar = {
              openTime: Number(row.start),
              open: parseFloat(row.open),
              high: parseFloat(row.high),
              low: parseFloat(row.low),
              close: parseFloat(row.close),
              volume: parseFloat(row.volume || 0),
              takerBuyBaseVol: 0
            };
            this.buffer.upsertBar(sym, reverseTf, bar);
            if (row.confirm === true) {
              await this.callbacks.onCandleClosed(sym, reverseTf, this.buffer.get(sym, reverseTf));
            }
          }
        }
      } catch {
        // Ignore parse error
      }
    });

    ws.on('error', () => ws.close());
    ws.on('close', () => this.scheduleReconnect());
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.callbacks.onStatusChange?.('RECONNECTING');
    this.reconnectAttempt++;
    const delayMs = Math.min(30_000, 1500 * Math.pow(1.5, Math.min(this.reconnectAttempt, 6)));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectStream();
    }, delayMs);
  }
}
