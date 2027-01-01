import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  TrendingUp, TrendingDown, Search, ArrowRight,
  Radio, Zap, Bot, RefreshCw, ChevronRight
} from 'lucide-react';
import { ScreenType } from '../types';
import { TOP_50_SCANNED_COINS, ScannedCoin } from '../data/scannerData';
import { useSignalSync, formatDynamicPrice } from '../context/SignalSyncContext';
import { useAppData } from '../context/AppDataContext';
import { useTradingSettings } from '../context/TradingSettingsContext';
import { PythonEngineStatusBadge } from './PythonEngineStatusBadge';
import { ForwardTestDashboard } from './ForwardTestDashboard';

interface AnalyticsProps {
  setCurrentScreen: (screen: ScreenType) => void;
  setSelectedCoinForSignal?: (coin: ScannedCoin) => void;
}

interface LiveScannerItem {
  symbol: string;
  base: string;
  pair: string;
  price: number;
  change24h: number;
  volumeUsd: number;
  volume24h: string;
  vwap: number;
  high24h: number;
  low24h: number;
  rangePosPct: number;
  score: number;
  direction: 'LONG' | 'SHORT';
  sentiment: 'Bullish' | 'Bearish';
  hasActiveSignal: boolean;
  reasonBreakdown: string;
  sparkline: number[];
}

const COLOR_BY_SYMBOL = new Map(TOP_50_SCANNED_COINS.map(c => [c.symbol.toUpperCase(), c]));

export const AnalyticsScreen: React.FC<AnalyticsProps> = ({ setCurrentScreen }) => {
  const { syncedSignals, getPriceData, refetchNow, syncFromGitHub, pollError, isConnected, isWebSocketActive } = useSignalSync();
  const {
    investPerTradeUsd,
    defaultLeverage,
    autoExecute,
    activeExchangeInfo,
    connectedCount,
    orders
  } = useTradingSettings();
  const hasFeedError = Boolean(pollError && !isConnected && !isWebSocketActive);
  const [activeView, setActiveView] = useState<'forward_test' | 'top50'>('forward_test');
  const [filter, setFilter] = useState<'All' | 'Strongest' | 'Gainers' | 'Losers'>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const {
    scannerLiveItems: liveItems,
    scannerUniverseCount: universeCount,
    scannerUpdatedAt: updatedAt,
    scannerLoading: loading,
    scannerFetchError: fetchError,
    refreshScannerLive: fetchScanner
  } = useAppData();

  const handleRescan = async () => {
    setIsScanning(true);
    try {
      await fetch('/api/signals/rescan', { method: 'POST' });
      await Promise.all([syncFromGitHub(false), refetchNow(), fetchScanner()]);
    } finally {
      setIsScanning(false);
    }
  };

  const syncedBySymbol = useMemo(() => {
    const map = new Map<string, (typeof syncedSignals)[number]>();
    syncedSignals.forEach(s => {
      map.set(s.symbol.toUpperCase(), s);
    });
    return map;
  }, [syncedSignals]);

  const enrichedCoins = useMemo(() => {
    return liveItems.map(item => {
      const meta = COLOR_BY_SYMBOL.get(item.base.toUpperCase());
      const tick = getPriceData(item.symbol);
      const activeSignal = syncedBySymbol.get(item.symbol.toUpperCase());
      const livePrice = tick && tick.price > 0 ? tick.price : item.price;
      const liveChange = tick ? tick.change24h : item.change24h;
      const liveVol = tick?.volume24h || item.volume24h;
      const effectiveScore = activeSignal ? activeSignal.score : item.score;
      const effectiveDirection = activeSignal ? activeSignal.direction : item.direction;
      const effectiveSentiment: 'Bullish' | 'Bearish' = effectiveDirection === 'LONG' ? 'Bullish' : 'Bearish';
      const isTriggered = Boolean(activeSignal);

      return {
        ...item,
        name: meta?.name || item.base,
        color: meta?.color || (effectiveSentiment === 'Bullish' ? 'from-emerald-500 to-teal-500' : 'from-rose-500 to-amber-500'),
        livePrice,
        livePriceDisplay: livePrice > 0 ? `$${formatDynamicPrice(livePrice)}` : hasFeedError ? 'API Connection Error' : '--',
        liveRawChange: liveChange,
        liveChangeDisplay: `${liveChange >= 0 ? '+' : ''}${liveChange.toFixed(2)}%`,
        liveVolumeDisplay: liveVol,
        effectiveScore,
        effectiveDirection,
        effectiveSentiment,
        isTriggered,
        reasonText: activeSignal?.reasonBreakdown || item.reasonBreakdown
      };
    });
  }, [liveItems, getPriceData, syncedBySymbol, hasFeedError]);

  const filteredAndSortedCoins = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedCoins
      .filter(coin => {
        const matchesSearch =
          !q ||
          coin.name.toLowerCase().includes(q) ||
          coin.base.toLowerCase().includes(q) ||
          coin.pair.toLowerCase().includes(q);
        if (!matchesSearch) return false;
        if (filter === 'Strongest') return coin.isTriggered || coin.effectiveScore >= 80;
        return true;
      })
      .sort((a, b) => {
        if (filter === 'Gainers') return b.liveRawChange - a.liveRawChange;
        if (filter === 'Losers') return a.liveRawChange - b.liveRawChange;
        if (filter === 'Strongest') return b.effectiveScore - a.effectiveScore;
        return 0;
      });
  }, [enrichedCoins, searchQuery, filter]);

  const top50Count = enrichedCoins.length;
  const triggeredSignalsCount = enrichedCoins.filter(c => c.isTriggered).length;
  const underThresholdCount = Math.max(0, top50Count - triggeredSignalsCount);
  const scanTimestampLabel = updatedAt
    ? new Date(updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : 'Syncing...';

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-28 px-4 pt-6 max-w-md mx-auto relative overflow-hidden font-sans">
      {/* Background glow effects */}
      <div className="absolute top-0 right-0 w-80 h-80 bg-emerald-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-20 left-0 w-80 h-80 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />

      {/* Top Header */}
      <div className="flex items-start justify-between mb-3 z-10 relative">
        <div>
          <h1 className="text-xl font-black tracking-tight text-white leading-tight">
            {activeView === 'forward_test'
              ? '24/7 Scanner & Forward-Test Perf'
              : 'Dynamic Market Scanner - Top 50'}
          </h1>
          <p className="text-xs text-blue-400 font-medium mt-1">
            {activeView === 'forward_test'
              ? 'ALL Liquid Perps · 15m F3/F8 · Score ≥ 80 · +12% / -25% 5x'
              : universeCount !== null
                ? `Live Multi-Exchange Universe (${universeCount} USDT pairs) · Top 50 Volume`
                : 'Connecting to live multi-exchange 24hr ticker feed...'}
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0 ml-2">
          <button
            type="button"
            onClick={() => setCurrentScreen('pro-terminal')}
            className="bg-sky-500/20 border border-sky-400/40 text-sky-300 text-xs px-2.5 py-1.5 rounded-xl font-bold hover:bg-sky-500/30 transition-all cursor-pointer whitespace-nowrap"
            title="Open Bookmap Global+ & CoinGlass Pro Desk"
          >
            Bookmap+
          </button>
          <button
            type="button"
            onClick={() => setCurrentScreen('forensics')}
            className="bg-blue-600/20 border border-blue-500/40 text-blue-300 text-xs px-2.5 py-1.5 rounded-xl font-bold hover:bg-blue-600/30 transition-all cursor-pointer"
            title="Open Full Trade Forensics & Indicator Audit"
          >
            Forensics
          </button>
          {activeView === 'top50' && (
            <button
              type="button"
              onClick={handleRescan}
              disabled={isScanning}
              className="bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-xs px-2.5 py-1.5 rounded-xl font-bold flex items-center gap-1.5 hover:bg-emerald-500/25 transition-all cursor-pointer disabled:opacity-60"
              title="Run live Binance market rescan"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
              <span>{isScanning ? 'Scanning...' : 'Rescan'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="grid grid-cols-2 gap-1.5 bg-[#131722] border border-slate-800 rounded-2xl p-1 mb-3.5 z-10 relative">
        <button
          type="button"
          onClick={() => setActiveView('forward_test')}
          className={`min-h-[42px] rounded-xl text-xs font-bold transition-all cursor-pointer ${
            activeView === 'forward_test'
              ? 'bg-blue-600 text-white shadow-md'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          24/7 Forward-Test & Perf
        </button>
        <button
          type="button"
          onClick={() => setActiveView('top50')}
          className={`min-h-[42px] rounded-xl text-xs font-bold transition-all cursor-pointer ${
            activeView === 'top50'
              ? 'bg-blue-600 text-white shadow-md'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          Top 50 Radar
        </button>
      </div>

      {/* Remote Python Quant Engine Connection Status */}
      <div className="mb-3 z-10 relative">
        <PythonEngineStatusBadge />
      </div>

      {/* Live Auto-Trading & Exchange Execution Summary */}
      <button
        type="button"
        onClick={() => setCurrentScreen('autotrade')}
        className="w-full mb-3 z-10 relative bg-[#131722] border border-slate-800 hover:border-blue-500/40 rounded-2xl p-3 text-left transition-colors cursor-pointer"
      >
        <div className="flex items-center justify-between text-xs mb-2">
          <span className="font-bold text-white">
            {activeExchangeInfo?.name || 'Binance Futures'}
            <span className="text-slate-500 font-normal mx-1.5">·</span>
            <span className={activeExchangeInfo?.connected ? 'text-emerald-400' : 'text-amber-300'}>
              {activeExchangeInfo?.connected ? 'Connected' : 'Not Connected'}
            </span>
          </span>
          <span className="text-blue-400 font-semibold whitespace-nowrap">
            {autoExecute ? 'Auto ON' : 'Manage →'}
          </span>
        </div>
        <div className="grid grid-cols-4 gap-2 text-[11px] font-mono tabular-nums pt-2 border-t border-slate-800">
          <div>
            <div className="text-[10px] text-slate-400 font-sans">Invest/Trade</div>
            <div className="font-bold text-white">${investPerTradeUsd.toFixed(0)} ({defaultLeverage}x)</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400 font-sans">TP +12%</div>
            <div className="font-bold text-emerald-400">+${(investPerTradeUsd * 0.12).toFixed(2)}</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400 font-sans">SL -25%</div>
            <div className="font-bold text-rose-400">-${(investPerTradeUsd * 0.25).toFixed(2)}</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400 font-sans">Orders ({connectedCount}/5)</div>
            <div className="font-bold text-white">{orders.filter((o) => o.status !== 'FAILED').length}</div>
          </div>
        </div>
      </button>

      {activeView === 'forward_test' ? (
        <div className="z-10 relative">
          <ForwardTestDashboard />
        </div>
      ) : (
        <>
      {/* Live Stats Summary Card */}
      <div className="bg-[#131722]/90 border border-slate-800 rounded-3xl p-4 mb-3.5 backdrop-blur-md shadow-xl z-10 relative">
        <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-800 text-[10px] text-[#94A3B8]">
          <span className="flex items-center gap-1">
            <Radio className="w-3 h-3 text-emerald-400 animate-pulse" />
            <span>Multi-Exchange Live Feed • Updated {scanTimestampLabel}</span>
          </span>
          <span className="text-emerald-400 font-mono font-bold">ZERO MOCK DATA</span>
        </div>

        <div className="grid grid-cols-4 gap-1.5 text-center">
          <div className="border-r border-slate-800 pr-1">
            <div className="text-[9px] text-[#94A3B8] uppercase tracking-wider font-semibold">Universe</div>
            <div className="text-xs font-black text-white mt-0.5">
              {universeCount !== null ? universeCount.toLocaleString() : '--'}
            </div>
          </div>
          <div className="border-r border-slate-800 pr-1">
            <div className="text-[9px] text-blue-400 uppercase tracking-wider font-semibold">Filtered</div>
            <div className="text-xs font-black text-blue-400 mt-0.5">Top {top50Count || 50}</div>
          </div>
          <div className="border-r border-slate-800 pr-1">
            <div className="text-[9px] text-emerald-400 uppercase tracking-wider font-semibold">Active Bot</div>
            <div className="text-xs font-black text-emerald-400 mt-0.5">{triggeredSignalsCount} Live</div>
          </div>
          <div>
            <div className="text-[9px] text-amber-400 uppercase tracking-wider font-semibold">Standby</div>
            <div className="text-xs font-black text-amber-300 mt-0.5">{underThresholdCount} Radar</div>
          </div>
        </div>
      </div>

      {/* Strict TRIAD_V3 Auto-Signal Automation Banner */}
      <div className="bg-gradient-to-r from-blue-950/40 to-[#131722] border border-blue-500/30 rounded-2xl p-3 mb-4 z-10 relative flex items-center justify-between shadow-lg">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-blue-600/20 border border-blue-500/40 flex items-center justify-center text-blue-400 shrink-0">
            <Bot className="w-4 h-4 text-emerald-400" />
          </div>
          <div>
            <div className="text-[11px] font-bold text-white flex items-center gap-1.5">
              <span>ACSB TRIAD_V3 Engine (≥82/84% · 2/3 DR+BM+CG)</span>
            </div>
            <p className="text-[10px] text-[#94A3B8] leading-tight">
              Synced 1:1 with live 15m/1H/4H scanner ({syncedSignals.length} active • Unlimited).
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setCurrentScreen('signals')}
          className="text-[10px] font-black bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 text-white px-3 py-1.5 rounded-xl transition-all shadow-md shadow-blue-600/30 shrink-0 cursor-pointer flex items-center gap-1"
        >
          <span>Signals Tab</span>
          <ArrowRight className="w-3 h-3" />
        </button>
      </div>

      {/* Search Input & Sorting / Filtering UI Chips */}
      <div className="mb-4 space-y-3 z-10 relative">
        <div className="relative">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#94A3B8]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search Top 50 (e.g. BTC, ETH, SOL, SUI, XRP)..."
            className="w-full bg-[#131722] border border-slate-800 focus:border-blue-500 rounded-2xl py-2.5 pl-10 pr-4 text-xs text-white outline-none transition-all placeholder:text-slate-500"
          />
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          <button
            type="button"
            onClick={() => setFilter('All')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
              filter === 'All'
                ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/30'
                : 'bg-[#131722] border border-slate-800 text-[#94A3B8] hover:text-white'
            }`}
          >
            All Top {top50Count || 50}
          </button>

          <button
            type="button"
            onClick={() => setFilter('Strongest')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
              filter === 'Strongest'
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-lg shadow-amber-500/20'
                : 'bg-[#131722] border border-slate-800 text-[#94A3B8] hover:text-white'
            }`}
          >
            ⚡ Active / Triad ({triggeredSignalsCount})
          </button>

          <button
            type="button"
            onClick={() => setFilter('Gainers')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
              filter === 'Gainers'
                ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 shadow-lg shadow-emerald-500/20'
                : 'bg-[#131722] border border-slate-800 text-[#94A3B8] hover:text-white'
            }`}
          >
            📈 Top Gainers
          </button>

          <button
            type="button"
            onClick={() => setFilter('Losers')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
              filter === 'Losers'
                ? 'bg-rose-500/20 text-rose-400 border border-rose-500/40 shadow-lg shadow-rose-500/20'
                : 'bg-[#131722] border border-slate-800 text-[#94A3B8] hover:text-white'
            }`}
          >
            📉 Top Losers
          </button>
        </div>
      </div>

      {/* Live List of Top 50 Binance USDT Pairs */}
      <div className="space-y-3 z-10 relative">
        {loading && liveItems.length === 0 ? (
          <div className="text-center py-12 text-[#94A3B8] bg-[#131722] border border-slate-800 rounded-3xl">
            <RefreshCw className="w-5 h-5 animate-spin text-blue-400 mx-auto mb-2" />
            <p className="text-xs">Loading live Top 50 USDT pairs from exchanges...</p>
          </div>
        ) : fetchError && liveItems.length === 0 ? (
          <div className="text-center py-10 px-4 text-rose-300 bg-[#131722] border border-rose-500/30 rounded-3xl">
            <p className="text-xs mb-3">{fetchError}</p>
            <button
              type="button"
              onClick={handleRescan}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded-xl text-xs font-bold text-white cursor-pointer"
            >
              Retry Live Scan
            </button>
          </div>
        ) : filteredAndSortedCoins.length === 0 ? (
          <div className="text-center py-12 text-[#94A3B8] bg-[#131722] border border-slate-800 rounded-3xl">
            <p className="text-sm">No pairs found matching "{searchQuery}".</p>
          </div>
        ) : (
          filteredAndSortedCoins.map((coin, index) => {
            const isBull = coin.effectiveSentiment === 'Bullish';

            return (
              <div
                key={coin.symbol}
                className={`bg-[#131722]/95 border rounded-3xl p-4 transition-all shadow-lg group relative overflow-hidden backdrop-blur-md ${
                  coin.isTriggered
                    ? isBull
                      ? 'border-emerald-500/40 hover:border-emerald-500/70 shadow-emerald-500/5'
                      : 'border-rose-500/40 hover:border-rose-500/70 shadow-rose-500/5'
                    : 'border-slate-800 hover:border-slate-700'
                }`}
              >
                {/* Header Row */}
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={`w-11 h-11 rounded-2xl bg-gradient-to-tr ${coin.color} p-[2px] shadow-lg shrink-0 relative`}>
                      <div className="w-full h-full bg-[#0B0E14] rounded-[14px] flex items-center justify-center font-black text-[10px] text-white">
                        {coin.base.slice(0, 5)}
                      </div>
                      <span className="absolute -top-1 -left-1 bg-slate-900 border border-slate-700 text-[9px] font-bold text-slate-300 w-4 h-4 rounded-full flex items-center justify-center">
                        {index + 1}
                      </span>
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-extrabold text-sm text-white truncate">{coin.name}</span>
                        <span className="text-[10px] text-[#94A3B8] font-semibold shrink-0">{coin.pair}</span>
                      </div>
                      <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                        <span className="font-bold text-xs text-slate-200 font-mono">
                          {coin.livePriceDisplay}
                        </span>
                        <span className={`text-[10px] font-bold ${coin.liveRawChange >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {coin.liveChangeDisplay}
                        </span>
                        <span className="text-[9px] text-slate-500">• Vol {coin.liveVolumeDisplay}</span>
                      </div>
                    </div>
                  </div>

                  {/* Live Score */}
                  <div className="text-right shrink-0 ml-2">
                    <div className={`text-base font-black tracking-tight ${
                      isBull
                        ? 'text-emerald-400 drop-shadow-[0_0_8px_rgba(0,230,118,0.35)]'
                        : 'text-rose-400 drop-shadow-[0_0_8px_rgba(255,82,82,0.35)]'
                    }`}>
                      {coin.effectiveScore}% {coin.effectiveSentiment}
                    </div>
                    <div className="text-[10px] text-[#94A3B8] font-medium flex items-center justify-end gap-1 mt-0.5">
                      {isBull ? <TrendingUp className="w-3 h-3 text-emerald-400" /> : <TrendingDown className="w-3 h-3 text-rose-400" />}
                      <span>Live 24H Flow</span>
                    </div>
                  </div>
                </div>

                {/* Real Active Signal Trigger Badge (1:1 synced with Signals tab) */}
                <div className="mb-2.5">
                  {coin.isTriggered ? (
                    <div className={`py-1 px-2.5 rounded-xl text-[10px] font-black flex items-center justify-between ${
                      isBull
                        ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                        : 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                    }`}>
                      <span className="flex items-center gap-1.5">
                        <Zap className="w-3 h-3 animate-pulse" />
                        <span>⚡ ACTIVE ACSB SIGNAL ({coin.effectiveScore}%)</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setCurrentScreen('signals')}
                        className="underline text-[10px] font-bold hover:text-white flex items-center gap-0.5 cursor-pointer"
                      >
                        <span>View Signal</span>
                        <ArrowRight className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="py-1 px-2.5 rounded-xl text-[10px] font-semibold bg-slate-900/60 text-slate-400 border border-slate-800/80 flex items-center justify-between">
                      <span>⏳ Live Radar ({coin.effectiveScore}% score)</span>
                      <span className="text-[9px] text-slate-500">Range Pos {coin.rangePosPct}%</span>
                    </div>
                  )}
                </div>

                {/* Real Market & Indicator Breakdown */}
                <div className="bg-[#0B0E14] border border-slate-800/90 p-2.5 rounded-2xl mb-3 text-[10px] font-mono leading-relaxed">
                  <div className="text-slate-300 font-semibold">{coin.reasonText}</div>
                </div>

                {/* Progress Bar & Real Intraday OHLC/VWAP Trajectory Bars */}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex-1">
                    <div className="w-full bg-[#0B0E14] h-2 rounded-full overflow-hidden p-0.5 border border-slate-800/80">
                      <div
                        className={`h-full rounded-full transition-all ${
                          isBull
                            ? 'bg-gradient-to-r from-emerald-500 to-emerald-400 shadow-[0_0_6px_#00E676]'
                            : 'bg-gradient-to-r from-rose-500 to-rose-400 shadow-[0_0_6px_#FF5252]'
                        }`}
                        style={{ width: `${coin.effectiveScore}%` }}
                      />
                    </div>
                  </div>

                  <div className="flex items-end gap-1 h-5 shrink-0 px-1" title="24H Open/Low/VWAP/High/Last">
                    {coin.sparkline.map((val, idx) => (
                      <div
                        key={idx}
                        className={`w-1 rounded-t-sm ${isBull ? 'bg-emerald-400/80' : 'bg-rose-400/80'}`}
                        style={{ height: `${Math.max(3, (val / 100) * 18)}px` }}
                      />
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => setCurrentScreen('signals')}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white transition-colors cursor-pointer"
                    title="View Signals"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
        </>
      )}
    </div>
  );
};
