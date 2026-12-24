import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  createChart,
  AreaSeries,
  ColorType,
  LineStyle,
  IChartApi,
  ISeriesApi,
  UTCTimestamp
} from 'lightweight-charts';
import {
  PieChart,
  ArrowUpRight,
  AlertTriangle,
  Lock,
  Clock,
  Radio,
  RotateCcw,
  TrendingUp,
  ShieldCheck,
  ShieldAlert,
  Sparkles,
  Globe2,
  BarChart3,
  Filter,
  X
} from 'lucide-react';
import { ScreenType } from '../types';
import {
  useSignalSync,
  formatElapsedPeriod,
  formatDynamicPrice,
  computeLevelRoiPct,
  SyncedSignalItem
} from '../context/SignalSyncContext';
import { SlPostMortemDrawer } from './SlPostMortemDrawer';
import { classifyTradeOutcome } from '../utils/tradeOutcome';

interface PortfolioProps {
  setCurrentScreen: (screen: ScreenType) => void;
  focusedSignalId?: string | null;
  onConsumeFocusedSignal?: () => void;
}

const STORAGE_AUTO_BE_KEY = 'acsb_auto_breakeven_v1';

function formatExecutionDateTime(ms: number | undefined, fallbackLabel = 'Pending Entry'): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return fallbackLabel;
  const d = new Date(ms);
  const datePart = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  }).format(d);
  const timePart = new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  }).format(d);
  return `${datePart} • ${timePart}`;
}

function getTradingSession(ms: number): 'Asia' | 'London' | 'New York' {
  const hourUtc = new Date(ms).getUTCHours();
  if (hourUtc >= 0 && hourUtc < 8) return 'Asia';
  if (hourUtc >= 8 && hourUtc < 16) return 'London';
  return 'New York';
}

function computeProgressBarPct(
  direction: 'LONG' | 'SHORT',
  sl: number,
  ep: number,
  tp1: number,
  tp2: number,
  currentPrice: number
): number {
  if (!currentPrice || !ep || !sl || !tp1 || !tp2) return 25;
  // Piecewise segments mapped to visual anchor positions:
  // SL = 0%, EP = 25%, TP1 = 62.5%, TP2 = 100%
  if (direction === 'LONG') {
    if (currentPrice <= sl) return 0;
    if (currentPrice <= ep) {
      const span = Math.max(1e-9, ep - sl);
      return ((currentPrice - sl) / span) * 25;
    }
    if (currentPrice <= tp1) {
      const span = Math.max(1e-9, tp1 - ep);
      return 25 + ((currentPrice - ep) / span) * 37.5;
    }
    if (currentPrice <= tp2) {
      const span = Math.max(1e-9, tp2 - tp1);
      return 62.5 + ((currentPrice - tp1) / span) * 37.5;
    }
    return 100;
  } else {
    if (currentPrice >= sl) return 0;
    if (currentPrice >= ep) {
      const span = Math.max(1e-9, sl - ep);
      return ((sl - currentPrice) / span) * 25;
    }
    if (currentPrice >= tp1) {
      const span = Math.max(1e-9, ep - tp1);
      return 25 + ((ep - currentPrice) / span) * 37.5;
    }
    if (currentPrice >= tp2) {
      const span = Math.max(1e-9, tp1 - tp2);
      return 62.5 + ((tp1 - currentPrice) / span) * 37.5;
    }
    return 100;
  }
}

export const PortfolioScreen: React.FC<PortfolioProps> = ({
  setCurrentScreen,
  focusedSignalId,
  onConsumeFocusedSignal
}) => {
  const {
    syncedSignals,
    closedSignals,
    allPortfolioSignals: ctxAllPortfolioSignals,
    roi10Signals,
    breakevenSignals,
    pendingSignals,
    allTpHitSignals,
    allSlHitSignals,
    todayDateKey,
    todayAllSignals,
    todayWin10Signals,
    todayLossSignals,
    todayPendingSignals,
    todayBreakevenSignals,
    todayProfit10Signals,
    todayLoss10Signals,
    portfolioFilter,
    setPortfolioFilter,
    isSyncingGitHub,
    gitHubSyncError,
    isConnected,
    isWebSocketActive,
    pollError,
    getLivePrice,
    getPriceData,
    refetchNow,
    resetSyncedSignals
  } = useSignalSync();

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [autoBreakEven, setAutoBreakEven] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_AUTO_BE_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [savingBreakEven, setSavingBreakEven] = useState<boolean>(false);
  const [breakdownTab, setBreakdownTab] = useState<'session' | 'pair'>('session');
  const [postMortemSignal, setPostMortemSignal] = useState<SyncedSignalItem | null>(null);
  const [highlightedTradeId, setHighlightedTradeId] = useState<string | null>(null);
  const [deepLinkTrade, setDeepLinkTrade] = useState<SyncedSignalItem | null>(null);

  useEffect(() => {
    if (!focusedSignalId) return;
    const match =
      closedSignals.find(s => s.id === focusedSignalId) ||
      syncedSignals.find(s => s.id === focusedSignalId);
    if (!match) return;

    setPortfolioFilter('all');
    setHighlightedTradeId(match.id);
    setDeepLinkTrade(match);

    const scrollTimer = window.setTimeout(() => {
      const el = document.querySelector(`[data-signal-id="${CSS.escape(match.id)}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 150);

    const clearTimer = window.setTimeout(() => {
      setHighlightedTradeId(prev => (prev === match.id ? null : prev));
    }, 4500);

    onConsumeFocusedSignal?.();
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [focusedSignalId, closedSignals, syncedSignals, setPortfolioFilter, onConsumeFocusedSignal]);

  const equityChartRef = useRef<HTMLDivElement | null>(null);
  const equityChartApiRef = useRef<IChartApi | null>(null);
  const equitySeriesRef = useRef<ISeriesApi<'Area'> | null>(null);

  // 1-second live clock for live duration timers
  useEffect(() => {
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  // Load persisted Auto Break-Even setting from backend
  useEffect(() => {
    let mounted = true;
    fetch('/api/portfolio/settings')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (mounted && data && typeof data.autoBreakEvenEnabled === 'boolean') {
          setAutoBreakEven(data.autoBreakEvenEnabled);
          try {
            localStorage.setItem(STORAGE_AUTO_BE_KEY, String(data.autoBreakEvenEnabled));
          } catch {
            // Ignore storage errors
          }
        }
      })
      .catch(() => {
        // Keep localStorage default
      });
    return () => {
      mounted = false;
    };
  }, []);

  const handleToggleAutoBreakEven = async () => {
    const next = !autoBreakEven;
    setAutoBreakEven(next);
    setSavingBreakEven(true);
    try {
      localStorage.setItem(STORAGE_AUTO_BE_KEY, String(next));
    } catch {
      // Ignore storage error
    }
    try {
      await fetch('/api/portfolio/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoBreakEvenEnabled: next })
      });
    } catch {
      // Local setting preserved
    } finally {
      setSavingBreakEven(false);
    }
  };

  // Master union of all portfolio signals (active + closed) for Equity Curve & Session/Pair Breakdown
  const allPortfolioSignals = useMemo(() => {
    const map = new Map<string, SyncedSignalItem>();
    closedSignals.forEach((s) => map.set(s.id, s));
    syncedSignals.forEach((s) => map.set(s.id, s));
    return Array.from(map.values());
  }, [syncedSignals, closedSignals]);

  // Compute Equity Curve, Net PnL, Win Rate, Max Drawdown, Profit Factor, and Session/Pair Analytics
  const portfolioAnalytics = useMemo(() => {
    const chronological = [...allPortfolioSignals].sort(
      (a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0)
    );

    let cumulativePnl = 0;
    let peakPnl = 0;
    let maxDrawdownUsd = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    let wins = 0;
    let losses = 0;

    const curvePoints: Array<{ time: UTCTimestamp; value: number }> = [];
    let lastTsSec = 0;

    const sessionMap: Record<'Asia' | 'London' | 'New York', { wins: number; total: number; pnl: number }> = {
      Asia: { wins: 0, total: 0, pnl: 0 },
      London: { wins: 0, total: 0, pnl: 0 },
      'New York': { wins: 0, total: 0, pnl: 0 }
    };

    const pairMap = new Map<string, { pair: string; wins: number; total: number; pnl: number }>();

    chronological.forEach((sig, idx) => {
      const livePrice = getLivePrice(sig.symbol);
      const hasLive = livePrice > 0;
      const hitTpRois = sig.targets.filter((t) => t.hit).map((t) => t.hitRoiPct ?? t.expectedRoiPct);
      const maxHitTpRoi = hitTpRois.length > 0 ? Math.max(...hitTpRois) : 0;

      const outcome = classifyTradeOutcome(sig);

      // Check whether Auto Break-Even (60% of TP1) would have shielded SL before full SL hit
      const tp1Price = sig.targets[0]?.price || sig.entryPrice;
      const isLong = sig.direction === 'LONG';
      const tp1Dist = Math.abs(tp1Price - sig.entryPrice);
      const maxFavMove = isLong
        ? Math.max(0, (sig.highestPriceSinceSignal || sig.entryPrice) - sig.entryPrice)
        : Math.max(0, sig.entryPrice - (sig.lowestPriceSinceSignal || sig.entryPrice));
      const reached60PctTp1 = (tp1Dist > 0 && maxFavMove >= tp1Dist * 0.6) || sig.highestTpHit >= 1;

      const roiPct = outcome.isTenPercentWin
        ? outcome.displayRoiPct
        : outcome.isStrictLoss
        ? autoBreakEven && reached60PctTp1
          ? 0
          : outcome.displayRoiPct
        : outcome.isBreakevenSmall
        ? outcome.displayRoiPct
        : hasLive
        ? computeLevelRoiPct(sig.direction, sig.entryPrice, livePrice, sig.leverageNum)
        : outcome.displayRoiPct;

      const pnlUsd = (sig.margin * roiPct) / 100;
      cumulativePnl += pnlUsd;
      if (cumulativePnl > peakPnl) peakPnl = cumulativePnl;
      const dd = peakPnl - cumulativePnl;
      if (dd > maxDrawdownUsd) maxDrawdownUsd = dd;

      if (pnlUsd > 0) grossProfit += pnlUsd;
      else if (pnlUsd < 0) grossLoss += Math.abs(pnlUsd);

      const isDecidedWin = outcome.isTenPercentWin;
      const isDecidedLoss = outcome.isStrictLoss;
      if (isDecidedWin) wins++;
      else if (isDecidedLoss) losses++;

      const baseSec = Math.floor((sig.stoppedOutAt || sig.createdAtMs || Date.now() - (chronological.length - idx) * 3600_000) / 1000);
      const tsSec = Math.max(lastTsSec + 60, baseSec);
      lastTsSec = tsSec;
      curvePoints.push({
        time: tsSec as UTCTimestamp,
        value: Number(cumulativePnl.toFixed(2))
      });

      if (sig.createdAtMs > 0) {
        const sess = getTradingSession(sig.createdAtMs);
        sessionMap[sess].total += 1;
        if (isDecidedWin) sessionMap[sess].wins += 1;
        sessionMap[sess].pnl += pnlUsd;
      }

      const prevPair = pairMap.get(sig.pair) || { pair: sig.pair, wins: 0, total: 0, pnl: 0 };
      prevPair.total += 1;
      if (isDecidedWin) prevPair.wins += 1;
      prevPair.pnl += pnlUsd;
      pairMap.set(sig.pair, prevPair);
    });

    const decidedCount = wins + losses;
    const winRatePct = decidedCount > 0 ? (wins / decidedCount) * 100 : 0;
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 9.9 : 0;

    const sessionStats = (['Asia', 'London', 'New York'] as const).map((name) => {
      const s = sessionMap[name];
      return {
        name,
        hours: name === 'Asia' ? '00–08 UTC' : name === 'London' ? '08–16 UTC' : '16–24 UTC',
        total: s.total,
        wins: s.wins,
        winRatePct: s.total > 0 ? (s.wins / s.total) * 100 : 0,
        pnl: s.pnl
      };
    });

    const pairStats = Array.from(pairMap.values())
      .map((p) => ({
        ...p,
        winRatePct: p.total > 0 ? (p.wins / p.total) * 100 : 0
      }))
      .sort((a, b) => b.total - a.total || b.pnl - a.pnl)
      .slice(0, 6);

    return {
      cumulativePnl,
      winRatePct,
      wins,
      losses,
      maxDrawdownUsd,
      profitFactor,
      curvePoints,
      sessionStats,
      pairStats
    };
  }, [allPortfolioSignals, getLivePrice, autoBreakEven]);

  // Render Lightweight Charts Equity Curve
  useEffect(() => {
    const el = equityChartRef.current;
    if (!el || portfolioAnalytics.curvePoints.length === 0) return;

    if (equityChartApiRef.current) {
      equityChartApiRef.current.remove();
      equityChartApiRef.current = null;
      equitySeriesRef.current = null;
    }

    const isPositive = portfolioAnalytics.cumulativePnl >= 0;
    const lineColor = isPositive ? '#10B981' : '#F43F5E';

    const chart = createChart(el, {
      width: el.clientWidth || 360,
      height: 132,
      layout: {
        background: { type: ColorType.Solid, color: '#080E14' },
        textColor: '#94A3B8',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        fontSize: 9
      },
      grid: {
        vertLines: { color: '#131C28' },
        horzLines: { color: '#131C28' }
      },
      rightPriceScale: {
        borderColor: '#1E293B',
        scaleMargins: { top: 0.15, bottom: 0.12 }
      },
      timeScale: {
        borderColor: '#1E293B',
        timeVisible: true,
        secondsVisible: false
      },
      handleScale: false,
      handleScroll: false
    });

    const areaSeries = chart.addSeries(AreaSeries, {
      lineColor,
      topColor: isPositive ? 'rgba(16, 185, 129, 0.34)' : 'rgba(244, 63, 94, 0.34)',
      bottomColor: 'rgba(8, 14, 20, 0.0)',
      lineWidth: 2
    });

    areaSeries.setData(portfolioAnalytics.curvePoints);
    areaSeries.createPriceLine({
      price: 0,
      color: '#334155',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: false,
      title: ''
    });

    chart.timeScale().fitContent();
    equityChartApiRef.current = chart;
    equitySeriesRef.current = areaSeries;

    const onResize = () => {
      if (equityChartApiRef.current && equityChartRef.current) {
        equityChartApiRef.current.applyOptions({
          width: equityChartRef.current.clientWidth || 360
        });
      }
    };
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('resize', onResize);
      if (equityChartApiRef.current) {
        equityChartApiRef.current.remove();
        equityChartApiRef.current = null;
      }
      equitySeriesRef.current = null;
    };
  }, [portfolioAnalytics.curvePoints, portfolioAnalytics.cumulativePnl]);

  const isTodayFilter =
    portfolioFilter === 'today_all' ||
    portfolioFilter === 'today_tp' ||
    portfolioFilter === 'today_sl' ||
    portfolioFilter === 'today_pending' ||
    portfolioFilter === 'today_breakeven';

  const sourceSignals = useMemo(() => {
    if (portfolioFilter === 'today_all') return todayAllSignals;
    if (portfolioFilter === 'today_tp') return todayWin10Signals;
    if (portfolioFilter === 'today_sl') return todayLossSignals;
    if (portfolioFilter === 'today_pending') return todayPendingSignals;
    if (portfolioFilter === 'today_breakeven') return todayBreakevenSignals;
    if (portfolioFilter === 'tp') return roi10Signals;
    if (portfolioFilter === 'sl') return allSlHitSignals;
    if (portfolioFilter === 'breakeven') return breakevenSignals;
    if (portfolioFilter === 'pending') return pendingSignals;
    if (portfolioFilter === 'profit10') return todayProfit10Signals;
    if (portfolioFilter === 'loss10') return todayLoss10Signals;
    return ctxAllPortfolioSignals.length > 0 ? ctxAllPortfolioSignals : syncedSignals;
  }, [
    portfolioFilter,
    todayAllSignals,
    todayWin10Signals,
    todayLossSignals,
    todayPendingSignals,
    todayBreakevenSignals,
    ctxAllPortfolioSignals,
    syncedSignals,
    roi10Signals,
    breakevenSignals,
    allSlHitSignals,
    pendingSignals,
    todayProfit10Signals,
    todayLoss10Signals
  ]);

  // Compute live signals PnL, MAE/MFE, Break-Even Protection & Progress Gauge
  const computedSignals = useMemo(() => {
    return sourceSignals.map((sig) => {
      const rawLive = getLivePrice(sig.symbol);
      const hasLivePrice = rawLive > 0;
      const livePrice = rawLive;
      const priceData = getPriceData(sig.symbol);
      const isLong = sig.direction === 'LONG';

      const tp1Price = sig.targets[0]?.price || sig.entryPrice;
      const tp2Price = sig.targets[1]?.price || tp1Price;
      const tp1Dist = Math.abs(tp1Price - sig.entryPrice);
      const outcome = classifyTradeOutcome(sig);
      const anyTpHit = sig.highestTpHit >= 1 || sig.targets.some((t) => Boolean(t.hit));
      const isTradeClosed = Boolean(
        sig.stoppedOut ||
          outcome.isStrictLoss ||
          sig.isClosedHistory ||
          (sig.targets.length > 0 && sig.highestTpHit >= sig.targets.length)
      );

      // Freeze MAE/MFE immediately once SL or final TP closes the trade
      const trackedHigh = isTradeClosed
        ? sig.highestPriceSinceSignal || sig.entryPrice
        : Math.max(
            sig.highestPriceSinceSignal || sig.entryPrice,
            hasLivePrice ? livePrice : sig.entryPrice
          );
      const trackedLow = isTradeClosed
        ? sig.lowestPriceSinceSignal || sig.entryPrice
        : Math.min(
            sig.lowestPriceSinceSignal || sig.entryPrice,
            hasLivePrice ? livePrice : sig.entryPrice
          );

      // Favorable move vs TP1 (for 60% Auto Break-Even threshold)
      const maxFavDistance = isLong
        ? Math.max(0, trackedHigh - sig.entryPrice)
        : Math.max(0, sig.entryPrice - trackedLow);
      const tp1ProgressRatio = tp1Dist > 0 ? maxFavDistance / tp1Dist : 0;
      const reached60PctTp1 = tp1ProgressRatio >= 0.6 || anyTpHit;
      const isBreakEvenProtected = Boolean(
        sig.breakevenActive || anyTpHit || (autoBreakEven && reached60PctTp1 && outcome.isPending)
      );

      const rawPriceDiffPct =
        hasLivePrice && sig.entryPrice > 0
          ? isLong
            ? (livePrice - sig.entryPrice) / sig.entryPrice
            : (sig.entryPrice - livePrice) / sig.entryPrice
          : 0;

      const hitTpRois = sig.targets.filter((t) => t.hit).map((t) => t.hitRoiPct ?? t.expectedRoiPct);
      const maxHitTpRoi = hitTpRois.length > 0 ? Math.max(...hitTpRois) : 0;

      let roiPct =
        outcome.isTenPercentWin || outcome.isStrictLoss || outcome.isBreakevenSmall
          ? outcome.displayRoiPct
          : hasLivePrice
          ? rawPriceDiffPct * sig.leverageNum * 100
          : outcome.displayRoiPct;

      // Apply Auto Break-Even protection floor if active and open price pulls back past entry
      if (isBreakEvenProtected && outcome.isPending && roiPct < 0) {
        roiPct = 0;
      }

      const pnlUsd = (sig.margin * roiPct) / 100;

      // Exact MAE (Max Adverse Excursion) & MFE (Max Favorable Excursion)
      const rawMfePct =
        sig.entryPrice > 0
          ? Math.max(
              maxHitTpRoi,
              isLong
                ? ((trackedHigh - sig.entryPrice) / sig.entryPrice) * sig.leverageNum * 100
                : ((sig.entryPrice - trackedLow) / sig.entryPrice) * sig.leverageNum * 100,
              0
            )
          : 0;

      const slRoiPct = computeLevelRoiPct(sig.direction, sig.entryPrice, sig.stopLossPrice, sig.leverageNum);
      const rawMaeCandidate =
        sig.entryPrice > 0
          ? Math.min(
              0,
              isLong
                ? ((trackedLow - sig.entryPrice) / sig.entryPrice) * sig.leverageNum * 100
                : ((sig.entryPrice - trackedHigh) / sig.entryPrice) * sig.leverageNum * 100
            )
          : 0;
      // Freeze MAE at SL loss on SL hit — never let post-SL candles push MAE beyond SL (e.g., -83% on a -37% SL)
      const rawMaePct =
        sig.stoppedOut || outcome.isStrictLoss
          ? Math.max(Math.min(rawMaeCandidate, 0), Math.min(slRoiPct, sig.stoppedOutRoiPct ?? slRoiPct))
          : rawMaeCandidate;

      // Move SL display to Break-Even (Entry Price) or better trailing SL whenever TP1+ is hit
      const effectiveSl = isBreakEvenProtected
        ? isLong
          ? Math.max(sig.stopLossPrice, sig.entryPrice)
          : Math.min(sig.stopLossPrice, sig.entryPrice)
        : sig.stopLossPrice;
      const referencePrice =
        outcome.isTenPercentWin && outcome.bestTpHit && (outcome.hadRunnerStopOut || sig.isClosedHistory || !hasLivePrice)
          ? outcome.bestTpHit.price
          : outcome.isStrictLoss
          ? sig.stopLossPrice
          : outcome.isBreakevenSmall && outcome.bestTpHit
          ? outcome.bestTpHit.price
          : hasLivePrice
          ? livePrice
          : outcome.bestTpHit
          ? outcome.bestTpHit.price
          : sig.entryPrice;

      const progressPct = computeProgressBarPct(
        sig.direction,
        sig.stopLossPrice,
        sig.entryPrice,
        tp1Price,
        tp2Price,
        referencePrice
      );

      return {
        ...sig,
        outcome,
        hasLivePrice,
        livePrice,
        tickDirection: priceData?.tickDirection || 'none',
        priceSource: priceData?.source,
        roiPct,
        pnlUsd,
        maxHitTpRoi,
        mfePct: rawMfePct,
        maePct: rawMaePct,
        mfeUsd: (sig.margin * rawMfePct) / 100,
        maeUsd: (sig.margin * rawMaePct) / 100,
        tp1Price,
        tp2Price,
        effectiveSl,
        isBreakEvenProtected,
        tp1ProgressPct: Math.min(100, Math.round(tp1ProgressRatio * 100)),
        progressPct,
        positionSize: sig.margin * sig.leverageNum
      };
    });
  }, [sourceSignals, getLivePrice, getPriceData, autoBreakEven]);

  const getStatusPillConfig = (outcome: ReturnType<typeof classifyTradeOutcome>) => {
    if (outcome.isTenPercentWin) {
      return {
        label: outcome.badgeText,
        classes: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/50 font-black'
      };
    }
    if (outcome.isStrictLoss) {
      return {
        label: 'STOPPED OUT',
        classes: 'bg-rose-500/20 text-rose-300 border border-rose-500/50'
      };
    }
    if (outcome.isBreakevenSmall) {
      return {
        label: outcome.badgeText,
        classes: 'bg-amber-500/20 text-amber-300 border border-amber-500/50'
      };
    }
    return {
      label: outcome.bestTpHit ? outcome.badgeText : 'MONITORING',
      classes: 'bg-blue-500/15 text-blue-300 border border-blue-500/40'
    };
  };

  return (
    <div className="min-h-screen bg-[#080E14] text-white pb-28 px-4 pt-5 max-w-md mx-auto relative overflow-hidden font-sans">
      {/* Top Header */}
      <div className="flex items-center justify-between mb-4 z-10 relative">
        <div>
          <h1 className="text-lg font-black tracking-tight text-white flex items-center gap-2">
            <PieChart className="w-5 h-5 text-emerald-400" />
            <span>Real-Time Portfolio</span>
          </h1>
          <p className="text-[11px] text-[#94A3B8]">
            Execution Monitor • Equity Curve • SL Post-Mortem
          </p>
        </div>

        <div
          className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-xl font-bold font-mono border whitespace-nowrap shrink-0 ${
            isWebSocketActive || isConnected
              ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-400'
              : pollError
              ? 'bg-rose-500/15 border-rose-500/35 text-rose-400'
              : 'bg-amber-500/15 border-amber-500/35 text-amber-400'
          }`}
        >
          <span className="relative flex h-2 w-2">
            {(isWebSocketActive || isConnected) && (
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
            )}
            <span
              className={`relative inline-flex rounded-full h-2 w-2 ${
                isWebSocketActive || isConnected ? 'bg-emerald-400' : pollError ? 'bg-rose-400' : 'bg-amber-400'
              }`}
            />
          </span>
          <span>{isWebSocketActive ? 'LIVE WS' : isConnected ? 'LIVE REST' : pollError ? 'API ERROR' : 'SYNC'}</span>
        </div>
      </div>

      {/* Error Banners */}
      {gitHubSyncError && (
        <div className="bg-rose-500/10 border border-rose-500/30 rounded-2xl p-3 mb-3 flex items-center justify-between text-xs text-rose-300 z-10 relative">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span className="truncate">Sync error: {gitHubSyncError}</span>
          </div>
          <button
            type="button"
            onClick={() => resetSyncedSignals()}
            className="px-2.5 py-1 bg-rose-500/20 hover:bg-rose-500/30 rounded-lg font-bold text-rose-200 cursor-pointer whitespace-nowrap shrink-0 ml-2"
          >
            Retry
          </button>
        </div>
      )}

      {pollError && !isWebSocketActive && !isConnected && (
        <div className="bg-rose-500/10 border border-rose-500/30 rounded-2xl p-3 mb-3 flex items-center justify-between text-xs text-rose-300 z-10 relative">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span className="font-bold">{pollError}</span>
          </div>
          <button
            type="button"
            onClick={() => refetchNow()}
            className="px-2.5 py-1 bg-rose-500/20 hover:bg-rose-500/30 rounded-lg font-bold text-rose-200 cursor-pointer whitespace-nowrap shrink-0 ml-2"
          >
            Retry
          </button>
        </div>
      )}

      {/* PRO PORTFOLIO ANALYTICS: Equity Curve + KPI Strip */}
      <div className="bg-[#0F1821] border border-slate-800 rounded-3xl p-3.5 mb-3.5 z-10 relative shadow-xl">
        <div className="flex items-center justify-between mb-2.5">
          <div>
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#94A3B8]">
              Cumulative Equity Curve
            </div>
            <div
              className={`text-xl font-black font-mono tabular-nums tracking-tight ${
                portfolioAnalytics.cumulativePnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {portfolioAnalytics.cumulativePnl >= 0 ? '+' : '-'}$
              {Math.abs(portfolioAnalytics.cumulativePnl).toFixed(2)}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 text-right font-mono tabular-nums">
            <div className="bg-[#080E14] border border-slate-800/80 rounded-xl px-2 py-1">
              <div className="text-[9px] text-[#94A3B8]">Win Rate</div>
              <div className="text-[11px] font-black text-emerald-400">
                {portfolioAnalytics.winRatePct.toFixed(1)}%
              </div>
            </div>
            <div className="bg-[#080E14] border border-slate-800/80 rounded-xl px-2 py-1">
              <div className="text-[9px] text-[#94A3B8]">Max DD</div>
              <div className="text-[11px] font-black text-rose-400">
                -${portfolioAnalytics.maxDrawdownUsd.toFixed(0)}
              </div>
            </div>
            <div className="bg-[#080E14] border border-slate-800/80 rounded-xl px-2 py-1">
              <div className="text-[9px] text-[#94A3B8]">PF</div>
              <div className="text-[11px] font-black text-cyan-300">
                {portfolioAnalytics.profitFactor.toFixed(2)}
              </div>
            </div>
          </div>
        </div>

        {/* Area Equity Curve */}
        <div
          ref={equityChartRef}
          className="w-full h-[132px] rounded-2xl overflow-hidden border border-slate-800/80 bg-[#080E14]"
        />

        {/* Auto Break-Even Toggle (60% of TP1) */}
        <div className="mt-3 pt-3 border-t border-slate-800/80 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${
                autoBreakEven
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                  : 'bg-slate-800/70 border-slate-700 text-slate-400'
              }`}
            >
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-extrabold text-white flex items-center gap-1.5">
                <span>Auto Break-Even</span>
                <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                  60% TP1
                </span>
              </div>
              <p className="text-[10px] text-[#94A3B8] truncate">
                Moves SL to EP once price clears 60% toward TP1
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={autoBreakEven}
            disabled={savingBreakEven}
            onClick={handleToggleAutoBreakEven}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out ${
              autoBreakEven ? 'bg-emerald-500' : 'bg-slate-700'
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ease-in-out ${
                autoBreakEven ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {/* Session & Pair Win-Rate Breakdown */}
        <div className="mt-3 pt-3 border-t border-slate-800/80">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-200">
              <BarChart3 className="w-3.5 h-3.5 text-cyan-400" />
              <span>Win-Rate Breakdown</span>
            </div>
            <div className="flex items-center bg-[#080E14] border border-slate-800 rounded-xl p-0.5">
              <button
                type="button"
                onClick={() => setBreakdownTab('session')}
                className={`px-2.5 py-1 rounded-lg text-[10px] font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  breakdownTab === 'session'
                    ? 'bg-cyan-500/20 text-cyan-300'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                Sessions
              </button>
              <button
                type="button"
                onClick={() => setBreakdownTab('pair')}
                className={`px-2.5 py-1 rounded-lg text-[10px] font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  breakdownTab === 'pair'
                    ? 'bg-cyan-500/20 text-cyan-300'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                Top Pairs
              </button>
            </div>
          </div>

          {breakdownTab === 'session' ? (
            <div className="grid grid-cols-3 gap-1.5 font-mono tabular-nums">
              {portfolioAnalytics.sessionStats.map((sess) => (
                <div
                  key={sess.name}
                  className="bg-[#080E14] border border-slate-800/80 rounded-xl p-2"
                >
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="font-bold text-white flex items-center gap-1">
                      <Globe2 className="w-2.5 h-2.5 text-cyan-400" />
                      {sess.name === 'New York' ? 'NY' : sess.name}
                    </span>
                    <span className="text-[9px] text-[#94A3B8]">
                      {sess.wins}/{sess.total}
                    </span>
                  </div>
                  <div className="text-xs font-black text-emerald-400 mt-1">
                    {sess.winRatePct.toFixed(0)}% W/R
                  </div>
                  <div
                    className={`text-[9px] font-bold mt-0.5 ${
                      sess.pnl >= 0 ? 'text-emerald-300' : 'text-rose-400'
                    }`}
                  >
                    {sess.pnl >= 0 ? '+' : '-'}${Math.abs(sess.pnl).toFixed(0)}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-1.5 font-mono tabular-nums">
              {portfolioAnalytics.pairStats.map((ps) => (
                <div
                  key={ps.pair}
                  className="bg-[#080E14] border border-slate-800/80 rounded-xl p-2"
                >
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="font-bold text-white truncate">
                      {ps.pair.replace('/USDT', '')}
                    </span>
                    <span className="text-[9px] text-[#94A3B8]">
                      {ps.wins}/{ps.total}
                    </span>
                  </div>
                  <div className="text-xs font-black text-cyan-300 mt-1">
                    {ps.winRatePct.toFixed(0)}% W/R
                  </div>
                  <div
                    className={`text-[9px] font-bold mt-0.5 ${
                      ps.pnl >= 0 ? 'text-emerald-300' : 'text-rose-400'
                    }`}
                  >
                    {ps.pnl >= 0 ? '+' : '-'}${Math.abs(ps.pnl).toFixed(0)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Active Filter Pill Banner */}
      {portfolioFilter !== 'all' && (
        <div
          className={`mb-3 px-3.5 py-2.5 rounded-2xl border flex items-center justify-between gap-2 z-10 relative ${
            portfolioFilter === 'tp' || portfolioFilter === 'profit10' || portfolioFilter === 'today_tp'
              ? 'bg-emerald-500/12 border-emerald-500/40 text-emerald-200'
              : portfolioFilter === 'pending' ||
                portfolioFilter === 'breakeven' ||
                portfolioFilter === 'today_pending' ||
                portfolioFilter === 'today_breakeven'
              ? 'bg-amber-500/12 border-amber-500/40 text-amber-200'
              : portfolioFilter === 'today_all'
              ? 'bg-cyan-500/12 border-cyan-500/40 text-cyan-200'
              : 'bg-rose-500/12 border-rose-500/40 text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2 text-xs font-bold min-w-0">
            <Filter className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate font-mono tabular-nums">
              Showing:{' '}
              {portfolioFilter === 'today_all'
                ? `Today (${todayDateKey}) Total (${computedSignals.length})`
                : portfolioFilter === 'today_tp'
                ? `Today 10%+ ROI (${computedSignals.length})`
                : portfolioFilter === 'today_sl'
                ? `Today Loss Coins (${computedSignals.length})`
                : portfolioFilter === 'today_pending'
                ? `Today Pending (${computedSignals.length})`
                : portfolioFilter === 'today_breakeven'
                ? `Today BE <10% (${computedSignals.length})`
                : portfolioFilter === 'tp'
                ? `10%+ ROI / Wins (${computedSignals.length})`
                : portfolioFilter === 'sl'
                ? `SL / Losses (${computedSignals.length})`
                : portfolioFilter === 'breakeven'
                ? `Breakeven / Small <10% (${computedSignals.length})`
                : portfolioFilter === 'pending'
                ? `Pending Active Trades (${computedSignals.length})`
                : portfolioFilter === 'profit10'
                ? `Today 10%+ Profit (${computedSignals.length})`
                : `Today 10%+ Loss (${computedSignals.length})`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setPortfolioFilter('all')}
            className="min-h-[32px] px-2.5 py-1 rounded-xl bg-slate-900/80 hover:bg-slate-800 border border-slate-700 text-[11px] font-bold text-white flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
          >
            <span>{isTodayFilter ? 'Show All-Time' : 'Clear Filter'}</span>
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Filter Tabs: Scope-aware (Today when drilled down from Home, All-Time otherwise) */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 mb-3.5 z-10 relative">
        <button
          type="button"
          onClick={() => setPortfolioFilter(isTodayFilter ? 'today_all' : 'all')}
          className={`min-h-[40px] px-3 py-2 rounded-2xl text-[11px] font-bold border transition-all cursor-pointer whitespace-nowrap shrink-0 ${
            portfolioFilter === 'all' || portfolioFilter === 'today_all'
              ? 'bg-blue-600/20 border-blue-500/50 text-blue-300'
              : 'bg-[#131722] border-slate-800 text-[#94A3B8] hover:text-white'
          }`}
        >
          {isTodayFilter
            ? `Today (${todayAllSignals.length})`
            : `All (${ctxAllPortfolioSignals.length})`}
        </button>
        {!isTodayFilter && (
          <button
            type="button"
            onClick={() => setPortfolioFilter('today_all')}
            className="min-h-[40px] px-3 py-2 rounded-2xl text-[11px] font-bold border transition-all cursor-pointer whitespace-nowrap shrink-0 bg-[#131722] border-cyan-500/35 text-cyan-300 hover:bg-cyan-500/15"
          >
            Today ({todayAllSignals.length})
          </button>
        )}
        <button
          type="button"
          onClick={() => setPortfolioFilter(isTodayFilter ? 'today_tp' : 'tp')}
          className={`min-h-[40px] px-3 py-2 rounded-2xl text-[11px] font-bold border transition-all cursor-pointer whitespace-nowrap shrink-0 flex items-center justify-center gap-1 ${
            portfolioFilter === 'tp' || portfolioFilter === 'today_tp'
              ? 'bg-emerald-500/20 border-emerald-500/60 text-emerald-300'
              : 'bg-[#131722] border-slate-800 text-[#94A3B8] hover:text-emerald-300'
          }`}
        >
          <TrendingUp className="w-3 h-3 shrink-0" />
          <span>+10% Net ({isTodayFilter ? todayWin10Signals.length : roi10Signals.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setPortfolioFilter(isTodayFilter ? 'today_sl' : 'sl')}
          className={`min-h-[40px] px-3 py-2 rounded-2xl text-[11px] font-bold border transition-all cursor-pointer whitespace-nowrap shrink-0 flex items-center justify-center gap-1 ${
            portfolioFilter === 'sl' || portfolioFilter === 'today_sl'
              ? 'bg-rose-500/20 border-rose-500/60 text-rose-300'
              : 'bg-[#131722] border-slate-800 text-[#94A3B8] hover:text-rose-300'
          }`}
        >
          <ShieldAlert className="w-3 h-3 shrink-0" />
          <span>Loss ({isTodayFilter ? todayLossSignals.length : allSlHitSignals.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setPortfolioFilter(isTodayFilter ? 'today_breakeven' : 'breakeven')}
          className={`min-h-[40px] px-3 py-2 rounded-2xl text-[11px] font-bold border transition-all cursor-pointer whitespace-nowrap shrink-0 flex items-center justify-center gap-1 ${
            portfolioFilter === 'breakeven' || portfolioFilter === 'today_breakeven'
              ? 'bg-amber-500/20 border-amber-500/60 text-amber-300'
              : 'bg-[#131722] border-slate-800 text-[#94A3B8] hover:text-amber-300'
          }`}
        >
          <ShieldCheck className="w-3 h-3 shrink-0" />
          <span>BE &lt;10% ({isTodayFilter ? todayBreakevenSignals.length : breakevenSignals.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setPortfolioFilter(isTodayFilter ? 'today_pending' : 'pending')}
          className={`min-h-[40px] px-3 py-2 rounded-2xl text-[11px] font-bold border transition-all cursor-pointer whitespace-nowrap shrink-0 flex items-center justify-center gap-1 ${
            portfolioFilter === 'pending' || portfolioFilter === 'today_pending'
              ? 'bg-cyan-500/20 border-cyan-500/60 text-cyan-300'
              : 'bg-[#131722] border-slate-800 text-[#94A3B8] hover:text-cyan-300'
          }`}
        >
          <Clock className="w-3 h-3 shrink-0" />
          <span>Pending ({isTodayFilter ? todayPendingSignals.length : pendingSignals.length})</span>
        </button>
      </div>

      {/* Live Trade Monitor Header */}
      <div className="space-y-3.5 z-10 relative">
        <div className="flex items-center justify-between text-xs text-[#94A3B8] px-1">
          <span className="font-bold text-slate-200 flex items-center gap-1.5">
            <Radio
              className={`w-3.5 h-3.5 ${
                portfolioFilter === 'sl' || portfolioFilter === 'loss10' || portfolioFilter === 'today_sl'
                  ? 'text-rose-400'
                  : portfolioFilter === 'breakeven' || portfolioFilter === 'today_breakeven'
                  ? 'text-amber-400'
                  : portfolioFilter === 'pending' || portfolioFilter === 'today_pending'
                  ? 'text-cyan-400'
                  : 'text-emerald-400'
              }`}
            />
            <span>
              {portfolioFilter === 'today_all'
                ? `Today's Signals (${computedSignals.length})`
                : portfolioFilter === 'today_tp'
                ? `Today's 10%+ ROI (${computedSignals.length})`
                : portfolioFilter === 'today_sl'
                ? `Today's Loss Coins (${computedSignals.length})`
                : portfolioFilter === 'today_pending'
                ? `Today's Pending (${computedSignals.length})`
                : portfolioFilter === 'today_breakeven'
                ? `Today's BE <10% (${computedSignals.length})`
                : portfolioFilter === 'tp'
                ? `10%+ ROI / Wins (${computedSignals.length})`
                : portfolioFilter === 'sl'
                ? `SL / Losses (${computedSignals.length})`
                : portfolioFilter === 'breakeven'
                ? `Breakeven / Small <10% (${computedSignals.length})`
                : portfolioFilter === 'pending'
                ? `Pending Live Trades (${computedSignals.length})`
                : portfolioFilter === 'profit10'
                ? `Today 10%+ Profit (${computedSignals.length})`
                : portfolioFilter === 'loss10'
                ? `Today 10%+ Loss (${computedSignals.length})`
                : `All Portfolio Coins (${computedSignals.length})`}
            </span>
          </span>
          <button
            type="button"
            onClick={() => resetSyncedSignals()}
            disabled={isSyncingGitHub}
            className="text-[10px] text-slate-300 hover:text-white font-mono flex items-center gap-1 cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <RotateCcw className={`w-3 h-3 ${isSyncingGitHub ? 'animate-spin text-emerald-400' : ''}`} />
            <span>{isSyncingGitHub ? 'Syncing...' : 'Sync Now'}</span>
          </button>
        </div>

        {computedSignals.length === 0 ? (
          <div className="bg-[#0F1821] border border-slate-800 rounded-3xl p-6 text-center shadow-xl">
            <div className="text-sm font-bold text-white mb-1">
              {isSyncingGitHub
                ? 'Syncing Signals...'
                : portfolioFilter === 'today_all'
                ? 'No signals triggered today yet'
                : portfolioFilter === 'today_tp'
                ? 'No 10%+ ROI Coins Today Yet'
                : portfolioFilter === 'today_sl'
                ? 'No Loss Coins Today'
                : portfolioFilter === 'today_pending'
                ? 'No Pending Signals Today'
                : portfolioFilter === 'tp'
                ? 'No 10%+ ROI Winning Trades Found'
                : portfolioFilter === 'sl'
                ? 'No Stopped-Out Loss Trades Recorded'
                : portfolioFilter === 'breakeven'
                ? 'No Breakeven / Small Gain Trades'
                : portfolioFilter === 'profit10'
                ? 'No Coins Hit 10%+ Profit Today'
                : portfolioFilter === 'loss10'
                ? 'No Coins Hit 10%+ Loss Today'
                : 'No Active Signals'}
            </div>
            <p className="text-xs text-[#94A3B8] mb-4">
              {portfolioFilter !== 'all'
                ? 'Switch back to Live signals or inspect closed trades once signals execute.'
                : 'Displaying live positions directly from the signal engine.'}
            </p>
            <div className="flex items-center justify-center gap-2">
              {portfolioFilter !== 'all' ? (
                <button
                  type="button"
                  onClick={() => setPortfolioFilter('all')}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                >
                  View Live Trades
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setCurrentScreen('signals')}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                >
                  Open Signals Tab
                </button>
              )}
            </div>
          </div>
        ) : (
          computedSignals.map((sig) => {
            const isLong = sig.direction === 'LONG';
            const isProfit = sig.roiPct >= 0;
            const pill = getStatusPillConfig(sig.outcome);
            const execTimestamp = sig.entryHitAt || sig.createdAtMs;
            const isLiveInTrade = Boolean(sig.entryHit && sig.outcome.isPending);
            const durationText =
              (sig.outcome.hadRunnerStopOut || sig.outcome.isStrictLoss) && sig.stoppedOutAt
                ? formatElapsedPeriod(execTimestamp, sig.stoppedOutAt)
                : formatElapsedPeriod(execTimestamp, nowMs);

            return (
              <div
                key={sig.id}
                data-signal-id={sig.id}
                className={`border rounded-3xl p-4 transition-all shadow-xl relative overflow-hidden ${
                  highlightedTradeId === sig.id
                    ? 'border-cyan-400 ring-2 ring-cyan-400/70 shadow-cyan-500/30 bg-[#0F1821]'
                    : sig.outcome.isTenPercentWin
                    ? 'bg-emerald-950/15 border-emerald-500/45 shadow-emerald-950/20'
                    : sig.outcome.isStrictLoss
                    ? 'bg-rose-950/20 border-rose-500/45 shadow-rose-950/20'
                    : sig.outcome.isBreakevenSmall
                    ? 'bg-amber-950/15 border-amber-500/40 shadow-amber-950/20'
                    : isLiveInTrade
                    ? 'bg-[#0F1821] border-cyan-500/40 shadow-cyan-950/20'
                    : 'bg-[#0F1821] border-slate-800'
                }`}
              >
                {/* Top Row: Pair, Direction, Leverage, Status */}
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                    <span className="font-black text-sm text-white font-mono">{sig.pair}</span>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded font-black uppercase ${
                        isLong
                          ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                          : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                      }`}
                    >
                      {sig.direction} {sig.leverageNum}X
                    </span>
                    <span className="text-[10px] text-[#94A3B8] font-mono">{sig.timeframe}</span>
                    {(sig.hit10PctRoi ||
                      sig.summaryBucket === 'ROI_10_PLUS' ||
                      sig.lockedStatus === 'WIN_10_ROI' ||
                      sig.outcome.isTenPercentWin) && (
                      <>
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold font-mono whitespace-nowrap">
                          +10% NET PROFIT ✅
                        </span>
                        {(sig.slAfter10 ||
                          sig.stoppedOut ||
                          sig.slHit ||
                          sig.outcome.hadRunnerStopOut ||
                          String(sig.statusLabel || sig.status || '').toUpperCase().includes('SL HIT')) && (
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35 font-bold font-mono whitespace-nowrap">
                            SL after 10%
                          </span>
                        )}
                      </>
                    )}
                  </div>

                  <span
                    className={`text-[10px] px-2.5 py-1 rounded-xl font-black font-mono whitespace-nowrap shrink-0 ${pill.classes}`}
                  >
                    {pill.label}
                  </span>
                </div>

                {/* DYNAMIC EP HIT STATE: Pulsing LIVE IN TRADE Badge + Exact Execution Date/Time + Live Timer */}
                {isLiveInTrade && (
                  <div className="mb-2.5 bg-gradient-to-r from-cyan-500/15 via-emerald-500/10 to-transparent border border-cyan-500/35 rounded-2xl px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="relative flex h-2.5 w-2.5 shrink-0">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-cyan-400 opacity-75" />
                          <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-400 shadow-[0_0_8px_#22d3ee]" />
                        </span>
                        <span className="text-[10px] font-black tracking-wider text-cyan-300 uppercase font-mono">
                          LIVE IN TRADE
                        </span>
                        {sig.isBreakEvenProtected && (
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold font-mono">
                            BE @ EP
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] font-mono text-slate-300 mt-0.5 truncate">
                        {formatExecutionDateTime(execTimestamp)}
                      </div>
                    </div>

                    <div className="text-right shrink-0 font-mono tabular-nums">
                      <div className="text-[9px] text-[#94A3B8] uppercase">In Trade</div>
                      <div className="text-[11px] font-black text-cyan-300 flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        <span>{durationText}</span>
                      </div>
                    </div>
                  </div>
                )}

                {!isLiveInTrade && (
                  <div className="flex items-center justify-between text-[10px] font-mono mb-2.5 px-1 text-[#94A3B8]">
                    <span>
                      {formatExecutionDateTime(
                        execTimestamp || sig.outcome.bestTpHit?.hitAt || sig.stoppedOutAt,
                        (() => {
                          const sLabel = String(sig.statusLabel || sig.status || '').toUpperCase();
                          if (sLabel.includes('SL HIT') || sig.outcome.isStrictLoss || sig.stoppedOut) {
                            return 'Trade Closed (SL)';
                          }
                          if (
                            (sLabel === 'CLOSED' || sig.isClosedHistory) &&
                            (sig.summaryBucket === 'ROI_10_PLUS' || sig.hit10PctRoi || sig.outcome.isTenPercentWin)
                          ) {
                            return 'Closed (+10% Net)';
                          }
                          if (sig.summaryBucket === 'ROI_10_PLUS' || sig.hit10PctRoi || sig.outcome.isTenPercentWin) {
                            return '+10% Net Profit';
                          }
                          if (sLabel.includes('TP2') || sig.highestTpHit === 2) {
                            return 'TP2 Hit';
                          }
                          if (sLabel.includes('TP1') || sig.highestTpHit === 1) {
                            return 'TP1 Hit';
                          }
                          if (sig.outcome.isBreakevenSmall) {
                            return 'Trade Closed (BE)';
                          }
                          if (sLabel === 'CLOSED' || sig.isClosedHistory) {
                            return 'Trade Closed';
                          }
                          if (sig.highestTpHit >= 1 || sig.targets.some((t) => Boolean(t.hit))) {
                            return `Active • TP${sig.highestTpHit} Hit`;
                          }
                          if (sLabel === 'ACTIVE' || sig.entryHit || !sig.outcome.isPending) {
                            return 'Active Trade';
                          }
                          return 'Pending Entry';
                        })()
                      )}
                    </span>
                    <span className="text-slate-300 font-bold flex items-center gap-1">
                      <Clock className="w-3 h-3 text-slate-400" />
                      <span>{durationText}</span>
                    </span>
                  </div>
                )}

                {/* Live Price + ROI + MAE/MFE */}
                <div className="bg-[#080E14] border border-slate-800 p-3 rounded-2xl mb-3">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] font-bold tracking-wider text-slate-400 uppercase font-mono">
                      {sig.outcome.isTenPercentWin && sig.outcome.hadRunnerStopOut
                        ? `${sig.outcome.bestTpHit?.label || 'TP'} HIT • RUNNER SL`
                        : sig.outcome.isTenPercentWin
                        ? `${sig.outcome.bestTpHit?.label || 'TP'} HIT • TARGET WON`
                        : sig.outcome.isStrictLoss
                        ? 'STOPPED AT SL'
                        : sig.outcome.isBreakevenSmall
                        ? 'BREAKEVEN / SMALL GAIN'
                        : sig.priceSource === 'DB'
                        ? 'LAST DB PRICE'
                        : 'LIVE BINANCE FEED'}
                    </span>
                    <span className="text-[10px] text-[#94A3B8] font-mono tabular-nums">
                      EP: ${formatDynamicPrice(sig.entryPrice)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between">
                    <div
                      className={`text-xl font-black font-mono tabular-nums tracking-tight ${
                        sig.outcome.isTenPercentWin
                          ? 'text-emerald-400'
                          : sig.outcome.isStrictLoss
                          ? 'text-rose-400'
                          : sig.outcome.isBreakevenSmall
                          ? 'text-amber-300'
                          : !sig.hasLivePrice
                          ? 'text-slate-400 text-base'
                          : sig.tickDirection === 'up'
                          ? 'text-emerald-400'
                          : sig.tickDirection === 'down'
                          ? 'text-rose-400'
                          : 'text-white'
                      }`}
                    >
                      {sig.outcome.isTenPercentWin && sig.outcome.bestTpHit && (sig.outcome.hadRunnerStopOut || sig.isClosedHistory || !sig.hasLivePrice)
                        ? `$${formatDynamicPrice(sig.outcome.bestTpHit.price)}`
                        : sig.outcome.isStrictLoss
                        ? `$${formatDynamicPrice(sig.stopLossPrice)}`
                        : sig.hasLivePrice
                        ? `$${formatDynamicPrice(sig.livePrice)}`
                        : sig.outcome.bestTpHit
                        ? `$${formatDynamicPrice(sig.outcome.bestTpHit.price)}`
                        : (sig.lastKnownPrice || sig.entryPrice) > 0
                        ? `$${formatDynamicPrice(sig.lastKnownPrice || sig.entryPrice)}`
                        : 'Fetching...'}
                    </div>

                    <div className="text-right font-mono tabular-nums">
                      <div
                        className={`text-base font-black ${
                          isProfit ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {isProfit ? '+' : ''}
                        {sig.roiPct.toFixed(2)}% ROI
                      </div>
                      <div
                        className={`text-xs font-bold ${
                          isProfit ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {isProfit ? '+' : '-'}${Math.abs(sig.pnlUsd).toFixed(2)} PnL
                      </div>
                    </div>
                  </div>

                  {/* Real-Time Horizontal Price Progress Bar: SL -> EP -> TP1 -> TP2 */}
                  <div className="mt-3 pt-2.5 border-t border-slate-800/80">
                    <div className="flex items-center justify-between text-[9px] font-mono tabular-nums mb-1.5">
                      <span className={sig.isBreakEvenProtected ? 'text-emerald-300 font-bold' : 'text-rose-400'}>
                        {sig.isBreakEvenProtected ? 'BE: EP' : `SL $${formatDynamicPrice(sig.stopLossPrice)}`}
                      </span>
                      <span className="text-cyan-300 font-bold">
                        EP ${formatDynamicPrice(sig.entryPrice)}
                      </span>
                      <span className="text-emerald-300">
                        TP1 ${formatDynamicPrice(sig.tp1Price)}
                      </span>
                      <span className="text-emerald-400 font-bold">
                        TP2 ${formatDynamicPrice(sig.tp2Price)}
                      </span>
                    </div>

                    <div className="relative h-2.5 w-full rounded-full bg-slate-900 border border-slate-800 overflow-visible">
                      {/* SL -> EP Danger Zone */}
                      <div
                        className="absolute inset-y-0 left-0 rounded-l-full bg-rose-500/25"
                        style={{ width: '25%' }}
                      />
                      {/* EP -> TP2 Profit Zone */}
                      <div
                        className="absolute inset-y-0 left-[25%] rounded-r-full bg-gradient-to-r from-cyan-500/40 via-emerald-500/60 to-emerald-400/80"
                        style={{ width: `${Math.max(0, sig.progressPct - 25)}%` }}
                      />
                      {/* Anchor ticks for EP (25%), TP1 (62.5%) */}
                      <span
                        className={`absolute top-1/2 -translate-y-1/2 w-0.5 h-3.5 ${
                          sig.isBreakEvenProtected ? 'bg-emerald-300' : 'bg-cyan-400'
                        }`}
                        style={{ left: '25%' }}
                      />
                      <span
                        className="absolute top-1/2 -translate-y-1/2 w-0.5 h-3 bg-emerald-400/70"
                        style={{ left: '62.5%' }}
                      />
                      {/* Live Price Needle */}
                      <span
                        className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full border-2 border-[#080E14] shadow ${
                          sig.progressPct < 25 ? 'bg-rose-400' : 'bg-cyan-300'
                        }`}
                        style={{ left: `${Math.max(2, Math.min(98, sig.progressPct))}%` }}
                      />
                    </div>

                    {/* Per-Trade MAE / MFE Metrics */}
                    <div className="mt-2.5 flex items-center justify-between text-[10px] font-mono tabular-nums">
                      <span className="text-rose-300">
                        MAE: <span className="font-bold">{sig.maePct.toFixed(1)}%</span> (
                        {sig.maeUsd < 0 ? '-' : ''}${Math.abs(sig.maeUsd).toFixed(2)})
                      </span>
                      <span className="text-emerald-300">
                        MFE: <span className="font-bold">+{sig.mfePct.toFixed(1)}%</span> (+$
                        {sig.mfeUsd.toFixed(2)})
                      </span>
                    </div>
                  </div>
                </div>

                {/* Multi-Level Target Tracking Grid: TP1 to TP5 + SL */}
                <div className="grid grid-cols-3 gap-1.5 bg-[#080E14]/90 p-2 rounded-2xl border border-slate-800/80 mb-3 text-center font-mono tabular-nums text-[10px]">
                  {sig.targets.map((tp) => {
                    const targetRoiPct = computeLevelRoiPct(
                      sig.direction,
                      sig.entryPrice,
                      tp.price,
                      sig.leverageNum
                    );
                    return (
                      <div
                        key={tp.level}
                        className={`rounded-xl py-1.5 px-1 border ${
                          tp.hit
                            ? 'bg-emerald-500/15 border-emerald-500/40'
                            : 'bg-slate-900/40 border-slate-800/60'
                        }`}
                      >
                        <div className="text-[#94A3B8] text-[9px]">
                          {tp.label} {tp.hit ? '✅' : ''}
                        </div>
                        <div
                          className={`font-black mt-0.5 truncate ${
                            tp.hit ? 'text-emerald-400' : 'text-emerald-400/80'
                          }`}
                        >
                          ${tp.priceFormatted}
                        </div>
                        <div className={`text-[9px] font-bold ${tp.hit ? 'text-emerald-300' : 'text-slate-400'}`}>
                          +{targetRoiPct.toFixed(1)}%
                        </div>
                      </div>
                    );
                  })}

                  {(() => {
                    const slRoiPct = computeLevelRoiPct(
                      sig.direction,
                      sig.entryPrice,
                      sig.effectiveSl,
                      sig.leverageNum
                    );
                    const isRunnerStopAfterWin = sig.outcome.isTenPercentWin && sig.outcome.hadRunnerStopOut;
                    const isSlAtBreakEven =
                      sig.entryPrice > 0 &&
                      Math.abs(sig.effectiveSl - sig.entryPrice) / sig.entryPrice < 0.001;
                    return (
                      <div
                        className={`rounded-xl py-1.5 px-1 border ${
                          sig.outcome.isStrictLoss
                            ? 'bg-rose-500/20 border-rose-500/50'
                            : isRunnerStopAfterWin
                            ? 'bg-slate-900/60 border-slate-700/70'
                            : sig.isBreakEvenProtected
                            ? 'bg-emerald-500/15 border-emerald-500/40'
                            : 'bg-rose-950/15 border-rose-500/20'
                        }`}
                      >
                        <div className="text-[#94A3B8] text-[9px]">
                          {isRunnerStopAfterWin
                            ? isSlAtBreakEven
                              ? 'Break-Even • BE/SL'
                              : 'Trailing SL'
                            : sig.isBreakEvenProtected
                            ? isSlAtBreakEven
                              ? 'Break-Even'
                              : 'Trailing SL'
                            : 'Stop Loss'}{' '}
                          {sig.stoppedOut && !isRunnerStopAfterWin ? '❌' : ''}
                        </div>
                        <div
                          className={`font-black mt-0.5 truncate ${
                            isRunnerStopAfterWin
                              ? 'text-slate-300'
                              : sig.isBreakEvenProtected
                              ? 'text-emerald-300'
                              : 'text-rose-400'
                          }`}
                        >
                          ${formatDynamicPrice(sig.effectiveSl)}
                        </div>
                        <div
                          className={`text-[9px] font-bold ${
                            isRunnerStopAfterWin
                              ? 'text-slate-400'
                              : sig.isBreakEvenProtected
                              ? 'text-emerald-300'
                              : 'text-rose-400/80'
                          }`}
                        >
                          {slRoiPct.toFixed(1)}%
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {/* Post-Mortem Report CTA available on every trade card */}
                <button
                  type="button"
                  onClick={() => setPostMortemSignal(sig)}
                  className={`w-full min-h-[44px] mb-2.5 py-2.5 px-3 rounded-2xl border font-black text-xs flex items-center justify-center gap-2 cursor-pointer transition-all active:scale-[0.99] ${
                    sig.outcome.isTenPercentWin
                      ? 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/45 text-emerald-200'
                      : sig.outcome.isStrictLoss
                      ? 'bg-rose-500/15 hover:bg-rose-500/25 border-rose-500/45 text-rose-200'
                      : sig.outcome.isBreakevenSmall
                      ? 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/45 text-amber-200'
                      : 'bg-cyan-500/12 hover:bg-cyan-500/22 border-cyan-500/40 text-cyan-200'
                  }`}
                >
                  <Sparkles
                    className={`w-3.5 h-3.5 shrink-0 ${
                      sig.outcome.isTenPercentWin
                        ? 'text-emerald-300'
                        : sig.outcome.isStrictLoss
                        ? 'text-rose-300'
                        : sig.outcome.isBreakevenSmall
                        ? 'text-amber-300'
                        : 'text-cyan-300'
                    }`}
                  />
                  <span>Post-Mortem Report</span>
                </button>

                <div className="flex items-center justify-between text-[11px] text-[#94A3B8] font-mono tabular-nums">
                  <span>
                    Margin: ${sig.margin.toFixed(0)} • Size: ${sig.positionSize.toLocaleString('en-US', { maximumFractionDigits: 0 })}
                  </span>
                  <button
                    type="button"
                    onClick={() => setCurrentScreen('signals')}
                    className="text-blue-400 hover:text-blue-300 font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <span>Signal Card</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Exchange API Keys Integration Callout */}
      <div className="mt-5 bg-[#0F1821] border border-slate-800 rounded-3xl p-4 z-10 relative">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0 mt-0.5">
            <Lock className="w-4 h-4" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-xs font-extrabold text-white flex items-center gap-1.5">
              <span>Automate with Read-Only API Keys</span>
              <span className="text-[9px] bg-emerald-500/20 text-emerald-400 px-1.5 py-0.5 rounded font-bold">
                Safe
              </span>
            </div>
            <p className="text-[10px] text-[#94A3B8] mt-1 leading-relaxed">
              Connect Read-Only exchange keys for real-time balance sync without withdrawal permissions.
            </p>
            <button
              type="button"
              onClick={() => setCurrentScreen('settings')}
              className="mt-2 text-xs font-bold text-blue-400 hover:text-blue-300 flex items-center gap-1 cursor-pointer"
            >
              <span>Configure API Keys in Settings →</span>
            </button>
          </div>
        </div>
      </div>

      {/* Deep-Link Trade Detail Modal */}
      {deepLinkTrade && (() => {
        const outcome = classifyTradeOutcome(deepLinkTrade);
        const livePx = getLivePrice(deepLinkTrade.symbol);
        const isLong = deepLinkTrade.direction === 'LONG';
        const code = deepLinkTrade.signalCode || `SIG-${deepLinkTrade.id.replace(/\D/g, '').slice(-4) || '001'}`;
        return (
          <div className="fixed inset-0 z-[90] bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-4">
            <div className="w-full max-w-md bg-[#111827] border border-cyan-500/40 rounded-3xl p-5 shadow-2xl space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[10px] font-mono text-cyan-400 font-bold">
                    #{code} • {deepLinkTrade.timeframe} • {outcome.badgeText}
                  </div>
                  <h3 className="text-lg font-black text-white flex items-center gap-2 mt-0.5">
                    <span>{deepLinkTrade.pair}</span>
                    <span className={`text-[10px] px-2 py-0.5 rounded font-black ${
                      isLong ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'
                    }`}>
                      {deepLinkTrade.direction} {deepLinkTrade.leverageNum}x
                    </span>
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setDeepLinkTrade(null)}
                  className="p-2 rounded-xl bg-slate-800/80 text-slate-300 hover:text-white cursor-pointer"
                  aria-label="Close trade detail"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center font-mono">
                <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-2.5">
                  <div className="text-[10px] text-slate-400">Entry</div>
                  <div className="text-xs font-bold text-white mt-0.5">${formatDynamicPrice(deepLinkTrade.entryPrice)}</div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-2.5">
                  <div className="text-[10px] text-slate-400">Live Price</div>
                  <div className="text-xs font-bold text-cyan-300 mt-0.5">
                    {livePx > 0 ? `$${formatDynamicPrice(livePx)}` : '--'}
                  </div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-2.5">
                  <div className="text-[10px] text-slate-400">Stop Loss</div>
                  <div className="text-xs font-bold text-rose-400 mt-0.5">${deepLinkTrade.stopLossFormatted}</div>
                </div>
              </div>

              <div className="space-y-1.5 max-h-36 overflow-y-auto">
                {deepLinkTrade.targets.map(tp => (
                  <div
                    key={tp.level}
                    className={`flex items-center justify-between px-3 py-1.5 rounded-xl text-xs font-mono border ${
                      tp.hit
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                        : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                    }`}
                  >
                    <span className="font-bold">{tp.label} {tp.hit ? '✅' : ''}</span>
                    <span>${tp.priceFormatted}</span>
                    <span className="text-emerald-400">+{tp.expectedRoiPct.toFixed(1)}%</span>
                  </div>
                ))}
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setDeepLinkTrade(null)}
                  className="flex-1 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                >
                  Close
                </button>
                {deepLinkTrade.stoppedOut && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = deepLinkTrade;
                      setDeepLinkTrade(null);
                      setPostMortemSignal(target);
                    }}
                    className="flex-1 py-2.5 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-300 font-bold text-xs cursor-pointer"
                  >
                    View SL Post-Mortem
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Automated SL Post-Mortem Drawer */}
      {postMortemSignal && (
        <SlPostMortemDrawer
          signal={postMortemSignal}
          onClose={() => setPostMortemSignal(null)}
        />
      )}
    </div>
  );
};
