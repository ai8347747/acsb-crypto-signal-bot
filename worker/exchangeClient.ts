import type { OhlcvCandle } from '../src/engine/acsbStrategyEngine';
import { fetchBybitFuturesSentimentFallback } from '../deltaRiverBonus.js';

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
  'https://data-api.binance.vision',
  'https://api.binance.com',
  'https://api1.binance.com'
];
const GEO_BLOCK_TTL_MS = 10 * 60 * 1000;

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
  'PAXGUSDT',
  'COPPERUSDT',
  'GOLDUSDT',
  'SILVERUSDT',
  'XAUUSDT',
  'XAGUSDT',
  'OILUSDT',
  'CRUDEUSDT',
  'BRENTUSDT',
  'WTIUSDT',
  'NGASUSDT',
  'MSTUUSDT',
  'MSTXUSDT',
  'MSTRUSDT',
  'NVDLUSDT',
  'NVDAUSDT',
  'TSLLUSDT',
  'TSLQUSDT',
  'TSLAUSDT',
  'AAPLUSDT',
  'MSFTUSDT',
  'AMZNUSDT',
  'GOOGUSDT',
  'GOOGLUSDT',
  'METAUSDT',
  'COINUSDT',
  'CONLUSDT',
  'BITXUSDT',
  'CLUSDT',
  'KORUUSDT',
  'USARUSDT',
  'SNDKUSDT',
  'SPYUSDT',
  'QQQUSDT',
  'TQQQUSDT',
  'SQQQUSDT',
  'SOXLUSDT',
  'SOXSUSDT',
  'SPXLUSDT',
  'SPXSUSDT',
  'UVXYUSDT'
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
  private readonly geoBlockedHosts = new Map<string, number>();
  public readonly stats: ExchangeHealthStats = {
    totalRequests: 0,
    rateLimitedCount: 0,
    retryCount: 0,
    errorCount: 0,
    lastError: null,
    lastProvider: 'data-api.binance.vision'
  };

  private isHostGeoBlocked(baseUrl: string): boolean {
    const until = this.geoBlockedHosts.get(baseUrl) || 0;
    if (until > Date.now()) return true;
    if (until > 0) this.geoBlockedHosts.delete(baseUrl);
    return false;
  }

  private markHostGeoBlocked(baseUrl: string): void {
    this.geoBlockedHosts.set(baseUrl, Date.now() + GEO_BLOCK_TTL_MS);
  }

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
    minVolumeUsd = 5_000_000,
    maxPairs = 160
  ): Promise<DiscoveredUniverseResult> {
    const safeCap = Math.max(15, Math.min(220, Math.round(maxPairs)));
    const errors: string[] = [];

    // 0. Merged Binance Vision Spot (>=$1M) + Bitget USDT-FUTURES (>=minVolumeUsd) — unblocked on US/GitHub/Cloud runners
    try {
      const [spotRes, bgRes] = await Promise.allSettled([
        this.fetchWithBackoff('https://data-api.binance.vision/api/v3/ticker/24hr', 12_000),
        this.isHostGeoBlocked('https://api.bitget.com')
          ? Promise.reject(new Error('Bitget skipped (geo-block cooldown)'))
          : this.fetchWithBackoff('https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES', 12_000)
      ]);
      const volMap = new Map<string, number>();
      let binanceCount = 0;
      let bitgetCount = 0;

      if (spotRes.status === 'fulfilled' && spotRes.value.ok) {
        const rows: any[] = await spotRes.value.json();
        for (const r of Array.isArray(rows) ? rows : []) {
          const sym = String(r?.symbol || '').toUpperCase();
          const qv = Number(r?.quoteVolume || 0);
          const lp = Number(r?.lastPrice || 0);
          if (
            sym.endsWith('USDT') &&
            !STABLE_OR_EXOTIC_EXCLUSIONS.has(sym) &&
            Number.isFinite(qv) &&
            qv >= Math.min(minVolumeUsd, 1_000_000) &&
            Number.isFinite(lp) &&
            lp > 0
          ) {
            volMap.set(sym, Math.max(volMap.get(sym) || 0, qv));
            binanceCount += 1;
          }
        }
      }
      if (bgRes.status === 'fulfilled' && bgRes.value.ok) {
        const json: any = await bgRes.value.json();
        const rows: any[] = Array.isArray(json?.data) ? json.data : [];
        for (const r of rows) {
          const sym = String(r?.symbol || '').toUpperCase();
          const qv = Number(r?.usdtVolume || r?.quoteVolume || 0);
          const lp = Number(r?.lastPr || 0);
          if (
            sym.endsWith('USDT') &&
            !STABLE_OR_EXOTIC_EXCLUSIONS.has(sym) &&
            Number.isFinite(qv) &&
            qv >= minVolumeUsd &&
            Number.isFinite(lp) &&
            lp > 0
          ) {
            volMap.set(sym, Math.max(volMap.get(sym) || 0, qv));
            bitgetCount += 1;
          }
        }
      } else if (bgRes.status === 'fulfilled' && (bgRes.value.status === 403 || bgRes.value.status === 451)) {
        this.markHostGeoBlocked('https://api.bitget.com');
      }

      const merged = Array.from(volMap.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([sym]) => sym);

      if (merged.length >= 25) {
        const prov = binanceCount > 0 && bitgetCount > 0
          ? 'binance-vision+bitget'
          : bitgetCount > 0
          ? 'bitget-futures'
          : 'data-api.binance.vision';
        this.stats.lastProvider = prov;
        return {
          symbols: merged.slice(0, safeCap),
          source: prov,
          totalEligible: merged.length,
          minVolumeUsd,
          fetchedAt: Date.now(),
          error: null
        };
      }
    } catch (err: any) {
      errors.push(`Merged Binance+Bitget: ${err?.message || err}`);
    }

    // 1. Primary fallback: Binance USD-M Perpetual Futures (skip temporarily if HTTP 451 geo-blocked)
    for (const base of BINANCE_FUTURES_BASES) {
      if (this.isHostGeoBlocked(base)) {
        errors.push(`Binance Futures skipped (HTTP 451 geo-block cooldown)`);
        continue;
      }
      try {
        const [infoRes, tickRes] = await Promise.all([
          this.fetchWithBackoff(`${base}/fapi/v1/exchangeInfo`, 12_000),
          this.fetchWithBackoff(`${base}/fapi/v1/ticker/24hr`, 12_000)
        ]);
        if (!infoRes.ok || !tickRes.ok) {
          const st = !infoRes.ok ? infoRes.status : tickRes.status;
          if (st === 451) this.markHostGeoBlocked(base);
          errors.push(`Binance Futures HTTP ${st}`);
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

    // 1. Primary: Binance Spot public mirrors starting with data-api.binance.vision (avoids HTTP 451)
    for (const base of BINANCE_SPOT_BASES) {
      if (this.isHostGeoBlocked(base)) continue;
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
          if (Object.keys(out).length >= wanted.size) {
            const prov = base.replace(/^https?:\/\//, '');
            this.stats.lastProvider = prov;
            return { prices: out, provider: prov, error: null };
          }
          break;
        } else {
          if (res.status === 451) this.markHostGeoBlocked(base);
          errors.push(`${base} HTTP ${res.status}`);
        }
      } catch (err: any) {
        errors.push(`${base}: ${err?.message || err}`);
      }
    }

    // 2. Fallback / supplement: Bitget USDT-FUTURES (unblocked, fills futures-only symbols)
    if (Object.keys(out).length < wanted.size && !this.isHostGeoBlocked('https://api.bitget.com')) {
      try {
        const res = await this.fetchWithBackoff('https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES');
        if (res.ok) {
          const json: any = await res.json();
          const rows = Array.isArray(json?.data) ? json.data : [];
          for (const row of rows) {
            const sym = String(row?.symbol || '').toUpperCase();
            const price = Number(row?.lastPr);
            if (wanted.has(sym) && !(out[sym] > 0) && Number.isFinite(price) && price > 0) {
              out[sym] = price;
            }
          }
          if (Object.keys(out).length >= wanted.size) {
            this.stats.lastProvider = 'data-api.binance.vision+bitget';
            return { prices: out, provider: 'data-api.binance.vision+bitget', error: null };
          }
        } else {
          if (res.status === 403 || res.status === 451) this.markHostGeoBlocked('https://api.bitget.com');
          errors.push(`Bitget Futures HTTP ${res.status}`);
        }
      } catch (err: any) {
        errors.push(`Bitget Futures: ${err?.message || err}`);
      }
    }

    // 3. Fallback / supplement: Bybit Linear Futures Tickers (also fills futures-only pairs missing on Binance Spot)
    if (Object.keys(out).length < wanted.size && !this.isHostGeoBlocked('https://api.bybit.com')) {
      try {
        const res = await this.fetchWithBackoff('https://api.bybit.com/v5/market/tickers?category=linear');
        if (res.ok) {
          const json: any = await res.json();
          const rows = Array.isArray(json?.result?.list) ? json.result.list : [];
          for (const row of rows) {
            const sym = String(row?.symbol || '').toUpperCase();
            const price = Number(row?.lastPrice);
            if (wanted.has(sym) && !(out[sym] > 0) && Number.isFinite(price) && price > 0) {
              out[sym] = price;
            }
          }
          if (Object.keys(out).length > 0) {
            const prov = Object.keys(out).length >= wanted.size ? 'data-api.binance.vision+bybit-linear' : 'bybit-linear';
            this.stats.lastProvider = prov;
            return { prices: out, provider: prov, error: null };
          }
          errors.push('Bybit Linear returned 0 matching symbols');
        } else {
          if (res.status === 403 || res.status === 451) this.markHostGeoBlocked('https://api.bybit.com');
          errors.push(`Bybit Linear HTTP ${res.status}`);
        }
      } catch (err: any) {
        errors.push(`Bybit Linear: ${err?.message || err}`);
      }
    }

    // 3. Fallback: Binance Futures USD-M Ticker (if not 451 geo-blocked)
    if (Object.keys(out).length === 0) {
      for (const base of BINANCE_FUTURES_BASES) {
        if (this.isHostGeoBlocked(base)) continue;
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
            if (res.status === 451) this.markHostGeoBlocked(base);
            errors.push(`Binance Futures HTTP ${res.status}`);
          }
        } catch (err: any) {
          errors.push(`Binance Futures: ${err?.message || err}`);
        }
      }
    }

    // 4. Fallback: OKX Swap Tickers
    if (Object.keys(out).length === 0) {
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
    }

    if (Object.keys(out).length > 0) {
      return { prices: out, provider: this.stats.lastProvider, error: null };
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

    // 1. Primary: Binance Public Market Data Endpoint (data-api.binance.vision -> mirrors, avoids HTTP 451)
    for (const base of BINANCE_SPOT_BASES) {
      if (this.isHostGeoBlocked(base)) continue;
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
          errors.push(`${base} empty klines`);
        } else {
          if (res.status === 451) this.markHostGeoBlocked(base);
          errors.push(`${base} HTTP ${res.status}`);
        }
      } catch (err: any) {
        errors.push(`${base}: ${err?.message || err}`);
      }
    }

    // 2. Fallback: Bitget USDT-FUTURES Klines (unblocked globally, covers futures-only symbols)
    if (!this.isHostGeoBlocked('https://api.bitget.com')) {
      try {
        const bgGran = interval === '5m' ? '5m' : interval === '15m' ? '15m' : interval === '1h' ? '1H' : '4H';
        const bgLimit = Math.min(200, safeLimit);
        const res = await this.fetchWithBackoff(
          `https://api.bitget.com/api/v2/mix/market/candles?symbol=${encodeURIComponent(cleanSym)}&productType=USDT-FUTURES&granularity=${bgGran}&limit=${bgLimit}`
        );
        if (res.ok) {
          const json: any = await res.json();
          const raw = Array.isArray(json?.data) ? json.data : [];
          if (json?.code === '00000' && raw.length > 0) {
            this.stats.lastProvider = 'bitget-futures';
            return {
              candles: dropUnclosed(
                raw
                  .map((k: any[]) => {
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
                  .sort((a: OhlcvCandle, b: OhlcvCandle) => a.openTime - b.openTime)
              ),
              provider: 'bitget-futures',
              error: null
            };
          }
          errors.push(`Bitget empty (${json?.msg || 'no data'})`);
        } else {
          if (res.status === 403 || res.status === 451) this.markHostGeoBlocked('https://api.bitget.com');
          errors.push(`Bitget HTTP ${res.status}`);
        }
      } catch (err: any) {
        errors.push(`Bitget: ${err?.message || err}`);
      }
    }

    // 3. Fallback: Bybit Linear Futures Klines (covers HTTP 451 & futures-only symbols)
    if (!this.isHostGeoBlocked('https://api.bybit.com')) {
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
          if (res.status === 403 || res.status === 451) this.markHostGeoBlocked('https://api.bybit.com');
          errors.push(`Bybit Linear HTTP ${res.status}`);
        }
      } catch (err: any) {
        errors.push(`Bybit Linear: ${err?.message || err}`);
      }
    }

    // 3. Fallback: Binance USD-M Futures Klines (if not HTTP 451 geo-blocked)
    for (const base of BINANCE_FUTURES_BASES) {
      if (this.isHostGeoBlocked(base)) continue;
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
          if (res.status === 451) this.markHostGeoBlocked(base);
          const txt = await res.text().catch(() => '');
          errors.push(`Binance Futures HTTP ${res.status}${txt ? `: ${txt.slice(0, 80)}` : ''}`);
        }
      } catch (err: any) {
        errors.push(`Binance Futures: ${err?.message || err}`);
      }
    }

    // 4. Fallback: OKX USDT-M Swap Klines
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
      if (this.isHostGeoBlocked(base)) continue;
      try {
        const res = await this.fetchWithBackoff(
          `${base}/fapi/v1/premiumIndex?symbol=${encodeURIComponent(cleanSym)}`,
          6_000
        );
        if (!res.ok) {
          if (res.status === 451) this.markHostGeoBlocked(base);
          continue;
        }
        const json: any = await res.json().catch(() => null);
        const rate = Number(json?.lastFundingRate);
        if (Number.isFinite(rate)) {
          return Number((rate * 100).toFixed(4));
        }
      } catch {
        // Non-fatal; allow scan to proceed if Binance Futures is unreachable
      }
    }
    // Bitget V2 USDT-FUTURES funding rate fallback
    if (!this.isHostGeoBlocked('https://api.bitget.com')) {
      try {
        const res = await this.fetchWithBackoff(
          `https://api.bitget.com/api/v2/mix/market/current-fund-rate?symbol=${encodeURIComponent(cleanSym)}&productType=USDT-FUTURES`,
          5_000
        );
        if (res.ok) {
          const json: any = await res.json().catch(() => null);
          const rate = Number(json?.data?.[0]?.fundingRate);
          if (Number.isFinite(rate)) {
            return Number((rate * 100).toFixed(4));
          }
        }
      } catch {
        // Non-fatal
      }
    }
    // Bybit Linear public API fallback when Binance Futures is geo-blocked
    try {
      const fb = await fetchBybitFuturesSentimentFallback(cleanSym, 4500);
      if (fb.fundingRatePct !== null && Number.isFinite(fb.fundingRatePct)) {
        return fb.fundingRatePct;
      }
    } catch {
      // Non-fatal; allow scan to proceed
    }
    return null;
  }
}
