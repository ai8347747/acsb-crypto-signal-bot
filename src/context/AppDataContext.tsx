import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { DEFAULT_PORTFOLIO_TIMEZONE, formatLiveTimestamp, getDhakaDateKey } from '../utils/tradeOutcome';
import {
  IndicatorConfig,
  AutoTuneLogEntry,
  KlineBar,
  ObiEngineTelemetry,
  SuperTenPayload,
  loadLocalIndicatorState,
  loadIndicatorStateFromFirestore,
  saveIndicatorStateToFirestore
} from '../services/indicatorEngine';
import type { MasterConfluenceResult } from '../engine/unifiedConfluence';
import type { MultiAgentPipelineResult } from '../engine/multiAgentEngine';
import type { Quant65EvaluationResult } from '../engine/quant65Engine';
import type { PythonEngineStatus } from '../components/PythonEngineStatusBadge';
import {
  supabase,
  isSupabaseConfigured,
  TABLE_SIGNALS_HISTORY,
  normalizeSignalDirection,
  type SignalsHistoryRow
} from '../lib/supabase';

const STORAGE_APP_DATA_CACHE_KEY = 'acsb_app_data_cache_v1';

export interface HomeLiveSummary {
  dateKey: string;
  timeZone: string;
  formattedTimestamp: string;
  serverTimeMs: number;
  latencyMs: number;
  counts: {
    totalCoins: number;
    uniqueSymbols: number;
    win10: number;
    loss: number;
    pending: number;
    breakeven: number;
  };
}

export interface HomeScanFunnel {
  cycleNumber: number;
  totalPairsLoaded: number;
  pairsFetchedOk: number;
  pairsFetchFailed: number;
  rejectedHtf: number;
  rejectedAdx: number;
  rejectedVolumeVwap: number;
  rejectedConfluence: number;
  rejectedRrCooldownCap: number;
  totalSignalsEmitted: number;
  topNearMiss?: { pair: string; confluenceScore: number; minConfluenceScore: number } | null;
}

export interface LiveScannerItem {
  symbol: string;
  base: string;
  pair: string;
  price: number;
  change24h: number;
  volumeUsd: number;
  volume24h: string;
  vwap: number;
  high24h: number;
  low24h: number;
  rangePosPct: number;
  score: number;
  direction: 'LONG' | 'SHORT';
  sentiment: 'Bullish' | 'Bearish';
  hasActiveSignal: boolean;
  reasonBreakdown: string;
  sparkline: number[];
}

interface AppDataCacheSnapshot {
  savedAt: number;
  dateKey: string;
  liveSummary: HomeLiveSummary | null;
  scanFunnel: HomeScanFunnel | null;
  scannerLiveItems: LiveScannerItem[];
  scannerUniverseCount: number | null;
  scannerUpdatedAt: string | null;
  forwardStatus: Record<string, any> | null;
  forwardDiagnostics: Record<string, any> | null;
  forwardPerformance: Record<string, any> | null;
  activeSymbol: string;
  klines: KlineBar[];
  btc5mMovePct: number;
  masterConfluence: MasterConfluenceResult | null;
  multiAgent: MultiAgentPipelineResult | null;
  quant65: Quant65EvaluationResult | null;
  obiEngine: ObiEngineTelemetry | null;
  superTen: SuperTenPayload | null;
}

function readAppDataCache(): Partial<AppDataCacheSnapshot> {
  try {
    const raw = localStorage.getItem(STORAGE_APP_DATA_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<AppDataCacheSnapshot>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAppDataCache(snapshot: AppDataCacheSnapshot): void {
  try {
    localStorage.setItem(STORAGE_APP_DATA_CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore localStorage quota error
  }
}

function parseKlines(raw: unknown): KlineBar[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((r: (string | number)[]) => ({
    openTime: Number(r[0]),
    open: parseFloat(String(r[1])),
    high: parseFloat(String(r[2])),
    low: parseFloat(String(r[3])),
    close: parseFloat(String(r[4])),
    volume: parseFloat(String(r[5])),
    takerBuyBaseVol: parseFloat(String(r[9] || 0))
  }));
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 8_000, signal?: AbortSignal): Promise<any> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

interface AppDataContextValue {
  // Home summary & diagnostics
  liveSummary: HomeLiveSummary | null;
  scanFunnel: HomeScanFunnel | null;
  apiPingMs: number | null;
  serverOffsetMs: number;
  summaryError: boolean;
  refreshHomeSummary: () => Promise<void>;

  // Analytics live scanner
  scannerLiveItems: LiveScannerItem[];
  scannerUniverseCount: number | null;
  scannerUpdatedAt: string | null;
  scannerLoading: boolean;
  scannerFetchError: string | null;
  refreshScannerLive: () => Promise<void>;

  // Forward-test dashboard state
  forwardStatus: any | null;
  forwardDiagnostics: any | null;
  forwardPerformance: any | null;
  forwardLoading: boolean;
  refreshForwardTest: () => Promise<void>;

  // Shared Indicators state
  indicators: IndicatorConfig[];
  setIndicators: React.Dispatch<React.SetStateAction<IndicatorConfig[]>>;
  autoTuneLogs: AutoTuneLogEntry[];
  setAutoTuneLogs: React.Dispatch<React.SetStateAction<AutoTuneLogEntry[]>>;
  regimeAutoPauseEnabled: boolean;
  setRegimeAutoPauseEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  persistIndicatorEngineState: (
    nextIndicators: IndicatorConfig[],
    nextLogs: AutoTuneLogEntry[],
    nextRegimePause: boolean
  ) => void;
  activeSymbol: string;
  setActiveSymbol: (sym: string) => void;
  klines: KlineBar[];
  btc5mMovePct: number;
  scanLatencyMs: number | null;
  masterConfluence: MasterConfluenceResult | null;
  multiAgent: MultiAgentPipelineResult | null;
  quant65: Quant65EvaluationResult | null;
  obiEngine: ObiEngineTelemetry | null;
  setObiEngine: React.Dispatch<React.SetStateAction<ObiEngineTelemetry | null>>;
  superTen: SuperTenPayload | null;
  setSuperTen: React.Dispatch<React.SetStateAction<SuperTenPayload | null>>;
  pythonWorkerOnline: boolean;
  pythonEngineStatus: PythonEngineStatus | null;
  loadingFeeds: boolean;
  feedsError: boolean;
  refreshIndicatorFeeds: (symbolOverride?: string) => Promise<void>;

  // Global reconnect indicator
  isReconnecting: boolean;
}

const AppDataContext = createContext<AppDataContextValue | undefined>(undefined);

export const AppDataProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const cached = useMemo(() => readAppDataCache(), []);
  const initialInd = useMemo(() => loadLocalIndicatorState(), []);

  // Home state
  const [liveSummary, setLiveSummary] = useState<HomeLiveSummary | null>(() => cached.liveSummary ?? null);
  const [scanFunnel, setScanFunnel] = useState<HomeScanFunnel | null>(() => cached.scanFunnel ?? null);
  const [apiPingMs, setApiPingMs] = useState<number | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState<number>(0);
  const [summaryError, setSummaryError] = useState<boolean>(false);

  // Analytics scanner state
  const [scannerLiveItems, setScannerLiveItems] = useState<LiveScannerItem[]>(() =>
    Array.isArray(cached.scannerLiveItems) ? cached.scannerLiveItems : []
  );
  const [scannerUniverseCount, setScannerUniverseCount] = useState<number | null>(
    () => (typeof cached.scannerUniverseCount === 'number' ? cached.scannerUniverseCount : null)
  );
  const [scannerUpdatedAt, setScannerUpdatedAt] = useState<string | null>(() => cached.scannerUpdatedAt ?? null);
  const [scannerLoading, setScannerLoading] = useState<boolean>(
    () => !Array.isArray(cached.scannerLiveItems) || cached.scannerLiveItems.length === 0
  );
  const [scannerFetchError, setScannerFetchError] = useState<string | null>(null);

  // Forward-test dashboard state
  const [forwardStatus, setForwardStatus] = useState<any | null>(() => cached.forwardStatus ?? null);
  const [forwardDiagnostics, setForwardDiagnostics] = useState<any | null>(() => cached.forwardDiagnostics ?? null);
  const [forwardPerformance, setForwardPerformance] = useState<any | null>(() => cached.forwardPerformance ?? null);
  const [forwardLoading, setForwardLoading] = useState<boolean>(
    () => !cached.forwardStatus && !cached.forwardPerformance
  );

  // Indicators shared state
  const [indicators, setIndicators] = useState<IndicatorConfig[]>(initialInd.indicators);
  const [autoTuneLogs, setAutoTuneLogs] = useState<AutoTuneLogEntry[]>(initialInd.autoTuneLogs);
  const [regimeAutoPauseEnabled, setRegimeAutoPauseEnabled] = useState<boolean>(initialInd.regimeAutoPauseEnabled);
  const [activeSymbol, setActiveSymbolState] = useState<string>(() => cached.activeSymbol || 'BTCUSDT');
  const [klines, setKlines] = useState<KlineBar[]>(() => (Array.isArray(cached.klines) ? cached.klines : []));
  const [btc5mMovePct, setBtc5mMovePct] = useState<number>(() =>
    typeof cached.btc5mMovePct === 'number' ? cached.btc5mMovePct : 0
  );
  const [scanLatencyMs, setScanLatencyMs] = useState<number | null>(null);
  const [masterConfluence, setMasterConfluence] = useState<MasterConfluenceResult | null>(
    () => cached.masterConfluence ?? null
  );
  const [multiAgent, setMultiAgent] = useState<MultiAgentPipelineResult | null>(() => cached.multiAgent ?? null);
  const [quant65, setQuant65] = useState<Quant65EvaluationResult | null>(() => cached.quant65 ?? null);
  const [obiEngine, setObiEngine] = useState<ObiEngineTelemetry | null>(() => cached.obiEngine ?? null);
  const [superTen, setSuperTen] = useState<SuperTenPayload | null>(() => cached.superTen ?? null);
  const [pythonWorkerOnline, setPythonWorkerOnline] = useState<boolean>(false);
  const [pythonEngineStatus, setPythonEngineStatus] = useState<PythonEngineStatus | null>(null);
  const [loadingFeeds, setLoadingFeeds] = useState<boolean>(false);
  const [feedsError, setFeedsError] = useState<boolean>(false);

  // Race-condition guards (latestRequestId per domain)
  const homeReqIdRef = useRef<number>(0);
  const scannerReqIdRef = useRef<number>(0);
  const forwardReqIdRef = useRef<number>(0);
  const indicatorReqIdRef = useRef<number>(0);
  const superTenReqIdRef = useRef<number>(0);
  const activeSymbolRef = useRef<string>(activeSymbol);
  activeSymbolRef.current = activeSymbol;

  const setActiveSymbol = useCallback((sym: string) => {
    const upper = sym.trim().toUpperCase() || 'BTCUSDT';
    setActiveSymbolState(upper);
  }, []);

  // Hydrate persisted indicator settings once on app mount
  useEffect(() => {
    let active = true;
    loadIndicatorStateFromFirestore().then((remote) => {
      if (!active || !remote) return;
      if (Array.isArray(remote.indicators) && remote.indicators.length > 0) {
        setIndicators(remote.indicators);
      }
      if (Array.isArray(remote.autoTuneLogs)) {
        setAutoTuneLogs(remote.autoTuneLogs);
      }
      if (typeof remote.regimeAutoPauseEnabled === 'boolean') {
        setRegimeAutoPauseEnabled(remote.regimeAutoPauseEnabled);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const persistIndicatorEngineState = useCallback(
    (nextIndicators: IndicatorConfig[], nextLogs: AutoTuneLogEntry[], nextRegimePause: boolean) => {
      void saveIndicatorStateToFirestore({
        version: 3,
        regimeAutoPauseEnabled: nextRegimePause,
        indicators: nextIndicators,
        autoTuneLogs: nextLogs,
        updatedAt: Date.now()
      });
    },
    []
  );

  const refreshHomeSummary = useCallback(async () => {
    const reqId = ++homeReqIdRef.current;
    const start = performance.now();
    try {
      const json = await fetchJsonWithTimeout(
        `/api/portfolio/live-summary?tz=${encodeURIComponent(DEFAULT_PORTFOLIO_TIMEZONE)}`,
        8_000
      );
      if (reqId !== homeReqIdRef.current) return;
      if (!json?.ok || !json?.counts) throw new Error('Invalid summary payload');
      const rtt = Math.round(performance.now() - start);
      setApiPingMs(rtt);
      setSummaryError(false);
      if (typeof json.serverTimeMs === 'number' && Number.isFinite(json.serverTimeMs)) {
        setServerOffsetMs(json.serverTimeMs - Date.now());
      }
      setLiveSummary({
        dateKey: String(json.dateKey || getDhakaDateKey()),
        timeZone: String(json.timeZone || DEFAULT_PORTFOLIO_TIMEZONE),
        formattedTimestamp: String(
          json.formattedTimestamp || formatLiveTimestamp(Date.now(), DEFAULT_PORTFOLIO_TIMEZONE)
        ),
        serverTimeMs: Number(json.serverTimeMs || Date.now()),
        latencyMs: Number(json.latencyMs ?? rtt),
        counts: {
          totalCoins: Number(json.counts.totalCoins || 0),
          uniqueSymbols: Number(json.counts.uniqueSymbols || 0),
          win10: Number(json.counts.win10 || 0),
          loss: Number(json.counts.loss || 0),
          pending: Number(json.counts.pending || 0),
          breakeven: Number(json.counts.breakeven || 0)
        }
      });
    } catch {
      if (reqId === homeReqIdRef.current) {
        setSummaryError(true);
      }
    }
  }, []);

  const refreshScannerLive = useCallback(async () => {
    const reqId = ++scannerReqIdRef.current;
    try {
      const data = await fetchJsonWithTimeout('/api/market/scanner-live', 8_000);
      if (reqId !== scannerReqIdRef.current) return;
      if (Array.isArray(data?.items) && data.items.length > 0) {
        setScannerLiveItems(data.items);
        setScannerUniverseCount(
          typeof data.universeCount === 'number' ? data.universeCount : data.items.length
        );
        setScannerUpdatedAt(typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString());
        setScannerFetchError(null);
      } else if (Array.isArray(data?.items)) {
        // Keep existing cached items if server transiently returns an empty array
        setScannerFetchError(null);
      }
    } catch {
      if (reqId === scannerReqIdRef.current) {
        setScannerFetchError('Reconnecting to scanner feed...');
      }
    } finally {
      if (reqId === scannerReqIdRef.current) {
        setScannerLoading(false);
      }
    }
  }, []);

  const refreshForwardTest = useCallback(async () => {
    const reqId = ++forwardReqIdRef.current;
    try {
      const [statusRes, diagRes, perfRes] = await Promise.allSettled([
        fetchJsonWithTimeout('/api/scanner/status', 8_000),
        fetchJsonWithTimeout('/api/scanner/diagnostics', 8_000),
        fetchJsonWithTimeout('/api/forward-test/performance', 8_000)
      ]);
      if (reqId !== forwardReqIdRef.current) return;
      if (statusRes.status === 'fulfilled' && statusRes.value) {
        setForwardStatus(statusRes.value);
        if (statusRes.value.diagnostics) {
          setForwardDiagnostics(statusRes.value.diagnostics);
        }
      }
      if (diagRes.status === 'fulfilled' && diagRes.value?.funnel) {
        const f = diagRes.value.funnel;
        setForwardDiagnostics(f);
        setScanFunnel({
          cycleNumber: Number(f.cycleNumber || 0),
          totalPairsLoaded: Number(f.totalPairsLoaded || 0),
          pairsFetchedOk: Number(f.pairsFetchedOk || 0),
          pairsFetchFailed: Number(f.pairsFetchFailed || 0),
          rejectedHtf: Number(f.rejectedHtf || 0),
          rejectedAdx: Number(f.rejectedAdx || 0),
          rejectedVolumeVwap: Number(f.rejectedVolumeVwap || 0),
          rejectedConfluence: Number(f.rejectedConfluence || 0),
          rejectedRrCooldownCap: Number(f.rejectedRrCooldownCap || 0),
          totalSignalsEmitted: Number(f.totalSignalsEmitted || 0),
          topNearMiss:
            Array.isArray(f.topNearMisses) && f.topNearMisses.length > 0 ? f.topNearMisses[0] : null
        });
      }
      if (perfRes.status === 'fulfilled' && perfRes.value) {
        setForwardPerformance(perfRes.value);
      }
    } finally {
      if (reqId === forwardReqIdRef.current) {
        setForwardLoading(false);
      }
    }
  }, []);

  const refreshIndicatorFeeds = useCallback(async (symbolOverride?: string) => {
    const sym = (symbolOverride || activeSymbolRef.current || 'BTCUSDT').toUpperCase();
    const reqId = ++indicatorReqIdRef.current;
    setLoadingFeeds(true);
    const t0 = performance.now();
    try {
      const [klineRes, btc5mRes, mceRes, hybridRes] = await Promise.allSettled([
        fetchJsonWithTimeout(`/api/binance/klines?symbol=${encodeURIComponent(sym)}&interval=1h&limit=200`, 8_000),
        fetchJsonWithTimeout('/api/binance/klines?symbol=BTCUSDT&interval=5m&limit=6', 8_000),
        fetchJsonWithTimeout(`/api/confluence/snapshot?symbol=${encodeURIComponent(sym)}&tf=15m`, 8_000),
        fetchJsonWithTimeout(`/api/hybrid/telemetry?symbol=${encodeURIComponent(sym)}`, 8_000)
      ]);
      if (reqId !== indicatorReqIdRef.current) return;
      setScanLatencyMs(Math.max(12, Math.round(performance.now() - t0)));

      if (klineRes.status === 'fulfilled') {
        const parsed = parseKlines(klineRes.value);
        if (parsed.length > 0) {
          setKlines(parsed);
          setFeedsError(false);
        } else {
          setFeedsError(true);
        }
      } else {
        setFeedsError(true);
      }

      if (btc5mRes.status === 'fulfilled') {
        const btcBars = parseKlines(btc5mRes.value);
        if (btcBars.length >= 2) {
          const prevBar = btcBars[btcBars.length - 2];
          const currBar = btcBars[btcBars.length - 1];
          if (prevBar.open > 0) {
            setBtc5mMovePct(((currBar.close - prevBar.open) / prevBar.open) * 100);
          }
        }
      }

      if (mceRes.status === 'fulfilled' && mceRes.value) {
        if (mceRes.value.snapshot) {
          setMasterConfluence(mceRes.value.snapshot as MasterConfluenceResult);
        }
        if (mceRes.value.multiAgent) {
          setMultiAgent(mceRes.value.multiAgent as MultiAgentPipelineResult);
        }
      }

      if (hybridRes.status === 'fulfilled' && hybridRes.value) {
        setPythonWorkerOnline(Boolean(hybridRes.value.pythonWorkerOnline));
        if (hybridRes.value.pythonEngineStatus) {
          setPythonEngineStatus(hybridRes.value.pythonEngineStatus as PythonEngineStatus);
        }
        if (hybridRes.value.multiAgent) {
          setMultiAgent(hybridRes.value.multiAgent as MultiAgentPipelineResult);
        }
        if (hybridRes.value.quant65) {
          setQuant65(hybridRes.value.quant65 as Quant65EvaluationResult);
        }
        if (hybridRes.value.obiEngine) {
          setObiEngine(hybridRes.value.obiEngine as ObiEngineTelemetry);
        }
        if (hybridRes.value.superTen) {
          setSuperTen(hybridRes.value.superTen as SuperTenPayload);
        }
      }
    } catch {
      if (reqId === indicatorReqIdRef.current) {
        setFeedsError(true);
      }
    } finally {
      if (reqId === indicatorReqIdRef.current) {
        setLoadingFeeds(false);
      }
    }
  }, []);

  const refreshSuperTen = useCallback(async (symbolOverride?: string) => {
    const sym = (symbolOverride || activeSymbolRef.current || 'BTCUSDT').toUpperCase();
    const reqId = ++superTenReqIdRef.current;
    try {
      const json = await fetchJsonWithTimeout(`/api/super-ten/live?symbol=${encodeURIComponent(sym)}`, 7_000);
      if (reqId !== superTenReqIdRef.current) return;
      if (json?.superTen) {
        setSuperTen(json.superTen as SuperTenPayload);
        if (json.superTen.obi) {
          setObiEngine(json.superTen.obi as ObiEngineTelemetry);
        }
      }
    } catch {
      // Keep last good snapshot
    }
  }, []);

  // Single centralized 15-second background sync loop shared across ALL tabs
  useEffect(() => {
    void refreshHomeSummary();
    void refreshScannerLive();
    void refreshForwardTest();
    void refreshIndicatorFeeds(activeSymbolRef.current);

    const centralLoop = window.setInterval(() => {
      void refreshHomeSummary();
      void refreshScannerLive();
      void refreshForwardTest();
      void refreshIndicatorFeeds(activeSymbolRef.current);
      void refreshSuperTen(activeSymbolRef.current);
    }, 15_000);

    return () => {
      window.clearInterval(centralLoop);
    };
  }, [refreshHomeSummary, refreshScannerLive, refreshForwardTest, refreshIndicatorFeeds, refreshSuperTen]);

  // Refresh indicator feeds when user changes the selected symbol (without wiping old data)
  const prevSymRef = useRef<string>(activeSymbol);
  useEffect(() => {
    if (prevSymRef.current === activeSymbol) return;
    prevSymRef.current = activeSymbol;
    void refreshIndicatorFeeds(activeSymbol);
    void refreshSuperTen(activeSymbol);
  }, [activeSymbol, refreshIndicatorFeeds, refreshSuperTen]);

  // Persistent Supabase Realtime listener for worker SUPER TEN snapshots on signals_history
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;
    let cancelled = false;
    const sb = supabase;
    const targetSym = activeSymbol.toUpperCase();

    const applyRow = (row: SignalsHistoryRow | null) => {
      if (!row || cancelled) return;
      const raw = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
      const inds = raw.super_ten_indicators as SuperTenPayload['indicators'] | undefined;
      if (!inds || typeof inds !== 'object') return;
      const direction = normalizeSignalDirection(row.direction) || 'NEUTRAL';
      const remoteMs = Date.parse(String(row.updated_at || row.created_at || '')) || 0;

      setSuperTen((prev) => {
        if (prev && prev.symbol === targetSym) {
          const localMs = prev.ts ? (prev.ts < 1e12 ? prev.ts * 1000 : prev.ts) : 0;
          if (localMs > remoteMs) return prev;
        }
        return {
          symbol: targetSym,
          ts: remoteMs || Date.now(),
          master: {
            signal: direction,
            status_label: (row.status as 'LONG' | 'SHORT' | 'NEUTRAL' | 'VETOED') || 'NEUTRAL',
            score_pct: (() => {
              const n = Number(row.score);
              return Number.isFinite(n) ? Number(n.toFixed(1)) : 0;
            })(),
            agree_long: Number(raw.agree_long || 0),
            agree_short: Number(raw.agree_short || 0),
            directional_total: Number(raw.directional_total || 0),
            veto_reasons: Array.isArray(raw.veto_reasons) ? (raw.veto_reasons as string[]) : []
          },
          risk: (() => {
            const entry = Number(row.entry_price || 0);
            const sl = Number(row.sl_price || 0);
            const tp1 = Number(row.tp1_price || 0);
            const tp2 = Number(row.tp2_price || 0);
            const riskDist = Math.abs(entry - sl);
            return {
              direction: direction === 'SHORT' ? 'SHORT' : 'LONG',
              entry_price: entry,
              atr14: 0,
              sl_price: sl,
              tp1_price: tp1,
              tp2_price: tp2,
              rr_tp1: riskDist > 0 && tp1 > 0 ? Number((Math.abs(tp1 - entry) / riskDist).toFixed(2)) : 0,
              rr_tp2: riskDist > 0 && tp2 > 0 ? Number((Math.abs(tp2 - entry) / riskDist).toFixed(2)) : 0
            };
          })(),
          indicators: inds
        };
      });
    };

    const loadLatest = async () => {
      try {
        const { data } = await sb
          .from(TABLE_SIGNALS_HISTORY)
          .select('*')
          .eq('symbol', targetSym)
          .order('updated_at', { ascending: false })
          .limit(1);
        if (Array.isArray(data) && data[0]) {
          applyRow(data[0] as SignalsHistoryRow);
        }
      } catch {
        // Keep last valid snapshot
      }
    };

    void loadLatest();

    const channel = sb
      .channel(`app_data_indicators_${targetSym}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: TABLE_SIGNALS_HISTORY, filter: `symbol=eq.${targetSym}` },
        (payload) => {
          if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
            applyRow(payload.new as SignalsHistoryRow);
          }
        }
      )
      .subscribe();

    return () => {
      cancelled = true;
      void sb.removeChannel(channel);
    };
  }, [activeSymbol]);

  // Persist latest non-empty cross-tab snapshot in localStorage (stale-while-revalidate)
  useEffect(() => {
    const t = window.setTimeout(() => {
      writeAppDataCache({
        savedAt: Date.now(),
        dateKey: getDhakaDateKey(),
        liveSummary,
        scanFunnel,
        scannerLiveItems: scannerLiveItems.slice(0, 120),
        scannerUniverseCount,
        scannerUpdatedAt,
        forwardStatus,
        forwardDiagnostics,
        forwardPerformance,
        activeSymbol,
        klines: klines.slice(-200),
        btc5mMovePct,
        masterConfluence,
        multiAgent,
        quant65,
        obiEngine,
        superTen
      });
    }, 600);
    return () => window.clearTimeout(t);
  }, [
    liveSummary,
    scanFunnel,
    scannerLiveItems,
    scannerUniverseCount,
    scannerUpdatedAt,
    forwardStatus,
    forwardDiagnostics,
    forwardPerformance,
    activeSymbol,
    klines,
    btc5mMovePct,
    masterConfluence,
    multiAgent,
    quant65,
    obiEngine,
    superTen
  ]);

  const isReconnecting = Boolean(summaryError || scannerFetchError || feedsError);

  const value = useMemo<AppDataContextValue>(
    () => ({
      liveSummary,
      scanFunnel,
      apiPingMs,
      serverOffsetMs,
      summaryError,
      refreshHomeSummary,
      scannerLiveItems,
      scannerUniverseCount,
      scannerUpdatedAt,
      scannerLoading,
      scannerFetchError,
      refreshScannerLive,
      forwardStatus,
      forwardDiagnostics,
      forwardPerformance,
      forwardLoading,
      refreshForwardTest,
      indicators,
      setIndicators,
      autoTuneLogs,
      setAutoTuneLogs,
      regimeAutoPauseEnabled,
      setRegimeAutoPauseEnabled,
      persistIndicatorEngineState,
      activeSymbol,
      setActiveSymbol,
      klines,
      btc5mMovePct,
      scanLatencyMs,
      masterConfluence,
      multiAgent,
      quant65,
      obiEngine,
      setObiEngine,
      superTen,
      setSuperTen,
      pythonWorkerOnline,
      pythonEngineStatus,
      loadingFeeds,
      feedsError,
      refreshIndicatorFeeds,
      isReconnecting
    }),
    [
      liveSummary,
      scanFunnel,
      apiPingMs,
      serverOffsetMs,
      summaryError,
      refreshHomeSummary,
      scannerLiveItems,
      scannerUniverseCount,
      scannerUpdatedAt,
      scannerLoading,
      scannerFetchError,
      refreshScannerLive,
      forwardStatus,
      forwardDiagnostics,
      forwardPerformance,
      forwardLoading,
      refreshForwardTest,
      indicators,
      autoTuneLogs,
      regimeAutoPauseEnabled,
      persistIndicatorEngineState,
      activeSymbol,
      setActiveSymbol,
      klines,
      btc5mMovePct,
      scanLatencyMs,
      masterConfluence,
      multiAgent,
      quant65,
      obiEngine,
      superTen,
      pythonWorkerOnline,
      pythonEngineStatus,
      loadingFeeds,
      feedsError,
      refreshIndicatorFeeds,
      isReconnecting
    ]
  );

  return <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>;
};

export function useAppData(): AppDataContextValue {
  const ctx = useContext(AppDataContext);
  if (!ctx) {
    throw new Error('useAppData must be used within an AppDataProvider');
  }
  return ctx;
}
