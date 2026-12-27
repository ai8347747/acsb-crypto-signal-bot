import React, { useState, useMemo, useEffect } from 'react';
import {
  ArrowLeft,
  RefreshCw,
  SlidersHorizontal,
  ArrowUpRight,
  ArrowDownRight,
  Shield,
  Lock
} from 'lucide-react';
import type { ScreenType } from '../types';
import {
  DEFAULT_DELTARIVER_FLAGS,
  type DeltaRiverFeatureFlags,
  type ChartTemplate,
  type ShadowOrderPosition,
  type DeltaRiverAlertRule,
  type DeltaRiverTriggeredAlert,
  buildClusterAnalysis,
  computeVolumeProfile,
  computeOrderFlowAnalysis,
  analyzeDomSnapshot,
  evaluateDeltaRiverSideSignals,
  evaluateDeltaRiverAlerts,
  stepShadowPositions,
  computeBasementOscillators,
  evaluateGoshaProBlock,
  computeAutoZonerFib,
  scanClusterAnomalies,
  computeSessionProfilesAndNpoc,
  analyzeTimeAndSalesTape,
  playDeltaRiverAlertChime,
  DEFAULT_GOSHA_CONFIG,
  type GoshaBlockConfig
} from '../engine/deltaRiverEngine';
import { useDeltaRiverFeed, intervalToMsClient } from '../hooks/useDeltaRiverFeed';
import { DeltaRiverClusterProfilePanel } from './deltariver/DeltaRiverClusterProfilePanel';
import { DeltaRiverOrderFlowDomPanel } from './deltariver/DeltaRiverOrderFlowDomPanel';
import { DeltaRiverMultiViewDrawPanel } from './deltariver/DeltaRiverMultiViewDrawPanel';
import { DeltaRiverShadowTradingAlertsPanel } from './deltariver/DeltaRiverShadowTradingAlertsPanel';
import { DeltaRiverGoshaProPanel } from './deltariver/DeltaRiverGoshaProPanel';
import { formatDynamicPrice } from '../context/SignalSyncContext';

type TerminalTab = 'flow' | 'gosha' | 'cluster' | 'orderflow' | 'multiview' | 'trading' | 'alerts';

const PRESET_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'SUIUSDT'];
const TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d'];
const FLAGS_KEY = 'deltariver_flags_v1';
const SHADOW_KEY = 'deltariver_shadow_positions_v1';
const ALERTS_KEY = 'deltariver_alert_rules_v1';
const GOSHA_KEY = 'deltariver_gosha_cfg_v1';

interface DeltaRiverTerminalProps {
  setCurrentScreen: (screen: ScreenType) => void;
  initialSymbol?: string;
  initialSide?: 'LONG' | 'SHORT';
}

function loadStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const FLAG_LABELS: Array<{ key: keyof DeltaRiverFeatureFlags; label: string }> = [
  { key: 'goshaProBlock', label: 'Gosha PRO' },
  { key: 'basementOscillators', label: 'Oscillator Divs' },
  { key: 'clusterAnalysis', label: 'Cluster Chart' },
  { key: 'clusterSearch', label: 'Cluster Search' },
  { key: 'volumeProfile', label: 'Volume Profile' },
  { key: 'autoProfile', label: 'Auto Profile' },
  { key: 'localProfile', label: 'Local Profile' },
  { key: 'sessionProfilesNpoc', label: 'Session/nPOC' },
  { key: 'hvnLvn', label: 'HVN / LVN' },
  { key: 'cumulativeDelta', label: 'CVD' },
  { key: 'divergences', label: 'Delta/Vol Div' },
  { key: 'bigTrades', label: 'Big Trades' },
  { key: 'timeAndSalesTape', label: 'Time & Sales' },
  { key: 'impulseLevels', label: 'Impulse FVG' },
  { key: 'imbalanceDetection', label: 'Imbalance' },
  { key: 'zigZag', label: 'ZigZag' },
  { key: 'zoner', label: 'Zoner S/D' },
  { key: 'autoZonerFib', label: 'Auto-Zoner Fib' },
  { key: 'domLadder', label: 'DOM Ladder' },
  { key: 'heatmap', label: 'Heatmap' },
  { key: 'voloTracker', label: 'VoLO' },
  { key: 'tradingSessions', label: 'Sessions' },
  { key: 'sharedObjects', label: 'Shared Drawings' },
  { key: 'shadowTradingPanel', label: 'Shadow Panel' },
  { key: 'alertsEngine', label: 'Alerts Engine' }
];

export const DeltaRiverTerminal: React.FC<DeltaRiverTerminalProps> = ({
  setCurrentScreen,
  initialSymbol,
  initialSide
}) => {
  const [symbol, setSymbol] = useState((initialSymbol || 'BTCUSDT').toUpperCase());
  const [customSymbolInput, setCustomSymbolInput] = useState('');
  const [timeframe, setTimeframe] = useState('15m');
  const [activeTab, setActiveTab] = useState<TerminalTab>('flow');
  const [prefillSide, setPrefillSide] = useState<'LONG' | 'SHORT'>(initialSide || 'LONG');
  const [showFlags, setShowFlags] = useState(false);

  const [flags, setFlags] = useState<DeltaRiverFeatureFlags>(() => ({
    ...DEFAULT_DELTARIVER_FLAGS,
    ...loadStorage<Partial<DeltaRiverFeatureFlags>>(FLAGS_KEY, {})
  }));

  // Configurable analysis settings
  const [rangeBars, setRangeBars] = useState(14);
  const [rowsPerBar, setRowsPerBar] = useState(8);
  const [imbalanceRatio, setImbalanceRatio] = useState(3.0);
  const [minVolumeFilter, setMinVolumeFilter] = useState(0);
  const [profileMode, setProfileMode] = useState<'AUTO' | 'LOCAL'>('AUTO');
  const [zigZagReversalPct, setZigZagReversalPct] = useState(0.9);
  const [bigTradeMinUsd, setBigTradeMinUsd] = useState(0);
  const [tapeMinUsd, setTapeMinUsd] = useState(0);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [goshaConfig, setGoshaConfig] = useState<GoshaBlockConfig>(() => ({
    ...DEFAULT_GOSHA_CONFIG,
    ...loadStorage<Partial<GoshaBlockConfig>>(GOSHA_KEY, {})
  }));

  // Persistent Shadow Orders & Alerts
  const [shadowPositions, setShadowPositions] = useState<ShadowOrderPosition[]>(() =>
    loadStorage<ShadowOrderPosition[]>(SHADOW_KEY, [])
  );
  const [alertRules, setAlertRules] = useState<DeltaRiverAlertRule[]>(() =>
    loadStorage<DeltaRiverAlertRule[]>(ALERTS_KEY, [])
  );
  const [triggeredAlerts, setTriggeredAlerts] = useState<DeltaRiverTriggeredAlert[]>([]);

  useEffect(() => {
    try { localStorage.setItem(FLAGS_KEY, JSON.stringify(flags)); } catch { /* ignore */ }
  }, [flags]);

  useEffect(() => {
    try { localStorage.setItem(GOSHA_KEY, JSON.stringify(goshaConfig)); } catch { /* ignore */ }
  }, [goshaConfig]);

  useEffect(() => {
    try { localStorage.setItem(SHADOW_KEY, JSON.stringify(shadowPositions.slice(0, 80))); } catch { /* ignore */ }
  }, [shadowPositions]);

  useEffect(() => {
    try { localStorage.setItem(ALERTS_KEY, JSON.stringify(alertRules.slice(0, 40))); } catch { /* ignore */ }
  }, [alertRules]);

  // Keep symbol/side synced if re-opened from IndicatorsScreen with new params
  useEffect(() => {
    if (initialSymbol) setSymbol(initialSymbol.toUpperCase());
    if (initialSide) setPrefillSide(initialSide);
  }, [initialSymbol, initialSide]);

  const feed = useDeltaRiverFeed(symbol, timeframe);
  const intervalMs = intervalToMsClient(timeframe);

  const cluster = useMemo(
    () =>
      buildClusterAnalysis({
        klines: feed.klines,
        trades: feed.trades,
        intervalMs,
        rowsPerBar,
        imbalanceRatio,
        minVolumeFilter,
        rangeStartIdx: Math.max(0, feed.klines.length - rangeBars),
        rangeEndIdx: Math.max(0, feed.klines.length - 1)
      }),
    [feed.klines, feed.trades, intervalMs, rowsPerBar, imbalanceRatio, minVolumeFilter, rangeBars]
  );

  const profile = useMemo(
    () =>
      computeVolumeProfile({
        klines: feed.klines,
        mode: profileMode,
        rangeStartIdx: Math.max(0, feed.klines.length - rangeBars),
        rangeEndIdx: Math.max(0, feed.klines.length - 1)
      }),
    [feed.klines, profileMode, rangeBars]
  );

  const orderFlow = useMemo(
    () =>
      computeOrderFlowAnalysis({
        klines: feed.klines,
        trades: feed.trades,
        volumeProfile: profile,
        zigZagReversalPct,
        bigTradeMinUsd
      }),
    [feed.klines, feed.trades, profile, zigZagReversalPct, bigTradeMinUsd]
  );

  const dom = useMemo(
    () => analyzeDomSnapshot(feed.depth, feed.prevDepth),
    [feed.depth, feed.prevDepth]
  );

  const sideSignals = useMemo(
    () =>
      evaluateDeltaRiverSideSignals({
        livePrice: feed.livePrice,
        cluster,
        volumeProfile: profile,
        orderFlow,
        dom
      }),
    [feed.livePrice, cluster, profile, orderFlow, dom]
  );

  const oscillators = useMemo(
    () => computeBasementOscillators(feed.klines, orderFlow.zigZagPivots),
    [feed.klines, orderFlow.zigZagPivots]
  );

  const gosha = useMemo(
    () =>
      evaluateGoshaProBlock({
        klines: feed.klines,
        timeframe,
        cluster,
        orderFlow,
        dom,
        oscillators,
        config: goshaConfig
      }),
    [feed.klines, timeframe, cluster, orderFlow, dom, oscillators, goshaConfig]
  );

  const autoZonerFib = useMemo(
    () => computeAutoZonerFib(feed.klines, orderFlow.zigZagPivots, feed.livePrice),
    [feed.klines, orderFlow.zigZagPivots, feed.livePrice]
  );

  const clusterSearch = useMemo(
    () => scanClusterAnomalies(cluster, 2.4),
    [cluster]
  );

  const sessionProfiles = useMemo(
    () => computeSessionProfilesAndNpoc(feed.klines, feed.livePrice),
    [feed.klines, feed.livePrice]
  );

  const timeAndSales = useMemo(
    () => analyzeTimeAndSalesTape(feed.trades, tapeMinUsd),
    [feed.trades, tapeMinUsd]
  );

  // Step simulated local positions on live price updates (Exchange Auto Exec strictly OFF)
  useEffect(() => {
    if (!flags.shadowTradingPanel || feed.livePrice <= 0) return;
    setShadowPositions((prev) => {
      if (prev.length === 0) return prev;
      const { updated, changed } = stepShadowPositions(prev, symbol, feed.livePrice);
      return changed ? updated : prev;
    });
  }, [feed.livePrice, symbol, flags.shadowTradingPanel]);

  // Evaluate DeltaRiver alerts safely (uses functional updater to avoid stale closures)
  useEffect(() => {
    if (!flags.alertsEngine || feed.livePrice <= 0) return;
    setAlertRules((prevRules) => {
      if (prevRules.length === 0) return prevRules;
      const hits = evaluateDeltaRiverAlerts({
        rules: prevRules,
        symbol,
        livePrice: feed.livePrice,
        cluster,
        orderFlow
      });
      if (hits.length === 0) return prevRules;
      setTriggeredAlerts((prev) => [...hits, ...prev].slice(0, 40));
      if (audioEnabled) {
        playDeltaRiverAlertChime('BUY');
      }
      const now = Date.now();
      const hitRuleIds = new Set(hits.map((h) => h.ruleId));
      // Optional silent Telegram relay for rules opted-in by the user
      hits.forEach((h) => {
        const rule = prevRules.find((r) => r.id === h.ruleId);
        if (rule?.sendTelegram) {
          void fetch('/api/telegram/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text: `<b>DeltaRiver Alert</b>\n${h.message}\n<i>LIVE SIGNAL MODE · Exchange Auto: OFF</i>`,
              parse_mode: 'HTML',
              disable_notification: true
            })
          }).catch(() => undefined);
        }
      });
      return prevRules.map((r) => (hitRuleIds.has(r.id) ? { ...r, lastTriggeredAt: now } : r));
    });
  }, [feed.livePrice, cluster.totalVolume, orderFlow.currentCvd, symbol, flags.alertsEngine, audioEnabled]);

  const handleApplyTemplate = (tpl: ChartTemplate) => {
    setFlags({ ...DEFAULT_DELTARIVER_FLAGS, ...tpl.flags });
    setRowsPerBar(tpl.rowsPerBar);
    setImbalanceRatio(tpl.imbalanceRatio);
  };

  const handleCustomSymbolSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = customSymbolInput.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length >= 4) {
      setSymbol(cleaned.endsWith('USDT') ? cleaned : `${cleaned}USDT`);
      setCustomSymbolInput('');
    }
  };

  const statusTone =
    feed.feedStatus === 'LIVE_WS'
      ? 'text-emerald-400 border-emerald-500/40 bg-emerald-500/10'
      : feed.feedStatus === 'REST_FALLBACK'
      ? 'text-sky-300 border-sky-500/40 bg-sky-500/10'
      : feed.feedStatus === 'STALE'
      ? 'text-amber-300 border-amber-500/40 bg-amber-500/10'
      : feed.feedStatus === 'ERROR'
      ? 'text-rose-400 border-rose-500/40 bg-rose-500/10'
      : 'text-slate-300 border-slate-700 bg-slate-800/40';

  const tabs: Array<{ id: TerminalTab; label: string }> = [
    { id: 'flow', label: 'S & L Flow' },
    { id: 'gosha', label: 'Gosha PRO' },
    { id: 'cluster', label: 'Cluster & VP' },
    { id: 'orderflow', label: 'DOM & Tape' },
    { id: 'multiview', label: 'MultiView' },
    { id: 'trading', label: 'Shadow' },
    { id: 'alerts', label: 'Alerts' }
  ];

  const renderSideBreakdown = (summary: typeof sideSignals.long) => {
    const isLong = summary.side === 'LONG';
    const accent = isLong ? 'text-emerald-400' : 'text-rose-400';
    const border = isLong ? 'border-emerald-500/35' : 'border-rose-500/35';
    return (
      <div className={`bg-[#0F1622] border ${border} rounded-xl p-3 space-y-2`}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            {isLong ? (
              <ArrowUpRight className="w-4 h-4 text-emerald-400" />
            ) : (
              <ArrowDownRight className="w-4 h-4 text-rose-400" />
            )}
            <span className={`text-xs font-extrabold tracking-wide uppercase ${accent}`}>
              {summary.side} Flow
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-mono font-bold text-sky-300">
              +{summary.bonusPoints} pts
            </span>
            <span className="text-sm font-black font-mono tabular-nums text-white">
              {summary.alignmentPct}%
            </span>
          </div>
        </div>

        <div
          className={`px-2 py-1 rounded-lg border text-[9px] font-mono font-bold flex items-center justify-between gap-2 ${
            summary.hardVeto
              ? 'bg-rose-950/30 border-rose-500/40 text-rose-300'
              : 'bg-emerald-950/25 border-emerald-500/40 text-emerald-300'
          }`}
        >
          <span className="truncate">
            {summary.hardVeto ? `VETO: ${summary.vetoCode}` : 'ORDER FLOW CLEAR'}
          </span>
          <span className="shrink-0 font-normal opacity-90">
            {summary.hardVeto ? 'BLOCKED' : 'ALLOW'}
          </span>
        </div>
        {summary.hardVeto && summary.vetoReason && (
          <div className="text-[9px] font-mono text-rose-300/90 px-0.5">
            {summary.vetoReason}
          </div>
        )}

        <div className="h-1.5 w-full bg-[#080C12] rounded-full overflow-hidden">
          <div
            className={`h-full transition-all ${isLong ? 'bg-emerald-500' : 'bg-rose-500'}`}
            style={{ width: `${summary.alignmentPct}%` }}
          />
        </div>

        <div className="space-y-1">
          {summary.checks.map((chk) => (
            <div
              key={`${summary.side}-${chk.feature}`}
              className="bg-[#080C12] border border-slate-800/80 rounded-lg px-2 py-1.5 flex items-center justify-between gap-2 text-[10px]"
            >
              <div className="min-w-0">
                <div className="font-semibold text-slate-200 truncate">{chk.feature}</div>
                <div className="text-[9px] text-slate-500 font-mono truncate">{chk.detail}</div>
              </div>
              <span
                className={`font-mono font-bold shrink-0 text-[9px] ${
                  chk.status === 'PASS'
                    ? isLong ? 'text-emerald-400' : 'text-rose-400'
                    : chk.status === 'OPPOSE'
                    ? 'text-amber-400'
                    : 'text-slate-500'
                }`}
              >
                {chk.status}
              </span>
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={() => {
            setPrefillSide(summary.side);
            setActiveTab('trading');
          }}
          className={`w-full py-2 rounded-lg border text-[10px] font-bold cursor-pointer ${
            isLong
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
              : 'bg-rose-500/15 border-rose-500/40 text-rose-300 hover:bg-rose-500/25'
          }`}
        >
          Open Simulated {summary.side} Ticket
        </button>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-28 px-3 pt-4 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setCurrentScreen('indicators')}
            className="w-8 h-8 rounded-lg bg-[#0F1622] border border-slate-800 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer shrink-0"
            aria-label="Back to Indicators"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-sm font-extrabold tracking-tight text-white truncate">
              DeltaRiver Native Suite
            </h1>
            <div className="flex items-center gap-1.5 text-[10px] font-mono text-slate-400">
              <span>{symbol}</span>
              <span>·</span>
              <span className="text-white tabular-nums">
                {feed.livePrice > 0 ? `$${formatDynamicPrice(feed.livePrice)}` : '--'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setCurrentScreen('pro-terminal')}
            className="px-2 py-1 rounded-lg bg-[#0F1622] border border-sky-500/40 text-sky-300 hover:text-white text-[10px] font-bold cursor-pointer whitespace-nowrap"
            title="Open Bookmap Global+ & CoinGlass Pro Desk"
          >
            Bookmap+
          </button>
          <span className={`px-2 py-0.5 rounded border text-[9px] font-mono font-bold ${statusTone}`}>
            {feed.feedStatus}
          </span>
          <button
            type="button"
            onClick={() => void feed.refreshNow()}
            className="p-1.5 rounded-lg bg-[#0F1622] border border-slate-800 text-slate-300 hover:text-white cursor-pointer"
            title="Refresh market data"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${feed.loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setShowFlags((v) => !v)}
            className="p-1.5 rounded-lg bg-[#0F1622] border border-slate-800 text-slate-300 hover:text-white cursor-pointer"
            title="Configure native feature modules"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Explicit Safety Guard Strip */}
      <div className="mb-3 bg-[#080C12] border border-slate-800 rounded-lg px-2.5 py-1.5 flex items-center justify-between text-[9px] font-mono text-slate-400">
        <span className="flex items-center gap-1 text-emerald-400 font-bold">
          <Lock className="w-3 h-3" />
          BOT: LIVE SIGNALS
        </span>
        <span>Official + Gosha PRO · Exchange Auto: OFF</span>
      </div>

      {/* Symbol & Timeframe Bar */}
      <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-2 mb-3 space-y-2">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
          {PRESET_SYMBOLS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSymbol(s)}
              className={`px-2 py-1 rounded-lg border text-[10px] font-mono font-bold shrink-0 cursor-pointer ${
                symbol === s
                  ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                  : 'bg-[#080C12] border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              {s.replace('USDT', '')}
            </button>
          ))}
          <form onSubmit={handleCustomSymbolSubmit} className="ml-auto flex items-center gap-1 shrink-0">
            <input
              type="text"
              value={customSymbolInput}
              onChange={(e) => setCustomSymbolInput(e.target.value)}
              placeholder="Pair"
              className="w-16 bg-[#080C12] border border-slate-700 rounded-lg px-1.5 py-1 text-[10px] font-mono text-white uppercase outline-none"
            />
            <button
              type="submit"
              className="px-2 py-1 rounded-lg bg-sky-500/20 border border-sky-500/40 text-sky-300 text-[10px] font-bold cursor-pointer"
            >
              Go
            </button>
          </form>
        </div>

        <div className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setTimeframe(tf)}
                className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold cursor-pointer ${
                  timeframe === tf
                    ? 'bg-slate-700 border-slate-500 text-white'
                    : 'bg-[#080C12] border-slate-800 text-slate-500 hover:text-slate-300'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
          <span className="text-[9px] font-mono text-slate-500 truncate">
            {feed.trades.length} trades · {feed.feedSource}
          </span>
        </div>
      </div>

      {/* Collapsible Modular Feature Flags */}
      {showFlags && (
        <div className="mb-3 bg-[#0F1622] border border-slate-800 rounded-xl p-2.5">
          <div className="text-[10px] font-bold text-slate-300 uppercase tracking-wider mb-2">
            Native Feature Modules
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-[10px]">
            {FLAG_LABELS.map((item) => (
              <label key={item.key} className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={flags[item.key]}
                  onChange={() =>
                    setFlags((prev) => {
                      const nextVal = !prev[item.key];
                      if (item.key === 'localProfile' && nextVal) {
                        setProfileMode('LOCAL');
                        return { ...prev, localProfile: true, autoProfile: false };
                      }
                      if (item.key === 'autoProfile' && nextVal) {
                        setProfileMode('AUTO');
                        return { ...prev, autoProfile: true, localProfile: false };
                      }
                      return { ...prev, [item.key]: nextVal };
                    })
                  }
                  className="accent-sky-400"
                />
                <span className="truncate">{item.label}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      {/* Feed Error Banner */}
      {feed.errorMessage && (
        <div className="mb-3 bg-rose-950/25 border border-rose-500/40 rounded-xl px-3 py-2 text-[10px] font-mono text-rose-300">
          {feed.errorMessage}
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-1 mb-3">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`py-1.5 px-2.5 rounded-lg border text-[10px] font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === t.id
                ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                : 'bg-[#0F1622] border-slate-800 text-slate-400 hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {activeTab === 'flow' && (
        <div className="space-y-3">
          {/* Quick Order Flow Metrics */}
          <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono tabular-nums">
            <div className="bg-[#0F1622] border border-slate-800 rounded-lg p-2">
              <div className="text-slate-500 text-[9px]">POC</div>
              <div className="text-amber-300 font-bold truncate">
                {profile.pocPrice > 0 ? `$${formatDynamicPrice(profile.pocPrice)}` : '--'}
              </div>
            </div>
            <div className="bg-[#0F1622] border border-slate-800 rounded-lg p-2">
              <div className="text-slate-500 text-[9px]">CVD</div>
              <div className={orderFlow.cvdTrend === 'RISING' ? 'text-emerald-400 font-bold' : orderFlow.cvdTrend === 'FALLING' ? 'text-rose-400 font-bold' : 'text-slate-300 font-bold'}>
                {orderFlow.cvdTrend}
              </div>
            </div>
            <div className="bg-[#0F1622] border border-slate-800 rounded-lg p-2">
              <div className="text-slate-500 text-[9px]">DOM Imb</div>
              <div className={dom.imbalancePct >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                {dom.bids.length > 0 ? `${dom.imbalancePct >= 0 ? '+' : ''}${dom.imbalancePct.toFixed(1)}%` : '--'}
              </div>
            </div>
          </div>

          {/* Paid GOSHA PRO Quick Summary Card */}
          {flags.goshaProBlock && (
            <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[10px] font-bold text-white">Gosha PRO Block</div>
                <div className="text-[10px] font-mono truncate text-slate-300">
                  {gosha.latestSignal
                    ? gosha.latestSignal.formattedLabel
                    : `Scanning ${goshaConfig.minCalcDepth} bars · CCI ${oscillators.latest.cci.toFixed(0)} · RSI ${oscillators.latest.rsi.toFixed(0)}`}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('gosha')}
                className="px-2.5 py-1 rounded-lg bg-sky-500/20 border border-sky-500/40 text-sky-300 text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0"
              >
                Open PRO
              </button>
            </div>
          )}

          {/* BOTH LONG (L) and SHORT (S) Official DeltaRiver Native Alignments */}
          {renderSideBreakdown(sideSignals.long)}
          {renderSideBreakdown(sideSignals.short)}

          <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-2.5 flex items-start gap-2 text-[10px] text-slate-400">
            <Shield className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
            <span>
              Complete DeltaRiver Official Suite (Free + Paid Gosha PRO Block, Basement MACD/CCI/RSI/Stoch Divergences, Auto-Zoner Fib, Cluster Search, Session nPOC, Time &amp; Sales Tape). Bot live risk core remains unchanged.
            </span>
          </div>
        </div>
      )}

      {activeTab === 'gosha' && (
        <DeltaRiverGoshaProPanel
          symbol={symbol}
          timeframe={timeframe}
          livePrice={feed.livePrice}
          flags={flags}
          gosha={gosha}
          goshaConfig={goshaConfig}
          onChangeGoshaConfig={setGoshaConfig}
          oscillators={oscillators}
          onOpenTicket={(s) => {
            setPrefillSide(s);
            setActiveTab('trading');
          }}
        />
      )}

      {activeTab === 'cluster' && (
        <DeltaRiverClusterProfilePanel
          cluster={cluster}
          profile={profile}
          livePrice={feed.livePrice}
          flags={flags}
          totalKlines={feed.klines.length}
          rangeBars={rangeBars}
          onChangeRangeBars={setRangeBars}
          minVolumeFilter={minVolumeFilter}
          onChangeMinVolumeFilter={setMinVolumeFilter}
          imbalanceRatio={imbalanceRatio}
          onChangeImbalanceRatio={setImbalanceRatio}
          profileMode={profileMode}
          onChangeProfileMode={setProfileMode}
          rowsPerBar={rowsPerBar}
          onChangeRowsPerBar={setRowsPerBar}
          clusterSearch={clusterSearch}
          sessionProfiles={sessionProfiles}
        />
      )}

      {activeTab === 'orderflow' && (
        <DeltaRiverOrderFlowDomPanel
          orderFlow={orderFlow}
          dom={dom}
          domHistory={feed.domHistory}
          cluster={cluster}
          flags={flags}
          isStale={feed.isStale}
          feedSource={feed.feedSource}
          zigZagReversalPct={zigZagReversalPct}
          onChangeZigZagPct={setZigZagReversalPct}
          bigTradeMinUsd={bigTradeMinUsd}
          onChangeBigTradeMinUsd={setBigTradeMinUsd}
          autoZonerFib={autoZonerFib}
          timeAndSales={timeAndSales}
          tapeMinUsd={tapeMinUsd}
          onChangeTapeMinUsd={setTapeMinUsd}
        />
      )}

      {activeTab === 'multiview' && (
        <DeltaRiverMultiViewDrawPanel
          symbol={symbol}
          timeframe={timeframe}
          klines={feed.klines}
          flags={flags}
          rowsPerBar={rowsPerBar}
          imbalanceRatio={imbalanceRatio}
          onApplyTemplate={handleApplyTemplate}
          volumeProfile={profile}
          orderFlow={orderFlow}
          autoZonerFib={autoZonerFib}
          gosha={gosha}
        />
      )}

      {activeTab === 'trading' && (
        <DeltaRiverShadowTradingAlertsPanel
          mode="trading"
          symbol={symbol}
          timeframe={timeframe}
          livePrice={feed.livePrice}
          klines={feed.klines}
          cluster={cluster}
          volumeProfile={profile}
          orderFlow={orderFlow}
          dom={dom}
          prefillSide={prefillSide}
          shadowPositions={shadowPositions}
          onChangeShadowPositions={setShadowPositions}
          alertRules={alertRules}
          onChangeAlertRules={setAlertRules}
          triggeredAlerts={triggeredAlerts}
          onClearTriggeredAlerts={() => setTriggeredAlerts([])}
          audioEnabled={audioEnabled}
          onToggleAudio={() => setAudioEnabled((v) => !v)}
        />
      )}

      {activeTab === 'alerts' && (
        <DeltaRiverShadowTradingAlertsPanel
          mode="alerts"
          symbol={symbol}
          timeframe={timeframe}
          livePrice={feed.livePrice}
          klines={feed.klines}
          cluster={cluster}
          volumeProfile={profile}
          orderFlow={orderFlow}
          dom={dom}
          prefillSide={prefillSide}
          shadowPositions={shadowPositions}
          onChangeShadowPositions={setShadowPositions}
          alertRules={alertRules}
          onChangeAlertRules={setAlertRules}
          triggeredAlerts={triggeredAlerts}
          onClearTriggeredAlerts={() => setTriggeredAlerts([])}
          audioEnabled={audioEnabled}
          onToggleAudio={() => setAudioEnabled((v) => !v)}
        />
      )}
    </div>
  );
};
