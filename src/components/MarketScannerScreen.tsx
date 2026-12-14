import React, { useState, useMemo } from 'react';
import { Search, RefreshCw, TrendingUp, TrendingDown } from 'lucide-react';
import { ScreenType } from '../types';
import { useSignalSync, formatDynamicPrice } from '../context/SignalSyncContext';
import { showMobileSystemNotification } from '../services/notifications';

interface ScannerProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

const SCANNER_COINS = [
  { symbol: 'BTC', name: 'Bitcoin' },
  { symbol: 'ETH', name: 'Ethereum' },
  { symbol: 'BNB', name: 'Binance Coin' },
  { symbol: 'SOL', name: 'Solana' },
  { symbol: 'XRP', name: 'Ripple' },
  { symbol: 'ADA', name: 'Cardano' },
  { symbol: 'DOGE', name: 'Dogecoin' },
  { symbol: 'SUI', name: 'Sui Network' },
  { symbol: 'PEPE', name: 'Pepe' },
  { symbol: 'AVAX', name: 'Avalanche' },
  { symbol: 'LINK', name: 'Chainlink' },
  { symbol: 'NEAR', name: 'NEAR Protocol' }
];

function parseVolUsd(volStr: string): number {
  const num = parseFloat(volStr.replace(/[^0-9.]/g, '')) || 0;
  if (volStr.toUpperCase().includes('B')) return num * 1e9;
  if (volStr.toUpperCase().includes('M')) return num * 1e6;
  if (volStr.toUpperCase().includes('K')) return num * 1e3;
  return num;
}

export const MarketScannerScreen: React.FC<ScannerProps> = ({ setCurrentScreen }) => {
  const { getPriceData, refetchNow, pollError, isConnected, isWebSocketActive } = useSignalSync();
  const [tab, setTab] = useState<'gainers' | 'losers' | 'volume' | 'breakout'>('gainers');
  const [isScanning, setIsScanning] = useState(false);
  const hasFeedError = Boolean(pollError && !isConnected && !isWebSocketActive);

  const enrichedItems = useMemo(() => {
    return SCANNER_COINS.map((coin) => {
      const tick = getPriceData(coin.symbol);
      const priceNum = tick?.price || 0;
      const changeNum = tick ? tick.change24h : 0;
      const volumeStr = tick?.volume24h || '--';
      return {
        symbol: coin.symbol,
        name: coin.name,
        hasTick: Boolean(tick && tick.price > 0),
        priceNum,
        changeNum,
        isUp: changeNum >= 0,
        volumeStr,
        volumeUsd: parseVolUsd(volumeStr)
      };
    });
  }, [getPriceData]);

  const handleRefresh = async () => {
    setIsScanning(true);
    await refetchNow();
    const hotCoin = [...enrichedItems]
      .filter((c) => c.hasTick)
      .sort((a, b) => Math.abs(b.changeNum) - Math.abs(a.changeNum))[0];
    if (hotCoin) {
      const priceLabel = `$${formatDynamicPrice(hotCoin.priceNum)}`;
      const chgLabel = `${hotCoin.changeNum >= 0 ? '+' : ''}${hotCoin.changeNum.toFixed(2)}%`;
      void showMobileSystemNotification({
        title: `⚡ Scanner Alert: ${hotCoin.symbol}/USDT`,
        body: `High Volatility Detected (${chgLabel}) • Live Price: ${priceLabel}`,
        category: 'whale',
        tag: `scanner-${hotCoin.symbol}`
      });
    }
    setTimeout(() => setIsScanning(false), 800);
  };

  const listItems = useMemo(() => {
    const items = [...enrichedItems];
    if (tab === 'gainers') {
      return items.sort((a, b) => b.changeNum - a.changeNum);
    }
    if (tab === 'losers') {
      return items.sort((a, b) => a.changeNum - b.changeNum);
    }
    if (tab === 'volume') {
      return items.sort((a, b) => b.volumeUsd - a.volumeUsd);
    }
    return items.sort((a, b) => Math.abs(b.changeNum) - Math.abs(a.changeNum));
  }, [enrichedItems, tab]);

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-xl font-extrabold flex items-center gap-2">
            <Search className="w-6 h-6 text-blue-400" /> Real-Time Scanner
          </h1>
          <p className="text-xs text-[#94A3B8]">Live Binance public market feed with zero API key needed</p>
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
      <div className={`p-4 rounded-3xl mb-4 flex items-center justify-between border ${
        hasFeedError
          ? 'bg-gradient-to-r from-rose-950/40 to-[#111827] border-rose-500/40'
          : 'bg-gradient-to-r from-emerald-950/40 to-[#111827] border-emerald-500/30'
      }`}>
        <div className="flex items-center gap-3">
          <div className={`w-3 h-3 rounded-full ${hasFeedError ? 'bg-rose-400' : 'bg-emerald-400 animate-pulse'}`} />
          <div>
            <div className={`text-xs font-bold ${hasFeedError ? 'text-rose-400' : 'text-emerald-400'}`}>
              {hasFeedError ? 'API Connection Error' : 'Scanner Engine Active'}
            </div>
            <div className="text-[10px] text-[#94A3B8]">
              {hasFeedError
                ? 'Unable to reach live market APIs. Tap refresh to retry.'
                : 'Streaming real-time Binance, CoinGecko & OKX market ticks'}
            </div>
          </div>
        </div>
        <span className={`text-[10px] px-2.5 py-1 rounded-xl font-semibold border ${
          hasFeedError
            ? 'bg-rose-500/20 text-rose-300 border-rose-500/30'
            : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
        }`}>
          {hasFeedError ? 'ERROR' : 'LIVE 24/7'}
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
          const displayPrice = item.hasTick
            ? `$${formatDynamicPrice(item.priceNum)}`
            : hasFeedError
            ? 'API Connection Error'
            : 'Fetching...';
          const displayChange = item.hasTick
            ? `${item.changeNum >= 0 ? '+' : ''}${item.changeNum.toFixed(2)}%`
            : '--';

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
                    {Math.abs(item.changeNum) >= 3 && (
                      <span className="text-[10px] bg-amber-500/20 text-amber-400 px-1.5 py-0.2 rounded font-semibold">HOT</span>
                    )}
                  </div>
                  <div className="text-xs text-[#94A3B8]">{item.name} • Vol {item.volumeStr}</div>
                </div>
              </div>
              <div className="text-right">
                <div className={`font-bold font-mono ${!item.hasTick && hasFeedError ? 'text-rose-400 text-xs' : 'text-sm'}`}>{displayPrice}</div>
                <div className={`text-xs font-semibold flex items-center justify-end gap-1 ${
                  !item.hasTick ? 'text-slate-400' : item.isUp ? 'text-emerald-400' : 'text-rose-400'
                }`}>
                  {item.hasTick && (item.isUp ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />)}
                  {displayChange}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
