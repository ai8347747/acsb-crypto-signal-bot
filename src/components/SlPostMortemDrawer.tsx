import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  ColorType,
  LineStyle,
  IChartApi,
  ISeriesApi,
  ISeriesMarkersPluginApi,
  SeriesMarker,
  Time,
  UTCTimestamp
} from 'lightweight-charts';
import {
  X,
  AlertTriangle,
  ShieldAlert,
  Wrench,
  CheckCircle2,
  RefreshCw,
  Layers,
  Activity,
  Copy,
  Check,
  Search,
  ChevronDown,
  ChevronUp,
  Cpu,
  TrendingUp,
  XCircle
} from 'lucide-react';
import { SyncedSignalItem, formatDynamicPrice } from '../context/SignalSyncContext';
import {
  IndicatorId,
  applyIndicatorFixFromPostMortem
} from '../services/indicatorEngine';

interface SlPostMortemZone {
  type: 'BULL_OB' | 'BEAR_OB' | 'BULL_FVG' | 'BEAR_FVG';
  low: number;
  high: number;
  timeSec: number;
}

export interface LearnedCalibrationInfo {
  indicatorId: string;
  rollingWinRatePct: number;
  falseVetoRatePct: number;
  weightBefore: number;
  weightAfter: number;
  vetoMode: 'HARD_VETO' | 'SOFT_WARNING';
  adjustmentLabel: string;
  samples: number;
}

export interface DeepAuditIndicatorItem {
  indicatorId: string;
  name: string;
  cluster: string;
  category: 'Trend' | 'Oscillators' | 'Orderflow/VPVR' | 'SMC' | 'Quant/ML';
  auditGroup?: 'FAILED' | 'WARNED' | 'NEUTRAL';
  auditStatusLabel?: string;
  failureMode?: 'FALSE_CONFIRMATION' | 'FALSE_VETO' | 'FALSE_OPPOSITION';
  entryScore: number;
  hitScore: number;
  entrySignal: string;
  hitSignal: string;
  deltaScore: number;
  explanation: string;
  whatHappened?: string;
  why?: string;
  recommendedAction?: string;
  note: string;
  currentVoteWeight?: number;
  recommendedVoteWeight?: number;
  alreadyApplied?: boolean;
  learnedCalibration?: LearnedCalibrationInfo;
}

interface PostMortemResponse {
  signalId?: string;
  symbol: string;
  interval: string;
  direction: 'LONG' | 'SHORT';
  outcome: string;
  entryPrice: number;
  stopLossPrice: number;
  tpHitPrice?: number | null;
  exitPrice?: number;
  timeToHitMs?: number;
  maePct?: number;
  leveragedMaePct?: number;
  trueRMultiple?: number;
  primaryRootCause: string;
  regimeAtEntry: string;
  mtf1hBias: string;
  mtf4hBias: string;
  epTimeSec: number;
  slTimeSec: number;
  hitTimeSec?: number;
  candles: Array<{
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }>;
  orderBlocks: SlPostMortemZone[];
  fvgZones: SlPostMortemZone[];
  failedIndicators?: DeepAuditIndicatorItem[];
  succeededIndicators?: DeepAuditIndicatorItem[];
  neutralIndicators?: DeepAuditIndicatorItem[];
  allIndicators?: DeepAuditIndicatorItem[];
  misleadingIndicators?: Array<{
    indicatorId: string;
    name: string;
    cluster: string;
    zScoreAtEntry: number;
    signalAtEntry: string;
    currentVoteWeight: number;
    recommendedVoteWeight: number;
    recommendedMinVolume: number;
    reason: string;
    suggestion: string;
    alreadyApplied: boolean;
  }>;
  calibrationSummary?: {
    auditedTradesTotal: number;
    adjustedCount: number;
    boostedCount: number;
    downgradedVetoCount: number;
    alreadyAudited: boolean;
  };
  agent3Summary?: string;
  llmProvider?: string;
  engineSource?: string;
  hurstH?: number;
  chop14?: number;
  obi?: number | null;
  btcDominancePct?: number | null;
  entryVsHitAudit?: {
    entryMasterScore: number;
    hitMasterScore: number;
    entryRegime: string;
    hitRegime: string;
    entrySliceBars: number;
    hitSliceBars: number;
    quant65ActiveAtEntry: number;
    quant65ActiveAtHit: number;
    flippedAtHitCount: number;
    flippedIndicators: Array<{
      indicatorId: string;
      name: string;
      entrySignal: string;
      hitSignal: string;
    }>;
  };
}

interface SlPostMortemDrawerProps {
  signal: SyncedSignalItem;
  onClose: () => void;
}

const AUDIT_CATEGORIES: Array<'All' | 'Trend' | 'Oscillators' | 'Orderflow/VPVR' | 'SMC' | 'Quant/ML'> = [
  'All',
  'Trend',
  'Oscillators',
  'Orderflow/VPVR',
  'SMC',
  'Quant/ML'
];

let tvScriptPromise: Promise<void> | null = null;
function loadTradingViewScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if ((window as unknown as { TradingView?: { widget?: unknown } }).TradingView?.widget) {
    return Promise.resolve();
  }
  if (tvScriptPromise) return tvScriptPromise;

  tvScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-acsb-tv="true"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          tvScriptPromise = null;
          existing.remove();
          reject(new Error('TradingView script failed to load'));
        },
        { once: true }
      );
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://s3.tradingview.com/tv.js';
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.dataset.acsbTv = 'true';
    script.onload = () => resolve();
    script.onerror = () => {
      tvScriptPromise = null;
      script.remove();
      reject(new Error('TradingView widget blocked or unreachable'));
    };
    document.head.appendChild(script);
  });
  return tvScriptPromise;
}

function mapTimeframeToTvInterval(tf: string | undefined): string {
  const clean = (tf || '15m').toLowerCase().trim();
  if (clean === '1m') return '1';
  if (clean === '5m') return '5';
  if (clean === '15m') return '15';
  if (clean === '30m') return '30';
  if (clean === '1h') return '60';
  if (clean === '4h') return '240';
  if (clean === '1d') return 'D';
  return '15';
}

function formatDurationMs(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '—';
  const totalSec = Math.floor(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hrs = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return `${days}d ${hrs}h`;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m`;
  return `${totalSec}s`;
}

export const SlPostMortemDrawer: React.FC<SlPostMortemDrawerProps> = ({
  signal,
  onClose
}) => {
  const isSlTrade = signal.stoppedOut || signal.status === 'STOPPED OUT';
  const isTpTrade = !isSlTrade && (signal.highestTpHit >= 1 || signal.targets.some((t) => t.hit));
  const highestHitTarget = useMemo(() => {
    const hitTargets = signal.targets.filter((t) => t.hit);
    if (hitTargets.length > 0) {
      return hitTargets.reduce((best, cur) => (cur.level > best.level ? cur : best), hitTargets[0]);
    }
    return signal.targets[0] || null;
  }, [signal.targets]);

  const outcomeCode = isSlTrade
    ? 'SL'
    : isTpTrade
    ? `TP${Math.max(1, signal.highestTpHit || highestHitTarget?.level || 1)}`
    : 'ACTIVE';

  const hitAtMsDerived = isSlTrade
    ? signal.stoppedOutAt || 0
    : highestHitTarget?.hitAt || 0;

  const [data, setData] = useState<PostMortemResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [chartTab, setChartTab] = useState<'tradingview' | 'replay'>('tradingview');
  const [tvLoadError, setTvLoadError] = useState<string | null>(null);
  const [showOB, setShowOB] = useState<boolean>(true);
  const [showFVG, setShowFVG] = useState<boolean>(true);

  const [auditSection, setAuditSection] = useState<'failed' | 'warned' | 'neutral' | 'all'>(() =>
    isTpTrade ? 'warned' : 'failed'
  );
  const [categoryFilter, setCategoryFilter] = useState<
    'All' | 'Trend' | 'Oscillators' | 'Orderflow/VPVR' | 'SMC' | 'Quant/ML'
  >('All');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [copiedSummary, setCopiedSummary] = useState<boolean>(false);

  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [appliedIds, setAppliedIds] = useState<Record<string, boolean>>({});
  const [applyError, setApplyError] = useState<string | null>(null);

  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const priceLinesRef = useRef<Array<ReturnType<ISeriesApi<'Candlestick'>['createPriceLine']>>>([]);

  const tvContainerId = useMemo(
    () => `acsb_tv_${signal.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
    [signal.id]
  );

  const fetchPostMortem = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/portfolio/post-mortem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signalId: signal.id,
          symbol: signal.symbol,
          direction: signal.direction,
          outcome: outcomeCode,
          entryPrice: signal.entryPrice,
          stopLossPrice: signal.stopLossPrice,
          tpHitPrice: highestHitTarget?.price || 0,
          leverageNum: signal.leverageNum,
          createdAtMs: signal.createdAtMs,
          hitAtMs: hitAtMsDerived,
          stoppedOutAtMs: signal.stoppedOutAt || 0,
          timeframe: signal.timeframe || '15m'
        })
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || 'API Connection Error');
      }
      const json: PostMortemResponse = await res.json();
      setData(json);
      const preApplied: Record<string, boolean> = {};
      [
        ...(json.failedIndicators || []),
        ...(json.succeededIndicators || []),
        ...(json.neutralIndicators || []),
        ...(json.allIndicators || [])
      ].forEach((m) => {
        if (m.alreadyApplied) preApplied[m.indicatorId] = true;
      });
      setAppliedIds(preApplied);

      // Expand top indicators across groups by default for quick raw telemetry inspection
      const initialExpand: Record<string, boolean> = {};
      (json.failedIndicators || []).slice(0, 3).forEach((item) => {
        initialExpand[item.indicatorId] = true;
      });
      (json.succeededIndicators || []).slice(0, 3).forEach((item) => {
        initialExpand[item.indicatorId] = true;
      });
      setExpandedIds(initialExpand);
    } catch (err: any) {
      setError(err?.message || 'API Connection Error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPostMortem();
  }, [signal.id]);

  // Mount Interactive TradingView Advanced Real-Time Chart Widget when on TradingView tab
  useEffect(() => {
    if (chartTab !== 'tradingview' || loading || error || !data) return;
    let cancelled = false;
    setTvLoadError(null);

    const mountWidget = async () => {
      try {
        await loadTradingViewScript();
        if (cancelled) return;
        const containerEl = document.getElementById(tvContainerId);
        const TvCtor = (window as unknown as {
          TradingView?: { widget?: new (opts: Record<string, unknown>) => unknown };
        }).TradingView?.widget;

        if (!containerEl || typeof TvCtor !== 'function') {
          setTvLoadError('TradingView widget unavailable in this browser');
          return;
        }
        const cleanPair = String(signal.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!cleanPair) {
          setTvLoadError('Invalid symbol for TradingView chart');
          return;
        }
        containerEl.replaceChildren();
        new TvCtor({
          autosize: true,
          symbol: `BINANCE:${cleanPair}`,
          interval: mapTimeframeToTvInterval(signal.timeframe || data.interval),
          timezone: 'Etc/UTC',
          theme: 'dark',
          style: '1',
          locale: 'en',
          backgroundColor: '#080E14',
          gridColor: '#131C28',
          hide_top_toolbar: false,
          hide_side_toolbar: true,
          hide_legend: false,
          allow_symbol_change: false,
          save_image: false,
          enable_publishing: false,
          container_id: tvContainerId
        });
      } catch (err: any) {
        if (!cancelled) {
          setTvLoadError(err?.message || 'TradingView widget unavailable');
        }
      }
    };

    mountWidget();
    return () => {
      cancelled = true;
      const el = document.getElementById(tvContainerId);
      if (el) el.replaceChildren();
    };
  }, [chartTab, loading, error, data, tvContainerId, signal.symbol, signal.timeframe]);

  // Initialize Lightweight Candlestick Replay Chart when Replay tab is selected
  useEffect(() => {
    if (chartTab !== 'replay') return;
    const el = chartContainerRef.current;
    if (!el || !data || !data.candles || data.candles.length === 0) return;

    if (chartRef.current) {
      chartRef.current.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      markersPluginRef.current = null;
      priceLinesRef.current = [];
    }

    const chart = createChart(el, {
      width: el.clientWidth || 360,
      height: 300,
      layout: {
        background: { type: ColorType.Solid, color: '#080E14' },
        textColor: '#94A3B8',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        fontSize: 10
      },
      grid: {
        vertLines: { color: '#131C28' },
        horzLines: { color: '#131C28' }
      },
      crosshair: {
        vertLine: { color: '#334155', width: 1, style: LineStyle.Dashed },
        horzLine: { color: '#334155', width: 1, style: LineStyle.Dashed }
      },
      rightPriceScale: {
        borderColor: '#1E293B',
        scaleMargins: { top: 0.14, bottom: 0.14 }
      },
      timeScale: {
        borderColor: '#1E293B',
        timeVisible: true,
        secondsVisible: false
      }
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#10B981',
      downColor: '#F43F5E',
      borderVisible: false,
      wickUpColor: '#10B981',
      wickDownColor: '#F43F5E'
    });

    const sortedCandles = [...data.candles]
      .sort((a, b) => a.time - b.time)
      .filter((c, idx, arr) => idx === 0 || c.time > arr[idx - 1].time);

    candleSeries.setData(
      sortedCandles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close
      }))
    );

    const markersPlugin = createSeriesMarkers(candleSeries, []);
    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    markersPluginRef.current = markersPlugin;

    const handleResize = () => {
      if (chartRef.current && chartContainerRef.current) {
        chartRef.current.applyOptions({
          width: chartContainerRef.current.clientWidth || 360
        });
      }
    };
    window.addEventListener('resize', handleResize);
    chart.timeScale().fitContent();

    return () => {
      window.removeEventListener('resize', handleResize);
      if (chartRef.current) {
        chartRef.current.remove();
        chartRef.current = null;
      }
      candleSeriesRef.current = null;
      markersPluginRef.current = null;
      priceLinesRef.current = [];
    };
  }, [chartTab, data]);

  // Apply EP, TP/SL Horizontal Lines & OB/FVG overlays to Replay Chart
  useEffect(() => {
    if (chartTab !== 'replay') return;
    const series = candleSeriesRef.current;
    const markersPlugin = markersPluginRef.current;
    if (!series || !markersPlugin || !data) return;

    priceLinesRef.current.forEach((line) => {
      try {
        series.removePriceLine(line);
      } catch {
        // Ignore stale price line
      }
    });
    priceLinesRef.current = [];

    const epLine = series.createPriceLine({
      price: signal.entryPrice,
      color: '#22D3EE',
      lineWidth: 1,
      lineStyle: LineStyle.Solid,
      axisLabelVisible: true,
      title: 'EP'
    });
    const slLine = series.createPriceLine({
      price: signal.stopLossPrice,
      color: '#F43F5E',
      lineWidth: 2,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: isSlTrade ? 'SL HIT' : 'SL'
    });
    priceLinesRef.current.push(epLine, slLine);

    if (highestHitTarget?.price) {
      priceLinesRef.current.push(
        series.createPriceLine({
          price: highestHitTarget.price,
          color: '#10B981',
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: isTpTrade ? `${outcomeCode} HIT` : 'TP1'
        })
      );
    }

    if (showOB && Array.isArray(data.orderBlocks)) {
      data.orderBlocks.slice(-2).forEach((ob, idx) => {
        const isBull = ob.type === 'BULL_OB';
        const color = isBull ? 'rgba(16, 185, 129, 0.72)' : 'rgba(251, 113, 133, 0.72)';
        const label = isBull ? `BULL OB${idx + 1}` : `BEAR OB${idx + 1}`;
        priceLinesRef.current.push(
          series.createPriceLine({
            price: ob.high,
            color,
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: false,
            title: `${label} H`
          }),
          series.createPriceLine({
            price: ob.low,
            color,
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: false,
            title: `${label} L`
          })
        );
      });
    }

    if (showFVG && Array.isArray(data.fvgZones)) {
      data.fvgZones.slice(-2).forEach((fvg, idx) => {
        const isBull = fvg.type === 'BULL_FVG';
        const color = isBull ? 'rgba(245, 158, 11, 0.72)' : 'rgba(167, 139, 250, 0.72)';
        const label = isBull ? `FVG+${idx + 1}` : `FVG-${idx + 1}`;
        priceLinesRef.current.push(
          series.createPriceLine({
            price: fvg.high,
            color,
            lineWidth: 1,
            lineStyle: LineStyle.SparseDotted,
            axisLabelVisible: false,
            title: `${label} H`
          }),
          series.createPriceLine({
            price: fvg.low,
            color,
            lineWidth: 1,
            lineStyle: LineStyle.SparseDotted,
            axisLabelVisible: false,
            title: `${label} L`
          })
        );
      });
    }

    const rawMarkers: SeriesMarker<Time>[] = [];
    const candleTimes = new Set(data.candles.map((c) => c.time));
    const hitSec = data.hitTimeSec ?? data.slTimeSec;

    if (candleTimes.has(data.epTimeSec)) {
      rawMarkers.push({
        time: data.epTimeSec as UTCTimestamp,
        position: signal.direction === 'LONG' ? 'belowBar' : 'aboveBar',
        color: '#22D3EE',
        shape: signal.direction === 'LONG' ? 'arrowUp' : 'arrowDown',
        text: 'EP'
      });
    }

    if (candleTimes.has(hitSec)) {
      rawMarkers.push({
        time: hitSec as UTCTimestamp,
        position: isTpTrade
          ? signal.direction === 'LONG'
            ? 'aboveBar'
            : 'belowBar'
          : signal.direction === 'LONG'
          ? 'belowBar'
          : 'aboveBar',
        color: isTpTrade ? '#10B981' : '#F43F5E',
        shape: 'circle',
        text: isTpTrade ? `${outcomeCode} HIT` : 'SL HIT'
      });
    }

    rawMarkers.sort((a, b) => Number(a.time) - Number(b.time));
    markersPlugin.setMarkers(rawMarkers);
  }, [chartTab, data, showOB, showFVG, signal.direction, signal.entryPrice, signal.stopLossPrice, highestHitTarget, isSlTrade, isTpTrade, outcomeCode]);

  const handleApplyFix = async (item: DeepAuditIndicatorItem) => {
    setApplyingId(item.indicatorId);
    setApplyError(null);
    const currentVote = item.currentVoteWeight ?? 3;
    const recVote =
      item.recommendedVoteWeight ??
      (item.auditGroup === 'WARNED' ? Math.min(5, currentVote + 1) : Math.max(1, currentVote - 1));
    const minVol = item.category === 'Orderflow/VPVR' ? 1.8 : 1.65;
    try {
      const res = await fetch('/api/indicators/apply-fix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          indicatorId: item.indicatorId,
          voteWeight: recVote,
          minVolumeMultiplier: minVol,
          require4HTrend: true,
          note: `${item.learnedCalibration?.adjustmentLabel || item.explanation} (Post-Mortem: ${signal.pair})`
        })
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error || 'Failed to persist indicator adjustment');
      }

      await applyIndicatorFixFromPostMortem({
        indicatorId: item.indicatorId as IndicatorId,
        voteWeight: recVote,
        minVolumeMultiplier: minVol,
        require4HTrend: true,
        triggerReason: `${signal.pair} ${signal.direction} Post-Mortem (${outcomeCode})`,
        parameterChanged: 'Self-Learned Weight & Filter Sync',
        previousValue: `${currentVote}x Vote`,
        newValue: `${recVote}x Vote · ${minVol}x Vol`,
        note: item.learnedCalibration?.adjustmentLabel || item.explanation
      });

      setAppliedIds((prev) => ({ ...prev, [item.indicatorId]: true }));
    } catch (err: any) {
      setApplyError(err?.message || 'Failed applying fix');
    } finally {
      setApplyingId(null);
    }
  };

  const failedList = data?.failedIndicators || [];
  const warnedList = data?.succeededIndicators || [];
  const neutralList = data?.neutralIndicators || [];
  const allList = useMemo(() => {
    if (Array.isArray(data?.allIndicators) && data.allIndicators.length > 0) {
      return data.allIndicators;
    }
    return [...failedList, ...warnedList, ...neutralList];
  }, [data?.allIndicators, failedList, warnedList, neutralList]);

  const filteredIndicators = useMemo(() => {
    const base =
      auditSection === 'failed'
        ? failedList
        : auditSection === 'warned'
        ? warnedList
        : auditSection === 'neutral'
        ? neutralList
        : allList;
    const q = searchQuery.trim().toLowerCase();
    return base.filter((item) => {
      if (categoryFilter !== 'All' && item.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        (item.whatHappened || '').toLowerCase().includes(q) ||
        (item.why || '').toLowerCase().includes(q) ||
        (item.recommendedAction || '').toLowerCase().includes(q) ||
        item.explanation.toLowerCase().includes(q) ||
        item.note.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [auditSection, failedList, warnedList, neutralList, allList, categoryFilter, searchQuery]);

  const handleCopyAuditSummary = async () => {
    if (!data) return;
    const fmtP = (p: number | null | undefined) => (p && p > 0 ? `$${formatDynamicPrice(p)}` : '—');
    const rText =
      data.trueRMultiple !== undefined
        ? `${data.trueRMultiple >= 0 ? '+' : ''}${data.trueRMultiple.toFixed(2)}R`
        : '—';
    const maeText = data.maePct !== undefined ? `-${data.maePct.toFixed(2)}%` : '—';
    const topFailed = failedList
      .slice(0, 3)
      .map((x) => `• ${x.name} (${x.entryScore >= 0 ? '+' : ''}${x.entryScore.toFixed(2)}σ) — ${x.learnedCalibration?.adjustmentLabel || ''}`)
      .join('\n');
    const topSucceeded = warnedList
      .slice(0, 3)
      .map((x) => `• ${x.name} (${x.entryScore >= 0 ? '+' : ''}${x.entryScore.toFixed(2)}σ) — ${x.learnedCalibration?.adjustmentLabel || ''}`)
      .join('\n');

    const text = [
      `📊 ACSB POST-MORTEM AUDIT — ${signal.pair} (${signal.direction} ${signal.leverageNum}X)`,
      `Outcome: ${outcomeCode} | TF: ${(signal.timeframe || data.interval || '15m').toUpperCase()}`,
      `Entry: ${signal.entryRange || fmtP(signal.entryPrice)} | TP/Exit: ${fmtP(data.tpHitPrice ?? highestHitTarget?.price)} | SL: ${fmtP(signal.stopLossPrice)}`,
      `True R: ${rText} | MAE: ${maeText} | Time-to-Hit: ${formatDurationMs(data.timeToHitMs)}`,
      ``,
      `🧠 Root Cause: ${data.primaryRootCause}`,
      data.agent3Summary ? `Verdict: ${data.agent3Summary}` : '',
      ``,
      `❌ Wrong / Misleading (${failedList.length}):`,
      topFailed || '• None detected',
      ``,
      `✅ ${isTpTrade ? 'Confirmed' : 'Warned Against'} (${warnedList.length}):`,
      topSucceeded || '• None detected',
      ``,
      `⚪ Neutral / Other (${neutralList.length}) · Total Audited: ${allList.length}`,
      `⚙️ Self-Learning Engine: ${data.calibrationSummary?.adjustedCount ?? 0} weights tuned | ${data.calibrationSummary?.downgradedVetoCount ?? 0} vetoes softened`
    ]
      .filter(Boolean)
      .join('\n');

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2500);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className={`w-full max-w-2xl bg-[#0B0E14] border rounded-t-3xl sm:rounded-3xl max-h-[94vh] flex flex-col overflow-hidden shadow-2xl ${
          isSlTrade
            ? 'border-rose-500/40'
            : isTpTrade
            ? 'border-emerald-500/40'
            : 'border-cyan-500/40'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-4 py-3.5 bg-[#0F1821] border-b border-slate-800/80 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {isSlTrade ? (
                <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
              ) : (
                <TrendingUp className="w-4 h-4 text-emerald-400 shrink-0" />
              )}
              <h2 className="text-sm sm:text-base font-black text-white tracking-tight">
                Post-Mortem Report · {signal.pair}
              </h2>
              <span
                className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-lg border ${
                  isSlTrade
                    ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                    : isTpTrade
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                }`}
              >
                {outcomeCode}
              </span>
            </div>
            <div className="flex items-center gap-1.5 mt-0.5 text-[11px] font-mono text-[#94A3B8] flex-wrap">
              <span className={signal.direction === 'LONG' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                {signal.direction} {signal.leverageNum}X
              </span>
              <span>•</span>
              <span>{(signal.timeframe || '15m').toUpperCase()}</span>
              {data?.engineSource && (
                <>
                  <span>•</span>
                  <span className="text-cyan-300">Classic Scanner Engine</span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleCopyAuditSummary}
              disabled={!data || loading}
              className={`min-h-[38px] px-3 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-40 whitespace-nowrap ${
                copiedSummary
                  ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                  : 'bg-[#131722] hover:bg-slate-800 border-slate-700 text-slate-200'
              }`}
            >
              {copiedSummary ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedSummary ? 'Copied' : 'Copy Summary'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close Post-Mortem Modal"
              className="w-9 h-9 rounded-xl bg-[#131722] hover:bg-slate-800 border border-slate-700/80 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Content Body */}
        <div className="overflow-y-auto p-4 space-y-4">
          {loading ? (
            <div className="py-14 flex flex-col items-center justify-center text-center">
              <RefreshCw className="w-8 h-8 text-cyan-400 animate-spin mb-3" />
              <div className="text-sm font-bold text-white">Running 65-Indicator Quantitative Audit...</div>
              <div className="text-xs text-[#94A3B8] mt-1 font-mono">
                Reconstructing exact Entry vs Hit candles, MAE, True R-Multiple & Self-Learning weights
              </div>
            </div>
          ) : error || !data ? (
            <div className="bg-rose-500/10 border border-rose-500/35 rounded-2xl p-5 text-center">
              <AlertTriangle className="w-7 h-7 text-rose-400 mx-auto mb-2" />
              <div className="text-xs font-bold text-rose-200">{error || 'API Connection Error'}</div>
              <button
                type="button"
                onClick={fetchPostMortem}
                className="mt-3 min-h-[40px] px-4 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-xs font-bold text-rose-100 cursor-pointer"
              >
                Retry Post-Mortem
              </button>
            </div>
          ) : (
            <>
              {/* Key Trade Level Badges Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono tabular-nums">
                <div className="bg-[#0F1821] border border-slate-800 rounded-2xl p-2.5">
                  <div className="text-[10px] text-[#94A3B8] uppercase">Entry Zone</div>
                  <div className="text-xs font-black text-cyan-300 truncate mt-0.5">
                    {signal.entryRange || `$${formatDynamicPrice(signal.entryPrice)}`}
                  </div>
                </div>

                <div className="bg-[#0F1821] border border-slate-800 rounded-2xl p-2.5">
                  <div className="text-[10px] text-[#94A3B8] uppercase">
                    {isTpTrade ? `${outcomeCode} Hit Price` : 'TP1 Target'}
                  </div>
                  <div className="text-xs font-black text-emerald-400 truncate mt-0.5">
                    ${formatDynamicPrice(data.tpHitPrice || highestHitTarget?.price || signal.entryPrice)}
                  </div>
                </div>

                <div className="bg-[#0F1821] border border-slate-800 rounded-2xl p-2.5">
                  <div className="text-[10px] text-[#94A3B8] uppercase">SL Price</div>
                  <div className="text-xs font-black text-rose-400 truncate mt-0.5">
                    ${formatDynamicPrice(signal.stopLossPrice)}
                  </div>
                </div>

                <div className="bg-[#0F1821] border border-slate-800 rounded-2xl p-2.5">
                  <div className="text-[10px] text-[#94A3B8] uppercase">Time-to-Hit</div>
                  <div className="text-xs font-black text-white truncate mt-0.5">
                    {formatDurationMs(data.timeToHitMs)}
                  </div>
                </div>

                <div className="bg-[#0F1821] border border-slate-800 rounded-2xl p-2.5">
                  <div className="text-[10px] text-[#94A3B8] uppercase">Max Drawdown (MAE)</div>
                  <div className="text-xs font-black text-amber-300 truncate mt-0.5">
                    {data.maePct !== undefined ? `-${data.maePct.toFixed(2)}%` : '—'}
                    {data.leveragedMaePct !== undefined && signal.leverageNum > 1 && (
                      <span className="text-[10px] text-slate-400 font-normal"> ({data.leveragedMaePct.toFixed(1)}% {signal.leverageNum}x)</span>
                    )}
                  </div>
                </div>

                <div className="bg-[#0F1821] border border-slate-800 rounded-2xl p-2.5">
                  <div className="text-[10px] text-[#94A3B8] uppercase">True R-Multiple</div>
                  <div
                    className={`text-xs font-black truncate mt-0.5 ${
                      (data.trueRMultiple ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {data.trueRMultiple !== undefined
                      ? `${data.trueRMultiple >= 0 ? '+' : ''}${data.trueRMultiple.toFixed(2)}R`
                      : '—'}
                  </div>
                </div>
              </div>

              {/* Embedded Live TradingView Terminal & EP/Hit Replay Switcher */}
              <div className="bg-[#080E14] border border-slate-800 rounded-2xl p-3">
                <div className="flex items-center justify-between gap-2 flex-wrap mb-2.5">
                  <div className="flex items-center gap-1.5 bg-[#131722] p-1 rounded-xl border border-slate-800">
                    <button
                      type="button"
                      onClick={() => setChartTab('tradingview')}
                      className={`min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                        chartTab === 'tradingview'
                          ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      TradingView Terminal
                    </button>
                    <button
                      type="button"
                      onClick={() => setChartTab('replay')}
                      className={`min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors flex items-center gap-1 ${
                        chartTab === 'replay'
                          ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <Layers className="w-3 h-3" />
                      <span>EP / Hit Replay</span>
                    </button>
                  </div>

                  {chartTab === 'replay' ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setShowOB((v) => !v)}
                        className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border whitespace-nowrap cursor-pointer ${
                          showOB
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                            : 'bg-[#131722] border-slate-700 text-slate-400'
                        }`}
                      >
                        OB ({data.orderBlocks.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowFVG((v) => !v)}
                        className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border whitespace-nowrap cursor-pointer ${
                          showFVG
                            ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                            : 'bg-[#131722] border-slate-700 text-slate-400'
                        }`}
                      >
                        FVG ({data.fvgZones.length})
                      </button>
                    </div>
                  ) : (
                    <div className="text-[10px] font-mono text-slate-400">
                      BINANCE:{signal.symbol.toUpperCase()} · {(signal.timeframe || data.interval || '15m').toUpperCase()}
                    </div>
                  )}
                </div>

                {chartTab === 'tradingview' ? (
                  <div className="relative w-full h-[300px] sm:h-[340px] rounded-xl overflow-hidden border border-slate-800/80 bg-[#080E14]">
                    <div id={tvContainerId} className="w-full h-full" />
                    {tvLoadError && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#080E14]/95 p-4 text-center">
                        <AlertTriangle className="w-6 h-6 text-amber-400 mb-2" />
                        <p className="text-xs text-slate-300 mb-2">{tvLoadError}</p>
                        <button
                          type="button"
                          onClick={() => setChartTab('replay')}
                          className="min-h-[36px] px-3 py-1.5 rounded-xl bg-cyan-500/20 border border-cyan-500/40 text-xs font-bold text-cyan-200 cursor-pointer"
                        >
                          Switch to EP / Hit Candle Replay
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div
                    ref={chartContainerRef}
                    className="w-full h-[300px] rounded-xl overflow-hidden border border-slate-800/80"
                  />
                )}
              </div>

              {/* Verdict & Self-Learning Calibration Banner */}
              <div
                className={`border rounded-2xl p-3.5 ${
                  isSlTrade
                    ? 'bg-rose-950/20 border-rose-500/30'
                    : 'bg-emerald-950/20 border-emerald-500/30'
                }`}
              >
                <div className="flex items-start justify-between gap-2 flex-wrap mb-1.5">
                  <div>
                    <div
                      className={`text-[10px] font-bold uppercase tracking-wider ${
                        isSlTrade ? 'text-rose-300' : 'text-emerald-300'
                      }`}
                    >
                      {isSlTrade ? 'Primary Stop-Loss Root Cause' : 'Primary Trade Edge'}
                    </div>
                    <div className="text-sm font-black text-white leading-snug mt-0.5">
                      {data.primaryRootCause}
                    </div>
                  </div>

                  {data.calibrationSummary && (
                    <div className="bg-[#080E14] border border-cyan-500/30 rounded-xl px-2.5 py-1.5 text-[10px] font-mono tabular-nums text-cyan-200 flex items-center gap-1.5">
                      <Cpu className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                      <span>
                        Self-Learned: {data.calibrationSummary.adjustedCount} weights ·{' '}
                        {data.calibrationSummary.downgradedVetoCount} soft-warn ·{' '}
                        {data.calibrationSummary.auditedTradesTotal} trades logged
                      </span>
                    </div>
                  )}
                </div>

                {data.agent3Summary && (
                  <p className="text-[11px] text-slate-200 leading-relaxed mb-2.5">{data.agent3Summary}</p>
                )}

                {data.entryVsHitAudit && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-800/80 font-mono text-[10px] tabular-nums">
                    <div>
                      <div className="text-[#94A3B8]">Entry Slice</div>
                      <div className="font-bold text-white">
                        {data.entryVsHitAudit.entryMasterScore >= 0 ? '+' : ''}
                        {data.entryVsHitAudit.entryMasterScore} ({data.entryVsHitAudit.entrySliceBars} bars)
                      </div>
                    </div>
                    <div>
                      <div className="text-[#94A3B8]">Hit Slice</div>
                      <div className={`font-bold ${isTpTrade ? 'text-emerald-300' : 'text-rose-300'}`}>
                        {data.entryVsHitAudit.hitMasterScore >= 0 ? '+' : ''}
                        {data.entryVsHitAudit.hitMasterScore} ({data.entryVsHitAudit.hitSliceBars} bars)
                      </div>
                    </div>
                    <div>
                      <div className="text-[#94A3B8]">Hurst / CHOP</div>
                      <div className="font-bold text-slate-200">
                        H={data.hurstH?.toFixed(2) ?? '--'} · CHOP={data.chop14?.toFixed(1) ?? '--'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#94A3B8]">MTF 1H / 4H</div>
                      <div className="font-bold text-slate-200">
                        {data.mtf1hBias} / {data.mtf4hBias}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Deep 65-Indicator Audit: False/Misleading vs Warned vs Neutral vs All 65 */}
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <button
                    type="button"
                    onClick={() => setAuditSection('failed')}
                    className={`min-h-[44px] px-2.5 py-2 rounded-2xl border text-[11px] font-black flex items-center justify-center gap-1.5 cursor-pointer transition-all whitespace-nowrap ${
                      auditSection === 'failed'
                        ? 'bg-rose-500/20 border-rose-500/60 text-rose-200'
                        : 'bg-[#131722] border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span className="truncate">False / Misleading ({failedList.length})</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAuditSection('warned')}
                    className={`min-h-[44px] px-2.5 py-2 rounded-2xl border text-[11px] font-black flex items-center justify-center gap-1.5 cursor-pointer transition-all whitespace-nowrap ${
                      auditSection === 'warned'
                        ? 'bg-emerald-500/20 border-emerald-500/60 text-emerald-200'
                        : 'bg-[#131722] border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="truncate">
                      {isTpTrade ? 'Confirmed' : 'Warned Against'} ({warnedList.length})
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAuditSection('neutral')}
                    className={`min-h-[44px] px-2.5 py-2 rounded-2xl border text-[11px] font-black flex items-center justify-center gap-1.5 cursor-pointer transition-all whitespace-nowrap ${
                      auditSection === 'neutral'
                        ? 'bg-amber-500/20 border-amber-500/60 text-amber-200'
                        : 'bg-[#131722] border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    <Activity className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span className="truncate">Neutral / Other ({neutralList.length})</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAuditSection('all')}
                    className={`min-h-[44px] px-2.5 py-2 rounded-2xl border text-[11px] font-black flex items-center justify-center gap-1.5 cursor-pointer transition-all whitespace-nowrap ${
                      auditSection === 'all'
                        ? 'bg-cyan-500/20 border-cyan-500/60 text-cyan-200'
                        : 'bg-[#131722] border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    <span className="truncate">All Indicators ({allList.length})</span>
                  </button>
                </div>

                {/* Search + Category Filter Strip */}
                <div className="space-y-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search indicator name, Bangla/English analysis, or score..."
                      className="w-full min-h-[40px] pl-9 pr-3 py-2 rounded-xl bg-[#0F1821] border border-slate-800 focus:border-cyan-500/60 text-xs text-white placeholder:text-slate-500 outline-none"
                    />
                  </div>

                  <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                    {AUDIT_CATEGORIES.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setCategoryFilter(cat)}
                        className={`min-h-[34px] px-2.5 py-1 rounded-xl text-[11px] font-bold border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                          categoryFilter === cat
                            ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-200'
                            : 'bg-[#131722] border-slate-800 text-slate-400 hover:text-white'
                        }`}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                </div>

                {applyError && (
                  <div className="text-[11px] bg-rose-500/15 border border-rose-500/35 text-rose-200 px-3 py-2 rounded-xl">
                    {applyError}
                  </div>
                )}

                {filteredIndicators.length === 0 ? (
                  <div className="bg-[#0F1821] border border-slate-800 rounded-2xl p-5 text-center text-xs text-[#94A3B8]">
                    No indicators match the current filter criteria.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {filteredIndicators.map((ind) => {
                      const isExpanded = Boolean(expandedIds[ind.indicatorId]);
                      const isApplied = Boolean(appliedIds[ind.indicatorId]);
                      const isApplying = applyingId === ind.indicatorId;
                      const cal = ind.learnedCalibration;
                      const isDowngradedVeto = cal?.vetoMode === 'SOFT_WARNING' || cal?.adjustmentLabel.includes('Soft-Warning');
                      const isWeightReduced = cal && cal.weightAfter < cal.weightBefore - 0.01;
                      const isBoosted = cal && cal.weightAfter > cal.weightBefore + 0.01;
                      const itemGroup = ind.auditGroup || (ind.failureMode ? 'FAILED' : 'NEUTRAL');
                      const isFailedGroup = itemGroup === 'FAILED';
                      const isWarnedGroup = itemGroup === 'WARNED';

                      return (
                        <div
                          key={`${auditSection}-${ind.indicatorId}`}
                          className={`bg-[#131722] border rounded-2xl p-3 space-y-2.5 transition-colors ${
                            isFailedGroup
                              ? 'border-rose-500/30'
                              : isWarnedGroup
                              ? 'border-emerald-500/30'
                              : 'border-slate-800'
                          }`}
                        >
                          {/* Top Row */}
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedIds((prev) => ({
                                ...prev,
                                [ind.indicatorId]: !prev[ind.indicatorId]
                              }))
                            }
                            className="w-full text-left flex items-start justify-between gap-2 cursor-pointer"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-xs font-bold text-white">{ind.name}</span>
                                <span className="text-[10px] text-slate-400 font-mono">
                                  · {ind.category} ·{' '}
                                  <span
                                    className={
                                      isFailedGroup
                                        ? 'text-rose-300 font-semibold'
                                        : isWarnedGroup
                                        ? 'text-emerald-300 font-semibold'
                                        : 'text-amber-300 font-semibold'
                                    }
                                  >
                                    {ind.auditStatusLabel ||
                                      (ind.failureMode
                                        ? ind.failureMode.replace('_', ' ')
                                        : isWarnedGroup
                                        ? 'Warned Against Trade'
                                        : 'Neutral / Sideways')}
                                  </span>
                                </span>
                              </div>

                              <div className="text-[10px] font-mono tabular-nums text-[#94A3B8] mt-1 flex items-center gap-2 flex-wrap">
                                <span>
                                  Entry:{' '}
                                  <strong
                                    className={
                                      isFailedGroup
                                        ? 'text-rose-300'
                                        : isWarnedGroup
                                        ? 'text-emerald-300'
                                        : 'text-amber-300'
                                    }
                                  >
                                    {ind.entrySignal}
                                  </strong>{' '}
                                  ({ind.entryScore >= 0 ? '+' : ''}
                                  {ind.entryScore.toFixed(2)}σ)
                                </span>
                                <span>→</span>
                                <span>
                                  Hit: <strong className="text-slate-200">{ind.hitSignal}</strong> ({ind.hitScore >= 0 ? '+' : ''}
                                  {ind.hitScore.toFixed(2)}σ)
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {cal && (
                                <div className="text-right font-mono tabular-nums">
                                  <div className="text-[9px] text-[#94A3B8]">Rolling WR</div>
                                  <div
                                    className={`text-xs font-black ${
                                      cal.rollingWinRatePct >= 55
                                        ? 'text-emerald-400'
                                        : cal.rollingWinRatePct < 45
                                        ? 'text-rose-400'
                                        : 'text-amber-300'
                                    }`}
                                  >
                                    {cal.rollingWinRatePct}%
                                  </div>
                                </div>
                              )}
                              {isExpanded ? (
                                <ChevronUp className="w-4 h-4 text-slate-400" />
                              ) : (
                                <ChevronDown className="w-4 h-4 text-slate-400" />
                              )}
                            </div>
                          </button>

                          {/* Compact 3-Part Bangla + English Analysis Block (Always visible for EVERY indicator) */}
                          <div className="bg-[#0B0E14] border border-slate-800/80 rounded-xl p-2.5 space-y-1.5 text-[11px] leading-relaxed">
                            <p className="text-slate-200">
                              <span className="font-bold text-cyan-300">কী ঘটেছিল: </span>
                              <span>{ind.whatHappened || ind.explanation}</span>
                            </p>
                            <p className="text-slate-300">
                              <span className="font-bold text-amber-300">কেন এমন হলো: </span>
                              <span>
                                {ind.why ||
                                  `${ind.entrySignal} (${ind.entryScore >= 0 ? '+' : ''}${ind.entryScore.toFixed(2)}σ) এবং ${ind.note} ডাটার ভিত্তিতে মুভ হয়েছে।`}
                              </span>
                            </p>
                            <p className="text-emerald-200">
                              <span className="font-bold text-emerald-400">এখন কী করা উচিত: </span>
                              <span>
                                {ind.recommendedAction ||
                                  'বর্তমান সেটিংস পর্যালোচনা করে প্রয়োজন হলে Vote Weight এডজাস্ট করুন।'}
                              </span>
                            </p>
                          </div>

                          {/* Self-Learned Weight Calibration Metadata Line */}
                          {cal && (
                            <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-slate-800/60 text-[10px] font-mono tabular-nums">
                              <span
                                className={`font-semibold ${
                                  isDowngradedVeto
                                    ? 'text-amber-300'
                                    : isWeightReduced
                                    ? 'text-rose-300'
                                    : isBoosted
                                    ? 'text-emerald-300'
                                    : 'text-slate-300'
                                }`}
                              >
                                Self-Learned: {cal.adjustmentLabel}
                              </span>

                              <span className="text-slate-400">
                                Samples: {cal.samples}/20
                                {cal.falseVetoRatePct > 0 ? ` · False-Veto: ${cal.falseVetoRatePct}%` : ''}
                              </span>
                            </div>
                          )}

                          {/* Expandable Raw Telemetry & Vote Weight Override */}
                          {isExpanded && (
                            <div className="bg-[#0B0E14] border border-slate-800/70 rounded-xl p-2.5 space-y-2">
                              <div className="text-[10px] font-mono text-slate-400">
                                Raw Reading: {ind.note}
                              </div>

                              {(isFailedGroup || isWarnedGroup) && (
                                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-800/80">
                                  <span className="text-[10px] text-cyan-300 font-mono tabular-nums">
                                    Vote Weight: {ind.currentVoteWeight ?? 3}x → {ind.recommendedVoteWeight ?? (isFailedGroup ? 2 : 4)}x
                                  </span>
                                  <button
                                    type="button"
                                    disabled={isApplied || isApplying}
                                    onClick={() => handleApplyFix(ind)}
                                    className={`min-h-[36px] px-3 py-1 rounded-xl text-[11px] font-bold whitespace-nowrap shrink-0 flex items-center gap-1.5 border transition-all cursor-pointer ${
                                      isApplied
                                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 cursor-default'
                                        : 'bg-cyan-500 hover:bg-cyan-400 border-cyan-400 text-slate-950 font-black'
                                    } disabled:opacity-80`}
                                  >
                                    {isApplying ? (
                                      <>
                                        <RefreshCw className="w-3 h-3 animate-spin" />
                                        <span>Syncing...</span>
                                      </>
                                    ) : isApplied ? (
                                      <>
                                        <CheckCircle2 className="w-3.5 h-3.5" />
                                        <span>Synced</span>
                                      </>
                                    ) : (
                                      <>
                                        <Wrench className="w-3 h-3" />
                                        <span>{isWarnedGroup && !isTpTrade ? 'Boost Veto Weight' : 'Lock Adjustment'}</span>
                                      </>
                                    )}
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
