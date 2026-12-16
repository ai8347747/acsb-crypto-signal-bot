import React, { useState } from 'react';
import { Bot, Send, RefreshCw } from 'lucide-react';
import { ScreenType } from '../types';
import { useSignalSync, formatDynamicPrice } from '../context/SignalSyncContext';
import { TOP_50_SCANNED_COINS } from '../data/scannerData';

interface AiProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

function detectTargetCoin(input: string, livePriceSymbols: string[]): string {
  const upper = input.toUpperCase();

  // Check explicit slash command like /avax or /hbar or pair like AVAX/USDT or AVAXUSDT
  const explicitMatch = upper.match(/(?:^|\s|\/)([A-Z0-9]{2,10})(?:\/?USDT)?(?:\b|$)/);
  const allBases = new Set<string>(TOP_50_SCANNED_COINS.map(c => c.symbol.toUpperCase()));
  livePriceSymbols.forEach(sym => {
    allBases.add(sym.replace(/USDT$|USD$/i, '').toUpperCase());
  });

  if (explicitMatch && allBases.has(explicitMatch[1])) {
    return `${explicitMatch[1]}USDT`;
  }

  for (const coin of TOP_50_SCANNED_COINS) {
    const symRegex = new RegExp(`\\b${coin.symbol.toUpperCase()}(?:USDT)?\\b`);
    if (symRegex.test(upper) || upper.includes(coin.name.toUpperCase())) {
      return `${coin.symbol.toUpperCase()}USDT`;
    }
  }

  return 'BTCUSDT';
}

export const AiAnalysisScreen: React.FC<AiProps> = ({ setCurrentScreen }) => {
  const { syncedSignals, closedSignals, prices, getLivePrice, pollError, isConnected, isWebSocketActive } = useSignalSync();
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [chatHistory, setChatHistory] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([
    {
      role: 'assistant',
      text: 'Hello! I am **AmtolaWhale AI**, your professional crypto trading assistant powered by live Binance market data. \n\nHow can I help you today? You can try commands like `/btc`, `/eth`, `/avax`, `/signals`, `/portfolio`, `/whales`, `/feargreed`, `/smc`, or `/help`.'
    }
  ]);

  const handleSendCommand = async (e?: React.FormEvent, customText?: string) => {
    if (e) e.preventDefault();
    const textToSend = (customText ?? query).trim();
    if (!textToSend || loading) return;

    const userMessage = textToSend;
    const lower = userMessage.toLowerCase();
    setChatHistory(prev => [...prev, { role: 'user', text: userMessage }]);
    if (!customText) setQuery('');
    setLoading(true);

    try {
      if (lower === '/help' || lower === 'help') {
        const helpText = [
          '🤖 **AmtolaWhale AI — Available Commands:**',
          '',
          '• `/btc`, `/eth`, `/sol`, `/avax`, or any Top-50 coin — Live institutional analysis (1H/4H EMA, RSI, ATR, S/R)',
          '• `/signals` — View currently active 85%+ institutional signals & TP/SL levels',
          '• `/portfolio` — Live ROI & active/closed position breakdown from your synced portfolio',
          '• `/whales` or `/feargreed` — Live market breadth & top 24H high-volume movers',
          '• `/smc` — Smart Money Concepts (Order Blocks, FVG & liquidity sweep) analysis'
        ].join('\n');
        setChatHistory(prev => [...prev, { role: 'assistant', text: helpText }]);
        return;
      }

      if (lower === '/portfolio' || lower === 'portfolio') {
        if (syncedSignals.length === 0 && closedSignals.length === 0) {
          setChatHistory(prev => [
            ...prev,
            {
              role: 'assistant',
              text: '📊 **Live Portfolio Summary:**\n\nNo active or closed synced signals yet. Open the Signals tab or wait for the next 85%+ institutional setup.'
            }
          ]);
          return;
        }
        const activeRows = syncedSignals.map(sig => {
          const live = getLivePrice(sig.symbol);
          const refPrice = live > 0 ? live : sig.entryPrice;
          const rawPct = sig.entryPrice > 0
            ? (sig.direction === 'LONG'
                ? (refPrice - sig.entryPrice) / sig.entryPrice
                : (sig.entryPrice - refPrice) / sig.entryPrice) * sig.leverageNum * 100
            : 0;
          return { sig, live, rawPct };
        });
        const avgRoi = activeRows.length
          ? activeRows.reduce((acc, r) => acc + r.rawPct, 0) / activeRows.length
          : 0;
        const tpHits = syncedSignals.filter(s => s.highestTpHit > 0).length;
        const preview = activeRows
          .slice(0, 5)
          .map(
            r =>
              `• **${r.sig.pair}** (${r.sig.direction} ${r.sig.leverageNum}x) — ${
                r.live > 0 ? `$${formatDynamicPrice(r.live)}` : 'Price syncing'
              } (${r.rawPct >= 0 ? '+' : ''}${r.rawPct.toFixed(1)}% ROI | ${r.sig.status})`
          )
          .join('\n');
        const reply = `📊 **Live Synced Portfolio (${syncedSignals.length} Active, ${closedSignals.length} Closed):**\n\n• **Avg Active ROI:** ${avgRoi >= 0 ? '+' : ''}${avgRoi.toFixed(2)}%\n• **Active TP Hits:** ${tpHits}/${syncedSignals.length}\n\n${preview || 'No active positions.'}`;
        setChatHistory(prev => [...prev, { role: 'assistant', text: reply }]);
        return;
      }

      if (lower === '/signals' || lower === 'signals') {
        if (syncedSignals.length > 0) {
          const top = syncedSignals.slice(0, 5);
          const listStr = top
            .map(s => {
              const tp1 = s.targets[0]?.priceFormatted || 'N/A';
              const tp3 = s.targets[2]?.priceFormatted || 'N/A';
              return `• **${s.pair}** (${s.direction} • ${s.score}%)\n  Entry: ${s.entryRange} | TP1: $${tp1} | TP3: $${tp3} | SL: $${s.stopLossFormatted}`;
            })
            .join('\n\n');
          setChatHistory(prev => [
            ...prev,
            {
              role: 'assistant',
              text: `🚀 **LIVE ACTIVE SIGNALS (${syncedSignals.length} Total):**\n\n${listStr}\n\n⚠ Trade with proper risk management.`
            }
          ]);
          return;
        }
      }

      if (lower === '/whales' || lower === '/feargreed') {
        const liveTicks = Object.values(prices).filter(t => t && t.price > 0);
        if (liveTicks.length === 0) {
          const msg = pollError && !isConnected && !isWebSocketActive
            ? 'API Connection Error'
            : 'Market feed is still connecting. Please try again in a few seconds.';
          setChatHistory(prev => [...prev, { role: 'assistant', text: msg }]);
          return;
        }
        const greenCount = liveTicks.filter(t => t.change24h >= 0).length;
        const breadth = Math.round((greenCount / liveTicks.length) * 100);
        const topMovers = [...liveTicks]
          .sort((a, b) => Math.abs(b.change24h) - Math.abs(a.change24h))
          .slice(0, 4)
          .map(t => `• **${t.symbol}**: $${formatDynamicPrice(t.price)} (${t.change24h >= 0 ? '+' : ''}${t.change24h.toFixed(2)}% 24H | Vol ${t.volume24h})`)
          .join('\n');
        setChatHistory(prev => [
          ...prev,
          {
            role: 'assistant',
            text: `📊 **Live Market Breadth & Volatility:**\n\n- **Market Breadth:** ${breadth}/100 (${greenCount}/${liveTicks.length} pairs positive 24H)\n\n**Top High-Volume Movers:**\n${topMovers}\n\n⚠ Based strictly on live public market data.`
          }
        ]);
        return;
      }

      const targetCoin = detectTargetCoin(userMessage, Object.keys(prices));
      const res = await fetch('/api/ai-analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: userMessage, coin: targetCoin, timeframe: '4H' })
      });
      if (!res.ok) {
        throw new Error('API Connection Error');
      }
      const data = await res.json();
      const reply: string = data.analysis || 'API Connection Error';
      setChatHistory(prev => [...prev, { role: 'assistant', text: reply }]);
    } catch {
      setChatHistory(prev => [...prev, { role: 'assistant', text: 'API Connection Error' }]);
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
              type="button"
              disabled={loading}
              onClick={() => handleSendCommand(undefined, cmd)}
              className="bg-[#111827] border border-purple-500/30 hover:border-purple-500 disabled:opacity-50 px-3 py-1.5 rounded-xl text-xs font-bold text-purple-300 whitespace-nowrap cursor-pointer"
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
          disabled={loading}
          className="bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 disabled:opacity-50 px-4 py-3 rounded-2xl text-white font-bold flex items-center justify-center shadow-lg shadow-purple-600/30 cursor-pointer"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
};
