import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  LineSeries,
  HistogramSeries,
  ColorType,
  LineStyle,
  type IChartApi,
  type UTCTimestamp
} from 'lightweight-charts';
import {
  ArrowLeft,
  RefreshCw,
  Search,
  Copy,
  Check,
  Download,
  ShieldCheck,
  AlertTriangle,
  Play,
  Activity,
  FileText,
  Layers,
  TrendingUp,
  Cpu,
  BarChart3,
  Database,
  GitBranch,
  Target,
  Crosshair
} from 'lucide-react';
import type { ScreenType } from '../types';
import type {
  IndicatorRegistryEntry,
  NormalizedTradeRecord,
  PortfolioAnalyticsSummary,
  TradeForensicsInvestigation,
  IndicatorCategory12,
  IndicatorExecutionStatus,
  IndicatorPerformanceRow,
  RootCauseCode
} from '../engine/tradeForensicsEngine';
import { formatDynamicPrice } from '../context/SignalSyncContext';

type ForensicsSection =
  | 'history'
  | 'investigation'
  | 'indicators'
  | 'entry'
  | 'exit'
  | 'agents'
  | 'replay'
  | 'btc'
  | 'rootcauses'
  | 'indperf'
  | 'strategy'
  | 'quality';

interface BatchAuditPayload {
  auditedCount: number;
  investigatedTradeIds: string[];
  rootCauseDistribution: Array<{
    code: RootCauseCode;
    count: number;
    losses: number;
    wins: number;
    avgNetRoiPct: number;
    sampleTrades: Array<{ tradeId: string; pair: string; netRoiPct: number; evidence: string }>;
  }>;
  indicatorPerformance: IndicatorPerformanceRow[];
  paritySummary: {
    tradesWithRecordedSnapshot: number;
    meanAbsAdxDelta: number | null;
    meanAbsRsiDelta: number | null;
    meanAbsAtrPctDelta: number | null;
  };
}

interface OverviewResponse {
  ok: boolean;
  indicatorRegistry: IndicatorRegistryEntry[];
  trades: NormalizedTradeRecord[];
  portfolioAnalytics: PortfolioAnalyticsSummary;
  dataSourcesAudit: {
    supabaseRowsLoaded: number;
    localStateRowsLoaded: number;
    permanentSignalLines: number;
    permanentTradeEventLines: number;
    unifiedUniqueTrades: number;
  };
  batchAudit: BatchAuditPayload | null;
  error?: string;
}

interface InvestigateResponse {
  ok: boolean;
  investigation: TradeForensicsInvestigation;
  zeroLookAheadAudit: { passed: boolean; checkedFields: number; mismatchFields: string[] };
  error?: string;
}

interface TradeForensicsDashboardProps {
  setCurrentScreen: (screen: ScreenType) => void;
  initialTradeId?: string | null;
}

const SECTION_NAV: Array<{ id: ForensicsSection; label: string; icon: React.FC<{ className?: string }> }> = [
  { id: 'history', label: '1. Trade History', icon: Layers },
  { id: 'investigation', label: '2. Trade Investigation', icon: FileText },
  { id: 'indicators', label: '3. Indicator Forensics', icon: Activity },
  { id: 'entry', label: '4. Entry Analysis', icon: Crosshair },
  { id: 'exit', label: '5. Exit & SL Analysis', icon: Target },
  { id: 'agents', label: '6. AI Agent Decisions', icon: Cpu },
  { id: 'replay', label: '7. Market Replay', icon: Play },
  { id: 'btc', label: '8. BTC Correlation', icon: GitBranch },
  { id: 'rootcauses', label: '9. Root Cause Analytics', icon: AlertTriangle },
  { id: 'indperf', label: '10. Indicator Performance', icon: BarChart3 },
  { id: 'strategy', label: '11. Strategy Performance', icon: TrendingUp },
  { id: 'quality', label: '12. Data Quality Monitor', icon: Database }
];

function fmtTime(ms: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('en-GB', {
    timeZone: 'Asia/Dhaka',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function fmtDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

function outcomeTone(outcome: string): string {
  if (outcome === 'WIN') return 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10';
  if (outcome === 'LOSS') return 'text-rose-400 border-rose-500/30 bg-rose-500/10';
  if (outcome === 'BE') return 'text-amber-300 border-amber-500/30 bg-amber-500/10';
  if (outcome === 'OPEN') return 'text-sky-300 border-sky-500/30 bg-sky-500/10';
  return 'text-slate-400 border-slate-700 bg-slate-800/40';
}

export const TradeForensicsDashboard: React.FC<TradeForensicsDashboardProps> = ({
  setCurrentScreen,
  initialTradeId
}) => {
  const [section, setSection] = useState<ForensicsSection>(initialTradeId ? 'investigation' : 'history');
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState<boolean>(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  const [selectedTradeId, setSelectedTradeId] = useState<string | null>(initialTradeId || null);
  const [investigation, setInvestigation] = useState<TradeForensicsInvestigation | null>(null);
  const [zeroLookAhead, setZeroLookAhead] = useState<{ passed: boolean; checkedFields: number; mismatchFields: string[] } | null>(null);
  const [loadingTrade, setLoadingTrade] = useState<boolean>(false);
  const [tradeError, setTradeError] = useState<string | null>(null);

  const [batchAudit, setBatchAudit] = useState<BatchAuditPayload | null>(null);
  const [runningBatch, setRunningBatch] = useState<boolean>(false);

  // Filters for Trade History & Indicator Registry
  const [searchQuery, setSearchQuery] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState<'ALL' | 'WIN' | 'LOSS' | 'BE' | 'OPEN'>('ALL');
  const [directionFilter, setDirectionFilter] = useState<'ALL' | 'LONG' | 'SHORT'>('ALL');
  const [registryCatFilter, setRegistryCatFilter] = useState<IndicatorCategory12 | 'ALL'>('ALL');
  const [registryStatusFilter, setRegistryStatusFilter] = useState<IndicatorExecutionStatus | 'ALL'>('ALL');
  const [indicatorSubView, setIndicatorSubView] = useState<'timeline' | 'inventory'>('timeline');
  const [copiedReport, setCopiedReport] = useState(false);

  // Replay Chart Overlays
  const [showEma, setShowEma] = useState(true);
  const [showVwap, setShowVwap] = useState(true);
  const [showVpvr, setShowVpvr] = useState(true);
  const [oscPane, setOscPane] = useState<'cvd' | 'rsi' | 'macd' | 'atr' | 'volume'>('cvd');

  const replayContainerRef = useRef<HTMLDivElement | null>(null);
  const oscContainerRef = useRef<HTMLDivElement | null>(null);
  const btcContainerRef = useRef<HTMLDivElement | null>(null);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    setOverviewError(null);
    try {
      const res = await fetch('/api/forensics/overview');
      const json = (await res.json()) as OverviewResponse;
      if (!res.ok || !json.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setOverview(json);
      if (json.batchAudit) setBatchAudit(json.batchAudit);
      setSelectedTradeId((prev) => prev || initialTradeId || json.trades[0]?.tradeId || null);
    } catch (err: unknown) {
      setOverviewError(err instanceof Error ? err.message : 'Failed loading forensics overview');
    } finally {
      setLoadingOverview(false);
    }
  }, [initialTradeId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const investigateTrade = useCallback(async (tradeId: string) => {
    setSelectedTradeId(tradeId);
    setLoadingTrade(true);
    setTradeError(null);
    try {
      const res = await fetch('/api/forensics/investigate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tradeId })
      });
      const json = (await res.json()) as InvestigateResponse;
      if (!res.ok || !json.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setInvestigation(json.investigation);
      setZeroLookAhead(json.zeroLookAheadAudit);
    } catch (err: unknown) {
      setTradeError(err instanceof Error ? err.message : 'Investigation failed');
    } finally {
      setLoadingTrade(false);
    }
  }, []);

  useEffect(() => {
    if (selectedTradeId && (!investigation || investigation.trade.tradeId !== selectedTradeId)) {
      void investigateTrade(selectedTradeId);
    }
  }, [selectedTradeId, investigation, investigateTrade]);

  const handleRunBatchAudit = async () => {
    setRunningBatch(true);
    try {
      const res = await fetch('/api/forensics/batch-audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 30 })
      });
      const json = (await res.json()) as { ok: boolean; batchAudit?: BatchAuditPayload; error?: string };
      if (res.ok && json.ok && json.batchAudit) {
        setBatchAudit(json.batchAudit);
      }
    } finally {
      setRunningBatch(false);
    }
  };

  // Render Market Replay Multi-Pane Charts
  useEffect(() => {
    if (section !== 'replay' || !investigation?.replaySeries?.length) return;
    const container = replayContainerRef.current;
    const oscContainer = oscContainerRef.current;
    if (!container || !oscContainer) return;

    const chart: IChartApi = createChart(container, {
      layout: { background: { type: ColorType.Solid, color: '#0B0E14' }, textColor: '#94A3B8' },
      grid: { vertLines: { color: '#1E293B' }, horzLines: { color: '#1E293B' } },
      width: container.clientWidth || 720,
      height: 360,
      timeScale: { timeVisible: true, borderColor: '#1E293B' },
      rightPriceScale: { borderColor: '#1E293B' }
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#16A34A',
      downColor: '#DC2626',
      borderVisible: false,
      wickUpColor: '#16A34A',
      wickDownColor: '#DC2626'
    });

    const bars = investigation.replaySeries;
    candleSeries.setData(
      bars.map((b) => ({
        time: b.timeSec as UTCTimestamp,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close
      }))
    );

    if (showEma) {
      const ema9 = chart.addSeries(LineSeries, { color: '#38BDF8', lineWidth: 1, title: 'EMA9' });
      const ema21 = chart.addSeries(LineSeries, { color: '#F59E0B', lineWidth: 2, title: 'EMA21' });
      const ema50 = chart.addSeries(LineSeries, { color: '#A78BFA', lineWidth: 1, title: 'EMA50' });
      ema9.setData(bars.filter((b) => b.ema9 !== null).map((b) => ({ time: b.timeSec as UTCTimestamp, value: b.ema9! })));
      ema21.setData(bars.filter((b) => b.ema21 !== null).map((b) => ({ time: b.timeSec as UTCTimestamp, value: b.ema21! })));
      ema50.setData(bars.filter((b) => b.ema50 !== null).map((b) => ({ time: b.timeSec as UTCTimestamp, value: b.ema50! })));
    }
    if (showVwap) {
      const vwapS = chart.addSeries(LineSeries, { color: '#EC4899', lineWidth: 1, lineStyle: LineStyle.Dashed, title: 'VWAP' });
      vwapS.setData(bars.filter((b) => b.vwap !== null).map((b) => ({ time: b.timeSec as UTCTimestamp, value: b.vwap! })));
    }
    if (showVpvr) {
      const pocS = chart.addSeries(LineSeries, { color: '#FACC15', lineWidth: 2, lineStyle: LineStyle.Dotted, title: 'POC' });
      const vahS = chart.addSeries(LineSeries, { color: '#475569', lineWidth: 1, lineStyle: LineStyle.Dotted, title: 'VAH' });
      const valS = chart.addSeries(LineSeries, { color: '#475569', lineWidth: 1, lineStyle: LineStyle.Dotted, title: 'VAL' });
      pocS.setData(bars.filter((b) => b.poc !== null).map((b) => ({ time: b.timeSec as UTCTimestamp, value: b.poc! })));
      vahS.setData(bars.filter((b) => b.vah !== null).map((b) => ({ time: b.timeSec as UTCTimestamp, value: b.vah! })));
      valS.setData(bars.filter((b) => b.val !== null).map((b) => ({ time: b.timeSec as UTCTimestamp, value: b.val! })));
    }

    if (investigation.trade.entryPrice > 0) {
      candleSeries.createPriceLine({
        price: investigation.trade.entryPrice,
        color: '#38BDF8',
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        title: `ENTRY ${investigation.trade.direction}`
      });
    }
    if (investigation.trade.slPrice > 0) {
      candleSeries.createPriceLine({
        price: investigation.trade.slPrice,
        color: '#DC2626',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        title: 'SL (-8% Net)'
      });
    }
    if (investigation.trade.tp1Price && investigation.trade.tp1Price > 0) {
      candleSeries.createPriceLine({
        price: investigation.trade.tp1Price,
        color: '#16A34A',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        title: 'TP1 (+5.5% Net)'
      });
    }

    const entrySec = Math.floor(investigation.trade.entryTimestampMs / 1000);
    const closestEntry = bars.reduce((best, b) =>
      Math.abs(b.timeSec - entrySec) < Math.abs(best.timeSec - entrySec) ? b : best
    );
    const markers = [
      {
        time: closestEntry.timeSec as UTCTimestamp,
        position: investigation.trade.direction === 'LONG' ? ('belowBar' as const) : ('aboveBar' as const),
        color: '#38BDF8',
        shape: investigation.trade.direction === 'LONG' ? ('arrowUp' as const) : ('arrowDown' as const),
        text: `ENTRY ${investigation.trade.direction}`
      }
    ];
    if (investigation.trade.exitTimestampMs) {
      const exitSec = Math.floor(investigation.trade.exitTimestampMs / 1000);
      const closestExit = bars.reduce((best, b) =>
        Math.abs(b.timeSec - exitSec) < Math.abs(best.timeSec - exitSec) ? b : best
      );
      markers.push({
        time: closestExit.timeSec as UTCTimestamp,
        position: investigation.trade.outcome === 'WIN' ? ('aboveBar' as const) : ('belowBar' as const),
        color: investigation.trade.outcome === 'WIN' ? '#16A34A' : '#DC2626',
        shape: investigation.trade.outcome === 'WIN' ? ('arrowUp' as const) : ('arrowDown' as const),
        text: `${investigation.trade.outcome} (${investigation.trade.netRoiPct}%)`
      });
    }
    createSeriesMarkers(candleSeries, markers.sort((a, b) => Number(a.time) - Number(b.time)));
    chart.timeScale().fitContent();

    // Oscillator / Flow Sub-Pane
    const oscChart = createChart(oscContainer, {
      layout: { background: { type: ColorType.Solid, color: '#0B0E14' }, textColor: '#94A3B8' },
      grid: { vertLines: { color: '#1E293B' }, horzLines: { color: '#1E293B' } },
      width: oscContainer.clientWidth || 720,
      height: 150,
      timeScale: { timeVisible: true, borderColor: '#1E293B' },
      rightPriceScale: { borderColor: '#1E293B' }
    });

    if (oscPane === 'volume') {
      const volS = oscChart.addSeries(HistogramSeries, { color: '#3B82F6', title: 'Volume' });
      volS.setData(
        bars.map((b) => ({
          time: b.timeSec as UTCTimestamp,
          value: b.volume,
          color: b.close >= b.open ? 'rgba(22,163,74,0.65)' : 'rgba(220,38,38,0.65)'
        }))
      );
    } else if (oscPane === 'macd') {
      const macdS = oscChart.addSeries(HistogramSeries, { title: 'MACD Hist' });
      macdS.setData(
        bars.filter((b) => b.macdHist !== null).map((b) => ({
          time: b.timeSec as UTCTimestamp,
          value: b.macdHist!,
          color: (b.macdHist || 0) >= 0 ? '#16A34A' : '#DC2626'
        }))
      );
    } else {
      const lineS = oscChart.addSeries(LineSeries, {
        color: oscPane === 'cvd' ? '#06B6D4' : oscPane === 'rsi' ? '#A78BFA' : '#F59E0B',
        lineWidth: 2,
        title: oscPane.toUpperCase()
      });
      lineS.setData(
        bars
          .map((b) => ({
            time: b.timeSec as UTCTimestamp,
            value: oscPane === 'cvd' ? b.cvd : oscPane === 'rsi' ? b.rsi14 : b.atrPct
          }))
          .filter((x): x is { time: UTCTimestamp; value: number } => x.value !== null)
      );
    }
    oscChart.timeScale().fitContent();

    const handleResize = () => {
      if (container.clientWidth > 0) chart.applyOptions({ width: container.clientWidth });
      if (oscContainer.clientWidth > 0) oscChart.applyOptions({ width: oscContainer.clientWidth });
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      chart.remove();
      oscChart.remove();
    };
  }, [section, investigation, showEma, showVwap, showVpvr, oscPane]);

  // Render BTC Correlation Overlay Chart
  useEffect(() => {
    if (section !== 'btc' || !investigation?.replaySeries?.length) return;
    const container = btcContainerRef.current;
    if (!container) return;

    const valid = investigation.replaySeries.filter((b) => b.btcClose !== null && b.btcClose > 0);
    if (!valid.length) return;
    const baseSym = valid[0].close || 1;
    const baseBtc = valid[0].btcClose || 1;

    const chart = createChart(container, {
      layout: { background: { type: ColorType.Solid, color: '#0B0E14' }, textColor: '#94A3B8' },
      grid: { vertLines: { color: '#1E293B' }, horzLines: { color: '#1E293B' } },
      width: container.clientWidth || 720,
      height: 280,
      timeScale: { timeVisible: true, borderColor: '#1E293B' },
      rightPriceScale: { borderColor: '#1E293B' }
    });
    const symSeries = chart.addSeries(LineSeries, { color: '#38BDF8', lineWidth: 2, title: `${investigation.trade.symbol} %` });
    const btcSeries = chart.addSeries(LineSeries, { color: '#F59E0B', lineWidth: 2, title: 'BTCUSDT %' });

    symSeries.setData(valid.map((b) => ({ time: b.timeSec as UTCTimestamp, value: Number((((b.close - baseSym) / baseSym) * 100).toFixed(2)) })));
    btcSeries.setData(valid.map((b) => ({ time: b.timeSec as UTCTimestamp, value: Number((((b.btcClose! - baseBtc) / baseBtc) * 100).toFixed(2)) })));
    chart.timeScale().fitContent();

    const onResize = () => {
      if (container.clientWidth > 0) chart.applyOptions({ width: container.clientWidth });
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.remove();
    };
  }, [section, investigation]);

  const filteredTrades = useMemo(() => {
    const list = overview?.trades || [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter((t) => {
      if (outcomeFilter !== 'ALL' && t.outcome !== outcomeFilter) return false;
      if (directionFilter !== 'ALL' && t.direction !== directionFilter) return false;
      if (q && !t.symbol.toLowerCase().includes(q) && !t.tradeId.toLowerCase().includes(q) && !t.sourceSystem.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [overview?.trades, searchQuery, outcomeFilter, directionFilter]);

  const filteredRegistry = useMemo(() => {
    const list = overview?.indicatorRegistry || [];
    return list.filter((ind) => {
      if (registryCatFilter !== 'ALL' && ind.category !== registryCatFilter) return false;
      if (registryStatusFilter !== 'ALL' && ind.executionStatus !== registryStatusFilter) return false;
      return true;
    });
  }, [overview?.indicatorRegistry, registryCatFilter, registryStatusFilter]);

  const handleCopyMarkdown = async () => {
    if (!investigation?.markdownReport) return;
    try {
      await navigator.clipboard.writeText(investigation.markdownReport);
      setCopiedReport(true);
      setTimeout(() => setCopiedReport(false), 2000);
    } catch {
      // Fallback ignored
    }
  };

  const handleExportJson = () => {
    if (!investigation) return;
    const blob = new Blob([JSON.stringify(investigation, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `forensics-${investigation.trade.symbol}-${investigation.trade.tradeId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const stats = overview?.portfolioAnalytics;

  return (
    <div className="min-h-screen bg-[#0B0E14] text-slate-100 pb-28 px-4 pt-5 font-sans">
      {/* Top Workbench Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setCurrentScreen('analytics')}
            className="w-9 h-9 rounded-lg bg-[#111622] border border-slate-800 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer"
            title="Back to Analytics"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <h1 className="text-lg font-bold tracking-tight text-white">
              DeltaRiver Trade Forensics & Full Indicator Audit
            </h1>
            <p className="text-xs text-slate-400">
              Read-only historical investigation, 10-timestamp zero-look-ahead replay, & root cause analytics
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {zeroLookAhead && (
            <span
              className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-mono font-semibold flex items-center gap-1.5 ${
                zeroLookAhead.passed
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-400'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {zeroLookAhead.passed ? `Zero-Look-Ahead Verified (${zeroLookAhead.checkedFields} checks)` : 'Look-Ahead Warning'}
            </span>
          )}

          <button
            type="button"
            onClick={handleRunBatchAudit}
            disabled={runningBatch || loadingOverview}
            className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${runningBatch ? 'animate-spin' : ''}`} />
            <span>{runningBatch ? 'Auditing 30 Trades...' : batchAudit ? `Re-Audit Batch (${batchAudit.auditedCount})` : 'Run 30-Trade Batch Audit'}</span>
          </button>

          <button
            type="button"
            onClick={() => void loadOverview()}
            disabled={loadingOverview}
            className="px-3 py-1.5 rounded-lg bg-[#111622] border border-slate-800 hover:border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />
            <span>Sync DB</span>
          </button>
        </div>
      </div>

      {/* Primary Portfolio Summary Strip */}
      {stats && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 my-4">
          <div className="bg-[#111622] border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">Unified Trade Ledger</div>
            <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">{stats.totalTrades}</div>
            <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
              {stats.wins}W / {stats.losses}L / {stats.breakeven}BE / {stats.openTrades} Open
            </div>
          </div>

          <div className="bg-[#111622] border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">Win Rate & Profit Factor</div>
            <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
              {stats.winRatePct}% <span className="text-sm text-slate-400">· PF {stats.profitFactor ?? '—'}</span>
            </div>
            <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
              Avg Win +{stats.avgWinNetRoiPct}% | Avg Loss {stats.avgLossNetRoiPct}%
            </div>
          </div>

          <div className="bg-[#111622] border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">Expectancy & Max Drawdown</div>
            <div className={`text-xl font-bold font-mono tabular-nums mt-1 ${stats.expectancyNetRoiPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {stats.expectancyNetRoiPct >= 0 ? '+' : ''}{stats.expectancyNetRoiPct}% <span className="text-xs text-slate-400">({stats.expectancyR ?? '—'}R)</span>
            </div>
            <div className="text-[11px] text-rose-400 font-mono tabular-nums mt-0.5">
              Max DD -{stats.maxDrawdownNetRoiPct}% · Avg Hold {stats.avgHoldMinutes ?? '—'}m
            </div>
          </div>

          <div className="bg-[#111622] border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">Walk-Forward (60% IS / 40% OOS)</div>
            <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
              {stats.walkForwardValidation.inSampleWinRatePct}% → {stats.walkForwardValidation.outOfSampleWinRatePct}%
            </div>
            <div className={`text-[11px] font-mono tabular-nums mt-0.5 ${stats.walkForwardValidation.stabilityDeltaPct >= 0 ? 'text-emerald-400' : 'text-amber-400'}`}>
              OOS Drift {stats.walkForwardValidation.stabilityDeltaPct >= 0 ? '+' : ''}{stats.walkForwardValidation.stabilityDeltaPct}% ({stats.walkForwardValidation.outOfSampleCount} trades)
            </div>
          </div>
        </div>
      )}

      {overviewError && (
        <div className="mb-4 p-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-300 text-xs">
          {overviewError}
        </div>
      )}

      {/* Main Split Workspace: Left 12-Section Navigation + Content Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* 12-Section Sidebar */}
        <aside className="lg:col-span-3 space-y-2">
          <div className="bg-[#111622] border border-slate-800 rounded-xl p-2">
            <div className="px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              12 Forensics Modules
            </div>
            <nav className="grid grid-cols-2 lg:grid-cols-1 gap-1 mt-1">
              {SECTION_NAV.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSection(item.id)}
                    className={`w-full text-left px-2.5 py-2 rounded-lg text-xs font-medium flex items-center gap-2 transition-colors cursor-pointer ${
                      active
                        ? 'bg-blue-600/20 text-blue-300 border border-blue-500/40'
                        : 'text-slate-300 hover:bg-slate-800/60 border border-transparent'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Active Investigated Trade Context Card */}
          {investigation && (
            <div className="bg-[#111622] border border-slate-800 rounded-xl p-3 space-y-1.5">
              <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">Active Investigation</div>
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-white">{investigation.trade.pair}</span>
                <span className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold ${outcomeTone(investigation.trade.outcome)}`}>
                  {investigation.trade.outcome}
                </span>
              </div>
              <div className="text-xs font-mono tabular-nums text-slate-300">
                {investigation.trade.direction} · {investigation.trade.leverage}x · {investigation.trade.netRoiPct >= 0 ? '+' : ''}{investigation.trade.netRoiPct}%
              </div>
              <div className="text-[11px] text-amber-300 font-mono truncate" title={investigation.primaryRootCause}>
                {investigation.primaryRootCause}
              </div>
              <div className="text-[10px] text-slate-500 font-mono truncate">{investigation.trade.tradeId}</div>
            </div>
          )}
        </aside>

        {/* Right Workspace Content */}
        <main className="lg:col-span-9 bg-[#111622] border border-slate-800 rounded-xl p-4 min-h-[540px]">
          {loadingTrade && section !== 'history' && section !== 'strategy' && section !== 'quality' && section !== 'rootcauses' && section !== 'indperf' && (
            <div className="mb-3 p-2.5 rounded-lg bg-blue-500/10 border border-blue-500/30 text-xs text-blue-300 flex items-center gap-2">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              <span>Reconstructing historical Binance/Bybit OHLCV bars & zero-look-ahead checkpoints...</span>
            </div>
          )}
          {tradeError && (
            <div className="mb-3 p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
              {tradeError}
            </div>
          )}

          {/* SECTION 1: TRADE HISTORY */}
          {section === 'history' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-white">Historical & Live Trades ({filteredTrades.length})</h2>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter symbol, ID, source..."
                      className="bg-[#0B0E14] border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white outline-none focus:border-blue-500"
                    />
                  </div>
                  <select
                    value={outcomeFilter}
                    onChange={(e) => setOutcomeFilter(e.target.value as typeof outcomeFilter)}
                    className="bg-[#0B0E14] border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value="ALL">All Outcomes</option>
                    <option value="WIN">WIN</option>
                    <option value="LOSS">LOSS</option>
                    <option value="BE">BE</option>
                    <option value="OPEN">OPEN</option>
                  </select>
                  <select
                    value={directionFilter}
                    onChange={(e) => setDirectionFilter(e.target.value as typeof directionFilter)}
                    className="bg-[#0B0E14] border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value="ALL">LONG & SHORT</option>
                    <option value="LONG">LONG</option>
                    <option value="SHORT">SHORT</option>
                  </select>
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-800 rounded-lg">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0B0E14] text-[11px] uppercase text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-2.5 px-3">Pair / TF</th>
                      <th className="py-2.5 px-3">Side</th>
                      <th className="py-2.5 px-3">Outcome</th>
                      <th className="py-2.5 px-3 text-right">Net ROI</th>
                      <th className="py-2.5 px-3 text-right">Entry</th>
                      <th className="py-2.5 px-3 text-right">Score</th>
                      <th className="py-2.5 px-3">Engine</th>
                      <th className="py-2.5 px-3">Entry Time</th>
                      <th className="py-2.5 px-3 text-right">Data%</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 font-mono tabular-nums">
                    {filteredTrades.slice(0, 120).map((t) => {
                      const isSel = selectedTradeId === t.tradeId;
                      return (
                        <tr
                          key={t.tradeId}
                          onClick={() => {
                            void investigateTrade(t.tradeId);
                            setSection('investigation');
                          }}
                          className={`cursor-pointer transition-colors ${
                            isSel ? 'bg-blue-600/15' : 'hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="py-2 px-3 font-sans font-semibold text-white">
                            {t.pair} <span className="text-[10px] text-slate-400 font-mono">{t.timeframe}</span>
                          </td>
                          <td className={`py-2 px-3 font-bold ${t.direction === 'LONG' ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {t.direction} {t.leverage}x
                          </td>
                          <td className="py-2 px-3">
                            <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${outcomeTone(t.outcome)}`}>
                              {t.outcome}
                            </span>
                          </td>
                          <td className={`py-2 px-3 text-right font-bold ${t.netRoiPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {t.netRoiPct >= 0 ? '+' : ''}{t.netRoiPct.toFixed(2)}%
                          </td>
                          <td className="py-2 px-3 text-right text-slate-300">${formatDynamicPrice(t.entryPrice)}</td>
                          <td className="py-2 px-3 text-right text-slate-300">{t.score}%</td>
                          <td className="py-2 px-3 font-sans text-[11px] text-slate-400 truncate max-w-[140px]">
                            {t.sourceSystem}
                          </td>
                          <td className="py-2 px-3 text-[11px] text-slate-400">{fmtTime(t.entryTimestampMs)}</td>
                          <td className="py-2 px-3 text-right text-slate-300">{t.completenessPct}%</td>
                        </tr>
                      );
                    })}
                    {filteredTrades.length === 0 && (
                      <tr>
                        <td colSpan={9} className="py-8 text-center text-slate-400 font-sans">
                          {loadingOverview ? 'Loading Supabase & backup trade history...' : 'No trades match active filters.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SECTION 2: TRADE INVESTIGATION (A-O REPORT) */}
          {section === 'investigation' && investigation && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                <div>
                  <h2 className="text-sm font-bold text-white">
                    Structured Trade Root Cause Report (Sections A–O)
                  </h2>
                  <p className="text-xs text-slate-400">
                    {investigation.trade.pair} · {investigation.trade.direction} · Market Feed: {investigation.marketDataAudit.feedSource}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyMarkdown}
                    className="px-2.5 py-1.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-700 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedReport ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedReport ? 'Copied' : 'Copy Markdown'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportJson}
                    className="px-2.5 py-1.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-700 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export JSON</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                {Object.entries(investigation.reportSections).map(([k, val]) => (
                  <div key={k} className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-blue-400 mb-1">
                      {k.replace(/_/g, ' ')}
                    </div>
                    {Array.isArray(val) ? (
                      <ul className="list-disc pl-4 space-y-1 text-slate-200 leading-relaxed">
                        {val.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-slate-200 leading-relaxed font-mono text-[11px]">{val}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* SECTION 3: INDICATOR FORENSICS (10 TIMESTAMPS + COMPLETE 12-CATEGORY INVENTORY) */}
          {section === 'indicators' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-white">Indicator Forensics & Codebase Registry</h2>
                <div className="flex gap-1.5 bg-[#0B0E14] border border-slate-800 rounded-lg p-1">
                  <button
                    type="button"
                    onClick={() => setIndicatorSubView('timeline')}
                    className={`px-3 py-1 rounded text-xs font-semibold cursor-pointer ${
                      indicatorSubView === 'timeline' ? 'bg-blue-600 text-white' : 'text-slate-400'
                    }`}
                  >
                    10-Timestamp Replay
                  </button>
                  <button
                    type="button"
                    onClick={() => setIndicatorSubView('inventory')}
                    className={`px-3 py-1 rounded text-xs font-semibold cursor-pointer ${
                      indicatorSubView === 'inventory' ? 'bg-blue-600 text-white' : 'text-slate-400'
                    }`}
                  >
                    Full Inventory ({overview?.indicatorRegistry.length || 0})
                  </button>
                </div>
              </div>

              {indicatorSubView === 'timeline' && investigation && (
                <>
                  {/* Recorded vs Reconstructed Parity Audit */}
                  <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3 text-xs">
                    <div className="font-semibold text-slate-200 mb-1">
                      Recorded vs Reconstructed Parity Check ({investigation.recordedVsReconstructedParity.hasRecordedSnapshot ? 'Snapshot Recorded at Entry' : 'No Recorded Snapshot — Reconstructed Only'})
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono tabular-nums text-[11px]">
                      <div>ADX: Rec {investigation.recordedVsReconstructedParity.adxRecorded ?? 'NULL'} / Calc {investigation.recordedVsReconstructedParity.adxReconstructed ?? 'NULL'}</div>
                      <div>RSI: Rec {investigation.recordedVsReconstructedParity.rsiRecorded ?? 'NULL'} / Calc {investigation.recordedVsReconstructedParity.rsiReconstructed ?? 'NULL'}</div>
                      <div>ATR%: Rec {investigation.recordedVsReconstructedParity.atrPctRecorded ?? 'NULL'} / Calc {investigation.recordedVsReconstructedParity.atrPctReconstructed ?? 'NULL'}</div>
                      <div>Score: Rec {investigation.recordedVsReconstructedParity.scoreRecorded ?? 'NULL'} / Calc {investigation.recordedVsReconstructedParity.scoreReconstructed ?? 'NULL'}</div>
                    </div>
                  </div>

                  <div className="overflow-x-auto border border-slate-800 rounded-lg">
                    <table className="w-full text-left text-[11px] font-mono tabular-nums">
                      <thead className="bg-[#0B0E14] text-slate-400 border-b border-slate-800">
                        <tr>
                          <th className="py-2 px-2.5">Checkpoint</th>
                          <th className="py-2 px-2.5 text-right">Bars</th>
                          <th className="py-2 px-2.5 text-right">Close</th>
                          <th className="py-2 px-2.5 text-right">ADX14</th>
                          <th className="py-2 px-2.5 text-right">RSI14</th>
                          <th className="py-2 px-2.5 text-right">ATR%</th>
                          <th className="py-2 px-2.5 text-right">VolR</th>
                          <th className="py-2 px-2.5 text-right">EMA21Δ</th>
                          <th className="py-2 px-2.5 text-right">CVD Slope</th>
                          <th className="py-2 px-2.5">HTF 1H/4H</th>
                          <th className="py-2 px-2.5 text-right">CHOP</th>
                          <th className="py-2 px-2.5 text-right">Classic</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {investigation.checkpoints.map((cp) => (
                          <tr
                            key={cp.checkpoint}
                            className={cp.checkpoint === 'entry' ? 'bg-blue-600/15 text-white font-semibold' : cp.checkpoint === 'exit' ? 'bg-slate-800/40' : ''}
                          >
                            <td className="py-2 px-2.5 text-blue-300">{cp.checkpoint}</td>
                            <td className="py-2 px-2.5 text-right">{cp.candleCountUsed}</td>
                            <td className="py-2 px-2.5 text-right">{cp.closePrice !== null ? formatDynamicPrice(cp.closePrice) : 'NULL'}</td>
                            <td className="py-2 px-2.5 text-right">{cp.adx14 ?? 'NULL'}</td>
                            <td className="py-2 px-2.5 text-right">{cp.rsi14 ?? 'NULL'}</td>
                            <td className="py-2 px-2.5 text-right">{cp.atr14Pct ?? 'NULL'}</td>
                            <td className="py-2 px-2.5 text-right">{cp.volumeRatio ?? 'NULL'}x</td>
                            <td className="py-2 px-2.5 text-right">{cp.ema21DistAtr ?? 'NULL'}</td>
                            <td className="py-2 px-2.5 text-right">{cp.cvd5BarSlope !== null ? cp.cvd5BarSlope.toFixed(0) : 'NULL'}</td>
                            <td className="py-2 px-2.5">{cp.htf1hTrend ?? '—'}/{cp.htf4hTrend ?? '—'}</td>
                            <td className="py-2 px-2.5 text-right">{cp.chop14 ?? 'NULL'}</td>
                            <td className="py-2 px-2.5 text-right">{cp.classicScore ?? 'NULL'}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {indicatorSubView === 'inventory' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    <select
                      value={registryCatFilter}
                      onChange={(e) => setRegistryCatFilter(e.target.value as typeof registryCatFilter)}
                      className="bg-[#0B0E14] border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                    >
                      <option value="ALL">All 12 Categories</option>
                      {['Trend', 'Momentum', 'Volume', 'Order Flow', 'Market Structure', 'Volatility', 'Support and Resistance', 'Liquidity', 'Statistical', 'Regime Detection', 'Custom Proprietary', 'AI-Derived'].map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                    <select
                      value={registryStatusFilter}
                      onChange={(e) => setRegistryStatusFilter(e.target.value as typeof registryStatusFilter)}
                      className="bg-[#0B0E14] border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                    >
                      <option value="ALL">All Statuses</option>
                      <option value="ACTIVE_DECISION">ACTIVE_DECISION</option>
                      <option value="CALCULATED_UNUSED">CALCULATED_UNUSED</option>
                      <option value="ANALYTICS_ONLY">ANALYTICS_ONLY</option>
                      <option value="SHADOW_ONLY">SHADOW_ONLY</option>
                      <option value="MISSING_DATA">MISSING_DATA</option>
                      <option value="DISABLED">DISABLED</option>
                    </select>
                  </div>
                  <div className="space-y-2">
                    {filteredRegistry.map((ind) => (
                      <div key={ind.id} className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3 text-xs space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-white">{ind.name}</span>
                          <div className="flex items-center gap-2 font-mono text-[10px]">
                            <span className="text-slate-400">{ind.category}</span>
                            <span className={`px-1.5 py-0.5 rounded border ${
                              ind.executionStatus === 'ACTIVE_DECISION'
                                ? 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10'
                                : ind.executionStatus === 'MISSING_DATA' || ind.executionStatus === 'DISABLED'
                                ? 'text-rose-400 border-rose-500/30 bg-rose-500/10'
                                : 'text-amber-300 border-amber-500/30 bg-amber-500/10'
                            }`}>
                              {ind.executionStatus}
                            </span>
                          </div>
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono">{ind.sourceFile} · {ind.sourceFunction} ({ind.timeframe})</div>
                        <div className="text-[11px] text-slate-300">{ind.formula}</div>
                        <div className="text-[11px] text-blue-300">Entry: {ind.entryInfluence} · Weight: {ind.strategyWeight}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SECTION 4: ENTRY ANALYSIS */}
          {section === 'entry' && investigation && (
            <div className="space-y-4">
              <h2 className="text-sm font-bold text-white">Entry Decision Forensics ({investigation.trade.pair})</h2>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono tabular-nums">
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-400">Supporting / Opposing</div>
                  <div className="text-sm font-bold text-white mt-0.5">
                    <span className="text-emerald-400">{investigation.entryDecisionForensics.supportingIndicators.length}</span> /{' '}
                    <span className="text-rose-400">{investigation.entryDecisionForensics.opposingIndicators.length}</span>
                  </div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-400">POC / VAH / VAL Dist</div>
                  <div className="text-sm font-bold text-white mt-0.5">{investigation.entryDecisionForensics.pocProximityPct ?? 'NULL'}%</div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-400">EMA21 Dist / Vol</div>
                  <div className="text-sm font-bold text-white mt-0.5">
                    {investigation.entryDecisionForensics.ema21DistAtr ?? 'NULL'}x / {investigation.entryDecisionForensics.volumeRatioAtEntry ?? 'NULL'}x
                  </div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-400">BTC Alignment / Regime</div>
                  <div className="text-sm font-bold text-white mt-0.5">
                    {investigation.entryDecisionForensics.btcAlignment} · {investigation.entryDecisionForensics.regimeAtEntry}
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-800 rounded-lg">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0B0E14] text-[11px] uppercase text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-2 px-3">Indicator</th>
                      <th className="py-2 px-3">Category</th>
                      <th className="py-2 px-3">Signal @ Entry</th>
                      <th className="py-2 px-3">Entry Value</th>
                      <th className="py-2 px-3">Exit Value</th>
                      <th className="py-2 px-3">Verdict</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 font-mono tabular-nums">
                    {investigation.entryDecisionForensics.allEvaluatedIndicators.map((ev) => (
                      <tr key={ev.indicatorId}>
                        <td className="py-2 px-3 font-sans font-semibold text-white">{ev.name}</td>
                        <td className="py-2 px-3 font-sans text-slate-400">{ev.category}</td>
                        <td className={`py-2 px-3 font-bold ${ev.directionAtEntry === 'BULLISH' ? 'text-emerald-400' : ev.directionAtEntry === 'BEARISH' ? 'text-rose-400' : 'text-slate-400'}`}>
                          {ev.directionAtEntry}
                        </td>
                        <td className="py-2 px-3 text-slate-300">{ev.valueAtEntry}</td>
                        <td className="py-2 px-3 text-slate-400">{ev.valueAtExit}</td>
                        <td className={`py-2 px-3 font-bold ${ev.alignedWithTrade === true ? 'text-emerald-400' : ev.alignedWithTrade === false ? 'text-rose-400' : 'text-slate-400'}`}>
                          {ev.alignedWithTrade === true ? 'SUPPORTED' : ev.alignedWithTrade === false ? 'OPPOSED' : 'NEUTRAL'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SECTION 5: EXIT & SL ANALYSIS */}
          {section === 'exit' && investigation && (
            <div className="space-y-4">
              <h2 className="text-sm font-bold text-white">Exit, MFE/MAE & Stop-Loss Forensics</h2>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums text-xs">
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                  <div className="text-[10px] text-slate-400">Realized Net ROI & R</div>
                  <div className={`text-lg font-bold mt-0.5 ${investigation.exitAndSlForensics.netRoiPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {investigation.exitAndSlForensics.netRoiPct >= 0 ? '+' : ''}{investigation.exitAndSlForensics.netRoiPct}% ({investigation.exitAndSlForensics.realizedRMultiple ?? '—'}R)
                  </div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                  <div className="text-[10px] text-slate-400">MFE / MAE (Net ROI)</div>
                  <div className="text-lg font-bold text-white mt-0.5">
                    <span className="text-emerald-400">+{investigation.exitAndSlForensics.mfeNetRoiPct}%</span> /{' '}
                    <span className="text-rose-400">{investigation.exitAndSlForensics.maeNetRoiPct}%</span>
                  </div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                  <div className="text-[10px] text-slate-400">SL Risk vs ATR(14)</div>
                  <div className={`text-lg font-bold mt-0.5 ${investigation.exitAndSlForensics.slInsideNormalAtrNoise ? 'text-rose-400' : 'text-emerald-400'}`}>
                    {investigation.exitAndSlForensics.atrToSlRatio ?? 'NULL'}x ATR
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {investigation.exitAndSlForensics.slInsideNormalAtrNoise ? 'Inside normal noise (<1.2x)' : 'Above noise threshold'}
                  </div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                  <div className="text-[10px] text-slate-400">Hold / Time to MFE</div>
                  <div className="text-lg font-bold text-white mt-0.5">
                    {fmtDuration(investigation.exitAndSlForensics.holdDurationMs)} / {fmtDuration(investigation.exitAndSlForensics.timeToMfeMs)}
                  </div>
                </div>
              </div>

              <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3.5 text-xs space-y-2">
                <div><span className="text-slate-400">Volatility Pre → During:</span> <span className="font-mono text-white">{investigation.exitAndSlForensics.volatilityBeforeEntryAtrPct ?? 'NULL'}% → {investigation.exitAndSlForensics.volatilityDuringTradeAtrPct ?? 'NULL'}% (Ratio {investigation.exitAndSlForensics.volatilityExpansionRatio ?? 'NULL'}x)</span></div>
                <div><span className="text-slate-400">First SL Candle Touch:</span> <span className="font-mono text-white">{investigation.exitAndSlForensics.slTouchedBarIso || 'Not touched'}</span></div>
                <div><span className="text-slate-400">First TP1 Candle Touch:</span> <span className="font-mono text-white">{investigation.exitAndSlForensics.tp1TouchedBarIso || 'Not touched'}</span></div>
                <div><span className="text-slate-400">Same-Bar Wick Ambiguity:</span> <span className={`font-mono ${investigation.exitAndSlForensics.sameBarWickTrapDetected ? 'text-amber-400' : 'text-emerald-400'}`}>{investigation.exitAndSlForensics.sameBarWickTrapDetected ? 'YES (SL & TP1 touched same bar)' : 'NO'}</span></div>
              </div>
            </div>
          )}

          {/* SECTION 6: AI AGENT DECISIONS */}
          {section === 'agents' && investigation && (
            <div className="space-y-3">
              <h2 className="text-sm font-bold text-white">AI Agent & Specialist Decisions (Recorded vs Reconstructed)</h2>
              <div className="space-y-2.5">
                {investigation.agentDecisions.map((ag) => (
                  <div key={`${ag.agentId}_${ag.decisionSource}`} className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3 text-xs space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-white">{ag.agentName}</span>
                      <div className="flex items-center gap-2 font-mono text-[10px]">
                        <span className={`px-1.5 py-0.5 rounded border ${ag.decisionSource === 'RECORDED' ? 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10' : 'text-amber-300 border-amber-500/30 bg-amber-500/10'}`}>
                          {ag.decisionSource}
                        </span>
                        <span className="text-blue-300 font-bold">{ag.verdict} ({ag.confidence ?? '—'})</span>
                      </div>
                    </div>
                    <p className="text-slate-300">{ag.reason}</p>
                    <div className="text-[11px] font-mono text-slate-400">
                      Supporting: {ag.supportingFactors.join(', ') || 'None'} | Opposing: {ag.opposingFactors.join(', ') || 'None'}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* SECTION 7: MARKET REPLAY */}
          {section === 'replay' && investigation && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-white">Historical Multi-Pane Market Replay ({investigation.trade.pair})</h2>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button type="button" onClick={() => setShowEma(!showEma)} className={`px-2 py-1 rounded border cursor-pointer ${showEma ? 'bg-blue-600/20 border-blue-500/40 text-blue-300' : 'bg-[#0B0E14] border-slate-800 text-slate-400'}`}>EMA 9/21/50</button>
                  <button type="button" onClick={() => setShowVwap(!showVwap)} className={`px-2 py-1 rounded border cursor-pointer ${showVwap ? 'bg-blue-600/20 border-blue-500/40 text-blue-300' : 'bg-[#0B0E14] border-slate-800 text-slate-400'}`}>VWAP</button>
                  <button type="button" onClick={() => setShowVpvr(!showVpvr)} className={`px-2 py-1 rounded border cursor-pointer ${showVpvr ? 'bg-blue-600/20 border-blue-500/40 text-blue-300' : 'bg-[#0B0E14] border-slate-800 text-slate-400'}`}>POC/VAH/VAL</button>
                  <select value={oscPane} onChange={(e) => setOscPane(e.target.value as typeof oscPane)} className="bg-[#0B0E14] border border-slate-800 rounded px-2 py-1 text-xs text-slate-200">
                    <option value="cvd">Sub-Pane: CVD Proxy</option>
                    <option value="rsi">Sub-Pane: RSI(14)</option>
                    <option value="macd">Sub-Pane: MACD Hist</option>
                    <option value="atr">Sub-Pane: ATR%</option>
                    <option value="volume">Sub-Pane: Volume</option>
                  </select>
                </div>
              </div>
              <div ref={replayContainerRef} className="w-full rounded-lg border border-slate-800 overflow-hidden" />
              <div ref={oscContainerRef} className="w-full rounded-lg border border-slate-800 overflow-hidden" />

              <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                <div className="text-[11px] font-bold uppercase text-slate-400 mb-2">Execution & Lifecycle Events</div>
                <div className="space-y-1.5 text-xs font-mono">
                  {investigation.trade.executionEvents.map((ev, idx) => (
                    <div key={idx} className="flex flex-wrap items-center justify-between gap-2 py-1 border-b border-slate-800/60 last:border-0">
                      <span className="text-blue-300">{ev.eventType}</span>
                      <span className="text-slate-300">{ev.details}</span>
                      <span className="text-slate-500">{fmtTime(ev.eventTimeMs)} ({ev.source})</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* SECTION 8: BTC CORRELATION */}
          {section === 'btc' && investigation && (
            <div className="space-y-3">
              <h2 className="text-sm font-bold text-white">BTC Macro Correlation & Shock Attribution</h2>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums text-xs">
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                  <div className="text-[10px] text-slate-400">Corr Pre / During</div>
                  <div className="text-base font-bold text-white mt-0.5">{investigation.btcCorrelationAnalysis.corrPreEntry ?? 'NULL'} / {investigation.btcCorrelationAnalysis.corrDuringTrade ?? 'NULL'}</div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                  <div className="text-[10px] text-slate-400">BTC Pre-60m Return</div>
                  <div className="text-base font-bold text-white mt-0.5">{investigation.btcCorrelationAnalysis.btcReturnPre60mPct ?? 'NULL'}%</div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                  <div className="text-[10px] text-slate-400">BTC Move During Trade</div>
                  <div className={`text-base font-bold mt-0.5 ${investigation.btcCorrelationAnalysis.btcShockDetected ? 'text-rose-400' : 'text-white'}`}>
                    {investigation.btcCorrelationAnalysis.btcReturnDuringTradePct ?? 'NULL'}%
                  </div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                  <div className="text-[10px] text-slate-400">Symbol Move During</div>
                  <div className="text-base font-bold text-white mt-0.5">{investigation.btcCorrelationAnalysis.symbolReturnDuringTradePct ?? 'NULL'}%</div>
                </div>
              </div>
              <div className="text-xs text-slate-300 bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                {investigation.btcCorrelationAnalysis.shockNote}
              </div>
              <div ref={btcContainerRef} className="w-full rounded-lg border border-slate-800 overflow-hidden" />
            </div>
          )}

          {/* SECTION 9: ROOT CAUSE ANALYTICS */}
          {section === 'rootcauses' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-white">Root Cause Taxonomy Distribution</h2>
                {!batchAudit && (
                  <button
                    type="button"
                    onClick={handleRunBatchAudit}
                    disabled={runningBatch}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 text-xs font-semibold text-white cursor-pointer"
                  >
                    {runningBatch ? 'Auditing...' : 'Run Batch Audit to Populate'}
                  </button>
                )}
              </div>
              {batchAudit ? (
                <div className="space-y-2">
                  {batchAudit.rootCauseDistribution.map((rc) => (
                    <div key={rc.code} className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3 text-xs space-y-1.5">
                      <div className="flex items-center justify-between font-mono tabular-nums">
                        <span className="font-bold text-white">{rc.code}</span>
                        <span className="text-slate-300">
                          {rc.count} trades ({rc.wins}W / {rc.losses}L) · Avg {rc.avgNetRoiPct >= 0 ? '+' : ''}{rc.avgNetRoiPct}%
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {rc.sampleTrades.map((st) => (
                          <button
                            key={st.tradeId}
                            type="button"
                            onClick={() => {
                              void investigateTrade(st.tradeId);
                              setSection('investigation');
                            }}
                            className="px-2 py-1 rounded bg-[#111622] border border-slate-800 hover:border-blue-500/40 text-[11px] font-mono text-slate-300 cursor-pointer"
                          >
                            {st.pair} ({st.netRoiPct >= 0 ? '+' : ''}{st.netRoiPct}%)
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-12 text-center text-xs text-slate-400">
                  Click "Run Batch Audit" above to reconstruct & classify 30 historical trades across the 13 root cause classes.
                </div>
              )}
            </div>
          )}

          {/* SECTION 10: INDICATOR PERFORMANCE */}
          {section === 'indperf' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-white">Empirical Indicator Win Rate & Expectancy</h2>
                {!batchAudit && (
                  <button
                    type="button"
                    onClick={handleRunBatchAudit}
                    disabled={runningBatch}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 text-xs font-semibold text-white cursor-pointer"
                  >
                    {runningBatch ? 'Auditing...' : 'Compute from Batch Audit'}
                  </button>
                )}
              </div>
              {batchAudit ? (
                <div className="overflow-x-auto border border-slate-800 rounded-lg">
                  <table className="w-full text-left text-xs font-mono tabular-nums">
                    <thead className="bg-[#0B0E14] text-[11px] uppercase text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="py-2 px-3">Indicator</th>
                        <th className="py-2 px-3 text-right">n</th>
                        <th className="py-2 px-3 text-right">Bullish WR</th>
                        <th className="py-2 px-3 text-right">Bearish WR</th>
                        <th className="py-2 px-3 text-right">Aligned WR</th>
                        <th className="py-2 px-3 text-right">Opposed WR</th>
                        <th className="py-2 px-3 text-right">Avg ROI (Aligned)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {batchAudit.indicatorPerformance.map((row) => (
                        <tr key={row.indicatorId}>
                          <td className="py-2 px-3 font-sans font-semibold text-white">{row.name}</td>
                          <td className="py-2 px-3 text-right text-slate-400">{row.sampleSize}</td>
                          <td className="py-2 px-3 text-right text-emerald-400">{row.bullishWinRatePct !== null ? `${row.bullishWinRatePct}% (${row.bullishTrades})` : '—'}</td>
                          <td className="py-2 px-3 text-right text-rose-400">{row.bearishWinRatePct !== null ? `${row.bearishWinRatePct}% (${row.bearishTrades})` : '—'}</td>
                          <td className="py-2 px-3 text-right font-bold text-white">{row.alignedWinRatePct !== null ? `${row.alignedWinRatePct}% (${row.alignedTrades})` : '—'}</td>
                          <td className="py-2 px-3 text-right text-slate-400">{row.opposedWinRatePct !== null ? `${row.opposedWinRatePct}% (${row.opposedTrades})` : '—'}</td>
                          <td className={`py-2 px-3 text-right font-bold ${(row.avgNetRoiWhenAlignedPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {row.avgNetRoiWhenAlignedPct !== null ? `${row.avgNetRoiWhenAlignedPct >= 0 ? '+' : ''}${row.avgNetRoiWhenAlignedPct}%` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="py-12 text-center text-xs text-slate-400">
                  Run Batch Audit to inspect empirical Bullish / Bearish / Aligned win rates with sample sizes.
                </div>
              )}
            </div>
          )}

          {/* SECTION 11: STRATEGY PERFORMANCE */}
          {section === 'strategy' && stats && (
            <div className="space-y-4">
              <h2 className="text-sm font-bold text-white">Strategy Breakdown & Walk-Forward Validation</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono tabular-nums">
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3 space-y-1.5">
                  <div className="text-[11px] font-sans font-bold uppercase text-slate-400">Direction Split</div>
                  <div className="flex justify-between">
                    <span className="text-emerald-400">LONG ({stats.longStats.total})</span>
                    <span>{stats.longStats.wins}W / {stats.longStats.losses}L · {stats.longStats.winRatePct}% WR · {stats.longStats.totalNetRoiPct >= 0 ? '+' : ''}{stats.longStats.totalNetRoiPct}%</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-rose-400">SHORT ({stats.shortStats.total})</span>
                    <span>{stats.shortStats.wins}W / {stats.shortStats.losses}L · {stats.shortStats.winRatePct}% WR · {stats.shortStats.totalNetRoiPct >= 0 ? '+' : ''}{stats.shortStats.totalNetRoiPct}%</span>
                  </div>
                </div>

                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3 space-y-1.5">
                  <div className="text-[11px] font-sans font-bold uppercase text-slate-400">Walk-Forward Validation</div>
                  <div className="flex justify-between">
                    <span>In-Sample (First 60%, n={stats.walkForwardValidation.inSampleCount})</span>
                    <span>{stats.walkForwardValidation.inSampleWinRatePct}% WR · Exp {stats.walkForwardValidation.inSampleExpectancyRoiPct}%</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Out-of-Sample (Latest 40%, n={stats.walkForwardValidation.outOfSampleCount})</span>
                    <span>{stats.walkForwardValidation.outOfSampleWinRatePct}% WR · Exp {stats.walkForwardValidation.outOfSampleExpectancyRoiPct}%</span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs font-mono tabular-nums">
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3 space-y-1.5">
                  <div className="text-[11px] font-sans font-bold uppercase text-slate-400">By Leverage</div>
                  {stats.byLeverage.map((r) => (
                    <div key={r.leverage} className="flex justify-between">
                      <span>{r.leverage}x ({r.total})</span>
                      <span>{r.winRatePct}% WR · {r.totalNetRoiPct >= 0 ? '+' : ''}{r.totalNetRoiPct}%</span>
                    </div>
                  ))}
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3 space-y-1.5">
                  <div className="text-[11px] font-sans font-bold uppercase text-slate-400">By Timeframe</div>
                  {stats.byTimeframe.map((r) => (
                    <div key={r.timeframe} className="flex justify-between">
                      <span>{r.timeframe} ({r.total})</span>
                      <span>{r.winRatePct}% WR · {r.totalNetRoiPct >= 0 ? '+' : ''}{r.totalNetRoiPct}%</span>
                    </div>
                  ))}
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3 space-y-1.5">
                  <div className="text-[11px] font-sans font-bold uppercase text-slate-400">By Source Engine</div>
                  {stats.bySource.map((r) => (
                    <div key={r.source} className="flex justify-between gap-2">
                      <span className="truncate">{r.source} ({r.total})</span>
                      <span className="shrink-0">{r.winRatePct}%</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* SECTION 12: DATA QUALITY MONITOR */}
          {section === 'quality' && stats && overview && (
            <div className="space-y-4">
              <h2 className="text-sm font-bold text-white">Data Quality, Completeness & Parity Monitor</h2>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums text-xs">
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                  <div className="text-[10px] text-slate-400">Supabase Rows</div>
                  <div className="text-lg font-bold text-white mt-0.5">{overview.dataSourcesAudit.supabaseRowsLoaded}</div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                  <div className="text-[10px] text-slate-400">Local Signal / Trade Logs</div>
                  <div className="text-lg font-bold text-white mt-0.5">{overview.dataSourcesAudit.localStateRowsLoaded} / {overview.dataSourcesAudit.permanentTradeEventLines}</div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                  <div className="text-[10px] text-slate-400">Recorded Indicator Snaps</div>
                  <div className="text-lg font-bold text-emerald-400 mt-0.5">{stats.dataQualityAudit.hasRecordedIndicatorSnapshotCount} / {stats.totalTrades}</div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3">
                  <div className="text-[10px] text-slate-400">Recorded DeltaRiver Bonus</div>
                  <div className="text-lg font-bold text-blue-400 mt-0.5">{stats.dataQualityAudit.hasRecordedDeltaRiverCount}</div>
                </div>
              </div>

              <div className="bg-[#0B0E14] border border-slate-800 rounded-lg p-3.5 text-xs space-y-2">
                <div><span className="text-slate-400">Duplicates Filtered:</span> <span className="font-mono text-white">{stats.dataQualityAudit.duplicateIdsRemoved}</span></div>
                <div><span className="text-slate-400">Missing Entry / SL / TP1:</span> <span className="font-mono text-white">{stats.dataQualityAudit.missingEntryPriceCount} / {stats.dataQualityAudit.missingSlPriceCount} / {stats.dataQualityAudit.missingTp1PriceCount}</span></div>
                <div><span className="text-slate-400">Missing Recorded Indicator Snapshot:</span> <span className="font-mono text-amber-300">{stats.dataQualityAudit.missingRecordedSnapshotCount} trades (reconstructed zero-look-ahead from exchange OHLCV)</span></div>
                <div className="text-slate-300 pt-1 border-t border-slate-800">
                  <span className="text-amber-400 font-semibold">Unavailable Historical Feeds (Explicit NULL Policy):</span> {stats.dataQualityAudit.missingHistoricalDerivativesReason}
                </div>
                {batchAudit && (
                  <div className="text-slate-300 pt-1 border-t border-slate-800 font-mono">
                    Parity Audit ({batchAudit.paritySummary.tradesWithRecordedSnapshot} trades): Mean |ΔADX|={batchAudit.paritySummary.meanAbsAdxDelta ?? 'NULL'}, Mean |ΔRSI|={batchAudit.paritySummary.meanAbsRsiDelta ?? 'NULL'}, Mean |ΔATR%|={batchAudit.paritySummary.meanAbsAtrPctDelta ?? 'NULL'}
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};
