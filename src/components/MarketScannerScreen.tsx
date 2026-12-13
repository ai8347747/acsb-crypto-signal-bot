import React, { useState, useMemo } from 'react';
import { Search, RefreshCw, TrendingUp, TrendingDown } from 'lucide-react';
import { ScreenType } from '../types';
import { MARKET_OVERVIEW } from '../data/mockData';
import { useSignalSync, formatDynamicPrice } from '../context/SignalSyncContext';
import { showMobileSystemNotification } from '../services/notifications';

interface ScannerProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

function parseChangePct(changeStr: string): number {
  const num = parseFloat(changeStr.replace(/[^0-9.-]/g, ''));
  return isNaN(num) ? 0 : num;
}

function parseVolUsd(volStr: string): number {
  const num = parseFloat(volStr.replace(/[^0-9.]/g, '')) || 0;
  if (volStr.toUpperCase().includes('B')) return num * 1e9;
  if (volStr.toUpperCase().includes('M')) return num * 1e6;
  return num;
}

export const MarketScannerScreen: React.FC<ScannerProps> = ({ setCurrentScreen }) => {
  const { getPriceData } = useSignalSync();
  const [tab, setTab] = useState<'gainers' | 'losers' | 'volume' | 'breakout'>('gainers');
  const [isScanning, setIsScanning] = useState(false);

  const handleRefresh = () => {
    setIsScanning(true);
    const hotCoin = [...MARKET_OVERVIEW]
      .sort((a, b) => Math.abs(parseChangePct(b.change)) - Math.abs(parseChangePct(a.change)))[0];
    if (hotCoin) {
      const liveTick = getPriceData(hotCoin.symbol);
      const priceLabel =
        liveTick && liveTick.price > 0 ? `$${formatDynamicPrice(liveTick.price)}` : hotCoin.price;
      const chgLabel =
        liveTick && liveTick.source !== 'Initial'
          ? `${liveTick.change24h >= 0 ? '+' : ''}${liveTick.change24h.toFixed(2)}%`
          : hotCoin.change;
      void showMobileSystemNotification({
        title: `⚡ Scanner Alert: ${hotCoin.symbol}/USDT`,
        body: `High Volatility Detected (${chgLabel}) • Live Price: ${priceLabel}`,
        category: 'whale',
        tag: `scanner-${hotCoin.symbol}`
      });
    }
    setTimeout(() => setIsScanning(false), 1200);
  };

  const listItems = useMemo(() => {
    const items = [...MARKET_OVERVIEW];
    if (tab === 'gainers') {
      return items.sort((a, b) => parseChangePct(b.change) - parseChangePct(a.change));
    }
    if (tab === 'losers') {
      return items.sort((a, b) => parseChangePct(a.change) - parseChangePct(b.change));
    }
    if (tab === 'volume') {
      return items.sort((a, b) => parseVolUsd(b.volume) - parseVolUsd(a.volume));
    }
    return items.sort((a, b) => Math.abs(parseChangePct(b.change)) - Math.abs(parseChangePct(a.change)));
  }, [tab]);

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-xl font-extrabold flex items-center gap-2">
            <Search className="w-6 h-6 text-blue-400" /> Real-Time Scanner
          </h1>
          <p className="text-xs text-[#94A3B8]">Auto-scanning 45+ exchanges for breakout setups</p>
        </div>
        <button
          onClick={handleRefresh}
          className="p-2.5 rounded-xl bg-[#111827] border border-slate-800 text-[#94A3B8] hover:text-white transition-all cursor-pointer"
          title="Rescan markets"
        >
          <RefreshCw className={`w-4 h-4 ${isScanning ? 'animate-spin text-emerald-400' : ''}`} />
        </button>
      </div>

      {/* Status banner */}
      <div className="bg-gradient-to-r from-emerald-950/40 to-[#111827] border border-emerald-500/30 p-4 rounded-3xl mb-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-3 h-3 rounded-full bg-emerald-400 animate-pulse" />
          <div>
            <div className="text-xs font-bold text-emerald-400">Scanner Engine Active</div>
            <div className="text-[10px] text-[#94A3B8]">Last scan: 2 seconds ago • 1,420 pairs monitored</div>
          </div>
        </div>
        <span className="text-[10px] bg-emerald-500/20 text-emerald-300 px-2.5 py-1 rounded-xl font-semibold border border-emerald-500/30">
          Auto 24/7
        </span>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-4 gap-2 mb-4">
        {[
          { id: 'gainers', label: 'Top Gainers' },
          { id: 'losers', label: 'Top Losers' },
          { id: 'volume', label: 'Volume' },
          { id: 'breakout', label: 'Breakouts' },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id as 'gainers' | 'losers' | 'volume' | 'breakout')}
            className={`py-2 px-1 text-[11px] font-bold rounded-xl transition-all cursor-pointer ${
              tab === t.id
                ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/20'
                : 'bg-[#111827] border border-slate-800 text-[#94A3B8] hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* List */}
      <div className="space-y-3">
        {listItems.map((item) => {
          const liveTick = getPriceData(item.symbol);
          const displayPrice =
            liveTick && liveTick.source !== 'Initial' && liveTick.price > 0
              ? `$${formatDynamicPrice(liveTick.price)}`
              : item.price;

          return (
            <div
              key={item.symbol}
              onClick={() => setCurrentScreen('signals')}
              className="bg-[#111827] border border-slate-800 p-4 rounded-3xl flex items-center justify-between cursor-pointer hover:border-blue-500/50 transition-all"
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-blue-600/10 border border-blue-500/20 flex items-center justify-center font-bold text-blue-400">
                  {item.symbol[0]}
                </div>
                <div>
                  <div className="font-extrabold text-sm flex items-center gap-2">
                    <span>{item.symbol}/USDT</span>
                    <span className="text-[10px] bg-amber-500/20 text-amber-400 px-1.5 py-0.2 rounded font-semibold">HOT</span>
                  </div>
                  <div className="text-xs text-[#94A3B8]">{item.name} • Vol {item.volume}</div>
                </div>
              </div>
              <div className="text-right">
                <div className="font-bold text-sm font-mono">{displayPrice}</div>
                <div className={`text-xs font-semibold flex items-center justify-end gap-1 ${item.isUp ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {item.isUp ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                  {item.change}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
