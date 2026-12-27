import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Grid2x2,
  Square,
  Columns2,
  MousePointer2,
  Ruler,
  Minus,
  TrendingUp,
  ArrowUpRight,
  Box,
  Type,
  Trash2,
  Share2,
  Calendar,
  Save,
  Download,
  Upload,
  Check,
  X,
  Crosshair
} from 'lucide-react';
import {
  type DeltaRiverKline,
  type DeltaRiverFeatureFlags,
  type DrawingToolType,
  type ChartDrawingObject,
  type ChartTemplate,
  type VolumeProfileResult,
  type OrderFlowAnalysisResult,
  type AutoZonerFibResult,
  type GoshaBlockResult,
  getActiveTradingSessions,
  computeRulerMeasurement
} from '../../engine/deltaRiverEngine';
import { intervalToMsClient } from '../../hooks/useDeltaRiverFeed';

interface DeltaRiverMultiViewDrawPanelProps {
  symbol: string;
  timeframe: string;
  klines: DeltaRiverKline[];
  flags: DeltaRiverFeatureFlags;
  rowsPerBar: number;
  imbalanceRatio: number;
  onApplyTemplate: (tpl: ChartTemplate) => void;
  volumeProfile?: VolumeProfileResult;
  orderFlow?: OrderFlowAnalysisResult;
  autoZonerFib?: AutoZonerFibResult | null;
  gosha?: GoshaBlockResult;
}

const DRAWINGS_KEY = 'deltariver_drawings_v1';
const TEMPLATES_KEY = 'deltariver_templates_v1';
const PANE_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'SUIUSDT'];
const PANE_TFS = ['1m', '5m', '15m', '1h', '4h', '1d'];
const DRAW_COLORS = ['#38BDF8', '#10B981', '#F43F5E', '#F59E0B', '#A855F7', '#E2E8F0'];
const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

interface PaneConfig {
  id: string;
  symbol: string;
  timeframe: string;
}

function fmtPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '--';
  if (p >= 1000) return p.toFixed(1);
  if (p >= 10) return p.toFixed(2);
  if (p >= 1) return p.toFixed(3);
  return p.toFixed(5);
}

function fmtTimeShort(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function parseKlineRows(raw: unknown): DeltaRiverKline[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((r: any) => ({
      openTime: Number(r[0]),
      open: parseFloat(r[1]),
      high: parseFloat(r[2]),
      low: parseFloat(r[3]),
      close: parseFloat(r[4]),
      volume: parseFloat(r[5]),
      takerBuyBaseVol: Number.isFinite(parseFloat(r[9])) ? parseFloat(r[9]) : parseFloat(r[5]) * 0.5
    }))
    .filter((k) => Number.isFinite(k.openTime) && Number.isFinite(k.close) && k.close > 0);
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface SyncChartPaneProps {
  pane: PaneConfig;
  klines: DeltaRiverKline[];
  loading: boolean;
  error: string | null;
  height: number;
  tool: DrawingToolType;
  drawColor: string;
  sharedObjects: boolean;
  showSessions: boolean;
  syncEnabled: boolean;
  syncTime: number | null;
  syncPrice: number | null;
  onSyncHover: (time: number | null, price: number | null) => void;
  drawings: ChartDrawingObject[];
  onAddDrawing: (obj: ChartDrawingObject) => void;
  onDeleteDrawing: (id: string) => void;
  onRulerUpdate: (res: { priceDelta: number; pctChange: number; bars: number; durationMinutes: number } | null) => void;
  onPaneChange: (next: PaneConfig) => void;
  jumpTimeMs: number | null;
  isPrimary: boolean;
  overlayProfile?: VolumeProfileResult;
  overlayOrderFlow?: OrderFlowAnalysisResult;
  overlayAutoZoner?: AutoZonerFibResult | null;
  overlayGosha?: GoshaBlockResult;
  showProfileOverlay?: boolean;
  showZigZagOverlay?: boolean;
  showGoshaOverlay?: boolean;
}

const SyncChartPane: React.FC<SyncChartPaneProps> = ({
  pane,
  klines,
  loading,
  error,
  height,
  tool,
  drawColor,
  sharedObjects,
  showSessions,
  syncEnabled,
  syncTime,
  syncPrice,
  onSyncHover,
  drawings,
  onAddDrawing,
  onDeleteDrawing,
  onRulerUpdate,
  onPaneChange,
  jumpTimeMs,
  isPrimary,
  overlayProfile,
  overlayOrderFlow,
  overlayAutoZoner,
  overlayGosha,
  showProfileOverlay = false,
  showZigZagOverlay = false,
  showGoshaOverlay = false
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [draftStart, setDraftStart] = useState<{ time: number; price: number } | null>(null);
  const [hoverPoint, setHoverPoint] = useState<{ time: number; price: number } | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const [pendingTextAnchor, setPendingTextAnchor] = useState<{ time: number; price: number } | null>(null);

  const visibleBars = useMemo(() => {
    if (klines.length === 0) return [];
    const windowSize = 56;
    if (jumpTimeMs && jumpTimeMs > 0) {
      let idx = klines.findIndex((k) => k.openTime >= jumpTimeMs);
      if (idx === -1) idx = klines.length - 1;
      const start = Math.max(0, Math.min(klines.length - windowSize, idx - Math.floor(windowSize / 2)));
      return klines.slice(start, start + windowSize);
    }
    return klines.slice(-windowSize);
  }, [klines, jumpTimeMs]);

  const dims = useMemo(() => {
    const w = 380;
    const padL = 6;
    const padR = 54;
    const padT = 10;
    const padB = 22;
    const plotW = w - padL - padR;
    const plotH = height - padT - padB;
    const highs = visibleBars.map((b) => b.high);
    const lows = visibleBars.map((b) => b.low);
    const maxP = highs.length ? Math.max(...highs) : 1;
    const minP = lows.length ? Math.min(...lows) : 0;
    const pad = Math.max((maxP - minP) * 0.08, maxP * 0.0005);
    const pHigh = maxP + pad;
    const pLow = Math.max(0, minP - pad);
    const pSpan = Math.max(pHigh - pLow, 1e-9);
    const maxVol = visibleBars.reduce((m, b) => Math.max(m, b.volume), 1e-9);
    const tMin = visibleBars[0]?.openTime ?? 0;
    const tMax = visibleBars[visibleBars.length - 1]?.openTime ?? 1;
    const tSpan = Math.max(tMax - tMin, 1);

    const xOfIdx = (i: number) => padL + ((i + 0.5) / Math.max(1, visibleBars.length)) * plotW;
    const xOfTime = (t: number) => padL + ((t - tMin) / tSpan) * plotW;
    const yOfPrice = (p: number) => padT + ((pHigh - p) / pSpan) * plotH;
    const priceOfY = (y: number) => pHigh - ((y - padT) / Math.max(1, plotH)) * pSpan;
    const timeOfX = (x: number) => {
      if (visibleBars.length === 0) return Date.now();
      const frac = Math.max(0, Math.min(1, (x - padL) / Math.max(1, plotW)));
      return tMin + frac * tSpan;
    };

    return { w, padL, padR, padT, padB, plotW, plotH, pHigh, pLow, maxVol, tMin, tMax, xOfIdx, xOfTime, yOfPrice, priceOfY, timeOfX };
  }, [visibleBars, height]);

  const activeDrawings = useMemo(() => {
    const sym = pane.symbol.toUpperCase();
    return drawings.filter((d) => d.symbol.toUpperCase() === sym || d.shared);
  }, [drawings, pane.symbol]);

  const pointerToCoords = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const svg = svgRef.current;
      if (!svg) return null;
      const rect = svg.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * dims.w;
      const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * height;
      return {
        x,
        y,
        time: dims.timeOfX(x),
        price: dims.priceOfY(y)
      };
    },
    [dims, height]
  );

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const pt = pointerToCoords(e);
    if (!pt) return;
    setHoverPoint({ time: pt.time, price: pt.price });
    if (syncEnabled) onSyncHover(pt.time, pt.price);
    if (tool === 'ruler' && draftStart) {
      onRulerUpdate(computeRulerMeasurement(draftStart, { time: pt.time, price: pt.price }, intervalToMsClient(pane.timeframe)));
    }
  };

  const handlePointerLeave = () => {
    setHoverPoint(null);
    if (syncEnabled) onSyncHover(null, null);
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (visibleBars.length === 0) return;
    const pt = pointerToCoords(e);
    if (!pt) return;
    const anchor = { time: pt.time, price: pt.price };

    if (tool === 'cursor') return;

    if (tool === 'horizontal') {
      onAddDrawing({
        id: `drw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        symbol: pane.symbol,
        type: 'horizontal',
        color: drawColor,
        p1: anchor,
        shared: sharedObjects,
        createdAt: Date.now()
      });
      return;
    }

    if (tool === 'text') {
      setPendingTextAnchor(anchor);
      return;
    }

    if (!draftStart) {
      setDraftStart(anchor);
      if (tool === 'ruler') {
        onRulerUpdate(computeRulerMeasurement(anchor, anchor, intervalToMsClient(pane.timeframe)));
      }
    } else {
      if (tool === 'ruler') {
        onRulerUpdate(computeRulerMeasurement(draftStart, anchor, intervalToMsClient(pane.timeframe)));
      } else {
        onAddDrawing({
          id: `drw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          symbol: pane.symbol,
          type: tool,
          color: drawColor,
          p1: draftStart,
          p2: anchor,
          shared: sharedObjects,
          createdAt: Date.now()
        });
      }
      setDraftStart(null);
    }
  };

  const commitText = () => {
    if (pendingTextAnchor && textDraft.trim()) {
      onAddDrawing({
        id: `drw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        symbol: pane.symbol,
        type: 'text',
        color: drawColor,
        p1: pendingTextAnchor,
        text: textDraft.trim().slice(0, 28),
        shared: sharedObjects,
        createdAt: Date.now()
      });
    }
    setPendingTextAnchor(null);
    setTextDraft('');
  };

  const crosshairPoint = syncEnabled && syncTime !== null ? { time: syncTime, price: syncPrice } : hoverPoint;
  const barWidth = Math.max(2.5, (dims.plotW / Math.max(1, visibleBars.length)) * 0.65);

  const renderDrawing = (d: ChartDrawingObject) => {
    const x1 = dims.xOfTime(d.p1.time);
    const y1 = dims.yOfPrice(d.p1.price);
    const x2 = d.p2 ? dims.xOfTime(d.p2.time) : x1;
    const y2 = d.p2 ? dims.yOfPrice(d.p2.price) : y1;

    if (d.type === 'horizontal') {
      if (y1 < dims.padT - 8 || y1 > dims.padT + dims.plotH + 8) return null;
      return (
        <g key={d.id}>
          <line x1={dims.padL} x2={dims.padL + dims.plotW} y1={y1} y2={y1} stroke={d.color} strokeWidth={1.2} strokeDasharray="4 3" />
          <text x={dims.padL + dims.plotW + 3} y={y1 + 3} fill={d.color} fontSize={8} fontFamily="monospace">
            {fmtPrice(d.p1.price)}
          </text>
        </g>
      );
    }
    if (d.type === 'trendline') {
      return <line key={d.id} x1={x1} y1={y1} x2={x2} y2={y2} stroke={d.color} strokeWidth={1.4} />;
    }
    if (d.type === 'ray') {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      const ex = x1 + (dx / len) * 500;
      const ey = y1 + (dy / len) * 500;
      return <line key={d.id} x1={x1} y1={y1} x2={ex} y2={ey} stroke={d.color} strokeWidth={1.3} strokeDasharray="3 2" />;
    }
    if (d.type === 'rect') {
      return (
        <rect
          key={d.id}
          x={Math.min(x1, x2)}
          y={Math.min(y1, y2)}
          width={Math.max(4, Math.abs(x2 - x1))}
          height={Math.max(4, Math.abs(y2 - y1))}
          fill={d.color}
          fillOpacity={0.14}
          stroke={d.color}
          strokeWidth={1}
        />
      );
    }
    if (d.type === 'fib' && d.p2) {
      const diff = d.p2.price - d.p1.price;
      return (
        <g key={d.id}>
          {FIB_LEVELS.map((lvl) => {
            const p = d.p1.price + diff * lvl;
            const y = dims.yOfPrice(p);
            return (
              <g key={lvl}>
                <line x1={Math.min(x1, x2)} x2={dims.padL + dims.plotW} y1={y} y2={y} stroke={d.color} strokeOpacity={0.65} strokeWidth={0.8} strokeDasharray="2 2" />
                <text x={Math.min(x1, x2) + 2} y={y - 2} fill={d.color} fontSize={7} fontFamily="monospace">
                  {(lvl * 100).toFixed(1)}%
                </text>
              </g>
            );
          })}
        </g>
      );
    }
    if (d.type === 'text' && d.text) {
      return (
        <g key={d.id}>
          <rect x={x1 - 2} y={y1 - 10} width={d.text.length * 5.2 + 6} height={13} rx={3} fill="#080C12" stroke={d.color} strokeWidth={0.8} />
          <text x={x1 + 1} y={y1} fill={d.color} fontSize={8} fontFamily="monospace">
            {d.text}
          </text>
        </g>
      );
    }
    return null;
  };

  return (
    <div className="bg-[#080C12] border border-slate-800 rounded-xl overflow-hidden flex flex-col">
      {/* Pane Header */}
      <div className="px-2 py-1.5 bg-[#0F1622] border-b border-slate-800 flex items-center justify-between gap-1.5 text-[10px]">
        <div className="flex items-center gap-1.5 min-w-0">
          {isPrimary ? (
            <span className="font-bold text-white font-mono truncate">
              {pane.symbol} · {pane.timeframe}
            </span>
          ) : (
            <>
              <select
                value={pane.symbol}
                onChange={(e) => onPaneChange({ ...pane, symbol: e.target.value })}
                className="bg-[#080C12] border border-slate-700 rounded px-1 py-0.5 text-[10px] font-mono text-white"
              >
                {PANE_SYMBOLS.map((s) => (
                  <option key={s} value={s}>{s.replace('USDT', '')}</option>
                ))}
              </select>
              <select
                value={pane.timeframe}
                onChange={(e) => onPaneChange({ ...pane, timeframe: e.target.value })}
                className="bg-[#080C12] border border-slate-700 rounded px-1 py-0.5 text-[10px] font-mono text-slate-300"
              >
                {PANE_TFS.map((tf) => (
                  <option key={tf} value={tf}>{tf}</option>
                ))}
              </select>
            </>
          )}
        </div>
        <div className="flex items-center gap-1.5 font-mono tabular-nums text-slate-400 shrink-0">
          {visibleBars.length > 0 && (
            <span className={visibleBars[visibleBars.length - 1].close >= visibleBars[visibleBars.length - 1].open ? 'text-emerald-400' : 'text-rose-400'}>
              {fmtPrice(visibleBars[visibleBars.length - 1].close)}
            </span>
          )}
          {activeDrawings.length > 0 && (
            <button
              type="button"
              onClick={() => onDeleteDrawing(activeDrawings[activeDrawings.length - 1].id)}
              title="Undo last drawing on this pane"
              className="text-slate-500 hover:text-rose-400 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Text Annotation Popover */}
      {pendingTextAnchor && (
        <div className="px-2 py-1.5 bg-[#0F1622] border-b border-slate-800 flex items-center gap-1.5">
          <input
            type="text"
            value={textDraft}
            onChange={(e) => setTextDraft(e.target.value)}
            placeholder="Chart note..."
            className="flex-1 bg-[#080C12] border border-slate-700 rounded px-2 py-1 text-[10px] text-white outline-none"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitText();
              if (e.key === 'Escape') setPendingTextAnchor(null);
            }}
          />
          <button type="button" onClick={commitText} className="p-1 bg-sky-500/20 text-sky-300 border border-sky-500/40 rounded cursor-pointer">
            <Check className="w-3 h-3" />
          </button>
          <button type="button" onClick={() => setPendingTextAnchor(null)} className="p-1 text-slate-400 hover:text-white cursor-pointer">
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Chart Canvas */}
      {loading && visibleBars.length === 0 ? (
        <div className="flex items-center justify-center text-[11px] text-slate-500 font-mono" style={{ height }}>
          Loading {pane.symbol} candles...
        </div>
      ) : error && visibleBars.length === 0 ? (
        <div className="flex items-center justify-center text-[11px] text-rose-400 font-mono px-3 text-center" style={{ height }}>
          {error}
        </div>
      ) : visibleBars.length === 0 ? (
        <div className="flex items-center justify-center text-[11px] text-slate-500 font-mono" style={{ height }}>
          No candle data
        </div>
      ) : (
        <svg
          ref={svgRef}
          viewBox={`0 0 ${dims.w} ${height}`}
          className={`w-full block touch-none select-none ${tool === 'cursor' ? 'cursor-crosshair' : 'cursor-cell'}`}
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          onPointerDown={handlePointerDown}
        >
          {/* Trading Session Bands (UTC Asia / London / New York) */}
          {showSessions && visibleBars.map((bar, i) => {
            const hr = new Date(bar.openTime).getUTCHours();
            const fill =
              hr >= 13 && hr < 16
                ? 'rgba(16,185,129,0.06)' // London/NY overlap
                : hr >= 13 && hr < 21
                ? 'rgba(16,185,129,0.03)'
                : hr >= 8 && hr < 16
                ? 'rgba(245,158,11,0.03)'
                : hr < 8
                ? 'rgba(56,189,248,0.025)'
                : 'transparent';
            if (fill === 'transparent') return null;
            const wBar = dims.plotW / Math.max(1, visibleBars.length);
            return (
              <rect
                key={`ses-${bar.openTime}`}
                x={dims.padL + i * wBar}
                y={dims.padT}
                width={wBar + 0.5}
                height={dims.plotH}
                fill={fill}
              />
            );
          })}

          {/* Price grid lines */}
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const y = dims.padT + f * dims.plotH;
            const p = dims.pHigh - f * (dims.pHigh - dims.pLow);
            return (
              <g key={f}>
                <line x1={dims.padL} x2={dims.padL + dims.plotW} y1={y} y2={y} stroke="#1E293B" strokeWidth={0.6} />
                <text x={dims.padL + dims.plotW + 3} y={y + 3} fill="#64748B" fontSize={8} fontFamily="monospace">
                  {fmtPrice(p)}
                </text>
              </g>
            );
          })}

          {/* Volume histogram at bottom */}
          {visibleBars.map((b, i) => {
            const cx = dims.xOfIdx(i);
            const vh = (b.volume / dims.maxVol) * (dims.plotH * 0.18);
            const bull = b.close >= b.open;
            return (
              <rect
                key={`vol-${b.openTime}`}
                x={cx - barWidth / 2}
                y={dims.padT + dims.plotH - vh}
                width={barWidth}
                height={vh}
                fill={bull ? 'rgba(16,185,129,0.22)' : 'rgba(244,63,94,0.22)'}
              />
            );
          })}

          {/* Candlesticks */}
          {visibleBars.map((b, i) => {
            const cx = dims.xOfIdx(i);
            const yH = dims.yOfPrice(b.high);
            const yL = dims.yOfPrice(b.low);
            const yO = dims.yOfPrice(b.open);
            const yC = dims.yOfPrice(b.close);
            const bull = b.close >= b.open;
            const color = bull ? '#10B981' : '#F43F5E';
            const bodyTop = Math.min(yO, yC);
            const bodyH = Math.max(1.2, Math.abs(yC - yO));
            return (
              <g key={b.openTime}>
                <line x1={cx} x2={cx} y1={yH} y2={yL} stroke={color} strokeWidth={0.9} />
                <rect x={cx - barWidth / 2} y={bodyTop} width={barWidth} height={bodyH} fill={color} />
              </g>
            );
          })}

          {/* X-axis timestamps */}
          {[0, Math.floor(visibleBars.length / 2), visibleBars.length - 1].map((idx) => {
            const b = visibleBars[idx];
            if (!b) return null;
            return (
              <text
                key={`tx-${idx}`}
                x={dims.xOfIdx(idx)}
                y={height - 6}
                textAnchor={idx === 0 ? 'start' : idx === visibleBars.length - 1 ? 'end' : 'middle'}
                fill="#64748B"
                fontSize={8}
                fontFamily="monospace"
              >
                {fmtTimeShort(b.openTime)}
              </text>
            );
          })}

          {/* On-Chart DeltaRiver Overlays (POC/VAH/VAL, Auto-Zoner Fib, ZigZag, Gosha) */}
          {isPrimary && showProfileOverlay && overlayProfile && overlayProfile.pocPrice > 0 && (
            <g pointerEvents="none">
              {[
                { price: overlayProfile.vahPrice, color: '#38BDF8', label: 'VAH' },
                { price: overlayProfile.pocPrice, color: '#F59E0B', label: 'POC' },
                { price: overlayProfile.valPrice, color: '#38BDF8', label: 'VAL' }
              ].map((lvl) => {
                if (lvl.price < dims.pLow || lvl.price > dims.pHigh) return null;
                const y = dims.yOfPrice(lvl.price);
                return (
                  <g key={lvl.label}>
                    <line x1={dims.padL} x2={dims.padL + dims.plotW} y1={y} y2={y} stroke={lvl.color} strokeWidth={1} strokeDasharray="4 3" strokeOpacity={0.75} />
                    <text x={dims.padL + 4} y={y - 2} fill={lvl.color} fontSize={7.5} fontFamily="monospace">
                      {lvl.label}
                    </text>
                  </g>
                );
              })}
              {overlayAutoZoner?.levels
                .filter((f) => f.ratio === 0.382 || f.ratio === 0.5 || f.ratio === 0.618 || f.ratio === 0.786)
                .map((f) => {
                  if (f.price < dims.pLow || f.price > dims.pHigh) return null;
                  const y = dims.yOfPrice(f.price);
                  return (
                    <g key={f.label}>
                      <line x1={dims.padL + dims.plotW * 0.45} x2={dims.padL + dims.plotW} y1={y} y2={y} stroke={f.isGoldenPocket ? '#A855F7' : '#64748B'} strokeWidth={0.8} strokeDasharray="2 2" />
                      <text x={dims.padL + dims.plotW - 28} y={y - 2} fill={f.isGoldenPocket ? '#C084FC' : '#94A3B8'} fontSize={7} fontFamily="monospace">
                        {f.label}
                      </text>
                    </g>
                  );
                })}
            </g>
          )}

          {isPrimary && showZigZagOverlay && overlayOrderFlow && overlayOrderFlow.zigZagPivots.length >= 2 && (
            <polyline
              fill="none"
              stroke="#38BDF8"
              strokeWidth={1.3}
              strokeOpacity={0.8}
              pointerEvents="none"
              points={overlayOrderFlow.zigZagPivots
                .filter((p) => p.time >= dims.tMin && p.time <= dims.tMax)
                .map((p) => `${dims.xOfTime(p.time)},${dims.yOfPrice(p.price)}`)
                .join(' ')}
            />
          )}

          {isPrimary && showGoshaOverlay && overlayGosha && overlayGosha.signals.length > 0 && (
            <g pointerEvents="none">
              {overlayGosha.signals
                .filter((s) => s.time >= dims.tMin && s.time <= dims.tMax)
                .slice(0, 8)
                .map((sig) => {
                  const cx = dims.xOfTime(sig.time);
                  const cy = dims.yOfPrice(sig.price) + (sig.side === 'BUY' ? 12 : -10);
                  return (
                    <g key={sig.id}>
                      <circle cx={cx} cy={dims.yOfPrice(sig.price)} r={3} fill={sig.side === 'BUY' ? '#10B981' : '#F43F5E'} />
                      <text
                        x={cx}
                        y={Math.max(dims.padT + 8, Math.min(dims.padT + dims.plotH - 2, cy))}
                        textAnchor="middle"
                        fill={sig.side === 'BUY' ? '#34D399' : '#FB7185'}
                        fontSize={7.5}
                        fontWeight="bold"
                        fontFamily="monospace"
                      >
                        {sig.side === 'BUY' ? 'G+' : 'G-'} {sig.probabilityPct}%
                      </text>
                    </g>
                  );
                })}
            </g>
          )}

          {/* Saved Drawings */}
          {activeDrawings.map(renderDrawing)}

          {/* Active Draft Rubber-band */}
          {draftStart && hoverPoint && (
            <g>
              {tool === 'rect' || tool === 'ruler' ? (
                <rect
                  x={Math.min(dims.xOfTime(draftStart.time), dims.xOfTime(hoverPoint.time))}
                  y={Math.min(dims.yOfPrice(draftStart.price), dims.yOfPrice(hoverPoint.price))}
                  width={Math.max(2, Math.abs(dims.xOfTime(hoverPoint.time) - dims.xOfTime(draftStart.time)))}
                  height={Math.max(2, Math.abs(dims.yOfPrice(hoverPoint.price) - dims.yOfPrice(draftStart.price)))}
                  fill={tool === 'ruler' ? 'rgba(56,189,248,0.16)' : drawColor}
                  fillOpacity={tool === 'ruler' ? 0.16 : 0.12}
                  stroke={tool === 'ruler' ? '#38BDF8' : drawColor}
                  strokeWidth={1}
                  strokeDasharray="3 2"
                />
              ) : (
                <line
                  x1={dims.xOfTime(draftStart.time)}
                  y1={dims.yOfPrice(draftStart.price)}
                  x2={dims.xOfTime(hoverPoint.time)}
                  y2={dims.yOfPrice(hoverPoint.price)}
                  stroke={drawColor}
                  strokeWidth={1.2}
                  strokeDasharray="3 2"
                />
              )}
            </g>
          )}

          {/* Synchronized Crosshair */}
          {crosshairPoint && (
            <g pointerEvents="none">
              <line
                x1={dims.xOfTime(crosshairPoint.time)}
                x2={dims.xOfTime(crosshairPoint.time)}
                y1={dims.padT}
                y2={dims.padT + dims.plotH}
                stroke="#475569"
                strokeWidth={0.8}
                strokeDasharray="3 3"
              />
              {crosshairPoint.price !== null && hoverPoint && (
                <line
                  x1={dims.padL}
                  x2={dims.padL + dims.plotW}
                  y1={dims.yOfPrice(crosshairPoint.price)}
                  y2={dims.yOfPrice(crosshairPoint.price)}
                  stroke="#475569"
                  strokeWidth={0.8}
                  strokeDasharray="3 3"
                />
              )}
            </g>
          )}
        </svg>
      )}
    </div>
  );
};

export const DeltaRiverMultiViewDrawPanel: React.FC<DeltaRiverMultiViewDrawPanelProps> = ({
  symbol,
  timeframe,
  klines,
  flags,
  rowsPerBar,
  imbalanceRatio,
  onApplyTemplate,
  volumeProfile,
  orderFlow,
  autoZonerFib,
  gosha
}) => {
  const [multiViewCount, setMultiViewCount] = useState<1 | 2 | 3 | 4>(1);
  const [syncEnabled, setSyncEnabled] = useState(true);
  const [syncTime, setSyncTime] = useState<number | null>(null);
  const [syncPrice, setSyncPrice] = useState<number | null>(null);
  const [tool, setTool] = useState<DrawingToolType>('cursor');
  const [drawColor, setDrawColor] = useState(DRAW_COLORS[0]);
  const [sharedObjects, setSharedObjects] = useState(flags.sharedObjects);
  const [showSessions, setShowSessions] = useState(flags.tradingSessions);
  const [showProfileOverlay, setShowProfileOverlay] = useState(true);
  const [showZigZagOverlay, setShowZigZagOverlay] = useState(true);
  const [showGoshaOverlay, setShowGoshaOverlay] = useState(true);
  const [drawings, setDrawings] = useState<ChartDrawingObject[]>(() => loadJson<ChartDrawingObject[]>(DRAWINGS_KEY, []));
  const [templates, setTemplates] = useState<ChartTemplate[]>(() => loadJson<ChartTemplate[]>(TEMPLATES_KEY, []));
  const [templateName, setTemplateName] = useState('');
  const [jumpInput, setJumpInput] = useState('');
  const [jumpTimeMs, setJumpTimeMs] = useState<number | null>(null);
  const [rulerResult, setRulerResult] = useState<{ priceDelta: number; pctChange: number; bars: number; durationMinutes: number } | null>(null);
  const [ioStatus, setIoStatus] = useState<string | null>(null);
  const [showImportBox, setShowImportBox] = useState(false);
  const [importJson, setImportJson] = useState('');

  const [secondaryPanes, setSecondaryPanes] = useState<PaneConfig[]>([
    { id: 'pane-2', symbol: symbol === 'ETHUSDT' ? 'BTCUSDT' : 'ETHUSDT', timeframe },
    { id: 'pane-3', symbol: 'SOLUSDT', timeframe: '5m' },
    { id: 'pane-4', symbol: 'BNBUSDT', timeframe: '1h' }
  ]);
  const [secondaryData, setSecondaryData] = useState<Record<string, { klines: DeltaRiverKline[]; loading: boolean; error: string | null }>>({});

  const sessions = useMemo(() => getActiveTradingSessions(), []);

  useEffect(() => {
    try { localStorage.setItem(DRAWINGS_KEY, JSON.stringify(drawings.slice(-200))); } catch { /* ignore */ }
  }, [drawings]);

  useEffect(() => {
    try { localStorage.setItem(TEMPLATES_KEY, JSON.stringify(templates.slice(-20))); } catch { /* ignore */ }
  }, [templates]);

  useEffect(() => {
    if (multiViewCount === 1) return;
    const needed = secondaryPanes.slice(0, multiViewCount - 1);
    let cancelled = false;

    needed.forEach((p) => {
      const key = `${p.symbol}_${p.timeframe}`;
      setSecondaryData((prev) => ({
        ...prev,
        [key]: prev[key] || { klines: [], loading: true, error: null }
      }));
      fetch(`/api/binance/klines?symbol=${encodeURIComponent(p.symbol)}&interval=${encodeURIComponent(p.timeframe)}&limit=100`)
        .then(async (r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return parseKlineRows(await r.json());
        })
        .then((rows) => {
          if (cancelled) return;
          setSecondaryData((prev) => ({ ...prev, [key]: { klines: rows, loading: false, error: null } }));
        })
        .catch((err) => {
          if (cancelled) return;
          setSecondaryData((prev) => ({ ...prev, [key]: { klines: [], loading: false, error: err?.message || 'Feed error' } }));
        });
    });

    return () => { cancelled = true; };
  }, [multiViewCount, secondaryPanes]);

  const handleAddDrawing = useCallback((obj: ChartDrawingObject) => {
    setDrawings((prev) => [...prev, obj]);
  }, []);

  const handleDeleteDrawing = useCallback((id: string) => {
    setDrawings((prev) => prev.filter((d) => d.id !== id));
  }, []);

  const handleClearDrawings = () => {
    setDrawings((prev) => prev.filter((d) => d.symbol.toUpperCase() !== symbol.toUpperCase()));
    setIoStatus(`Cleared ${symbol} drawings`);
  };

  const handleSaveTemplate = () => {
    const clean = templateName.trim() || `${symbol} ${multiViewCount}x Preset`;
    const tpl: ChartTemplate = {
      id: `tpl-${Date.now()}`,
      name: clean,
      flags,
      rowsPerBar,
      imbalanceRatio,
      multiViewCount,
      createdAt: Date.now()
    };
    setTemplates((prev) => [tpl, ...prev.slice(0, 14)]);
    setTemplateName('');
    setIoStatus(`Saved template "${clean}"`);
  };

  const handleExport = () => {
    const payload = {
      version: 'deltariver-1.0',
      exportedAt: new Date().toISOString(),
      symbol,
      timeframe,
      drawings,
      templates
    };
    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `deltariver-${symbol}-${Date.now()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setIoStatus('Exported drawings & templates JSON');
    } catch {
      setIoStatus('Export failed in this browser context');
    }
  };

  const handleImport = () => {
    try {
      const parsed = JSON.parse(importJson);
      if (parsed.version !== 'deltariver-1.0') {
        setIoStatus('Invalid file format (expected deltariver-1.0)');
        return;
      }
      if (Array.isArray(parsed.drawings)) {
        const valid = parsed.drawings.filter((d: any) => d && typeof d.symbol === 'string' && d.p1 && Number.isFinite(d.p1.price));
        setDrawings(valid);
      }
      if (Array.isArray(parsed.templates)) {
        const validT = parsed.templates.filter((t: any) => t && typeof t.name === 'string' && t.flags);
        setTemplates(validT);
      }
      setShowImportBox(false);
      setImportJson('');
      setIoStatus('Imported drawings & templates');
    } catch {
      setIoStatus('Invalid JSON payload');
    }
  };

  const handleJumpApply = () => {
    if (!jumpInput) {
      setJumpTimeMs(null);
      return;
    }
    const ms = new Date(jumpInput).getTime();
    if (Number.isFinite(ms)) {
      setJumpTimeMs(ms);
      setIoStatus(`Jumped to ${new Date(ms).toUTCString().slice(0, 22)}`);
    }
  };

  const tools: Array<{ id: DrawingToolType; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'cursor', label: 'Cursor', icon: MousePointer2 },
    { id: 'ruler', label: 'Ruler', icon: Ruler },
    { id: 'horizontal', label: 'H-Line', icon: Minus },
    { id: 'trendline', label: 'Trend', icon: TrendingUp },
    { id: 'ray', label: 'Ray', icon: ArrowUpRight },
    { id: 'rect', label: 'Zone', icon: Box },
    { id: 'fib', label: 'Fib', icon: Columns2 },
    { id: 'text', label: 'Text', icon: Type }
  ];

  const paneHeight = multiViewCount === 1 ? 235 : 170;

  return (
    <div className="space-y-3">
      {/* MultiView & Sync Controls */}
      <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {([
            { n: 1 as const, icon: Square, label: '1' },
            { n: 2 as const, icon: Columns2, label: '2' },
            { n: 3 as const, icon: Columns2, label: '3' },
            { n: 4 as const, icon: Grid2x2, label: '4' }
          ]).map((opt) => {
            const Icon = opt.icon;
            const active = multiViewCount === opt.n;
            return (
              <button
                key={opt.n}
                type="button"
                onClick={() => setMultiViewCount(opt.n)}
                className={`px-2 py-1 rounded-lg border text-[10px] font-bold flex items-center gap-1 cursor-pointer ${
                  active
                    ? 'bg-sky-500/20 border-sky-400/50 text-sky-300'
                    : 'bg-[#080C12] border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="w-3 h-3" />
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSyncEnabled((v) => !v)}
            className={`px-2 py-1 rounded-lg border text-[10px] font-bold flex items-center gap-1 cursor-pointer ${
              syncEnabled
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-[#080C12] border-slate-800 text-slate-400'
            }`}
          >
            <Crosshair className="w-3 h-3" />
            Sync
          </button>
          <button
            type="button"
            onClick={() => setSharedObjects((v) => !v)}
            className={`px-2 py-1 rounded-lg border text-[10px] font-bold flex items-center gap-1 cursor-pointer ${
              sharedObjects
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                : 'bg-[#080C12] border-slate-800 text-slate-400'
            }`}
          >
            <Share2 className="w-3 h-3" />
            Shared
          </button>
          <button
            type="button"
            onClick={() => setShowSessions((v) => !v)}
            className={`px-2 py-1 rounded-lg border text-[10px] font-bold cursor-pointer ${
              showSessions
                ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                : 'bg-[#080C12] border-slate-800 text-slate-400'
            }`}
          >
            Sessions
          </button>
          <button
            type="button"
            onClick={() => setShowProfileOverlay((v) => !v)}
            className={`px-2 py-1 rounded-lg border text-[10px] font-bold cursor-pointer ${
              showProfileOverlay
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                : 'bg-[#080C12] border-slate-800 text-slate-400'
            }`}
          >
            POC/Fib
          </button>
          <button
            type="button"
            onClick={() => setShowZigZagOverlay((v) => !v)}
            className={`px-2 py-1 rounded-lg border text-[10px] font-bold cursor-pointer ${
              showZigZagOverlay
                ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                : 'bg-[#080C12] border-slate-800 text-slate-400'
            }`}
          >
            ZigZag
          </button>
          <button
            type="button"
            onClick={() => setShowGoshaOverlay((v) => !v)}
            className={`px-2 py-1 rounded-lg border text-[10px] font-bold cursor-pointer ${
              showGoshaOverlay
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-[#080C12] border-slate-800 text-slate-400'
            }`}
          >
            Gosha
          </button>
        </div>
      </div>

      {/* Graphical Editor / Drawing Toolbar */}
      <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-2 space-y-2">
        <div className="flex flex-wrap items-center gap-1">
          {tools.map((t) => {
            const Icon = t.icon;
            const active = tool === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTool(t.id)}
                className={`px-2 py-1 rounded-lg border text-[10px] font-semibold flex items-center gap-1 cursor-pointer ${
                  active
                    ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                    : 'bg-[#080C12] border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="w-3 h-3" />
                {t.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={handleClearDrawings}
            title="Clear drawings for current symbol"
            className="ml-auto px-2 py-1 rounded-lg border border-rose-500/30 bg-rose-950/20 text-rose-300 text-[10px] font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            Clear
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {DRAW_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setDrawColor(c)}
                className={`w-4 h-4 rounded-full border cursor-pointer ${drawColor === c ? 'border-white scale-110' : 'border-slate-700'}`}
                style={{ backgroundColor: c }}
                aria-label={`Color ${c}`}
              />
            ))}
          </div>
          <span className="text-[10px] text-slate-500 font-mono">
            {tool === 'cursor'
              ? `${drawings.length} objects`
              : tool === 'horizontal' || tool === 'text'
              ? 'Tap chart to place'
              : 'Tap start & end points'}
          </span>
        </div>
      </div>

      {/* Ruler Measurement Readout */}
      {rulerResult && (
        <div className="bg-sky-950/25 border border-sky-500/40 rounded-xl px-3 py-2 flex items-center justify-between text-[10px] font-mono tabular-nums">
          <span className="text-sky-300 font-bold">
            Ruler: {rulerResult.priceDelta >= 0 ? '+' : ''}{fmtPrice(rulerResult.priceDelta)} ({rulerResult.pctChange >= 0 ? '+' : ''}{rulerResult.pctChange.toFixed(2)}%)
          </span>
          <span className="text-slate-300">
            {rulerResult.bars} bars · {rulerResult.durationMinutes}m
          </span>
        </div>
      )}

      {/* Trading Sessions Row */}
      {showSessions && (
        <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono">
          {sessions.map((s) => (
            <div
              key={s.name}
              className={`rounded-lg border px-2 py-1 flex items-center justify-between ${
                s.active ? 'bg-[#0F1622] border-slate-600 text-white' : 'bg-[#080C12] border-slate-800/80 text-slate-500'
              }`}
            >
              <span className="truncate">{s.name.split(' ')[0]}</span>
              <span style={{ color: s.active ? s.color : undefined }}>
                {s.active ? 'OPEN' : `${String(s.startUtcHour).padStart(2, '0')}Z`}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* MultiView Synchronized Chart Grid */}
      <div className={`grid gap-2 ${multiViewCount === 1 ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'}`}>
        <SyncChartPane
          pane={{ id: 'pane-1', symbol, timeframe }}
          klines={klines}
          loading={klines.length === 0}
          error={null}
          height={paneHeight}
          tool={tool}
          drawColor={drawColor}
          sharedObjects={sharedObjects}
          showSessions={showSessions}
          syncEnabled={syncEnabled}
          syncTime={syncTime}
          syncPrice={syncPrice}
          onSyncHover={(t, p) => { setSyncTime(t); setSyncPrice(p); }}
          drawings={drawings}
          onAddDrawing={handleAddDrawing}
          onDeleteDrawing={handleDeleteDrawing}
          onRulerUpdate={setRulerResult}
          onPaneChange={() => undefined}
          jumpTimeMs={jumpTimeMs}
          isPrimary
          overlayProfile={volumeProfile}
          overlayOrderFlow={orderFlow}
          overlayAutoZoner={autoZonerFib}
          overlayGosha={gosha}
          showProfileOverlay={showProfileOverlay}
          showZigZagOverlay={showZigZagOverlay}
          showGoshaOverlay={showGoshaOverlay}
        />
        {multiViewCount > 1 &&
          secondaryPanes.slice(0, multiViewCount - 1).map((pane, idx) => {
            const key = `${pane.symbol}_${pane.timeframe}`;
            const data = secondaryData[key] || { klines: [], loading: true, error: null };
            return (
              <SyncChartPane
                key={pane.id}
                pane={pane}
                klines={data.klines}
                loading={data.loading}
                error={data.error}
                height={paneHeight}
                tool={tool}
                drawColor={drawColor}
                sharedObjects={sharedObjects}
                showSessions={showSessions}
                syncEnabled={syncEnabled}
                syncTime={syncTime}
                syncPrice={syncPrice}
                onSyncHover={(t, p) => { setSyncTime(t); setSyncPrice(p); }}
                drawings={drawings}
                onAddDrawing={handleAddDrawing}
                onDeleteDrawing={handleDeleteDrawing}
                onRulerUpdate={setRulerResult}
                onPaneChange={(next) =>
                  setSecondaryPanes((prev) => prev.map((p, i) => (i === idx ? next : p)))
                }
                jumpTimeMs={jumpTimeMs}
                isPrimary={false}
              />
            );
          })}
      </div>

      {/* Date & Time Jump */}
      <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-2.5 flex items-center gap-2">
        <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <input
          type="datetime-local"
          value={jumpInput}
          onChange={(e) => setJumpInput(e.target.value)}
          className="flex-1 bg-[#080C12] border border-slate-700 rounded-lg px-2 py-1 text-[10px] text-white font-mono outline-none"
        />
        <button
          type="button"
          onClick={handleJumpApply}
          className="px-2.5 py-1 rounded-lg bg-sky-500/20 border border-sky-500/40 text-sky-300 text-[10px] font-bold cursor-pointer"
        >
          Jump
        </button>
        {jumpTimeMs && (
          <button
            type="button"
            onClick={() => { setJumpTimeMs(null); setJumpInput(''); }}
            className="px-2 py-1 rounded-lg bg-[#080C12] border border-slate-700 text-slate-400 text-[10px] cursor-pointer"
          >
            Live
          </button>
        )}
      </div>

      {/* Templates + Import / Export */}
      <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-2.5 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold text-white uppercase tracking-wider">Templates & Backup</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleExport}
              className="px-2 py-1 rounded-lg bg-[#080C12] border border-slate-700 text-slate-300 hover:text-white text-[10px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3 h-3" />
              Export
            </button>
            <button
              type="button"
              onClick={() => setShowImportBox((v) => !v)}
              className="px-2 py-1 rounded-lg bg-[#080C12] border border-slate-700 text-slate-300 hover:text-white text-[10px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Upload className="w-3 h-3" />
              Import
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={templateName}
            onChange={(e) => setTemplateName(e.target.value)}
            placeholder="Template name (e.g. BTC OrderFlow)"
            className="flex-1 bg-[#080C12] border border-slate-700 rounded-lg px-2.5 py-1.5 text-[10px] text-white outline-none"
          />
          <button
            type="button"
            onClick={handleSaveTemplate}
            className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3 h-3" />
            Save
          </button>
        </div>

        {showImportBox && (
          <div className="space-y-1.5">
            <textarea
              value={importJson}
              onChange={(e) => setImportJson(e.target.value)}
              rows={3}
              placeholder='Paste deltariver-1.0 JSON here...'
              className="w-full bg-[#080C12] border border-slate-700 rounded-lg p-2 text-[10px] font-mono text-white outline-none"
            />
            <button
              type="button"
              onClick={handleImport}
              className="w-full py-1.5 rounded-lg bg-sky-500/20 border border-sky-500/40 text-sky-300 text-[10px] font-bold cursor-pointer"
            >
              Validate & Import JSON
            </button>
          </div>
        )}

        {templates.length > 0 && (
          <div className="space-y-1 max-h-28 overflow-y-auto">
            {templates.map((tpl) => (
              <div key={tpl.id} className="bg-[#080C12] border border-slate-800 rounded-lg px-2.5 py-1.5 flex items-center justify-between text-[10px]">
                <button
                  type="button"
                  onClick={() => {
                    setMultiViewCount(tpl.multiViewCount);
                    onApplyTemplate(tpl);
                    setIoStatus(`Applied "${tpl.name}"`);
                  }}
                  className="text-left text-slate-200 hover:text-sky-300 font-semibold truncate cursor-pointer"
                >
                  {tpl.name} · {tpl.multiViewCount}x
                </button>
                <button
                  type="button"
                  onClick={() => setTemplates((prev) => prev.filter((x) => x.id !== tpl.id))}
                  className="text-slate-500 hover:text-rose-400 cursor-pointer ml-2"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {ioStatus && (
          <div className="text-[10px] font-mono text-sky-300">{ioStatus}</div>
        )}
      </div>
    </div>
  );
};
