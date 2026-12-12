import React, { useState } from 'react';
import { ArrowLeft, TrendingUp, ShieldCheck, Copy, CheckCircle2, Bot, Share2, MessageSquare, Send } from 'lucide-react';
import { ScreenType, CryptoSignal } from '../types';

interface DetailProps {
  signal: CryptoSignal;
  setCurrentScreen: (screen: ScreenType) => void;
}

export const SignalDetailsScreen: React.FC<DetailProps> = ({ signal, setCurrentScreen }) => {
  const [copied, setCopied] = useState(false);
  const [comment, setComment] = useState('');
  const [commentsList, setCommentsList] = useState([
    { user: 'CryptoKing99', text: 'In this trade with 10x leverage. Looking extremely solid!', time: '10m ago' },
    { user: 'AlphaTrader', text: 'TP1 achieved successfully! Moving SL to entry.', time: '2m ago' }
  ]);

  const handleCopy = async () => {
    const text = `ACSB Signal Details: ${signal.type} ${signal.pair}\nEntry: ${signal.entryZone}\nTP1: ${signal.tp1}\nTP2: ${signal.tp2}\nTP3: ${signal.tp3}\nSL: ${signal.stopLoss}`;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
      } finally {
        document.body.removeChild(textarea);
      }
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleAddComment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!comment.trim()) return;
    setCommentsList([{ user: 'AmtolaWhale (You)', text: comment, time: 'Just now' }, ...commentsList]);
    setComment('');
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <button
          onClick={() => setCurrentScreen('signals')}
          className="flex items-center gap-1.5 text-xs text-[#94A3B8] hover:text-white bg-[#111827] px-3.5 py-2 rounded-xl border border-slate-800"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Signals
        </button>
        <button
          onClick={handleCopy}
          className="flex items-center gap-1.5 text-xs text-blue-400 bg-blue-600/10 border border-blue-500/30 px-3.5 py-2 rounded-xl hover:bg-blue-600/20"
        >
          {copied ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
          <span>{copied ? 'Copied' : 'Copy Signal'}</span>
        </button>
      </div>

      {/* Pair Header Card */}
      <div className="bg-[#111827] border border-slate-800 p-5 rounded-3xl mb-4 shadow-xl">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-blue-600/20 border border-blue-500/40 flex items-center justify-center font-bold text-lg text-blue-400">
              {signal.pair.substring(0, 3)}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-black">{signal.pair}</h1>
                <span className={`text-xs px-2.5 py-0.5 rounded font-bold uppercase ${
                  signal.type === 'BUY' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                }`}>
                  {signal.type}
                </span>
              </div>
              <p className="text-xs text-[#94A3B8]">{signal.exchange} • {signal.category} • {signal.timeframe}</p>
            </div>
          </div>
          <div className="text-right">
            <div className="text-sm font-bold text-emerald-400">{signal.confidenceScore}% Confidence</div>
            <div className="text-[10px] text-amber-400 font-semibold mt-0.5">🟢 Risk: {signal.riskLevel}</div>
          </div>
        </div>

        {/* TradingView Simulated Chart Box */}
        <div className="bg-[#0B1120] border border-slate-800 rounded-2xl p-4 h-52 relative overflow-hidden flex flex-col justify-between mb-4">
          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span className="font-bold text-white">TradingView Pro Chart ({signal.pair})</span>
            <span className="text-emerald-400 font-semibold">+4.85% (24H)</span>
          </div>

          {/* Simulated Candlestick Chart SVG / Visual */}
          <div className="absolute inset-x-0 bottom-6 h-32 flex items-end justify-around px-4 opacity-75">
            {[40, 55, 45, 65, 60, 75, 70, 85, 80, 95, 90, 110, 105, 125, 130].map((h, i) => (
              <div key={i} className="flex flex-col items-center gap-1">
                <div className={`w-1.5 ${i % 2 === 0 ? 'bg-emerald-400' : 'bg-emerald-500'}`} style={{ height: `${h}px` }} />
              </div>
            ))}
          </div>

          <div className="z-10 flex items-center justify-between text-[11px] text-[#94A3B8] pt-2 border-t border-slate-800">
            <span>MA(25): 94,120</span>
            <span className="text-blue-400">RSI(14): 64.2</span>
            <span>Vol: $42.8B</span>
          </div>
        </div>

        {/* Price Targets Grid */}
        <div className="grid grid-cols-2 gap-3 mb-4">
          <div className="bg-[#0B1120] p-3.5 rounded-2xl border border-slate-800">
            <div className="text-xs text-[#94A3B8]">Entry Zone</div>
            <div className="text-sm font-bold text-white mt-1">{signal.entryZone}</div>
          </div>
          <div className="bg-[#0B1120] p-3.5 rounded-2xl border border-slate-800">
            <div className="text-xs text-[#94A3B8]">Stop Loss (SL)</div>
            <div className="text-sm font-bold text-rose-400 mt-1">{signal.stopLoss}</div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 mb-4">
          <div className="bg-[#0B1120] p-3 rounded-2xl border border-slate-800 text-center">
            <div className="text-[10px] text-[#94A3B8]">Take Profit 1</div>
            <div className="text-xs font-bold text-emerald-400 mt-1">{signal.tp1}</div>
          </div>
          <div className="bg-[#0B1120] p-3 rounded-2xl border border-slate-800 text-center">
            <div className="text-[10px] text-[#94A3B8]">Take Profit 2</div>
            <div className="text-xs font-bold text-emerald-400 mt-1">{signal.tp2}</div>
          </div>
          <div className="bg-[#0B1120] p-3 rounded-2xl border border-slate-800 text-center">
            <div className="text-[10px] text-[#94A3B8]">Take Profit 3</div>
            <div className="text-xs font-bold text-emerald-400 mt-1">{signal.tp3}</div>
          </div>
        </div>

        {/* AI Analysis Breakdown */}
        <div className="bg-blue-600/10 border border-blue-500/30 p-4 rounded-2xl mb-4">
          <div className="flex items-center gap-2 mb-2">
            <Bot className="w-4 h-4 text-emerald-400" />
            <span className="text-xs font-bold text-white">AI Neural Prediction</span>
          </div>
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            Strong institutional accumulation detected near support. Order book imbalance favors bulls by 78%. Recommended risk allocation: 2-3% of portfolio margin.
          </p>
        </div>

        {/* Action Button */}
        <button
          onClick={() => setCurrentScreen('scanner')}
          className="w-full py-4 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-600 text-white font-bold rounded-2xl shadow-xl shadow-blue-600/30 flex items-center justify-center gap-2 cursor-pointer"
        >
          <span>Open Trade on {signal.exchange}</span>
          <TrendingUp className="w-5 h-5" />
        </button>
      </div>

      {/* Community Comments Section */}
      <div className="bg-[#111827] border border-slate-800 p-4 rounded-3xl">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-bold uppercase tracking-wider flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-blue-400" /> Trader Discussions ({commentsList.length})
          </h3>
        </div>

        <form onSubmit={handleAddComment} className="flex gap-2 mb-4">
          <input
            type="text"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Share your trade thought..."
            className="flex-1 bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none"
          />
          <button type="submit" className="bg-blue-600 hover:bg-blue-500 px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1 cursor-pointer">
            <Send className="w-3.5 h-3.5" />
          </button>
        </form>

        <div className="space-y-3">
          {commentsList.map((c, i) => (
            <div key={i} className="bg-[#0B1120] p-3 rounded-2xl border border-slate-800/80">
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-bold text-blue-400">{c.user}</span>
                <span className="text-[10px] text-[#94A3B8]">{c.time}</span>
              </div>
              <p className="text-xs text-slate-300">{c.text}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
