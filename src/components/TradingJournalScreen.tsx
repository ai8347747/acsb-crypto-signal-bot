import React, { useState, useEffect, useMemo } from 'react';
import { BookOpen, Plus, RefreshCw, Trash2, Zap } from 'lucide-react';
import { ScreenType, JournalEntry } from '../types';
import { useSignalSync, SyncedSignalItem, formatDynamicPrice } from '../context/SignalSyncContext';
import { useTradingSettings } from '../context/TradingSettingsContext';
import { getDhakaDateKey } from '../utils/tradeOutcome';

interface JournalProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

const JOURNAL_STORAGE_KEY = 'acsb_user_journal_v1';

function computeSignalJournalMetrics(sig: SyncedSignalItem, livePrice: number, marginUsd: number) {
  const isLong = sig.direction === 'LONG';
  const entry = sig.entryPrice;
  const hitTargets = sig.targets.filter(t => t.hit);
  const highestTarget = hitTargets.length ? hitTargets[hitTargets.length - 1] : null;
  const exit = sig.stoppedOut
    ? sig.stopLossPrice
    : highestTarget
    ? highestTarget.price
    : livePrice > 0
    ? livePrice
    : entry;

  const movePct = entry > 0 ? ((isLong ? exit - entry : entry - exit) / entry) * 100 : 0;
  const roiPct = movePct * (sig.leverageNum || 5);
  const pnlUsd = (marginUsd * roiPct) / 100;
  const statusLabel = sig.stoppedOut
    ? 'Stopped Out (SL)'
    : highestTarget
    ? `${highestTarget.label} Hit`
    : 'Live Tracking';

  return {
    entry,
    exit,
    roiPct,
    pnlUsd,
    isWin: roiPct >= 0,
    statusLabel
  };
}

export const TradingJournalScreen: React.FC<JournalProps> = () => {
  const { syncedSignals, closedSignals, getLivePrice } = useSignalSync();
  const { investPerTradeUsd } = useTradingSettings();

  const [journal, setJournal] = useState<JournalEntry[]>(() => {
    try {
      const raw = localStorage.getItem(JOURNAL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore storage error
    }
    return [];
  });

  useEffect(() => {
    try {
      localStorage.setItem(JOURNAL_STORAGE_KEY, JSON.stringify(journal));
    } catch {
      // Ignore storage quota error
    }
  }, [journal]);

  const [showAddModal, setShowAddModal] = useState(false);
  const [pair, setPair] = useState('BTCUSDT');
  const [type, setType] = useState<'LONG' | 'SHORT'>('LONG');
  const [entryPrice, setEntryPrice] = useState('');
  const [exitPrice, setExitPrice] = useState('');
  const [notes, setNotes] = useState('');

  const importableSignals = useMemo(() => {
    const existingIds = new Set(journal.map(j => j.id));
    const pool = [...closedSignals, ...syncedSignals.filter(s => s.highestTpHit > 0 || s.stoppedOut)];
    return pool.filter(sig => !existingIds.has(`sig-${sig.id}`));
  }, [closedSignals, syncedSignals, journal]);

  const handleImportBotTrades = () => {
    if (importableSignals.length === 0) return;
    const imported: JournalEntry[] = importableSignals.map(sig => {
      const live = getLivePrice(sig.symbol);
      const m = computeSignalJournalMetrics(sig, live, investPerTradeUsd);
      const hitTargets = sig.targets.filter(t => t.hit);
      const lastHitTs = hitTargets.length > 0 ? hitTargets[hitTargets.length - 1]?.hitAt : undefined;
      const ts = sig.stoppedOutAt || lastHitTs || sig.createdAtMs;
      return {
        id: `sig-${sig.id}`,
        pair: sig.symbol,
        type: sig.direction,
        entryPrice: m.entry,
        exitPrice: m.exit,
        pnlAmount: m.pnlUsd,
        pnlPercent: m.roiPct,
        notes: `${m.statusLabel} • ${sig.leverageLabel} • Margin $${investPerTradeUsd.toFixed(2)} • ${sig.reasonBreakdown || sig.timeframe}`,
        date: getDhakaDateKey(ts),
        status: m.isWin ? 'WIN' : 'LOSS'
      };
    });
    setJournal(prev => [...imported, ...prev]);
  };

  const handleOpenAddModal = () => {
    const lp = getLivePrice(pair);
    if (lp > 0) {
      setEntryPrice(String(lp));
      setExitPrice(String(lp));
    } else {
      setEntryPrice('');
      setExitPrice('');
    }
    setNotes('');
    setShowAddModal(true);
  };

  const handleFillLivePrice = (field: 'entry' | 'exit') => {
    const lp = getLivePrice(pair);
    if (lp > 0) {
      if (field === 'entry') setEntryPrice(String(lp));
      else setExitPrice(String(lp));
    }
  };

  const handleAddJournal = (e: React.FormEvent) => {
    e.preventDefault();
    const entryPriceNum = parseFloat(entryPrice) || 0;
    const exitPriceNum = parseFloat(exitPrice) || 0;
    if (entryPriceNum <= 0 || exitPriceNum <= 0) return;

    const isLong = type === 'LONG';
    const priceDiff = isLong ? exitPriceNum - entryPriceNum : entryPriceNum - exitPriceNum;
    const isWin = priceDiff >= 0;
    const pnlPct = (priceDiff / entryPriceNum) * 100;
    const pnlAmt = pnlPct; // $100 reference margin -> 1% = $1

    const newEntry: JournalEntry = {
      id: 'j-' + Date.now(),
      pair: pair.trim().toUpperCase() || 'BTCUSDT',
      type,
      entryPrice: entryPriceNum,
      exitPrice: exitPriceNum,
      pnlAmount: pnlAmt,
      pnlPercent: pnlPct,
      notes: notes.trim() || 'Trade logged in ACSB journal.',
      date: getDhakaDateKey(),
      status: isWin ? 'WIN' : 'LOSS'
    };

    setJournal(prev => [newEntry, ...prev]);
    setShowAddModal(false);
  };

  const handleDeleteEntry = (id: string) => {
    setJournal(prev => prev.filter(item => item.id !== id));
  };

  const winsCount = journal.filter(j => j.status === 'WIN').length;
  const winRate = journal.length > 0 ? (winsCount / journal.length) * 100 : 0;
  const netPnl = journal.reduce((acc, j) => acc + j.pnlAmount, 0);

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-xl font-extrabold flex items-center gap-2">
            <BookOpen className="w-6 h-6 text-indigo-400" /> Trading Journal
          </h1>
          <p className="text-xs text-[#94A3B8]">Real trade log synced with live Binance executions</p>
        </div>
        <button
          type="button"
          onClick={handleOpenAddModal}
          className="p-2.5 bg-blue-600 hover:bg-blue-500 rounded-xl text-white shadow-md shadow-blue-600/20 cursor-pointer"
          title="Log Trade"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Live Journal Stats */}
      <div className="grid grid-cols-3 gap-2 mb-4">
        <div className="bg-[#111827] border border-slate-800 p-3 rounded-2xl text-center">
          <div className="text-[10px] text-[#94A3B8]">Logged Trades</div>
          <div className="text-sm font-bold text-white mt-0.5">{journal.length}</div>
        </div>
        <div className="bg-[#111827] border border-slate-800 p-3 rounded-2xl text-center">
          <div className="text-[10px] text-[#94A3B8]">Win Rate</div>
          <div className="text-sm font-bold text-emerald-400 mt-0.5">
            {journal.length > 0 ? `${winRate.toFixed(1)}%` : '--'}
          </div>
        </div>
        <div className="bg-[#111827] border border-slate-800 p-3 rounded-2xl text-center">
          <div className="text-[10px] text-[#94A3B8]">Net PnL</div>
          <div className={`text-sm font-bold mt-0.5 ${netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {journal.length > 0 ? `${netPnl >= 0 ? '+' : '-'}$${Math.abs(netPnl).toFixed(2)}` : '$0.00'}
          </div>
        </div>
      </div>

      {/* Sync Real Closed / TP-Hit Signals */}
      {importableSignals.length > 0 && (
        <button
          type="button"
          onClick={handleImportBotTrades}
          className="w-full mb-4 py-3 px-4 bg-emerald-500/15 hover:bg-emerald-500/20 border border-emerald-500/40 rounded-2xl text-xs font-bold text-emerald-300 flex items-center justify-center gap-2 cursor-pointer transition-all"
        >
          <Zap className="w-4 h-4 text-emerald-400" />
          <span>Import {importableSignals.length} Live Bot Outcomes into Journal</span>
        </button>
      )}

      {/* Journal Entries List */}
      <div className="space-y-3">
        {journal.length === 0 ? (
          <div className="bg-[#111827] border border-slate-800 p-6 rounded-3xl text-center">
            <p className="text-sm font-bold text-white mb-1">No trades logged yet</p>
            <p className="text-xs text-[#94A3B8] mb-4">
              Record a trade manually with live Binance prices or import completed ACSB bot signals.
            </p>
            <button
              type="button"
              onClick={handleOpenAddModal}
              className="px-4 py-2.5 bg-blue-600 hover:bg-blue-500 rounded-xl text-xs font-bold text-white cursor-pointer"
            >
              + Log First Trade
            </button>
          </div>
        ) : (
          journal.map((item) => (
            <div key={item.id} className="bg-[#111827] border border-slate-800 p-4 rounded-3xl">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  <span className={`w-8 h-8 rounded-xl flex items-center justify-center font-bold text-xs ${
                    item.status === 'WIN' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                  }`}>
                    {item.status === 'WIN' ? '✓' : '✗'}
                  </span>
                  <div>
                    <div className="font-extrabold text-sm">
                      {item.pair} • <span className={item.type === 'LONG' ? 'text-emerald-400' : 'text-rose-400'}>{item.type}</span>
                    </div>
                    <div className="text-[10px] text-[#94A3B8] font-mono">
                      {item.date} • EP ${formatDynamicPrice(item.entryPrice)} → ${formatDynamicPrice(item.exitPrice)}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <div className="text-right">
                    <div className={`font-bold text-sm ${item.pnlAmount >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {item.pnlAmount >= 0 ? '+' : '-'}${Math.abs(item.pnlAmount).toFixed(2)}
                    </div>
                    <div className="text-[10px] text-[#94A3B8]">({item.pnlPercent >= 0 ? '+' : ''}{item.pnlPercent.toFixed(2)}%)</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteEntry(item.id)}
                    className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                    title="Delete entry"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <p className="text-xs text-slate-300 bg-[#0B1120] p-3 rounded-2xl border border-slate-800/80 mt-2">
                {item.notes}
              </p>
            </div>
          ))
        )}
      </div>

      {/* Add Journal Modal */}
      {showAddModal && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-slate-800 p-6 rounded-3xl w-full max-w-sm">
            <h3 className="text-lg font-bold mb-4">Add Trade to Journal</h3>
            <form onSubmit={handleAddJournal} className="space-y-4">
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Pair</label>
                <input
                  type="text"
                  value={pair}
                  onChange={(e) => setPair(e.target.value.toUpperCase())}
                  placeholder="BTCUSDT"
                  className="w-full bg-[#0B1120] border border-slate-800 rounded-xl p-3 text-sm text-white outline-none"
                  required
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Direction</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setType('LONG')}
                    className={`py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                      type === 'LONG'
                        ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'
                        : 'bg-[#0B1120] border border-slate-800 text-[#94A3B8]'
                    }`}
                  >
                    LONG (Buy)
                  </button>
                  <button
                    type="button"
                    onClick={() => setType('SHORT')}
                    className={`py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                      type === 'SHORT'
                        ? 'bg-rose-500/20 text-rose-400 border border-rose-500/40'
                        : 'bg-[#0B1120] border border-slate-800 text-[#94A3B8]'
                    }`}
                  >
                    SHORT (Sell)
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs text-[#94A3B8]">Entry Price</label>
                    <button
                      type="button"
                      onClick={() => handleFillLivePrice('entry')}
                      className="text-[10px] text-blue-400 hover:underline flex items-center gap-0.5 cursor-pointer"
                    >
                      <RefreshCw className="w-2.5 h-2.5" /> Live
                    </button>
                  </div>
                  <input
                    type="number"
                    step="any"
                    value={entryPrice}
                    onChange={(e) => setEntryPrice(e.target.value)}
                    placeholder="Binance live price"
                    className="w-full bg-[#0B1120] border border-slate-800 rounded-xl p-3 text-sm text-white outline-none"
                    required
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs text-[#94A3B8]">Exit Price</label>
                    <button
                      type="button"
                      onClick={() => handleFillLivePrice('exit')}
                      className="text-[10px] text-blue-400 hover:underline flex items-center gap-0.5 cursor-pointer"
                    >
                      <RefreshCw className="w-2.5 h-2.5" /> Live
                    </button>
                  </div>
                  <input
                    type="number"
                    step="any"
                    value={exitPrice}
                    onChange={(e) => setExitPrice(e.target.value)}
                    placeholder="Exit price"
                    className="w-full bg-[#0B1120] border border-slate-800 rounded-xl p-3 text-sm text-white outline-none"
                    required
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Trade Lessons & Notes</label>
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Entry reason, confluence, and outcome notes..."
                  className="w-full bg-[#0B1120] border border-slate-800 rounded-xl p-3 text-sm text-white outline-none resize-none h-20"
                />
              </div>
              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="flex-1 py-3 bg-slate-800 rounded-xl text-xs font-semibold text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 py-3 bg-blue-600 hover:bg-blue-500 rounded-xl text-xs font-bold text-white shadow-lg shadow-blue-600/30 cursor-pointer"
                >
                  Save Entry
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
