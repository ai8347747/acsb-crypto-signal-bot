import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  Flame,
  TrendingUp,
  TrendingDown,
  Search,
  RefreshCw,
  ArrowUpDown,
  Zap,
  Globe
} from 'lucide-react';
import {
  analyzeCoinglassLiquidationMap,
  type LeverageTier,
  type CoinglassExchangeMetric,
  type CoinglassForceLiquidation,
  type CoinglassOiHistoryPoint,
  type CoinglassLongShortPoint,
  type CoinglassTakerPoint,
  type CoinglassScreenerRow
} from '../../engine/bookmapCoinglassEngine';
import type { DeltaRiverKline } from '../../engine/deltaRiverEngine';
import { formatDynamicPrice } from '../../context/SignalSyncContext';

interface CoinglassOverviewPayload {
  symbol: string;
  period: string;
  ts: number;
  livePrice: number;
  markPrice: number;
  indexPrice: number;
  basisPct: number | null;
  basisAnnualizedPct?: number | null;
  basisRegime?: 'CONTANGO' | 'BACKWARDATION' | 'NEUTRAL';
  oiWeightedFundingPct?: number | null;
  fundingArb?: {
    longVenue: string;
    shortVenue: string;
    spreadPct: number;
    aprPct: number;
  } | null;
  coinbasePremiumUsd: number | null;
  coinbasePremiumPct: number | null;
  aggregatedOiUsd: number;
  oiChangePct: number | null;
  exchanges: CoinglassExchangeMetric[];
  klines: DeltaRiverKline[];
  oiHistory: CoinglassOiHistoryPoint[];
  topTraderLs: CoinglassLongShortPoint[];
  globalAccountLs: CoinglassLongShortPoint[];
  bybitLs: CoinglassLongShortPoint[];
  takerSeries: CoinglassTakerPoint[];
  forceLiquidations: CoinglassForceLiquidation[];
}

interface CoinglassProPanelProps {
  symbol: string;
  period: string;
  onSelectSymbol?: (symbol: string) => void;
  sectionMode?: 'full' | 'funding';
  refreshSignal?: number;
}

type ScreenerSortKey = 'volume' | 'oi' | 'high_funding' | 'low_funding' | 'arb_spread';

const ALL_TIERS: LeverageTier[] = ['10x', '25x', '50x', '100x'];

function fmtUsd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '--';
  const abs = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtTimeShort(ms: number): string {
  if (!ms) return '--:--';
  return new Date(ms).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' });
}

function liqHeatColor(norm: number): string {
  const t = Math.max(0, Math.min(1, norm));
  if (t < 0.05) return 'rgba(15, 23, 42, 0.05)';
  if (t < 0.28) return `rgba(30, 58, 138, ${(0.25 + t * 1.4).toFixed(2)})`;
  if (t < 0.55) return `rgba(6, 182, 212, ${(0.45 + t * 0.7).toFixed(2)})`;
  if (t < 0.8) return `rgba(250, 204, 21, ${(0.65 + t * 0.35).toFixed(2)})`;
  return 'rgba(254, 240, 138, 0.96)';
}

function fundingCellClass(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return 'text-slate-500';
  if (val >= 0.03) return 'bg-rose-500/20 text-rose-300 font-bold';
  if (val > 0.01) return 'bg-amber-500/15 text-amber-300';
  if (val >= 0) return 'text-slate-200';
  if (val <= -0.02) return 'bg-emerald-500/25 text-emerald-300 font-bold';
  return 'bg-emerald-500/10 text-emerald-400';
}

export const CoinglassProPanel: React.FC<CoinglassProPanelProps> = ({
  symbol,
  period,
  onSelectSymbol,
  sectionMode = 'full',
  refreshSignal = 0
}) => {
  const cleanSymbol = symbol.trim().toUpperCase();
  const safePeriod = ['5m', '15m', '1h', '4h'].includes(period) ? period : '15m';

  const [overview, setOverview] = useState<CoinglassOverviewPayload | null>(null);
  const [screenerRows, setScreenerRows] = useState<CoinglassScreenerRow[]>([]);
  const [loadingOverview, setLoadingOverview] = useState<boolean>(true);
  const [loadingScreener, setLoadingScreener] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [enabledTiers, setEnabledTiers] = useState<LeverageTier[]>(['10x', '25x', '50x', '100x']);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [sortBy, setSortBy] = useState<ScreenerSortKey>('volume');
  const [hoverColIdx, setHoverColIdx] = useState<number | null>(null);

  const liqWrapRef = useRef<HTMLDivElement | null>(null);
  const liqCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const liqMapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const oiCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const takerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [wrapWidth, setWrapWidth] = useState<number>(820);

  const loadData = useCallback(async () => {
    setLoadingOverview(true);
    setLoadingScreener(true);
    setErrorMsg(null);
    try {
      const [ovRes, scRes] = await Promise.all([
        fetch(`/api/pro/coinglass/overview?symbol=${encodeURIComponent(cleanSymbol)}&period=${encodeURIComponent(safePeriod)}`),
        fetch('/api/pro/coinglass/screener')
      ]);
      if (ovRes.ok) {
        const ov = (await ovRes.json()) as CoinglassOverviewPayload;
        setOverview(ov);
      } else {
        setErrorMsg(`CoinGlass overview returned HTTP ${ovRes.status}`);
      }
      if (scRes.ok) {
        const sc = await scRes.json();
        if (Array.isArray(sc?.rows)) setScreenerRows(sc.rows);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load CoinGlass multi-exchange data');
    } finally {
      setLoadingOverview(false);
      setLoadingScreener(false);
    }
  }, [cleanSymbol, safePeriod]);

  useEffect(() => {
    void loadData();
    const timer = window.setInterval(() => void loadData(), 30_000);
    return () => window.clearInterval(timer);
  }, [loadData, refreshSignal]);

  useEffect(() => {
    const el = liqWrapRef.current;
    if (!el) return;
    const measure = () => setWrapWidth(Math.max(300, Math.floor(el.clientWidth)));
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [sectionMode]);

  const latestTopLsRatio = useMemo(() => {
    if (!overview?.topTraderLs?.length) return null;
    return overview.topTraderLs[overview.topTraderLs.length - 1].longShortRatio;
  }, [overview]);

  const liqAnalysis = useMemo(() => {
    if (!overview?.klines?.length) {
      return analyzeCoinglassLiquidationMap({
        candles: [],
        livePrice: overview?.livePrice || 0,
        openInterestUsd: overview?.aggregatedOiUsd || 0,
        topLongShortRatio: latestTopLsRatio,
        enabledTiers
      });
    }
    return analyzeCoinglassLiquidationMap({
      candles: overview.klines,
      livePrice: overview.livePrice,
      openInterestUsd: overview.aggregatedOiUsd,
      topLongShortRatio: latestTopLsRatio,
      enabledTiers
    });
  }, [overview, latestTopLsRatio, enabledTiers]);

  // Toggle leverage tier (never allow 0 active tiers)
  const handleToggleTier = (tier: LeverageTier) => {
    setEnabledTiers((prev) => {
      if (prev.includes(tier)) {
        return prev.length > 1 ? prev.filter((t) => t !== tier) : prev;
      }
      return [...prev, tier];
    });
  };

  // Draw 2D Liquidation Heatmap Canvas
  useEffect(() => {
    if (sectionMode !== 'full') return;
    const canvas = liqCanvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const containerW = canvas.parentElement?.clientWidth || Math.max(300, Math.floor(wrapWidth * 0.68));
    const W = Math.max(280, Math.floor(containerW));
    const H = 340;
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#070B12';
    ctx.fillRect(0, 0, W, H);

    const cols = liqAnalysis.columns;
    const bins = liqAnalysis.priceBins;
    if (cols.length === 0 || bins.length === 0) {
      ctx.fillStyle = '#64748B';
      ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText('Loading 2D Liquidation Density Matrix...', 16, 48);
      return;
    }

    const axisW = 70;
    const plotW = Math.max(160, W - axisW);
    const padTop = 12;
    const padBottom = 22;
    const plotH = H - padTop - padBottom;
    const minP = liqAnalysis.minPrice;
    const maxP = liqAnalysis.maxPrice;
    const pSpan = Math.max(1e-9, maxP - minP);
    const priceToY = (p: number) => padTop + ((maxP - p) / pSpan) * plotH;

    const colW = plotW / cols.length;
    const cellH = Math.max(2, plotH / bins.length + 0.5);

    // 1. Heatmap Density Columns
    for (let c = 0; c < cols.length; c++) {
      const col = cols[c];
      const x = c * colW;
      for (let b = 0; b < bins.length; b++) {
        const val = col.cells[b];
        if (val <= 0.03) continue;
        const y = priceToY(bins[b]) - cellH / 2;
        ctx.fillStyle = liqHeatColor(val);
        ctx.fillRect(x, y, colW + 0.6, cellH);
      }
    }

    // 2. Price Grid & Right Price Axis
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.35)';
    ctx.lineWidth = 1;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#94A3B8';
    for (let i = 0; i <= 5; i++) {
      const p = minP + (i / 5) * pSpan;
      const y = Math.round(priceToY(p)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.fillText(formatDynamicPrice(p), plotW + 6, y + 3);
    }

    // 3. Candlesticks Overlaid Cleanly
    for (let c = 0; c < cols.length; c++) {
      const k = cols[c];
      const cx = (c + 0.5) * colW;
      const yH = priceToY(k.high);
      const yL = priceToY(k.low);
      const yO = priceToY(k.open);
      const yC = priceToY(k.close);
      const bullish = k.close >= k.open;
      ctx.strokeStyle = bullish ? '#10B981' : '#F43F5E';
      ctx.fillStyle = bullish ? '#10B981' : '#F43F5E';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, yH);
      ctx.lineTo(cx, yL);
      ctx.stroke();

      const bodyW = Math.max(1.5, colW * 0.62);
      const top = Math.min(yO, yC);
      const bh = Math.max(1.5, Math.abs(yC - yO));
      ctx.fillRect(cx - bodyW / 2, top, bodyW, bh);
    }

    // 4. Current Price Line
    if (liqAnalysis.livePrice > 0) {
      const ly = priceToY(liqAnalysis.livePrice);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#38BDF8';
      ctx.beginPath();
      ctx.moveTo(0, ly);
      ctx.lineTo(plotW, ly);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#38BDF8';
      ctx.fillRect(plotW + 2, ly - 8, axisW - 4, 16);
      ctx.fillStyle = '#04121F';
      ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(formatDynamicPrice(liqAnalysis.livePrice), plotW + 5, ly + 3);
    }

    // Hover highlight column
    if (hoverColIdx !== null && cols[hoverColIdx]) {
      const hx = (hoverColIdx + 0.5) * colW;
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, padTop);
      ctx.lineTo(hx, padTop + plotH);
      ctx.stroke();
    }

    // Time ticks
    ctx.fillStyle = '#64748B';
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (let i = 0; i < 4; i++) {
      const idx = Math.min(cols.length - 1, Math.floor((i / 3.2) * cols.length));
      ctx.fillText(fmtTimeShort(cols[idx].time), idx * colW + 4, H - 6);
    }
  }, [liqAnalysis, wrapWidth, sectionMode, hoverColIdx]);

  // Draw Price-Axis Liquidation Map Bar Histogram (Right Side)
  useEffect(() => {
    if (sectionMode !== 'full') return;
    const canvas = liqMapCanvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const containerW = canvas.parentElement?.clientWidth || Math.max(240, Math.floor(wrapWidth * 0.3));
    const W = Math.max(220, Math.floor(containerW));
    const H = 340;
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#070B12';
    ctx.fillRect(0, 0, W, H);

    const padTop = 12;
    const padBottom = 22;
    const plotH = H - padTop - padBottom;
    const minP = liqAnalysis.minPrice;
    const maxP = liqAnalysis.maxPrice;
    const pSpan = Math.max(1e-9, maxP - minP);
    const priceToY = (p: number) => padTop + ((maxP - p) / pSpan) * plotH;

    const axisW = 66;
    const barZoneW = Math.max(100, W - axisW - 8);

    // Horizontal Long/Short Unswept Liquidation Pool Bars
    const barH = Math.max(3, Math.min(8, plotH / 44));
    for (const c of liqAnalysis.clusters) {
      const y = priceToY(c.price);
      const barW = Math.max(3, c.intensity * barZoneW);
      if (c.shortLiqUsd >= c.longLiqUsd) {
        ctx.fillStyle =
          c.dominantTier === '100x'
            ? '#FB7185'
            : c.dominantTier === '50x'
            ? '#F59E0B'
            : '#FBBF24';
      } else {
        ctx.fillStyle =
          c.dominantTier === '100x'
            ? '#34D399'
            : c.dominantTier === '50x'
            ? '#06B6D4'
            : '#38BDF8';
      }
      ctx.fillRect(axisW, y - barH / 2, barW, barH);
    }

    // Price Labels on Left of Bar Histogram
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#94A3B8';
    for (let i = 0; i <= 5; i++) {
      const p = minP + (i / 5) * pSpan;
      const y = priceToY(p);
      ctx.fillText(formatDynamicPrice(p), 4, y + 3);
    }

    // Live Price Divider Line
    if (liqAnalysis.livePrice > 0) {
      const ly = priceToY(liqAnalysis.livePrice);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#38BDF8';
      ctx.beginPath();
      ctx.moveTo(0, ly);
      ctx.lineTo(W, ly);
      ctx.stroke();
      ctx.restore();
    }

    ctx.fillStyle = '#94A3B8';
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText('Unswept Pool Intensity ($)', axisW, H - 6);
  }, [liqAnalysis, wrapWidth, sectionMode]);

  // Draw OI History Mini Canvas
  useEffect(() => {
    if (sectionMode !== 'full') return;
    const canvas = oiCanvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const W = Math.max(240, canvas.parentElement?.clientWidth || 300);
    const H = 140;
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#070B12';
    ctx.fillRect(0, 0, W, H);

    const pts = overview?.oiHistory || [];
    if (pts.length < 2) {
      ctx.fillStyle = '#64748B';
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText('No OI history points', 10, 70);
      return;
    }

    const vals = pts.map((p) => p.openInterestUsd);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = Math.max(1, maxV - minV);
    const stepW = (W - 16) / pts.length;

    pts.forEach((p, i) => {
      const norm = (p.openInterestUsd - minV) / span;
      const barH = 12 + norm * (H - 32);
      ctx.fillStyle = 'rgba(14, 165, 233, 0.25)';
      ctx.fillRect(8 + i * stepW, H - 14 - barH, Math.max(2, stepW - 2), barH);
    });

    ctx.strokeStyle = '#38BDF8';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const norm = (p.openInterestUsd - minV) / span;
      const x = 8 + (i + 0.5) * stepW;
      const y = H - 14 - (12 + norm * (H - 32));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = '#94A3B8';
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`Low ${fmtUsd(minV)} · High ${fmtUsd(maxV)}`, 8, 12);
  }, [overview?.oiHistory, wrapWidth, sectionMode]);

  // Draw Long / Short Ratio Mini Canvas
  useEffect(() => {
    if (sectionMode !== 'full') return;
    const canvas = lsCanvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const W = Math.max(240, canvas.parentElement?.clientWidth || 300);
    const H = 140;
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#070B12';
    ctx.fillRect(0, 0, W, H);

    const topPts = overview?.topTraderLs || [];
    const globPts = overview?.globalAccountLs || [];
    const bybPts = overview?.bybitLs || [];
    const allRatios = [...topPts, ...globPts, ...bybPts].map((p) => p.longShortRatio);
    if (allRatios.length < 2) {
      ctx.fillStyle = '#64748B';
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText('No L/S ratio feed', 10, 70);
      return;
    }

    const minR = Math.min(0.85, ...allRatios);
    const maxR = Math.max(1.15, ...allRatios);
    const span = Math.max(0.1, maxR - minR);
    const yOf = (r: number) => H - 14 - ((r - minR) / span) * (H - 32);

    // 1.0 Neutral Baseline
    const y1 = yOf(1.0);
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.beginPath();
    ctx.moveTo(8, y1);
    ctx.lineTo(W - 8, y1);
    ctx.stroke();
    ctx.restore();

    const drawSeries = (pts: CoinglassLongShortPoint[], color: string) => {
      if (pts.length < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      pts.forEach((p, i) => {
        const x = 8 + (i / (pts.length - 1)) * (W - 16);
        const y = yOf(p.longShortRatio);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };

    drawSeries(topPts, '#10B981');
    drawSeries(globPts, '#F59E0B');
    drawSeries(bybPts, '#38BDF8');
  }, [overview?.topTraderLs, overview?.globalAccountLs, overview?.bybitLs, wrapWidth, sectionMode]);

  // Draw Taker Buy/Sell Ratio Canvas
  useEffect(() => {
    if (sectionMode !== 'full') return;
    const canvas = takerCanvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const W = Math.max(240, canvas.parentElement?.clientWidth || 300);
    const H = 140;
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#070B12';
    ctx.fillRect(0, 0, W, H);

    const pts = overview?.takerSeries || [];
    if (pts.length < 2) {
      ctx.fillStyle = '#64748B';
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText('No Taker flow series', 10, 70);
      return;
    }

    const minR = Math.min(0.75, ...pts.map((p) => p.buySellRatio));
    const maxR = Math.max(1.25, ...pts.map((p) => p.buySellRatio));
    const span = Math.max(0.2, maxR - minR);
    const yOf = (r: number) => H - 14 - ((r - minR) / span) * (H - 32);
    const y1 = yOf(1.0);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.beginPath();
    ctx.moveTo(8, y1);
    ctx.lineTo(W - 8, y1);
    ctx.stroke();

    const stepW = (W - 16) / pts.length;
    pts.forEach((p, i) => {
      const x = 8 + i * stepW + 1;
      const w = Math.max(2, stepW - 2);
      const y = yOf(p.buySellRatio);
      ctx.fillStyle = p.buySellRatio >= 1 ? 'rgba(16, 185, 129, 0.65)' : 'rgba(244, 63, 94, 0.65)';
      ctx.fillRect(x, Math.min(y, y1), w, Math.max(2, Math.abs(y1 - y)));
    });
  }, [overview?.takerSeries, wrapWidth, sectionMode]);

  const filteredScreener = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const list = screenerRows.filter(
      (r) => !q || r.symbol.toLowerCase().includes(q) || r.pair.toLowerCase().includes(q)
    );
    list.sort((a, b) => {
      if (sortBy === 'oi') return b.openInterestUsd - a.openInterestUsd;
      if (sortBy === 'high_funding') return (b.avgFundingPct ?? -99) - (a.avgFundingPct ?? -99);
      if (sortBy === 'low_funding') return (a.avgFundingPct ?? 99) - (b.avgFundingPct ?? 99);
      if (sortBy === 'arb_spread') return (b.fundingSpreadAprPct ?? -1) - (a.fundingSpreadAprPct ?? -1);
      return b.volume24hUsd - a.volume24hUsd;
    });
    return list;
  }, [screenerRows, searchTerm, sortBy]);

  const latestTaker = overview?.takerSeries?.at(-1) || null;
  const latestGlobalLs = overview?.globalAccountLs?.at(-1) || null;
  const latestBybitLs = overview?.bybitLs?.at(-1) || null;

  return (
    <div className="space-y-4">
      {errorMsg && (
        <div className="bg-rose-950/25 border border-rose-500/40 rounded-xl px-3 py-2 text-xs font-mono text-rose-300">
          {errorMsg}
        </div>
      )}

      {sectionMode === 'full' && (
        <>
          {/* Top Multi-Venue Institutional Metrics Strip */}
          <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 grid grid-cols-2 lg:grid-cols-5 gap-3 font-mono tabular-nums">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">
                Mark &amp; Basis ({cleanSymbol})
              </div>
              <div className="text-sm font-bold text-white mt-0.5">
                {overview?.livePrice ? `$${formatDynamicPrice(overview.livePrice)}` : loadingOverview ? 'Syncing...' : '--'}
              </div>
              <div className="text-[11px] text-slate-400">
                Basis {overview?.basisPct !== null && overview?.basisPct !== undefined ? `${overview.basisPct >= 0 ? '+' : ''}${overview.basisPct}%` : '--'}
                {overview?.basisRegime ? ` (${overview.basisRegime})` : ''}
                {overview?.basisAnnualizedPct !== null && overview?.basisAnnualizedPct !== undefined ? ` · ${overview.basisAnnualizedPct >= 0 ? '+' : ''}${overview.basisAnnualizedPct}% APR` : ''}
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">OI-Weighted Funding</div>
              <div
                className={`text-sm font-bold mt-0.5 ${
                  (overview?.oiWeightedFundingPct ?? 0) >= 0.025
                    ? 'text-rose-400'
                    : (overview?.oiWeightedFundingPct ?? 0) <= -0.015
                    ? 'text-emerald-400'
                    : 'text-sky-300'
                }`}
              >
                {overview?.oiWeightedFundingPct !== null && overview?.oiWeightedFundingPct !== undefined
                  ? `${overview.oiWeightedFundingPct >= 0 ? '+' : ''}${overview.oiWeightedFundingPct.toFixed(4)}%`
                  : '--'}
              </div>
              <div className="text-[11px] text-slate-400 truncate">
                {overview?.fundingArb
                  ? `Arb: L ${overview.fundingArb.longVenue} / S ${overview.fundingArb.shortVenue} (${overview.fundingArb.aprPct}% APR)`
                  : `Coinbase ${overview?.coinbasePremiumPct !== null && overview?.coinbasePremiumPct !== undefined ? `${overview.coinbasePremiumPct >= 0 ? '+' : ''}${overview.coinbasePremiumPct.toFixed(3)}%` : '--'}`}
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Aggregated Open Interest</div>
              <div className="text-sm font-bold text-sky-300 mt-0.5">
                {fmtUsd(overview?.aggregatedOiUsd)}
              </div>
              <div
                className={`text-[11px] ${
                  (overview?.oiChangePct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {overview?.oiChangePct !== null && overview?.oiChangePct !== undefined
                  ? `${overview.oiChangePct >= 0 ? '+' : ''}${overview.oiChangePct}% (${safePeriod} window)`
                  : 'Binance + Bybit + OKX + Gate'}
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Liq Magnet &amp; Pools</div>
              <div
                className={`text-sm font-bold mt-0.5 ${
                  liqAnalysis.magnetBias === 'SHORT_SQUEEZE_MAGNET'
                    ? 'text-emerald-400'
                    : liqAnalysis.magnetBias === 'LONG_FLUSH_MAGNET'
                    ? 'text-rose-400'
                    : 'text-slate-200'
                }`}
              >
                {liqAnalysis.magnetBias === 'SHORT_SQUEEZE_MAGNET'
                  ? 'Short Squeeze Magnet'
                  : liqAnalysis.magnetBias === 'LONG_FLUSH_MAGNET'
                  ? 'Long Flush Magnet'
                  : 'Balanced Liquidity'}
              </div>
              <div className="text-[11px] text-slate-400">
                Shorts {fmtUsd(liqAnalysis.totalShortLiqUsd)} · Longs {fmtUsd(liqAnalysis.totalLongLiqUsd)}
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Liquidation Max Pain</div>
              <div className="text-[11px] font-bold text-amber-300 mt-0.5">
                Short MP: {liqAnalysis.shortMaxPainPrice ? `$${formatDynamicPrice(liqAnalysis.shortMaxPainPrice)} (${fmtUsd(liqAnalysis.shortMaxPainUsd)})` : '--'}
              </div>
              <div className="text-[11px] font-bold text-cyan-300">
                Long MP: {liqAnalysis.longMaxPainPrice ? `$${formatDynamicPrice(liqAnalysis.longMaxPainPrice)} (${fmtUsd(liqAnalysis.longMaxPainUsd)})` : '--'}
              </div>
            </div>
          </div>

          {/* CoinGlass Pro Flagship: 2D Liquidation Heatmap + Price-Axis Liquidation Map */}
          <div ref={liqWrapRef} className="bg-[#070B12] border border-slate-800 rounded-xl overflow-hidden">
            <div className="px-3 py-2 border-b border-slate-800 bg-[#0B101B] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-white">
                <Flame className="w-3.5 h-3.5 text-amber-400" />
                <span>CoinGlass Pro 2D Liquidation Heatmap &amp; Unswept Liquidation Map</span>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[10px] font-mono text-slate-400 mr-1">Leverage Tiers:</span>
                {ALL_TIERS.map((tier) => {
                  const on = enabledTiers.includes(tier);
                  return (
                    <button
                      key={tier}
                      type="button"
                      onClick={() => handleToggleTier(tier)}
                      className={`px-2 py-0.5 rounded border text-[11px] font-mono font-bold cursor-pointer whitespace-nowrap shrink-0 ${
                        on
                          ? 'bg-amber-500/20 border-amber-400/60 text-amber-200'
                          : 'bg-[#080C12] border-slate-800 text-slate-500'
                      }`}
                    >
                      {tier}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
              <div className="lg:col-span-8 relative">
                <canvas
                  ref={liqCanvasRef}
                  onMouseMove={(e) => {
                    const c = liqCanvasRef.current;
                    if (!c || !liqAnalysis.columns.length) return;
                    const rect = c.getBoundingClientRect();
                    const plotW = Math.max(160, rect.width - 70);
                    const x = e.clientX - rect.left;
                    if (x < 0 || x > plotW) {
                      setHoverColIdx(null);
                      return;
                    }
                    const idx = Math.min(
                      liqAnalysis.columns.length - 1,
                      Math.max(0, Math.floor((x / plotW) * liqAnalysis.columns.length))
                    );
                    setHoverColIdx(idx);
                  }}
                  onMouseLeave={() => setHoverColIdx(null)}
                  className="block w-full"
                />
                {hoverColIdx !== null && liqAnalysis.columns[hoverColIdx] && (
                  <div className="pointer-events-none absolute top-2 left-2 bg-[#0B101B]/95 border border-slate-700 rounded-md px-2 py-1 text-[10px] font-mono text-slate-200">
                    {fmtTimeShort(liqAnalysis.columns[hoverColIdx].time)} · O:{formatDynamicPrice(liqAnalysis.columns[hoverColIdx].open)} H:{formatDynamicPrice(liqAnalysis.columns[hoverColIdx].high)} L:{formatDynamicPrice(liqAnalysis.columns[hoverColIdx].low)} C:{formatDynamicPrice(liqAnalysis.columns[hoverColIdx].close)}
                  </div>
                )}
              </div>
              <div className="lg:col-span-4">
                <canvas ref={liqMapCanvasRef} className="block w-full" />
              </div>
            </div>

            <div className="px-3 py-2 border-t border-slate-800 bg-[#0B101B] flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
              <div className="flex items-center gap-4 flex-wrap">
                <span>100x Pools: <strong className="text-white">{fmtUsd(liqAnalysis.tierBreakdown['100x'])}</strong></span>
                <span>50x Pools: <strong className="text-white">{fmtUsd(liqAnalysis.tierBreakdown['50x'])}</strong></span>
                <span>25x Pools: <strong className="text-white">{fmtUsd(liqAnalysis.tierBreakdown['25x'])}</strong></span>
                <span>10x Pools: <strong className="text-white">{fmtUsd(liqAnalysis.tierBreakdown['10x'])}</strong></span>
              </div>
              <span>Swept pools clear dynamically as candles cross liquidation levels</span>
            </div>
          </div>

          {/* Exchange Comparison + Real OKX Forced Liquidations Feed */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 bg-[#0F1622] border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between">
                <span className="text-xs font-bold text-white flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-sky-400" />
                  Exchange OI &amp; Funding Rate Breakdown ({cleanSymbol})
                </span>
                <span className="text-[10px] font-mono text-slate-400">Live 8h Funding · Annualized APR</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="text-slate-400 border-b border-slate-800 bg-[#0B101B] text-[10px] uppercase">
                      <th className="py-2 px-3 text-left">Exchange</th>
                      <th className="py-2 px-3 text-right">Open Interest</th>
                      <th className="py-2 px-3 text-right">Funding Rate</th>
                      <th className="py-2 px-3 text-right">APR %</th>
                      <th className="py-2 px-3 text-right">Mark Price</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {(overview?.exchanges || []).map((ex) => (
                      <tr key={ex.exchange}>
                        <td className="py-2 px-3 font-bold text-white">{ex.exchange}</td>
                        <td className="py-2 px-3 text-right text-slate-200">{fmtUsd(ex.openInterestUsd)}</td>
                        <td className={`py-2 px-3 text-right ${fundingCellClass(ex.fundingRatePct)}`}>
                          {ex.fundingRatePct !== null ? `${ex.fundingRatePct >= 0 ? '+' : ''}${ex.fundingRatePct.toFixed(4)}%` : '--'}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-300">
                          {ex.annualizedAprPct !== null ? `${ex.annualizedAprPct >= 0 ? '+' : ''}${ex.annualizedAprPct.toFixed(2)}%` : '--'}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-300">
                          {ex.markPrice ? `$${formatDynamicPrice(ex.markPrice)}` : '--'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="lg:col-span-5 bg-[#0F1622] border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between">
                <span className="text-xs font-bold text-white flex items-center gap-1.5">
                  <Zap className="w-3.5 h-3.5 text-rose-400" />
                  Live Forced Liquidations Tape (OKX Swaps)
                </span>
                <span className="text-[10px] font-mono text-slate-400">
                  {overview?.forceLiquidations?.length || 0} recent fills
                </span>
              </div>
              <div className="p-2 max-h-[190px] overflow-y-auto space-y-1 font-mono tabular-nums text-[11px]">
                {overview?.forceLiquidations?.length ? (
                  overview.forceLiquidations.map((liq) => (
                    <div
                      key={liq.id}
                      className="bg-[#080C12] border border-slate-800/80 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={liq.side === 'LONG' ? 'text-rose-400 font-bold' : 'text-emerald-400 font-bold'}>
                          {liq.side} LIQ
                        </span>
                        <span className="text-slate-300 truncate">${formatDynamicPrice(liq.price)}</span>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="text-white font-bold">{fmtUsd(liq.usdValue)}</span>
                        <span className="text-slate-500 ml-2 text-[10px]">{fmtTimeShort(liq.time)}</span>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="py-8 text-center text-slate-500 text-xs">
                    No recent OKX swap liquidations reported for {cleanSymbol}.
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 3-Column Institutional Derivatives Series: OI History | L/S Ratios | Taker Flow */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-[#0F1622] border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-xs">
                <span className="font-bold text-white">Open Interest History</span>
                <span className="font-mono text-sky-300">{fmtUsd(overview?.aggregatedOiUsd)}</span>
              </div>
              <div className="p-2">
                <canvas ref={oiCanvasRef} className="block w-full" />
              </div>
            </div>

            <div className="bg-[#0F1622] border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-xs gap-1">
                <span className="font-bold text-white truncate">Long / Short Ratio</span>
                <span className="font-mono text-[10px] text-slate-300 shrink-0">
                  <span className="text-emerald-400">Top {latestTopLsRatio?.toFixed(2) ?? '--'}</span> ·{' '}
                  <span className="text-amber-300">Glb {latestGlobalLs?.longShortRatio.toFixed(2) ?? '--'}</span> ·{' '}
                  <span className="text-sky-300">Byb {latestBybitLs?.longShortRatio.toFixed(2) ?? '--'}</span>
                </span>
              </div>
              <div className="p-2">
                <canvas ref={lsCanvasRef} className="block w-full" />
              </div>
            </div>

            <div className="bg-[#0F1622] border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-xs">
                <span className="font-bold text-white">Taker Buy / Sell Ratio</span>
                <span
                  className={`font-mono font-bold ${
                    (latestTaker?.buySellRatio ?? 1) >= 1 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {latestTaker ? latestTaker.buySellRatio.toFixed(3) : '--'}
                </span>
              </div>
              <div className="p-2">
                <canvas ref={takerCanvasRef} className="block w-full" />
              </div>
            </div>
          </div>
        </>
      )}

      {/* CoinGlass Pro Multi-Exchange Funding Rate Heatmap & Arbitrage Screener (Top 24 Futures) */}
      <div className="bg-[#0F1622] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-3 py-2.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-bold text-white">
              CoinGlass Pro Multi-Exchange Funding Rate Heatmap &amp; OI Screener (Top 24 Futures)
            </h3>
            <p className="text-[10px] text-slate-400">
              Click any pair row to inspect its live Bookmap Depth &amp; 2D Liquidation Heatmap
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Filter pair..."
                className="bg-[#080C12] border border-slate-700 rounded-lg pl-7 pr-2.5 py-1 text-xs font-mono text-white outline-none w-32 sm:w-40"
              />
            </div>

            <div className="flex items-center gap-1 flex-wrap">
              {[
                { key: 'volume' as ScreenerSortKey, label: 'Vol' },
                { key: 'oi' as ScreenerSortKey, label: 'OI' },
                { key: 'high_funding' as ScreenerSortKey, label: 'High Fund' },
                { key: 'low_funding' as ScreenerSortKey, label: 'Neg Fund' },
                { key: 'arb_spread' as ScreenerSortKey, label: 'Arb APR' }
              ].map((s) => (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => setSortBy(s.key)}
                  className={`px-2 py-1 rounded-md border text-[10px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
                    sortBy === s.key
                      ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                      : 'bg-[#080C12] border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  <ArrowUpDown className="w-2.5 h-2.5" />
                  <span>{s.label}</span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => void loadData()}
                className="px-2 py-1 rounded-md border border-slate-700 bg-[#080C12] text-slate-300 hover:text-white text-[10px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3 h-3 ${loadingScreener ? 'animate-spin' : ''}`} />
                <span>Sync</span>
              </button>
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-[11px] font-mono tabular-nums">
            <thead>
              <tr className="bg-[#0B101B] border-b border-slate-800 text-slate-400 text-[10px] uppercase">
                <th className="py-2 px-3 text-left">Pair</th>
                <th className="py-2 px-2 text-right">Price</th>
                <th className="py-2 px-2 text-right">24h %</th>
                <th className="py-2 px-2 text-right">24h Vol</th>
                <th className="py-2 px-2 text-right">Est OI</th>
                <th className="py-2 px-2 text-right">Binance</th>
                <th className="py-2 px-2 text-right">Bybit</th>
                <th className="py-2 px-2 text-right">OKX</th>
                <th className="py-2 px-2 text-right">Arb APR</th>
                <th className="py-2 px-3 text-right">Top L/S</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {filteredScreener.map((row) => {
                const isSelected = row.symbol === cleanSymbol;
                return (
                  <tr
                    key={row.symbol}
                    onClick={() => onSelectSymbol?.(row.symbol)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-sky-500/15' : 'hover:bg-slate-800/40'
                    }`}
                  >
                    <td className="py-2 px-3 font-bold text-white whitespace-nowrap">{row.pair}</td>
                    <td className="py-2 px-2 text-right text-slate-200">
                      ${formatDynamicPrice(row.price)}
                    </td>
                    <td
                      className={`py-2 px-2 text-right font-semibold ${
                        row.change24hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      <span className="inline-flex items-center gap-0.5">
                        {row.change24hPct >= 0 ? (
                          <TrendingUp className="w-3 h-3" />
                        ) : (
                          <TrendingDown className="w-3 h-3" />
                        )}
                        {row.change24hPct >= 0 ? '+' : ''}
                        {row.change24hPct.toFixed(2)}%
                      </span>
                    </td>
                    <td className="py-2 px-2 text-right text-slate-300">{fmtUsd(row.volume24hUsd)}</td>
                    <td className="py-2 px-2 text-right text-slate-300">
                      {fmtUsd(row.openInterestUsd)}
                    </td>
                    <td className={`py-2 px-2 text-right ${fundingCellClass(row.binanceFundingPct)}`}>
                      {row.binanceFundingPct !== null ? `${row.binanceFundingPct.toFixed(4)}%` : '--'}
                    </td>
                    <td className={`py-2 px-2 text-right ${fundingCellClass(row.bybitFundingPct)}`}>
                      {row.bybitFundingPct !== null ? `${row.bybitFundingPct.toFixed(4)}%` : '--'}
                    </td>
                    <td className={`py-2 px-2 text-right ${fundingCellClass(row.okxFundingPct)}`}>
                      {row.okxFundingPct !== null ? `${row.okxFundingPct.toFixed(4)}%` : '--'}
                    </td>
                    <td className="py-2 px-2 text-right text-sky-300 font-semibold">
                      {row.fundingSpreadAprPct !== null ? `${row.fundingSpreadAprPct.toFixed(1)}%` : '--'}
                    </td>
                    <td className="py-2 px-3 text-right text-slate-200">
                      {row.topLongShortRatio !== null ? row.topLongShortRatio.toFixed(2) : '--'}
                    </td>
                  </tr>
                );
              })}
              {filteredScreener.length === 0 && (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-500">
                    {loadingScreener ? 'Fetching live Binance, Bybit, OKX & Gate futures screener...' : 'No matching pairs'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
