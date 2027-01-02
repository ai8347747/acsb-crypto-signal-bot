import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'auto-trading-config.json');

export type SupportedExchangeId = 'binance';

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
  }
];

const EXCHANGE_MAP = new Map<SupportedExchangeId, ExchangeMeta>(
  SUPPORTED_EXCHANGES.map((e) => [e.id, e])
);

export function isSupportedExchange(value: unknown): value is SupportedExchangeId {
  return typeof value === 'string' && value.toLowerCase() === 'binance';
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
  marginMode?: 'ISOLATED' | 'CROSS';
  positionSizeUsd: number;
  quantity: number;
  entryPrice: number;
  tpPrice: number | null;
  slPrice: number | null;
  exchangeOrderId: string | null;
  slOrderId?: string | null;
  tpOrderId?: string | null;
  slStatus?: 'LIVE' | 'FAILED' | 'NONE';
  tpStatus?: 'LIVE' | 'FAILED' | 'NONE';
  protectionWarning?: string | null;
  source?: 'MANUAL' | 'AUTO';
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
  signalLeverage?: number;
  source?: 'MANUAL' | 'AUTO';
}

export interface LiveBinancePosition {
  symbol: string;
  direction: 'LONG' | 'SHORT';
  positionAmt: number;
  entryPrice: number;
  markPrice: number;
  unrealizedPnlUsd: number;
  unrealizedRoiPct: number;
  leverage: number;
  isolatedMarginUsd: number;
  marginType: 'ISOLATED' | 'CROSS';
  liquidationPrice: number;
  slPrice: number | null;
  tpPrice: number | null;
}

export interface LiveBinanceAccountSummary {
  ok: boolean;
  exchange: 'binance';
  connected: boolean;
  hedgeMode: boolean;
  walletBalanceUsd: number;
  availableBalanceUsd: number;
  unrealizedPnlUsd: number;
  realizedPnlUsd: number;
  totalCommissionUsd: number;
  netRealizedPnlUsd: number;
  recentTradesCount: number;
  positions: LiveBinancePosition[];
  recentRealized: Array<{
    symbol: string;
    income: number;
    time: number;
    incomeType: string;
  }>;
  error: string | null;
  checkedAtMs: number;
}

const DEFAULT_CONFIG: PersistedAutoTradeConfig = {
  selectedExchange: 'binance',
  investPerTradeUsd: 1,
  defaultLeverage: 10,
  maxOpenPositions: 6,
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
const inFlightSymbols = new Set<string>();

// Live Binance Telegram event tracker (prevents duplicate alerts and seeds silently on boot)
interface TrackedBinancePosition {
  symbol: string;
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  positionAmt: number;
  leverage: number;
  isolatedMarginUsd: number;
  slPrice: number | null;
  tpPrice: number | null;
}
let binanceWatcherSeeded = false;
let binanceWatcherInFlight = false;
let lastSeenRealizedTimeMs = 0;
const seenBinancePositions = new Map<string, TrackedBinancePosition>();
const suppressedProtectionAlertKeys = new Map<string, number>();

function escapeTelegramHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function fmtAlertPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) return '—';
  if (val >= 1000) return `$${val.toFixed(2)}`;
  if (val >= 1) return `$${val.toFixed(4)}`;
  if (val >= 0.01) return `$${val.toFixed(5)}`;
  return `$${val.toFixed(7)}`;
}

function fmtSignedUsd(val: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  return `${safe >= 0 ? '+' : '-'}$${Math.abs(safe).toFixed(4)}`;
}

async function sendLiveTradingTelegramAlert(html: string): Promise<boolean> {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!token || !chatId || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) {
    return false;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: html,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        disable_notification: false
      }),
      signal: controller.signal
    });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return Boolean(data?.ok);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function markPositionKnownForTelegram(pos: TrackedBinancePosition): void {
  const key = `${pos.symbol}:${pos.direction}`;
  seenBinancePositions.set(key, pos);
  suppressedProtectionAlertKeys.set(key, Date.now());
}

function notifyLiveOrderFilled(order: ExecutedOrderRecord): void {
  const dirIcon = order.direction === 'LONG' ? '🟢' : '🔴';
  const slLabel =
    order.slPrice && order.slPrice > 0
      ? `${fmtAlertPrice(order.slPrice)} (${order.slStatus || 'LIVE'})`
      : 'NONE';
  const tpLabel =
    order.tpPrice && order.tpPrice > 0
      ? `${fmtAlertPrice(order.tpPrice)} (${order.tpStatus || 'LIVE'})`
      : 'NONE';
  const lines = [
    `${dirIcon} <b>LIVE ${escapeTelegramHtml(order.direction)} OPENED (EP)</b>`,
    `• <b>Pair:</b> ${escapeTelegramHtml(order.symbol)} (${escapeTelegramHtml(order.exchangeName)})`,
    `• <b>Mode:</b> ${escapeTelegramHtml(order.source || 'MANUAL')} · $${order.marginUsd.toFixed(2)} ${escapeTelegramHtml(order.marginMode || 'ISOLATED')} @ ${order.leverage}x (Size: $${order.positionSizeUsd.toFixed(2)})`,
    `• <b>EP (Entry):</b> ${fmtAlertPrice(order.entryPrice)} · <b>Qty:</b> ${order.quantity}`,
    `• <b>SL:</b> ${escapeTelegramHtml(slLabel)}`,
    `• <b>TP:</b> ${escapeTelegramHtml(tpLabel)}`
  ];
  if (order.exchangeOrderId) {
    lines.push(`• <b>Order ID:</b> <code>${escapeTelegramHtml(order.exchangeOrderId)}</code>`);
  }
  if (order.protectionWarning) {
    lines.push(`⚠️ <b>Warning:</b> ${escapeTelegramHtml(order.protectionWarning)}`);
  }
  if (order.exchange === 'binance') {
    markPositionKnownForTelegram({
      symbol: order.symbol,
      direction: order.direction,
      entryPrice: order.entryPrice,
      positionAmt: order.quantity,
      leverage: order.leverage,
      isolatedMarginUsd: order.marginUsd,
      slPrice: order.slStatus === 'LIVE' ? order.slPrice : null,
      tpPrice: order.tpStatus === 'LIVE' ? order.tpPrice : null
    });
  }
  void sendLiveTradingTelegramAlert(lines.join('\n')).catch(() => {});
}

interface BinanceSymbolMeta {
  symbol: string;
  status: string;
  stepSizeStr: string;
  stepSize: number;
  minQty: number;
  maxQty: number;
  tickSizeStr: string;
  tickSize: number;
  minNotional: number;
  quantityPrecision: number;
  pricePrecision: number;
}

let binanceExchangeInfoCache: { fetchedAtMs: number; map: Map<string, BinanceSymbolMeta> } | null = null;
let binanceTimeOffsetCache: { fetchedAtMs: number; offsetMs: number } | null = null;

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
        investPerTradeUsd:
          Number.isFinite(invest) && invest >= 0.1 && invest <= 100000
            ? Math.round(invest * 100) / 100
            : DEFAULT_CONFIG.investPerTradeUsd,
        defaultLeverage:
          Number.isFinite(lev) && lev >= 1 && lev <= 50 ? Math.round(lev) : DEFAULT_CONFIG.defaultLeverage,
        maxOpenPositions:
          Number.isFinite(maxOpen) && maxOpen >= 1 && maxOpen <= 10
            ? Math.round(maxOpen)
            : DEFAULT_CONFIG.maxOpenPositions,
        autoExecute: Boolean(raw.autoExecute),
        updatedAtMs: Number(raw.updatedAtMs) || Date.now(),
        orders: Array.isArray(raw.orders)
          ? raw.orders.filter((o) => o && String(o.exchange || '').toLowerCase() === 'binance').slice(0, 100)
          : []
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

export function updateAutoTradeConfig(
  patch: Partial<
    Pick<
      PersistedAutoTradeConfig,
      'selectedExchange' | 'investPerTradeUsd' | 'defaultLeverage' | 'maxOpenPositions' | 'autoExecute'
    >
  >
): PersistedAutoTradeConfig {
  const current = loadAutoTradeConfig();
  const nextExchange = isSupportedExchange(patch.selectedExchange)
    ? patch.selectedExchange
    : current.selectedExchange;
  const rawInvest =
    patch.investPerTradeUsd !== undefined ? Number(patch.investPerTradeUsd) : current.investPerTradeUsd;
  if (!Number.isFinite(rawInvest) || rawInvest < 0.1 || rawInvest > 100000) {
    throw new Error('Investment per trade must be between $0.10 and $100,000.');
  }
  const rawLev = patch.defaultLeverage !== undefined ? Number(patch.defaultLeverage) : current.defaultLeverage;
  if (!Number.isFinite(rawLev) || rawLev < 1 || rawLev > 50) {
    throw new Error('Leverage must be between 1x and 50x.');
  }
  const rawMax =
    patch.maxOpenPositions !== undefined ? Number(patch.maxOpenPositions) : current.maxOpenPositions;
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
  if (exchange !== 'binance') return null;
  const apiKey = (process.env.BINANCE_API_KEY || '').trim();
  const apiSecret = (process.env.BINANCE_API_SECRET || '').trim();
  if (!apiKey || !apiSecret) return null;
  const cached = envStatusCache.get(exchange);
  return {
    apiKey,
    apiSecret,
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

// Handles both trailing-zero decimal strings ("0.00100000" -> 3) and scientific notation ("1e-7" -> 7)
function decimalPlacesFromStep(step: number | string | undefined): number {
  if (step === undefined || step === null) return 0;
  const raw = String(step).trim();
  if (!raw) return 0;
  if (/e/i.test(raw)) {
    const [mantissa, expPart] = raw.toLowerCase().split('e');
    const exp = Number(expPart);
    const fracLen = (mantissa.split('.')[1] || '').replace(/0+$/, '').length;
    if (Number.isFinite(exp)) {
      return Math.max(0, fracLen - exp);
    }
  }
  const parts = raw.split('.');
  if (parts.length < 2) return 0;
  return parts[1].replace(/0+$/, '').length;
}

function floorToStep(value: number, step: number | string, maxDecimals?: number): number {
  const stepNum = Number(step);
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (!Number.isFinite(stepNum) || stepNum <= 0) {
    return Number(value.toFixed(maxDecimals ?? 6));
  }
  const stepDecimals = decimalPlacesFromStep(step);
  const decimals = maxDecimals !== undefined ? Math.min(stepDecimals, Math.max(0, maxDecimals)) : stepDecimals;
  // Scale to integer ticks to avoid floating-point drift on step sizes like 0.001 / 0.1
  const scale = Math.pow(10, Math.max(stepDecimals, 0));
  const stepInt = Math.max(1, Math.round(stepNum * scale));
  const valInt = Math.floor((value * scale + 1e-9) / stepInt) * stepInt;
  return Number((valInt / scale).toFixed(decimals));
}

function formatPriceForStep(value: number, tickSize?: number | string, maxDecimals?: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  const tickNum = tickSize !== undefined ? Number(tickSize) : 0;
  if (Number.isFinite(tickNum) && tickNum > 0) {
    const tickDecimals = decimalPlacesFromStep(tickSize);
    const decimals = maxDecimals !== undefined ? Math.min(tickDecimals, Math.max(0, maxDecimals)) : tickDecimals;
    const scale = Math.pow(10, tickDecimals);
    const tickInt = Math.max(1, Math.round(tickNum * scale));
    const roundedInt = Math.round((value * scale) / tickInt) * tickInt;
    return (roundedInt / scale).toFixed(decimals);
  }
  if (value >= 1000) return value.toFixed(2);
  if (value >= 1) return value.toFixed(4);
  if (value >= 0.01) return value.toFixed(5);
  return value.toFixed(7);
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 18000
): Promise<{ ok: boolean; status: number; data: any; text: string }> {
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
  return msg.slice(0, 240);
}

// ---------- Binance Time Sync & Cached Exchange Metadata ----------
async function getBinanceTimestamp(): Promise<number> {
  const now = Date.now();
  if (!binanceTimeOffsetCache || now - binanceTimeOffsetCache.fetchedAtMs > 30 * 60_000) {
    try {
      const r = await fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/time', {}, 5000);
      const serverTime = Number(r.data?.serverTime || 0);
      if (r.ok && Number.isFinite(serverTime) && serverTime > 0) {
        binanceTimeOffsetCache = { fetchedAtMs: Date.now(), offsetMs: serverTime - Date.now() };
      } else if (!binanceTimeOffsetCache) {
        // Avoid blocking every call with another 5s timeout if /time is momentarily slow
        binanceTimeOffsetCache = { fetchedAtMs: Date.now() - 25 * 60_000, offsetMs: 0 };
      }
    } catch {
      if (!binanceTimeOffsetCache) {
        binanceTimeOffsetCache = { fetchedAtMs: Date.now() - 25 * 60_000, offsetMs: 0 };
      }
    }
  }
  return Date.now() + (binanceTimeOffsetCache?.offsetMs ?? 0);
}

async function binanceSignedRequest(
  creds: { apiKey: string; apiSecret: string },
  pathWithQuery: string,
  extraQueryParams: Record<string, string | number | boolean> = {},
  method: 'GET' | 'POST' | 'DELETE' = 'GET',
  timeoutMs = 18000
): Promise<{ ok: boolean; status: number; data: any; text: string }> {
  const buildUrl = async () => {
    const ts = await getBinanceTimestamp();
    const parts: string[] = [];
    for (const [k, v] of Object.entries(extraQueryParams)) {
      if (v === undefined || v === null || v === '') continue;
      parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    }
    parts.push(`timestamp=${Math.round(ts)}`);
    parts.push('recvWindow=10000');
    const qs = parts.join('&');
    const sig = hmacSha256Hex(creds.apiSecret, qs);
    return `https://fapi.binance.com${pathWithQuery}?${qs}&signature=${sig}`;
  };

  let res: { ok: boolean; status: number; data: any; text: string };
  try {
    const url = await buildUrl();
    res = await fetchJsonWithTimeout(url, { method, headers: { 'X-MBX-APIKEY': creds.apiKey } }, timeoutMs);
  } catch (err: any) {
    // Only retry safe idempotent GET calls on transient connection timeouts (never duplicate POST orders)
    if (method === 'GET') {
      const retryUrl = await buildUrl();
      res = await fetchJsonWithTimeout(retryUrl, { method, headers: { 'X-MBX-APIKEY': creds.apiKey } }, timeoutMs);
    } else {
      throw err;
    }
  }
  // Retry once automatically if Binance reports minor clock skew (-1021)
  if (!res.ok && res.data?.code === -1021) {
    binanceTimeOffsetCache = null;
    const url = await buildUrl();
    res = await fetchJsonWithTimeout(url, { method, headers: { 'X-MBX-APIKEY': creds.apiKey } }, timeoutMs);
  }
  return res;
}

async function getBinanceSymbolMeta(symbol: string): Promise<BinanceSymbolMeta | null> {
  const now = Date.now();
  if (!binanceExchangeInfoCache || now - binanceExchangeInfoCache.fetchedAtMs > 10 * 60_000) {
    const infoRes = await fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/exchangeInfo', {}, 12000);
    if (infoRes.ok && Array.isArray(infoRes.data?.symbols)) {
      const map = new Map<string, BinanceSymbolMeta>();
      for (const s of infoRes.data.symbols) {
        if (!s?.symbol) continue;
        const lotFilter = s.filters?.find((f: any) => f.filterType === 'LOT_SIZE');
        const mktLotFilter = s.filters?.find((f: any) => f.filterType === 'MARKET_LOT_SIZE');
        const priceFilter = s.filters?.find((f: any) => f.filterType === 'PRICE_FILTER');
        const minNotionalFilter = s.filters?.find((f: any) => f.filterType === 'MIN_NOTIONAL');

        const lotStepStr = String(lotFilter?.stepSize || '0.001');
        const mktStepStr = String(mktLotFilter?.stepSize || lotStepStr);
        const lotStep = Number(lotStepStr) || 0.001;
        const mktStep = Number(mktStepStr) || lotStep;
        // For MARKET orders, satisfy the coarser of LOT_SIZE and MARKET_LOT_SIZE stepSize
        const useMktStep = mktStep >= lotStep;
        const effectiveStepStr = useMktStep ? mktStepStr : lotStepStr;
        const effectiveStep = useMktStep ? mktStep : lotStep;
        const minQty = Math.max(Number(lotFilter?.minQty || 0), Number(mktLotFilter?.minQty || 0));
        const maxQtyCandidates = [Number(lotFilter?.maxQty || 0), Number(mktLotFilter?.maxQty || 0)].filter(
          (n) => Number.isFinite(n) && n > 0
        );
        const maxQty = maxQtyCandidates.length > 0 ? Math.min(...maxQtyCandidates) : Number.MAX_SAFE_INTEGER;
        const tickSizeStr = String(priceFilter?.tickSize || '0');
        const tickSize = Number(tickSizeStr) || 0;
        const minNotional = Number(minNotionalFilter?.notional || 5);

        map.set(String(s.symbol).toUpperCase(), {
          symbol: String(s.symbol).toUpperCase(),
          status: String(s.status || ''),
          stepSizeStr: effectiveStepStr,
          stepSize: effectiveStep,
          minQty,
          maxQty,
          tickSizeStr,
          tickSize,
          minNotional: Number.isFinite(minNotional) && minNotional > 0 ? minNotional : 5,
          quantityPrecision: Number.isFinite(Number(s.quantityPrecision)) ? Number(s.quantityPrecision) : 6,
          pricePrecision: Number.isFinite(Number(s.pricePrecision)) ? Number(s.pricePrecision) : 6
        });
      }
      binanceExchangeInfoCache = { fetchedAtMs: now, map };
    } else if (!binanceExchangeInfoCache) {
      throw new Error(sanitizeExchangeError(infoRes.data?.msg || infoRes.text, infoRes.status));
    }
  }
  return binanceExchangeInfoCache?.map.get(symbol.toUpperCase()) || null;
}

// ---------- Public Price Helpers (Binance Only) ----------
async function fetchMarkPrice(_exchange: SupportedExchangeId, symbol: string): Promise<number> {
  const clean = safeSymbol(symbol);
  const tryUrls: Array<() => Promise<number>> = [
    async () => {
      const r = await fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${encodeURIComponent(clean)}`);
      return Number(r.data?.markPrice || 0);
    },
    async () => {
      const r = await fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/ticker/price?symbol=${encodeURIComponent(clean)}`);
      return Number(r.data?.price || 0);
    },
    async () => {
      const r = await fetchJsonWithTimeout(`https://data-api.binance.vision/api/v3/ticker/price?symbol=${encodeURIComponent(clean)}`);
      return Number(r.data?.price || 0);
    }
  ];

  for (const fn of tryUrls) {
    try {
      const px = await fn();
      if (Number.isFinite(px) && px > 0) return px;
    } catch {
      // Try next Binance endpoint
    }
  }
  throw new Error(`Unable to fetch live Binance price for ${clean}`);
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
      const res = await binanceSignedRequest({ apiKey, apiSecret }, '/fapi/v2/balance', {}, 'GET');
      if (!res.ok) {
        return { ok: false, availableBalanceUsd: null, error: sanitizeExchangeError(res.data?.msg || res.text, res.status) };
      }
      const usdt = Array.isArray(res.data) ? res.data.find((b: any) => b.asset === 'USDT') : null;
      const bal = usdt ? Number(usdt.availableBalance ?? usdt.balance ?? 0) : 0;
      return { ok: true, availableBalanceUsd: Number.isFinite(bal) ? Number(bal.toFixed(2)) : 0, error: null };
    }

    return { ok: false, availableBalanceUsd: null, error: 'Only Binance Futures is supported.' };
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

// ---------- Live Binance Account, Open Positions & Realized PnL ----------
// ---------- Binance Conditional / Algo Order Helpers (SL & TP Migration) ----------
interface NormalizedConditionalOrder {
  id: string;
  isAlgo: boolean;
  symbol: string;
  positionSide: string;
  orderType: string;
  triggerPrice: number;
}

async function fetchBinanceOpenConditionalOrders(
  creds: { apiKey: string; apiSecret: string },
  symbol?: string
): Promise<NormalizedConditionalOrder[]> {
  const params: Record<string, string | number | boolean> = symbol ? { symbol } : {};
  const [ordRes, algoRes] = await Promise.all([
    binanceSignedRequest(creds, '/fapi/v1/openOrders', params).catch(() => null),
    binanceSignedRequest(creds, '/fapi/v1/openAlgoOrders', params).catch(() => null)
  ]);

  const out: NormalizedConditionalOrder[] = [];
  if (ordRes?.ok && Array.isArray(ordRes.data)) {
    for (const o of ordRes.data) {
      const ot = String(o.type || o.origType || '').toUpperCase();
      const oid = String(o.orderId || '');
      if (!oid) continue;
      out.push({
        id: oid,
        isAlgo: false,
        symbol: String(o.symbol || '').toUpperCase(),
        positionSide: String(o.positionSide || 'BOTH').toUpperCase(),
        orderType: ot,
        triggerPrice: Number(o.stopPrice || o.triggerPrice || 0)
      });
    }
  }
  const algoRows = algoRes?.ok
    ? Array.isArray(algoRes.data)
      ? algoRes.data
      : Array.isArray(algoRes.data?.orders)
      ? algoRes.data.orders
      : []
    : [];
  for (const a of algoRows) {
    const ot = String(a.orderType || a.type || '').toUpperCase();
    const aid = String(a.algoId || a.orderId || '');
    if (!aid) continue;
    out.push({
      id: aid,
      isAlgo: true,
      symbol: String(a.symbol || '').toUpperCase(),
      positionSide: String(a.positionSide || 'BOTH').toUpperCase(),
      orderType: ot,
      triggerPrice: Number(a.triggerPrice || a.stopPrice || 0)
    });
  }
  return out;
}

async function placeBinanceConditionalOrder(
  creds: { apiKey: string; apiSecret: string },
  params: {
    symbol: string;
    side: 'BUY' | 'SELL';
    positionSide?: 'LONG' | 'SHORT';
    type: 'STOP_MARKET' | 'TAKE_PROFIT_MARKET';
    triggerPriceStr: string;
  }
): Promise<{ ok: boolean; orderId: string | null; isAlgo: boolean; error: string | null }> {
  const algoParams: Record<string, string | number | boolean> = {
    algoType: 'CONDITIONAL',
    symbol: params.symbol,
    side: params.side,
    type: params.type,
    triggerPrice: params.triggerPriceStr,
    closePosition: 'true',
    workingType: 'MARK_PRICE',
    priceProtect: 'true'
  };
  if (params.positionSide) algoParams.positionSide = params.positionSide;

  const algoRes = await binanceSignedRequest(creds, '/fapi/v1/algoOrder', algoParams, 'POST');
  if (algoRes.ok && (algoRes.data?.algoId || algoRes.data?.orderId)) {
    return {
      ok: true,
      orderId: String(algoRes.data.algoId || algoRes.data.orderId),
      isAlgo: true,
      error: null
    };
  }
  // Fallback to legacy /fapi/v1/order ONLY if Binance returns 404 (older endpoint environment)
  if (algoRes.status === 404) {
    const legacyParams: Record<string, string | number | boolean> = {
      symbol: params.symbol,
      side: params.side,
      type: params.type,
      stopPrice: params.triggerPriceStr,
      closePosition: 'true',
      workingType: 'MARK_PRICE',
      priceProtect: 'true'
    };
    if (params.positionSide) legacyParams.positionSide = params.positionSide;
    const legRes = await binanceSignedRequest(creds, '/fapi/v1/order', legacyParams, 'POST');
    if (legRes.ok && legRes.data?.orderId) {
      return { ok: true, orderId: String(legRes.data.orderId), isAlgo: false, error: null };
    }
    return {
      ok: false,
      orderId: null,
      isAlgo: false,
      error: sanitizeExchangeError(legRes.data?.msg || legRes.text, legRes.status)
    };
  }
  return {
    ok: false,
    orderId: null,
    isAlgo: true,
    error: sanitizeExchangeError(algoRes.data?.msg || algoRes.text, algoRes.status)
  };
}

async function cancelBinanceConditionalOrder(
  creds: { apiKey: string; apiSecret: string },
  order: NormalizedConditionalOrder
): Promise<void> {
  if (order.isAlgo) {
    await binanceSignedRequest(creds, '/fapi/v1/algoOrder', { algoId: order.id }, 'DELETE').catch(() => null);
  } else {
    await binanceSignedRequest(creds, '/fapi/v1/order', { symbol: order.symbol, orderId: order.id }, 'DELETE').catch(() => null);
  }
}

export async function fetchLiveBinanceAccountSummary(): Promise<LiveBinanceAccountSummary> {
  const checkedAtMs = Date.now();
  const empty: LiveBinanceAccountSummary = {
    ok: false,
    exchange: 'binance',
    connected: false,
    hedgeMode: false,
    walletBalanceUsd: 0,
    availableBalanceUsd: 0,
    unrealizedPnlUsd: 0,
    realizedPnlUsd: 0,
    totalCommissionUsd: 0,
    netRealizedPnlUsd: 0,
    recentTradesCount: 0,
    positions: [],
    recentRealized: [],
    error: null,
    checkedAtMs
  };

  const creds = getEffectiveCredentials('binance');
  if (!creds) {
    return { ...empty, error: 'Binance Futures API key is not connected.' };
  }

  try {
    const [balRes, posRes, dualRes, openConditionalOrders, incRes] = await Promise.all([
      binanceSignedRequest(creds, '/fapi/v2/balance'),
      binanceSignedRequest(creds, '/fapi/v2/positionRisk'),
      binanceSignedRequest(creds, '/fapi/v1/positionSide/dual'),
      fetchBinanceOpenConditionalOrders(creds),
      binanceSignedRequest(creds, '/fapi/v1/income', { limit: 100 })
    ]);

    if (!balRes.ok) {
      return {
        ...empty,
        connected: true,
        error: sanitizeExchangeError(balRes.data?.msg || balRes.text, balRes.status)
      };
    }

    const usdt = Array.isArray(balRes.data) ? balRes.data.find((b: any) => b.asset === 'USDT') : null;
    const walletBalanceUsd = Number(usdt?.balance ?? 0);
    const availableBalanceUsd = Number(usdt?.availableBalance ?? 0);
    const unrealizedPnlUsd = Number(usdt?.crossUnPnl ?? 0);
    const hedgeMode = Boolean(dualRes.ok && dualRes.data?.dualSidePosition === true);

    // Update cached balance
    if (creds.source === 'session') {
      sessionCredentials.set('binance', {
        ...creds,
        lastBalanceUsd: Number(availableBalanceUsd.toFixed(2)),
        lastCheckedAtMs: checkedAtMs,
        lastError: null
      });
    } else {
      envStatusCache.set('binance', {
        lastBalanceUsd: Number(availableBalanceUsd.toFixed(2)),
        lastCheckedAtMs: checkedAtMs,
        lastError: null
      });
    }

    const positions: LiveBinancePosition[] = [];
    let totalUnrealized = 0;

    if (Array.isArray(posRes.data)) {
      for (const p of posRes.data) {
        const amt = Number(p.positionAmt || 0);
        if (!Number.isFinite(amt) || Math.abs(amt) <= 0) continue;
        const symbol = String(p.symbol || '').toUpperCase();
        const direction: 'LONG' | 'SHORT' = amt > 0 ? 'LONG' : 'SHORT';
        const entryPrice = Number(p.entryPrice || 0);
        const markPrice = Number(p.markPrice || entryPrice);
        const unPnl = Number(p.unRealizedProfit || 0);
        const lev = Math.max(1, Number(p.leverage || 1));
        const isoMargin = Number(p.isolatedWallet || 0);
        const notional = Math.abs(amt * entryPrice);
        const marginBase = isoMargin > 0 ? isoMargin : notional / lev;
        const roiPct = marginBase > 0 ? (unPnl / marginBase) * 100 : 0;
        totalUnrealized += unPnl;

        const symOrders = openConditionalOrders.filter(
          (o) =>
            o.symbol === symbol &&
            (!hedgeMode || o.positionSide === direction)
        );
        const slOrd = symOrders.find(
          (o) => o.orderType.includes('STOP') && !o.orderType.includes('TAKE_PROFIT')
        );
        const tpOrd = symOrders.find((o) => o.orderType.includes('TAKE_PROFIT'));

        positions.push({
          symbol,
          direction,
          positionAmt: Math.abs(amt),
          entryPrice,
          markPrice,
          unrealizedPnlUsd: Number(unPnl.toFixed(4)),
          unrealizedRoiPct: Number(roiPct.toFixed(2)),
          leverage: lev,
          isolatedMarginUsd: Number(marginBase.toFixed(2)),
          marginType: String(p.marginType || '').toLowerCase() === 'isolated' ? 'ISOLATED' : 'CROSS',
          liquidationPrice: Number(p.liquidationPrice || 0),
          slPrice: slOrd && slOrd.triggerPrice > 0 ? slOrd.triggerPrice : null,
          tpPrice: tpOrd && tpOrd.triggerPrice > 0 ? tpOrd.triggerPrice : null
        });
      }
    }

    let realizedPnlUsd = 0;
    let totalCommissionUsd = 0;
    let recentTradesCount = 0;
    const recentRealized: LiveBinanceAccountSummary['recentRealized'] = [];
    if (Array.isArray(incRes.data)) {
      for (const row of incRes.data) {
        const type = String(row.incomeType || '').toUpperCase();
        const inc = Number(row.income || 0);
        if (!Number.isFinite(inc)) continue;
        if (type === 'REALIZED_PNL') {
          realizedPnlUsd += inc;
          recentTradesCount += 1;
          recentRealized.push({
            symbol: String(row.symbol || ''),
            income: Number(inc.toFixed(4)),
            time: Number(row.time || 0),
            incomeType: type
          });
        } else if (type === 'COMMISSION') {
          totalCommissionUsd += inc;
        }
      }
      recentRealized.sort((a, b) => b.time - a.time);
    }

    return {
      ok: true,
      exchange: 'binance',
      connected: true,
      hedgeMode,
      walletBalanceUsd: Number(walletBalanceUsd.toFixed(4)),
      availableBalanceUsd: Number(availableBalanceUsd.toFixed(4)),
      unrealizedPnlUsd: Number((positions.length > 0 ? totalUnrealized : unrealizedPnlUsd).toFixed(4)),
      realizedPnlUsd: Number(realizedPnlUsd.toFixed(4)),
      totalCommissionUsd: Number(totalCommissionUsd.toFixed(4)),
      netRealizedPnlUsd: Number((realizedPnlUsd + totalCommissionUsd).toFixed(4)),
      recentTradesCount,
      positions,
      recentRealized: recentRealized.slice(0, 20),
      error: null,
      checkedAtMs
    };
  } catch (err: any) {
    return {
      ...empty,
      connected: true,
      error: sanitizeExchangeError(err)
    };
  }
}

export async function closeLiveBinancePosition(
  rawSymbol: string,
  preferredDirection?: 'LONG' | 'SHORT'
): Promise<{ ok: boolean; orderId: string | null; closedQty: number; error: string | null }> {
  const symbol = safeSymbol(rawSymbol);
  const creds = getEffectiveCredentials('binance');
  if (!creds) return { ok: false, orderId: null, closedQty: 0, error: 'Binance Futures API key is not connected.' };

  try {
    const [posRes, dualRes] = await Promise.all([
      binanceSignedRequest(creds, '/fapi/v2/positionRisk', { symbol }),
      binanceSignedRequest(creds, '/fapi/v1/positionSide/dual')
    ]);
    if (!posRes.ok || !Array.isArray(posRes.data)) {
      return { ok: false, orderId: null, closedQty: 0, error: sanitizeExchangeError(posRes.data?.msg || posRes.text, posRes.status) };
    }
    const isHedgeMode = Boolean(dualRes.ok && dualRes.data?.dualSidePosition === true);
    const active = posRes.data.find((p: any) => {
      const amt = Number(p.positionAmt || 0);
      if (!amt) return false;
      if (!preferredDirection) return true;
      return (amt > 0 ? 'LONG' : 'SHORT') === preferredDirection;
    });
    if (!active) {
      return { ok: false, orderId: null, closedQty: 0, error: `No open position found for ${symbol}.` };
    }

    const amt = Number(active.positionAmt);
    const direction: 'LONG' | 'SHORT' = amt > 0 ? 'LONG' : 'SHORT';
    const closeSide = direction === 'LONG' ? 'SELL' : 'BUY';
    const qty = Math.abs(amt);

    // Place market close first so position exits immediately even if order cancel has latency
    const params: Record<string, string | number | boolean> = {
      symbol,
      side: closeSide,
      type: 'MARKET',
      quantity: qty
    };
    if (isHedgeMode) {
      params.positionSide = direction;
    } else {
      params.reduceOnly = 'true';
    }
    const closeRes = await binanceSignedRequest(creds, '/fapi/v1/order', params, 'POST');
    if (!closeRes.ok || !closeRes.data?.orderId) {
      return { ok: false, orderId: null, closedQty: 0, error: sanitizeExchangeError(closeRes.data?.msg || closeRes.text, closeRes.status) };
    }

    // Best-effort cleanup of remaining standard & algo SL/TP orders on the symbol
    await Promise.all([
      binanceSignedRequest(creds, '/fapi/v1/allOpenOrders', { symbol }, 'DELETE').catch(() => null),
      binanceSignedRequest(creds, '/fapi/v1/algoOpenOrders', { symbol }, 'DELETE').catch(() => null)
    ]);
    await refreshConnectedBalances().catch(() => null);

    void sendLiveTradingTelegramAlert(
      [
        `✅ <b>LIVE POSITION CLOSED (BINANCE)</b>`,
        `• <b>Pair:</b> ${escapeTelegramHtml(symbol)} (${escapeTelegramHtml(direction)})`,
        `• <b>Closed Qty:</b> ${qty}`,
        `• <b>Order ID:</b> <code>${escapeTelegramHtml(closeRes.data.orderId)}</code>`,
        `<i>Realized PnL summary will follow once settled.</i>`
      ].join('\n')
    ).catch(() => {});

    return { ok: true, orderId: String(closeRes.data.orderId), closedQty: qty, error: null };
  } catch (err: any) {
    return { ok: false, orderId: null, closedQty: 0, error: sanitizeExchangeError(err) };
  }
}

export async function protectLiveBinancePosition(
  rawSymbol: string,
  preferredDirection?: 'LONG' | 'SHORT',
  opts?: { slRoiPct?: number; tpRoiPct?: number }
): Promise<{
  ok: boolean;
  symbol: string;
  direction: 'LONG' | 'SHORT' | null;
  slPrice: number | null;
  tpPrice: number | null;
  slOrderId: string | null;
  tpOrderId: string | null;
  warnings: string[];
  error: string | null;
}> {
  const symbol = safeSymbol(rawSymbol);
  const creds = getEffectiveCredentials('binance');
  if (!creds) {
    return { ok: false, symbol, direction: null, slPrice: null, tpPrice: null, slOrderId: null, tpOrderId: null, warnings: [], error: 'Binance Futures API key is not connected.' };
  }

  try {
    const [posRes, dualRes, openOrders, symMeta] = await Promise.all([
      binanceSignedRequest(creds, '/fapi/v2/positionRisk', { symbol }),
      binanceSignedRequest(creds, '/fapi/v1/positionSide/dual'),
      fetchBinanceOpenConditionalOrders(creds, symbol),
      getBinanceSymbolMeta(symbol)
    ]);
    if (!posRes.ok || !Array.isArray(posRes.data) || !symMeta) {
      return { ok: false, symbol, direction: null, slPrice: null, tpPrice: null, slOrderId: null, tpOrderId: null, warnings: [], error: sanitizeExchangeError(posRes.data?.msg || posRes.text, posRes.status) };
    }

    const isHedgeMode = Boolean(dualRes.ok && dualRes.data?.dualSidePosition === true);
    const active = posRes.data.find((p: any) => {
      const amt = Number(p.positionAmt || 0);
      if (!amt) return false;
      if (!preferredDirection) return true;
      return (amt > 0 ? 'LONG' : 'SHORT') === preferredDirection;
    });
    if (!active) {
      return { ok: false, symbol, direction: null, slPrice: null, tpPrice: null, slOrderId: null, tpOrderId: null, warnings: [], error: `No open Binance Futures position found for ${symbol}.` };
    }

    const amt = Number(active.positionAmt);
    const direction: 'LONG' | 'SHORT' = amt > 0 ? 'LONG' : 'SHORT';
    const isLong = direction === 'LONG';
    const closeSide: 'BUY' | 'SELL' = isLong ? 'SELL' : 'BUY';
    const entryPrice = Number(active.entryPrice || 0);
    const markPrice = Number(active.markPrice || entryPrice);
    const lev = Math.max(1, Number(active.leverage || 10));
    const slRoiPct = Math.max(1, Math.min(90, Number(opts?.slRoiPct ?? 25)));
    const tpRoiPct = Math.max(1, Math.min(200, Number(opts?.tpRoiPct ?? 12)));
    const feePct = 0.001; // ~0.10% round-trip taker fee cushion

    const slMove = Math.max(0.002, slRoiPct / 100 / lev - feePct);
    const tpMove = Math.max(0.002, tpRoiPct / 100 / lev + feePct);
    const targetSl = isLong ? entryPrice * (1 - slMove) : entryPrice * (1 + slMove);
    const targetTp = isLong ? entryPrice * (1 + tpMove) : entryPrice * (1 - tpMove);

    const existingSideOrders = openOrders.filter((o) => !isHedgeMode || o.positionSide === direction);
    const hasSl = existingSideOrders.some((o) => o.orderType.includes('STOP') && !o.orderType.includes('TAKE_PROFIT'));
    const hasTp = existingSideOrders.some((o) => o.orderType.includes('TAKE_PROFIT'));

    const warnings: string[] = [];
    let slOrderId: string | null = null;
    let tpOrderId: string | null = null;
    let placedSl: number | null = null;
    let placedTp: number | null = null;

    if (!hasSl) {
      const validSl = isLong ? targetSl < markPrice : targetSl > markPrice;
      if (!validSl) {
        warnings.push(`Calculated SL ($${formatPriceForStep(targetSl, symMeta.tickSizeStr, symMeta.pricePrecision)}) is already crossed by mark price ($${markPrice}).`);
      } else {
        const slStr = formatPriceForStep(targetSl, symMeta.tickSizeStr, symMeta.pricePrecision);
        const r = await placeBinanceConditionalOrder(creds, {
          symbol,
          side: closeSide,
          positionSide: isHedgeMode ? direction : undefined,
          type: 'STOP_MARKET',
          triggerPriceStr: slStr
        });
        if (r.ok) {
          slOrderId = r.orderId;
          placedSl = Number(slStr);
        } else {
          warnings.push(`SL rejected: ${r.error}`);
        }
      }
    }

    if (!hasTp) {
      const validTp = isLong ? targetTp > markPrice : targetTp < markPrice;
      if (!validTp) {
        warnings.push(`Calculated TP ($${formatPriceForStep(targetTp, symMeta.tickSizeStr, symMeta.pricePrecision)}) is already crossed by mark price ($${markPrice}).`);
      } else {
        const tpStr = formatPriceForStep(targetTp, symMeta.tickSizeStr, symMeta.pricePrecision);
        const r = await placeBinanceConditionalOrder(creds, {
          symbol,
          side: closeSide,
          positionSide: isHedgeMode ? direction : undefined,
          type: 'TAKE_PROFIT_MARKET',
          triggerPriceStr: tpStr
        });
        if (r.ok) {
          tpOrderId = r.orderId;
          placedTp = Number(tpStr);
        } else {
          warnings.push(`TP rejected: ${r.error}`);
        }
      }
    }

    const ok = (hasSl || Boolean(slOrderId)) && (hasTp || Boolean(tpOrderId));
    if (slOrderId || tpOrderId) {
      const key = `${symbol}:${direction}`;
      suppressedProtectionAlertKeys.set(key, Date.now());
      const prev = seenBinancePositions.get(key);
      if (prev) {
        seenBinancePositions.set(key, {
          ...prev,
          slPrice: placedSl ?? prev.slPrice,
          tpPrice: placedTp ?? prev.tpPrice
        });
      }
      const lines = [
        `🛡️ <b>LIVE SL / TP ATTACHED (BINANCE)</b>`,
        `• <b>Pair:</b> ${escapeTelegramHtml(symbol)} (${escapeTelegramHtml(direction)})`,
        `• <b>EP:</b> ${fmtAlertPrice(entryPrice)}`,
        `• <b>SL:</b> ${placedSl ? `${fmtAlertPrice(placedSl)} (LIVE)` : hasSl ? 'Already LIVE' : 'Not set'}`,
        `• <b>TP:</b> ${placedTp ? `${fmtAlertPrice(placedTp)} (LIVE)` : hasTp ? 'Already LIVE' : 'Not set'}`
      ];
      if (warnings.length > 0) {
        lines.push(`⚠️ <b>Note:</b> ${escapeTelegramHtml(warnings.join(' | '))}`);
      }
      void sendLiveTradingTelegramAlert(lines.join('\n')).catch(() => {});
    }
    return {
      ok,
      symbol,
      direction,
      slPrice: placedSl,
      tpPrice: placedTp,
      slOrderId,
      tpOrderId,
      warnings,
      error: ok ? null : warnings.join(' | ') || 'Could not attach SL/TP.'
    };
  } catch (err: any) {
    return { ok: false, symbol, direction: null, slPrice: null, tpPrice: null, slOrderId: null, tpOrderId: null, warnings: [], error: sanitizeExchangeError(err) };
  }
}

export async function syncBreakevenStopOnBinance(
  symbolRaw: string,
  direction: 'LONG' | 'SHORT',
  newStopPrice: number
): Promise<{ ok: boolean; slOrderId: string | null; error: string | null }> {
  const cfg = loadAutoTradeConfig();
  if (!cfg.autoExecute || cfg.selectedExchange !== 'binance') {
    return { ok: false, slOrderId: null, error: null };
  }
  const creds = getEffectiveCredentials('binance');
  if (!creds || !Number.isFinite(newStopPrice) || newStopPrice <= 0) {
    return { ok: false, slOrderId: null, error: null };
  }
  const symbol = safeSymbol(symbolRaw);
  try {
    const [posRes, dualRes, existingOrders, symMeta] = await Promise.all([
      binanceSignedRequest(creds, '/fapi/v2/positionRisk', { symbol }),
      binanceSignedRequest(creds, '/fapi/v1/positionSide/dual'),
      fetchBinanceOpenConditionalOrders(creds, symbol),
      getBinanceSymbolMeta(symbol)
    ]);
    const isHedgeMode = Boolean(dualRes.ok && dualRes.data?.dualSidePosition === true);
    const hasOpenPos = Array.isArray(posRes.data) && posRes.data.some((p: any) => {
      const amt = Number(p.positionAmt || 0);
      return amt !== 0 && (amt > 0 ? 'LONG' : 'SHORT') === direction;
    });
    if (!hasOpenPos || !symMeta) return { ok: false, slOrderId: null, error: null };

    const markPx = await fetchMarkPrice('binance', symbol).catch(() => 0);
    if (markPx > 0) {
      if ((direction === 'LONG' && newStopPrice >= markPx) || (direction === 'SHORT' && newStopPrice <= markPx)) {
        return { ok: false, slOrderId: null, error: 'Breakeven stop price already crossed mark price.' };
      }
    }

    const closeSide: 'BUY' | 'SELL' = direction === 'LONG' ? 'SELL' : 'BUY';
    const stopPriceStr = formatPriceForStep(newStopPrice, symMeta.tickSizeStr, symMeta.pricePrecision);

    // Place new breakeven STOP_MARKET FIRST via Algo Order API so position is never left unprotected
    const newSl = await placeBinanceConditionalOrder(creds, {
      symbol,
      side: closeSide,
      positionSide: isHedgeMode ? direction : undefined,
      type: 'STOP_MARKET',
      triggerPriceStr: stopPriceStr
    });
    if (!newSl.ok || !newSl.orderId) {
      return { ok: false, slOrderId: null, error: newSl.error };
    }

    // Cancel old STOP_MARKET orders (both standard and algo) on this symbol/side
    for (const o of existingOrders) {
      const isStop = o.orderType.includes('STOP') && !o.orderType.includes('TAKE_PROFIT');
      const sideMatch = !isHedgeMode || o.positionSide === direction;
      if (isStop && sideMatch && o.id !== newSl.orderId) {
        await cancelBinanceConditionalOrder(creds, o);
      }
    }
    const key = `${symbol}:${direction}`;
    suppressedProtectionAlertKeys.set(key, Date.now());
    const prev = seenBinancePositions.get(key);
    if (prev) {
      seenBinancePositions.set(key, { ...prev, slPrice: Number(stopPriceStr) });
    }
    void sendLiveTradingTelegramAlert(
      [
        `🛡️ <b>LIVE BE MOVED (BINANCE)</b>`,
        `• <b>Pair:</b> ${escapeTelegramHtml(symbol)} (${escapeTelegramHtml(direction)})`,
        `• <b>New Stop (BE):</b> ${fmtAlertPrice(Number(stopPriceStr))}`,
        `• <b>Algo Order ID:</b> <code>${escapeTelegramHtml(newSl.orderId)}</code>`
      ].join('\n')
    ).catch(() => {});
    return { ok: true, slOrderId: newSl.orderId, error: null };
  } catch (err: any) {
    return { ok: false, slOrderId: null, error: sanitizeExchangeError(err) };
  }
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

export async function executeLiveFuturesOrder(
  req: ExecuteTradeRequest
): Promise<{ ok: boolean; order: ExecutedOrderRecord; error: string | null }> {
  if (!isSupportedExchange(req.exchange)) {
    throw new Error('Unsupported exchange.');
  }
  const symbol = safeSymbol(req.symbol);
  const direction: 'LONG' | 'SHORT' = req.direction === 'SHORT' ? 'SHORT' : 'LONG';
  const marginUsd = Number(req.marginUsd);
  const leverage = Math.round(Number(req.leverage));
  const orderSource: 'MANUAL' | 'AUTO' = req.source === 'AUTO' ? 'AUTO' : 'MANUAL';

  if (!Number.isFinite(marginUsd) || marginUsd < 0.1 || marginUsd > 100000) {
    throw new Error('Margin per trade must be between $0.10 and $100,000.');
  }
  if (!Number.isFinite(leverage) || leverage < 1 || leverage > 50) {
    throw new Error('Leverage must be between 1x and 50x.');
  }

  const meta = EXCHANGE_MAP.get(req.exchange)!;
  const creds = getEffectiveCredentials(req.exchange);
  const positionSizeUsd = Number((marginUsd * leverage).toFixed(2));
  const tpPrice =
    req.tpPrice && Number.isFinite(Number(req.tpPrice)) && Number(req.tpPrice) > 0 ? Number(req.tpPrice) : null;
  const slPrice =
    req.slPrice && Number.isFinite(Number(req.slPrice)) && Number(req.slPrice) > 0 ? Number(req.slPrice) : null;

  const baseOrder: ExecutedOrderRecord = {
    id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    signalId: req.signalId || null,
    symbol,
    direction,
    exchange: req.exchange,
    exchangeName: meta.name,
    marginUsd: Number(marginUsd.toFixed(2)),
    leverage,
    marginMode: 'ISOLATED',
    positionSizeUsd,
    quantity: 0,
    entryPrice: req.entryPrice && Number(req.entryPrice) > 0 ? Number(req.entryPrice) : 0,
    tpPrice,
    slPrice,
    exchangeOrderId: null,
    slOrderId: null,
    tpOrderId: null,
    slStatus: slPrice ? 'FAILED' : 'NONE',
    tpStatus: tpPrice ? 'FAILED' : 'NONE',
    protectionWarning: null,
    source: orderSource,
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

  // Duplicate-signal protection so retries or double-taps cannot open two trades on the same signal
  const cfg = loadAutoTradeConfig();
  if (req.signalId) {
    const alreadyExecuted = cfg.orders.some(
      (o) => o.signalId === req.signalId && o.status !== 'FAILED'
    );
    if (alreadyExecuted) {
      const failed = recordOrder({
        ...baseOrder,
        error: `Signal ${req.signalId} was already executed on an exchange.`
      });
      return { ok: false, order: failed, error: failed.error };
    }
  }

  const lockKey = `${req.exchange}:${symbol}`;
  if (inFlightSymbols.has(lockKey)) {
    const failed = recordOrder({
      ...baseOrder,
      error: `An order for ${symbol} is already being submitted.`
    });
    return { ok: false, order: failed, error: failed.error };
  }

  inFlightSymbols.add(lockKey);
  try {
    const livePrice = await fetchMarkPrice(req.exchange, symbol);
    const refPrice = livePrice > 0 ? livePrice : baseOrder.entryPrice;
    if (!refPrice || refPrice <= 0) {
      throw new Error(`Could not resolve live market price for ${symbol}`);
    }
    baseOrder.entryPrice = refPrice;
    const rawQty = positionSizeUsd / refPrice;

    if (req.exchange === 'binance') {
      const symInfo = await getBinanceSymbolMeta(symbol);
      if (!symInfo) {
        throw new Error(`${symbol} is not listed on Binance USD-M Futures.`);
      }
      if (symInfo.status !== 'TRADING') {
        throw new Error(`${symbol} is currently ${symInfo.status || 'unavailable'} on Binance Futures.`);
      }

      if (positionSizeUsd < symInfo.minNotional) {
        const minMarginAtLev = Math.ceil((symInfo.minNotional / leverage) * 100) / 100;
        const suggestedLev = Math.min(50, Math.ceil(symInfo.minNotional / Math.max(0.1, marginUsd)));
        throw new Error(
          `Binance requires at least $${symInfo.minNotional} order size on ${symbol} (yours: $${positionSizeUsd.toFixed(2)}). Use at least $${minMarginAtLev.toFixed(2)} margin at ${leverage}x or ${suggestedLev}x leverage.`
        );
      }

      const qty = floorToStep(rawQty, symInfo.stepSizeStr, symInfo.quantityPrecision);
      if (qty <= 0 || qty < symInfo.minQty) {
        throw new Error(
          `Order size ($${positionSizeUsd.toFixed(2)}) is below ${symbol} minimum lot size (${symInfo.minQty}).`
        );
      }
      if (qty > symInfo.maxQty) {
        throw new Error(`Quantity (${qty}) exceeds ${symbol} maximum order size (${symInfo.maxQty}).`);
      }

      const effectiveNotional = qty * refPrice;
      if (effectiveNotional < symInfo.minNotional) {
        const minMarginAtLev = Math.ceil(((symInfo.minNotional * 1.02) / leverage) * 100) / 100;
        const suggestedLev = Math.min(50, Math.ceil((symInfo.minNotional * 1.02) / Math.max(0.1, marginUsd)));
        throw new Error(
          `After lot rounding, ${symbol} order size is $${effectiveNotional.toFixed(2)} (below Binance's $${symInfo.minNotional} minimum). Use at least ${suggestedLev}x leverage at $${marginUsd.toFixed(2)} or $${minMarginAtLev.toFixed(2)} margin at ${leverage}x.`
        );
      }
      baseOrder.quantity = qty;

      // Check real Binance balance, open positions, maxOpenPositions, and Hedge Mode in parallel
      const [balRes, posRes, dualRes] = await Promise.all([
        binanceSignedRequest(creds, '/fapi/v2/balance'),
        binanceSignedRequest(creds, '/fapi/v2/positionRisk'),
        binanceSignedRequest(creds, '/fapi/v1/positionSide/dual')
      ]);

      if (!balRes.ok) {
        throw new Error(sanitizeExchangeError(balRes.data?.msg || balRes.text, balRes.status));
      }
      const usdtRow = Array.isArray(balRes.data) ? balRes.data.find((b: any) => b.asset === 'USDT') : null;
      const availBal = Number(usdtRow?.availableBalance ?? usdtRow?.balance ?? 0);
      const requiredMarginWithFee = marginUsd * 1.01;
      if (availBal < requiredMarginWithFee) {
        throw new Error(
          `Insufficient Binance Futures USDT balance ($${availBal.toFixed(2)} available; need ~$${requiredMarginWithFee.toFixed(2)} for $${marginUsd.toFixed(2)} margin + fees).`
        );
      }

      if (Array.isArray(posRes.data)) {
        const openPositions = posRes.data.filter((p: any) => Math.abs(Number(p.positionAmt || 0)) > 0);
        const alreadyOpenOnSymbol = openPositions.some(
          (p: any) => String(p.symbol || '').toUpperCase() === symbol
        );
        if (alreadyOpenOnSymbol) {
          throw new Error(`You already have an open Binance Futures position on ${symbol}.`);
        }
        if (openPositions.length >= cfg.maxOpenPositions) {
          throw new Error(
            `Max open positions limit reached (${openPositions.length}/${cfg.maxOpenPositions}).`
          );
        }
      }

      if (!dualRes.ok && dualRes.data?.msg) {
        throw new Error(sanitizeExchangeError(dualRes.data.msg, dualRes.status));
      }
      const isHedgeMode = Boolean(dualRes.ok && dualRes.data?.dualSidePosition === true);
      const posSideParam: Record<string, string | number | boolean> = isHedgeMode
        ? { positionSide: direction }
        : {};

      // Enforce ISOLATED margin so a stop-loss / liquidation is strictly capped to this trade's allocated margin (e.g. $1)
      const isoRes = await binanceSignedRequest(
        creds,
        '/fapi/v1/marginType',
        { symbol, marginType: 'ISOLATED' },
        'POST'
      );
      if (!isoRes.ok && isoRes.data?.code !== -4046) {
        throw new Error(
          `Could not switch ${symbol} to ISOLATED margin: ${sanitizeExchangeError(isoRes.data?.msg || isoRes.text, isoRes.status)}`
        );
      }

      // Set leverage explicitly and surface real errors (unsupported tier / invalid API permissions)
      const levRes = await binanceSignedRequest(
        creds,
        '/fapi/v1/leverage',
        { symbol, leverage },
        'POST'
      );
      if (!levRes.ok) {
        throw new Error(sanitizeExchangeError(levRes.data?.msg || levRes.text, levRes.status));
      }

      // Place Market Entry Order with unique client order ID
      const side = direction === 'LONG' ? 'BUY' : 'SELL';
      const closeSide = direction === 'LONG' ? 'SELL' : 'BUY';
      const clientOrderId = `acsb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

      const ordRes = await binanceSignedRequest(
        creds,
        '/fapi/v1/order',
        {
          symbol,
          side,
          ...posSideParam,
          type: 'MARKET',
          quantity: qty,
          newClientOrderId: clientOrderId,
          newOrderRespType: 'RESULT'
        },
        'POST'
      );
      if (!ordRes.ok || !ordRes.data?.orderId) {
        throw new Error(sanitizeExchangeError(ordRes.data?.msg || ordRes.text, ordRes.status));
      }

      const filledAvgPx = Number(ordRes.data?.avgPrice || 0);
      const fillPrice = filledAvgPx > 0 ? filledAvgPx : refPrice;
      baseOrder.entryPrice = fillPrice;

      // Preserve exact signal TP/SL ROI ratio when user's leverage differs from signal leverage
      let effectiveSlPrice = slPrice;
      let effectiveTpPrice = tpPrice;
      const sigLev = Number(req.signalLeverage || 0);
      if (sigLev > 0 && sigLev !== leverage && fillPrice > 0) {
        const refEntry = baseOrder.entryPrice > 0 && req.entryPrice && req.entryPrice > 0 ? req.entryPrice : fillPrice;
        const scale = sigLev / leverage;
        const isLong = direction === 'LONG';
        if (slPrice && slPrice > 0) {
          const slDist = Math.abs(refEntry - slPrice) / refEntry;
          effectiveSlPrice = isLong ? fillPrice * (1 - slDist * scale) : fillPrice * (1 + slDist * scale);
        }
        if (tpPrice && tpPrice > 0) {
          const tpDist = Math.abs(tpPrice - refEntry) / refEntry;
          effectiveTpPrice = isLong ? fillPrice * (1 + tpDist * scale) : fillPrice * (1 - tpDist * scale);
        }
        baseOrder.slPrice = effectiveSlPrice;
        baseOrder.tpPrice = effectiveTpPrice;
      }

      // Verify SL/TP orders strictly on Binance and surface any rejection warning
      let slOrderId: string | null = null;
      let tpOrderId: string | null = null;
      let slStatus: 'LIVE' | 'FAILED' | 'NONE' = effectiveSlPrice ? 'FAILED' : 'NONE';
      let tpStatus: 'LIVE' | 'FAILED' | 'NONE' = effectiveTpPrice ? 'FAILED' : 'NONE';
      const warnings: string[] = [];

      if (effectiveSlPrice) {
        const validSlSide = direction === 'LONG' ? effectiveSlPrice < fillPrice : effectiveSlPrice > fillPrice;
        if (!validSlSide) {
          warnings.push(`SL ($${effectiveSlPrice}) was already crossed by fill price ($${fillPrice}).`);
        } else {
          const slStopStr = formatPriceForStep(effectiveSlPrice, symInfo.tickSizeStr, symInfo.pricePrecision);
          const slRes = await placeBinanceConditionalOrder(creds, {
            symbol,
            side: closeSide,
            positionSide: isHedgeMode ? direction : undefined,
            type: 'STOP_MARKET',
            triggerPriceStr: slStopStr
          });
          if (slRes.ok && slRes.orderId) {
            slOrderId = slRes.orderId;
            slStatus = 'LIVE';
          } else {
            warnings.push(`SL rejected: ${slRes.error}`);
          }
        }
      }

      if (effectiveTpPrice) {
        const validTpSide = direction === 'LONG' ? effectiveTpPrice > fillPrice : effectiveTpPrice < fillPrice;
        if (!validTpSide) {
          warnings.push(`TP ($${effectiveTpPrice}) was already crossed by fill price ($${fillPrice}).`);
        } else {
          const tpStopStr = formatPriceForStep(effectiveTpPrice, symInfo.tickSizeStr, symInfo.pricePrecision);
          const tpRes = await placeBinanceConditionalOrder(creds, {
            symbol,
            side: closeSide,
            positionSide: isHedgeMode ? direction : undefined,
            type: 'TAKE_PROFIT_MARKET',
            triggerPriceStr: tpStopStr
          });
          if (tpRes.ok && tpRes.orderId) {
            tpOrderId = tpRes.orderId;
            tpStatus = 'LIVE';
          } else {
            warnings.push(`TP rejected: ${tpRes.error}`);
          }
        }
      }

      // Refresh cached balance immediately after opening a live trade
      void refreshConnectedBalances().catch(() => null);

      const okOrder = recordOrder({
        ...baseOrder,
        exchangeOrderId: String(ordRes.data.orderId),
        slOrderId,
        tpOrderId,
        slStatus,
        tpStatus,
        protectionWarning: warnings.length > 0 ? warnings.join(' | ') : null,
        status: ordRes.data?.status === 'FILLED' ? 'FILLED' : 'SUBMITTED'
      });
      notifyLiveOrderFilled(okOrder);
      return { ok: true, order: okOrder, error: null };
    }

    throw new Error('Only Binance Futures is supported.');
  } catch (err: any) {
    const failed = recordOrder({
      ...baseOrder,
      error: sanitizeExchangeError(err)
    });
    return { ok: false, order: failed, error: failed.error };
  } finally {
    inFlightSymbols.delete(lockKey);
  }
}

// ---------- Automatic Signal Execution (Called by Scanner when autoExecute === true) ----------
export async function maybeAutoExecuteSignal(signal: {
  id: string;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  tp1: number | null;
  stopLoss: number | null;
  leverage?: number;
}): Promise<{ attempted: boolean; ok: boolean; order?: ExecutedOrderRecord; error?: string | null }> {
  const cfg = loadAutoTradeConfig();
  if (!cfg.autoExecute) {
    return { attempted: false, ok: false, error: null };
  }
  const exchange = cfg.selectedExchange;
  const creds = getEffectiveCredentials(exchange);
  if (!creds) {
    return { attempted: false, ok: false, error: `${exchange} is not connected.` };
  }

  const sigLev = Math.max(1, Number(signal.leverage || 5));
  const userLev = Math.max(1, Number(cfg.defaultLeverage || 10));

  const res = await executeLiveFuturesOrder({
    exchange,
    symbol: signal.symbol,
    direction: signal.direction,
    marginUsd: cfg.investPerTradeUsd,
    leverage: userLev,
    entryPrice: signal.entryPrice,
    tpPrice: signal.tp1,
    slPrice: signal.stopLoss,
    signalId: signal.id,
    signalLeverage: sigLev,
    source: 'AUTO'
  });

  if (res.ok) {
    console.log(
      `[AutoTrade] LIVE ${exchange.toUpperCase()} ${signal.direction} ${signal.symbol} $${cfg.investPerTradeUsd.toFixed(2)} @ ${userLev}x (orderId=${res.order.exchangeOrderId}, SL=${res.order.slStatus}, TP=${res.order.tpStatus})`
    );
  } else {
    console.warn(`[AutoTrade] Skipped/Rejected ${signal.symbol} ${signal.direction}: ${res.error}`);
  }
  return { attempted: true, ok: res.ok, order: res.order, error: res.error };
}

// ---------- Background Live Binance Event Watcher (EP / SL / TP / BE / Realized PnL) ----------
export async function pollLiveBinanceEventsForTelegram(): Promise<void> {
  if (binanceWatcherInFlight) return;
  const creds = getEffectiveCredentials('binance');
  if (!creds) return;
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!token || !chatId) return;

  binanceWatcherInFlight = true;
  try {
    const summary = await fetchLiveBinanceAccountSummary();
    if (!summary.ok) return;

    const currentMap = new Map<string, TrackedBinancePosition>();
    for (const p of summary.positions) {
      const key = `${p.symbol}:${p.direction}`;
      currentMap.set(key, {
        symbol: p.symbol,
        direction: p.direction,
        entryPrice: p.entryPrice,
        positionAmt: p.positionAmt,
        leverage: p.leverage,
        isolatedMarginUsd: p.isolatedMarginUsd,
        slPrice: p.slPrice,
        tpPrice: p.tpPrice
      });
    }

    // Seed snapshot silently on first successful poll so old history never spams Telegram
    if (!binanceWatcherSeeded) {
      seenBinancePositions.clear();
      for (const [k, v] of currentMap.entries()) {
        seenBinancePositions.set(k, v);
      }
      const maxTime = summary.recentRealized.reduce((acc, r) => (r.time > acc ? r.time : acc), 0);
      lastSeenRealizedTimeMs = maxTime > 0 ? maxTime : Date.now();
      binanceWatcherSeeded = true;
      return;
    }

    const now = Date.now();
    // 1. Detect newly opened positions (e.g., opened directly on Binance app)
    for (const [key, pos] of currentMap.entries()) {
      const prev = seenBinancePositions.get(key);
      const suppressedAt = suppressedProtectionAlertKeys.get(key) || 0;
      const recentlyNotifiedByApp = now - suppressedAt < 90_000;

      if (!prev && !recentlyNotifiedByApp) {
        const dirIcon = pos.direction === 'LONG' ? '🟢' : '🔴';
        await sendLiveTradingTelegramAlert(
          [
            `${dirIcon} <b>LIVE ${escapeTelegramHtml(pos.direction)} DETECTED (EP)</b>`,
            `• <b>Pair:</b> ${escapeTelegramHtml(pos.symbol)} (Binance Futures)`,
            `• <b>EP (Entry):</b> ${fmtAlertPrice(pos.entryPrice)} · <b>Qty:</b> ${pos.positionAmt}`,
            `• <b>Margin:</b> $${pos.isolatedMarginUsd.toFixed(2)} @ ${pos.leverage}x`,
            `• <b>SL:</b> ${pos.slPrice ? fmtAlertPrice(pos.slPrice) : 'NONE'}`,
            `• <b>TP:</b> ${pos.tpPrice ? fmtAlertPrice(pos.tpPrice) : 'NONE'}`
          ].join('\n')
        );
      } else if (prev && !recentlyNotifiedByApp) {
        // 2. Detect SL / TP attached or moved externally (e.g., moved SL to BE in Binance)
        const slChanged =
          (pos.slPrice ?? 0) !== (prev.slPrice ?? 0) &&
          Math.abs((pos.slPrice ?? 0) - (prev.slPrice ?? 0)) > (pos.entryPrice * 0.0001 || 1e-8);
        const tpChanged =
          (pos.tpPrice ?? 0) !== (prev.tpPrice ?? 0) &&
          Math.abs((pos.tpPrice ?? 0) - (prev.tpPrice ?? 0)) > (pos.entryPrice * 0.0001 || 1e-8);

        if (slChanged || tpChanged) {
          const movedToBe =
            slChanged &&
            pos.slPrice !== null &&
            ((pos.direction === 'LONG' && pos.slPrice >= pos.entryPrice * 0.999) ||
              (pos.direction === 'SHORT' && pos.slPrice <= pos.entryPrice * 1.001));
          const header = movedToBe
            ? '🛡️ <b>LIVE BE / PROFIT STOP UPDATED</b>'
            : '🛡️ <b>LIVE SL / TP UPDATED</b>';
          await sendLiveTradingTelegramAlert(
            [
              header,
              `• <b>Pair:</b> ${escapeTelegramHtml(pos.symbol)} (${escapeTelegramHtml(pos.direction)})`,
              `• <b>EP:</b> ${fmtAlertPrice(pos.entryPrice)}`,
              `• <b>SL:</b> ${pos.slPrice ? fmtAlertPrice(pos.slPrice) : 'NONE'}`,
              `• <b>TP:</b> ${pos.tpPrice ? fmtAlertPrice(pos.tpPrice) : 'NONE'}`
            ].join('\n')
          );
        }
      }
    }

    // 3. Detect newly settled REALIZED_PNL rows (TP HIT / SL HIT / BE / Manual close)
    const freshIncomeRes = await binanceSignedRequest(creds, '/fapi/v1/income', {
      startTime: Math.max(0, lastSeenRealizedTimeMs + 1),
      limit: 100
    }).catch(() => null);

    let maxSeen = lastSeenRealizedTimeMs;
    if (freshIncomeRes?.ok && Array.isArray(freshIncomeRes.data) && freshIncomeRes.data.length > 0) {
      const bySymbol = new Map<string, { grossPnl: number; commission: number; latestTime: number; count: number }>();
      for (const row of freshIncomeRes.data) {
        const t = Number(row.time || 0);
        if (t <= lastSeenRealizedTimeMs) continue;
        if (t > maxSeen) maxSeen = t;
        const type = String(row.incomeType || '').toUpperCase();
        const inc = Number(row.income || 0);
        if (!Number.isFinite(inc)) continue;
        const sym = String(row.symbol || 'UNKNOWN').toUpperCase();
        if (type === 'REALIZED_PNL' || type === 'COMMISSION') {
          const cur = bySymbol.get(sym) || { grossPnl: 0, commission: 0, latestTime: t, count: 0 };
          if (type === 'REALIZED_PNL') {
            cur.grossPnl += inc;
            cur.count += 1;
          } else {
            cur.commission += inc;
          }
          if (t > cur.latestTime) cur.latestTime = t;
          bySymbol.set(sym, cur);
        }
      }

      for (const [sym, agg] of bySymbol.entries()) {
        if (agg.count === 0) continue; // Only notify when a trade actually realized PnL (not opening fee alone)
        const net = agg.grossPnl + agg.commission;
        const outcomeHeader =
          net > 0.005
            ? '🎯 <b>LIVE TP / PROFIT HIT (BINANCE)</b>'
            : net < -0.005
            ? '🛑 <b>LIVE SL / LOSS HIT (BINANCE)</b>'
            : '🛡️ <b>LIVE BREAKEVEN CLOSE (BINANCE)</b>';
        await sendLiveTradingTelegramAlert(
          [
            outcomeHeader,
            `• <b>Pair:</b> ${escapeTelegramHtml(sym)}`,
            `• <b>Gross PnL:</b> ${fmtSignedUsd(agg.grossPnl)}`,
            `• <b>Fees:</b> ${fmtSignedUsd(agg.commission)}`,
            `• <b>Net PnL:</b> <b>${fmtSignedUsd(net)}</b>`,
            `• <b>Wallet Balance:</b> $${summary.walletBalanceUsd.toFixed(4)} USDT`
          ].join('\n')
        );
      }
      lastSeenRealizedTimeMs = maxSeen;
    }

    // Update position snapshot
    seenBinancePositions.clear();
    for (const [k, v] of currentMap.entries()) {
      seenBinancePositions.set(k, v);
    }
  } finally {
    binanceWatcherInFlight = false;
  }
}
