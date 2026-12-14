import React, { useState, useEffect, useMemo } from 'react';
import { 
  PieChart, ArrowUpRight, AlertTriangle, Lock, Clock, Radio, RotateCcw, TrendingUp, TrendingDown
} from 'lucide-react';
import { ScreenType } from '../types';
import { 
  useSignalSync, 
  formatElapsedPeriod, 
  formatDynamicPrice, 
  computeLevelRoiPct,
  SyncedTradeStatus 
} from '../context/SignalSyncContext';

interface PortfolioProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const PortfolioScreen: React.FC<PortfolioProps> = ({ setCurrentScreen }) => {
  const {
    syncedSignals,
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

  // 1-second live clock for the Elapsed Time / Period Counter on every signal card
  useEffect(() => {
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const sourceSignals = useMemo(() => {
    if (portfolioFilter === 'profit10') return todayProfit10Signals;
    if (portfolioFilter === 'loss10') return todayLoss10Signals;
    return syncedSignals;
  }, [portfolioFilter, syncedSignals, todayProfit10Signals, todayLoss10Signals]);

  // Compute live signals PnL & exact ROI math from sourceSignals + real-time Binance prices
  const computedSignals = useMemo(() => {
    return sourceSignals.map(sig => {
      const rawLive = getLivePrice(sig.symbol);
      const hasLivePrice = rawLive > 0;
      const livePrice = rawLive;
      const priceData = getPriceData(sig.symbol);
      const isLong = sig.direction === 'LONG';

      // Exact ROI Formula:
      // LONG:  ROI % = ((Live Price - Entry Price) / Entry Price) * Leverage * 100
      // SHORT: ROI % = ((Entry Price - Live Price) / Entry Price) * Leverage * 100
      // If STOPPED OUT, lock ROI at the stoppedOutRoiPct
      const rawPriceDiffPct = hasLivePrice && sig.entryPrice > 0
        ? isLong
          ? (livePrice - sig.entryPrice) / sig.entryPrice
          : (sig.entryPrice - livePrice) / sig.entryPrice
        : 0;

      const hitTpRois = sig.targets
        .filter(t => t.hit)
        .map(t => t.hitRoiPct ?? t.expectedRoiPct);
      const maxHitTpRoi = hitTpRois.length > 0 ? Math.max(...hitTpRois) : 0;

      const roiPct = sig.stoppedOut && sig.stoppedOutRoiPct !== undefined
        ? sig.stoppedOutRoiPct
        : sig.isClosedHistory && maxHitTpRoi > 0
        ? maxHitTpRoi
        : hasLivePrice
        ? rawPriceDiffPct * sig.leverageNum * 100
        : maxHitTpRoi;

      // Exact PnL Formula:
      // PnL = (Margin * ROI) / 100
      const pnlUsd = (sig.margin * roiPct) / 100;

      return {
        ...sig,
        hasLivePrice,
        livePrice,
        tickDirection: priceData?.tickDirection || 'none',
        roiPct,
        pnlUsd,
        maxHitTpRoi,
        positionSize: sig.margin * sig.leverageNum
      };
    });
  }, [sourceSignals, getLivePrice, getPriceData]);

  // Status Pill Styling for MONITORING, TP1..TP5 HIT ✅, STOPPED OUT
  const getStatusPillConfig = (status: SyncedTradeStatus) => {
    if (status === 'STOPPED OUT') {
      return {
        label: 'STOPPED OUT ❌',
        classes: 'bg-rose-500 text-white shadow-rose-500/30'
      };
    }
    if (status.startsWith('TP')) {
      return {
        label: status,
        classes: 'bg-emerald-500 text-slate-950 shadow-emerald-500/30 font-black'
      };
    }
    return {
      label: 'MONITORING',
      classes: 'bg-blue-500/15 text-blue-400 border border-blue-500/40'
    };
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-28 px-4 pt-6 max-w-md mx-auto relative overflow-hidden font-sans">
      {/* Background glow effects */}
      <div className="absolute top-0 right-0 w-80 h-80 bg-emerald-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-20 left-0 w-80 h-80 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />

      {/* Clean Top Header: "Real-Time Portfolio" + "LIVE WS" pulsing green dot */}
      <div className="flex items-center justify-between mb-5 z-10 relative">
        <div>
          <h1 className="text-xl font-black tracking-tight text-white flex items-center gap-2">
            <PieChart className="w-6 h-6 text-emerald-400" /> Real-Time Portfolio
          </h1>
          <p className="text-xs text-[#94A3B8]">GitHub Live Viewer • Binance WS & Exact ROI Math</p>
        </div>

        {/* LIVE WS Badge with Pulsing Green Dot */}
        <div className={`flex items-center gap-2 text-xs px-2.5 py-1.5 rounded-xl font-bold font-mono border shrink-0 ${
          isWebSocketActive || isConnected
            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
            : pollError
            ? 'bg-rose-500/15 border-rose-500/30 text-rose-400'
            : 'bg-amber-500/15 border-amber-500/30 text-amber-400'
        }`}>
          <span className="relative flex h-2.5 w-2.5">
            {(isWebSocketActive || isConnected) && (
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
            )}
            <span className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
              isWebSocketActive || isConnected ? 'bg-emerald-400' : pollError ? 'bg-rose-400' : 'bg-amber-400'
            }`} />
          </span>
          <span>{isWebSocketActive ? 'LIVE WS' : isConnected ? 'LIVE REST' : pollError ? 'API ERROR' : 'CONNECTING'}</span>
        </div>
      </div>

      {/* GitHub Sync Error Banner if raw GitHub fetch fails */}
      {gitHubSyncError && (
        <div className="bg-rose-500/10 border border-rose-500/30 rounded-2xl p-3 mb-4 flex items-center justify-between text-xs text-rose-300 z-10 relative">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>GitHub sync error: {gitHubSyncError}</span>
          </div>
          <button
            onClick={() => resetSyncedSignals()}
            className="px-2.5 py-1 bg-rose-500/20 hover:bg-rose-500/30 rounded-lg font-bold text-rose-200 cursor-pointer shrink-0 ml-2"
          >
            Retry
          </button>
        </div>
      )}

      {/* Graceful Error Banner if live market API connection drops */}
      {pollError && !isWebSocketActive && !isConnected && (
        <div className="bg-rose-500/10 border border-rose-500/30 rounded-2xl p-3 mb-4 flex items-center justify-between text-xs text-rose-300 z-10 relative">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span className="font-bold">{pollError}</span>
          </div>
          <button
            onClick={() => refetchNow()}
            className="px-2.5 py-1 bg-rose-500/20 hover:bg-rose-500/30 rounded-lg font-bold text-rose-200 cursor-pointer shrink-0 ml-2"
          >
            Retry
          </button>
        </div>
      )}

      {/* Filter Chips: All Live / Today 10%+ Profit / Today 10%+ Loss */}
      <div className="grid grid-cols-3 gap-2 mb-4 z-10 relative">
        <button
          type="button"
          onClick={() => setPortfolioFilter('all')}
          className={`px-2 py-2 rounded-2xl text-[11px] font-bold border transition-all cursor-pointer truncate ${
            portfolioFilter === 'all'
              ? 'bg-blue-600/20 border-blue-500/50 text-blue-300 shadow-sm'
              : 'bg-[#131722] border-slate-800 text-[#94A3B8] hover:text-white'
          }`}
        >
          All Live ({syncedSignals.length})
        </button>
        <button
          type="button"
          onClick={() => setPortfolioFilter('profit10')}
          className={`px-2 py-2 rounded-2xl text-[11px] font-bold border transition-all cursor-pointer flex items-center justify-center gap-1 truncate ${
            portfolioFilter === 'profit10'
              ? 'bg-emerald-500/20 border-emerald-500/60 text-emerald-300 shadow-sm'
              : 'bg-[#131722] border-slate-800 text-[#94A3B8] hover:text-emerald-300'
          }`}
        >
          <TrendingUp className="w-3 h-3 shrink-0" />
          <span className="truncate">10%+ ({todayProfit10Signals.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setPortfolioFilter('loss10')}
          className={`px-2 py-2 rounded-2xl text-[11px] font-bold border transition-all cursor-pointer flex items-center justify-center gap-1 truncate ${
            portfolioFilter === 'loss10'
              ? 'bg-rose-500/20 border-rose-500/60 text-rose-300 shadow-sm'
              : 'bg-[#131722] border-slate-800 text-[#94A3B8] hover:text-rose-300'
          }`}
        >
          <TrendingDown className="w-3 h-3 shrink-0" />
          <span className="truncate">-10%+ ({todayLoss10Signals.length})</span>
        </button>
      </div>

      {/* Live Trade Monitor Section (All or Filtered Today 10%+ Coins) */}
      <div className="space-y-3.5 z-10 relative">
        <div className="flex items-center justify-between text-xs text-[#94A3B8] px-1">
          <span className="font-bold text-slate-200 flex items-center gap-1.5">
            <Radio className={`w-3.5 h-3.5 animate-pulse ${
              portfolioFilter === 'profit10'
                ? 'text-emerald-400'
                : portfolioFilter === 'loss10'
                ? 'text-rose-400'
                : 'text-emerald-400'
            }`} />
            <span>
              {portfolioFilter === 'profit10'
                ? `Today 10%+ Profit (${computedSignals.length})`
                : portfolioFilter === 'loss10'
                ? `Today 10%+ Loss (${computedSignals.length})`
                : `Live Trade Monitor (${computedSignals.length})`}
            </span>
          </span>
          <button
            onClick={() => resetSyncedSignals()}
            disabled={isSyncingGitHub}
            className="text-[10px] text-slate-300 hover:text-white font-mono flex items-center gap-1 cursor-pointer disabled:opacity-60"
            title="Sync latest signals from GitHub signals-state.json"
          >
            <RotateCcw className={`w-3 h-3 ${isSyncingGitHub ? 'animate-spin text-emerald-400' : ''}`} />
            <span>{isSyncingGitHub ? 'Syncing...' : 'Reset / Sync'}</span>
          </button>
        </div>

        {computedSignals.length === 0 ? (
          <div className="bg-[#131722]/90 border border-slate-800 rounded-3xl p-6 text-center shadow-xl">
            <div className="text-sm font-bold text-white mb-1">
              {isSyncingGitHub
                ? 'Syncing Signals from GitHub...'
                : portfolioFilter === 'profit10'
                ? 'No Coins Hit 10%+ Profit Today'
                : portfolioFilter === 'loss10'
                ? 'No Coins Hit 10%+ Loss Today'
                : 'No Active Signals on GitHub'}
            </div>
            <p className="text-xs text-[#94A3B8] mb-4">
              {portfolioFilter !== 'all'
                ? 'No signals created today (00:00–23:59 local time) currently meet this 10%+ ROI threshold.'
                : 'Displaying active signals directly from data/signals-state.json (auto-refreshes every 30s).'}
            </p>
            <div className="flex items-center justify-center gap-2">
              {portfolioFilter !== 'all' ? (
                <button
                  onClick={() => setPortfolioFilter('all')}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                >
                  View All Live Signals
                </button>
              ) : (
                <button
                  onClick={() => setCurrentScreen('signals')}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                >
                  Open Signals Tab
                </button>
              )}
              <button
                onClick={() => resetSyncedSignals()}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-[#0B0E14] border border-slate-700 text-slate-300 hover:text-white cursor-pointer"
              >
                Sync Now
              </button>
            </div>
          </div>
        ) : (
          computedSignals.map((sig) => {
          const isLong = sig.direction === 'LONG';
          const isProfit = sig.roiPct >= 0;
          const pill = getStatusPillConfig(sig.status);
          const elapsedPeriod = formatElapsedPeriod(sig.createdAtMs, nowMs);

          return (
            <div
              key={sig.id}
              className={`bg-[#131722]/95 border rounded-3xl p-4 transition-all shadow-xl backdrop-blur-md relative overflow-hidden ${
                sig.highestTpHit > 0 && !sig.stoppedOut
                  ? 'border-emerald-500/50 shadow-emerald-500/10'
                  : sig.stoppedOut
                  ? 'border-rose-500/50 shadow-rose-500/10'
                  : 'border-slate-800 hover:border-slate-700'
              }`}
            >
              {/* Top row: Coin name, LONG/SHORT 20X badge, Timeframe, Status Pill */}
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-black text-sm text-white font-mono">{sig.pair}</span>
                  <span className={`text-[10px] px-2 py-0.5 rounded font-black uppercase ${
                    isLong ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                  }`}>
                    {sig.direction} {sig.leverageNum}X
                  </span>
                  <span className="text-[10px] text-[#94A3B8]">{sig.timeframe}</span>
                  {sig.entryHit && (
                    <span className="text-[9px] px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-black">
                      EP HIT 🎯
                    </span>
                  )}
                  {sig.isClosedHistory && (
                    <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-700/60 text-slate-300 border border-slate-600/50 font-black">
                      CLOSED TODAY
                    </span>
                  )}
                </div>

                {/* Dynamic Status Pill */}
                <span className={`text-[10px] px-2.5 py-1 rounded-xl font-black font-mono shadow-md shrink-0 ${pill.classes}`}>
                  {pill.label}
                </span>
              </div>

              {/* Auto-Synced Source + Live Elapsed Period Counter */}
              <div className="flex items-center justify-between text-[10px] font-mono mb-2.5 px-1">
                <span className="text-emerald-400/90 font-semibold flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  <span>Binance Public Feed</span>
                </span>
                <span className="text-blue-300 font-bold flex items-center gap-1 bg-blue-500/10 border border-blue-500/20 px-2 py-0.5 rounded-lg">
                  <Clock className="w-3 h-3 text-blue-400" />
                  <span>Period: {elapsedPeriod}</span>
                </span>
              </div>

              {/* Live Price Section + Math Inset Box */}
              <div className="bg-[#0B0E14] border border-slate-800 p-3 rounded-2xl mb-3">
                <div className="flex items-center justify-between mb-1">
                  <div className="flex items-center gap-1.5">
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-500" />
                    </span>
                    <span className="text-[10px] font-bold tracking-wider text-rose-400 uppercase font-mono">
                      LIVE PRICE (BINANCE)
                    </span>
                  </div>

                  <div className="text-[10px] text-[#94A3B8] font-mono text-right">
                    <div>Entry: ${formatDynamicPrice(sig.entryPrice)}</div>
                    <div className="text-[9px] text-slate-400">
                      {isLong
                        ? `High Since Signal: $${formatDynamicPrice(sig.highestPriceSinceSignal || sig.livePrice)}`
                        : `Low Since Signal: $${formatDynamicPrice(sig.lowestPriceSinceSignal || sig.livePrice)}`}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <div className={`text-xl font-black font-mono tracking-tight transition-colors ${
                    !sig.hasLivePrice
                      ? pollError && !isConnected && !isWebSocketActive
                        ? 'text-rose-400 text-sm'
                        : 'text-slate-400 text-base'
                      : sig.tickDirection === 'up'
                      ? 'text-emerald-400'
                      : sig.tickDirection === 'down'
                      ? 'text-rose-400'
                      : 'text-white'
                  }`}>
                    {sig.hasLivePrice
                      ? `$${formatDynamicPrice(sig.livePrice)}`
                      : pollError && !isConnected && !isWebSocketActive
                      ? 'API Connection Error'
                      : 'Fetching...'}
                  </div>

                  {/* Live ROI & PnL */}
                  <div className="text-right">
                    <div className={`text-base font-black font-mono ${!sig.hasLivePrice && !sig.stoppedOut && !sig.isClosedHistory ? 'text-slate-400' : isProfit ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {sig.hasLivePrice || sig.stoppedOut || sig.isClosedHistory ? `${isProfit ? '+' : ''}${sig.roiPct.toFixed(2)}% ROI` : '--'}
                    </div>
                    <div className={`text-xs font-bold font-mono ${!sig.hasLivePrice && !sig.stoppedOut && !sig.isClosedHistory ? 'text-slate-400' : isProfit ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {sig.hasLivePrice || sig.stoppedOut || sig.isClosedHistory ? `${isProfit ? '+' : ''}$${sig.pnlUsd.toFixed(2)} PnL` : '--'}
                    </div>
                    {!sig.stoppedOut && sig.maxHitTpRoi >= 10 && sig.roiPct < 10 && (
                      <div className="text-[9px] font-bold font-mono text-emerald-300">
                        Peak TP: +{sig.maxHitTpRoi.toFixed(1)}%
                      </div>
                    )}
                  </div>
                </div>

                {/* Dark Inset Math Box showing exact ROI formula string */}
                <div className="text-[9px] text-slate-400 font-mono mt-2 pt-1.5 border-t border-slate-800/70 flex items-center justify-between gap-2">
                  <span className="truncate">
                    {!sig.hasLivePrice
                      ? pollError && !isConnected && !isWebSocketActive
                        ? 'API Connection Error'
                        : 'Waiting for live market price tick...'
                      : isLong
                      ? `ROI = ((${formatDynamicPrice(sig.livePrice)} - ${formatDynamicPrice(sig.entryPrice)}) / ${formatDynamicPrice(sig.entryPrice)}) * ${sig.leverageNum}x * 100`
                      : `ROI = ((${formatDynamicPrice(sig.entryPrice)} - ${formatDynamicPrice(sig.livePrice)}) / ${formatDynamicPrice(sig.entryPrice)}) * ${sig.leverageNum}x * 100`}
                  </span>
                  <span className="text-slate-300 font-bold shrink-0">Margin: ${sig.margin.toFixed(0)}</span>
                </div>
              </div>

              {/* Multi-Level Target Tracking Grid: TP1 to TP5 + Stop Loss (3x2 grid) */}
              <div className="grid grid-cols-3 gap-1.5 bg-[#0B0E14]/90 p-2.5 rounded-2xl border border-slate-800/80 mb-3 text-center font-mono text-[10px]">
                {sig.targets.map((tp) => {
                  const targetRoiPct = computeLevelRoiPct(sig.direction, sig.entryPrice, tp.price, sig.leverageNum);
                  return (
                    <div
                      key={tp.level}
                      className={`rounded-xl py-1.5 px-1 transition-colors border ${
                        tp.hit
                          ? 'bg-emerald-500/15 border-emerald-500/40'
                          : 'bg-slate-900/40 border-slate-800/60'
                      }`}
                    >
                      <div className="text-[#94A3B8] flex items-center justify-center gap-0.5 text-[9px]">
                        <span>{tp.label}</span>
                        {tp.hit && <span>✅</span>}
                      </div>
                      <div className={`font-black mt-0.5 truncate ${tp.hit ? 'text-emerald-400' : 'text-emerald-400/80'}`}>
                        ${tp.priceFormatted}
                      </div>
                      <div className={`text-[9px] font-bold ${tp.hit ? 'text-emerald-300' : 'text-slate-400'}`}>
                        {targetRoiPct >= 0 ? '+' : ''}{targetRoiPct.toFixed(1)}%
                      </div>
                    </div>
                  );
                })}

                {/* Stop Loss Cell */}
                {(() => {
                  const slRoiPct = computeLevelRoiPct(sig.direction, sig.entryPrice, sig.stopLossPrice, sig.leverageNum);
                  return (
                    <div
                      className={`rounded-xl py-1.5 px-1 transition-colors border ${
                        sig.stoppedOut
                          ? 'bg-rose-500/20 border-rose-500/50'
                          : 'bg-rose-950/15 border-rose-500/20'
                      }`}
                    >
                      <div className="text-[#94A3B8] flex items-center justify-center gap-0.5 text-[9px]">
                        <span>Stop Loss</span>
                        {sig.stoppedOut && <span>❌</span>}
                      </div>
                      <div className={`font-black mt-0.5 truncate ${sig.stoppedOut ? 'text-rose-400' : 'text-rose-400/85'}`}>
                        ${sig.stopLossFormatted}
                      </div>
                      <div className="text-[9px] font-bold text-rose-400/80">
                        {slRoiPct.toFixed(1)}%
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Bottom Row: Simulated Margin, Position Size, and View Signal Card link */}
              <div className="flex items-center justify-between text-[11px] text-[#94A3B8] font-mono">
                <span>Margin: ${sig.margin.toFixed(2)} • Size: ${sig.positionSize.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                <button
                  onClick={() => setCurrentScreen('signals')}
                  className="text-blue-400 hover:text-blue-300 font-bold flex items-center gap-1 cursor-pointer"
                >
                  <span>View Signal Card</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })
        )}
      </div>

      {/* Exchange API Keys Integration Callout Banner */}
      <div className="mt-6 bg-[#131722]/80 border border-slate-800 rounded-3xl p-4 z-10 relative">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0 mt-0.5">
            <Lock className="w-4 h-4" />
          </div>
          <div className="flex-1">
            <div className="text-xs font-extrabold text-white flex items-center gap-1.5">
              <span>Automate with Read-Only API Keys</span>
              <span className="text-[9px] bg-emerald-500/20 text-emerald-400 px-1.5 py-0.2 rounded font-bold">Safe</span>
            </div>
            <p className="text-[10px] text-[#94A3B8] mt-1 leading-relaxed">
              Connect your Read-Only API keys for real-time portfolio tracking. Withdrawal permissions are NOT required.
            </p>
            <button
              onClick={() => setCurrentScreen('settings')}
              className="mt-2.5 text-xs font-bold text-blue-400 hover:text-blue-300 flex items-center gap-1 cursor-pointer"
            >
              <span>Configure Exchange API Keys in Settings →</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
