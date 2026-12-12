import React, { useState } from 'react';
import { BookOpen, Plus, CheckCircle2, XCircle } from 'lucide-react';
import { ScreenType, JournalEntry } from '../types';
import { INITIAL_JOURNAL } from '../data/mockData';

interface JournalProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const TradingJournalScreen: React.FC<JournalProps> = ({ setCurrentScreen }) => {
  const [journal, setJournal] = useState<JournalEntry[]>(INITIAL_JOURNAL);
  const [showAddModal, setShowAddModal] = useState(false);
  const [pair, setPair] = useState('SOLUSDT');
  const [type, setType] = useState<'LONG' | 'SHORT'>('LONG');
  const [entryPrice, setEntryPrice] = useState('190');
  const [exitPrice, setExitPrice] = useState('198');
  const [notes, setNotes] = useState('Clean swing setup following AI signal.');

  const handleAddJournal = (e: React.FormEvent) => {
    e.preventDefault();
    const entryPriceNum = parseFloat(entryPrice) || 0;
    const exitPriceNum = parseFloat(exitPrice) || 0;
    if (entryPriceNum <= 0 || exitPriceNum <= 0) return;

    const isLong = type === 'LONG';
    const priceDiff = isLong ? exitPriceNum - entryPriceNum : entryPriceNum - exitPriceNum;
    const isWin = priceDiff >= 0;
    const pnlPct = (priceDiff / entryPriceNum) * 100;
    const pnlAmt = priceDiff * 10;

    const newEntry: JournalEntry = {
      id: 'j-' + Date.now(),
      pair: pair.trim().toUpperCase() || 'BTCUSDT',
      type,
      entryPrice: entryPriceNum,
      exitPrice: exitPriceNum,
      pnlAmount: pnlAmt,
      pnlPercent: pnlPct,
      notes: notes.trim() || 'Trade logged in ACSB journal.',
      date: new Date().toISOString().split('T')[0],
      status: isWin ? 'WIN' : 'LOSS'
    };

    setJournal([newEntry, ...journal]);
    setShowAddModal(false);
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-xl font-extrabold flex items-center gap-2">
            <BookOpen className="w-6 h-6 text-indigo-400" /> Trading Journal
          </h1>
          <p className="text-xs text-[#94A3B8]">Record trades, lessons & win/loss statistics</p>
        </div>
        <button
          onClick={() => setShowAddModal(true)}
          className="p-2.5 bg-blue-600 hover:bg-blue-500 rounded-xl text-white shadow-md shadow-blue-600/20 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Journal Entries List */}
      <div className="space-y-3">
        {journal.map((item) => (
          <div key={item.id} className="bg-[#111827] border border-slate-800 p-4 rounded-3xl">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className={`w-8 h-8 rounded-xl flex items-center justify-center font-bold text-xs ${
                  item.status === 'WIN' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                }`}>
                  {item.status === 'WIN' ? '✓' : '✗'}
                </span>
                <div>
                  <div className="font-extrabold text-sm">{item.pair} • <span className={item.type === 'LONG' ? 'text-emerald-400' : 'text-rose-400'}>{item.type}</span></div>
                  <div className="text-[10px] text-[#94A3B8]">{item.date}</div>
                </div>
              </div>

              <div className="text-right">
                <div className={`font-bold text-sm ${item.pnlAmount >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {item.pnlAmount >= 0 ? '+' : '-'}${Math.abs(item.pnlAmount).toFixed(2)}
                </div>
                <div className="text-[10px] text-[#94A3B8]">({item.pnlPercent >= 0 ? '+' : ''}{item.pnlPercent.toFixed(2)}%)</div>
              </div>
            </div>

            <p className="text-xs text-slate-300 bg-[#0B1120] p-3 rounded-2xl border border-slate-800/80 mt-2">
              "{item.notes}"
            </p>
          </div>
        ))}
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
                  onChange={(e) => setPair(e.target.value)}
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
                  <label className="block text-xs text-[#94A3B8] mb-1">Entry Price</label>
                  <input
                    type="number"
                    step="any"
                    value={entryPrice}
                    onChange={(e) => setEntryPrice(e.target.value)}
                    className="w-full bg-[#0B1120] border border-slate-800 rounded-xl p-3 text-sm text-white outline-none"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#94A3B8] mb-1">Exit Price</label>
                  <input
                    type="number"
                    step="any"
                    value={exitPrice}
                    onChange={(e) => setExitPrice(e.target.value)}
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
                  className="w-full bg-[#0B1120] border border-slate-800 rounded-xl p-3 text-sm text-white outline-none resize-none h-20"
                />
              </div>
              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="flex-1 py-3 bg-slate-800 rounded-xl text-xs font-semibold text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 py-3 bg-blue-600 hover:bg-blue-500 rounded-xl text-xs font-bold text-white shadow-lg shadow-blue-600/30"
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
