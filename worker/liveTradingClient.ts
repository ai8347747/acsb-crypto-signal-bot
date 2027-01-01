import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'auto-trading-config.json');

export type SupportedExchangeId = 'binance' | 'bybit' | 'okx' | 'bitget' | 'gateio';

export interface ExchangeMeta {
  id: SupportedExchangeId;
  name: string;
  requiresPassphrase: boolean;
  futuresLabel: string;
  apiDocsUrl: string;
}

export const SUPPORTED_EXCHANGES: ExchangeMeta[] = [
  {
    id: 'binance',
    name: 'Binance Futures',
    requiresPassphrase: false,
    futuresLabel: 'USD-M Perpetual',
    apiDocsUrl: 'https://www.binance.com/en/my/settings/api-management'
  },
  {
    id: 'bybit',
    name: 'Bybit',
    requiresPassphrase: false,
    futuresLabel: 'Linear USDT Perp',
    apiDocsUrl: 'https://www.bybit.com/app/user/api-management'
  },
  {
    id: 'okx',
    name: 'OKX',
    requiresPassphrase: true,
    futuresLabel: 'USDT-SWAP Perp',
    apiDocsUrl: 'https://www.okx.com/account/my-api'
  },
  {
    id: 'bitget',
    name: 'Bitget',
    requiresPassphrase: true,
    futuresLabel: 'USDT-FUTURES',
    apiDocsUrl: 'https://www.bitget.com/account/newapi'
  },
  {
    id: 'gateio',
    name: 'Gate.io',
    requiresPassphrase: false,
    futuresLabel: 'USDT Futures',
    apiDocsUrl: 'https://www.gate.io/myaccount/api_key_manage'
  }
];

const EXCHANGE_MAP = new Map<SupportedExchangeId, ExchangeMeta>(
  SUPPORTED_EXCHANGES.map((e) => [e.id, e])
);

export function isSupportedExchange(value: unknown): value is SupportedExchangeId {
  return typeof value === 'string' && EXCHANGE_MAP.has(value.toLowerCase() as SupportedExchangeId);
}

export interface ExchangeCredentials {
  apiKey: string;
  apiSecret: string;
  passphrase?: string;
  source: 'env' | 'session';
  connectedAtMs: number;
  lastBalanceUsd: number | null;
  lastCheckedAtMs: number | null;
  lastError: string | null;
}

export interface ExecutedOrderRecord {
  id: string;
  signalId: string | null;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  exchange: SupportedExchangeId;
  exchangeName: string;
  marginUsd: number;
  leverage: number;
  positionSizeUsd: number;
  quantity: number;
  entryPrice: number;
  tpPrice: number | null;
  slPrice: number | null;
  exchangeOrderId: string | null;
  status: 'FILLED' | 'SUBMITTED' | 'FAILED';
  error: string | null;
  createdAtMs: number;
}

export interface PersistedAutoTradeConfig {
  selectedExchange: SupportedExchangeId;
  investPerTradeUsd: number;
  defaultLeverage: number;
  maxOpenPositions: number;
  autoExecute: boolean;
  updatedAtMs: number;
  orders: ExecutedOrderRecord[];
}

export interface PublicExchangeStatus {
  id: SupportedExchangeId;
  name: string;
  futuresLabel: string;
  requiresPassphrase: boolean;
  apiDocsUrl: string;
  connected: boolean;
  source: 'env' | 'session' | 'none';
  maskedKey: string | null;
  availableBalanceUsd: number | null;
  lastCheckedAtMs: number | null;
  lastError: string | null;
}

export interface ExecuteTradeRequest {
  exchange: SupportedExchangeId;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  marginUsd: number;
  leverage: number;
  entryPrice?: number;
  tpPrice?: number | null;
  slPrice?: number | null;
  signalId?: string | null;
}

const DEFAULT_CONFIG: PersistedAutoTradeConfig = {
  selectedExchange: 'binance',
  investPerTradeUsd: 25,
  defaultLeverage: 5,
  maxOpenPositions: 3,
  autoExecute: false,
  updatedAtMs: Date.now(),
  orders: []
};

// Credentials remain strictly in server memory (or read from process.env).
// Never written to plaintext disk files and never returned raw to the client.
const sessionCredentials = new Map<SupportedExchangeId, ExchangeCredentials>();
const envStatusCache = new Map<
  SupportedExchangeId,
  { lastBalanceUsd: number | null; lastCheckedAtMs: number | null; lastError: string | null }
>();

let cachedConfig: PersistedAutoTradeConfig | null = null;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function loadAutoTradeConfig(): PersistedAutoTradeConfig {
  if (cachedConfig) return cachedConfig;
  try {
    ensureDataDir();
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) as Partial<PersistedAutoTradeConfig>;
      const ex = isSupportedExchange(raw.selectedExchange) ? raw.selectedExchange : DEFAULT_CONFIG.selectedExchange;
      const invest = Number(raw.investPerTradeUsd);
      const lev = Number(raw.defaultLeverage);
      const maxOpen = Number(raw.maxOpenPositions);
      cachedConfig = {
        selectedExchange: ex,
        investPerTradeUsd: Number.isFinite(invest) && invest >= 0.1 && invest <= 100000 ? Math.round(invest * 100) / 100 : DEFAULT_CONFIG.investPerTradeUsd,
        defaultLeverage: Number.isFinite(lev) && lev >= 1 && lev <= 50 ? Math.round(lev) : DEFAULT_CONFIG.defaultLeverage,
        maxOpenPositions: Number.isFinite(maxOpen) && maxOpen >= 1 && maxOpen <= 10 ? Math.round(maxOpen) : DEFAULT_CONFIG.maxOpenPositions,
        autoExecute: Boolean(raw.autoExecute),
        updatedAtMs: Number(raw.updatedAtMs) || Date.now(),
        orders: Array.isArray(raw.orders) ? raw.orders.slice(0, 100) : []
      };
      return cachedConfig;
    }
  } catch {
    // Fall back to safe defaults if file is missing or malformed
  }
  cachedConfig = { ...DEFAULT_CONFIG, orders: [] };
  return cachedConfig;
}

function saveAutoTradeConfig(next: PersistedAutoTradeConfig): void {
  cachedConfig = next;
  try {
    ensureDataDir();
    const tmp = `${CONFIG_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, CONFIG_FILE);
  } catch {
    // Keep updated config in memory even if disk write fails
  }
}

export function updateAutoTradeConfig(patch: Partial<Pick<PersistedAutoTradeConfig, 'selectedExchange' | 'investPerTradeUsd' | 'defaultLeverage' | 'maxOpenPositions' | 'autoExecute'>>): PersistedAutoTradeConfig {
  const current = loadAutoTradeConfig();
  const nextExchange = isSupportedExchange(patch.selectedExchange) ? patch.selectedExchange : current.selectedExchange;
  const rawInvest = patch.investPerTradeUsd !== undefined ? Number(patch.investPerTradeUsd) : current.investPerTradeUsd;
  if (!Number.isFinite(rawInvest) || rawInvest < 0.1 || rawInvest > 100000) {
    throw new Error('Investment per trade must be between $0.10 and $100,000.');
  }
  const rawLev = patch.defaultLeverage !== undefined ? Number(patch.defaultLeverage) : current.defaultLeverage;
  if (!Number.isFinite(rawLev) || rawLev < 1 || rawLev > 50) {
    throw new Error('Leverage must be between 1x and 50x.');
  }
  const rawMax = patch.maxOpenPositions !== undefined ? Number(patch.maxOpenPositions) : current.maxOpenPositions;
  if (!Number.isFinite(rawMax) || rawMax < 1 || rawMax > 10) {
    throw new Error('Max open positions must be between 1 and 10.');
  }

  const next: PersistedAutoTradeConfig = {
    ...current,
    selectedExchange: nextExchange,
    investPerTradeUsd: Math.round(rawInvest * 100) / 100,
    defaultLeverage: Math.round(rawLev),
    maxOpenPositions: Math.round(rawMax),
    autoExecute: patch.autoExecute !== undefined ? Boolean(patch.autoExecute) : current.autoExecute,
    updatedAtMs: Date.now()
  };
  saveAutoTradeConfig(next);
  return next;
}

function maskKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

function readEnvCredentials(exchange: SupportedExchangeId): ExchangeCredentials | null {
  const prefixMap: Record<SupportedExchangeId, string> = {
    binance: 'BINANCE',
    bybit: 'BYBIT',
    okx: 'OKX',
    bitget: 'BITGET',
    gateio: 'GATE'
  };
  const prefix = prefixMap[exchange];
  const apiKey = (process.env[`${prefix}_API_KEY`] || '').trim();
  const apiSecret = (process.env[`${prefix}_API_SECRET`] || '').trim();
  const passphrase = (process.env[`${prefix}_PASSPHRASE`] || '').trim();
  const meta = EXCHANGE_MAP.get(exchange);
  if (!apiKey || !apiSecret) return null;
  if (meta?.requiresPassphrase && !passphrase) return null;
  const cached = envStatusCache.get(exchange);
  return {
    apiKey,
    apiSecret,
    passphrase: passphrase || undefined,
    source: 'env',
    connectedAtMs: Date.now(),
    lastBalanceUsd: cached?.lastBalanceUsd ?? null,
    lastCheckedAtMs: cached?.lastCheckedAtMs ?? null,
    lastError: cached?.lastError ?? null
  };
}

function getEffectiveCredentials(exchange: SupportedExchangeId): ExchangeCredentials | null {
  const sessionCred = sessionCredentials.get(exchange);
  if (sessionCred) return sessionCred;
  return readEnvCredentials(exchange);
}

function safeSymbol(raw: string): string {
  const clean = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z0-9]{2,15}USDT$/.test(clean)) {
    throw new Error(`Invalid futures symbol: ${raw}`);
  }
  return clean;
}

function hmacSha256Hex(secret: string, payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function hmacSha256Base64(secret: string, payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64');
}

function hmacSha512Hex(secret: string, payload: string): string {
  return crypto.createHmac('sha512', secret).update(payload).digest('hex');
}

function sha256Hex(payload: string): string {
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function floorToStep(value: number, step: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (!Number.isFinite(step) || step <= 0) return Number(value.toFixed(6));
  const decimals = Math.max(0, (step.toString().split('.')[1] || '').length);
  const floored = Math.floor(value / step + 1e-12) * step;
  return Number(floored.toFixed(decimals));
}

function formatPriceForStep(value: number, tickSize?: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (tickSize && Number.isFinite(tickSize) && tickSize > 0) {
    const rounded = Math.round(value / tickSize) * tickSize;
    const decimals = Math.max(0, (tickSize.toString().split('.')[1] || '').length);
    return rounded.toFixed(decimals);
  }
  if (value >= 1000) return value.toFixed(2);
  if (value >= 1) return value.toFixed(4);
  if (value >= 0.01) return value.toFixed(5);
  return value.toFixed(7);
}

async function fetchJsonWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 9000): Promise<{ ok: boolean; status: number; data: any; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data, text };
  } finally {
    clearTimeout(timer);
  }
}

function sanitizeExchangeError(raw: unknown, status?: number): string {
  if (status === 451 || status === 403) {
    return `Exchange returned HTTP ${status} (region/IP restricted from this server).`;
  }
  const msg = typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : 'Exchange request failed';
  return msg.slice(0, 220);
}

// ---------- Public Price Helpers ----------
async function fetchMarkPrice(exchange: SupportedExchangeId, symbol: string): Promise<number> {
  const clean = safeSymbol(symbol);
  const base = clean.replace(/USDT$/, '');
  const tryUrls: Array<() => Promise<number>> = [
    async () => {
      const r = await fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/ticker/price?symbol=${encodeURIComponent(clean)}`);
      return Number(r.data?.price || 0);
    },
    async () => {
      const r = await fetchJsonWithTimeout(`https://data-api.binance.vision/api/v3/ticker/price?symbol=${encodeURIComponent(clean)}`);
      return Number(r.data?.price || 0);
    },
    async () => {
      const r = await fetchJsonWithTimeout(`https://api.bitget.com/api/v2/mix/market/ticker?symbol=${encodeURIComponent(clean)}&productType=USDT-FUTURES`);
      const row = Array.isArray(r.data?.data) ? r.data.data[0] : r.data?.data;
      return Number(row?.lastPr || row?.markPrice || 0);
    },
    async () => {
      const r = await fetchJsonWithTimeout(`https://www.okx.com/api/v5/market/ticker?instId=${encodeURIComponent(`${base}-USDT-SWAP`)}`);
      return Number(r.data?.data?.[0]?.last || 0);
    },
    async () => {
      const r = await fetchJsonWithTimeout(`https://api.bybit.com/v5/market/tickers?category=linear&symbol=${encodeURIComponent(clean)}`);
      return Number(r.data?.result?.list?.[0]?.lastPrice || 0);
    },
    async () => {
      const r = await fetchJsonWithTimeout(`https://api.gateio.ws/api/v4/futures/usdt/tickers?contract=${encodeURIComponent(`${base}_USDT`)}`);
      return Number(r.data?.[0]?.last || 0);
    }
  ];

  // Put selected exchange's ticker first for accurate fill pricing
  const order: Array<() => Promise<number>> =
    exchange === 'bitget'
      ? [tryUrls[2], tryUrls[1], tryUrls[3], tryUrls[4], tryUrls[5], tryUrls[0]]
      : exchange === 'okx'
      ? [tryUrls[3], tryUrls[1], tryUrls[2], tryUrls[4], tryUrls[5], tryUrls[0]]
      : exchange === 'bybit'
      ? [tryUrls[4], tryUrls[1], tryUrls[2], tryUrls[3], tryUrls[5], tryUrls[0]]
      : exchange === 'gateio'
      ? [tryUrls[5], tryUrls[1], tryUrls[2], tryUrls[3], tryUrls[4], tryUrls[0]]
      : tryUrls;

  for (const fn of order) {
    try {
      const px = await fn();
      if (Number.isFinite(px) && px > 0) return px;
    } catch {
      // Try next exchange feed
    }
  }
  throw new Error(`Unable to fetch live price for ${clean}`);
}

// ---------- Exchange Account Balance Verification ----------
export async function verifyExchangeCredentials(
  exchange: SupportedExchangeId,
  creds: { apiKey: string; apiSecret: string; passphrase?: string }
): Promise<{ ok: boolean; availableBalanceUsd: number | null; error: string | null }> {
  const apiKey = creds.apiKey.trim();
  const apiSecret = creds.apiSecret.trim();
  const passphrase = (creds.passphrase || '').trim();
  const meta = EXCHANGE_MAP.get(exchange);

  if (!meta) return { ok: false, availableBalanceUsd: null, error: 'Unsupported exchange.' };
  if (apiKey.length < 6 || apiSecret.length < 6) {
    return { ok: false, availableBalanceUsd: null, error: 'API Key and Secret are required.' };
  }
  if (meta.requiresPassphrase && passphrase.length < 2) {
    return { ok: false, availableBalanceUsd: null, error: `${meta.name} requires an API Passphrase.` };
  }

  try {
    if (exchange === 'binance') {
      const timestamp = Date.now();
      const query = `timestamp=${timestamp}&recvWindow=5000`;
      const signature = hmacSha256Hex(apiSecret, query);
      const res = await fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v2/balance?${query}&signature=${signature}`, {
        headers: { 'X-MBX-APIKEY': apiKey }
      });
      if (!res.ok) {
        return { ok: false, availableBalanceUsd: null, error: sanitizeExchangeError(res.data?.msg || res.text, res.status) };
      }
      const usdt = Array.isArray(res.data) ? res.data.find((b: any) => b.asset === 'USDT') : null;
      const bal = usdt ? Number(usdt.availableBalance ?? usdt.balance ?? 0) : 0;
      return { ok: true, availableBalanceUsd: Number.isFinite(bal) ? Number(bal.toFixed(2)) : 0, error: null };
    }

    if (exchange === 'bybit') {
      const timestamp = String(Date.now());
      const recvWindow = '5000';
      const query = 'accountType=UNIFIED&coin=USDT';
      const sign = hmacSha256Hex(apiSecret, `${timestamp}${apiKey}${recvWindow}${query}`);
      const res = await fetchJsonWithTimeout(`https://api.bybit.com/v5/account/wallet-balance?${query}`, {
        headers: {
          'X-BAPI-API-KEY': apiKey,
          'X-BAPI-SIGN': sign,
          'X-BAPI-TIMESTAMP': timestamp,
          'X-BAPI-RECV-WINDOW': recvWindow
        }
      });
      if (!res.ok || res.data?.retCode !== 0) {
        return { ok: false, availableBalanceUsd: null, error: sanitizeExchangeError(res.data?.retMsg || res.text, res.status) };
      }
      const acc = res.data?.result?.list?.[0];
      const coin = Array.isArray(acc?.coin) ? acc.coin.find((c: any) => c.coin === 'USDT') : null;
      const bal = Number(coin?.walletBalance ?? acc?.totalAvailableBalance ?? 0);
      return { ok: true, availableBalanceUsd: Number.isFinite(bal) ? Number(bal.toFixed(2)) : 0, error: null };
    }

    if (exchange === 'okx') {
      const timestamp = new Date().toISOString();
      const requestPath = '/api/v5/account/balance?ccy=USDT';
      const sign = hmacSha256Base64(apiSecret, `${timestamp}GET${requestPath}`);
      const res = await fetchJsonWithTimeout(`https://www.okx.com${requestPath}`, {
        headers: {
          'OK-ACCESS-KEY': apiKey,
          'OK-ACCESS-SIGN': sign,
          'OK-ACCESS-TIMESTAMP': timestamp,
          'OK-ACCESS-PASSPHRASE': passphrase
        }
      });
      if (!res.ok || String(res.data?.code) !== '0') {
        return { ok: false, availableBalanceUsd: null, error: sanitizeExchangeError(res.data?.msg || res.text, res.status) };
      }
      const det = res.data?.data?.[0]?.details?.[0];
      const bal = Number(det?.availEq ?? det?.availBal ?? det?.eq ?? 0);
      return { ok: true, availableBalanceUsd: Number.isFinite(bal) ? Number(bal.toFixed(2)) : 0, error: null };
    }

    if (exchange === 'bitget') {
      const timestamp = String(Date.now());
      const requestPath = '/api/v2/mix/account/accounts?productType=USDT-FUTURES';
      const sign = hmacSha256Base64(apiSecret, `${timestamp}GET${requestPath}`);
      const res = await fetchJsonWithTimeout(`https://api.bitget.com${requestPath}`, {
        headers: {
          'ACCESS-KEY': apiKey,
          'ACCESS-SIGN': sign,
          'ACCESS-TIMESTAMP': timestamp,
          'ACCESS-PASSPHRASE': passphrase,
          'Content-Type': 'application/json'
        }
      });
      if (!res.ok || String(res.data?.code) !== '00000') {
        return { ok: false, availableBalanceUsd: null, error: sanitizeExchangeError(res.data?.msg || res.text, res.status) };
      }
      const acc = Array.isArray(res.data?.data) ? res.data.data.find((a: any) => a.marginCoin === 'USDT') || res.data.data[0] : null;
      const bal = Number(acc?.available ?? acc?.crossMaxAvailable ?? acc?.equity ?? 0);
      return { ok: true, availableBalanceUsd: Number.isFinite(bal) ? Number(bal.toFixed(2)) : 0, error: null };
    }

    if (exchange === 'gateio') {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const requestPath = '/api/v4/futures/usdt/accounts';
      const bodyHash = sha256Hex('');
      const signStr = `GET\n${requestPath}\n\n${bodyHash}\n${timestamp}`;
      const sign = hmacSha512Hex(apiSecret, signStr);
      const res = await fetchJsonWithTimeout(`https://api.gateio.ws${requestPath}`, {
        headers: {
          KEY: apiKey,
          Timestamp: timestamp,
          SIGN: sign,
          Accept: 'application/json'
        }
      });
      if (!res.ok) {
        return { ok: false, availableBalanceUsd: null, error: sanitizeExchangeError(res.data?.message || res.data?.label || res.text, res.status) };
      }
      const bal = Number(res.data?.available ?? res.data?.total ?? 0);
      return { ok: true, availableBalanceUsd: Number.isFinite(bal) ? Number(bal.toFixed(2)) : 0, error: null };
    }

    return { ok: false, availableBalanceUsd: null, error: 'Unsupported exchange.' };
  } catch (err: any) {
    return { ok: false, availableBalanceUsd: null, error: sanitizeExchangeError(err) };
  }
}

export async function connectExchange(
  exchange: SupportedExchangeId,
  creds: { apiKey: string; apiSecret: string; passphrase?: string }
): Promise<{ ok: boolean; status: PublicExchangeStatus; error: string | null }> {
  const verify = await verifyExchangeCredentials(exchange, creds);
  if (!verify.ok) {
    return {
      ok: false,
      status: getExchangePublicStatus(exchange),
      error: verify.error
    };
  }
  sessionCredentials.set(exchange, {
    apiKey: creds.apiKey.trim(),
    apiSecret: creds.apiSecret.trim(),
    passphrase: creds.passphrase?.trim() || undefined,
    source: 'session',
    connectedAtMs: Date.now(),
    lastBalanceUsd: verify.availableBalanceUsd,
    lastCheckedAtMs: Date.now(),
    lastError: null
  });
  return {
    ok: true,
    status: getExchangePublicStatus(exchange),
    error: null
  };
}

export function disconnectExchange(exchange: SupportedExchangeId): PublicExchangeStatus {
  sessionCredentials.delete(exchange);
  return getExchangePublicStatus(exchange);
}

export function getExchangePublicStatus(exchange: SupportedExchangeId): PublicExchangeStatus {
  const meta = EXCHANGE_MAP.get(exchange)!;
  const creds = getEffectiveCredentials(exchange);
  return {
    id: meta.id,
    name: meta.name,
    futuresLabel: meta.futuresLabel,
    requiresPassphrase: meta.requiresPassphrase,
    apiDocsUrl: meta.apiDocsUrl,
    connected: Boolean(creds),
    source: creds ? creds.source : 'none',
    maskedKey: creds ? maskKey(creds.apiKey) : null,
    availableBalanceUsd: creds?.lastBalanceUsd ?? null,
    lastCheckedAtMs: creds?.lastCheckedAtMs ?? null,
    lastError: creds?.lastError ?? null
  };
}

export function getAllExchangeStatuses(): PublicExchangeStatus[] {
  return SUPPORTED_EXCHANGES.map((e) => getExchangePublicStatus(e.id));
}

export async function refreshConnectedBalances(): Promise<PublicExchangeStatus[]> {
  await Promise.all(
    SUPPORTED_EXCHANGES.map(async (meta) => {
      const creds = getEffectiveCredentials(meta.id);
      if (!creds) return;
      const verified = await verifyExchangeCredentials(meta.id, {
        apiKey: creds.apiKey,
        apiSecret: creds.apiSecret,
        passphrase: creds.passphrase
      });
      const updated: ExchangeCredentials = {
        ...creds,
        lastBalanceUsd: verified.ok ? verified.availableBalanceUsd : creds.lastBalanceUsd,
        lastCheckedAtMs: Date.now(),
        lastError: verified.ok ? null : verified.error
      };
      if (creds.source === 'session') {
        sessionCredentials.set(meta.id, updated);
      } else {
        envStatusCache.set(meta.id, {
          lastBalanceUsd: updated.lastBalanceUsd,
          lastCheckedAtMs: updated.lastCheckedAtMs,
          lastError: updated.lastError
        });
      }
    })
  );
  return getAllExchangeStatuses();
}

// ---------- Real Order Execution (All 5 Exchanges) ----------
function recordOrder(order: ExecutedOrderRecord): ExecutedOrderRecord {
  const cfg = loadAutoTradeConfig();
  const next: PersistedAutoTradeConfig = {
    ...cfg,
    orders: [order, ...cfg.orders].slice(0, 100),
    updatedAtMs: Date.now()
  };
  saveAutoTradeConfig(next);
  return order;
}

export async function executeLiveFuturesOrder(req: ExecuteTradeRequest): Promise<{ ok: boolean; order: ExecutedOrderRecord; error: string | null }> {
  if (!isSupportedExchange(req.exchange)) {
    throw new Error('Unsupported exchange.');
  }
  const symbol = safeSymbol(req.symbol);
  const base = symbol.replace(/USDT$/, '');
  const direction: 'LONG' | 'SHORT' = req.direction === 'SHORT' ? 'SHORT' : 'LONG';
  const marginUsd = Number(req.marginUsd);
  const leverage = Math.round(Number(req.leverage));

  if (!Number.isFinite(marginUsd) || marginUsd < 0.1 || marginUsd > 100000) {
    throw new Error('Margin per trade must be between $0.10 and $100,000.');
  }
  if (!Number.isFinite(leverage) || leverage < 1 || leverage > 50) {
    throw new Error('Leverage must be between 1x and 50x.');
  }

  const meta = EXCHANGE_MAP.get(req.exchange)!;
  const creds = getEffectiveCredentials(req.exchange);
  const positionSizeUsd = Number((marginUsd * leverage).toFixed(2));
  const tpPrice = req.tpPrice && Number.isFinite(Number(req.tpPrice)) && Number(req.tpPrice) > 0 ? Number(req.tpPrice) : null;
  const slPrice = req.slPrice && Number.isFinite(Number(req.slPrice)) && Number(req.slPrice) > 0 ? Number(req.slPrice) : null;

  const baseOrder: ExecutedOrderRecord = {
    id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    signalId: req.signalId || null,
    symbol,
    direction,
    exchange: req.exchange,
    exchangeName: meta.name,
    marginUsd: Number(marginUsd.toFixed(2)),
    leverage,
    positionSizeUsd,
    quantity: 0,
    entryPrice: req.entryPrice && Number(req.entryPrice) > 0 ? Number(req.entryPrice) : 0,
    tpPrice,
    slPrice,
    exchangeOrderId: null,
    status: 'FAILED',
    error: null,
    createdAtMs: Date.now()
  };

  if (!creds) {
    const failed = recordOrder({
      ...baseOrder,
      error: `${meta.name} API key is not connected. Add it in the Auto-Trading tab first.`
    });
    return { ok: false, order: failed, error: failed.error };
  }

  try {
    const livePrice = await fetchMarkPrice(req.exchange, symbol);
    const refPrice = livePrice > 0 ? livePrice : baseOrder.entryPrice;
    if (!refPrice || refPrice <= 0) {
      throw new Error(`Could not resolve live market price for ${symbol}`);
    }
    baseOrder.entryPrice = refPrice;
    const rawQty = positionSizeUsd / refPrice;

    if (req.exchange === 'binance') {
      // Fetch stepSize / tickSize / minNotional from exchangeInfo
      const infoRes = await fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/exchangeInfo`);
      const symInfo = Array.isArray(infoRes.data?.symbols)
        ? infoRes.data.symbols.find((s: any) => s.symbol === symbol)
        : null;
      const lotFilter = symInfo?.filters?.find((f: any) => f.filterType === 'LOT_SIZE');
      const priceFilter = symInfo?.filters?.find((f: any) => f.filterType === 'PRICE_FILTER');
      const minNotionalFilter = symInfo?.filters?.find((f: any) => f.filterType === 'MIN_NOTIONAL');
      const stepSize = Number(lotFilter?.stepSize || 0.001);
      const tickSize = Number(priceFilter?.tickSize || 0);
      const minNotional = Number(minNotionalFilter?.notional || 5);
      if (positionSizeUsd < minNotional) {
        const minMarginAtLev = (minNotional / leverage).toFixed(2);
        throw new Error(
          `Binance requires at least $${minNotional} order size on ${symbol} (yours: $${positionSizeUsd.toFixed(2)}). Use at least $${minMarginAtLev} margin at ${leverage}x.`
        );
      }
      const qty = floorToStep(rawQty, stepSize);
      if (qty <= 0) {
        throw new Error(`Order size ($${positionSizeUsd.toFixed(2)}) is below ${symbol} minimum lot size.`);
      }
      const effectiveNotional = qty * refPrice;
      if (effectiveNotional < minNotional) {
        const minMarginAtLev = Math.ceil((minNotional / leverage) * 100) / 100;
        throw new Error(
          `Rounded quantity notional ($${effectiveNotional.toFixed(2)}) is below Binance's $${minNotional} minimum for ${symbol}. Increase margin to at least $${minMarginAtLev.toFixed(2)} at ${leverage}x.`
        );
      }
      baseOrder.quantity = qty;

      // Detect Hedge Mode (dualSidePosition) so order includes positionSide when required
      let isHedgeMode = false;
      const posModeTs = Date.now();
      const posModeQ = `timestamp=${posModeTs}&recvWindow=5000`;
      const posModeRes = await fetchJsonWithTimeout(
        `https://fapi.binance.com/fapi/v1/positionSide/dual?${posModeQ}&signature=${hmacSha256Hex(creds.apiSecret, posModeQ)}`,
        { headers: { 'X-MBX-APIKEY': creds.apiKey } }
      );
      if (posModeRes.ok && posModeRes.data?.dualSidePosition === true) {
        isHedgeMode = true;
      } else if (!posModeRes.ok && posModeRes.data?.msg) {
        throw new Error(sanitizeExchangeError(posModeRes.data.msg, posModeRes.status));
      }
      const posSideParam = isHedgeMode ? `&positionSide=${direction}` : '';

      // Set leverage and surface real errors (e.g., invalid API key/IP or unsupported leverage tier)
      const levTs = Date.now();
      const levQ = `symbol=${symbol}&leverage=${leverage}&timestamp=${levTs}&recvWindow=5000`;
      const levRes = await fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/leverage?${levQ}&signature=${hmacSha256Hex(creds.apiSecret, levQ)}`, {
        method: 'POST',
        headers: { 'X-MBX-APIKEY': creds.apiKey }
      });
      if (!levRes.ok) {
        throw new Error(sanitizeExchangeError(levRes.data?.msg || levRes.text, levRes.status));
      }

      // Place Market Entry Order
      const side = direction === 'LONG' ? 'BUY' : 'SELL';
      const closeSide = direction === 'LONG' ? 'SELL' : 'BUY';
      const ordTs = Date.now();
      const ordQ = `symbol=${symbol}&side=${side}${posSideParam}&type=MARKET&quantity=${qty}&timestamp=${ordTs}&recvWindow=5000`;
      const ordRes = await fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/order?${ordQ}&signature=${hmacSha256Hex(creds.apiSecret, ordQ)}`, {
        method: 'POST',
        headers: { 'X-MBX-APIKEY': creds.apiKey }
      });
      if (!ordRes.ok || !ordRes.data?.orderId) {
        throw new Error(sanitizeExchangeError(ordRes.data?.msg || ordRes.text, ordRes.status));
      }

      // Attach SL / TP protective orders (best-effort)
      if (slPrice) {
        const slQ = `symbol=${symbol}&side=${closeSide}${posSideParam}&type=STOP_MARKET&stopPrice=${formatPriceForStep(slPrice, tickSize)}&closePosition=true&workingType=MARK_PRICE&timestamp=${Date.now()}&recvWindow=5000`;
        await fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/order?${slQ}&signature=${hmacSha256Hex(creds.apiSecret, slQ)}`, {
          method: 'POST',
          headers: { 'X-MBX-APIKEY': creds.apiKey }
        });
      }
      if (tpPrice) {
        const tpQ = `symbol=${symbol}&side=${closeSide}${posSideParam}&type=TAKE_PROFIT_MARKET&stopPrice=${formatPriceForStep(tpPrice, tickSize)}&closePosition=true&workingType=MARK_PRICE&timestamp=${Date.now()}&recvWindow=5000`;
        await fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/order?${tpQ}&signature=${hmacSha256Hex(creds.apiSecret, tpQ)}`, {
          method: 'POST',
          headers: { 'X-MBX-APIKEY': creds.apiKey }
        });
      }

      const okOrder = recordOrder({
        ...baseOrder,
        exchangeOrderId: String(ordRes.data.orderId),
        status: ordRes.data?.status === 'FILLED' ? 'FILLED' : 'SUBMITTED'
      });
      return { ok: true, order: okOrder, error: null };
    }

    if (req.exchange === 'bybit') {
      const infoRes = await fetchJsonWithTimeout(`https://api.bybit.com/v5/market/instruments-info?category=linear&symbol=${encodeURIComponent(symbol)}`);
      const inst = infoRes.data?.result?.list?.[0];
      const qtyStep = Number(inst?.lotSizeFilter?.qtyStep || 0.001);
      const tickSize = Number(inst?.priceFilter?.tickSize || 0);
      const qty = floorToStep(rawQty, qtyStep);
      if (qty <= 0) throw new Error(`Order size ($${positionSizeUsd}) is below ${symbol} minimum lot size.`);
      baseOrder.quantity = qty;

      const recvWindow = '5000';
      // Set leverage
      const levBody = JSON.stringify({
        category: 'linear',
        symbol,
        buyLeverage: String(leverage),
        sellLeverage: String(leverage)
      });
      const levTs = String(Date.now());
      await fetchJsonWithTimeout('https://api.bybit.com/v5/position/set-leverage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-BAPI-API-KEY': creds.apiKey,
          'X-BAPI-SIGN': hmacSha256Hex(creds.apiSecret, `${levTs}${creds.apiKey}${recvWindow}${levBody}`),
          'X-BAPI-TIMESTAMP': levTs,
          'X-BAPI-RECV-WINDOW': recvWindow
        },
        body: levBody
      });

      const bodyObj: Record<string, any> = {
        category: 'linear',
        symbol,
        side: direction === 'LONG' ? 'Buy' : 'Sell',
        orderType: 'Market',
        qty: String(qty),
        tpslMode: 'Full'
      };
      if (tpPrice) bodyObj.takeProfit = formatPriceForStep(tpPrice, tickSize);
      if (slPrice) bodyObj.stopLoss = formatPriceForStep(slPrice, tickSize);
      const bodyStr = JSON.stringify(bodyObj);
      const ts = String(Date.now());
      const ordRes = await fetchJsonWithTimeout('https://api.bybit.com/v5/order/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-BAPI-API-KEY': creds.apiKey,
          'X-BAPI-SIGN': hmacSha256Hex(creds.apiSecret, `${ts}${creds.apiKey}${recvWindow}${bodyStr}`),
          'X-BAPI-TIMESTAMP': ts,
          'X-BAPI-RECV-WINDOW': recvWindow
        },
        body: bodyStr
      });
      if (!ordRes.ok || ordRes.data?.retCode !== 0) {
        throw new Error(sanitizeExchangeError(ordRes.data?.retMsg || ordRes.text, ordRes.status));
      }
      const okOrder = recordOrder({
        ...baseOrder,
        exchangeOrderId: String(ordRes.data?.result?.orderId || ''),
        status: 'SUBMITTED'
      });
      return { ok: true, order: okOrder, error: null };
    }

    if (req.exchange === 'okx') {
      const instId = `${base}-USDT-SWAP`;
      const instRes = await fetchJsonWithTimeout(`https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=${encodeURIComponent(instId)}`);
      const inst = instRes.data?.data?.[0];
      const ctVal = Number(inst?.ctVal || 1);
      const lotSz = Number(inst?.lotSz || 1);
      const tickSize = Number(inst?.tickSz || 0);
      const contracts = floorToStep(rawQty / ctVal, lotSz);
      if (contracts <= 0) throw new Error(`Order size ($${positionSizeUsd}) is below ${instId} minimum contract size.`);
      baseOrder.quantity = contracts;

      // Set leverage
      const levPath = '/api/v5/account/set-leverage';
      const levBody = JSON.stringify({ instId, lever: String(leverage), mgnMode: 'cross' });
      const levTs = new Date().toISOString();
      await fetchJsonWithTimeout(`https://www.okx.com${levPath}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'OK-ACCESS-KEY': creds.apiKey,
          'OK-ACCESS-SIGN': hmacSha256Base64(creds.apiSecret, `${levTs}POST${levPath}${levBody}`),
          'OK-ACCESS-TIMESTAMP': levTs,
          'OK-ACCESS-PASSPHRASE': creds.passphrase || ''
        },
        body: levBody
      });

      const orderObj: Record<string, any> = {
        instId,
        tdMode: 'cross',
        side: direction === 'LONG' ? 'buy' : 'sell',
        ordType: 'market',
        sz: String(contracts)
      };
      if (tpPrice || slPrice) {
        const algo: Record<string, string> = {};
        if (tpPrice) {
          algo.tpTriggerPx = formatPriceForStep(tpPrice, tickSize);
          algo.tpOrdPx = '-1';
        }
        if (slPrice) {
          algo.slTriggerPx = formatPriceForStep(slPrice, tickSize);
          algo.slOrdPx = '-1';
        }
        orderObj.attachAlgoOrds = [algo];
      }
      const ordPath = '/api/v5/trade/order';
      const ordBody = JSON.stringify(orderObj);
      const ordTs = new Date().toISOString();
      const ordRes = await fetchJsonWithTimeout(`https://www.okx.com${ordPath}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'OK-ACCESS-KEY': creds.apiKey,
          'OK-ACCESS-SIGN': hmacSha256Base64(creds.apiSecret, `${ordTs}POST${ordPath}${ordBody}`),
          'OK-ACCESS-TIMESTAMP': ordTs,
          'OK-ACCESS-PASSPHRASE': creds.passphrase || ''
        },
        body: ordBody
      });
      const firstRow = ordRes.data?.data?.[0];
      if (!ordRes.ok || String(ordRes.data?.code) !== '0' || (firstRow && String(firstRow.sCode) !== '0')) {
        throw new Error(sanitizeExchangeError(firstRow?.sMsg || ordRes.data?.msg || ordRes.text, ordRes.status));
      }
      const okOrder = recordOrder({
        ...baseOrder,
        exchangeOrderId: String(firstRow?.ordId || ''),
        status: 'SUBMITTED'
      });
      return { ok: true, order: okOrder, error: null };
    }

    if (req.exchange === 'bitget') {
      const cRes = await fetchJsonWithTimeout(`https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES&symbol=${encodeURIComponent(symbol)}`);
      const cInfo = Array.isArray(cRes.data?.data) ? cRes.data.data[0] : null;
      const sizePlace = Number(cInfo?.volumePlace ?? 3);
      const minTradeNum = Number(cInfo?.minTradeNum || 0);
      const priceStep = cInfo?.priceEndStep && cInfo?.pricePlace !== undefined
        ? Number(cInfo.priceEndStep) * Math.pow(10, -Number(cInfo.pricePlace))
        : 0;
      const step = Math.pow(10, -sizePlace);
      const qty = floorToStep(rawQty, step);
      if (qty <= 0 || (minTradeNum > 0 && qty < minTradeNum)) {
        throw new Error(`Order size ($${positionSizeUsd}) is below ${symbol} Bitget minimum (${minTradeNum}).`);
      }
      baseOrder.quantity = qty;

      // Set leverage
      const levPath = '/api/v2/mix/account/set-leverage';
      const levBody = JSON.stringify({
        symbol,
        productType: 'USDT-FUTURES',
        marginCoin: 'USDT',
        leverage: String(leverage)
      });
      const levTs = String(Date.now());
      await fetchJsonWithTimeout(`https://api.bitget.com${levPath}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'ACCESS-KEY': creds.apiKey,
          'ACCESS-SIGN': hmacSha256Base64(creds.apiSecret, `${levTs}POST${levPath}${levBody}`),
          'ACCESS-TIMESTAMP': levTs,
          'ACCESS-PASSPHRASE': creds.passphrase || ''
        },
        body: levBody
      });

      const orderObj: Record<string, any> = {
        symbol,
        productType: 'USDT-FUTURES',
        marginMode: 'crossed',
        marginCoin: 'USDT',
        size: String(qty),
        side: direction === 'LONG' ? 'buy' : 'sell',
        tradeSide: 'open',
        orderType: 'market'
      };
      if (tpPrice) orderObj.presetStopSurplusPrice = formatPriceForStep(tpPrice, priceStep);
      if (slPrice) orderObj.presetStopLossPrice = formatPriceForStep(slPrice, priceStep);

      const ordPath = '/api/v2/mix/order/place-order';
      const ordBody = JSON.stringify(orderObj);
      const ordTs = String(Date.now());
      const ordRes = await fetchJsonWithTimeout(`https://api.bitget.com${ordPath}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'ACCESS-KEY': creds.apiKey,
          'ACCESS-SIGN': hmacSha256Base64(creds.apiSecret, `${ordTs}POST${ordPath}${ordBody}`),
          'ACCESS-TIMESTAMP': ordTs,
          'ACCESS-PASSPHRASE': creds.passphrase || ''
        },
        body: ordBody
      });
      if (!ordRes.ok || String(ordRes.data?.code) !== '00000') {
        throw new Error(sanitizeExchangeError(ordRes.data?.msg || ordRes.text, ordRes.status));
      }
      const okOrder = recordOrder({
        ...baseOrder,
        exchangeOrderId: String(ordRes.data?.data?.orderId || ''),
        status: 'SUBMITTED'
      });
      return { ok: true, order: okOrder, error: null };
    }

    if (req.exchange === 'gateio') {
      const contract = `${base}_USDT`;
      const cRes = await fetchJsonWithTimeout(`https://api.gateio.ws/api/v4/futures/usdt/contracts/${encodeURIComponent(contract)}`);
      const quantoMult = Number(cRes.data?.quanto_multiplier || 1);
      const rawContracts = Math.floor(rawQty / (quantoMult > 0 ? quantoMult : 1));
      if (rawContracts < 1) {
        throw new Error(`Order size ($${positionSizeUsd}) is below ${contract} Gate.io 1-contract minimum.`);
      }
      const signedSize = direction === 'LONG' ? rawContracts : -rawContracts;
      baseOrder.quantity = rawContracts;

      // Set leverage
      const levPath = `/api/v4/futures/usdt/positions/${encodeURIComponent(contract)}/leverage`;
      const levQ = `leverage=${leverage}`;
      const levTs = String(Math.floor(Date.now() / 1000));
      const levSign = hmacSha512Hex(creds.apiSecret, `POST\n${levPath}\n${levQ}\n${sha256Hex('')}\n${levTs}`);
      await fetchJsonWithTimeout(`https://api.gateio.ws${levPath}?${levQ}`, {
        method: 'POST',
        headers: {
          KEY: creds.apiKey,
          Timestamp: levTs,
          SIGN: levSign,
          Accept: 'application/json'
        }
      });

      const ordPath = '/api/v4/futures/usdt/orders';
      const ordBody = JSON.stringify({
        contract,
        size: signedSize,
        price: '0',
        tif: 'ioc'
      });
      const ordTs = String(Math.floor(Date.now() / 1000));
      const ordSign = hmacSha512Hex(creds.apiSecret, `POST\n${ordPath}\n\n${sha256Hex(ordBody)}\n${ordTs}`);
      const ordRes = await fetchJsonWithTimeout(`https://api.gateio.ws${ordPath}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          KEY: creds.apiKey,
          Timestamp: ordTs,
          SIGN: ordSign,
          Accept: 'application/json'
        },
        body: ordBody
      });
      if (!ordRes.ok || !ordRes.data?.id) {
        throw new Error(sanitizeExchangeError(ordRes.data?.message || ordRes.data?.label || ordRes.text, ordRes.status));
      }

      // Attach protective SL / TP price trigger orders (best-effort)
      const closeAutoSize = direction === 'LONG' ? 'close_long' : 'close_short';
      const sendGatePriceOrder = async (triggerPx: number, rule: 1 | 2) => {
        const triggerPath = '/api/v4/futures/usdt/price_orders';
        const triggerBody = JSON.stringify({
          initial: {
            contract,
            size: 0,
            price: '0',
            tif: 'ioc',
            reduce_only: true,
            auto_size: closeAutoSize
          },
          trigger: {
            strategy_type: 0,
            price_type: 1,
            price: formatPriceForStep(triggerPx),
            rule
          }
        });
        const tTs = String(Math.floor(Date.now() / 1000));
        const tSign = hmacSha512Hex(creds.apiSecret, `POST\n${triggerPath}\n\n${sha256Hex(triggerBody)}\n${tTs}`);
        await fetchJsonWithTimeout(`https://api.gateio.ws${triggerPath}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            KEY: creds.apiKey,
            Timestamp: tTs,
            SIGN: tSign,
            Accept: 'application/json'
          },
          body: triggerBody
        });
      };
      if (slPrice) await sendGatePriceOrder(slPrice, direction === 'LONG' ? 2 : 1);
      if (tpPrice) await sendGatePriceOrder(tpPrice, direction === 'LONG' ? 1 : 2);

      const okOrder = recordOrder({
        ...baseOrder,
        exchangeOrderId: String(ordRes.data.id),
        status: ordRes.data?.status === 'finished' ? 'FILLED' : 'SUBMITTED'
      });
      return { ok: true, order: okOrder, error: null };
    }

    throw new Error('Unsupported exchange.');
  } catch (err: any) {
    const failed = recordOrder({
      ...baseOrder,
      error: sanitizeExchangeError(err)
    });
    return { ok: false, order: failed, error: failed.error };
  }
}
