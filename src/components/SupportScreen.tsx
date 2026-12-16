import React, { useState } from 'react';
import { Headphones, MessageSquare, Send, ChevronDown, ChevronUp, ArrowLeft } from 'lucide-react';
import { ScreenType } from '../types';
import { useSignalSync } from '../context/SignalSyncContext';
import { TOP_50_SCANNED_COINS } from '../data/scannerData';

interface SupportProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

const LIVE_FAQ_ITEMS = [
  {
    q: 'Where do ACSB signal prices and hit validations come from?',
    a: 'All prices, 1m historical candle backfills, and real-time EP/TP/SL tracking stream strictly from the public Binance API and WebSocket feed with zero hardcoded or mock prices.'
  },
  {
    q: 'Why does a coin require 85%+ confluence and 1H/4H alignment to generate a signal?',
    a: 'ACSB prioritizes institutional quality over quantity: signals require 1H/4H trend alignment, BTC 1H EMA50/RSI macro filtering, at least 4 of 5 strict confluence checks (EMA 50/200, healthy RSI/divergence without OB/OS traps, MACD crossover, >=1.5x volume spike, S/R bounce/breakout), a 2.0x 1H ATR stop-loss with >=1:2 R:R, and a strict cap of 10 active setups.'
  },
  {
    q: 'How do Telegram instant signal & TP/SL alerts work?',
    a: 'Connect your Telegram Bot Token and destination @channel or numeric Chat ID in the Telegram screen. ACSB dispatches real HTML messages via Telegram Bot API whenever a new signal or TP/SL milestone hits.'
  },
  {
    q: 'Are exchange API keys required to use the scanner and signals?',
    a: 'No. Market scanning, indicator calculation, orderbook depth, Coinbase Premium, Mempool fees, Deribit options, DefiLlama TVL, and live TP/SL tracking work with zero API keys.'
  }
];

export const SupportScreen: React.FC<SupportProps> = ({ setCurrentScreen }) => {
  const { connectedChannel, telegramConnectionStatus } = useSignalSync();
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [sending, setSending] = useState(false);
  const [chatMessages, setChatMessages] = useState<Array<{ sender: string; text: string; time: string }>>([
    {
      sender: 'ACSB Assistant',
      text: 'Ask any question about signals, live Binance metrics, Telegram setup, or risk settings.',
      time: 'Live'
    }
  ]);

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const msg = chatInput.trim();
    if (!msg || sending) return;
    const nowLabel = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setChatMessages(prev => [...prev, { sender: 'You', text: msg, time: nowLabel }]);
    setChatInput('');
    setSending(true);

    try {
      const upper = msg.toUpperCase();
      const matched = TOP_50_SCANNED_COINS.find(
        c => new RegExp(`\\b${c.symbol.toUpperCase()}(?:USDT)?\\b`).test(upper) || upper.includes(c.name.toUpperCase())
      );
      const targetCoin = matched ? `${matched.symbol.toUpperCase()}USDT` : 'BTCUSDT';

      const res = await fetch('/api/ai-analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: msg, coin: targetCoin, timeframe: '1H' })
      });
      if (!res.ok) {
        throw new Error('API Connection Error');
      }
      const data = await res.json();
      setChatMessages(prev => [
        ...prev,
        {
          sender: 'ACSB Assistant',
          text: data?.analysis || 'API Connection Error',
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        }
      ]);
    } catch {
      setChatMessages(prev => [
        ...prev,
        {
          sender: 'ACSB Assistant',
          text: 'API Connection Error',
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        }
      ]);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setCurrentScreen('home')}
            className="w-10 h-10 rounded-2xl bg-[#111827] border border-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer"
            title="Back to Home"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-xl font-extrabold flex items-center gap-2">
              <Headphones className="w-6 h-6 text-purple-400" /> Support Center
            </h1>
            <p className="text-xs text-[#94A3B8]">Live AI Help Desk & Platform FAQs</p>
          </div>
        </div>
      </div>

      {/* Contact cards */}
      <div className="grid grid-cols-2 gap-3 mb-4">
        <div
          onClick={() => setChatOpen(prev => !prev)}
          className={`bg-[#111827] border p-4 rounded-3xl text-center cursor-pointer transition-all ${
            chatOpen ? 'border-purple-500 shadow-lg shadow-purple-500/20' : 'border-slate-800 hover:border-purple-500'
          }`}
        >
          <MessageSquare className="w-8 h-8 text-purple-400 mx-auto mb-2" />
          <div className="font-bold text-sm">Live Assistant</div>
          <div className="text-[10px] text-emerald-400 mt-0.5">
            {chatOpen ? '● Connected' : 'Ask a Question'}
          </div>
        </div>
        <div
          onClick={() => setCurrentScreen('telegram')}
          className="bg-[#111827] border border-slate-800 p-4 rounded-3xl text-center cursor-pointer hover:border-sky-500 transition-all"
        >
          <Send className="w-8 h-8 text-sky-400 mx-auto mb-2" />
          <div className="font-bold text-sm">Telegram Bot</div>
          <div className="text-[10px] text-sky-400 mt-0.5 truncate">
            {telegramConnectionStatus === 'CONNECTED' && connectedChannel
              ? connectedChannel
              : 'Configure Bot API'}
          </div>
        </div>
      </div>

      {/* Inline Live Chat Box */}
      {chatOpen && (
        <div className="bg-[#111827] border border-purple-500/40 rounded-3xl p-4 mb-6 shadow-xl">
          <div className="flex items-center justify-between mb-3 pb-2 border-b border-slate-800">
            <div className="text-xs font-bold text-purple-300 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>ACSB Live Assistant</span>
            </div>
            <button
              type="button"
              onClick={() => setChatOpen(false)}
              className="text-[11px] text-[#94A3B8] hover:text-white cursor-pointer"
            >
              Close
            </button>
          </div>
          <div className="space-y-2 max-h-48 overflow-y-auto mb-3 pr-1">
            {chatMessages.map((m, i) => (
              <div
                key={i}
                className={`p-2.5 rounded-2xl text-xs whitespace-pre-wrap ${
                  m.sender === 'You'
                    ? 'bg-blue-600/20 border border-blue-500/30 text-blue-100 ml-6'
                    : 'bg-[#0B1120] border border-slate-800 text-slate-300 mr-6'
                }`}
              >
                <div className="text-[10px] font-bold text-purple-400 mb-0.5">{m.sender} • {m.time}</div>
                <div>{m.text}</div>
              </div>
            ))}
          </div>
          <form onSubmit={handleSendMessage} className="flex gap-2">
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Ask about a pair, setup, or feature..."
              className="flex-1 bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-purple-500"
            />
            <button
              type="submit"
              disabled={sending}
              className="px-3 py-2 bg-purple-600 hover:bg-purple-500 disabled:opacity-50 rounded-xl text-xs font-bold text-white cursor-pointer"
            >
              {sending ? '...' : 'Send'}
            </button>
          </form>
        </div>
      )}

      {/* FAQs */}
      <h2 className="text-xs font-bold uppercase tracking-wider text-[#94A3B8] mb-3">Frequently Asked Questions</h2>
      <div className="space-y-3">
        {LIVE_FAQ_ITEMS.map((item, idx) => {
          const isOpen = openFaq === idx;
          return (
            <div key={idx} className="bg-[#111827] border border-slate-800 rounded-3xl p-4 overflow-hidden">
              <button
                type="button"
                onClick={() => setOpenFaq(isOpen ? null : idx)}
                className="w-full flex items-center justify-between text-left font-bold text-sm cursor-pointer"
              >
                <span>{item.q}</span>
                {isOpen ? <ChevronUp className="w-4 h-4 text-purple-400 shrink-0 ml-2" /> : <ChevronDown className="w-4 h-4 text-[#94A3B8] shrink-0 ml-2" />}
              </button>
              {isOpen && (
                <p className="text-xs text-[#94A3B8] mt-3 pt-3 border-t border-slate-800 leading-relaxed">
                  {item.a}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
