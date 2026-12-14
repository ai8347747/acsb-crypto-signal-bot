import React, { useState } from 'react';
import { Bot, Send, RefreshCw } from 'lucide-react';
import { ScreenType } from '../types';
import { useSignalSync, formatDynamicPrice } from '../context/SignalSyncContext';

interface AiProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

function detectTargetCoin(input: string): string {
  const lower = input.toLowerCase();
  if (lower.includes('eth')) return 'ETHUSDT';
  if (lower.includes('sol')) return 'SOLUSDT';
  if (lower.includes('bnb')) return 'BNBUSDT';
  if (lower.includes('xrp')) return 'XRPUSDT';
  if (lower.includes('ada')) return 'ADAUSDT';
  if (lower.includes('doge')) return 'DOGEUSDT';
  if (lower.includes('sui')) return 'SUIUSDT';
  if (lower.includes('pepe')) return 'PEPEUSDT';
  if (lower.includes('vet')) return 'VETUSDT';
  return 'BTCUSDT';
}

export const AiAnalysisScreen: React.FC<AiProps> = ({ setCurrentScreen }) => {
  const { syncedSignals, prices } = useSignalSync();
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [chatHistory, setChatHistory] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([
    {
      role: 'assistant',
      text: 'Hello! I am **AmtolaWhale AI**, your professional crypto trading assistant powered by live Binance market data. \n\nHow can I help you today? You can try commands like `/btc`, `/eth`, `/signals`, `/whales`, `/feargreed`, `/smc`, or ask for a live analysis of any coin.'
    }
  ]);

  const handleSendCommand = async (e?: React.FormEvent, customText?: string) => {
    if (e) e.preventDefault();
    const textToSend = customText || query;
    if (!textToSend.trim()) return;

    const userMessage = textToSend;
    const lower = userMessage.toLowerCase();
    setChatHistory(prev => [...prev, { role: 'user', text: userMessage }]);
    setQuery('');
    setLoading(true);

    try {
      const targetCoin = detectTargetCoin(userMessage);
      const res = await fetch('/api/ai-analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: userMessage, coin: targetCoin, timeframe: '4H' })
      });
      const data = await res.json();
      let reply: string = data.analysis || 'Live analysis unavailable right now.';

      if (lower.includes('/signals') || lower === 'signals') {
        if (syncedSignals.length > 0) {
          const top = syncedSignals.slice(0, 3);
          const listStr = top
            .map(s => {
              const tp1 = s.targets[0]?.priceFormatted || 'N/A';
              const tp3 = s.targets[2]?.priceFormatted || 'N/A';
              return `• **${s.pair}** (${s.direction} • ${s.score}%)\n  Entry: ${s.entryRange} | TP1: $${tp1} | TP3: $${tp3} | SL: $${s.stopLossFormatted}`;
            })
            .join('\n\n');
          reply = `🚀 **LIVE ACTIVE SIGNALS (${syncedSignals.length} Total):**\n\n${listStr}\n\n⚠ Trade with proper risk management.`;
        }
      } else if (lower.includes('/whales') || lower.includes('/feargreed')) {
        const liveTicks = Object.values(prices).filter(t => t && t.price > 0);
        const greenCount = liveTicks.filter(t => t.change24h >= 0).length;
        const breadth = liveTicks.length > 0 ? Math.round((greenCount / liveTicks.length) * 100) : 50;
        const topMovers = [...liveTicks]
          .sort((a, b) => Math.abs(b.change24h) - Math.abs(a.change24h))
          .slice(0, 3)
          .map(t => `• **${t.symbol}**: $${formatDynamicPrice(t.price)} (${t.change24h >= 0 ? '+' : ''}${t.change24h.toFixed(2)}% 24H | Vol ${t.volume24h})`)
          .join('\n');
        reply = `📊 **Live Binance Market Breadth & Volatility:**\n\n- **Market Breadth:** ${breadth}/100 (${greenCount}/${liveTicks.length} pairs positive 24H)\n\n**Top High-Volume Movers:**\n${topMovers || 'Syncing live Binance feed...'}\n\n⚠ Based strictly on live public Binance spot data.`;
      }

      setChatHistory(prev => [...prev, { role: 'assistant', text: reply }]);
    } catch {
      setChatHistory(prev => [...prev, { role: 'assistant', text: 'Error connecting to AmtolaWhale AI engine. Please try again.\n\n⚠ This is not financial advice. Trade with proper risk management.' }]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-28 px-4 pt-6 max-w-md mx-auto flex flex-col justify-between">
      {/* Header */}
      <div>
        <div className="flex items-center justify-between mb-4">
          <div>
            <h1 className="text-xl font-extrabold flex items-center gap-2">
              <Bot className="w-6 h-6 text-purple-400" /> AmtolaWhale AI
            </h1>
            <p className="text-xs text-[#94A3B8]">Professional Crypto Analyst & Intelligence Bot</p>
          </div>
          <span className="bg-purple-500/20 text-purple-300 text-xs px-2.5 py-1 rounded-xl font-bold border border-purple-500/30">
            ONLINE 24/7
          </span>
        </div>

        {/* Quick Command Pills */}
        <div className="flex gap-2 overflow-x-auto pb-2 mb-4 scrollbar-none">
          {['/btc', '/eth', '/signals', '/whales', '/portfolio', '/feargreed', '/smc', '/help'].map((cmd) => (
            <button
              key={cmd}
              onClick={() => handleSendCommand(undefined, cmd)}
              className="bg-[#111827] border border-purple-500/30 hover:border-purple-500 px-3 py-1.5 rounded-xl text-xs font-bold text-purple-300 whitespace-nowrap cursor-pointer"
            >
              {cmd}
            </button>
          ))}
        </div>

        {/* Chat Stream */}
        <div className="space-y-4 mb-20 overflow-y-auto">
          {chatHistory.map((msg, idx) => (
            <div
              key={idx}
              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[90%] p-4 rounded-3xl text-xs leading-relaxed whitespace-pre-wrap ${
                  msg.role === 'user'
                    ? 'bg-blue-600 text-white rounded-br-none shadow-lg shadow-blue-600/20'
                    : 'bg-[#111827] border border-slate-800 text-slate-200 rounded-bl-none shadow-xl'
                }`}
              >
                {msg.text}
              </div>
            </div>
          ))}
          {loading && (
            <div className="bg-[#111827] border border-slate-800 p-4 rounded-3xl text-xs text-[#94A3B8] flex items-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin text-purple-400" />
              <span>AmtolaWhale AI analyzing order blocks & whale data...</span>
            </div>
          )}
        </div>
      </div>

      {/* Input Form */}
      <form onSubmit={(e) => handleSendCommand(e)} className="fixed bottom-20 left-0 right-0 max-w-md mx-auto px-4 bg-[#0B1120]/95 backdrop-blur-md py-3 flex gap-2 z-40 border-t border-slate-800">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Ask AmtolaWhale AI or type /btc, /signals..."
          className="flex-1 bg-[#111827] border border-slate-800 rounded-2xl px-4 py-3 text-xs text-white outline-none focus:border-purple-500"
        />
        <button
          type="submit"
          className="bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 px-4 py-3 rounded-2xl text-white font-bold flex items-center justify-center shadow-lg shadow-purple-600/30 cursor-pointer"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
};
