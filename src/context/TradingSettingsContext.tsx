import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';

export type SupportedExchangeId = 'binance' | 'bybit' | 'okx' | 'bitget' | 'gateio';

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

export interface ExecuteTradePayload {
  exchange?: SupportedExchangeId;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  marginUsd?: number;
  leverage?: number;
  entryPrice?: number;
  tpPrice?: number | null;
  slPrice?: number | null;
  signalId?: string | null;
  signalLeverage?: number;
}

interface TradingSettingsContextValue {
  selectedExchange: SupportedExchangeId;
  investPerTradeUsd: number;
  defaultLeverage: number;
  maxOpenPositions: number;
  autoExecute: boolean;
  exchanges: PublicExchangeStatus[];
  orders: ExecutedOrderRecord[];
  liveBinance: LiveBinanceAccountSummary | null;
  activeExchangeInfo: PublicExchangeStatus | undefined;
  connectedCount: number;
  isLoading: boolean;
  lastError: string | null;
  refreshStatus: (refreshBalances?: boolean) => Promise<void>;
  refreshLiveBinance: () => Promise<LiveBinanceAccountSummary | null>;
  closeBinancePosition: (
    symbol: string,
    direction?: 'LONG' | 'SHORT'
  ) => Promise<{ ok: boolean; error?: string }>;
  protectBinancePosition: (
    symbol: string,
    direction?: 'LONG' | 'SHORT'
  ) => Promise<{ ok: boolean; slPrice?: number | null; tpPrice?: number | null; error?: string }>;
  saveConfig: (patch: {
    selectedExchange?: SupportedExchangeId;
    investPerTradeUsd?: number;
    defaultLeverage?: number;
    maxOpenPositions?: number;
    autoExecute?: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  connectExchangeApi: (params: {
    exchange: SupportedExchangeId;
    apiKey: string;
    apiSecret: string;
    passphrase?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  disconnectExchangeApi: (exchange: SupportedExchangeId) => Promise<{ ok: boolean; error?: string }>;
  executeSignalTrade: (
    payload: ExecuteTradePayload
  ) => Promise<{ ok: boolean; order?: ExecutedOrderRecord; error?: string }>;
}

const DEFAULT_EXCHANGES: PublicExchangeStatus[] = [
  {
    id: 'binance',
    name: 'Binance Futures',
    futuresLabel: 'USD-M Perpetual',
    requiresPassphrase: false,
    apiDocsUrl: 'https://www.binance.com/en/my/settings/api-management',
    connected: false,
    source: 'none',
    maskedKey: null,
    availableBalanceUsd: null,
    lastCheckedAtMs: null,
    lastError: null
  },
  {
    id: 'bybit',
    name: 'Bybit',
    futuresLabel: 'Linear USDT Perp',
    requiresPassphrase: false,
    apiDocsUrl: 'https://www.bybit.com/app/user/api-management',
    connected: false,
    source: 'none',
    maskedKey: null,
    availableBalanceUsd: null,
    lastCheckedAtMs: null,
    lastError: null
  },
  {
    id: 'okx',
    name: 'OKX',
    futuresLabel: 'USDT-SWAP Perp',
    requiresPassphrase: true,
    apiDocsUrl: 'https://www.okx.com/account/my-api',
    connected: false,
    source: 'none',
    maskedKey: null,
    availableBalanceUsd: null,
    lastCheckedAtMs: null,
    lastError: null
  },
  {
    id: 'bitget',
    name: 'Bitget',
    futuresLabel: 'USDT-FUTURES',
    requiresPassphrase: true,
    apiDocsUrl: 'https://www.bitget.com/account/newapi',
    connected: false,
    source: 'none',
    maskedKey: null,
    availableBalanceUsd: null,
    lastCheckedAtMs: null,
    lastError: null
  },
  {
    id: 'gateio',
    name: 'Gate.io',
    futuresLabel: 'USDT Futures',
    requiresPassphrase: false,
    apiDocsUrl: 'https://www.gate.io/myaccount/api_key_manage',
    connected: false,
    source: 'none',
    maskedKey: null,
    availableBalanceUsd: null,
    lastCheckedAtMs: null,
    lastError: null
  }
];

const LS_INVEST_KEY = 'acsb_invest_per_trade_usd';
const LS_EXCHANGE_KEY = 'acsb_trading_exchange';
const LS_LEVERAGE_KEY = 'acsb_trading_leverage';
const LS_MAX_OPEN_KEY = 'acsb_trading_max_open';
const LS_AUTO_KEY = 'acsb_auto_trade';

function readStoredExchange(): SupportedExchangeId {
  try {
    const v = String(localStorage.getItem(LS_EXCHANGE_KEY) || localStorage.getItem('acsb_selected_exchange') || '').toLowerCase();
    if (v === 'binance' || v === 'bybit' || v === 'okx' || v === 'bitget' || v === 'gateio') return v;
  } catch {
    // Ignore storage error
  }
  return 'binance';
}

function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const n = Number(localStorage.getItem(key));
    if (Number.isFinite(n) && n >= min && n <= max) return n;
  } catch {
    // Ignore storage error
  }
  return fallback;
}

const TradingSettingsContext = createContext<TradingSettingsContextValue | null>(null);

export const TradingSettingsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [selectedExchange, setSelectedExchange] = useState<SupportedExchangeId>(readStoredExchange);
  const [investPerTradeUsd, setInvestPerTradeUsd] = useState<number>(() =>
    readStoredNumber(LS_INVEST_KEY, 1, 0.1, 100000)
  );
  const [defaultLeverage, setDefaultLeverage] = useState<number>(() =>
    readStoredNumber(LS_LEVERAGE_KEY, 10, 1, 50)
  );
  const [maxOpenPositions, setMaxOpenPositions] = useState<number>(() =>
    readStoredNumber(LS_MAX_OPEN_KEY, 3, 1, 10)
  );
  const [autoExecute, setAutoExecute] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LS_AUTO_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [exchanges, setExchanges] = useState<PublicExchangeStatus[]>(DEFAULT_EXCHANGES);
  const [orders, setOrders] = useState<ExecutedOrderRecord[]>([]);
  const [liveBinance, setLiveBinance] = useState<LiveBinanceAccountSummary | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [lastError, setLastError] = useState<string | null>(null);

  const persistLocalPrefs = useCallback(
    (cfg: {
      selectedExchange: SupportedExchangeId;
      investPerTradeUsd: number;
      defaultLeverage: number;
      maxOpenPositions: number;
      autoExecute: boolean;
    }) => {
      try {
        localStorage.setItem(LS_EXCHANGE_KEY, cfg.selectedExchange);
        localStorage.setItem(LS_INVEST_KEY, String(cfg.investPerTradeUsd));
        localStorage.setItem(LS_LEVERAGE_KEY, String(cfg.defaultLeverage));
        localStorage.setItem(LS_MAX_OPEN_KEY, String(cfg.maxOpenPositions));
        localStorage.setItem(LS_AUTO_KEY, String(cfg.autoExecute));
      } catch {
        // Ignore storage error
      }
    },
    []
  );

  const refreshStatus = useCallback(async (refreshBalances = false) => {
    setIsLoading(true);
    setLastError(null);
    try {
      const res = await fetch(`/api/trading/status${refreshBalances ? '?refresh=1' : ''}`, {
        cache: 'no-store'
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      if (data?.config) {
        const nextEx = data.config.selectedExchange as SupportedExchangeId;
        const nextInvest = Number(data.config.investPerTradeUsd) || 1;
        const nextLev = Number(data.config.defaultLeverage) || 10;
        const nextMax = Number(data.config.maxOpenPositions) || 3;
        const nextAuto = Boolean(data.config.autoExecute);
        setSelectedExchange(nextEx);
        setInvestPerTradeUsd(nextInvest);
        setDefaultLeverage(nextLev);
        setMaxOpenPositions(nextMax);
        setAutoExecute(nextAuto);
        persistLocalPrefs({
          selectedExchange: nextEx,
          investPerTradeUsd: nextInvest,
          defaultLeverage: nextLev,
          maxOpenPositions: nextMax,
          autoExecute: nextAuto
        });
      }
      if (Array.isArray(data?.exchanges)) {
        setExchanges(data.exchanges);
      }
      if (Array.isArray(data?.orders)) {
        setOrders(data.orders);
      }
    } catch (err: any) {
      setLastError(err?.message || 'Unable to reach trading server');
    } finally {
      setIsLoading(false);
    }
  }, [persistLocalPrefs]);

  useEffect(() => {
    void refreshStatus(false);
    // Clean any legacy plaintext secrets from localStorage so API secrets only live server-side
    try {
      localStorage.removeItem('acsb_api_key');
      localStorage.removeItem('acsb_api_secret');
    } catch {
      // Ignore storage error
    }
  }, [refreshStatus]);

  const saveConfig = useCallback(
    async (patch: {
      selectedExchange?: SupportedExchangeId;
      investPerTradeUsd?: number;
      defaultLeverage?: number;
      maxOpenPositions?: number;
      autoExecute?: boolean;
    }): Promise<{ ok: boolean; error?: string }> => {
      try {
        const res = await fetch('/api/trading/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) {
          return { ok: false, error: data?.error || 'Failed saving trading settings' };
        }
        const cfg = data.config;
        setSelectedExchange(cfg.selectedExchange);
        setInvestPerTradeUsd(Number(cfg.investPerTradeUsd));
        setDefaultLeverage(Number(cfg.defaultLeverage));
        setMaxOpenPositions(Number(cfg.maxOpenPositions));
        setAutoExecute(Boolean(cfg.autoExecute));
        persistLocalPrefs({
          selectedExchange: cfg.selectedExchange,
          investPerTradeUsd: Number(cfg.investPerTradeUsd),
          defaultLeverage: Number(cfg.defaultLeverage),
          maxOpenPositions: Number(cfg.maxOpenPositions),
          autoExecute: Boolean(cfg.autoExecute)
        });
        return { ok: true };
      } catch (err: any) {
        return { ok: false, error: err?.message || 'Network error saving settings' };
      }
    },
    [persistLocalPrefs]
  );

  const connectExchangeApi = useCallback(
    async (params: {
      exchange: SupportedExchangeId;
      apiKey: string;
      apiSecret: string;
      passphrase?: string;
    }): Promise<{ ok: boolean; error?: string }> => {
      try {
        const res = await fetch('/api/trading/exchanges/connect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) {
          return { ok: false, error: data?.error || 'Could not verify exchange API keys' };
        }
        if (Array.isArray(data?.exchanges)) {
          setExchanges(data.exchanges);
        } else {
          await refreshStatus(false);
        }
        return { ok: true };
      } catch (err: any) {
        return { ok: false, error: err?.message || 'Network error connecting exchange' };
      }
    },
    [refreshStatus]
  );

  const disconnectExchangeApi = useCallback(
    async (exchange: SupportedExchangeId): Promise<{ ok: boolean; error?: string }> => {
      try {
        const res = await fetch('/api/trading/exchanges/disconnect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ exchange })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) {
          return { ok: false, error: data?.error || 'Failed disconnecting exchange' };
        }
        if (Array.isArray(data?.exchanges)) {
          setExchanges(data.exchanges);
        }
        return { ok: true };
      } catch (err: any) {
        return { ok: false, error: err?.message || 'Network error disconnecting exchange' };
      }
    },
    []
  );

  const executeSignalTrade = useCallback(
    async (
      payload: ExecuteTradePayload
    ): Promise<{ ok: boolean; order?: ExecutedOrderRecord; error?: string }> => {
      try {
        const res = await fetch('/api/trading/execute', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            exchange: payload.exchange || selectedExchange,
            symbol: payload.symbol,
            direction: payload.direction,
            marginUsd: payload.marginUsd ?? investPerTradeUsd,
            leverage: payload.leverage ?? defaultLeverage,
            entryPrice: payload.entryPrice,
            tpPrice: payload.tpPrice,
            slPrice: payload.slPrice,
            signalId: payload.signalId,
            signalLeverage: payload.signalLeverage
          })
        });
        const data = await res.json().catch(() => ({}));
        if (data?.order) {
          setOrders((prev) => [data.order, ...prev].slice(0, 50));
        }
        if (!res.ok || !data?.ok) {
          return { ok: false, order: data?.order, error: data?.error || 'Order rejected by exchange' };
        }
        return { ok: true, order: data.order };
      } catch (err: any) {
        return { ok: false, error: err?.message || 'Network error placing order' };
      }
    },
    [selectedExchange, investPerTradeUsd, defaultLeverage]
  );

  const refreshLiveBinance = useCallback(async (): Promise<LiveBinanceAccountSummary | null> => {
    try {
      const res = await fetch('/api/trading/live-account', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (data && typeof data === 'object') {
        setLiveBinance(data as LiveBinanceAccountSummary);
        return data as LiveBinanceAccountSummary;
      }
      return null;
    } catch {
      return null;
    }
  }, []);

  const closeBinancePosition = useCallback(
    async (
      symbol: string,
      direction?: 'LONG' | 'SHORT'
    ): Promise<{ ok: boolean; error?: string }> => {
      try {
        const res = await fetch('/api/trading/positions/close', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbol, direction })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) {
          return { ok: false, error: data?.error || 'Failed closing position.' };
        }
        await Promise.all([refreshLiveBinance(), refreshStatus(true)]);
        return { ok: true };
      } catch (err: any) {
        return { ok: false, error: err?.message || 'Network error closing position.' };
      }
    },
    [refreshLiveBinance, refreshStatus]
  );

  const protectBinancePosition = useCallback(
    async (
      symbol: string,
      direction?: 'LONG' | 'SHORT'
    ): Promise<{ ok: boolean; slPrice?: number | null; tpPrice?: number | null; error?: string }> => {
      try {
        const res = await fetch('/api/trading/positions/protect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbol, direction, slRoiPct: 25, tpRoiPct: 12 })
        });
        const data = await res.json().catch(() => ({}));
        await refreshLiveBinance();
        if (!res.ok || !data?.ok) {
          return { ok: false, error: data?.error || 'Could not attach SL/TP.' };
        }
        return { ok: true, slPrice: data.slPrice ?? null, tpPrice: data.tpPrice ?? null };
      } catch (err: any) {
        return { ok: false, error: err?.message || 'Network error attaching SL/TP.' };
      }
    },
    [refreshLiveBinance]
  );

  const activeExchangeInfo = useMemo(
    () => exchanges.find((e) => e.id === selectedExchange),
    [exchanges, selectedExchange]
  );
  const connectedCount = useMemo(
    () => exchanges.filter((e) => e.connected).length,
    [exchanges]
  );

  const value = useMemo<TradingSettingsContextValue>(
    () => ({
      selectedExchange,
      investPerTradeUsd,
      defaultLeverage,
      maxOpenPositions,
      autoExecute,
      exchanges,
      orders,
      liveBinance,
      activeExchangeInfo,
      connectedCount,
      isLoading,
      lastError,
      refreshStatus,
      refreshLiveBinance,
      closeBinancePosition,
      protectBinancePosition,
      saveConfig,
      connectExchangeApi,
      disconnectExchangeApi,
      executeSignalTrade
    }),
    [
      selectedExchange,
      investPerTradeUsd,
      defaultLeverage,
      maxOpenPositions,
      autoExecute,
      exchanges,
      orders,
      liveBinance,
      activeExchangeInfo,
      connectedCount,
      isLoading,
      lastError,
      refreshStatus,
      refreshLiveBinance,
      closeBinancePosition,
      protectBinancePosition,
      saveConfig,
      connectExchangeApi,
      disconnectExchangeApi,
      executeSignalTrade
    ]
  );

  return (
    <TradingSettingsContext.Provider value={value}>
      {children}
    </TradingSettingsContext.Provider>
  );
};

export function useTradingSettings(): TradingSettingsContextValue {
  const ctx = useContext(TradingSettingsContext);
  if (!ctx) {
    throw new Error('useTradingSettings must be used inside TradingSettingsProvider');
  }
  return ctx;
}
