import React, { useMemo } from 'react';
import { Award, TrendingUp, TrendingDown } from 'lucide-react';
import { ScreenType } from '../types';
import { useSignalSync, SyncedSignalItem } from '../context/SignalSyncContext';
import { classifyTradeOutcome } from '../utils/tradeOutcome';

interface LeaderboardProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

interface RankedSignal {
  rank: number;
  signal: SyncedSignalItem;
  roiPct: number;
  pnlUsd: number;
  statusLabel: string;
}

export const LeaderboardScreen: React.FC<LeaderboardProps> = ({ setCurrentScreen }) => {
  const { syncedSignals, closedSignals, getLivePrice } = useSignalSync();

  const rankedSignals = useMemo<RankedSignal[]>(() => {
    const merged = new Map<string, SyncedSignalItem>();
    syncedSignals.forEach(s => merged.set(s.id, s));
    closedSignals.forEach(s => {
      if (!merged.has(s.id)) merged.set(s.id, s);
    });

    const scored = Array.from(merged.values()).map(sig => {
      const outcome = classifyTradeOutcome(sig);
      const livePrice = getLivePrice(sig.symbol);
      const isLong = sig.direction === 'LONG';
      let roiPct = 0;

      if (outcome.isTenPercentWin || outcome.isStrictLoss || outcome.isBreakevenSmall) {
        roiPct = outcome.displayRoiPct;
      } else if (livePrice > 0 && sig.entryPrice > 0) {
        roiPct = ((isLong ? livePrice - sig.entryPrice : sig.entryPrice - livePrice) / sig.entryPrice) * 100 * (sig.leverageNum || 20);
      } else {
        roiPct = outcome.displayRoiPct;
      }

      const pnlUsd = (sig.margin * roiPct) / 100;
      return {
        rank: 0,
        signal: sig,
        roiPct,
        pnlUsd,
        statusLabel: outcome.isPending ? sig.status : outcome.badgeText
      };
    });

    return scored
      .sort((a, b) => b.roiPct - a.roiPct)
      .map((item, idx) => ({ ...item, rank: idx + 1 }));
  }, [syncedSignals, closedSignals, getLivePrice]);

  const podium = rankedSignals.length >= 3 ? [rankedSignals[1], rankedSignals[0], rankedSignals[2]] : [];

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-xl font-extrabold flex items-center gap-2">
            <Award className="w-6 h-6 text-yellow-400" /> Live Performance Rankings
          </h1>
          <p className="text-xs text-[#94A3B8]">Top performing ACSB signals ranked by real-time Binance ROI</p>
        </div>
      </div>

      {rankedSignals.length === 0 ? (
        <div className="bg-[#111827] border border-slate-800 p-6 rounded-3xl text-center">
          <p className="text-sm font-bold text-white mb-1">Syncing Live Signal Performance</p>
          <p className="text-xs text-[#94A3B8] mb-4">
            Rankings populate automatically from active and closed Binance Futures signals.
          </p>
          <button
            type="button"
            onClick={() => setCurrentScreen('signals')}
            className="px-4 py-2.5 bg-blue-600 hover:bg-blue-500 rounded-xl text-xs font-bold text-white cursor-pointer"
          >
            View Live Signals
          </button>
        </div>
      ) : (
        <>
          {/* Top 3 Podium Cards */}
          {podium.length === 3 && (
            <div className="grid grid-cols-3 gap-2 mb-6 pt-3">
              {podium.map((entry) => {
                const isFirst = entry.rank === 1;
                const positive = entry.roiPct >= 0;
                return (
                  <div
                    key={entry.signal.id}
                    onClick={() => setCurrentScreen('signals')}
                    className={`bg-[#111827] border rounded-3xl p-4 text-center relative cursor-pointer ${
                      isFirst ? 'border-amber-400 bg-gradient-to-b from-amber-500/10 to-[#111827] -mt-3' : 'border-slate-800'
                    }`}
                  >
                    <div className="w-9 h-9 mx-auto mb-1.5 rounded-xl bg-blue-600/15 border border-blue-500/30 flex items-center justify-center font-black text-xs text-blue-300">
                      {entry.signal.symbol.replace(/USDT$/, '').slice(0, 4)}
                    </div>
                    <div className="font-extrabold text-xs truncate">{entry.signal.pair}</div>
                    <div className={`text-xs font-black mt-1 ${positive ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {positive ? '+' : ''}{entry.roiPct.toFixed(1)}%
                    </div>
                    <div className="text-[10px] text-[#94A3B8] mt-0.5">
                      {entry.pnlUsd >= 0 ? '+' : '-'}${Math.abs(entry.pnlUsd).toFixed(2)}
                    </div>
                    <div className={`mt-2 text-[10px] font-bold px-2 py-0.5 rounded-full inline-block ${
                      isFirst ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 text-slate-300'
                    }`}>
                      #{entry.rank}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Full Live Signal Performance List */}
          <div className="space-y-3">
            {rankedSignals.map((entry) => {
              const positive = entry.roiPct >= 0;
              return (
                <div
                  key={entry.signal.id}
                  onClick={() => setCurrentScreen('signals')}
                  className="bg-[#111827] border border-slate-800 hover:border-blue-500/40 p-4 rounded-3xl flex items-center justify-between cursor-pointer transition-all"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-8 h-8 rounded-xl bg-slate-800 flex items-center justify-center font-bold text-xs text-amber-400 shrink-0">
                      #{entry.rank}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-extrabold text-sm">{entry.signal.pair}</span>
                        <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${
                          entry.signal.direction === 'LONG' ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'
                        }`}>
                          {entry.signal.direction}
                        </span>
                      </div>
                      <div className="text-[10px] text-[#94A3B8] truncate">
                        {entry.statusLabel} • {entry.signal.timeframe} • Score {entry.signal.score}%
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0 ml-2">
                    <div className={`font-bold text-sm flex items-center justify-end gap-1 ${positive ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {positive ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                      <span>{positive ? '+' : ''}{entry.roiPct.toFixed(1)}% ROI</span>
                    </div>
                    <div className="text-[10px] text-[#94A3B8]">
                      {entry.pnlUsd >= 0 ? '+' : '-'}${Math.abs(entry.pnlUsd).toFixed(2)} PnL
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};
