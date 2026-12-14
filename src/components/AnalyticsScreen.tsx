import React, { useState } from 'react';
import { 
  BarChart3, TrendingUp, TrendingDown, Search, ArrowRight, 
  Sparkles, Radio, Activity, Filter, Eye, ChevronRight, Zap, Bot,
  RefreshCw, SlidersHorizontal, Flame, Layers, ShieldCheck
} from 'lucide-react';
import { ScreenType } from '../types';
import { TOP_50_SCANNED_COINS, ScannedCoin } from '../data/scannerData';
import { useSignalSync, formatDynamicPrice } from '../context/SignalSyncContext';

interface AnalyticsProps {
  setCurrentScreen: (screen: ScreenType) => void;
  setSelectedCoinForSignal?: (coin: ScannedCoin) => void;
}

export const AnalyticsScreen: React.FC<AnalyticsProps> = ({ setCurrentScreen }) => {
  const { getPriceData, refetchNow } = useSignalSync();
  const [filter, setFilter] = useState<'All' | 'Strongest' | 'Gainers' | 'Losers'>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [scanTimestamp, setScanTimestamp] = useState('Just now');

  const handleRescan = async () => {
    setIsScanning(true);
    await refetchNow();
    setTimeout(() => {
      setIsScanning(false);
      setScanTimestamp('Updated seconds ago');
    }, 600);
  };

  // Overlay real-time Binance price, 24h change %, and 24h volume onto Top 50 pairs
  const liveCoins = TOP_50_SCANNED_COINS.map(coin => {
    const tick = getPriceData(coin.symbol);
    const hasLive = Boolean(tick && tick.price > 0);
    const liveRawChange = tick ? tick.change24h : 0;
    return {
      ...coin,
      hasLive,
      livePriceDisplay: hasLive && tick ? `$${formatDynamicPrice(tick.price)}` : 'Fetching...',
      liveRawChange,
      liveChangeDisplay: tick ? `${liveRawChange >= 0 ? '+' : ''}${liveRawChange.toFixed(2)}%` : '--',
      liveVolumeDisplay: tick?.volume24h || '--'
    };
  });

  // Filter and sort the Top 50 scanned coins
  const filteredAndSortedCoins = liveCoins
    .filter(coin => {
      const q = searchQuery.trim().toLowerCase();
      const matchesSearch =
        !q ||
        coin.name.toLowerCase().includes(q) ||
        coin.symbol.toLowerCase().includes(q);
      if (!matchesSearch) return false;
      if (filter === 'Strongest') {
        return coin.score >= 80;
      }
      return true;
    })
    .sort((a, b) => {
      if (filter === 'Gainers') {
        return b.liveRawChange - a.liveRawChange;
      }
      if (filter === 'Losers') {
        return a.liveRawChange - b.liveRawChange;
      }
      if (filter === 'Strongest') {
        return b.score - a.score;
      }
      return 0; // Default Top 50 ranking
    });

  const totalScanned = 10482;
  const top50Count = TOP_50_SCANNED_COINS.length;
  const triggeredSignalsCount = TOP_50_SCANNED_COINS.filter(c => c.score >= 80).length;
  const underThresholdCount = TOP_50_SCANNED_COINS.filter(c => c.score < 80).length;

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-28 px-4 pt-6 max-w-md mx-auto relative overflow-hidden font-sans">
      {/* Background glow effects */}
      <div className="absolute top-0 right-0 w-80 h-80 bg-emerald-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-20 left-0 w-80 h-80 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />

      {/* Top Header - Exact user required text */}
      <div className="flex items-start justify-between mb-4 z-10 relative">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-black tracking-tight text-white leading-tight">
              Dynamic Market Scanner - Top 50 Opportunities
            </h1>
          </div>
          <p className="text-xs text-blue-400 font-medium mt-1 flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span>Scanning 10,000+ coins using 120+ AI Indicators</span>
          </p>
        </div>
        <button
          onClick={handleRescan}
          className="bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-xs px-2.5 py-1.5 rounded-xl font-bold flex items-center gap-1.5 hover:bg-emerald-500/25 transition-all cursor-pointer shrink-0 ml-2"
          title="Rescan entire market"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
          <span>{isScanning ? 'Scanning...' : 'Live Feed'}</span>
        </button>
      </div>

      {/* Dynamic Scanner Live Stats Summary Card */}
      <div className="bg-[#131722]/90 border border-slate-800 rounded-3xl p-4 mb-3.5 backdrop-blur-md shadow-xl z-10 relative">
        <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-800 text-[10px] text-[#94A3B8]">
          <span className="flex items-center gap-1">
            <Radio className="w-3 h-3 text-emerald-400 animate-pulse" />
            <span>Continuous Multithread Scanner • {scanTimestamp}</span>
          </span>
          <span className="text-emerald-400 font-mono font-bold">120+ Indicators Live</span>
        </div>

        <div className="grid grid-cols-4 gap-1.5 text-center">
          <div className="border-r border-slate-800 pr-1">
            <div className="text-[9px] text-[#94A3B8] uppercase tracking-wider font-semibold">Universe</div>
            <div className="text-xs font-black text-white mt-0.5">{totalScanned.toLocaleString()}</div>
          </div>
          <div className="border-r border-slate-800 pr-1">
            <div className="text-[9px] text-blue-400 uppercase tracking-wider font-semibold">Filtered</div>
            <div className="text-xs font-black text-blue-400 mt-0.5">Top 50</div>
          </div>
          <div className="border-r border-slate-800 pr-1">
            <div className="text-[9px] text-emerald-400 uppercase tracking-wider font-semibold">Verified (≥80%)</div>
            <div className="text-xs font-black text-emerald-400 mt-0.5">{triggeredSignalsCount} Ready</div>
          </div>
          <div>
            <div className="text-[9px] text-amber-400 uppercase tracking-wider font-semibold">Standby (&lt;80%)</div>
            <div className="text-xs font-black text-amber-300 mt-0.5">{underThresholdCount} Idle</div>
          </div>
        </div>
      </div>

      {/* Strict 80% Auto-Signal Automation Banner */}
      <div className="bg-gradient-to-r from-blue-950/40 to-[#131722] border border-blue-500/30 rounded-2xl p-3 mb-4 z-10 relative flex items-center justify-between shadow-lg">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-blue-600/20 border border-blue-500/40 flex items-center justify-center text-blue-400 shrink-0">
            <Bot className="w-4 h-4 text-emerald-400" />
          </div>
          <div>
            <div className="text-[11px] font-bold text-white flex items-center gap-1.5">
              <span>ACSB High-Accuracy Engine (≥80%)</span>
            </div>
            <p className="text-[10px] text-[#94A3B8] leading-tight">
              Only coins reaching 80%+ institutional confluence generate live signals. Below 80% stays in radar standby.
            </p>
          </div>
        </div>
        <button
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
            placeholder="Search Top 50 (e.g. KITE, SOL, PEPE, SUI, TAO)..."
            className="w-full bg-[#131722] border border-slate-800 focus:border-blue-500 rounded-2xl py-2.5 pl-10 pr-4 text-xs text-white outline-none transition-all placeholder:text-slate-500"
          />
        </div>

        {/* UI Chips for Sorting & Filtering */}
        <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          <button
            onClick={() => setFilter('All')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
              filter === 'All'
                ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/30'
                : 'bg-[#131722] border border-slate-800 text-[#94A3B8] hover:text-white'
            }`}
          >
            All Top 50 ({top50Count})
          </button>

          <button
            onClick={() => setFilter('Strongest')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
              filter === 'Strongest'
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-lg shadow-amber-500/20'
                : 'bg-[#131722] border border-slate-800 text-[#94A3B8] hover:text-white'
            }`}
          >
            ⚡ Strongest Signals (80%+) ({triggeredSignalsCount})
          </button>

          <button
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

      {/* List of Top 50 Dynamically Scanned Coins */}
      <div className="space-y-3 z-10 relative">
        {filteredAndSortedCoins.length === 0 ? (
          <div className="text-center py-12 text-[#94A3B8] bg-[#131722] border border-slate-800 rounded-3xl">
            <p className="text-sm">No assets found matching "{searchQuery}".</p>
          </div>
        ) : (
          filteredAndSortedCoins.map((coin, index) => {
            const isBull = coin.sentiment === 'Bullish';
            const isTriggered = coin.score >= 80;

            return (
              <div
                key={coin.id}
                className={`bg-[#131722]/95 border rounded-3xl p-4 transition-all shadow-lg group relative overflow-hidden backdrop-blur-md ${
                  isTriggered 
                    ? isBull 
                      ? 'border-emerald-500/40 hover:border-emerald-500/70 shadow-emerald-500/5' 
                      : 'border-rose-500/40 hover:border-rose-500/70 shadow-rose-500/5'
                    : 'border-slate-800 hover:border-slate-700'
                }`}
              >
                {/* Header Row: Rank, Symbol, Name, Price, Large Percentage Score */}
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-3">
                    <div className={`w-11 h-11 rounded-2xl bg-gradient-to-tr ${coin.color} p-[2px] shadow-lg shrink-0 relative`}>
                      <div className="w-full h-full bg-[#0B0E14] rounded-[14px] flex items-center justify-center font-black text-xs text-white">
                        {coin.symbol}
                      </div>
                      <span className="absolute -top-1 -left-1 bg-slate-900 border border-slate-700 text-[9px] font-bold text-slate-300 w-4 h-4 rounded-full flex items-center justify-center">
                        {index + 1}
                      </span>
                    </div>

                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-extrabold text-sm text-white">{coin.name}</span>
                        <span className="text-[10px] text-[#94A3B8] font-semibold">{coin.pair}</span>
                      </div>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className="font-bold text-xs text-slate-200 font-mono">
                          {coin.livePriceDisplay}
                        </span>
                        <span className={`text-[10px] font-bold ${!coin.hasLive ? 'text-slate-400' : coin.liveRawChange >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {coin.liveChangeDisplay}
                        </span>
                        <span className="text-[9px] text-slate-500">• Vol {coin.liveVolumeDisplay}</span>
                      </div>
                    </div>
                  </div>

                  {/* Prominent Large Percentage Score (Green for Bullish, Red for Bearish) */}
                  <div className="text-right">
                    <div className={`text-base font-black tracking-tight ${
                      isBull 
                        ? 'text-emerald-400 drop-shadow-[0_0_8px_rgba(0,230,118,0.35)]' 
                        : 'text-rose-400 drop-shadow-[0_0_8px_rgba(255,82,82,0.35)]'
                    }`}>
                      {coin.score}% {coin.sentiment}
                    </div>
                    <div className="text-[10px] text-[#94A3B8] font-medium flex items-center justify-end gap-1 mt-0.5">
                      {isBull ? <TrendingUp className="w-3 h-3 text-emerald-400" /> : <TrendingDown className="w-3 h-3 text-rose-400" />}
                      <span>120+ AI Synthesis</span>
                    </div>
                  </div>
                </div>

                {/* Auto Signal Trigger Badge */}
                <div className="mb-2.5">
                  {isTriggered ? (
                    <div className={`py-1 px-2.5 rounded-xl text-[10px] font-black flex items-center justify-between ${
                      isBull 
                        ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30' 
                        : 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                    }`}>
                      <span className="flex items-center gap-1.5">
                        <Zap className="w-3 h-3 animate-pulse" />
                        <span>⚡ ACSB AUTO-SIGNAL GENERATED ({coin.score}% ≥ 80%)</span>
                      </span>
                      <button
                        onClick={() => setCurrentScreen('signals')}
                        className="underline text-[10px] font-bold hover:text-white flex items-center gap-0.5 cursor-pointer"
                      >
                        <span>View Signal</span>
                        <ArrowRight className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="py-1 px-2.5 rounded-xl text-[10px] font-semibold bg-slate-900/60 text-slate-400 border border-slate-800/80 flex items-center justify-between">
                      <span>⏳ Monitoring ({coin.score}% &lt; 80% threshold)</span>
                      <span className="text-[9px] text-slate-500">No signal generated</span>
                    </div>
                  )}
                </div>

                {/* Breakdown of WHY it was chosen (Requested in User Prompt #5) */}
                <div className="bg-[#0B0E14] border border-slate-800/90 p-2.5 rounded-2xl mb-3 text-[10px] font-mono leading-relaxed">
                  <div className="text-slate-400 flex items-center gap-1.5 flex-wrap">
                    <span className="text-slate-200 font-bold">{coin.reasonBreakdown}</span>
                  </div>
                </div>

                {/* Sparkline & Progress Bar Row */}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex-1">
                    <div className="w-full bg-[#0B0E14] h-2 rounded-full overflow-hidden p-0.5 border border-slate-800/80">
                      <div
                        className={`h-full rounded-full transition-all ${
                          isBull 
                            ? 'bg-gradient-to-r from-emerald-500 to-emerald-400 shadow-[0_0_6px_#00E676]' 
                            : 'bg-gradient-to-r from-rose-500 to-rose-400 shadow-[0_0_6px_#FF5252]'
                        }`}
                        style={{ width: `${coin.score}%` }}
                      />
                    </div>
                  </div>

                  {/* Simulated Sparkline Bars */}
                  <div className="flex items-end gap-1 h-5 shrink-0 px-1">
                    {coin.sparkline.map((val, idx) => (
                      <div
                        key={idx}
                        className={`w-1 rounded-t-sm ${isBull ? 'bg-emerald-400/80' : 'bg-rose-400/80'}`}
                        style={{ height: `${(val / 100) * 18}px` }}
                      />
                    ))}
                  </div>

                  <button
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
    </div>
  );
};
