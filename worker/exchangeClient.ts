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

export interface DiscoveredUniverseResult {
  symbols: string[];
  source: string;
  totalEligible: number;
  minVolumeUsd: number;
  fetchedAt: number;
  error: string | null;
}

export interface KlineFetchResult {
  candles: OhlcvCandle[];
  provider: string | null;
  error: string | null;
}

const STABLE_OR_EXOTIC_EXCLUSIONS = new Set([
  'USDCUSDT',
  'FDUSDUSDT',
  'TUSDUSDT',
  'BUSDUSDT',
  'USDPUSDT',
  'DAIUSDT',
  'EURUSDT',
  'AEURUSDT',
  'XAUTUSDT',
  'PAXGUSDT'
]);

class AsyncRateLimiter {
  private queue: Array<() => void> = [];
  private active = 0;
  private lastStartMs = 0;
  private cooldownUntilMs = 0;

  constructor(
    private readonly maxConcurrent = 5,
    private readonly minSpacingMs = 75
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

function symbolToOkxSwapInstId(symbol: string): string | null {
  const clean = symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!clean.endsWith('USDT') || clean.length <= 4) return null;
  const base = clean.slice(0, -4);
  return `${base}-USDT-SWAP`;
}

export class ResilientExchangeClient {
  private readonly limiter = new AsyncRateLimiter(5, 75);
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

        const usedWeight = Number(
          res.headers.get('x-mbx-used-weight-1m') || res.headers.get('x-mbx-used-weight') || 0
        );
        if (usedWeight > 1050) {
          this.limiter.applyServerBackoff(2_000);
        }

        if (res.status === 429 || res.status === 418) {
          this.stats.rateLimitedCount += 1;
          const retryAfterSec = Number(res.headers.get('retry-after') || 0);
          const backoffMs =
            retryAfterSec > 0
              ? retryAfterSec * 1000
              : Math.min(18_000, 1200 * Math.pow(2, attempt) + Math.floor(Math.random() * 400));
          this.limiter.applyServerBackoff(backoffMs);
          this.stats.retryCount += 1;
          await sleep(backoffMs);
          lastErr = new Error(`HTTP ${res.status} rate-limited on ${url}`);
          continue;
        }

        if (res.status >= 500) {
          this.stats.retryCount += 1;
          const backoffMs = 500 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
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
          const backoffMs = 450 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
          await sleep(backoffMs);
        }
      }
    }

    this.stats.errorCount += 1;
    this.stats.lastError = lastErr?.message || `Failed fetching ${url}`;
    throw lastErr || new Error(`Failed fetching ${url}`);
  }

  public async fetchTopLiquidUsdtPerps(
    minVolumeUsd = 15_000_000,
    maxPairs = 70
  ): Promise<DiscoveredUniverseResult> {
    const safeCap = Math.max(15, Math.min(80, Math.round(maxPairs)));
    const errors: string[] = [];

    // 1. Primary: Binance USD-M Perpetual Futures (exchangeInfo + 24hr tickers)
    for (const base of BINANCE_FUTURES_BASES) {
      try {
        const [infoRes, tickRes] = await Promise.all([
          this.fetchWithBackoff(`${base}/fapi/v1/exchangeInfo`, 12_000),
          this.fetchWithBackoff(`${base}/fapi/v1/ticker/24hr`, 12_000)
        ]);
        if (!infoRes.ok || !tickRes.ok) {
          errors.push(`Binance Futures HTTP ${!infoRes.ok ? infoRes.status : tickRes.status}`);
          continue;
        }
        const infoJson: any = await infoRes.json();
        const tickersRaw: any[] = await tickRes.json();
        const activePerps = new Set<string>();
        for (const s of infoJson?.symbols || []) {
          if (
            s?.status === 'TRADING' &&
            s?.contractType === 'PERPETUAL' &&
            s?.quoteAsset === 'USDT' &&
            typeof s?.symbol === 'string' &&
            !STABLE_OR_EXOTIC_EXCLUSIONS.has(s.symbol.toUpperCase())
          ) {
            activePerps.add(s.symbol.toUpperCase());
          }
        }
        const ranked = (Array.isArray(tickersRaw) ? tickersRaw : [])
          .map((t) => ({
            symbol: String(t?.symbol || '').toUpperCase(),
            quoteVolume: Number(t?.quoteVolume || 0),
            lastPrice: Number(t?.lastPrice || 0)
          }))
          .filter(
            (t) =>
              activePerps.has(t.symbol) &&
              Number.isFinite(t.quoteVolume) &&
              t.quoteVolume >= minVolumeUsd &&
              Number.isFinite(t.lastPrice) &&
              t.lastPrice > 0
          )
          .sort((a, b) => b.quoteVolume - a.quoteVolume);

        if (ranked.length > 0) {
          this.stats.lastProvider = 'binance-futures';
          return {
            symbols: ranked.slice(0, safeCap).map((r) => r.symbol),
            source: 'binance-futures',
            totalEligible: ranked.length,
            minVolumeUsd,
            fetchedAt: Date.now(),
            error: null
          };
        }
      } catch (err: any) {
        errors.push(`Binance Futures: ${err?.message || err}`);
      }
    }

    // 2. Fallback: Bybit Linear Perpetual Futures
    try {
      const res = await this.fetchWithBackoff('https://api.bybit.com/v5/market/tickers?category=linear', 12_000);
      if (res.ok) {
        const json: any = await res.json();
        const rows: any[] = Array.isArray(json?.result?.list) ? json.result.list : [];
        const ranked = rows
          .map((r) => ({
            symbol: String(r?.symbol || '').toUpperCase(),
            quoteVolume: Number(r?.turnover24h || 0),
            lastPrice: Number(r?.lastPrice || 0)
          }))
          .filter(
            (r) =>
              r.symbol.endsWith('USDT') &&
              !/-\d+$/.test(r.symbol) &&
              !STABLE_OR_EXOTIC_EXCLUSIONS.has(r.symbol) &&
              Number.isFinite(r.quoteVolume) &&
              r.quoteVolume >= minVolumeUsd &&
              Number.isFinite(r.lastPrice) &&
              r.lastPrice > 0
          )
          .sort((a, b) => b.quoteVolume - a.quoteVolume);

        if (ranked.length > 0) {
          this.stats.lastProvider = 'bybit-linear';
          return {
            symbols: ranked.slice(0, safeCap).map((r) => r.symbol),
            source: 'bybit-linear',
            totalEligible: ranked.length,
            minVolumeUsd,
            fetchedAt: Date.now(),
            error: null
          };
        }
      } else {
        errors.push(`Bybit Linear HTTP ${res.status}`);
      }
    } catch (err: any) {
      errors.push(`Bybit Linear: ${err?.message || err}`);
    }

    // 3. Fallback: OKX USDT-M Perpetual Swap
    try {
      const res = await this.fetchWithBackoff('https://www.okx.com/api/v5/market/tickers?instType=SWAP', 12_000);
      if (res.ok) {
        const json: any = await res.json();
        const rows: any[] = Array.isArray(json?.data) ? json.data : [];
        const ranked = rows
          .filter((r) => typeof r?.instId === 'string' && r.instId.endsWith('-USDT-SWAP'))
          .map((r) => {
            const sym = `${String(r.instId).split('-')[0].toUpperCase()}USDT`;
            const last = Number(r?.last || 0);
            const volCcy = Number(r?.volCcy24h || 0);
            const estUsd = volCcy * last;
            return { symbol: sym, quoteVolume: estUsd, lastPrice: last };
          })
          .filter(
            (r) =>
              !STABLE_OR_EXOTIC_EXCLUSIONS.has(r.symbol) &&
              Number.isFinite(r.quoteVolume) &&
              r.quoteVolume >= minVolumeUsd &&
              r.lastPrice > 0
          )
          .sort((a, b) => b.quoteVolume - a.quoteVolume);

        if (ranked.length > 0) {
          this.stats.lastProvider = 'okx-swap';
          return {
            symbols: ranked.slice(0, safeCap).map((r) => r.symbol),
            source: 'okx-swap',
            totalEligible: ranked.length,
            minVolumeUsd,
            fetchedAt: Date.now(),
            error: null
          };
        }
      } else {
        errors.push(`OKX Swap HTTP ${res.status}`);
      }
    } catch (err: any) {
      errors.push(`OKX Swap: ${err?.message || err}`);
    }

    return {
      symbols: [...DEFAULT_LIQUID_PERP_SYMBOLS],
      source: 'curated-fallback',
      totalEligible: DEFAULT_LIQUID_PERP_SYMBOLS.length,
      minVolumeUsd,
      fetchedAt: Date.now(),
      error: errors.join(' | ') || 'All exchange discovery endpoints failed'
    };
  }

  public async fetchLivePrices(
    symbols: string[]
  ): Promise<{ prices: Record<string, number>; provider: string | null; error: string | null }> {
    const wanted = new Set(symbols.map((s) => s.toUpperCase()).filter((s) => s && s !== 'ALL'));
    const out: Record<string, number> = {};
    const errors: string[] = [];

    if (wanted.size === 0) {
      return { prices: out, provider: null, error: 'No valid symbols provided for price fetch' };
    }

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
            return { prices: out, provider: 'binance-futures', error: null };
          }
          errors.push('Binance Futures returned 0 matching symbols');
        } else {
          errors.push(`Binance Futures HTTP ${res.status}`);
        }
      } catch (err: any) {
        errors.push(`Binance Futures: ${err?.message || err}`);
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
          return { prices: out, provider: 'bybit-linear', error: null };
        }
        errors.push('Bybit Linear returned 0 matching symbols');
      } else {
        errors.push(`Bybit Linear HTTP ${res.status}`);
      }
    } catch (err: any) {
      errors.push(`Bybit Linear: ${err?.message || err}`);
    }

    // 3. Fallback: OKX Swap Tickers
    try {
      const res = await this.fetchWithBackoff('https://www.okx.com/api/v5/market/tickers?instType=SWAP');
      if (res.ok) {
        const json: any = await res.json();
        const rows = Array.isArray(json?.data) ? json.data : [];
        for (const row of rows) {
          const instId = String(row?.instId || '');
          if (!instId.endsWith('-USDT-SWAP')) continue;
          const sym = `${instId.split('-')[0].toUpperCase()}USDT`;
          const price = Number(row?.last);
          if (wanted.has(sym) && Number.isFinite(price) && price > 0) {
            out[sym] = price;
          }
        }
        if (Object.keys(out).length > 0) {
          this.stats.lastProvider = 'okx-swap';
          return { prices: out, provider: 'okx-swap', error: null };
        }
        errors.push('OKX Swap returned 0 matching symbols');
      } else {
        errors.push(`OKX Swap HTTP ${res.status}`);
      }
    } catch (err: any) {
      errors.push(`OKX Swap: ${err?.message || err}`);
    }

    // 4. Fallback: Binance Spot public mirrors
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
            const prov = base.replace(/^https?:\/\//, '');
            this.stats.lastProvider = prov;
            return { prices: out, provider: prov, error: null };
          }
        } else {
          errors.push(`${base} HTTP ${res.status}`);
        }
      } catch (err: any) {
        errors.push(`${base}: ${err?.message || err}`);
      }
    }

    const errMsg = errors.join(' | ') || 'All exchange ticker feeds failed';
    this.stats.lastError = errMsg;
    return { prices: out, provider: null, error: errMsg };
  }

  public async fetchKlinesWithDiagnostics(
    symbol: string,
    interval: '5m' | '15m' | '1h' | '4h',
    limit = 220
  ): Promise<KlineFetchResult> {
    const cleanSym = symbol.toUpperCase();
    const safeLimit = Math.max(60, Math.min(500, Math.floor(limit)));
    const errors: string[] = [];
    const now = Date.now();
    const dropUnclosed = (bars: OhlcvCandle[]): OhlcvCandle[] => {
      const closed = bars.filter((b) => (Number.isFinite(b.closeTime) ? b.closeTime <= now : true));
      return closed.length > 0 ? closed : bars.slice(0, -1);
    };
    const tfMs =
      interval === '5m' ? 300_000 : interval === '15m' ? 900_000 : interval === '1h' ? 3_600_000 : 14_400_000;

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
            return {
              candles: dropUnclosed(
                raw.map((k: any[]) => ({
                  openTime: Number(k[0]),
                  open: Number(k[1]),
                  high: Number(k[2]),
                  low: Number(k[3]),
                  close: Number(k[4]),
                  volume: Number(k[5]),
                  closeTime: Number(k[6])
                }))
              ),
              provider: 'binance-futures',
              error: null
            };
          }
          errors.push(`Binance Futures empty klines`);
        } else {
          const txt = await res.text().catch(() => '');
          errors.push(`Binance Futures HTTP ${res.status}${txt ? `: ${txt.slice(0, 80)}` : ''}`);
        }
      } catch (err: any) {
        errors.push(`Binance Futures: ${err?.message || err}`);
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
          return {
            candles: dropUnclosed(
              [...raw].reverse().map((k: any[]) => {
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
              })
            ),
            provider: 'bybit-linear',
            error: null
          };
        }
        errors.push(`Bybit Linear empty (${json?.retMsg || 'no data'})`);
      } else {
        errors.push(`Bybit Linear HTTP ${res.status}`);
      }
    } catch (err: any) {
      errors.push(`Bybit Linear: ${err?.message || err}`);
    }

    // 3. Fallback: OKX USDT-M Swap Klines
    const okxInst = symbolToOkxSwapInstId(cleanSym);
    if (okxInst) {
      try {
        const okxBar = interval === '5m' ? '5m' : interval === '15m' ? '15m' : interval === '1h' ? '1H' : '4H';
        const okxLimit = Math.min(300, safeLimit);
        const res = await this.fetchWithBackoff(
          `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(okxInst)}&bar=${okxBar}&limit=${okxLimit}`
        );
        if (res.ok) {
          const json: any = await res.json();
          const raw = Array.isArray(json?.data) ? json.data : [];
          if (raw.length > 0) {
            this.stats.lastProvider = 'okx-swap';
            return {
              candles: dropUnclosed(
                [...raw].reverse().map((k: any[]) => {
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
                })
              ),
              provider: 'okx-swap',
              error: null
            };
          }
          errors.push(`OKX Swap empty (${json?.msg || 'no data'})`);
        } else {
          errors.push(`OKX Swap HTTP ${res.status}`);
        }
      } catch (err: any) {
        errors.push(`OKX Swap: ${err?.message || err}`);
      }
    }

    // 4. Fallback: Binance Spot public mirrors
    for (const base of BINANCE_SPOT_BASES) {
      try {
        const res = await this.fetchWithBackoff(
          `${base}/api/v3/klines?symbol=${encodeURIComponent(cleanSym)}&interval=${interval}&limit=${safeLimit}`
        );
        if (res.ok) {
          const raw = await res.json();
          if (Array.isArray(raw) && raw.length > 0) {
            const prov = base.replace(/^https?:\/\//, '');
            this.stats.lastProvider = prov;
            return {
              candles: dropUnclosed(
                raw.map((k: any[]) => ({
                  openTime: Number(k[0]),
                  open: Number(k[1]),
                  high: Number(k[2]),
                  low: Number(k[3]),
                  close: Number(k[4]),
                  volume: Number(k[5]),
                  closeTime: Number(k[6])
                }))
              ),
              provider: prov,
              error: null
            };
          }
        } else {
          errors.push(`${base} HTTP ${res.status}`);
        }
      } catch (err: any) {
        errors.push(`${base}: ${err?.message || err}`);
      }
    }

    const errMsg = errors.join(' | ') || `No klines returned for ${cleanSym}`;
    this.stats.lastError = errMsg;
    return { candles: [], provider: null, error: errMsg };
  }

  public async fetchKlines(
    symbol: string,
    interval: '5m' | '15m' | '1h' | '4h',
    limit = 220
  ): Promise<OhlcvCandle[]> {
    const res = await this.fetchKlinesWithDiagnostics(symbol, interval, limit);
    return res.candles;
  }

  public async fetchFundingRatePct(symbol: string): Promise<number | null> {
    const cleanSym = symbol.toUpperCase();
    for (const base of BINANCE_FUTURES_BASES) {
      try {
        const res = await this.fetchWithBackoff(
          `${base}/fapi/v1/premiumIndex?symbol=${encodeURIComponent(cleanSym)}`,
          6_000
        );
        if (!res.ok) continue;
        const json: any = await res.json().catch(() => null);
        const rate = Number(json?.lastFundingRate);
        if (Number.isFinite(rate)) {
          return Number((rate * 100).toFixed(4));
        }
      } catch {
        // Non-fatal; allow scan to proceed if Binance Futures is unreachable
      }
    }
    return null;
  }
}
