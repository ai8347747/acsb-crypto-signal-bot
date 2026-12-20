import React, { useMemo, useState, useEffect } from 'react';
import {
  ArrowLeft,
  Calendar,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  TrendingUp,
  Radio,
  BarChart3,
  Zap,
  History as HistoryIcon
} from 'lucide-react';
import { ScreenType, CryptoSignal } from '../types';
import {
  useSignalSync,
  SyncedSignalItem,
  computeLevelRoiPct,
  formatDynamicPrice
} from '../context/SignalSyncContext';
import { TOP_50_SCANNED_COINS } from '../data/scannerData';
import { classifyTradeOutcome } from '../utils/tradeOutcome';

interface HistoryScreenProps {
  setCurrentScreen: (screen: ScreenType) => void;
  setSelectedSignal: (sig: CryptoSignal) => void;
}

type HistoryTabMode = 'calendar' | 'insights' | 'heatmap';

interface NormalizedHistorySignal {
  raw: SyncedSignalItem;
  id: string;
  symbol: string;
  base: string;
  name: string;
  pair: string;
  color: string;
  direction: 'LONG' | 'SHORT';
  leverageNum: number;
  entryPrice: number;
  createdAtMs: number;
  dateKey: string;
  timeLabel: string;
  outcome: 'win' | 'loss' | 'breakeven' | 'pending';
  outcomeLabel: string;
  roiPct: number | null;
  sparklineValues: number[];
}

const COIN_META_BY_SYMBOL = new Map(
  TOP_50_SCANNED_COINS.map((c) => [c.symbol.toUpperCase(), { name: c.name, color: c.color }])
);

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function getLocalDateKeyFromDate(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getMonthKeyFromDate(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function buildSparklinePoints(values: number[], width: number, height: number): { line: string; area: string } {
  const clean = values.filter((v) => Number.isFinite(v) && v > 0);
  if (clean.length < 2) {
    const mid = height / 2;
    return {
      line: `0,${mid} ${width},${mid}`,
      area: `0,${mid} ${width},${mid} ${width},${height} 0,${height}`
    };
  }
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = max - min;
  const padY = 3;
  const usableH = Math.max(4, height - padY * 2);

  const coords = clean.map((val, idx) => {
    const x = (idx / (clean.length - 1)) * width;
    const norm = span > 0 ? (val - min) / span : 0.5;
    const y = padY + (1 - norm) * usableH;
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  });

  const line = coords.map((p) => `${p.x},${p.y}`).join(' ');
  const area = `${line} ${width},${height} 0,${height}`;
  return { line, area };
}

export const HistoryScreen: React.FC<HistoryScreenProps> = ({ setCurrentScreen, setSelectedSignal }) => {
  const {
    syncedSignals,
    closedSignals,
    getLivePrice,
    toAcsbSignalFormat,
    isSyncingGitHub
  } = useSignalSync();

  const [activeTab, setActiveTab] = useState<HistoryTabMode>('calendar');
  const [viewMonthDate, setViewMonthDate] = useState<Date>(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selectedDateKey, setSelectedDateKey] = useState<string>(() => getLocalDateKeyFromDate(new Date()));
  const [showMonthMenu, setShowMonthMenu] = useState(false);

  // Merge active & closed signals into one deduplicated timeline strictly from live bot state
  const normalizedSignals = useMemo<NormalizedHistorySignal[]>(() => {
    const map = new Map<string, SyncedSignalItem>();
    [...syncedSignals, ...closedSignals].forEach((sig) => {
      if (!sig || !sig.id || !sig.createdAtMs || sig.createdAtMs <= 0) return;
      if (!map.has(sig.id)) {
        map.set(sig.id, sig);
      }
    });

    const list: NormalizedHistorySignal[] = [];
    map.forEach((sig) => {
      const base = sig.symbol.replace(/USDT$|USD$/i, '').toUpperCase();
      const meta = COIN_META_BY_SYMBOL.get(base);
      const createdDate = new Date(sig.createdAtMs);
      const dateKey = getLocalDateKeyFromDate(createdDate);
      const timeLabel = createdDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const livePrice = getLivePrice(sig.symbol);
      const isLong = sig.direction === 'LONG';

      const outcomeInfo = classifyTradeOutcome(sig);
      let outcome: 'win' | 'loss' | 'breakeven' | 'pending' = 'pending';
      let outcomeLabel = outcomeInfo.badgeText;
      let roiPct: number | null = null;
      let exitRefPrice = livePrice > 0 ? livePrice : sig.entryPrice;

      if (outcomeInfo.isTenPercentWin) {
        outcome = 'win';
        roiPct = outcomeInfo.displayRoiPct;
        outcomeLabel = outcomeInfo.badgeText;
        exitRefPrice = outcomeInfo.bestTpHit?.price || sig.entryPrice;
      } else if (outcomeInfo.isStrictLoss) {
        outcome = 'loss';
        roiPct = outcomeInfo.displayRoiPct;
        outcomeLabel = 'SL HIT (Loss)';
        exitRefPrice = sig.stopLossPrice;
      } else if (outcomeInfo.isBreakevenSmall) {
        outcome = 'breakeven';
        roiPct = outcomeInfo.displayRoiPct;
        outcomeLabel = outcomeInfo.badgeText;
        exitRefPrice = outcomeInfo.bestTpHit?.price || sig.entryPrice;
      } else if (livePrice > 0) {
        roiPct = computeLevelRoiPct(sig.direction, sig.entryPrice, livePrice, sig.leverageNum);
        outcomeLabel = sig.status || 'MONITORING';
      }

      // Deterministic sparkline trajectory built strictly from real signal price checkpoints
      const highRef = Math.max(sig.entryPrice, sig.highestPriceSinceSignal || sig.entryPrice, exitRefPrice);
      const lowRef = Math.min(sig.entryPrice, sig.lowestPriceSinceSignal || sig.entryPrice, exitRefPrice);
      const isPositiveCurve = (roiPct ?? 0) >= 0;
      const sparklineValues = isPositiveCurve
        ? [
            sig.entryPrice,
            isLong ? lowRef : highRef,
            (sig.entryPrice + exitRefPrice) / 2,
            isLong ? (sig.entryPrice + highRef) / 2 : (sig.entryPrice + lowRef) / 2,
            exitRefPrice
          ]
        : [
            sig.entryPrice,
            isLong ? highRef : lowRef,
            (sig.entryPrice + exitRefPrice) / 2,
            isLong ? (sig.entryPrice + lowRef) / 2 : (sig.entryPrice + highRef) / 2,
            exitRefPrice
          ];

      list.push({
        raw: sig,
        id: sig.id,
        symbol: sig.symbol,
        base,
        name: meta?.name || base,
        pair: sig.pair,
        color: meta?.color || 'from-cyan-500 to-emerald-500',
        direction: sig.direction,
        leverageNum: sig.leverageNum,
        entryPrice: sig.entryPrice,
        createdAtMs: sig.createdAtMs,
        dateKey,
        timeLabel,
        outcome,
        outcomeLabel,
        roiPct,
        sparklineValues
      });
    });

    list.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return list;
  }, [syncedSignals, closedSignals, getLivePrice]);

  // Available months with real signals for quick month-jumping
  const availableMonths = useMemo(() => {
    const monthSet = new Set<string>();
    monthSet.add(getMonthKeyFromDate(new Date()));
    normalizedSignals.forEach((s) => {
      monthSet.add(s.dateKey.slice(0, 7));
    });
    return Array.from(monthSet).sort().reverse();
  }, [normalizedSignals]);

  const activeYear = viewMonthDate.getFullYear();
  const activeMonthIndex = viewMonthDate.getMonth();
  const activeMonthKey = getMonthKeyFromDate(viewMonthDate);

  const prevMonthDate = new Date(activeYear, activeMonthIndex - 1, 1);
  const prevMonthKey = getMonthKeyFromDate(prevMonthDate);
  const prevMonthShort = prevMonthDate.toLocaleDateString('en-US', { month: 'short' });

  const monthSignals = useMemo(
    () => normalizedSignals.filter((s) => s.dateKey.startsWith(activeMonthKey)),
    [normalizedSignals, activeMonthKey]
  );

  const prevMonthSignals = useMemo(
    () => normalizedSignals.filter((s) => s.dateKey.startsWith(prevMonthKey)),
    [normalizedSignals, prevMonthKey]
  );

  // If the selected date is outside the currently viewed month or has 0 signals while the month has signals,
  // auto-select today (if in month and active) or the latest day with signals in this month
  useEffect(() => {
    const inActiveMonth = selectedDateKey.startsWith(activeMonthKey);
    const hasSignalsOnSelected = monthSignals.some((s) => s.dateKey === selectedDateKey);
    if (!inActiveMonth || (!hasSignalsOnSelected && monthSignals.length > 0)) {
      const todayKey = getLocalDateKeyFromDate(new Date());
      if (todayKey.startsWith(activeMonthKey) && monthSignals.some((s) => s.dateKey === todayKey)) {
        setSelectedDateKey(todayKey);
      } else if (monthSignals.length > 0) {
        setSelectedDateKey(monthSignals[0].dateKey);
      } else {
        setSelectedDateKey(`${activeMonthKey}-01`);
      }
    }
  }, [activeMonthKey, monthSignals, selectedDateKey]);

  // Month summary metrics (Win Rate ring, Signals total + MoM delta, Profit/SL split bar)
  const monthSummary = useMemo(() => {
    const wins = monthSignals.filter((s) => s.outcome === 'win').length;
    const losses = monthSignals.filter((s) => s.outcome === 'loss').length;
    const pending = monthSignals.filter((s) => s.outcome === 'pending').length;
    const decided = wins + losses;
    const winRatePct = decided > 0 ? (wins / decided) * 100 : 0;

    const prevCount = prevMonthSignals.length;
    let deltaText = `${pending} Active`;
    let deltaPositive = true;
    if (prevCount > 0) {
      const pctChange = ((monthSignals.length - prevCount) / prevCount) * 100;
      deltaPositive = pctChange >= 0;
      deltaText = `${pctChange >= 0 ? '+' : ''}${Math.round(pctChange)}%`;
    }

    return {
      total: monthSignals.length,
      wins,
      losses,
      pending,
      decided,
      winRatePct,
      deltaText,
      deltaPositive,
      hasPrevComparison: prevCount > 0
    };
  }, [monthSignals, prevMonthSignals]);

  // Group signals by YYYY-MM-DD for calendar cells
  const signalsByDate = useMemo(() => {
    const grouped = new Map<string, NormalizedHistorySignal[]>();
    monthSignals.forEach((s) => {
      const arr = grouped.get(s.dateKey) || [];
      arr.push(s);
      grouped.set(s.dateKey, arr);
    });
    return grouped;
  }, [monthSignals]);

  // Build calendar cells for active month (with leading weekday spacers)
  const calendarDays = useMemo(() => {
    const firstWeekday = new Date(activeYear, activeMonthIndex, 1).getDay(); // 0=Sun..6=Sat
    const daysInMonth = new Date(activeYear, activeMonthIndex + 1, 0).getDate();
    const cells: Array<{
      type: 'spacer' | 'day';
      dayNum?: number;
      dateKey?: string;
      signals: NormalizedHistorySignal[];
      wins: number;
      losses: number;
      winRate: number | null;
    }> = [];

    for (let i = 0; i < firstWeekday; i++) {
      cells.push({ type: 'spacer', signals: [], wins: 0, losses: 0, winRate: null });
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dateKey = `${activeMonthKey}-${String(day).padStart(2, '0')}`;
      const dayList = signalsByDate.get(dateKey) || [];
      const wins = dayList.filter((s) => s.outcome === 'win').length;
      const losses = dayList.filter((s) => s.outcome === 'loss').length;
      const decided = wins + losses;
      const winRate = decided > 0 ? Math.round((wins / decided) * 100) : null;
      cells.push({
        type: 'day',
        dayNum: day,
        dateKey,
        signals: dayList,
        wins,
        losses,
        winRate
      });
    }
    return cells;
  }, [activeYear, activeMonthIndex, activeMonthKey, signalsByDate]);

  // Selected day breakdown
  const selectedDayStats = useMemo(() => {
    const dayList = signalsByDate.get(selectedDateKey) || [];
    const wins = dayList.filter((s) => s.outcome === 'win').length;
    const losses = dayList.filter((s) => s.outcome === 'loss').length;
    const decided = wins + losses;
    const winRate = decided > 0 ? (wins / decided) * 100 : null;
    const roiValues = dayList
      .map((s) => s.roiPct)
      .filter((r): r is number => r !== null && Number.isFinite(r));
    const avgRoi = roiValues.length > 0 ? roiValues.reduce((a, b) => a + b, 0) / roiValues.length : null;

    const [yStr, mStr, dStr] = selectedDateKey.split('-');
    const dateObj = new Date(Number(yStr), Number(mStr) - 1, Number(dStr));
    const weekdayName = dateObj.toLocaleDateString('en-US', { weekday: 'long' });
    const monthLong = dateObj.toLocaleDateString('en-US', { month: 'long' });
    const monthShort = dateObj.toLocaleDateString('en-US', { month: 'short' });

    return {
      dayList,
      wins,
      losses,
      winRate,
      avgRoi,
      fullTitle: `${weekdayName}, ${Number(dStr)} ${monthLong} ${yStr}`,
      shortTitle: `${Number(dStr)} ${monthShort} ${yStr}`
    };
  }, [signalsByDate, selectedDateKey]);

  // Analytics Insights metrics
  const insightsData = useMemo(() => {
    const longs = monthSignals.filter((s) => s.direction === 'LONG');
    const shorts = monthSignals.filter((s) => s.direction === 'SHORT');

    const calcDirStats = (arr: NormalizedHistorySignal[]) => {
      const w = arr.filter((s) => s.outcome === 'win').length;
      const l = arr.filter((s) => s.outcome === 'loss').length;
      const d = w + l;
      const rois = arr.map((s) => s.roiPct).filter((v): v is number => v !== null);
      const avg = rois.length ? rois.reduce((a, b) => a + b, 0) / rois.length : 0;
      return { count: arr.length, wins: w, losses: l, winRate: d > 0 ? (w / d) * 100 : 0, avgRoi: avg };
    };

    const grossProfit = monthSignals
      .filter((s) => s.roiPct !== null && s.roiPct > 0)
      .reduce((acc, s) => acc + (s.roiPct || 0), 0);
    const grossLoss = Math.abs(
      monthSignals
        .filter((s) => s.roiPct !== null && s.roiPct < 0)
        .reduce((acc, s) => acc + (s.roiPct || 0), 0)
    );
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0;

    const avgScore = monthSignals.length
      ? monthSignals.reduce((acc, s) => acc + s.raw.score, 0) / monthSignals.length
      : 0;

    // Pair leaderboard for month
    const pairMap = new Map<string, { pair: string; total: number; wins: number; losses: number; roiSum: number }>();
    monthSignals.forEach((s) => {
      const cur = pairMap.get(s.pair) || { pair: s.pair, total: 0, wins: 0, losses: 0, roiSum: 0 };
      cur.total += 1;
      if (s.outcome === 'win') cur.wins += 1;
      if (s.outcome === 'loss') cur.losses += 1;
      if (s.roiPct !== null) cur.roiSum += s.roiPct;
      pairMap.set(s.pair, cur);
    });
    const topPairs = Array.from(pairMap.values()).sort((a, b) => b.roiSum - a.roiSum);

    return {
      longStats: calcDirStats(longs),
      shortStats: calcDirStats(shorts),
      profitFactor,
      grossProfit,
      grossLoss,
      avgScore,
      topPairs
    };
  }, [monthSignals]);

  // Heatmap metrics (Day-of-Week + Coin Performance Matrix)
  const heatmapData = useMemo(() => {
    const byWeekday = WEEKDAY_LABELS.map((label, idx) => {
      const list = monthSignals.filter((s) => new Date(s.createdAtMs).getDay() === idx);
      const wins = list.filter((s) => s.outcome === 'win').length;
      const losses = list.filter((s) => s.outcome === 'loss').length;
      const decided = wins + losses;
      const winRate = decided > 0 ? (wins / decided) * 100 : null;
      const rois = list.map((s) => s.roiPct).filter((v): v is number => v !== null);
      const avgRoi = rois.length ? rois.reduce((a, b) => a + b, 0) / rois.length : null;
      return { label, total: list.length, wins, losses, winRate, avgRoi };
    });

    const pairMatrix = insightsData.topPairs.map((p) => {
      const decided = p.wins + p.losses;
      return {
        ...p,
        winRate: decided > 0 ? (p.wins / decided) * 100 : null,
        avgRoi: p.total > 0 ? p.roiSum / p.total : 0
      };
    });

    return { byWeekday, pairMatrix };
  }, [monthSignals, insightsData.topPairs]);

  const monthHeadingLabel = viewMonthDate.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric'
  });

  const handleShiftMonth = (offset: number) => {
    setShowMonthMenu(false);
    setViewMonthDate((prev) => new Date(prev.getFullYear(), prev.getMonth() + offset, 1));
  };

  const handleOpenSignalDetails = (sig: SyncedSignalItem) => {
    const acsb = toAcsbSignalFormat(sig);
    setSelectedSignal({
      id: sig.id,
      pair: acsb.coin,
      type: acsb.direction === 'LONG' ? 'BUY' : 'SELL',
      category: 'Futures',
      entryZone: acsb.entryRange,
      tp1: acsb.scalpingTargets[0]?.price || 'N/A',
      tp2: acsb.scalpingTargets[1]?.price || 'N/A',
      tp3: acsb.scalpingTargets[2]?.price || 'N/A',
      stopLoss: acsb.stopLoss,
      confidenceScore: sig.score,
      riskLevel: sig.score >= 88 ? 'Low' : 'Medium',
      timeframe: sig.timeframe || '1H',
      status: sig.stoppedOut
        ? 'CLOSED'
        : sig.highestTpHit >= 3
        ? 'TP3 HIT'
        : sig.highestTpHit === 2
        ? 'TP2 HIT'
        : sig.highestTpHit === 1
        ? 'TP1 HIT'
        : 'ACTIVE',
      exchange: sig.exchange || 'Binance',
      createdAt: acsb.timeAgo
    });
    setCurrentScreen('signal-detail');
  };

  // Win Rate circular SVG progress ring geometry
  const ringRadius = 17;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringDashOffset = ringCircumference * (1 - Math.min(100, Math.max(0, monthSummary.winRatePct)) / 100);

  const profitBarPct =
    monthSummary.decided > 0 ? (monthSummary.wins / monthSummary.decided) * 100 : 50;

  return (
    <div className="min-h-screen bg-[#0B111A] text-white pb-28 px-3.5 pt-5 max-w-md mx-auto relative overflow-hidden">
      {/* Subtle dark-slate emerald top ambiance */}
      <div className="absolute -top-20 left-1/2 -translate-x-1/2 w-96 h-56 bg-emerald-500/8 rounded-full blur-3xl pointer-events-none" />

      {/* Top Bar: History Title + Segmented Mode Tabs */}
      <div className="flex items-center justify-between gap-2 mb-4 relative z-20">
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setCurrentScreen('home')}
            className="w-9 h-9 rounded-xl bg-[#121B26] border border-slate-700/60 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer transition-colors"
            title="Back to Home"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <h1 className="text-lg font-extrabold tracking-tight text-white flex items-center gap-1.5">
            <span>History</span>
          </h1>
        </div>

        {/* 3-Mode Segmented Control matching the reference picture */}
        <div className="flex items-center bg-[#121B26] border border-slate-700/60 rounded-xl p-0.5 overflow-x-auto scrollbar-none">
          {[
            { id: 'calendar' as HistoryTabMode, label: 'Calendar View' },
            { id: 'insights' as HistoryTabMode, label: 'Analytics Insights' },
            { id: 'heatmap' as HistoryTabMode, label: 'Win Rate Heatmap' }
          ].map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-2 py-1.5 rounded-lg text-[10px] font-semibold whitespace-nowrap shrink-0 transition-all cursor-pointer ${
                  active
                    ? 'bg-[#1D2838] text-white border border-slate-600/70 shadow-sm'
                    : 'text-[#8B9BB4] hover:text-white border border-transparent'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Month Navigator */}
      <div className="flex items-center justify-between mb-3.5 relative z-20">
        <button
          type="button"
          onClick={() => handleShiftMonth(-1)}
          className="w-9 h-9 rounded-xl flex items-center justify-center text-[#8B9BB4] hover:text-white hover:bg-[#121B26] transition-colors cursor-pointer"
          aria-label="Previous Month"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setShowMonthMenu((prev) => !prev)}
            className="flex items-center gap-2 px-3 py-1.5 rounded-xl hover:bg-[#121B26] transition-colors cursor-pointer"
          >
            <Calendar className="w-4 h-4 text-[#8B9BB4]" />
            <span className="text-base font-extrabold tracking-tight text-white">
              {monthHeadingLabel}
            </span>
            <ChevronDown className={`w-4 h-4 text-[#8B9BB4] transition-transform ${showMonthMenu ? 'rotate-180' : ''}`} />
          </button>

          {showMonthMenu && (
            <div className="absolute left-1/2 -translate-x-1/2 top-full mt-1.5 w-48 bg-[#121B26] border border-slate-700/80 rounded-2xl shadow-2xl p-1.5 z-50">
              {availableMonths.map((ym) => {
                const [y, m] = ym.split('-').map(Number);
                const d = new Date(y, m - 1, 1);
                const label = d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
                const isSelected = ym === activeMonthKey;
                return (
                  <button
                    key={ym}
                    type="button"
                    onClick={() => {
                      setViewMonthDate(d);
                      setShowMonthMenu(false);
                    }}
                    className={`w-full text-left px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between cursor-pointer ${
                      isSelected
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <span>{label}</span>
                    {isSelected && <span className="text-[10px] font-bold">Active</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => handleShiftMonth(1)}
          className="w-9 h-9 rounded-xl flex items-center justify-center text-[#8B9BB4] hover:text-white hover:bg-[#121B26] transition-colors cursor-pointer"
          aria-label="Next Month"
        >
          <ChevronRight className="w-5 h-5" />
        </button>
      </div>

      {/* 3 Summary KPI Cards */}
      <div className="grid grid-cols-3 gap-2 mb-4 relative z-10">
        {/* Card 1: Win Rate + Donut Ring */}
        <div className="bg-[#121B26] border border-slate-700/60 rounded-2xl p-2.5 flex flex-col justify-between">
          <div className="flex items-center gap-1 text-[10px] font-semibold text-[#8B9BB4] mb-1">
            <TrendingUp className="w-3 h-3 text-emerald-400 shrink-0" />
            <span className="truncate">Win Rate</span>
          </div>
          <div className="flex items-center justify-between gap-1">
            <div className="min-w-0">
              <div className="text-base font-black text-white font-mono tabular-nums leading-tight">
                {monthSummary.decided > 0 ? `${monthSummary.winRatePct.toFixed(1)}%` : '--'}
              </div>
              <div className="text-[9px] text-[#8B9BB4] mt-0.5 tabular-nums truncate">
                {monthSummary.wins}/{monthSummary.decided} Wins
              </div>
            </div>
            <svg className="w-10 h-10 -rotate-90 shrink-0" viewBox="0 0 42 42" aria-hidden="true">
              <circle
                cx="21"
                cy="21"
                r={ringRadius}
                fill="none"
                stroke="rgba(51,65,85,0.55)"
                strokeWidth="4.5"
              />
              <circle
                cx="21"
                cy="21"
                r={ringRadius}
                fill="none"
                stroke="#10B981"
                strokeWidth="4.5"
                strokeLinecap="round"
                strokeDasharray={ringCircumference}
                strokeDashoffset={monthSummary.decided > 0 ? ringDashOffset : ringCircumference}
              />
            </svg>
          </div>
        </div>

        {/* Card 2: Signals Total + MoM */}
        <div className="bg-[#121B26] border border-slate-700/60 rounded-2xl p-2.5 flex flex-col justify-between">
          <div className="flex items-center gap-1 text-[10px] font-semibold text-[#8B9BB4] mb-1">
            <Radio className="w-3 h-3 text-sky-400 shrink-0" />
            <span className="truncate">Signals</span>
          </div>
          <div>
            <div className="flex items-baseline gap-1">
              <span className="text-lg font-black text-white font-mono tabular-nums leading-tight">
                {monthSummary.total}
              </span>
              <span className="text-[10px] text-[#8B9BB4] font-medium">Total</span>
            </div>
            <div className="flex items-center gap-1 mt-1 text-[9px] font-semibold">
              <span
                className={`px-1.5 py-0.5 rounded bg-emerald-500/15 ${
                  monthSummary.deltaPositive ? 'text-emerald-300' : 'text-rose-300 bg-rose-500/15'
                } tabular-nums`}
              >
                {monthSummary.deltaText}
              </span>
              <span className="text-[#8B9BB4] truncate">
                {monthSummary.hasPrevComparison ? `vs ${prevMonthShort}` : 'Live'}
              </span>
            </div>
          </div>
        </div>

        {/* Card 3: Profit / SL + Split Bar */}
        <div className="bg-[#121B26] border border-slate-700/60 rounded-2xl p-2.5 flex flex-col justify-between">
          <div className="flex items-center gap-1 text-[10px] font-semibold text-[#8B9BB4] mb-1">
            <BarChart3 className="w-3 h-3 text-emerald-400 shrink-0" />
            <span className="truncate">Profit/SL</span>
          </div>
          <div>
            <div className="text-[13px] font-black font-mono tabular-nums leading-tight whitespace-nowrap">
              <span className="text-emerald-400">{monthSummary.wins}</span>
              <span className="text-[9px] text-emerald-300/80 font-bold ml-0.5">TP</span>
              <span className="text-slate-500 mx-1">/</span>
              <span className="text-rose-400">{monthSummary.losses}</span>
              <span className="text-[9px] text-rose-300/80 font-bold ml-0.5">SL</span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden flex mt-2">
              {monthSummary.decided > 0 ? (
                <>
                  <div
                    className="h-full bg-emerald-400 transition-all"
                    style={{ width: `${profitBarPct}%` }}
                  />
                  <div
                    className="h-full bg-rose-500 transition-all"
                    style={{ width: `${100 - profitBarPct}%` }}
                  />
                </>
              ) : (
                <div className="h-full bg-slate-700 w-full" />
              )}
            </div>
          </div>
        </div>
      </div>

      {/* TAB 1: CALENDAR VIEW */}
      {activeTab === 'calendar' && (
        <>
          {/* Weekday Headers */}
          <div className="grid grid-cols-7 gap-1 mb-1.5 text-center">
            {WEEKDAY_LABELS.map((wd) => (
              <div key={wd} className="text-[11px] font-semibold text-[#8B9BB4]">
                {wd}
              </div>
            ))}
          </div>

          {/* Monthly Calendar Grid */}
          <div className="grid grid-cols-7 gap-1 mb-4">
            {calendarDays.map((cell, idx) => {
              if (cell.type === 'spacer' || !cell.dateKey) {
                return <div key={`sp-${idx}`} className="min-h-[60px]" />;
              }

              const total = cell.signals.length;
              const isSelected = cell.dateKey === selectedDateKey;
              const hasActivity = total > 0;
              const isStrongDay = cell.winRate !== null && cell.winRate >= 50;

              return (
                <button
                  key={cell.dateKey}
                  type="button"
                  onClick={() => setSelectedDateKey(cell.dateKey!)}
                  className={`min-h-[62px] rounded-xl p-1 border flex flex-col justify-between text-left transition-all cursor-pointer ${
                    isSelected
                      ? 'border-emerald-400 bg-emerald-500/15 shadow-[0_0_16px_rgba(16,185,129,0.28)]'
                      : isStrongDay
                      ? 'border-emerald-500/35 bg-[#0F2421]/90 hover:border-emerald-400/60'
                      : hasActivity
                      ? 'border-slate-700/70 bg-[#121B26] hover:border-slate-500'
                      : 'border-slate-800/70 bg-[#0E1520]/80 hover:border-slate-700'
                  }`}
                >
                  {/* Row 1: Day # + W/R badge */}
                  <div className="flex items-start justify-between gap-0.5 w-full">
                    <span className="text-[11px] font-bold text-white leading-none tabular-nums">
                      {cell.dayNum}
                    </span>
                    <span
                      className={`text-[7.5px] font-bold leading-[1.05] px-1 py-0.5 rounded text-center tabular-nums ${
                        cell.winRate === null
                          ? 'bg-slate-800/90 text-slate-400'
                          : cell.winRate >= 50
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-slate-700/80 text-slate-300'
                      }`}
                    >
                      {cell.winRate !== null ? (
                        <>
                          {cell.winRate}%
                          <br />
                          W/R
                        </>
                      ) : (
                        '--'
                      )}
                    </span>
                  </div>

                  {/* Row 2: ⚡ X Sig */}
                  <div className="flex items-center gap-0.5 text-[9.5px] font-bold text-white leading-none whitespace-nowrap my-1 tabular-nums">
                    <Zap
                      className={`w-2.5 h-2.5 shrink-0 ${
                        cell.winRate !== null && cell.winRate >= 50
                          ? 'text-cyan-300 fill-cyan-300/30'
                          : hasActivity
                          ? 'text-slate-300'
                          : 'text-slate-500'
                      }`}
                    />
                    <span className={hasActivity ? 'text-white' : 'text-slate-400'}>
                      {hasActivity ? `${total} Sig` : '0'}
                    </span>
                  </div>

                  {/* Row 3: Green ● wins / Red ● losses */}
                  {hasActivity ? (
                    <div className="flex items-center gap-1.5 text-[8.5px] font-bold leading-none tabular-nums">
                      <span className="flex items-center gap-0.5 text-emerald-300">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" />
                        {cell.wins}
                      </span>
                      <span className="flex items-center gap-0.5 text-rose-300">
                        <span className="w-1.5 h-1.5 rounded-full bg-rose-500 inline-block" />
                        {cell.losses}
                      </span>
                    </div>
                  ) : (
                    <div className="h-2" />
                  )}
                </button>
              );
            })}
          </div>

          {/* Selected Day Breakdown Panel */}
          <div className="bg-[#121B26] border border-slate-700/60 rounded-2xl p-3.5 shadow-xl">
            <div className="mb-2.5">
              <h2 className="text-base font-extrabold text-white leading-tight">
                {selectedDayStats.fullTitle}
              </h2>
              <div className="text-[11px] text-[#8B9BB4] mt-0.5">
                {selectedDayStats.shortTitle} · {selectedDayStats.dayList.length}{' '}
                {selectedDayStats.dayList.length === 1 ? 'Signal' : 'Signals'}
              </div>
            </div>

            {/* Inline Win / Loss / Avg ROI Strip */}
            <div className="flex items-center flex-wrap gap-2 pb-3 mb-2 border-b border-slate-800/90 text-[11px] font-semibold">
              <div className="px-2.5 py-1 rounded-lg bg-[#0B111A] border border-emerald-500/35 text-slate-200 tabular-nums">
                Wins:{' '}
                <span className="text-emerald-400 font-bold">
                  {selectedDayStats.wins}
                  {selectedDayStats.winRate !== null
                    ? ` (${selectedDayStats.winRate.toFixed(1)}%)`
                    : ''}
                </span>
              </div>
              <div className="px-2.5 py-1 rounded-lg bg-[#0B111A] border border-slate-700/80 text-slate-200 tabular-nums">
                Loss: <span className="text-rose-400 font-bold">{selectedDayStats.losses}</span>
              </div>
              <div className="px-2.5 py-1 rounded-lg bg-[#0B111A] border border-slate-700/80 text-slate-200 tabular-nums">
                Avg ROI:{' '}
                <span
                  className={
                    selectedDayStats.avgRoi === null
                      ? 'text-slate-400 font-bold'
                      : selectedDayStats.avgRoi >= 0
                      ? 'text-emerald-400 font-bold'
                      : 'text-rose-400 font-bold'
                  }
                >
                  {selectedDayStats.avgRoi === null
                    ? '--'
                    : `${selectedDayStats.avgRoi >= 0 ? '+' : ''}${selectedDayStats.avgRoi.toFixed(1)}%`}
                </span>
              </div>
            </div>

            {/* Signal Rows for Selected Day */}
            {selectedDayStats.dayList.length === 0 ? (
              <div className="py-7 text-center">
                <HistoryIcon className="w-7 h-7 text-slate-600 mx-auto mb-2" />
                <div className="text-xs font-semibold text-slate-300">
                  {isSyncingGitHub
                    ? 'Loading live signal history...'
                    : 'No signals generated on this calendar date.'}
                </div>
                {monthSignals.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedDateKey(monthSignals[0].dateKey)}
                    className="mt-3 px-3.5 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-bold hover:bg-emerald-500/25 cursor-pointer"
                  >
                    Jump to Latest Active Day ({monthSignals[0].dateKey})
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80">
                {selectedDayStats.dayList.map((item) => {
                  const isWinOrPositive =
                    item.outcome === 'win' ||
                    item.outcome === 'breakeven' ||
                    (item.outcome === 'pending' && (item.roiPct ?? 0) >= 0);
                  const isLoss = item.outcome === 'loss';
                  const roiText =
                    item.roiPct === null
                      ? '--'
                      : isLoss
                      ? `${item.roiPct.toFixed(1)}% SL`
                      : `${item.roiPct >= 0 ? '+' : ''}${item.roiPct.toFixed(1)}% ROI`;
                  const spark = buildSparklinePoints(item.sparklineValues, 54, 24);
                  const gradId = `spark-${item.id.replace(/[^a-zA-Z0-9]/g, '')}`;
                  const strokeColor = isLoss
                    ? '#F43F5E'
                    : item.outcome === 'breakeven'
                    ? '#F59E0B'
                    : isWinOrPositive
                    ? '#10B981'
                    : '#F43F5E';

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleOpenSignalDetails(item.raw)}
                      className="w-full py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-800/35 rounded-xl px-1 transition-colors cursor-pointer"
                    >
                      {/* Left: Coin Emblem + Pair & Entry metadata */}
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div
                          className={`w-9 h-9 rounded-full bg-gradient-to-tr ${item.color} flex items-center justify-center text-[11px] font-black text-white shrink-0 shadow-md`}
                        >
                          {item.base.slice(0, 3)}
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-white truncate">
                            {item.name} <span className="text-[#8B9BB4] font-normal">·</span>{' '}
                            <span className="text-slate-200 font-semibold">{item.pair}</span>
                          </div>
                          <div className="text-[10px] text-[#8B9BB4] truncate mt-0.5 tabular-nums">
                            <span
                              className={
                                item.direction === 'LONG'
                                  ? 'text-emerald-400 font-bold'
                                  : 'text-rose-400 font-bold'
                              }
                            >
                              {item.direction} {item.leverageNum}x
                            </span>{' '}
                            · Entry ${formatDynamicPrice(item.entryPrice)} · {item.timeLabel}
                          </div>
                        </div>
                      </div>

                      {/* Middle-Right: ROI & Outcome */}
                      <div className="text-right shrink-0">
                        <div
                          className={`text-xs font-extrabold font-mono tabular-nums ${
                            isLoss
                              ? 'text-rose-400'
                              : isWinOrPositive
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {roiText}
                        </div>
                        <div
                          className={`mt-0.5 text-[9px] font-bold px-1.5 py-0.5 rounded inline-block border ${
                            item.outcome === 'win'
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                              : item.outcome === 'loss'
                              ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                              : item.outcome === 'breakeven'
                              ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                              : 'bg-slate-800 border-slate-700 text-slate-300'
                          }`}
                        >
                          {item.outcomeLabel}
                        </div>
                      </div>

                      {/* Far Right: Mini SVG Sparkline */}
                      <div className="w-[58px] h-[28px] rounded-lg bg-[#0B111A] border border-slate-800 p-0.5 shrink-0 flex items-center justify-center overflow-hidden">
                        <svg width="54" height="24" viewBox="0 0 54 24" aria-hidden="true">
                          <defs>
                            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor={strokeColor} stopOpacity="0.35" />
                              <stop offset="100%" stopColor={strokeColor} stopOpacity="0.02" />
                            </linearGradient>
                          </defs>
                          <polygon points={spark.area} fill={`url(#${gradId})`} />
                          <polyline
                            fill="none"
                            stroke={strokeColor}
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            points={spark.line}
                          />
                        </svg>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      {/* TAB 2: ANALYTICS INSIGHTS */}
      {activeTab === 'insights' && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2.5">
            <div className="bg-[#121B26] border border-slate-700/60 rounded-2xl p-3.5">
              <div className="text-[11px] text-[#8B9BB4] font-semibold">Profit Factor</div>
              <div className="text-xl font-black text-emerald-400 font-mono tabular-nums mt-1">
                {insightsData.profitFactor === Infinity
                  ? '∞'
                  : insightsData.profitFactor.toFixed(2)}
              </div>
              <div className="text-[10px] text-[#8B9BB4] mt-1 tabular-nums">
                +{insightsData.grossProfit.toFixed(1)}% / -{insightsData.grossLoss.toFixed(1)}%
              </div>
            </div>
            <div className="bg-[#121B26] border border-slate-700/60 rounded-2xl p-3.5">
              <div className="text-[11px] text-[#8B9BB4] font-semibold">Avg Confluence Score</div>
              <div className="text-xl font-black text-cyan-400 font-mono tabular-nums mt-1">
                {monthSignals.length ? `${insightsData.avgScore.toFixed(1)}%` : '--'}
              </div>
              <div className="text-[10px] text-[#8B9BB4] mt-1">
                1H/4H Institutional Engine
              </div>
            </div>
          </div>

          <div className="bg-[#121B26] border border-slate-700/60 rounded-2xl p-4 space-y-3">
            <h2 className="text-xs font-bold text-[#8B9BB4] uppercase tracking-wider">
              Direction Breakdown ({monthHeadingLabel})
            </h2>
            {[
              { label: 'LONG Setups', stats: insightsData.longStats, color: 'text-emerald-400', bar: 'bg-emerald-500' },
              { label: 'SHORT Setups', stats: insightsData.shortStats, color: 'text-rose-400', bar: 'bg-rose-500' }
            ].map((row) => (
              <div key={row.label} className="bg-[#0B111A] border border-slate-800 rounded-xl p-3">
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className={`font-extrabold ${row.color}`}>{row.label}</span>
                  <span className="text-slate-300 font-mono tabular-nums">
                    {row.stats.count} Signals · {row.stats.winRate.toFixed(1)}% W/R
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden mb-1.5">
                  <div
                    className={`h-full ${row.bar}`}
                    style={{ width: `${Math.min(100, row.stats.winRate)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] text-[#8B9BB4] tabular-nums">
                  <span>
                    {row.stats.wins} Wins / {row.stats.losses} Losses
                  </span>
                  <span className={row.stats.avgRoi >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                    Avg {row.stats.avgRoi >= 0 ? '+' : ''}{row.stats.avgRoi.toFixed(1)}% ROI
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="bg-[#121B26] border border-slate-700/60 rounded-2xl p-4">
            <h2 className="text-xs font-bold text-[#8B9BB4] uppercase tracking-wider mb-2.5">
              Top Pairs by Cumulative ROI
            </h2>
            {insightsData.topPairs.length === 0 ? (
              <div className="text-xs text-[#8B9BB4] py-4 text-center">
                No signals recorded in {monthHeadingLabel}.
              </div>
            ) : (
              <div className="divide-y divide-slate-800">
                {insightsData.topPairs.slice(0, 8).map((p) => (
                  <div key={p.pair} className="py-2.5 flex items-center justify-between text-xs">
                    <div>
                      <div className="font-bold text-white">{p.pair}</div>
                      <div className="text-[10px] text-[#8B9BB4] tabular-nums">
                        {p.total} Signals · {p.wins} TP / {p.losses} SL
                      </div>
                    </div>
                    <div
                      className={`font-mono font-extrabold tabular-nums ${
                        p.roiSum >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {p.roiSum >= 0 ? '+' : ''}{p.roiSum.toFixed(1)}% ROI
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: WIN RATE HEATMAP */}
      {activeTab === 'heatmap' && (
        <div className="space-y-3">
          <div className="bg-[#121B26] border border-slate-700/60 rounded-2xl p-4">
            <h2 className="text-xs font-bold text-[#8B9BB4] uppercase tracking-wider mb-3">
              Weekday Win Rate Intensity ({monthHeadingLabel})
            </h2>
            <div className="grid grid-cols-7 gap-1.5">
              {heatmapData.byWeekday.map((wd) => {
                const wr = wd.winRate;
                const cellTone =
                  wr === null
                    ? 'bg-[#0B111A] border-slate-800 text-slate-400'
                    : wr >= 75
                    ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-200'
                    : wr >= 50
                    ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                    : 'bg-rose-500/15 border-rose-500/35 text-rose-300';
                return (
                  <div
                    key={wd.label}
                    className={`rounded-xl border p-2 text-center flex flex-col justify-between min-h-[78px] ${cellTone}`}
                  >
                    <div className="text-[10px] font-bold">{wd.label}</div>
                    <div className="text-xs font-black font-mono tabular-nums my-1">
                      {wr !== null ? `${Math.round(wr)}%` : '--'}
                    </div>
                    <div className="text-[9px] opacity-85 tabular-nums">{wd.total} Sig</div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="bg-[#121B26] border border-slate-700/60 rounded-2xl p-4">
            <h2 className="text-xs font-bold text-[#8B9BB4] uppercase tracking-wider mb-3">
              Pair Win Rate Matrix
            </h2>
            {heatmapData.pairMatrix.length === 0 ? (
              <div className="text-xs text-[#8B9BB4] py-4 text-center">
                No pair heatmap data for {monthHeadingLabel}.
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {heatmapData.pairMatrix.slice(0, 12).map((row) => {
                  const wr = row.winRate;
                  const tone =
                    wr === null
                      ? 'bg-[#0B111A] border-slate-800'
                      : wr >= 75
                      ? 'bg-emerald-500/20 border-emerald-400/50'
                      : wr >= 50
                      ? 'bg-emerald-500/10 border-emerald-500/30'
                      : 'bg-rose-500/12 border-rose-500/35';
                  return (
                    <div key={row.pair} className={`rounded-xl border p-2.5 ${tone}`}>
                      <div className="flex items-center justify-between text-xs font-bold text-white">
                        <span>{row.pair}</span>
                        <span
                          className={`font-mono tabular-nums ${
                            wr === null
                              ? 'text-slate-400'
                              : wr >= 50
                              ? 'text-emerald-300'
                              : 'text-rose-300'
                          }`}
                        >
                          {wr !== null ? `${Math.round(wr)}%` : '--'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-[#8B9BB4] mt-1 tabular-nums">
                        <span>
                          {row.wins}W / {row.losses}L ({row.total})
                        </span>
                        <span className={row.avgRoi >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                          {row.avgRoi >= 0 ? '+' : ''}{row.avgRoi.toFixed(1)}%
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
