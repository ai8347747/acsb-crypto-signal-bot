import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ArrowLeft,
  Search,
  Bell,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  Sparkles,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Zap
} from 'lucide-react';
import { ScreenType } from '../types';
import { useSignalSync, SyncedSignalItem, formatDynamicPrice } from '../context/SignalSyncContext';
import {
  IndicatorConfig,
  IndicatorId,
  IndicatorUiGroup,
  IndicatorFilterTag,
  IndicatorSparkline,
  KlineBar,
  AutoTuneLogEntry,
  ObiEngineTelemetry,
  SuperTenPayload,
  SUPER_TEN_IDS,
  loadLocalIndicatorState,
  loadIndicatorStateFromFirestore,
  saveIndicatorStateToFirestore,
  computeIndicatorTelemetryFromKlines,
  computeConfluenceConfidence,
  computePerIndicatorPerformance,
  buildFailedSignalPostMortems,
  autoTuneIndicator
} from '../services/indicatorEngine';
import type { MasterConfluenceResult } from '../engine/unifiedConfluence';
import type { MultiAgentPipelineResult } from '../engine/multiAgentEngine';
import type { Quant65EvaluationResult } from '../engine/quant65Engine';
import { IndicatorLiveChartModal } from './IndicatorLiveChartModal';
import { PythonEngineStatusBadge, type PythonEngineStatus } from './PythonEngineStatusBadge';
import {
  persistSignalHistory,
  persistPostMortemLogs,
  COLLECTION_SIGNALS_HISTORY,
  COLLECTION_INDICATOR_SETTINGS
} from '../services/permanentPersistence';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../lib/firebase';

interface InstitutionalTerminalProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

type FilterChip = 'All' | 'Top Performers' | IndicatorFilterTag;

const FILTER_CHIPS: FilterChip[] = [
  'All',
  'Top Performers',
  'Trend',
  'Oscillators',
  'Orderflow',
  'SMC',
  'Quant ML'
];

const UI_GROUPS: IndicatorUiGroup[] = [
  'SUPER TEN',
  'TREND & MOVING AVERAGES',
  'OSCILLATORS & VOLATILITY',
  'VOLUME, VPVR & ORDERFLOW',
  'SMC, PRICE ACTION & SESSION',
  'QUANTITATIVE & STATISTICAL ML'
];

const MONITORED_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'SUIUSDT'];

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

function getLocalDateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const MiniSparkline: React.FC<{
  sparkline?: IndicatorSparkline;
  paused: boolean;
}> = ({ sparkline, paused }) => {
  const w = 52;
  const h = 26;
  const p1 = sparkline?.primary?.length ? sparkline.primary : [48, 52, 49, 55, 53, 58, 57, 62];
  const p2 = sparkline?.secondary?.length ? sparkline.secondary : [50, 50, 51, 51, 52, 52, 53, 53];
  const all = [...p1, ...p2];
  const min = Math.min(...all);
  const max = Math.max(...all);
  const span = max - min || 1;

  const toPts = (arr: number[]) =>
    arr
      .map((v, i) => {
        const x = (i / Math.max(1, arr.length - 1)) * w;
        const y = h - 3 - ((v - min) / span) * (h - 6);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="shrink-0 overflow-visible">
      <polyline
        fill="none"
        stroke={paused ? '#475569' : '#F43F5E'}
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={toPts(p2)}
        opacity={0.8}
      />
      <polyline
        fill="none"
        stroke={paused ? '#64748B' : '#10B981'}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={toPts(p1)}
      />
    </svg>
  );
};

export const IndicatorsScreen: React.FC<InstitutionalTerminalProps> = ({ setCurrentScreen }) => {
  const {
    syncedSignals,
    closedSignals,
    getLivePrice,
    pollError,
    isConnected,
    isWebSocketActive
  } = useSignalSync();

  const initialPersisted = useMemo(() => loadLocalIndicatorState(), []);
  const [indicators, setIndicators] = useState<IndicatorConfig[]>(initialPersisted.indicators);
  const [autoTuneLogs, setAutoTuneLogs] = useState<AutoTuneLogEntry[]>(initialPersisted.autoTuneLogs);
  const [regimeAutoPauseEnabled, setRegimeAutoPauseEnabled] = useState<boolean>(
    initialPersisted.regimeAutoPauseEnabled
  );

  const [activeSymbol, setActiveSymbol] = useState<string>('BTCUSDT');
  const [selectedChip, setSelectedChip] = useState<FilterChip>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [expandedFailures, setExpandedFailures] = useState<Record<string, boolean>>({});
  const [selectedDetailId, setSelectedDetailId] = useState<IndicatorId | null>(null);
  const [showGuardsDrawer, setShowGuardsDrawer] = useState<boolean>(false);
  const [tuneFeedback, setTuneFeedback] = useState<string | null>(null);

  // Live Market Scanner State
  const [klines, setKlines] = useState<KlineBar[]>([]);
  const [btc5mMovePct, setBtc5mMovePct] = useState<number>(0);
  const [scanLatencyMs, setScanLatencyMs] = useState<number | null>(null);
  const [masterConfluence, setMasterConfluence] = useState<MasterConfluenceResult | null>(null);
  const [multiAgent, setMultiAgent] = useState<MultiAgentPipelineResult | null>(null);
  const [quant65, setQuant65] = useState<Quant65EvaluationResult | null>(null);
  const [obiEngine, setObiEngine] = useState<ObiEngineTelemetry | null>(null);
  const [superTen, setSuperTen] = useState<SuperTenPayload | null>(null);
  const [pythonWorkerOnline, setPythonWorkerOnline] = useState<boolean>(false);
  const [pythonEngineStatus, setPythonEngineStatus] = useState<PythonEngineStatus | null>(null);
  const [loadingFeeds, setLoadingFeeds] = useState<boolean>(false);
  const [feedsError, setFeedsError] = useState<boolean>(false);

  // Hydrate persisted indicator settings from Firestore once on mount
  useEffect(() => {
    let active = true;
    loadIndicatorStateFromFirestore().then((remote) => {
      if (!active || !remote) return;
      setIndicators(remote.indicators);
      setAutoTuneLogs(remote.autoTuneLogs);
      setRegimeAutoPauseEnabled(remote.regimeAutoPauseEnabled);
    });
    return () => {
      active = false;
    };
  }, []);

  const persistEngineState = useCallback(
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

  const fetchScannerData = useCallback(async (sym: string) => {
    setLoadingFeeds(true);
    const t0 = performance.now();
    try {
      const [klineRes, btc5mRes, mceRes, hybridRes] = await Promise.all([
        fetch(`/api/binance/klines?symbol=${encodeURIComponent(sym)}&interval=1h&limit=200`),
        fetch('/api/binance/klines?symbol=BTCUSDT&interval=5m&limit=6'),
        fetch(`/api/confluence/snapshot?symbol=${encodeURIComponent(sym)}&tf=15m`),
        fetch(`/api/hybrid/telemetry?symbol=${encodeURIComponent(sym)}`)
      ]);
      setScanLatencyMs(Math.max(12, Math.round(performance.now() - t0)));

      if (!klineRes.ok) {
        setFeedsError(true);
      } else {
        const kRaw = await klineRes.json();
        const parsed = parseKlines(kRaw);
        if (parsed.length > 0) {
          setKlines(parsed);
          setFeedsError(false);
        } else {
          setFeedsError(true);
        }
      }

      if (btc5mRes.ok) {
        const btcRaw = await btc5mRes.json();
        const btcBars = parseKlines(btcRaw);
        if (btcBars.length >= 2) {
          const prevBar = btcBars[btcBars.length - 2];
          const currBar = btcBars[btcBars.length - 1];
          if (prevBar.open > 0) {
            setBtc5mMovePct(((currBar.close - prevBar.open) / prevBar.open) * 100);
          }
        }
      }

      if (mceRes.ok) {
        const mceJson = await mceRes.json();
        if (mceJson?.snapshot) {
          setMasterConfluence(mceJson.snapshot as MasterConfluenceResult);
        }
        if (mceJson?.multiAgent) {
          setMultiAgent(mceJson.multiAgent as MultiAgentPipelineResult);
        }
      }

      if (hybridRes.ok) {
        const hybridJson = await hybridRes.json();
        setPythonWorkerOnline(Boolean(hybridJson?.pythonWorkerOnline));
        if (hybridJson?.pythonEngineStatus) {
          setPythonEngineStatus(hybridJson.pythonEngineStatus as PythonEngineStatus);
        }
        if (hybridJson?.multiAgent) {
          setMultiAgent(hybridJson.multiAgent as MultiAgentPipelineResult);
        }
        if (hybridJson?.quant65) {
          setQuant65(hybridJson.quant65 as Quant65EvaluationResult);
        }
        if (hybridJson?.obiEngine) {
          setObiEngine(hybridJson.obiEngine as ObiEngineTelemetry);
        }
        if (hybridJson?.superTen) {
          setSuperTen(hybridJson.superTen as SuperTenPayload);
        }
      }
    } catch {
      setFeedsError(true);
    } finally {
      setLoadingFeeds(false);
    }
  }, []);

  useEffect(() => {
    void fetchScannerData(activeSymbol);
    const interval = setInterval(() => void fetchScannerData(activeSymbol), 20_000);
    return () => clearInterval(interval);
  }, [activeSymbol, fetchScannerData]);

  // Lightweight live SUPER TEN Master Confluence polling
  useEffect(() => {
    let active = true;
    const pollSuperTen = async () => {
      try {
        const res = await fetch(`/api/super-ten/live?symbol=${encodeURIComponent(activeSymbol)}`);
        if (!res.ok) return;
        const json = await res.json();
        if (!active) return;
        if (json?.superTen) {
          setSuperTen(json.superTen as SuperTenPayload);
          if (json.superTen.obi) {
            setObiEngine(json.superTen.obi as ObiEngineTelemetry);
          }
        }
      } catch {
        // Keep last good snapshot on transient network hiccup
      }
    };
    void pollSuperTen();
    const timer = setInterval(() => void pollSuperTen(), 8_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [activeSymbol]);

  // Real-time Firestore onSnapshot sync for GitHub Actions worker SUPER TEN snapshots & dyn_weights
  useEffect(() => {
    let unsubSig: (() => void) | null = null;
    let unsubWeights: (() => void) | null = null;

    try {
      const q = query(
        collection(db, COLLECTION_SIGNALS_HISTORY),
        where('symbol', '==', activeSymbol.toUpperCase()),
        limit(5)
      );
      unsubSig = onSnapshot(
        q,
        (snapshot) => {
          if (snapshot.empty) return;
          const docs = snapshot.docs
            .map((d) => d.data() as Record<string, unknown>)
            .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
          const latest = docs[0];
          if (latest && latest.super_ten_indicators && typeof latest.super_ten_indicators === 'object') {
            setSuperTen((prev) => {
              if (prev && prev.symbol === activeSymbol.toUpperCase()) {
                // Keep live bridge response if fresher than Firestore doc
                const remoteMs = Date.parse(String(latest.updated_at || '')) || 0;
                const localMs = prev.ts ? (prev.ts < 1e12 ? prev.ts * 1000 : prev.ts) : 0;
                if (localMs > remoteMs) return prev;
              }
              return {
                symbol: String(latest.symbol || activeSymbol).toUpperCase(),
                ts: Date.parse(String(latest.updated_at || '')) || Date.now(),
                master: {
                  signal: (latest.direction as 'LONG' | 'SHORT' | 'NEUTRAL') || 'NEUTRAL',
                  status_label: (latest.status_label as 'LONG' | 'SHORT' | 'NEUTRAL' | 'VETOED') || 'NEUTRAL',
                  score_pct: Number(latest.master_score_pct || 0),
                  agree_long: Number(latest.agree_long || 0),
                  agree_short: Number(latest.agree_short || 0),
                  directional_total: Number(latest.directional_total || 0),
                  veto_reasons: Array.isArray(latest.veto_reasons) ? (latest.veto_reasons as string[]) : []
                },
                risk: (latest.risk as SuperTenPayload['risk']) || {
                  direction: 'LONG',
                  entry: 0,
                  stop_loss: 0,
                  tp1: 0,
                  tp2: 0,
                  tp3: 0,
                  atr: 0,
                  risk_pct: 0
                },
                indicators: latest.super_ten_indicators as SuperTenPayload['indicators']
              };
            });
          }
        },
        () => {
          // Non-fatal fallback if offline
        }
      );

      unsubWeights = onSnapshot(
        doc(db, COLLECTION_INDICATOR_SETTINGS, 'super_ten_weights'),
        (snap) => {
          if (!snap.exists()) return;
          const weights = snap.data()?.dyn_weights as Record<string, number> | undefined;
          if (!weights || typeof weights !== 'object') return;
          setSuperTen((prev) => {
            if (!prev || !prev.indicators) return prev;
            const nextInds = { ...prev.indicators };
            let modified = false;
            for (const [id, w] of Object.entries(weights)) {
              if (nextInds[id] && typeof w === 'number') {
                nextInds[id] = { ...nextInds[id], dyn_weight: w };
                modified = true;
              }
            }
            return modified ? { ...prev, indicators: nextInds } : prev;
          });
        },
        () => {
          // Non-fatal fallback if offline
        }
      );
    } catch {
      // Non-fatal fallback if Firestore listener unavailable
    }

    return () => {
      if (unsubSig) unsubSig();
      if (unsubWeights) unsubWeights();
    };
  }, [activeSymbol]);

  // Combined live & closed signals
  const allSignals = useMemo(() => {
    const map = new Map<string, SyncedSignalItem>();
    [...syncedSignals, ...closedSignals].forEach((s) => map.set(s.id, s));
    return Array.from(map.values());
  }, [syncedSignals, closedSignals]);

  const telemetry = useMemo(
    () => computeIndicatorTelemetryFromKlines(activeSymbol, klines, quant65, obiEngine, superTen),
    [activeSymbol, klines, quant65, obiEngine, superTen]
  );

  const btcGuardActive = Math.abs(btc5mMovePct) > 1.5;

  const confluence = useMemo(
    () =>
      computeConfluenceConfidence(
        indicators,
        telemetry,
        regimeAutoPauseEnabled,
        btcGuardActive
      ),
    [indicators, telemetry, regimeAutoPauseEnabled, btcGuardActive]
  );

  const perIndicatorPerf = useMemo(
    () => computePerIndicatorPerformance(indicators, allSignals),
    [indicators, allSignals]
  );

  const postMortems = useMemo(
    () => buildFailedSignalPostMortems(allSignals, btc5mMovePct),
    [allSignals, btc5mMovePct]
  );

  // Persist generated Super Ten signal snapshots (LONG / SHORT / NEUTRAL / VETOED)
  useEffect(() => {
    if (!superTen || !superTen.master) return;
    void persistSignalHistory({
      symbol: superTen.symbol || activeSymbol,
      timeframe: '15m',
      statusLabel: superTen.master.status_label,
      direction: superTen.master.signal,
      scorePct: superTen.master.score_pct,
      agreeLong: superTen.master.agree_long,
      agreeShort: superTen.master.agree_short,
      directionalTotal: superTen.master.directional_total,
      vetoReasons: superTen.master.veto_reasons,
      timestampMs: superTen.ts ? (superTen.ts < 1e12 ? superTen.ts * 1000 : superTen.ts) : Date.now(),
      risk: superTen.risk ? { ...superTen.risk } : null,
      indicators: superTen.indicators ? { ...superTen.indicators } : null,
      source: 'SUPER_TEN_LIVE'
    });
  }, [superTen, activeSymbol]);

  // Persist Failed Signals & Root Cause post-mortem entries permanently
  useEffect(() => {
    if (postMortems.length === 0) return;
    void persistPostMortemLogs(postMortems);
  }, [postMortems]);

  const todayGlobalSummary = useMemo(() => {
    const todayKey = getLocalDateKey(Date.now());
    const todayList = allSignals.filter(
      (s) => s.createdAtMs > 0 && getLocalDateKey(s.createdAtMs) === todayKey
    );
    const total = todayList.length;
    const epHit = todayList.filter((s) => s.entryHit || s.highestTpHit > 0 || s.stoppedOut).length;
    const tp1Hit = todayList.filter((s) => s.highestTpHit >= 1 && !s.stoppedOut).length;
    const slHit = todayList.filter((s) => s.stoppedOut).length;
    const running = todayList.filter((s) => !s.stoppedOut && s.highestTpHit === 0).length;
    const decided = tp1Hit + slHit;
    const winRate = decided > 0 ? (tp1Hit / decided) * 100 : null;
    return { total, epHit, tp1Hit, slHit, running, winRate };
  }, [allSignals]);

  // Automatic self-correcting autoTuneIndicator pass when live SL/win counts update
  const lastAutoTuneSignatureRef = React.useRef<string>('');
  useEffect(() => {
    const slCount = allSignals.filter((s) => s.stoppedOut).length;
    const winCount = allSignals.filter((s) => s.highestTpHit >= 1 && !s.stoppedOut).length;
    const sigKey = `${slCount}:${winCount}`;
    if (lastAutoTuneSignatureRef.current === sigKey) return;
    lastAutoTuneSignatureRef.current = sigKey;

    const now = Date.now();
    const newLogs: AutoTuneLogEntry[] = [];
    let changed = false;
    const nextIndicators = indicators.map((ind) => {
      const perf = perIndicatorPerf[ind.id];
      if (!perf) return ind;
      if (ind.lastTunedAt && now - ind.lastTunedAt < 15 * 60 * 1000) return ind;
      const { updated, log } = autoTuneIndicator(ind, perf, now);
      if (log) {
        newLogs.push(log);
        changed = true;
      }
      return updated;
    });

    if (changed && newLogs.length > 0) {
      const mergedLogs = [...newLogs, ...autoTuneLogs].slice(0, 40);
      setIndicators(nextIndicators);
      setAutoTuneLogs(mergedLogs);
      persistEngineState(nextIndicators, mergedLogs, regimeAutoPauseEnabled);
    }
  }, [allSignals, indicators, perIndicatorPerf, autoTuneLogs, regimeAutoPauseEnabled, persistEngineState]);

  const handleRunAutoTune = useCallback(() => {
    const now = Date.now();
    const newLogs: AutoTuneLogEntry[] = [];
    const nextIndicators = indicators.map((ind) => {
      const perf = perIndicatorPerf[ind.id];
      if (!perf) return ind;
      const { updated, log } = autoTuneIndicator(ind, perf, now);
      if (log) newLogs.push(log);
      return updated;
    });

    if (newLogs.length > 0) {
      const mergedLogs = [...newLogs, ...autoTuneLogs].slice(0, 40);
      setIndicators(nextIndicators);
      setAutoTuneLogs(mergedLogs);
      persistEngineState(nextIndicators, mergedLogs, regimeAutoPauseEnabled);
      setTuneFeedback(
        `AI Auto-Tuned ${newLogs.length} indicator${newLogs.length > 1 ? 's' : ''}: ${newLogs[0].parameterChanged}`
      );
    } else {
      setTuneFeedback('All indicators within healthy W/R & streak thresholds.');
    }
  }, [indicators, perIndicatorPerf, autoTuneLogs, regimeAutoPauseEnabled, persistEngineState]);

  // Toggle single indicator ON/OFF
  const handleToggleIndicator = (id: IndicatorId) => {
    const next = indicators.map((ind) =>
      ind.id === id ? { ...ind, enabled: !ind.enabled } : ind
    );
    setIndicators(next);
    persistEngineState(next, autoTuneLogs, regimeAutoPauseEnabled);
  };

  // Master ALL ON / ALL OFF toggle
  const allEnabled = indicators.every((i) => i.enabled);
  const handleMasterAllToggle = () => {
    const nextEnabled = !allEnabled;
    const next = indicators.map((ind) => ({ ...ind, enabled: nextEnabled }));
    setIndicators(next);
    persistEngineState(next, autoTuneLogs, regimeAutoPauseEnabled);
  };

  // One-click preset: enable ONLY the 10 SUPER TEN indicators, disable all others
  const handleUseOnlySuperTen = () => {
    const next = indicators.map((ind) => ({
      ...ind,
      enabled: SUPER_TEN_IDS.includes(ind.id)
    }));
    setIndicators(next);
    setCollapsedGroups((prev) => ({ ...prev, 'SUPER TEN': false }));
    persistEngineState(next, autoTuneLogs, regimeAutoPauseEnabled);
    setTuneFeedback('SUPER TEN preset active (10/10 ON, all others OFF)');
    setTimeout(() => setTuneFeedback(null), 3500);
  };

  // Save tuned parameters from Detail Screen
  const handleSaveTuning = (
    id: IndicatorId,
    updates: {
      lengthPeriod: number;
      minVolumeMultiplier: number;
      smoothing: number;
      voteMultiplier: number;
    }
  ) => {
    const next = indicators.map((ind) =>
      ind.id === id
        ? {
            ...ind,
            voteMultiplier: updates.voteMultiplier,
            weight: Math.max(4, Math.round(ind.baseWeight * (updates.voteMultiplier / 3))),
            lastTunedAt: Date.now(),
            lastTunedNote: `Len ${updates.lengthPeriod} · Vol ${updates.minVolumeMultiplier.toFixed(1)}x · Vote ${updates.voteMultiplier}x`,
            params: {
              ...ind.params,
              lengthPeriod: updates.lengthPeriod,
              minVolumeMultiplier: updates.minVolumeMultiplier,
              smoothing: updates.smoothing
            }
          }
        : ind
    );
    setIndicators(next);
    persistEngineState(next, autoTuneLogs, regimeAutoPauseEnabled);
  };

  const handleToggleRegimeAutoPause = () => {
    const nextPause = !regimeAutoPauseEnabled;
    setRegimeAutoPauseEnabled(nextPause);
    persistEngineState(indicators, autoTuneLogs, nextPause);
  };

  const isSidewaysRegime = telemetry?.regime === 'Sideways / Ranging';
  const symLivePrice = getLivePrice(activeSymbol) || telemetry?.lastClose || 0;
  const hasConnectionError = Boolean(feedsError || (pollError && !isConnected && !isWebSocketActive));

  const selectedDetailIndicator = useMemo(
    () => indicators.find((i) => i.id === selectedDetailId) || null,
    [indicators, selectedDetailId]
  );

  // If user clicked an indicator card, render the Right-Screen Detail & Tuning View
  if (selectedDetailIndicator) {
    const activeSig =
      allSignals.find((s) => s.symbol === activeSymbol && !s.stoppedOut) ||
      allSignals.find((s) => s.symbol === activeSymbol) ||
      null;

    return (
      <IndicatorLiveChartModal
        indicator={selectedDetailIndicator}
        allIndicators={indicators}
        initialSymbol={activeSymbol}
        activeSignalForSymbol={activeSig}
        performance={perIndicatorPerf[selectedDetailIndicator.id]}
        postMortems={postMortems}
        autoTuneLogs={autoTuneLogs}
        btcGuardActive={btcGuardActive}
        btc5mMovePct={btc5mMovePct}
        quant65={quant65}
        obiEngine={obiEngine}
        superTen={superTen}
        onObiUpdate={(next) => setObiEngine(next)}
        onSuperTenUpdate={(next) => setSuperTen(next)}
        onSelectIndicator={(id) => setSelectedDetailId(id)}
        onToggleEnabled={handleToggleIndicator}
        onSaveTuning={handleSaveTuning}
        onClose={() => setSelectedDetailId(null)}
      />
    );
  }

  const activeCount = indicators.filter((ind) => {
    const pausedByRegime = regimeAutoPauseEnabled && isSidewaysRegime && ind.category === 'Trend';
    return ind.enabled && !pausedByRegime;
  }).length;

  const filteredIndicators = indicators.filter((ind) => {
    const perf = perIndicatorPerf[ind.id];
    const reading = telemetry?.perIndicatorState[ind.id];
    const q = searchQuery.trim().toLowerCase();
    if (selectedChip === 'Top Performers') {
      const hasHighWr = perf?.allTimeWinRatePct !== null && perf?.allTimeWinRatePct !== undefined && perf.allTimeWinRatePct >= 75;
      const hasHighLiveConf = reading?.status === 'ACTIVE' && (reading?.confidencePct ?? 0) >= 75;
      if (!hasHighWr && !hasHighLiveConf) return false;
    }
    if (
      selectedChip !== 'All' &&
      selectedChip !== 'Top Performers' &&
      ind.filterTag !== selectedChip
    ) {
      return false;
    }
    if (!q) return true;
    return (
      ind.title.toLowerCase().includes(q) ||
      ind.subtitle.toLowerCase().includes(q) ||
      ind.description.toLowerCase().includes(q)
    );
  });

  return (
    <div className="min-h-screen bg-[#080E14] text-white pb-28 px-4 pt-4 max-w-md mx-auto relative">
      {/* Top App Bar (Matches Mockup Left Screen) */}
      <header className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setCurrentScreen('home')}
            className="w-9 h-9 rounded-xl bg-[#0F1821] border border-slate-800 flex items-center justify-center text-slate-400 hover:text-white cursor-pointer shrink-0"
            aria-label="Back to Home"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <span className="text-sm font-bold tracking-tight text-white truncate">
            Amtola Crypto Signal Bot (ACSB)
          </span>
          <span className="px-1.5 py-0.5 rounded bg-amber-400 text-slate-950 text-[9px] font-black tracking-wide shrink-0">
            VIP
          </span>
        </div>

        <button
          type="button"
          onClick={() => setCurrentScreen('notifications')}
          className="w-9 h-9 rounded-xl bg-[#0F1821] border border-slate-800 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer shrink-0"
          aria-label="Notifications"
        >
          <Bell className="w-4 h-4" />
        </button>
      </header>

      <div className="mb-3">
        <PythonEngineStatusBadge externalStatus={pythonEngineStatus} />
      </div>

      {/* Indicators Header + Active Count + ALL ON / ALL OFF Button */}
      <div className="flex items-center justify-between gap-3 mb-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-white">Indicators</h1>
          <p className="text-xs text-slate-400 tabular-nums">
            {activeCount} of {indicators.length} Active
          </p>
        </div>

        <button
          type="button"
          onClick={handleMasterAllToggle}
          className="px-3 py-2 rounded-lg bg-[#0F1821] hover:bg-slate-800 border border-slate-700/80 text-[10px] font-extrabold tracking-wider text-slate-200 uppercase cursor-pointer transition-colors shrink-0"
        >
          {allEnabled ? 'ALL ON / ALL OFF' : 'ENABLE ALL'}
        </button>
      </div>

      {/* Compact 24/7 Scanner & Smart Guards Status Strip */}
      <div className="bg-[#0F1821] border border-slate-800/90 rounded-xl px-3 py-2 mb-3">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <button
            type="button"
            onClick={() => setShowGuardsDrawer((prev) => !prev)}
            className="flex items-center gap-1.5 text-left min-w-0 cursor-pointer"
          >
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
            <span className="font-bold text-emerald-400 truncate">
              LIVE 24/7 · 50 Pairs ({scanLatencyMs ?? '--'}ms)
            </span>
          </button>

          <div className="flex items-center gap-2 font-mono tabular-nums shrink-0">
            <span
              className={`font-bold ${btcGuardActive ? 'text-rose-400' : 'text-slate-300'}`}
            >
              BTC {btc5mMovePct >= 0 ? '+' : ''}
              {btc5mMovePct.toFixed(2)}%
            </span>
            <span className="text-slate-600">·</span>
            <span
              className={`font-extrabold ${
                masterConfluence
                  ? masterConfluence.masterScore >= 75
                    ? 'text-emerald-400'
                    : masterConfluence.masterScore <= -75
                    ? 'text-rose-400'
                    : 'text-cyan-300'
                  : 'text-cyan-300'
              }`}
            >
              {masterConfluence
                ? `Score ${masterConfluence.masterScore >= 0 ? '+' : ''}${masterConfluence.masterScore}`
                : `${confluence.score}% Conf`}
            </span>
            <button
              type="button"
              onClick={() => setShowGuardsDrawer((prev) => !prev)}
              className="text-slate-400 hover:text-white cursor-pointer"
              aria-label="Toggle scanner guards"
            >
              {showGuardsDrawer ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Guard Warnings if triggered */}
        {btcGuardActive && (
          <div className="mt-1.5 pt-1.5 border-t border-rose-500/30 text-[10px] text-rose-300 flex items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span>BTC 5m swing &gt;1.5% — Altcoin entries placed on HOLD</span>
          </div>
        )}
        {hasConnectionError && (
          <div className="mt-1.5 pt-1.5 border-t border-rose-500/30 text-[10px] font-bold text-rose-300">
            API Connection Error — Check Binance/Bybit feed
          </div>
        )}

        {/* Expandable Scanner, Master Confluence 56-Indicator Engine & Guards */}
        {showGuardsDrawer && (
          <div className="mt-2.5 pt-2.5 border-t border-slate-800 space-y-2.5">
            {/* Active Benchmark Pair Switcher */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex gap-1 overflow-x-auto scrollbar-none">
                {MONITORED_SYMBOLS.map((sym) => (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => setActiveSymbol(sym)}
                    className={`px-2 py-1 rounded-md text-[10px] font-bold cursor-pointer ${
                      activeSymbol === sym
                        ? 'bg-emerald-500 text-slate-950'
                        : 'bg-[#080E14] text-slate-400 hover:text-white'
                    }`}
                  >
                    {sym.replace('USDT', '')}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5 text-[10px] font-mono tabular-nums shrink-0">
                <span>{symLivePrice > 0 ? `$${formatDynamicPrice(symLivePrice)}` : '--'}</span>
                <button
                  type="button"
                  onClick={() => void fetchScannerData(activeSymbol)}
                  className="text-slate-400 hover:text-white cursor-pointer"
                  aria-label="Refresh scanner"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingFeeds ? 'animate-spin text-emerald-400' : ''}`} />
                </button>
              </div>
            </div>

            {/* 4-Agent AI Pipeline & Unified Master Confluence */}
            {(multiAgent || masterConfluence) && (
              <div className="bg-[#080E14] border border-slate-800 rounded-xl p-2.5 space-y-2">
                <div className="flex items-center justify-between text-[10px] gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-extrabold text-white">
                        Multi-Agent AI Engine
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[8px] font-mono font-bold border whitespace-nowrap shrink-0 ${
                          pythonWorkerOnline
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                            : 'bg-cyan-500/10 border-cyan-500/30 text-cyan-300'
                        }`}
                      >
                        {pythonWorkerOnline ? 'RENDER PY + NODE' : 'TS BACKUP ACTIVE'}
                      </span>
                    </div>
                    <div className="text-[9px] text-slate-400 font-mono truncate">
                      {multiAgent
                        ? `${multiAgent.agent1Regime.regime} · H ${multiAgent.agent1Regime.hurstH.toFixed(2)} · CHOP ${multiAgent.agent1Regime.chop14.toFixed(1)}`
                        : `${masterConfluence?.regime} · ADX ${masterConfluence?.adx14} · ${masterConfluence?.computeLatencyMs}ms`}
                    </div>
                  </div>
                  <div className="text-right font-mono tabular-nums">
                    <div
                      className={`text-xs font-black ${
                        (multiAgent?.agent2Gatekeeper.finalAction || masterConfluence?.action) ===
                        'STRONG BUY'
                          ? 'text-emerald-400'
                          : (multiAgent?.agent2Gatekeeper.finalAction || masterConfluence?.action) ===
                            'STRONG SELL'
                          ? 'text-rose-400'
                          : 'text-amber-300'
                      }`}
                    >
                      {multiAgent
                        ? `${multiAgent.agent2Gatekeeper.confluenceScore >= 0 ? '+' : ''}${
                            multiAgent.agent2Gatekeeper.confluenceScore
                          } · ${multiAgent.agent2Gatekeeper.finalAction}`
                        : `${(masterConfluence?.masterScore ?? 0) >= 0 ? '+' : ''}${
                            masterConfluence?.masterScore ?? 0
                          } · ${masterConfluence?.action}`}
                    </div>
                    <div className="text-[9px] text-slate-400">
                      MTF: 1H {multiAgent?.agent2Gatekeeper.mtf1hBias || masterConfluence?.mtfGate.bias1h} / 4H{' '}
                      {multiAgent?.agent2Gatekeeper.mtf4hBias || masterConfluence?.mtfGate.bias4h}
                    </div>
                  </div>
                </div>

                {/* 3 Quant Cluster Contributions */}
                <div className="space-y-1">
                  {(multiAgent?.clusters || masterConfluence?.clusters || []).map((cl) => (
                    <div
                      key={cl.clusterId}
                      className="flex items-center justify-between text-[9px] font-mono tabular-nums gap-2"
                    >
                      <span className="text-slate-300 truncate">
                        {cl.label} ({Math.round(cl.appliedWeight * 100)}%)
                      </span>
                      <span
                        className={`font-bold shrink-0 ${
                          cl.muted
                            ? 'text-slate-500'
                            : cl.weightedContribution >= 0
                            ? 'text-emerald-400'
                            : 'text-rose-400'
                        }`}
                      >
                        {cl.muted
                          ? 'MUTED (Ranging)'
                          : `${cl.weightedContribution >= 0 ? '+' : ''}${cl.weightedContribution.toFixed(1)}`}
                      </span>
                    </div>
                  ))}
                </div>

                {/* 4 Autonomous Agent Verdicts + Institutional Pro Quant Add-Ons */}
                {multiAgent && (
                  <div className="pt-1.5 border-t border-slate-800/80 space-y-1 text-[9px] font-mono tabular-nums">
                    <div className="flex items-center justify-between text-slate-300">
                      <span>Agent 2 Gatekeeper:</span>
                      <span
                        className={
                          multiAgent.agent2Gatekeeper.vetoed
                            ? 'text-rose-400 font-bold'
                            : multiAgent.agent2Gatekeeper.approved
                            ? 'text-emerald-400 font-bold'
                            : 'text-slate-400'
                        }
                      >
                        {multiAgent.agent2Gatekeeper.vetoed
                          ? `VETOED (${multiAgent.agent2Gatekeeper.vetoReasons[0] || 'Contradiction'})`
                          : multiAgent.agent2Gatekeeper.approved
                          ? 'APPROVED'
                          : 'STANDBY (<75%)'}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 text-slate-400 pt-0.5">
                      <div className="truncate">
                        OI:{' '}
                        <span className="text-cyan-300 font-bold">
                          {multiAgent.agent2Gatekeeper.oiMatrix.regime.replace(/_/g, ' ')}
                        </span>
                        {multiAgent.agent2Gatekeeper.oiMatrix.bybitOiDeltaPct !== null &&
                          ` (Bybit ${multiAgent.agent2Gatekeeper.oiMatrix.bybitOiDeltaPct >= 0 ? '+' : ''}${multiAgent.agent2Gatekeeper.oiMatrix.bybitOiDeltaPct.toFixed(1)}%)`}
                      </div>
                      <div className="text-right truncate">
                        Funding Z:{' '}
                        <span
                          className={`font-bold ${
                            Math.abs(multiAgent.agent2Gatekeeper.fundingTrap.zScore) > 2
                              ? 'text-rose-400'
                              : 'text-emerald-400'
                          }`}
                        >
                          {multiAgent.agent2Gatekeeper.fundingTrap.zScore.toFixed(2)}
                        </span>
                      </div>
                      <div className="truncate">
                        OBI:{' '}
                        <span
                          className={`font-bold ${
                            (multiAgent.agent2Gatekeeper.obi ?? 0) > 0.35
                              ? 'text-emerald-400'
                              : (multiAgent.agent2Gatekeeper.obi ?? 0) < -0.35
                              ? 'text-rose-400'
                              : 'text-slate-200'
                          }`}
                        >
                          {multiAgent.agent2Gatekeeper.obi !== null
                            ? `${multiAgent.agent2Gatekeeper.obi >= 0 ? '+' : ''}${multiAgent.agent2Gatekeeper.obi.toFixed(2)}`
                            : '--'}
                        </span>
                        {multiAgent.agent2Gatekeeper.btcDominancePct !== null &&
                          ` · BTC.D ${multiAgent.agent2Gatekeeper.btcDominancePct.toFixed(1)}%`}
                      </div>
                      <div className="text-right truncate">
                        F&amp;G:{' '}
                        <span className="text-amber-300 font-bold">
                          {multiAgent.derivativesSummary.fearGreedValue ?? '--'} (Risk{' '}
                          {multiAgent.agent4Execution.finalRiskPct}%)
                        </span>
                      </div>
                    </div>

                    {/* 6 Pro-Level Institutional Indicators (Z-Score [-1, +1]) */}
                    {Array.isArray(multiAgent.proIndicators) && multiAgent.proIndicators.length > 0 && (
                      <div className="pt-1.5 border-t border-slate-800/70 grid grid-cols-3 gap-1">
                        {multiAgent.proIndicators.map((pi) => (
                          <div
                            key={pi.id}
                            className="bg-[#0F1821] border border-slate-800/80 rounded-lg px-1.5 py-1 flex items-center justify-between gap-1"
                            title={pi.note}
                          >
                            <span className="text-[8px] text-slate-400 truncate">
                              {pi.id.replace('-2sigma', '').replace('-14', '').toUpperCase()}
                            </span>
                            <span
                              className={`text-[9px] font-bold shrink-0 ${
                                pi.zScore > 0.2
                                  ? 'text-emerald-400'
                                  : pi.zScore < -0.2
                                  ? 'text-rose-400'
                                  : 'text-slate-300'
                              }`}
                            >
                              {pi.zScore >= 0 ? '+' : ''}
                              {pi.zScore.toFixed(2)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* ATR Risk + Volatility Kill-Switch */}
                <div className="pt-1.5 border-t border-slate-800/80 flex items-center justify-between text-[9px] font-mono text-slate-400 tabular-nums">
                  <span>
                    SL ${formatDynamicPrice(multiAgent?.agent4Execution.stopLoss ?? masterConfluence!.riskLevels.stopLoss)} · TP1 $
                    {formatDynamicPrice(multiAgent?.agent4Execution.tp1 ?? masterConfluence!.riskLevels.tp1)}
                  </span>
                  <span
                    className={
                      (multiAgent?.agent4Execution.killSwitchTriggered ??
                        masterConfluence?.riskLevels.killSwitchTriggered)
                        ? 'text-rose-400 font-bold'
                        : 'text-emerald-400'
                    }
                  >
                    {(multiAgent?.agent4Execution.killSwitchTriggered ??
                      masterConfluence?.riskLevels.killSwitchTriggered)
                      ? 'KILL-SWITCH (30m)'
                      : multiAgent?.agent2Gatekeeper.liquiditySweep.bullishSweepConfirmed
                      ? 'SWEEP: BULL'
                      : multiAgent?.agent2Gatekeeper.liquiditySweep.bearishSweepConfirmed
                      ? 'SWEEP: BEAR'
                      : `CVD: ${masterConfluence?.cvdDivergence.status ?? 'OK'}`}
                  </span>
                </div>
              </div>
            )}

            {/* Market Regime + BTC Guard + Auto-Tune */}
            <div className="grid grid-cols-3 gap-1.5 text-[10px]">
              <button
                type="button"
                onClick={handleToggleRegimeAutoPause}
                className="bg-[#080E14] border border-slate-800 rounded-lg p-2 text-left cursor-pointer"
              >
                <div className="text-[9px] text-slate-400 flex items-center justify-between">
                  <span>Regime</span>
                  <span className="text-cyan-400 font-bold">
                    {regimeAutoPauseEnabled ? 'AUTO' : 'OFF'}
                  </span>
                </div>
                <div
                  className={`font-bold mt-0.5 ${
                    isSidewaysRegime ? 'text-amber-300' : 'text-emerald-400'
                  }`}
                >
                  {telemetry ? (isSidewaysRegime ? 'Sideways' : 'Trending') : '--'}
                </div>
              </button>

              <div className="bg-[#080E14] border border-slate-800 rounded-lg p-2">
                <div className="text-[9px] text-slate-400 flex items-center justify-between">
                  <span>BTC Guard</span>
                  {btcGuardActive ? (
                    <ShieldAlert className="w-3 h-3 text-rose-400" />
                  ) : (
                    <ShieldCheck className="w-3 h-3 text-emerald-400" />
                  )}
                </div>
                <div
                  className={`font-bold mt-0.5 ${
                    btcGuardActive ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {btcGuardActive ? 'ALT HOLD' : 'CLEAR'}
                </div>
              </div>

              <button
                type="button"
                onClick={handleRunAutoTune}
                className="bg-indigo-500/15 border border-indigo-500/40 rounded-lg p-2 text-left cursor-pointer"
              >
                <div className="text-[9px] text-indigo-300 flex items-center gap-1 font-bold">
                  <Sparkles className="w-2.5 h-2.5" />
                  <span>Auto-Tune</span>
                </div>
                <div className="font-bold text-white mt-0.5">Run Check</div>
              </button>
            </div>

            {/* Today's Performance Aggregate */}
            <div className="bg-[#080E14] border border-slate-800 rounded-lg p-2">
              <div className="flex items-center justify-between text-[9px] text-slate-400 mb-1.5">
                <span className="font-bold uppercase">Today&apos;s Signals Summary</span>
                <span className="font-mono font-bold text-emerald-400 tabular-nums">
                  {todayGlobalSummary.winRate !== null
                    ? `${todayGlobalSummary.winRate.toFixed(1)}% W/R`
                    : '0 Closed Today'}
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1 text-center font-mono tabular-nums text-[10px]">
                <div>
                  <div className="text-[8px] text-slate-500">Total</div>
                  <div className="font-bold text-white">{todayGlobalSummary.total}</div>
                </div>
                <div>
                  <div className="text-[8px] text-sky-400">EP</div>
                  <div className="font-bold text-sky-300">{todayGlobalSummary.epHit}</div>
                </div>
                <div>
                  <div className="text-[8px] text-emerald-400">TP1</div>
                  <div className="font-bold text-emerald-300">{todayGlobalSummary.tp1Hit}</div>
                </div>
                <div>
                  <div className="text-[8px] text-rose-400">SL</div>
                  <div className="font-bold text-rose-300">{todayGlobalSummary.slHit}</div>
                </div>
                <div>
                  <div className="text-[8px] text-amber-400">Run</div>
                  <div className="font-bold text-amber-300">{todayGlobalSummary.running}</div>
                </div>
              </div>
            </div>

            {tuneFeedback && (
              <div className="text-[10px] text-indigo-200 bg-indigo-500/10 border border-indigo-500/30 rounded-lg px-2.5 py-1.5">
                {tuneFeedback}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Search Bar (Matches Mockup) */}
      <div className="relative mb-3">
        <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search indicator name..."
          className="w-full bg-[#0D151E] border border-slate-800/90 focus:border-emerald-500/50 rounded-xl pl-10 pr-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 outline-none transition-colors"
        />
      </div>

      {/* Category Filter Chips (Matches Mockup) */}
      <div className="flex flex-wrap gap-1.5 mb-4">
        {FILTER_CHIPS.map((chip) => {
          const isActive = selectedChip === chip;
          const label = chip === 'All' ? `All (${indicators.length})` : chip;
          return (
            <button
              key={chip}
              type="button"
              onClick={() => setSelectedChip(chip)}
              className={`px-3 py-1.5 rounded-full text-[11px] font-bold cursor-pointer transition-all whitespace-nowrap ${
                isActive
                  ? 'border border-emerald-400/80 bg-emerald-500/15 text-emerald-300'
                  : 'border border-slate-800 bg-[#0F1821] text-slate-300 hover:border-slate-700 hover:text-white'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* Collapsible Indicator Groups & Sleek Card Rows */}
      <div className="space-y-4">
        {UI_GROUPS.map((group) => {
          const groupItems = filteredIndicators.filter((i) => i.uiGroup === group);
          if (groupItems.length === 0) return null;
          const activeInGroup = groupItems.filter((i) => {
            const pausedByRegime = regimeAutoPauseEnabled && isSidewaysRegime && i.category === 'Trend';
            return i.enabled && !pausedByRegime;
          }).length;
          const isCollapsed = Boolean(collapsedGroups[group]);

          const isSuperTen = group === 'SUPER TEN';
          const master = superTen?.master;
          const risk = superTen?.risk;
          const masterLabel = master?.status_label || 'NEUTRAL';
          const masterScore = master ? master.score_pct : 0;
          const agreeCount = master
            ? Math.max(master.agree_long, master.agree_short)
            : 0;
          const masterBadgeClass =
            masterLabel === 'LONG'
              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
              : masterLabel === 'SHORT'
              ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
              : masterLabel === 'VETOED'
              ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
              : 'bg-slate-700/40 text-slate-300 border-slate-600/50';
          const isOnlySuperTenActive =
            isSuperTen &&
            indicators.every((i) =>
              SUPER_TEN_IDS.includes(i.id) ? i.enabled : !i.enabled
            );

          return (
            <section key={group}>
              {isSuperTen ? (
                <div className="rounded-2xl border border-emerald-500/45 bg-gradient-to-r from-emerald-500/12 via-cyan-500/10 to-[#0F1821] p-2.5 mb-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setCollapsedGroups((prev) => ({ ...prev, [group]: !prev[group] }))
                      }
                      className="flex items-center gap-1.5 text-left min-w-0 flex-1 cursor-pointer"
                    >
                      <span className="inline-flex items-center justify-center w-5 h-5 rounded-md bg-emerald-500/20 border border-emerald-400/40 shrink-0">
                        <Zap className="w-3 h-3 text-emerald-300" />
                      </span>
                      <span className="text-[11px] font-extrabold tracking-wider uppercase text-emerald-200 truncate">
                        {group} ({activeInGroup}/{groupItems.length} ON)
                      </span>
                      {isCollapsed ? (
                        <ChevronDown className="w-4 h-4 text-emerald-300/80 shrink-0" />
                      ) : (
                        <ChevronUp className="w-4 h-4 text-emerald-300/80 shrink-0" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={handleUseOnlySuperTen}
                      className={`shrink-0 min-h-[30px] px-2.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                        isOnlySuperTenActive
                          ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-200'
                          : 'bg-[#0B1218] border-cyan-400/40 text-cyan-200 hover:bg-cyan-500/15'
                      }`}
                    >
                      {isOnlySuperTenActive ? 'Super Ten Only ✓' : 'Use Only Super Ten'}
                    </button>
                  </div>

                  {/* Live Master Confluence Score & Dynamic Risk Preview */}
                  <div className="mt-2 pt-2 border-t border-emerald-500/20 flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold border ${masterBadgeClass}`}
                      >
                        {master
                          ? masterLabel === 'VETOED'
                            ? `VETOED (${masterScore >= 0 ? '+' : ''}${masterScore.toFixed(0)}%)`
                            : `${masterScore >= 0 ? '+' : ''}${masterScore.toFixed(0)}% ${masterLabel}`
                          : 'LOADING...'}
                      </span>
                      {master && (
                        <span className="text-[10px] text-slate-300 font-semibold">
                          {agreeCount}/{master.directional_total} agree
                        </span>
                      )}
                      {master?.veto_reasons && master.veto_reasons.length > 0 && (
                        <span className="text-[9px] text-amber-300 font-mono truncate max-w-[130px]">
                          {master.veto_reasons[0]}
                        </span>
                      )}
                    </div>

                    {risk && risk.sl_price > 0 && (
                      <div className="flex items-center gap-2 text-[9px] font-mono text-slate-300">
                        <span className="text-rose-300">
                          SL {formatDynamicPrice(risk.sl_price)}
                        </span>
                        <span className="text-emerald-300">
                          TP1 {formatDynamicPrice(risk.tp1_price)}
                        </span>
                        <span className="text-cyan-300">
                          TP2 {formatDynamicPrice(risk.tp2_price)}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedGroups((prev) => ({ ...prev, [group]: !prev[group] }))
                  }
                  className="w-full flex items-center justify-between text-[11px] font-bold tracking-wider uppercase text-slate-300 mb-2 cursor-pointer py-1"
                >
                  <span>
                    {group} ({activeInGroup}/{groupItems.length} ON)
                  </span>
                  {isCollapsed ? (
                    <ChevronDown className="w-4 h-4 text-slate-400" />
                  ) : (
                    <ChevronUp className="w-4 h-4 text-slate-400" />
                  )}
                </button>
              )}

              {!isCollapsed && (
                <div className="space-y-2.5">
                  {groupItems.map((ind) => {
                    const perf = perIndicatorPerf[ind.id];
                    const reading = telemetry?.perIndicatorState[ind.id];
                    const isUnavailable = reading?.status === 'DATA_UNAVAILABLE';
                    const pausedByRegime =
                      regimeAutoPauseEnabled && isSidewaysRegime && ind.category === 'Trend';
                    const isPaused = !ind.enabled || pausedByRegime;
                    const liveConf = reading?.confidencePct !== null && reading?.confidencePct !== undefined
                      ? Math.round(reading.confidencePct)
                      : 0;
                    const hasClosedTrades = perf?.allTimeWinRatePct !== null && perf?.allTimeWinRatePct !== undefined;
                    const ringPct = isUnavailable
                      ? 0
                      : hasClosedTrades
                      ? Math.round(perf!.allTimeWinRatePct!)
                      : liveConf;
                    const todayDisplay =
                      perf?.todayWinRatePct !== null && perf?.todayWinRatePct !== undefined
                        ? `${perf.todayWinRatePct.toFixed(1)}% W/R`
                        : isUnavailable
                        ? 'DATA_UNAVAILABLE'
                        : `Conf ${liveConf}%`;
                    const tpCount = perf?.todayTp1Hit || 0;
                    const slCount = perf?.todaySlHit || 0;
                    const totalTriggered = perf?.allTimeTotalTrades || 0;

                    const radius = 19;
                    const circumference = 2 * Math.PI * radius;
                    const offset = circumference * (1 - Math.min(100, Math.max(0, ringPct)) / 100);
                    const ringColor = isPaused || isUnavailable
                      ? '#64748B'
                      : reading?.bias === 'BULLISH'
                      ? '#10B981'
                      : reading?.bias === 'BEARISH'
                      ? '#F43F5E'
                      : '#F59E0B';

                    const cardFailures = postMortems.filter((pm) => pm.indicatorId === ind.id);
                    const isFailuresOpen = Boolean(expandedFailures[ind.id]);

                    return (
                      <div
                        key={ind.id}
                        className={`rounded-2xl border bg-[#0F1821] transition-all ${
                          isPaused
                            ? 'opacity-55 border-slate-800/60'
                            : 'border-slate-800/90 hover:border-emerald-500/45'
                        }`}
                      >
                        <div
                          onClick={() => setSelectedDetailId(ind.id)}
                          className="flex items-center justify-between gap-2.5 px-3 py-2.5 cursor-pointer"
                        >
                          {/* Left: Circular Confidence / Real Win-Rate Ring */}
                          <div className="relative w-12 h-12 shrink-0 flex items-center justify-center">
                            <svg className="w-12 h-12 -rotate-90" viewBox="0 0 48 48">
                              <circle
                                cx="24"
                                cy="24"
                                r={radius}
                                fill="none"
                                stroke="rgba(51,65,85,0.45)"
                                strokeWidth="3.8"
                              />
                              <circle
                                cx="24"
                                cy="24"
                                r={radius}
                                fill="none"
                                stroke={ringColor}
                                strokeWidth="3.8"
                                strokeLinecap="round"
                                strokeDasharray={circumference}
                                strokeDashoffset={offset}
                              />
                            </svg>
                            <span className="absolute text-[10px] font-extrabold font-mono text-white tabular-nums">
                              {isUnavailable ? 'N/A' : `${ringPct}%`}
                            </span>
                          </div>

                          {/* Middle: Indicator Name + Live Real Reading / Dynamic Weight */}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <h3 className="text-[13px] font-extrabold text-white truncate">
                                {ind.title}
                              </h3>
                              {!ind.enabled ? (
                                <span className="text-[9px] font-black text-slate-300 bg-slate-700/80 px-1.5 py-0.2 rounded uppercase shrink-0">
                                  PAUSED
                                </span>
                              ) : isUnavailable ? (
                                <span className="text-[8px] font-black text-amber-300 bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.2 rounded uppercase shrink-0">
                                  DATA_UNAVAILABLE
                                </span>
                              ) : pausedByRegime ? (
                                <span className="text-[9px] font-black text-amber-300 bg-amber-500/15 px-1.5 py-0.2 rounded uppercase shrink-0">
                                  CHOP
                                </span>
                              ) : null}
                            </div>

                            <div className="text-[10px] text-slate-400 truncate mt-0.5">
                              {reading?.readingLabel || ind.subtitle}
                            </div>

                            <div className="text-[10px] text-slate-400 font-mono tabular-nums truncate mt-0.5">
                              {todayDisplay} · DynWt {(reading?.dynamicWeight ?? (ind.id === 'ml_obi_dom' ? 1.0 : 0.5)).toFixed(2)} · {tpCount} TP / {slCount} SL ({totalTriggered})
                            </div>
                          </div>

                          {/* Right: Mini Dual-Line Sparkline + Master Toggle Switch */}
                          <div className="flex items-center gap-2 shrink-0">
                            <MiniSparkline sparkline={reading?.sparkline} paused={isPaused || isUnavailable} />

                            <button
                              type="button"
                              role="switch"
                              aria-checked={ind.enabled}
                              aria-label={`Toggle ${ind.title}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleIndicator(ind.id);
                              }}
                              className={`w-11 h-6 rounded-full transition-colors relative p-0.5 cursor-pointer shrink-0 ${
                                ind.enabled
                                  ? 'bg-emerald-400 shadow-sm shadow-emerald-400/40'
                                  : 'bg-slate-700'
                              }`}
                            >
                              <div
                                className={`w-5 h-5 rounded-full bg-white transition-transform shadow ${
                                  ind.enabled ? 'translate-x-5' : 'translate-x-0'
                                }`}
                              />
                            </button>
                          </div>
                        </div>

                        {/* Subtle Footer Action Row for Collapsible Failure Analysis & AI Tuning Note */}
                        {(cardFailures.length > 0 || ind.autoTunedStatus === 'TIGHTENED') && (
                          <div className="px-3 pb-2 pt-1 border-t border-slate-800/60 flex items-center justify-between text-[10px]">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedFailures((prev) => ({
                                  ...prev,
                                  [ind.id]: !prev[ind.id]
                                }));
                              }}
                              className="flex items-center gap-1 text-rose-300/90 hover:text-rose-200 font-semibold cursor-pointer"
                            >
                              <AlertTriangle className="w-3 h-3" />
                              <span>Failed Signals &amp; Root Cause ({cardFailures.length})</span>
                              {isFailuresOpen ? (
                                <ChevronUp className="w-3 h-3" />
                              ) : (
                                <ChevronDown className="w-3 h-3" />
                              )}
                            </button>

                            <span className="text-slate-400 flex items-center gap-1 font-mono">
                              <Sliders className="w-3 h-3 text-emerald-400" />
                              {ind.voteMultiplier}x
                            </span>
                          </div>
                        )}

                        {isFailuresOpen && (
                          <div className="px-3 pb-3 space-y-1.5">
                            {cardFailures.length === 0 ? (
                              <div className="text-[10px] text-emerald-300 bg-[#080E14] rounded-lg p-2">
                                Zero recent SL hits recorded for this indicator.
                              </div>
                            ) : (
                              cardFailures.slice(0, 3).map((pm) => (
                                <div
                                  key={pm.id}
                                  className="bg-[#080E14] border border-rose-500/25 rounded-xl p-2 text-[10px]"
                                >
                                  <div className="flex items-center justify-between font-mono tabular-nums mb-0.5">
                                    <span className="font-bold text-white">
                                      {pm.pair} · {pm.timeframe} · {pm.direction}
                                    </span>
                                    <span className="text-rose-400 font-bold">
                                      -{pm.slRoiPct.toFixed(1)}% SL
                                    </span>
                                  </div>
                                  <div className="text-[9px] text-rose-300 font-bold">
                                    {pm.rootCauseTag}
                                  </div>
                                  <div className="text-[9px] text-slate-400 leading-snug">
                                    EP ${formatDynamicPrice(pm.entryPrice)} · SL $
                                    {formatDynamicPrice(pm.stopLossPrice)} — {pm.diagnosticNote}
                                  </div>
                                </div>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}

        {filteredIndicators.length === 0 && (
          <div className="bg-[#0F1821] border border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-400">
            No indicators match &ldquo;{searchQuery || selectedChip}&rdquo;.
          </div>
        )}
      </div>
    </div>
  );
};
