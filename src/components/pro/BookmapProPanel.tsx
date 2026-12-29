import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { Layers, Activity, ShieldAlert, Flame, RefreshCw } from 'lucide-react';
import {
  analyzeBookmapSuite,
  type BookmapVolumeDot,
  type DomTimelineFrame
} from '../../engine/bookmapCoinglassEngine';
import type { DeltaRiverDepthSnapshot, DeltaRiverTrade } from '../../engine/deltaRiverEngine';
import { useDeltaRiverFeed } from '../../hooks/useDeltaRiverFeed';
import { formatDynamicPrice } from '../../context/SignalSyncContext';

interface BookmapProPanelProps {
  symbol: string;
  timeframe: string;
  refreshSignal?: number;
}

function fmtUsd(v: number): string {
  const abs = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtTimeShort(ms: number): string {
  if (!ms) return '--:--:--';
  return new Date(ms).toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

function heatColor(norm: number): string {
  const t = Math.max(0, Math.min(1, norm));
  if (t < 0.08) return 'rgba(15, 23, 42, 0.15)';
  if (t < 0.35) {
    const a = 0.18 + (t / 0.35) * 0.42;
    return `rgba(14, 165, 233, ${a.toFixed(3)})`;
  }
  if (t < 0.7) {
    const a = 0.55 + ((t - 0.35) / 0.35) * 0.32;
    return `rgba(245, 158, 11, ${a.toFixed(3)})`;
  }
  const a = 0.85 + ((t - 0.7) / 0.3) * 0.15;
  return `rgba(253, 224, 71, ${a.toFixed(3)})`;
}

export const BookmapProPanel: React.FC<BookmapProPanelProps> = ({
  symbol,
  timeframe,
  refreshSignal = 0
}) => {
  const cleanSymbol = symbol.trim().toUpperCase();
  const feed = useDeltaRiverFeed(cleanSymbol, timeframe);

  const [snapshotTrades, setSnapshotTrades] = useState<DeltaRiverTrade[]>([]);
  const [snapshotDepth, setSnapshotDepth] = useState<DeltaRiverDepthSnapshot | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState<boolean>(false);

  const [minDotUsd, setMinDotUsd] = useState<number>(0);
  const [showVolumeDots, setShowVolumeDots] = useState<boolean>(true);
  const [showIcebergs, setShowIcebergs] = useState<boolean>(true);
  const [showStopRuns, setShowStopRuns] = useState<boolean>(true);
  const [showCobLadder, setShowCobLadder] = useState<boolean>(true);
  const [tapeTab, setTapeTab] = useState<'icebergs' | 'stopruns' | 'sweeps'>('icebergs');

  const heatmapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cvdCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [canvasWidth, setCanvasWidth] = useState<number>(780);
  const [hoverInfo, setHoverInfo] = useState<{
    x: number;
    y: number;
    price: number;
    time: number;
    dot: BookmapVolumeDot | null;
  } | null>(null);

  const fetchDeepSnapshot = useCallback(async () => {
    setSnapshotLoading(true);
    try {
      const res = await fetch(
        `/api/pro/bookmap/snapshot?symbol=${encodeURIComponent(cleanSymbol)}&limit=100`
      );
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data?.trades)) setSnapshotTrades(data.trades);
      if (data?.depth?.bids?.length && data?.depth?.asks?.length) {
        setSnapshotDepth(data.depth);
      }
    } catch {
      // Fallback relies on useDeltaRiverFeed
    } finally {
      setSnapshotLoading(false);
    }
  }, [cleanSymbol]);

  useEffect(() => {
    setSnapshotTrades([]);
    setSnapshotDepth(null);
    void fetchDeepSnapshot();
  }, [fetchDeepSnapshot, refreshSignal]);

  // Observe container width for crisp high-DPI canvas redraws
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const w = Math.max(320, Math.floor(el.clientWidth));
      setCanvasWidth(w);
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  // Merge initial 800-trade deep snapshot with real-time WebSocket aggTrades
  const mergedTrades = useMemo<DeltaRiverTrade[]>(() => {
    if (snapshotTrades.length === 0) return feed.trades;
    if (feed.trades.length === 0) return snapshotTrades;
    const seen = new Set<string>();
    const combined: DeltaRiverTrade[] = [];
    for (const tr of [...snapshotTrades, ...feed.trades]) {
      if (!tr.id || seen.has(tr.id)) continue;
      seen.add(tr.id);
      combined.push(tr);
    }
    combined.sort((a, b) => a.time - b.time);
    return combined.slice(-800);
  }, [snapshotTrades, feed.trades]);

  // Prefer deepest real-time book (100-level deep snapshot merged with live 20-level WS top of book)
  const effectiveDepth = useMemo<DeltaRiverDepthSnapshot | null>(() => {
    if (!feed.depth) return snapshotDepth;
    if (!snapshotDepth) return feed.depth;
    if (feed.depth.bids.length >= 40) return feed.depth;
    // Overlay top 20 live WS levels onto deep 100-level snapshot outside top-20 spread
    const topBidMin = feed.depth.bids[feed.depth.bids.length - 1]?.[0] ?? 0;
    const topAskMax = feed.depth.asks[feed.depth.asks.length - 1]?.[0] ?? Infinity;
    const deepBids = snapshotDepth.bids.filter(([p]) => p < topBidMin);
    const deepAsks = snapshotDepth.asks.filter(([p]) => p > topAskMax);
    return {
      ...feed.depth,
      bids: [...feed.depth.bids, ...deepBids].slice(0, 100),
      asks: [...feed.depth.asks, ...deepAsks].slice(0, 100)
    };
  }, [feed.depth, snapshotDepth]);

  const effectiveDomHistory = useMemo<DomTimelineFrame[]>(() => {
    if (feed.domHistory.length > 0) return feed.domHistory;
    if (effectiveDepth && effectiveDepth.bids.length > 0 && effectiveDepth.asks.length > 0) {
      return [
        {
          ts: effectiveDepth.ts || Date.now(),
          bids: effectiveDepth.bids.slice(0, 35),
          asks: effectiveDepth.asks.slice(0, 35),
          bestBid: effectiveDepth.bids[0][0],
          bestAsk: effectiveDepth.asks[0][0]
        }
      ];
    }
    return [];
  }, [feed.domHistory, effectiveDepth]);

  const analysis = useMemo(
    () =>
      analyzeBookmapSuite({
        livePrice: feed.livePrice || mergedTrades.at(-1)?.price || 0,
        depth: effectiveDepth,
        domHistory: effectiveDomHistory,
        trades: mergedTrades,
        minDotUsd
      }),
    [feed.livePrice, mergedTrades, effectiveDepth, effectiveDomHistory, minDotUsd]
  );

  // Store layout geometry for pointer hover detection
  const geometryRef = useRef<{
    plotW: number;
    plotH: number;
    minP: number;
    maxP: number;
    minT: number;
    maxT: number;
  }>({ plotW: 600, plotH: 340, minP: 0, maxP: 1, minT: 0, maxT: 1 });

  // Draw Main Bookmap Heatmap + Volume Dots + Icebergs + Stop Runs + Right-Edge COB
  useEffect(() => {
    const canvas = heatmapCanvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const H = 350;
    const W = canvasWidth;
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background
    ctx.fillStyle = '#070B12';
    ctx.fillRect(0, 0, W, H);

    const cobW = showCobLadder ? Math.min(115, Math.max(82, Math.floor(W * 0.16))) : 0;
    const axisW = 74;
    const plotW = Math.max(180, W - cobW - axisW);
    const padTop = 14;
    const padBottom = 22;
    const plotH = H - padTop - padBottom;

    const minP = analysis.heatmapMinPrice;
    const maxP = analysis.heatmapMaxPrice;
    const pSpan = Math.max(1e-9, maxP - minP);
    const priceToY = (p: number) => padTop + ((maxP - p) / pSpan) * plotH;

    // Determine time bounds from trades + domHistory
    const allTimes: number[] = [];
    for (const d of analysis.volumeDots) allTimes.push(d.time);
    for (const f of effectiveDomHistory) allTimes.push(f.ts);
    const nowMs = Date.now();
    const minT = allTimes.length > 0 ? Math.min(...allTimes) : nowMs - 60_000;
    const maxT = Math.max(minT + 5_000, ...(allTimes.length ? allTimes : [nowMs]));
    const tSpan = Math.max(1000, maxT - minT);
    const timeToX = (t: number) => ((t - minT) / tSpan) * plotW;

    geometryRef.current = { plotW, plotH, minP, maxP, minT, maxT };

    // 1. Grid Lines
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.35)';
    ctx.lineWidth = 1;
    const priceSteps = 6;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#94A3B8';
    ctx.textAlign = 'left';
    for (let i = 0; i <= priceSteps; i++) {
      const p = minP + (i / priceSteps) * pSpan;
      const y = Math.round(priceToY(p)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W - axisW, y);
      ctx.stroke();
      ctx.fillText(formatDynamicPrice(p), W - axisW + 6, y + 3);
    }

    // 2. Liquidity Heatmap Layer (Time x Price Resting USD Intensity)
    const maxLvlUsd = Math.max(1, analysis.maxLevelUsd);
    const rowThickness = Math.max(3, Math.min(11, plotH / 34));
    if (effectiveDomHistory.length === 1) {
      // Single initial snapshot: stretch across heatmap background cleanly until WS frames arrive
      const f = effectiveDomHistory[0];
      for (const [p, q] of [...f.bids, ...f.asks]) {
        const y = priceToY(p);
        if (y < padTop || y > padTop + plotH) continue;
        const norm = Math.sqrt((p * q) / maxLvlUsd);
        ctx.fillStyle = heatColor(norm);
        ctx.fillRect(0, y - rowThickness / 2, plotW, rowThickness);
      }
    } else if (effectiveDomHistory.length > 1) {
      for (let i = 0; i < effectiveDomHistory.length; i++) {
        const f = effectiveDomHistory[i];
        const nextT = i < effectiveDomHistory.length - 1 ? effectiveDomHistory[i + 1].ts : maxT;
        const x1 = Math.max(0, timeToX(f.ts));
        const x2 = Math.min(plotW, Math.max(x1 + 3, timeToX(nextT)));
        const colW = Math.max(3, x2 - x1);
        for (const [p, q] of [...f.bids, ...f.asks]) {
          const y = priceToY(p);
          if (y < padTop || y > padTop + plotH) continue;
          const norm = Math.sqrt((p * q) / maxLvlUsd);
          ctx.fillStyle = heatColor(norm);
          ctx.fillRect(x1, y - rowThickness / 2, colW, rowThickness);
        }
      }
    }

    // 3. Paid Add-on: Stop-Run Cascades (highlight vertical sweep band)
    if (showStopRuns && analysis.stopRuns.length > 0) {
      for (const sr of analysis.stopRuns) {
        const x1 = Math.max(0, timeToX(sr.startTime) - 4);
        const x2 = Math.min(plotW, Math.max(x1 + 8, timeToX(sr.endTime) + 4));
        const yTop = Math.min(priceToY(sr.startPrice), priceToY(sr.endPrice));
        const yBot = Math.max(priceToY(sr.startPrice), priceToY(sr.endPrice));
        ctx.fillStyle =
          sr.direction === 'UP_SHORT_STOPS'
            ? 'rgba(16, 185, 129, 0.16)'
            : 'rgba(244, 63, 94, 0.16)';
        ctx.fillRect(x1, yTop - 4, x2 - x1, Math.max(10, yBot - yTop + 8));
        ctx.strokeStyle = sr.direction === 'UP_SHORT_STOPS' ? '#34D399' : '#FB7185';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(x1, yTop - 4, x2 - x1, Math.max(10, yBot - yTop + 8));
      }
    }

    // 4. Best Bid (Emerald) & Best Ask (Rose) Staircase Line
    if (effectiveDomHistory.length >= 2) {
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#10B981';
      ctx.beginPath();
      effectiveDomHistory.forEach((f, idx) => {
        const x = timeToX(f.ts);
        const y = priceToY(f.bestBid);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      ctx.strokeStyle = '#F43F5E';
      ctx.beginPath();
      effectiveDomHistory.forEach((f, idx) => {
        const x = timeToX(f.ts);
        const y = priceToY(f.bestAsk);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // Live mid-price horizontal line
    if (analysis.livePrice > 0) {
      const ly = priceToY(analysis.livePrice);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, ly);
      ctx.lineTo(W - axisW, ly);
      ctx.stroke();
      ctx.restore();

      // Highlighted price badge on right Y-axis
      ctx.fillStyle = '#0EA5E9';
      ctx.fillRect(W - axisW + 2, ly - 9, axisW - 4, 18);
      ctx.fillStyle = '#04121F';
      ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(formatDynamicPrice(analysis.livePrice), W - axisW + 6, ly + 3.5);
    }

    // 5. Volume Dots Layer
    if (showVolumeDots && analysis.volumeDots.length > 0) {
      for (const dot of analysis.volumeDots) {
        const x = Math.max(4, Math.min(plotW - 4, timeToX(dot.time)));
        const y = Math.max(padTop + 4, Math.min(padTop + plotH - 4, priceToY(dot.price)));
        ctx.beginPath();
        ctx.arc(x, y, dot.radiusPx, 0, Math.PI * 2);
        ctx.fillStyle =
          dot.side === 'BUY'
            ? dot.isWhale
              ? 'rgba(16, 185, 129, 0.92)'
              : 'rgba(16, 185, 129, 0.55)'
            : dot.isWhale
            ? 'rgba(244, 63, 94, 0.92)'
            : 'rgba(244, 63, 94, 0.55)';
        ctx.fill();
        if (dot.isWhale) {
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = '#F8FAFC';
          ctx.stroke();
        }
      }
    }

    // 6. Paid Add-on: Iceberg Diamond Markers
    if (showIcebergs && analysis.icebergs.length > 0) {
      for (const ice of analysis.icebergs) {
        const x = Math.max(8, Math.min(plotW - 8, timeToX(ice.time)));
        const y = Math.max(padTop + 8, Math.min(padTop + plotH - 8, priceToY(ice.price)));
        const r = 6.5;
        ctx.beginPath();
        ctx.moveTo(x, y - r);
        ctx.lineTo(x + r, y);
        ctx.lineTo(x, y + r);
        ctx.lineTo(x - r, y);
        ctx.closePath();
        ctx.fillStyle = ice.side === 'BUY_ICEBERG' ? '#34D399' : '#FB7185';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#FFFFFF';
        ctx.stroke();
      }
    }

    // 7. Right-Edge COB (Current Order Book) Depth Profile Column
    if (showCobLadder && cobW > 0 && effectiveDepth) {
      const cobStartX = plotW + 2;
      ctx.fillStyle = '#0A101B';
      ctx.fillRect(cobStartX, padTop, cobW - 4, plotH);
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.7)';
      ctx.beginPath();
      ctx.moveTo(cobStartX, padTop);
      ctx.lineTo(cobStartX, padTop + plotH);
      ctx.stroke();

      const allCob = [
        ...effectiveDepth.bids.slice(0, 40).map(([p, q]) => ({ p, usd: p * q, side: 'BID' as const })),
        ...effectiveDepth.asks.slice(0, 40).map(([p, q]) => ({ p, usd: p * q, side: 'ASK' as const }))
      ];
      const maxCobUsd = Math.max(1, ...allCob.map((x) => x.usd));
      const barH = Math.max(2.5, Math.min(8, plotH / 38));
      for (const row of allCob) {
        const y = priceToY(row.p);
        if (y < padTop || y > padTop + plotH) continue;
        const w = Math.max(2, (row.usd / maxCobUsd) * (cobW - 10));
        ctx.fillStyle =
          row.side === 'BID' ? 'rgba(16, 185, 129, 0.75)' : 'rgba(244, 63, 94, 0.75)';
        ctx.fillRect(cobStartX + 2, y - barH / 2, w, barH);
      }

      ctx.fillStyle = '#94A3B8';
      ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText('COB', cobStartX + 4, padTop + 10);
    }

    // Bottom Time Axis Ticks
    ctx.fillStyle = '#64748B';
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (let i = 0; i <= 4; i++) {
      const t = minT + (i / 4) * tSpan;
      const x = Math.min(plotW - 50, Math.max(4, (i / 4) * plotW));
      ctx.fillText(fmtTimeShort(t), x, H - 6);
    }
  }, [
    analysis,
    effectiveDepth,
    effectiveDomHistory,
    canvasWidth,
    showVolumeDots,
    showIcebergs,
    showStopRuns,
    showCobLadder
  ]);

  // Draw Synchronized CVD + Bar Delta Sub-Chart
  useEffect(() => {
    const canvas = cvdCanvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const H = 96;
    const W = canvasWidth;
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#070B12';
    ctx.fillRect(0, 0, W, H);

    const cobW = showCobLadder ? Math.min(115, Math.max(82, Math.floor(W * 0.16))) : 0;
    const axisW = 74;
    const plotW = Math.max(180, W - cobW - axisW);
    const pts = analysis.cvdSeries;
    if (pts.length < 2) {
      ctx.fillStyle = '#64748B';
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText('Accumulating live aggTrade CVD buckets...', 10, 50);
      return;
    }

    const maxBarAbs = Math.max(1, ...pts.map((p) => Math.abs(p.barDelta)));
    const minCvd = Math.min(...pts.map((p) => p.cvd));
    const maxCvd = Math.max(...pts.map((p) => p.cvd));
    const cvdSpan = Math.max(1, maxCvd - minCvd);

    const midY = H / 2;
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.5)';
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(plotW, midY);
    ctx.stroke();

    const stepW = plotW / pts.length;
    pts.forEach((p, i) => {
      const barH = (Math.abs(p.barDelta) / maxBarAbs) * (H * 0.38);
      const x = i * stepW + 1;
      const w = Math.max(2, stepW - 2);
      ctx.fillStyle = p.barDelta >= 0 ? 'rgba(16, 185, 129, 0.45)' : 'rgba(244, 63, 94, 0.45)';
      if (p.barDelta >= 0) {
        ctx.fillRect(x, midY - barH, w, barH);
      } else {
        ctx.fillRect(x, midY, w, barH);
      }
    });

    // Cumulative Delta Curve
    ctx.strokeStyle = '#38BDF8';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = (i + 0.5) * stepW;
      const y = 10 + ((maxCvd - p.cvd) / cvdSpan) * (H - 20);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Label
    ctx.fillStyle = '#38BDF8';
    ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`CVD ${fmtUsd(analysis.netDeltaUsd)}`, W - axisW + 6, midY + 3);
  }, [analysis.cvdSeries, analysis.netDeltaUsd, canvasWidth, showCobLadder]);

  const handleCanvasMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = heatmapCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const g = geometryRef.current;
    if (x < 0 || x > g.plotW || y < 14 || y > 14 + g.plotH) {
      setHoverInfo(null);
      return;
    }
    const price = g.maxP - ((y - 14) / g.plotH) * (g.maxP - g.minP);
    const time = g.minT + (x / g.plotW) * (g.maxT - g.minT);

    // Find closest volume dot within 14px
    let nearestDot: BookmapVolumeDot | null = null;
    let bestDist = 14;
    if (showVolumeDots) {
      const tSpan = Math.max(1000, g.maxT - g.minT);
      const pSpan = Math.max(1e-9, g.maxP - g.minP);
      for (const dot of analysis.volumeDots) {
        const dx = ((dot.time - g.minT) / tSpan) * g.plotW - x;
        const dy = 14 + ((g.maxP - dot.price) / pSpan) * g.plotH - y;
        const dist = Math.hypot(dx, dy);
        if (dist < bestDist) {
          bestDist = dist;
          nearestDot = dot;
        }
      }
    }
    setHoverInfo({ x, y, price, time, dot: nearestDot });
  };

  return (
    <div className="space-y-4">
      {/* Top Bookmap Telemetry Strip */}
      <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Spread &amp; Mid</div>
          <div className="text-sm font-bold text-white mt-0.5">
            {analysis.livePrice > 0 ? `$${formatDynamicPrice(analysis.livePrice)}` : '--'}
          </div>
          <div className="text-[11px] text-slate-400">
            {analysis.spreadBps.toFixed(2)} bps · {feed.feedStatus}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-slate-400">COB Depth (Top 20)</div>
          <div className={`text-sm font-bold mt-0.5 ${analysis.domImbalancePct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {analysis.domImbalancePct >= 0 ? '+' : ''}
            {analysis.domImbalancePct}% Imb
          </div>
          <div className="text-[11px] text-slate-400">
            B {fmtUsd(analysis.bidDepthTop20Usd)} · A {fmtUsd(analysis.askDepthTop20Usd)}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Aggressor Net Delta</div>
          <div className={`text-sm font-bold mt-0.5 ${analysis.netDeltaUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {fmtUsd(analysis.netDeltaUsd)}
          </div>
          <div className="text-[11px] text-slate-400">
            Buy {fmtUsd(analysis.totalBuyUsd)} · Sell {fmtUsd(analysis.totalSellUsd)}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Stops &amp; Icebergs</div>
          <div className="text-sm font-bold text-sky-300 mt-0.5">
            {analysis.icebergs.length} Icebergs · {analysis.stopRuns.length} Stops
          </div>
          <div className="text-[11px] text-slate-400">
            Absorption Score {analysis.absorptionScore}/100
          </div>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="bg-[#0F1622] border border-slate-800 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[10px] uppercase tracking-wider text-slate-400 mr-1">Dots Min USD:</span>
          {[0, 1000, 10000, 50000].map((val) => (
            <button
              key={val}
              type="button"
              onClick={() => setMinDotUsd(val)}
              className={`px-2 py-1 rounded-md border text-[11px] font-mono font-bold cursor-pointer whitespace-nowrap shrink-0 ${
                minDotUsd === val
                  ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                  : 'bg-[#080C12] border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              {val === 0 ? 'All' : `$${val / 1000}K+`}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {[
            { label: 'Volume Dots', active: showVolumeDots, toggle: () => setShowVolumeDots((v) => !v) },
            { label: 'Icebergs', active: showIcebergs, toggle: () => setShowIcebergs((v) => !v) },
            { label: 'Stop Runs', active: showStopRuns, toggle: () => setShowStopRuns((v) => !v) },
            { label: 'COB Ladder', active: showCobLadder, toggle: () => setShowCobLadder((v) => !v) }
          ].map((btn) => (
            <button
              key={btn.label}
              type="button"
              onClick={btn.toggle}
              className={`px-2 py-1 rounded-md border text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
                btn.active
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-[#080C12] border-slate-800 text-slate-500 hover:text-slate-300'
              }`}
            >
              {btn.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              void fetchDeepSnapshot();
              void feed.refreshNow();
            }}
            className="px-2 py-1 rounded-md border border-slate-700 bg-[#080C12] text-slate-300 hover:text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3 h-3 ${snapshotLoading ? 'animate-spin' : ''}`} />
            <span>Sync Book</span>
          </button>
        </div>
      </div>

      {/* Interactive Bookmap Heatmap + Synchronized CVD Sub-Canvas */}
      <div ref={containerRef} className="bg-[#070B12] border border-slate-800 rounded-xl overflow-hidden relative">
        <div className="px-3 py-2 border-b border-slate-800/90 flex items-center justify-between text-[11px] bg-[#0B101B]">
          <div className="flex items-center gap-2 font-semibold text-slate-200">
            <Layers className="w-3.5 h-3.5 text-sky-400" />
            <span>Bookmap Global+ Liquidity Heatmap · Volume Dots · Icebergs &amp; Stops</span>
          </div>
          <div className="hidden sm:flex items-center gap-3 text-[10px] font-mono text-slate-400">
            <span className="text-sky-300">Low Liq</span>
            <span className="text-amber-300">Wall</span>
            <span className="text-yellow-300">Heavy Wall</span>
            <span className="text-emerald-400">Buy Dot / Iceberg ◆</span>
            <span className="text-rose-400">Sell Dot / Iceberg ◆</span>
          </div>
        </div>

        <div className="relative">
          <canvas
            ref={heatmapCanvasRef}
            onMouseMove={handleCanvasMove}
            onMouseLeave={() => setHoverInfo(null)}
            className="block w-full cursor-crosshair"
          />
          {hoverInfo && (
            <div
              className="pointer-events-none absolute z-20 bg-[#0B101B]/95 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[10px] font-mono text-slate-200 shadow-lg"
              style={{
                left: Math.min(canvasWidth - 190, Math.max(8, hoverInfo.x + 12)),
                top: Math.max(8, hoverInfo.y - 36)
              }}
            >
              <div>
                ${formatDynamicPrice(hoverInfo.price)} · {fmtTimeShort(hoverInfo.time)}
              </div>
              {hoverInfo.dot && (
                <div className={hoverInfo.dot.side === 'BUY' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                  {hoverInfo.dot.side} Dot {fmtUsd(hoverInfo.dot.usdValue)} {hoverInfo.dot.isWhale ? '(Whale)' : ''}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="border-t border-slate-800/80">
          <canvas ref={cvdCanvasRef} className="block w-full" />
        </div>
      </div>

      {/* Bookmap Global+ / Premium: Tradermap Pro & Stops/Icebergs Cumulative Subchart */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono tabular-nums">
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 flex items-center justify-between gap-3">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-slate-400">
              Tradermap Pro (Institutional ≥2.5× Median)
            </div>
            <div className="text-xs font-bold mt-1 flex items-center gap-2">
              <span className="text-emerald-400">Bids {fmtUsd(analysis.tradermapBidUsd)}</span>
              <span className="text-slate-600">vs</span>
              <span className="text-rose-400">Asks {fmtUsd(analysis.tradermapAskUsd)}</span>
            </div>
          </div>
          <div
            className={`text-[11px] font-bold text-right ${
              analysis.tradermapSignal === 'INSTITUTIONAL_BID'
                ? 'text-emerald-400'
                : analysis.tradermapSignal === 'INSTITUTIONAL_ASK'
                ? 'text-rose-400'
                : 'text-slate-300'
            }`}
          >
            <div>{analysis.tradermapSignal.replace('_', ' ')}</div>
            <div className="text-[10px] text-slate-400">
              {analysis.tradermapBiasPct >= 0 ? '+' : ''}{analysis.tradermapBiasPct}% skew
            </div>
          </div>
        </div>

        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 flex items-center justify-between gap-3">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-slate-400">
              Stops &amp; Icebergs Cumulative Flow
            </div>
            <div className="text-[11px] font-bold mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
              <span className="text-emerald-400">Buy Ice {fmtUsd(analysis.stopsIcebergsTotals.buyIcebergUsd)}</span>
              <span className="text-rose-400">Sell Ice {fmtUsd(analysis.stopsIcebergsTotals.sellIcebergUsd)}</span>
              <span className="text-amber-300">↓Stops {fmtUsd(analysis.stopsIcebergsTotals.downStopRunUsd)}</span>
              <span className="text-sky-300">↑Stops {fmtUsd(analysis.stopsIcebergsTotals.upStopRunUsd)}</span>
            </div>
          </div>
          <div
            className={`text-[11px] font-bold shrink-0 ${
              analysis.stopsIcebergsTotals.netBias === 'BULLISH_ABSORB'
                ? 'text-emerald-400'
                : analysis.stopsIcebergsTotals.netBias === 'BEARISH_ABSORB'
                ? 'text-rose-400'
                : 'text-slate-300'
            }`}
          >
            {analysis.stopsIcebergsTotals.netBias.replace('_', ' ')}
          </div>
        </div>
      </div>

      {/* Lower Row: MBO Queue Order Book Ladder + Stops/Icebergs/Sweeps Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* MBO Queue Ladder */}
        <div className="lg:col-span-7 bg-[#0F1622] border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between">
            <span className="text-xs font-bold text-white flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-emerald-400" />
              MBO Queue &amp; Wall Depth Ladder (Bids vs Asks)
            </span>
            <span className="text-[10px] font-mono text-slate-400">
              {effectiveDepth?.bids?.length || 0} levels · {effectiveDepth?.source || feed.feedSource}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-slate-800">
            {/* Bids */}
            <div className="overflow-x-auto">
              <div className="px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-emerald-400 bg-[#0B101B] border-b border-slate-800">
                Bid Queue Depth
              </div>
              <table className="w-full text-[11px] font-mono tabular-nums">
                <thead>
                  <tr className="text-slate-500 border-b border-slate-800/80 text-[10px]">
                    <th className="py-1.5 px-2 text-left">Price</th>
                    <th className="py-1.5 px-2 text-right">USD</th>
                    <th className="py-1.5 px-2 text-right">Orders</th>
                    <th className="py-1.5 px-2 text-right">Share</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {analysis.mboBidLevels.slice(0, 12).map((lvl) => (
                    <tr key={`bid-${lvl.price}`} className={lvl.isMajorWall ? 'bg-emerald-500/10' : ''}>
                      <td className="py-1 px-2 text-emerald-400 font-semibold">
                        {formatDynamicPrice(lvl.price)}
                      </td>
                      <td className="py-1 px-2 text-right text-slate-200">{fmtUsd(lvl.usdValue)}</td>
                      <td className="py-1 px-2 text-right text-slate-400">
                        ~{lvl.estOrderCount} {lvl.isMajorWall ? '· WALL' : ''}
                      </td>
                      <td className="py-1 px-2 text-right text-slate-400">
                        {lvl.queueDominancePct.toFixed(1)}%
                      </td>
                    </tr>
                  ))}
                  {analysis.mboBidLevels.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-500">
                        Waiting for order book depth...
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Asks */}
            <div className="overflow-x-auto">
              <div className="px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-rose-400 bg-[#0B101B] border-b border-slate-800">
                Ask Queue Depth
              </div>
              <table className="w-full text-[11px] font-mono tabular-nums">
                <thead>
                  <tr className="text-slate-500 border-b border-slate-800/80 text-[10px]">
                    <th className="py-1.5 px-2 text-left">Price</th>
                    <th className="py-1.5 px-2 text-right">USD</th>
                    <th className="py-1.5 px-2 text-right">Orders</th>
                    <th className="py-1.5 px-2 text-right">Share</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {analysis.mboAskLevels.slice(0, 12).map((lvl) => (
                    <tr key={`ask-${lvl.price}`} className={lvl.isMajorWall ? 'bg-rose-500/10' : ''}>
                      <td className="py-1 px-2 text-rose-400 font-semibold">
                        {formatDynamicPrice(lvl.price)}
                      </td>
                      <td className="py-1 px-2 text-right text-slate-200">{fmtUsd(lvl.usdValue)}</td>
                      <td className="py-1 px-2 text-right text-slate-400">
                        ~{lvl.estOrderCount} {lvl.isMajorWall ? '· WALL' : ''}
                      </td>
                      <td className="py-1 px-2 text-right text-slate-400">
                        {lvl.queueDominancePct.toFixed(1)}%
                      </td>
                    </tr>
                  ))}
                  {analysis.mboAskLevels.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-500">
                        Waiting for order book depth...
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Paid Stops & Icebergs + Spoof/Liquidity Sweeps Tape */}
        <div className="lg:col-span-5 bg-[#0F1622] border border-slate-800 rounded-xl overflow-hidden flex flex-col">
          <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-bold text-white flex items-center gap-1.5">
              <Flame className="w-3.5 h-3.5 text-amber-400" />
              Stops &amp; Icebergs Tracker
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setTapeTab('icebergs')}
                className={`px-2 py-0.5 rounded border text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0 ${
                  tapeTab === 'icebergs'
                    ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                    : 'bg-[#080C12] border-slate-800 text-slate-400'
                }`}
              >
                Icebergs ({analysis.icebergs.length})
              </button>
              <button
                type="button"
                onClick={() => setTapeTab('stopruns')}
                className={`px-2 py-0.5 rounded border text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0 ${
                  tapeTab === 'stopruns'
                    ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                    : 'bg-[#080C12] border-slate-800 text-slate-400'
                }`}
              >
                Stops ({analysis.stopRuns.length})
              </button>
              <button
                type="button"
                onClick={() => setTapeTab('sweeps')}
                className={`px-2 py-0.5 rounded border text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0 ${
                  tapeTab === 'sweeps'
                    ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                    : 'bg-[#080C12] border-slate-800 text-slate-400'
                }`}
              >
                Spoofs ({analysis.liquidityEvents.length})
              </button>
            </div>
          </div>

          <div className="p-2.5 space-y-1.5 max-h-[340px] overflow-y-auto font-mono tabular-nums text-[11px]">
            {tapeTab === 'icebergs' &&
              (analysis.icebergs.length > 0 ? (
                analysis.icebergs.map((ice) => (
                  <div
                    key={ice.id}
                    className="bg-[#080C12] border border-slate-800/80 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className={ice.side === 'BUY_ICEBERG' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                        {ice.side === 'BUY_ICEBERG' ? 'Buy Iceberg Absorption' : 'Sell Iceberg Absorption'} · ${formatDynamicPrice(ice.price)}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {ice.fillCount} refills · Visible {fmtUsd(ice.visibleDepthUsd)} · Ratio {ice.absorptionRatio}x
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-white font-bold">{fmtUsd(ice.executedUsd)}</div>
                      <div className="text-[10px] text-slate-500">{fmtTimeShort(ice.time)}</div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="py-10 text-center text-slate-500 text-xs">
                  No hidden iceberg refills triggered in current {mergedTrades.length}-trade window.
                </div>
              ))}

            {tapeTab === 'stopruns' &&
              (analysis.stopRuns.length > 0 ? (
                analysis.stopRuns.map((sr) => (
                  <div
                    key={sr.id}
                    className="bg-[#080C12] border border-slate-800/80 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className={sr.direction === 'UP_SHORT_STOPS' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                        {sr.direction === 'UP_SHORT_STOPS' ? 'Upward Short-Stop Cascade' : 'Downward Long-Stop Cascade'}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        ${formatDynamicPrice(sr.startPrice)} → ${formatDynamicPrice(sr.endPrice)} · {sr.tradeCount} sweeps in {sr.durationMs}ms
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-white font-bold">{fmtUsd(sr.sweepUsd)}</div>
                      <div className="text-[10px] text-slate-500">{fmtTimeShort(sr.endTime)}</div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="py-10 text-center text-slate-500 text-xs">
                  No multi-level stop cascades detected inside current window.
                </div>
              ))}

            {tapeTab === 'sweeps' &&
              (analysis.liquidityEvents.length > 0 ? (
                analysis.liquidityEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className="bg-[#080C12] border border-slate-800/80 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div
                        className={`font-bold flex items-center gap-1 ${
                          ev.type === 'SPOOF_PULL'
                            ? 'text-amber-300'
                            : ev.type === 'LIQUIDITY_SWEPT'
                            ? 'text-rose-400'
                            : 'text-emerald-400'
                        }`}
                      >
                        <ShieldAlert className="w-3 h-3 shrink-0" />
                        <span>
                          {ev.type.replace('_', ' ')} ({ev.side}) · ${formatDynamicPrice(ev.price)}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-400">
                        Delta {fmtUsd(ev.deltaUsd)} · Remaining {fmtUsd(ev.remainingUsd)}
                      </div>
                    </div>
                    <div className="text-[10px] text-slate-500 shrink-0">{fmtTimeShort(ev.time)}</div>
                  </div>
                ))
              ) : (
                <div className="py-10 text-center text-slate-500 text-xs">
                  Streaming consecutive DOM snapshots ({effectiveDomHistory.length} frames) to track wall pulls and sweeps.
                </div>
              ))}
          </div>
        </div>
      </div>
    </div>
  );
};
