import React, { useEffect, useRef, useState } from 'react';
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
  Activity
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

interface MisleadingIndicatorItem {
  indicatorId: IndicatorId;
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
}

interface SlPostMortemResponse {
  symbol: string;
  interval: string;
  direction: 'LONG' | 'SHORT';
  primaryRootCause: string;
  regimeAtEntry: string;
  mtf1hBias: string;
  mtf4hBias: string;
  epTimeSec: number;
  slTimeSec: number;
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
  misleadingIndicators: MisleadingIndicatorItem[];
  agent3Summary?: string;
  llmProvider?: string;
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

export const SlPostMortemDrawer: React.FC<SlPostMortemDrawerProps> = ({
  signal,
  onClose
}) => {
  const [data, setData] = useState<SlPostMortemResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [showOB, setShowOB] = useState<boolean>(true);
  const [showFVG, setShowFVG] = useState<boolean>(true);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [appliedIds, setAppliedIds] = useState<Record<string, boolean>>({});
  const [applyError, setApplyError] = useState<string | null>(null);

  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const priceLinesRef = useRef<Array<ReturnType<ISeriesApi<'Candlestick'>['createPriceLine']>>>([]);

  const fetchPostMortem = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/portfolio/sl-post-mortem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: signal.symbol,
          direction: signal.direction,
          entryPrice: signal.entryPrice,
          stopLossPrice: signal.stopLossPrice,
          createdAtMs: signal.createdAtMs,
          stoppedOutAtMs: signal.stoppedOutAt || 0,
          timeframe: signal.timeframe || '15m'
        })
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || 'API Connection Error');
      }
      const json: SlPostMortemResponse = await res.json();
      setData(json);
      const preApplied: Record<string, boolean> = {};
      json.misleadingIndicators?.forEach((m) => {
        if (m.alreadyApplied) preApplied[m.indicatorId] = true;
      });
      setAppliedIds(preApplied);
    } catch (err: any) {
      setError(err?.message || 'API Connection Error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPostMortem();
  }, [signal.id]);

  // Initialize Lightweight Candlestick Chart
  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el || !data || !data.candles || data.candles.length === 0) return;

    // Dispose any existing chart instance cleanly
    if (chartRef.current) {
      chartRef.current.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      markersPluginRef.current = null;
      priceLinesRef.current = [];
    }

    const chart = createChart(el, {
      width: el.clientWidth || 360,
      height: 245,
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
  }, [data]);

  // Apply EP/SL markers + Horizontal Price Lines + SMC Order Block / FVG overlays
  useEffect(() => {
    const series = candleSeriesRef.current;
    const markersPlugin = markersPluginRef.current;
    if (!series || !markersPlugin || !data) return;

    // Clear previous price lines
    priceLinesRef.current.forEach((line) => {
      try {
        series.removePriceLine(line);
      } catch {
        // Ignore stale price line
      }
    });
    priceLinesRef.current = [];

    // EP & SL Price Lines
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
      title: 'SL HIT'
    });
    priceLinesRef.current.push(epLine, slLine);

    // SMC Order Block Price Lines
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

    // Fair Value Gap (FVG) Price Lines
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

    // Exact EP & SL candle markers sorted ascending by time
    const rawMarkers: SeriesMarker<Time>[] = [];
    const candleTimes = new Set(data.candles.map((c) => c.time));

    if (candleTimes.has(data.epTimeSec)) {
      rawMarkers.push({
        time: data.epTimeSec as UTCTimestamp,
        position: signal.direction === 'LONG' ? 'belowBar' : 'aboveBar',
        color: '#22D3EE',
        shape: signal.direction === 'LONG' ? 'arrowUp' : 'arrowDown',
        text: 'EP'
      });
    }

    if (candleTimes.has(data.slTimeSec)) {
      rawMarkers.push({
        time: data.slTimeSec as UTCTimestamp,
        position: signal.direction === 'LONG' ? 'belowBar' : 'aboveBar',
        color: '#F43F5E',
        shape: 'circle',
        text: 'SL HIT'
      });
    }

    if (showOB && Array.isArray(data.orderBlocks)) {
      data.orderBlocks.slice(-2).forEach((ob) => {
        if (candleTimes.has(ob.timeSec) && ob.timeSec !== data.epTimeSec && ob.timeSec !== data.slTimeSec) {
          rawMarkers.push({
            time: ob.timeSec as UTCTimestamp,
            position: ob.type === 'BULL_OB' ? 'belowBar' : 'aboveBar',
            color: ob.type === 'BULL_OB' ? '#10B981' : '#FB7185',
            shape: 'square',
            text: ob.type === 'BULL_OB' ? 'OB+' : 'OB-'
          });
        }
      });
    }

    rawMarkers.sort((a, b) => Number(a.time) - Number(b.time));
    markersPlugin.setMarkers(rawMarkers);
  }, [data, showOB, showFVG, signal.direction, signal.entryPrice, signal.stopLossPrice]);

  const handleApplyFix = async (item: MisleadingIndicatorItem) => {
    setApplyingId(item.indicatorId);
    setApplyError(null);
    try {
      const res = await fetch('/api/indicators/apply-fix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          indicatorId: item.indicatorId,
          voteWeight: item.recommendedVoteWeight,
          minVolumeMultiplier: item.recommendedMinVolume,
          require4HTrend: true,
          note: `${item.suggestion} (SL Post-Mortem: ${signal.pair})`
        })
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error || 'Failed to persist indicator fix');
      }

      await applyIndicatorFixFromPostMortem({
        indicatorId: item.indicatorId,
        voteWeight: item.recommendedVoteWeight,
        minVolumeMultiplier: item.recommendedMinVolume,
        require4HTrend: true,
        triggerReason: `${signal.pair} ${signal.direction} SL Post-Mortem (${data?.primaryRootCause || 'SL Sweep'})`,
        parameterChanged: 'Vote Weight & 4H Trend/Vol Filter',
        previousValue: `${item.currentVoteWeight}x Vote`,
        newValue: `${item.recommendedVoteWeight}x Vote · ${item.recommendedMinVolume}x Vol · 4H Lock`,
        note: item.suggestion
      });

      setAppliedIds((prev) => ({ ...prev, [item.indicatorId]: true }));
    } catch (err: any) {
      setApplyError(err?.message || 'Failed applying 1-click fix');
    } finally {
      setApplyingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-[#0B0E14] border border-rose-500/35 rounded-t-3xl sm:rounded-3xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="px-4 py-3.5 bg-[#0F1821] border-b border-slate-800/80 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
              <h2 className="text-sm font-black text-white tracking-tight truncate">
                AI Root-Cause Analysis
              </h2>
            </div>
            <div className="flex items-center gap-1.5 mt-0.5 text-[11px] font-mono text-[#94A3B8]">
              <span className="font-bold text-white">{signal.pair}</span>
              <span>•</span>
              <span className={signal.direction === 'LONG' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                {signal.direction} {signal.leverageNum}X
              </span>
              <span>•</span>
              <span>EP ${formatDynamicPrice(signal.entryPrice)}</span>
              <span>→</span>
              <span className="text-rose-400">SL ${formatDynamicPrice(signal.stopLossPrice)}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Post-Mortem Drawer"
            className="w-8 h-8 rounded-xl bg-[#131722] border border-slate-700/80 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="overflow-y-auto p-4 space-y-4">
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center text-center">
              <RefreshCw className="w-7 h-7 text-cyan-400 animate-spin mb-3" />
              <div className="text-xs font-bold text-white">Reconstructing Entry & SL Candles...</div>
              <div className="text-[11px] text-[#94A3B8] mt-1 font-mono">
                Scanning Binance Klines, SMC Order Blocks & Indicator Z-Scores
              </div>
            </div>
          ) : error || !data ? (
            <div className="bg-rose-500/10 border border-rose-500/35 rounded-2xl p-4 text-center">
              <AlertTriangle className="w-6 h-6 text-rose-400 mx-auto mb-2" />
              <div className="text-xs font-bold text-rose-200">{error || 'API Connection Error'}</div>
              <button
                type="button"
                onClick={fetchPostMortem}
                className="mt-3 px-4 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-xs font-bold text-rose-100 cursor-pointer"
              >
                Retry Post-Mortem
              </button>
            </div>
          ) : (
            <>
              {/* Root Cause Diagnosis Summary */}
              <div className="bg-rose-950/25 border border-rose-500/30 rounded-2xl p-3">
                <div className="text-[10px] font-bold uppercase tracking-wider text-rose-300 mb-1">
                  Primary Stop-Loss Root Cause
                </div>
                <div className="text-sm font-black text-white leading-snug">
                  {data.primaryRootCause}
                </div>
                <div className="grid grid-cols-3 gap-2 mt-2.5 pt-2 border-t border-rose-500/20 font-mono text-[10px]">
                  <div>
                    <div className="text-[#94A3B8]">Entry Regime</div>
                    <div className="font-bold text-white truncate">{data.regimeAtEntry}</div>
                  </div>
                  <div>
                    <div className="text-[#94A3B8]">1H MTF Bias</div>
                    <div className={`font-bold ${data.mtf1hBias === 'BULLISH' ? 'text-emerald-400' : data.mtf1hBias === 'BEARISH' ? 'text-rose-400' : 'text-amber-300'}`}>
                      {data.mtf1hBias}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#94A3B8]">4H HTF Bias</div>
                    <div className={`font-bold ${data.mtf4hBias === 'BULLISH' ? 'text-emerald-400' : data.mtf4hBias === 'BEARISH' ? 'text-rose-400' : 'text-amber-300'}`}>
                      {data.mtf4hBias}
                    </div>
                  </div>
                </div>

                {(data.hurstH !== undefined || data.chop14 !== undefined || data.obi !== undefined || data.btcDominancePct !== undefined) && (
                  <div className="grid grid-cols-4 gap-1.5 mt-2 pt-2 border-t border-rose-500/20 font-mono text-[9px] tabular-nums">
                    <div>
                      <div className="text-[#94A3B8]">Hurst H</div>
                      <div className="font-bold text-slate-200">{data.hurstH !== undefined ? data.hurstH.toFixed(2) : '--'}</div>
                    </div>
                    <div>
                      <div className="text-[#94A3B8]">CHOP(14)</div>
                      <div className={`font-bold ${data.chop14 !== undefined && data.chop14 > 61.8 ? 'text-rose-300' : 'text-emerald-300'}`}>
                        {data.chop14 !== undefined ? data.chop14.toFixed(1) : '--'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#94A3B8]">OBI DOM</div>
                      <div className="font-bold text-cyan-300">
                        {data.obi !== null && data.obi !== undefined ? `${data.obi >= 0 ? '+' : ''}${data.obi.toFixed(2)}` : '--'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#94A3B8]">BTC.D</div>
                      <div className="font-bold text-amber-300">
                        {data.btcDominancePct !== null && data.btcDominancePct !== undefined ? `${data.btcDominancePct.toFixed(1)}%` : '--'}
                      </div>
                    </div>
                  </div>
                )}

                {data.entryVsHitAudit && (
                  <div className="mt-2.5 pt-2 border-t border-rose-500/20 font-mono text-[9px] space-y-1.5">
                    <div className="flex items-center justify-between text-cyan-300 font-bold uppercase tracking-wider">
                      <span>Entry vs SL Hit Slice Audit (65 Indicators)</span>
                      <span>{data.entryVsHitAudit.flippedAtHitCount} Flipped</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 bg-[#080E14] rounded-xl p-2 border border-slate-800/80">
                      <div>
                        <div className="text-[#94A3B8]">Entry Slice ({data.entryVsHitAudit.entrySliceBars} bars)</div>
                        <div className="text-white font-bold">
                          Score {data.entryVsHitAudit.entryMasterScore >= 0 ? '+' : ''}
                          {data.entryVsHitAudit.entryMasterScore} · {data.entryVsHitAudit.entryRegime}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-[#94A3B8]">SL Hit Slice ({data.entryVsHitAudit.hitSliceBars} bars)</div>
                        <div className="text-rose-300 font-bold">
                          Score {data.entryVsHitAudit.hitMasterScore >= 0 ? '+' : ''}
                          {data.entryVsHitAudit.hitMasterScore} · {data.entryVsHitAudit.hitRegime}
                        </div>
                      </div>
                    </div>
                    {data.entryVsHitAudit.flippedIndicators.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {data.entryVsHitAudit.flippedIndicators.slice(0, 4).map((fl) => (
                          <span
                            key={fl.indicatorId}
                            className="px-1.5 py-0.5 rounded bg-rose-500/10 border border-rose-500/25 text-rose-200"
                          >
                            {fl.name}: {fl.entrySignal}→{fl.hitSignal}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {data.agent3Summary && (
                  <div className="mt-2.5 pt-2 border-t border-rose-500/20">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-[9px] font-bold uppercase tracking-wider text-cyan-300">
                        Agent 3 AI Verdict
                      </span>
                      {data.llmProvider && (
                        <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-cyan-300">
                          {data.llmProvider}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-200 leading-relaxed">{data.agent3Summary}</p>
                  </div>
                )}
              </div>

              {/* Interactive Candlestick Chart + SMC OB & FVG Overlays */}
              <div className="bg-[#080E14] border border-slate-800 rounded-2xl p-3">
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-white">
                    <Layers className="w-3.5 h-3.5 text-cyan-400" />
                    <span>EP & SL Candles ({data.interval.toUpperCase()})</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowOB((v) => !v)}
                      className={`px-2 py-1 rounded-lg text-[10px] font-bold border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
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
                      className={`px-2 py-1 rounded-lg text-[10px] font-bold border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        showFVG
                          ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                          : 'bg-[#131722] border-slate-700 text-slate-400'
                      }`}
                    >
                      FVG ({data.fvgZones.length})
                    </button>
                  </div>
                </div>

                <div
                  ref={chartContainerRef}
                  className="w-full h-[245px] rounded-xl overflow-hidden border border-slate-800/80"
                />

                {/* Detected SMC OB & FVG Price Ranges Legend */}
                {(data.orderBlocks.length > 0 || data.fvgZones.length > 0) && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5 text-[10px] font-mono">
                    {showOB &&
                      data.orderBlocks.slice(-2).map((ob, idx) => (
                        <span
                          key={`ob-${idx}`}
                          className={`px-2 py-0.5 rounded-lg border ${
                            ob.type === 'BULL_OB'
                              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                          }`}
                        >
                          {ob.type === 'BULL_OB' ? 'Bull OB' : 'Bear OB'}: ${formatDynamicPrice(ob.low)}–${formatDynamicPrice(ob.high)}
                        </span>
                      ))}
                    {showFVG &&
                      data.fvgZones.slice(-2).map((fvg, idx) => (
                        <span
                          key={`fvg-${idx}`}
                          className={`px-2 py-0.5 rounded-lg border ${
                            fvg.type === 'BULL_FVG'
                              ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                              : 'bg-violet-500/10 border-violet-500/30 text-violet-300'
                          }`}
                        >
                          {fvg.type === 'BULL_FVG' ? 'Bull FVG' : 'Bear FVG'}: ${formatDynamicPrice(fvg.low)}–${formatDynamicPrice(fvg.high)}
                        </span>
                      ))}
                  </div>
                )}
              </div>

              {/* Misleading Indicators & 1-Click Fixes */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-black text-white">
                    <Activity className="w-4 h-4 text-amber-400" />
                    <span>Misleading Indicators at Entry</span>
                  </div>
                  <span className="text-[10px] font-mono text-[#94A3B8]">Z-Score & Optimization</span>
                </div>

                {applyError && (
                  <div className="text-[11px] bg-rose-500/15 border border-rose-500/35 text-rose-200 px-3 py-2 rounded-xl">
                    {applyError}
                  </div>
                )}

                {data.misleadingIndicators.map((ind) => {
                  const isApplied = Boolean(appliedIds[ind.indicatorId]);
                  const isApplying = applyingId === ind.indicatorId;
                  return (
                    <div
                      key={ind.indicatorId}
                      className="bg-[#131722] border border-slate-800 rounded-2xl p-3 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-bold text-white">{ind.name}</span>
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                              {ind.cluster}
                            </span>
                          </div>
                          <div className="text-[10px] font-mono text-[#94A3B8] mt-0.5">
                            Signal at Entry: <span className="text-amber-300 font-bold">{ind.signalAtEntry}</span>
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div className="text-[9px] text-[#94A3B8] font-mono uppercase">Entry Z-Score</div>
                          <div
                            className={`text-xs font-black font-mono tabular-nums ${
                              ind.zScoreAtEntry >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {ind.zScoreAtEntry >= 0 ? '+' : ''}
                            {ind.zScoreAtEntry.toFixed(2)}σ
                          </div>
                        </div>
                      </div>

                      <p className="text-[11px] text-slate-300 leading-relaxed">{ind.reason}</p>

                      <div className="bg-[#0B0E14] border border-slate-800/80 rounded-xl p-2.5 flex items-center justify-between gap-2.5">
                        <div className="min-w-0">
                          <div className="text-[9px] font-bold uppercase tracking-wider text-cyan-400">
                            Suggested Fix
                          </div>
                          <div className="text-[11px] text-slate-200 leading-snug mt-0.5">
                            {ind.suggestion}
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={isApplied || isApplying}
                          onClick={() => handleApplyFix(ind)}
                          className={`px-2.5 py-2 rounded-xl text-[11px] font-bold whitespace-nowrap shrink-0 flex items-center gap-1.5 border transition-all cursor-pointer ${
                            isApplied
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 cursor-default'
                              : 'bg-cyan-500 hover:bg-cyan-400 border-cyan-400 text-slate-950 font-black'
                          } disabled:opacity-80`}
                        >
                          {isApplying ? (
                            <>
                              <RefreshCw className="w-3 h-3 animate-spin" />
                              <span>Applying...</span>
                            </>
                          ) : isApplied ? (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Fix Applied</span>
                            </>
                          ) : (
                            <>
                              <Wrench className="w-3 h-3" />
                              <span>1-Click Apply Fix</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
