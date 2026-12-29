import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  ArrowDownRight,
  Search,
  Bell,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  Sparkles,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sliders
} from 'lucide-react';
import { ScreenType } from '../types';
import { useSignalSync, SyncedSignalItem, formatDynamicPrice } from '../context/SignalSyncContext';
import { useAppData } from '../context/AppDataContext';
import { getDhakaDateKey } from '../utils/tradeOutcome';
import {
  IndicatorConfig,
  IndicatorId,
  IndicatorUiGroup,
  IndicatorFilterTag,
  IndicatorSparkline,
  AutoTuneLogEntry,
  computeIndicatorTelemetryFromKlines,
  computeConfluenceConfidence,
  computePerIndicatorPerformance,
  buildFailedSignalPostMortems,
  autoTuneIndicator
} from '../services/indicatorEngine';
import { IndicatorLiveChartModal } from './IndicatorLiveChartModal';
import { persistPostMortemLogs } from '../services/permanentPersistence';

interface InstitutionalTerminalProps {
  setCurrentScreen: (screen: ScreenType) => void;
  onOpenDeltaRiver?: (symbol?: string, side?: 'LONG' | 'SHORT') => void;
}

type PrimaryFilterTab = 'All' | 'LONG' | 'SHORT' | 'Ready Now' | 'Top Performers';
type TagFilter = 'All' | IndicatorFilterTag;

const PRIMARY_TABS: PrimaryFilterTab[] = [
  'All',
  'LONG',
  'SHORT',
  'Ready Now',
  'Top Performers'
];

const TAG_FILTERS: TagFilter[] = [
  'All',
  'Trend',
  'Oscillators',
  'Orderflow',
  'SMC',
  'Quant ML'
];

const UI_GROUPS: IndicatorUiGroup[] = ['LONG SEQUENCE', 'SHORT SEQUENCE'];

const MONITORED_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'SUIUSDT'];

function getLocalDateKey(ms: number): string {
  return getDhakaDateKey(ms);
}

const MiniSparkline: React.FC<{
  sparkline?: IndicatorSparkline;
  paused: boolean;
  sequenceSide: 'LONG' | 'SHORT';
}> = ({ sparkline, paused, sequenceSide }) => {
  const w = 48;
  const h = 24;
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

  const primaryStroke = paused
    ? '#64748B'
    : sequenceSide === 'LONG'
    ? '#10B981'
    : '#F43F5E';

  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="shrink-0 overflow-visible">
      <polyline
        fill="none"
        stroke={paused ? '#475569' : '#64748B'}
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={toPts(p2)}
        opacity={0.75}
      />
      <polyline
        fill="none"
        stroke={primaryStroke}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={toPts(p1)}
      />
    </svg>
  );
};

export const IndicatorsScreen: React.FC<InstitutionalTerminalProps> = ({ setCurrentScreen, onOpenDeltaRiver }) => {
  const {
    syncedSignals,
    closedSignals,
    getLivePrice,
    pollError,
    isConnected,
    isWebSocketActive
  } = useSignalSync();

  const {
    indicators,
    setIndicators,
    autoTuneLogs,
    setAutoTuneLogs,
    regimeAutoPauseEnabled,
    setRegimeAutoPauseEnabled,
    persistIndicatorEngineState: persistEngineState,
    activeSymbol,
    setActiveSymbol,
    klines,
    btc5mMovePct,
    quant65,
    obiEngine,
    setObiEngine,
    superTen,
    setSuperTen,
    loadingFeeds,
    feedsError,
    refreshIndicatorFeeds: fetchScannerData,
    forwardStatus
  } = useAppData();

  const [primaryTab, setPrimaryTab] = useState<PrimaryFilterTab>('All');
  const [tagFilter, setTagFilter] = useState<TagFilter>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [expandedFailures, setExpandedFailures] = useState<Record<string, boolean>>({});
  const [selectedDetailId, setSelectedDetailId] = useState<IndicatorId | null>(null);
  const [showGuardsDrawer, setShowGuardsDrawer] = useState<boolean>(false);
  const [tuneFeedback, setTuneFeedback] = useState<string | null>(null);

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
  }, [allSignals, indicators, perIndicatorPerf, autoTuneLogs, regimeAutoPauseEnabled, persistEngineState, setIndicators, setAutoTuneLogs]);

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
        `Auto-Tuned ${newLogs.length} indicator${newLogs.length > 1 ? 's' : ''}: ${newLogs[0].parameterChanged}`
      );
    } else {
      setTuneFeedback('All indicators within healthy W/R & streak thresholds.');
    }
  }, [indicators, perIndicatorPerf, autoTuneLogs, regimeAutoPauseEnabled, persistEngineState, setIndicators, setAutoTuneLogs]);

  const handleToggleIndicator = (id: IndicatorId) => {
    const next = indicators.map((ind) =>
      ind.id === id ? { ...ind, enabled: !ind.enabled } : ind
    );
    setIndicators(next);
    persistEngineState(next, autoTuneLogs, regimeAutoPauseEnabled);
  };

  const allEnabled = indicators.every((i) => i.enabled);
  const handleMasterAllToggle = () => {
    const nextEnabled = !allEnabled;
    const next = indicators.map((ind) => ({ ...ind, enabled: nextEnabled }));
    setIndicators(next);
    persistEngineState(next, autoTuneLogs, regimeAutoPauseEnabled);
  };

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
  const symLivePrice = getLivePrice(activeSymbol) || telemetry?.lastClose || quant65?.lastClose || 0;
  const hasConnectionError = Boolean(feedsError || (pollError && !isConnected && !isWebSocketActive));

  const selectedDetailIndicator = useMemo(
    () => indicators.find((i) => i.id === selectedDetailId) || null,
    [indicators, selectedDetailId]
  );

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

  const longTotalCount = indicators.filter((i) => i.sequenceSide === 'LONG').length;
  const shortTotalCount = indicators.filter((i) => i.sequenceSide === 'SHORT').length;

  const activeCount = indicators.filter((ind) => {
    const pausedByRegime = regimeAutoPauseEnabled && isSidewaysRegime && ind.category === 'Trend';
    return ind.enabled && !pausedByRegime;
  }).length;

  // Order-flow/CVD/VPVR (LONG #18 of_cvd, SHORT #20 of_delta_slope, #22 of_vpvr),
  // DOM/L2 liquidity (SHORT #32 ml_obi_dom), and Funding/OI (LONG #24 ml_oi_regime, SHORT #31 ml_funding_skew)
  // are delegated to DeltaRiver, Bookmap, and CoinGlass. Sequence scorePct weights strictly over remaining active TA/Trend/Risk filters.
  const computeActiveSeqSummary = (side: 'LONG' | 'SHORT') => {
    const seqInds = indicators.filter((i) => i.sequenceSide === side);
    let passed = 0;
    let waiting = 0;
    let blocked = 0;
    let unavailable = 0;
    let activeWeightSum = 0;
    let passWeightSum = 0;
    let vetoPenaltySum = 0;

    seqInds.forEach((ind) => {
      const pausedByRegime = regimeAutoPauseEnabled && isSidewaysRegime && ind.category === 'Trend';
      const reading = telemetry?.perIndicatorState[ind.id];
      const st = reading?.sequenceStatus;
      if (st === 'UNAVAILABLE') {
        unavailable++;
        return;
      }
      if (!ind.enabled || pausedByRegime) {
        return;
      }
      const w = Math.max(0.1, ind.weight * (ind.voteMultiplier / 3) * (reading?.dynamicWeight ?? 0.5));
      activeWeightSum += w;
      if (st === 'PASS') {
        passed++;
        passWeightSum += w;
      } else if (st === 'VETO') {
        blocked++;
        vetoPenaltySum += w * 0.45;
      } else {
        waiting++;
      }
    });

    const rawScorePct = activeWeightSum > 0 ? ((passWeightSum - vetoPenaltySum) / activeWeightSum) * 100 : 0;
    const scorePct = Math.max(0, Math.min(100, Math.round(rawScorePct)));
    const qSeq = side === 'LONG' ? quant65?.longSequence : quant65?.shortSequence;
    return {
      direction: side,
      scorePct,
      passedCount: passed,
      waitingCount: waiting,
      blockedCount: blocked,
      unavailableCount: unavailable,
      totalCount: seqInds.length,
      action: blocked > 0 ? ('BLOCKED' as const) : scorePct >= 75 ? ('SIGNAL_READY' as const) : ('BUILDING' as const),
      vetoReasons: (qSeq?.vetoReasons ?? []) as string[],
      topPassingNames: (qSeq?.topPassingNames ?? []) as string[]
    };
  };

  const longSeqSummary = useMemo(
    () => computeActiveSeqSummary('LONG'),
    [quant65, indicators, telemetry, regimeAutoPauseEnabled, isSidewaysRegime]
  );

  const shortSeqSummary = useMemo(
    () => computeActiveSeqSummary('SHORT'),
    [quant65, indicators, telemetry, regimeAutoPauseEnabled, isSidewaysRegime]
  );

  const filteredIndicators = indicators.filter((ind) => {
    const perf = perIndicatorPerf[ind.id];
    const reading = telemetry?.perIndicatorState[ind.id];
    const q = searchQuery.trim().toLowerCase();

    if (primaryTab === 'LONG' && ind.sequenceSide !== 'LONG') return false;
    if (primaryTab === 'SHORT' && ind.sequenceSide !== 'SHORT') return false;
    if (primaryTab === 'Ready Now') {
      const isPass =
        reading?.sequenceStatus === 'PASS' ||
        (!reading?.sequenceStatus && (reading?.confidencePct ?? 0) >= 65);
      if (!isPass) return false;
    }
    if (primaryTab === 'Top Performers') {
      const hasHighWr =
        perf?.allTimeWinRatePct !== null &&
        perf?.allTimeWinRatePct !== undefined &&
        perf.allTimeWinRatePct >= 70;
      const hasHighLiveConf = reading?.status === 'ACTIVE' && (reading?.confidencePct ?? 0) >= 75;
      if (!hasHighWr && !hasHighLiveConf) return false;
    }
    if (tagFilter !== 'All' && ind.filterTag !== tagFilter) return false;

    if (!q) return true;
    return (
      ind.title.toLowerCase().includes(q) ||
      ind.subtitle.toLowerCase().includes(q) ||
      ind.description.toLowerCase().includes(q)
    );
  });

  const getSequenceActionTextColor = (action: 'SIGNAL_READY' | 'BUILDING' | 'BLOCKED', side: 'LONG' | 'SHORT') => {
    if (action === 'SIGNAL_READY') return side === 'LONG' ? 'text-emerald-400' : 'text-rose-400';
    if (action === 'BLOCKED') return 'text-rose-400';
    return 'text-amber-300';
  };

  const getSequenceActionLabel = (action: 'SIGNAL_READY' | 'BUILDING' | 'BLOCKED') => {
    if (action === 'SIGNAL_READY') return 'SIGNAL READY';
    if (action === 'BLOCKED') return 'VETOED';
    return 'SCANNING';
  };

  return (
    <div className="min-h-screen bg-[#080E14] text-white pb-28 px-4 pt-4 max-w-md mx-auto relative">
      {/* Top App Bar */}
      <header className="flex items-center justify-between mb-3.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setCurrentScreen('home')}
            className="w-9 h-9 rounded-xl bg-[#0F1821] border border-slate-800 flex items-center justify-center text-slate-400 hover:text-white cursor-pointer shrink-0"
            aria-label="Back to Home"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-[15px] font-extrabold tracking-tight text-white truncate">
              Signal Sequences
            </h1>
            <p className="text-[11px] text-slate-400 font-mono tabular-nums">
              {activeCount} / {indicators.length} Active · {longTotalCount} Long · {shortTotalCount} Short
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleMasterAllToggle}
            className="px-2.5 py-1.5 rounded-lg bg-[#0F1821] hover:bg-slate-800 border border-slate-700/80 text-[10px] font-bold tracking-wide text-slate-200 uppercase cursor-pointer transition-colors"
          >
            {allEnabled ? 'All On' : 'Enable All'}
          </button>
          <button
            type="button"
            onClick={() => setCurrentScreen('notifications')}
            className="w-9 h-9 rounded-xl bg-[#0F1821] border border-slate-800 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer"
            aria-label="Notifications"
          >
            <Bell className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Benchmark Pair Selector + Market Guards Strip */}
      <div className="bg-[#0F1821] border border-slate-800/90 rounded-xl px-3 py-2.5 mb-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 overflow-x-auto scrollbar-none">
            {MONITORED_SYMBOLS.map((sym) => (
              <button
                key={sym}
                type="button"
                onClick={() => setActiveSymbol(sym)}
                className={`px-2 py-1 rounded-md text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                  activeSymbol === sym
                    ? 'bg-slate-200 text-slate-950'
                    : 'bg-[#080E14] text-slate-400 hover:text-white'
                }`}
              >
                {sym.replace('USDT', '')}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 font-mono tabular-nums text-[11px] shrink-0">
            <span className="font-bold text-white">
              {symLivePrice > 0 ? `$${formatDynamicPrice(symLivePrice)}` : '--'}
            </span>
            <button
              type="button"
              onClick={() => void fetchScannerData(activeSymbol)}
              className="text-slate-400 hover:text-white cursor-pointer"
              aria-label="Refresh market feed"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingFeeds ? 'animate-spin text-emerald-400' : ''}`} />
            </button>
          </div>
        </div>

        <div className="mt-2 pt-2 border-t border-slate-800/70 flex items-center justify-between text-[10px] font-mono tabular-nums">
          <div className="flex items-center gap-2 min-w-0 truncate text-slate-300">
            <span className={isSidewaysRegime ? 'text-amber-300' : 'text-emerald-400'}>
              {quant65?.regime ? quant65.regime.replace('_', ' ') : isSidewaysRegime ? 'RANGING' : 'TRENDING'}
            </span>
            <span className="text-slate-600">·</span>
            <span className={btcGuardActive ? 'text-rose-400 font-bold' : 'text-slate-400'}>
              BTC 5m {btc5mMovePct >= 0 ? '+' : ''}{btc5mMovePct.toFixed(2)}%
            </span>
            <span className="text-slate-600">·</span>
            <span className="text-slate-400">
              Conf {confluence.score}%
            </span>
          </div>

          <button
            type="button"
            onClick={() => setShowGuardsDrawer((prev) => !prev)}
            className="text-slate-400 hover:text-white flex items-center gap-1 cursor-pointer shrink-0"
          >
            <span>Guards</span>
            {showGuardsDrawer ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>

        {btcGuardActive && (
          <div className="mt-2 pt-1.5 border-t border-rose-500/30 text-[10px] text-rose-300 flex items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span>BTC 5m volatility spike &gt;1.5% — Altcoin entries placed on hold</span>
          </div>
        )}
        {hasConnectionError && (
          <div className="mt-2 pt-1.5 border-t border-rose-500/30 text-[10px] font-semibold text-rose-300">
            Feed sync delayed — retrying multi-exchange klines
          </div>
        )}

        {showGuardsDrawer && (
          <div className="mt-2.5 pt-2.5 border-t border-slate-800 space-y-2.5">
            <div className="grid grid-cols-3 gap-1.5 text-[10px]">
              <button
                type="button"
                onClick={handleToggleRegimeAutoPause}
                className="bg-[#080E14] border border-slate-800 rounded-lg p-2 text-left cursor-pointer"
              >
                <div className="text-[9px] text-slate-400 flex items-center justify-between">
                  <span>Chop Pause</span>
                  <span className="text-cyan-400 font-bold">
                    {regimeAutoPauseEnabled ? 'ON' : 'OFF'}
                  </span>
                </div>
                <div className={`font-bold mt-0.5 ${isSidewaysRegime ? 'text-amber-300' : 'text-emerald-400'}`}>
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
                <div className={`font-bold mt-0.5 ${btcGuardActive ? 'text-rose-400' : 'text-emerald-400'}`}>
                  {btcGuardActive ? 'HOLD' : 'CLEAR'}
                </div>
              </div>

              <button
                type="button"
                onClick={handleRunAutoTune}
                className="bg-[#080E14] border border-indigo-500/40 rounded-lg p-2 text-left cursor-pointer hover:border-indigo-400"
              >
                <div className="text-[9px] text-indigo-300 flex items-center gap-1 font-bold">
                  <Sparkles className="w-2.5 h-2.5" />
                  <span>Auto-Tune</span>
                </div>
                <div className="font-bold text-white mt-0.5">Optimize</div>
              </button>
            </div>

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
                  <div className="text-[8px] text-emerald-400">TP5.5</div>
                  <div className="font-bold text-emerald-300">{todayGlobalSummary.tp1Hit}</div>
                </div>
                <div>
                  <div className="text-[8px] text-rose-400">SL8</div>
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

      {/* Dual Asymmetric Sequence Overview Cards (LONG vs SHORT) */}
      <div className="grid grid-cols-2 gap-2.5 mb-3.5">
        {/* LONG SEQUENCE Summary Card */}
        <button
          type="button"
          onClick={() => setPrimaryTab(primaryTab === 'LONG' ? 'All' : 'LONG')}
          className={`text-left rounded-2xl border p-3 transition-colors cursor-pointer ${
            primaryTab === 'LONG'
              ? 'bg-emerald-950/30 border-emerald-500/70'
              : 'bg-[#0F1821] border-slate-800/90 hover:border-emerald-500/40'
          }`}
        >
          <div className="flex items-center justify-between gap-1 mb-1">
            <span className="text-[10px] font-extrabold tracking-wider uppercase text-emerald-400 flex items-center gap-1">
              <ArrowUpRight className="w-3.5 h-3.5" />
              LONG SEQ ({longTotalCount})
            </span>
            <span className="text-base font-black font-mono tabular-nums text-white">
              {longSeqSummary.scorePct}%
            </span>
          </div>
          <div
            className={`text-[10px] font-extrabold tracking-wide mb-1 ${getSequenceActionTextColor(
              longSeqSummary.action,
              'LONG'
            )}`}
          >
            {getSequenceActionLabel(longSeqSummary.action)}
          </div>
          <div className="text-[10px] font-mono tabular-nums text-slate-400">
            <span className="text-emerald-400">{longSeqSummary.passedCount} PASS</span>
            {' · '}
            <span>{longSeqSummary.waitingCount} WAIT</span>
            {longSeqSummary.blockedCount > 0 && (
              <>
                {' · '}
                <span className="text-rose-400">{longSeqSummary.blockedCount} VETO</span>
              </>
            )}
          </div>
          {longSeqSummary.vetoReasons[0] ? (
            <div className="text-[9px] text-rose-300 truncate mt-1">
              {longSeqSummary.vetoReasons[0]}
            </div>
          ) : longSeqSummary.topPassingNames[0] ? (
            <div className="text-[9px] text-slate-400 truncate mt-1">
              Top: {longSeqSummary.topPassingNames.slice(0, 2).join(', ')}
            </div>
          ) : null}
        </button>

        {/* SHORT SEQUENCE Summary Card */}
        <button
          type="button"
          onClick={() => setPrimaryTab(primaryTab === 'SHORT' ? 'All' : 'SHORT')}
          className={`text-left rounded-2xl border p-3 transition-colors cursor-pointer ${
            primaryTab === 'SHORT'
              ? 'bg-rose-950/30 border-rose-500/70'
              : 'bg-[#0F1821] border-slate-800/90 hover:border-rose-500/40'
          }`}
        >
          <div className="flex items-center justify-between gap-1 mb-1">
            <span className="text-[10px] font-extrabold tracking-wider uppercase text-rose-400 flex items-center gap-1">
              <ArrowDownRight className="w-3.5 h-3.5" />
              SHORT SEQ ({shortTotalCount})
            </span>
            <span className="text-base font-black font-mono tabular-nums text-white">
              {shortSeqSummary.scorePct}%
            </span>
          </div>
          <div
            className={`text-[10px] font-extrabold tracking-wide mb-1 ${getSequenceActionTextColor(
              shortSeqSummary.action,
              'SHORT'
            )}`}
          >
            {getSequenceActionLabel(shortSeqSummary.action)}
          </div>
          <div className="text-[10px] font-mono tabular-nums text-slate-400">
            <span className="text-rose-400">{shortSeqSummary.passedCount} PASS</span>
            {' · '}
            <span>{shortSeqSummary.waitingCount} WAIT</span>
            {shortSeqSummary.blockedCount > 0 && (
              <>
                {' · '}
                <span className="text-rose-300">{shortSeqSummary.blockedCount} VETO</span>
              </>
            )}
          </div>
          {shortSeqSummary.vetoReasons[0] ? (
            <div className="text-[9px] text-rose-300 truncate mt-1">
              {shortSeqSummary.vetoReasons[0]}
            </div>
          ) : shortSeqSummary.topPassingNames[0] ? (
            <div className="text-[9px] text-slate-400 truncate mt-1">
              Top: {shortSeqSummary.topPassingNames.slice(0, 2).join(', ')}
            </div>
          ) : null}
        </button>
      </div>

      {/* Official DeltaRiver Native Suite Launcher for BOTH LONG (L) & SHORT (S) Categories */}
      <div className="mb-3 rounded-xl bg-[#0F1622] border border-sky-500/35 px-3 py-2 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] font-extrabold uppercase tracking-wider text-sky-300 truncate">
            DeltaRiver Order Flow ({activeSymbol})
          </div>
          <div className="text-[9px] text-slate-400 font-mono truncate">
            Cluster · VP · CVD · DOM · Heatmap · MultiView · Shadow
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (onOpenDeltaRiver) onOpenDeltaRiver(activeSymbol, 'LONG');
              else setCurrentScreen('deltariver');
            }}
            className="px-2 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-[9px] font-bold cursor-pointer"
          >
            L Flow
          </button>
          <button
            type="button"
            onClick={() => {
              if (onOpenDeltaRiver) onOpenDeltaRiver(activeSymbol, 'SHORT');
              else setCurrentScreen('deltariver');
            }}
            className="px-2 py-1 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 text-[9px] font-bold cursor-pointer"
          >
            S Flow
          </button>
        </div>
      </div>

      {/* Same-Pair Mutual Exclusion Lock Status for Selected Coin */}
      {(() => {
        const symUpper = activeSymbol.toUpperCase();
        const openOnCoin = syncedSignals.find((s) => s.symbol.toUpperCase() === symUpper);
        const scannerVerdict = Array.isArray(forwardStatus?.verdicts)
          ? forwardStatus.verdicts.find((v: any) => String(v?.symbol || '').toUpperCase() === symUpper)
          : null;
        const lockBadge: string | null =
          scannerVerdict?.lockBadge ||
          (openOnCoin ? `BLOCKED: Active ${openOnCoin.direction}` : null);
        if (!lockBadge) return null;
        const isConflict = lockBadge === 'CONFLICT_SKIPPED';
        return (
          <div
            className={`mb-2.5 rounded-xl border px-3 py-2 flex items-center justify-between gap-2 text-[10px] font-mono ${
              isConflict
                ? 'bg-amber-950/20 border-amber-500/35 text-amber-300'
                : 'bg-rose-950/20 border-rose-500/35 text-rose-300'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              <span className="font-bold truncate">{lockBadge}</span>
            </div>
            <span className="text-[9px] text-slate-400 shrink-0">
              {isConflict
                ? `${symUpper} choppy dual-pass skipped`
                : `Opposite side locked on ${symUpper}`}
            </span>
          </div>
        );
      })()}

      {/* Search Bar */}
      <div className="relative mb-2.5">
        <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search indicator or step..."
          className="w-full bg-[#0D151E] border border-slate-800/90 focus:border-slate-600 rounded-xl pl-10 pr-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 outline-none transition-colors"
        />
      </div>

      {/* Primary Sequence Tabs & Secondary Category Filter */}
      <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none mb-2">
        {PRIMARY_TABS.map((tab) => {
          const isActive = primaryTab === tab;
          const label =
            tab === 'All'
              ? `All (${indicators.length})`
              : tab === 'LONG'
              ? `LONG (${longTotalCount})`
              : tab === 'SHORT'
              ? `SHORT (${shortTotalCount})`
              : tab;
          return (
            <button
              key={tab}
              type="button"
              onClick={() => setPrimaryTab(tab)}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                isActive
                  ? tab === 'SHORT'
                    ? 'bg-rose-500/20 border border-rose-400/70 text-rose-300'
                    : 'bg-emerald-500/20 border border-emerald-400/70 text-emerald-300'
                  : 'bg-[#0F1821] border border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none mb-4">
        {TAG_FILTERS.map((tag) => {
          const isActive = tagFilter === tag;
          return (
            <button
              key={tag}
              type="button"
              onClick={() => setTagFilter(tag)}
              className={`px-2 py-1 rounded-md text-[10px] font-semibold cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                isActive
                  ? 'bg-slate-700/80 text-white'
                  : 'bg-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {tag === 'All' ? 'All Categories' : tag}
            </button>
          );
        })}
      </div>

      {/* Asymmetric Directional Sequences */}
      <div className="space-y-4">
        {UI_GROUPS.map((group) => {
          const isLongGroup = group === 'LONG SEQUENCE';
          const groupItems = filteredIndicators
            .filter((i) => i.uiGroup === group)
            .sort((a, b) => a.seqOrder - b.seqOrder);

          if (groupItems.length === 0) return null;

          const activeInGroup = groupItems.filter((i) => {
            const pausedByRegime = regimeAutoPauseEnabled && isSidewaysRegime && i.category === 'Trend';
            return i.enabled && !pausedByRegime;
          }).length;
          const isCollapsed = Boolean(collapsedGroups[group]);
          const seqSummary = isLongGroup ? longSeqSummary : shortSeqSummary;

          return (
            <section key={group}>
              <div
                className={`rounded-2xl border p-3 mb-2.5 ${
                  isLongGroup
                    ? 'border-emerald-500/35 bg-emerald-950/15'
                    : 'border-rose-500/35 bg-rose-950/15'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedGroups((prev) => ({ ...prev, [group]: !prev[group] }))
                    }
                    className="flex items-center gap-2 text-left min-w-0 flex-1 cursor-pointer"
                  >
                    {isLongGroup ? (
                      <ArrowUpRight className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <ArrowDownRight className="w-4 h-4 text-rose-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div
                        className={`text-xs font-extrabold tracking-wider uppercase truncate ${
                          isLongGroup ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {group} · {groupItems.length} {groupItems.length === 1 ? 'Step' : 'Steps'}
                      </div>
                      <div className="text-[10px] font-mono tabular-nums text-slate-400">
                        {activeInGroup}/{groupItems.length} ON · {seqSummary.scorePct}% Aligned · {seqSummary.passedCount} PASS
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedGroups((prev) => ({ ...prev, [group]: !prev[group] }))
                    }
                    className="text-slate-400 hover:text-white cursor-pointer shrink-0"
                    aria-label={`Toggle ${group}`}
                  >
                    {isCollapsed ? (
                      <ChevronDown className="w-4 h-4" />
                    ) : (
                      <ChevronUp className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              {!isCollapsed && (
                <div className="space-y-2">
                  {groupItems.map((ind) => {
                    const perf = perIndicatorPerf[ind.id];
                    const reading = telemetry?.perIndicatorState[ind.id];
                    const isUnavailable = reading?.status === 'DATA_UNAVAILABLE';
                    const pausedByRegime =
                      regimeAutoPauseEnabled && isSidewaysRegime && ind.category === 'Trend';
                    const isPaused = !ind.enabled || pausedByRegime;

                    const seqStatus = !ind.enabled
                      ? 'PAUSED'
                      : isUnavailable
                      ? 'N/A'
                      : pausedByRegime
                      ? 'CHOP'
                      : reading?.sequenceStatus || 'WAIT';

                    const seqStatusColor =
                      seqStatus === 'PASS'
                        ? isLongGroup
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                        : seqStatus === 'VETO'
                        ? 'text-rose-400'
                        : seqStatus === 'CHOP' || seqStatus === 'N/A'
                        ? 'text-amber-300'
                        : 'text-slate-400';

                    const liveConf =
                      reading?.confidencePct !== null && reading?.confidencePct !== undefined
                        ? Math.round(reading.confidencePct)
                        : 0;
                    const hasClosedTrades =
                      perf?.allTimeWinRatePct !== null && perf?.allTimeWinRatePct !== undefined;
                    const ringPct = isUnavailable
                      ? 0
                      : hasClosedTrades
                      ? Math.round(perf!.allTimeWinRatePct!)
                      : liveConf;
                    const todayDisplay =
                      perf?.todayWinRatePct !== null && perf?.todayWinRatePct !== undefined
                        ? `${perf.todayWinRatePct.toFixed(1)}% W/R`
                        : isUnavailable
                        ? 'Feed Unavailable'
                        : `Conf ${liveConf}%`;

                    const tpCount = perf?.todayTp1Hit || 0;
                    const slCount = perf?.todaySlHit || 0;
                    const totalTriggered = perf?.allTimeTotalTrades || 0;

                    const radius = 17;
                    const circumference = 2 * Math.PI * radius;
                    const offset =
                      circumference * (1 - Math.min(100, Math.max(0, ringPct)) / 100);
                    const ringColor =
                      isPaused || isUnavailable
                        ? '#64748B'
                        : seqStatus === 'PASS'
                        ? isLongGroup
                          ? '#10B981'
                          : '#F43F5E'
                        : seqStatus === 'VETO'
                        ? '#F43F5E'
                        : '#F59E0B';

                    const cardFailures = postMortems.filter((pm) => pm.indicatorId === ind.id);
                    const isFailuresOpen = Boolean(expandedFailures[ind.id]);
                    const stepNum = String(reading?.seqStep ?? ind.seqOrder).padStart(2, '0');

                    return (
                      <div
                        key={ind.id}
                        className={`rounded-xl border bg-[#0F1821] transition-colors ${
                          isPaused
                            ? 'opacity-55 border-slate-800/60'
                            : isLongGroup
                            ? 'border-slate-800/90 hover:border-emerald-500/40'
                            : 'border-slate-800/90 hover:border-rose-500/40'
                        }`}
                      >
                        <div
                          onClick={() => setSelectedDetailId(ind.id)}
                          className="flex items-center justify-between gap-2.5 px-3 py-2.5 cursor-pointer"
                        >
                          {/* Step Index + Circular Progress Ring */}
                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className={`text-[10px] font-mono font-bold tabular-nums w-4 text-right ${
                                isLongGroup ? 'text-emerald-400/80' : 'text-rose-400/80'
                              }`}
                            >
                              {stepNum}
                            </span>

                            <div className="relative w-10 h-10 flex items-center justify-center">
                              <svg className="w-10 h-10 -rotate-90" viewBox="0 0 42 42">
                                <circle
                                  cx="21"
                                  cy="21"
                                  r={radius}
                                  fill="none"
                                  stroke="rgba(51,65,85,0.45)"
                                  strokeWidth="3.2"
                                />
                                <circle
                                  cx="21"
                                  cy="21"
                                  r={radius}
                                  fill="none"
                                  stroke={ringColor}
                                  strokeWidth="3.2"
                                  strokeLinecap="round"
                                  strokeDasharray={circumference}
                                  strokeDashoffset={offset}
                                />
                              </svg>
                              <span className="absolute text-[9px] font-extrabold font-mono text-white tabular-nums">
                                {isUnavailable ? 'N/A' : `${ringPct}%`}
                              </span>
                            </div>
                          </div>

                          {/* Indicator Name + Plain Verdict + Live Reading */}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <h3 className="text-[12.5px] font-extrabold text-white truncate">
                                {ind.title}
                              </h3>
                              <span
                                className={`text-[10px] font-mono font-black tracking-wide shrink-0 ${seqStatusColor}`}
                              >
                                {seqStatus}
                              </span>
                            </div>

                            <div className="text-[10px] text-slate-400 truncate mt-0.5">
                              {reading?.readingLabel || ind.subtitle}
                            </div>

                            <div className="text-[10px] text-slate-400 font-mono tabular-nums truncate mt-0.5">
                              {todayDisplay} · DynWt {(reading?.dynamicWeight ?? 0.5).toFixed(2)} · {tpCount} TP / {slCount} SL ({totalTriggered})
                            </div>
                          </div>

                          {/* Mini Sparkline + Toggle Switch */}
                          <div className="flex items-center gap-2 shrink-0">
                            <MiniSparkline
                              sparkline={reading?.sparkline}
                              paused={isPaused || isUnavailable}
                              sequenceSide={ind.sequenceSide}
                            />

                            <button
                              type="button"
                              role="switch"
                              aria-checked={ind.enabled}
                              aria-label={`Toggle ${ind.title}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleIndicator(ind.id);
                              }}
                              className={`w-10 h-5 rounded-full transition-colors relative p-0.5 cursor-pointer shrink-0 ${
                                ind.enabled
                                  ? isLongGroup
                                    ? 'bg-emerald-400'
                                    : 'bg-rose-500'
                                  : 'bg-slate-700'
                              }`}
                            >
                              <div
                                className={`w-4 h-4 rounded-full bg-white transition-transform shadow ${
                                  ind.enabled ? 'translate-x-5' : 'translate-x-0'
                                }`}
                              />
                            </button>
                          </div>
                        </div>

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
                              <span>Post-Mortem ({cardFailures.length})</span>
                              {isFailuresOpen ? (
                                <ChevronUp className="w-3 h-3" />
                              ) : (
                                <ChevronDown className="w-3 h-3" />
                              )}
                            </button>

                            <span className="text-slate-400 flex items-center gap-1 font-mono">
                              <Sliders className="w-3 h-3 text-slate-400" />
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
            No indicators match &ldquo;{searchQuery || primaryTab}&rdquo;.
          </div>
        )}
      </div>
    </div>
  );
};
