import type { OhlcvCandle } from '../src/engine/acsbStrategyEngine';

export const DEFAULT_LIQUID_PERP_SYMBOLS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'ADAUSDT',
  'DOGEUSDT',
  'AVAXUSDT',
  'LINKUSDT',
  'SUIUSDT',
  'TONUSDT',
  'DOTUSDT',
  'NEARUSDT',
  'APTUSDT',
  'ARBUSDT',
  'OPUSDT'
];

const BINANCE_FUTURES_BASES = ['https://fapi.binance.com'];
const BINANCE_SPOT_BASES = [
  'https://api.binance.com',
  'https://api1.binance.com',
  'https://data-api.binance.vision'
];

export interface ExchangeHealthStats {
  totalRequests: number;
  rateLimitedCount: number;
  retryCount: number;
  errorCount: number;
  lastError: string | null;
  lastProvider: string;
}

class AsyncRateLimiter {
  private queue: Array<() => void> = [];
  private active = 0;
  private lastStartMs = 0;
  private cooldownUntilMs = 0;

  constructor(
    private readonly maxConcurrent = 3,
    private readonly minSpacingMs = 110
  ) {}

  public applyServerBackoff(waitMs: number): void {
    const until = Date.now() + Math.max(500, waitMs);
    if (until > this.cooldownUntilMs) {
      this.cooldownUntilMs = until;
    }
  }

  public async schedule<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      const now = Date.now();
      const targetStart = Math.max(this.cooldownUntilMs, this.lastStartMs + this.minSpacingMs);
      if (targetStart > now) {
        await sleep(targetStart - now);
      }
      this.lastStartMs = Date.now();
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class ResilientExchangeClient {
  private readonly limiter = new AsyncRateLimiter(3, 120);
  public readonly stats: ExchangeHealthStats = {
    totalRequests: 0,
    rateLimitedCount: 0,
    retryCount: 0,
    errorCount: 0,
    lastError: null,
    lastProvider: 'binance-futures'
  };

  private buildAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const apiKey = (process.env.BINANCE_API_KEY || '').trim();
    if (apiKey) {
      headers['X-MBX-APIKEY'] = apiKey;
    }
    return headers;
  }

  private async fetchWithBackoff(url: string, timeoutMs = 12_000): Promise<Response> {
    const maxAttempts = 3;
    let lastErr: Error | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      this.stats.totalRequests += 1;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await this.limiter.schedule(() =>
          fetch(url, {
            headers: this.buildAuthHeaders(),
            signal: ctrl.signal
          })
        );
        clearTimeout(timer);

        // Adaptive weight header throttling for Binance APIs
        const usedWeight = Number(
          res.headers.get('x-mbx-used-weight-1m') || res.headers.get('x-mbx-used-weight') || 0
        );
        if (usedWeight > 1000) {
          this.limiter.applyServerBackoff(2_000);
        }

        if (res.status === 429 || res.status === 418) {
          this.stats.rateLimitedCount += 1;
          const retryAfterSec = Number(res.headers.get('retry-after') || 0);
          const backoffMs =
            retryAfterSec > 0
              ? retryAfterSec * 1000
              : Math.min(20_000, 1200 * Math.pow(2, attempt) + Math.floor(Math.random() * 400));
          this.limiter.applyServerBackoff(backoffMs);
          this.stats.retryCount += 1;
          await sleep(backoffMs);
          continue;
        }

        if (res.status >= 500) {
          this.stats.retryCount += 1;
          const backoffMs = 600 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
          await sleep(backoffMs);
          lastErr = new Error(`HTTP ${res.status} from ${url}`);
          continue;
        }

        return res;
      } catch (err: any) {
        clearTimeout(timer);
        lastErr = err instanceof Error ? err : new Error(String(err));
        if (attempt < maxAttempts - 1) {
          this.stats.retryCount += 1;
          const backoffMs = 500 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
          await sleep(backoffMs);
        }
      }
    }

    this.stats.errorCount += 1;
    this.stats.lastError = lastErr?.message || `Failed fetching ${url}`;
    throw lastErr || new Error(`Failed fetching ${url}`);
  }

  public async fetchLivePrices(symbols: string[]): Promise<Record<string, number>> {
    const wanted = new Set(symbols.map((s) => s.toUpperCase()));
    const out: Record<string, number> = {};

    // 1. Primary: Binance Futures USD-M Ticker
    for (const base of BINANCE_FUTURES_BASES) {
      try {
        const res = await this.fetchWithBackoff(`${base}/fapi/v1/ticker/price`);
        if (res.ok) {
          const rows = await res.json();
          if (Array.isArray(rows)) {
            for (const row of rows) {
              const sym = String(row?.symbol || '').toUpperCase();
              const price = Number(row?.price);
              if (wanted.has(sym) && Number.isFinite(price) && price > 0) {
                out[sym] = price;
              }
            }
          }
          if (Object.keys(out).length > 0) {
            this.stats.lastProvider = 'binance-futures';
            return out;
          }
        }
      } catch {
        // Fallback below
      }
    }

    // 2. Fallback: Bybit Linear Futures Tickers
    try {
      const res = await this.fetchWithBackoff('https://api.bybit.com/v5/market/tickers?category=linear');
      if (res.ok) {
        const json: any = await res.json();
        const rows = Array.isArray(json?.result?.list) ? json.result.list : [];
        for (const row of rows) {
          const sym = String(row?.symbol || '').toUpperCase();
          const price = Number(row?.lastPrice);
          if (wanted.has(sym) && Number.isFinite(price) && price > 0) {
            out[sym] = price;
          }
        }
        if (Object.keys(out).length > 0) {
          this.stats.lastProvider = 'bybit-linear';
          return out;
        }
      }
    } catch {
      // Fallback to Binance Spot mirrors
    }

    // 3. Fallback: Binance Spot public mirrors
    for (const base of BINANCE_SPOT_BASES) {
      try {
        const res = await this.fetchWithBackoff(`${base}/api/v3/ticker/price`);
        if (res.ok) {
          const rows = await res.json();
          if (Array.isArray(rows)) {
            for (const row of rows) {
              const sym = String(row?.symbol || '').toUpperCase();
              const price = Number(row?.price);
              if (wanted.has(sym) && Number.isFinite(price) && price > 0) {
                out[sym] = price;
              }
            }
          }
          if (Object.keys(out).length > 0) {
            this.stats.lastProvider = base.replace(/^https?:\/\//, '');
            return out;
          }
        }
      } catch {
        // Next mirror
      }
    }

    return out;
  }

  public async fetchKlines(
    symbol: string,
    interval: '5m' | '15m' | '1h' | '4h',
    limit = 220
  ): Promise<OhlcvCandle[]> {
    const cleanSym = symbol.toUpperCase();
    const safeLimit = Math.max(60, Math.min(500, Math.floor(limit)));

    // 1. Primary: Binance USD-M Futures Klines
    for (const base of BINANCE_FUTURES_BASES) {
      try {
        const res = await this.fetchWithBackoff(
          `${base}/fapi/v1/klines?symbol=${encodeURIComponent(cleanSym)}&interval=${interval}&limit=${safeLimit}`
        );
        if (res.ok) {
          const raw = await res.json();
          if (Array.isArray(raw) && raw.length > 0) {
            this.stats.lastProvider = 'binance-futures';
            return raw.map((k: any[]) => ({
              openTime: Number(k[0]),
              open: Number(k[1]),
              high: Number(k[2]),
              low: Number(k[3]),
              close: Number(k[4]),
              volume: Number(k[5]),
              closeTime: Number(k[6])
            }));
          }
        }
      } catch {
        // Try fallback
      }
    }

    // 2. Fallback: Bybit Linear Futures Klines
    try {
      const bybitInterval = interval === '5m' ? '5' : interval === '15m' ? '15' : interval === '1h' ? '60' : '240';
      const res = await this.fetchWithBackoff(
        `https://api.bybit.com/v5/market/kline?category=linear&symbol=${encodeURIComponent(cleanSym)}&interval=${bybitInterval}&limit=${safeLimit}`
      );
      if (res.ok) {
        const json: any = await res.json();
        const raw = Array.isArray(json?.result?.list) ? json.result.list : [];
        if (raw.length > 0) {
          this.stats.lastProvider = 'bybit-linear';
          // Bybit returns newest first -> reverse to ascending chronological order
          const tfMs =
            interval === '5m' ? 300_000 : interval === '15m' ? 900_000 : interval === '1h' ? 3_600_000 : 14_400_000;
          return [...raw].reverse().map((k: any[]) => {
            const openTime = Number(k[0]);
            return {
              openTime,
              open: Number(k[1]),
              high: Number(k[2]),
              low: Number(k[3]),
              close: Number(k[4]),
              volume: Number(k[5]),
              closeTime: openTime + tfMs
            };
          });
        }
      }
    } catch {
      // Fallback to Binance Spot mirrors
    }

    // 3. Fallback: Binance Spot public mirrors
    for (const base of BINANCE_SPOT_BASES) {
      try {
        const res = await this.fetchWithBackoff(
          `${base}/api/v3/klines?symbol=${encodeURIComponent(cleanSym)}&interval=${interval}&limit=${safeLimit}`
        );
        if (res.ok) {
          const raw = await res.json();
          if (Array.isArray(raw) && raw.length > 0) {
            this.stats.lastProvider = base.replace(/^https?:\/\//, '');
            return raw.map((k: any[]) => ({
              openTime: Number(k[0]),
              open: Number(k[1]),
              high: Number(k[2]),
              low: Number(k[3]),
              close: Number(k[4]),
              volume: Number(k[5]),
              closeTime: Number(k[6])
            }));
          }
        }
      } catch {
        // Continue mirror chain
      }
    }

    return [];
  }
}
