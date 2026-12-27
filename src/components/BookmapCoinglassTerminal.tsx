import React, { useState } from 'react';
import { ArrowLeft, RefreshCw, Layers, Flame, Radio } from 'lucide-react';
import type { ScreenType } from '../types';
import { BookmapProPanel } from './pro/BookmapProPanel';
import { CoinglassProPanel } from './pro/CoinglassProPanel';

interface BookmapCoinglassTerminalProps {
  setCurrentScreen: (screen: ScreenType) => void;
  initialSymbol?: string;
  onOpenDeltaRiver?: (symbol: string) => void;
}

type ProDeskMode = 'combined' | 'bookmap' | 'coinglass' | 'funding';

const PRESET_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'SUIUSDT'];
const PERIODS = ['5m', '15m', '1h', '4h'];

export const BookmapCoinglassTerminal: React.FC<BookmapCoinglassTerminalProps> = ({
  setCurrentScreen,
  initialSymbol,
  onOpenDeltaRiver
}) => {
  const [symbol, setSymbol] = useState<string>((initialSymbol || 'BTCUSDT').toUpperCase());
  const [customPair, setCustomPair] = useState<string>('');
  const [period, setPeriod] = useState<string>('15m');
  const [mode, setMode] = useState<ProDeskMode>('combined');
  const [refreshTick, setRefreshTick] = useState<number>(0);

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = customPair.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length >= 3) {
      setSymbol(cleaned.endsWith('USDT') ? cleaned : `${cleaned}USDT`);
      setCustomPair('');
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-28 px-3 sm:px-5 pt-4">
      {/* Top Institutional Workspace Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4 pb-3 border-b border-slate-800">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setCurrentScreen('analytics')}
            className="w-8 h-8 rounded-lg bg-[#0F1622] border border-slate-800 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer shrink-0"
            aria-label="Back to Analytics"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-base font-extrabold tracking-tight text-white truncate">
              Bookmap Global+ &amp; CoinGlass Pro Desk
            </h1>
            <p className="text-[11px] font-mono text-slate-400 truncate">
              {symbol} · {period} · Live Order-Book Heatmap, Stops &amp; Icebergs, 2D Liquidation Map &amp; Multi-Exchange Derivatives
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {onOpenDeltaRiver && (
            <button
              type="button"
              onClick={() => onOpenDeltaRiver(symbol)}
              className="px-2.5 py-1.5 rounded-lg bg-[#0F1622] border border-slate-700 hover:border-sky-500/50 text-sky-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Radio className="w-3.5 h-3.5" />
              <span>DeltaRiver</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setRefreshTick((t) => t + 1)}
            className="px-2.5 py-1.5 rounded-lg bg-[#0F1622] border border-slate-700 hover:border-slate-500 text-slate-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh All</span>
          </button>
        </div>
      </div>

      {/* Controls Strip: Pair Picker, Timeframe, View Mode */}
      <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-2.5 mb-4 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-1.5 flex-wrap">
          {PRESET_SYMBOLS.map((sym) => (
            <button
              key={sym}
              type="button"
              onClick={() => setSymbol(sym)}
              className={`px-2.5 py-1 rounded-lg border text-xs font-mono font-bold cursor-pointer whitespace-nowrap shrink-0 ${
                symbol === sym
                  ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                  : 'bg-[#080C12] border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              {sym.replace('USDT', '')}
            </button>
          ))}
          <form onSubmit={handleCustomSubmit} className="flex items-center gap-1 ml-1">
            <input
              type="text"
              value={customPair}
              onChange={(e) => setCustomPair(e.target.value)}
              placeholder="Custom Pair..."
              className="w-28 bg-[#080C12] border border-slate-700 rounded-lg px-2 py-1 text-xs font-mono text-white uppercase outline-none"
            />
            <button
              type="submit"
              className="px-2.5 py-1 rounded-lg bg-sky-500/20 border border-sky-500/40 text-sky-300 text-xs font-bold cursor-pointer whitespace-nowrap shrink-0"
            >
              Load
            </button>
          </form>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1">
            {PERIODS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPeriod(p)}
                className={`px-2 py-1 rounded-md border text-[11px] font-mono font-bold cursor-pointer whitespace-nowrap shrink-0 ${
                  period === p
                    ? 'bg-slate-700 border-slate-500 text-white'
                    : 'bg-[#080C12] border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 bg-[#080C12] border border-slate-800 rounded-lg p-0.5">
            {[
              { id: 'combined' as ProDeskMode, label: 'Combined Desk', icon: null },
              { id: 'bookmap' as ProDeskMode, label: 'Bookmap Global+', icon: Layers },
              { id: 'coinglass' as ProDeskMode, label: 'CoinGlass Pro', icon: Flame },
              { id: 'funding' as ProDeskMode, label: 'Funding Heatmap', icon: null }
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setMode(tab.id)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
                    mode === tab.id
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {Icon && <Icon className="w-3 h-3" />}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Main Institutional Suite Panels */}
      <div className="space-y-6">
        {(mode === 'combined' || mode === 'bookmap') && (
          <BookmapProPanel symbol={symbol} timeframe={period} refreshSignal={refreshTick} />
        )}

        {(mode === 'combined' || mode === 'coinglass' || mode === 'funding') && (
          <CoinglassProPanel
            symbol={symbol}
            period={period}
            sectionMode={mode === 'funding' ? 'funding' : 'full'}
            onSelectSymbol={(nextSym) => setSymbol(nextSym)}
            refreshSignal={refreshTick}
          />
        )}
      </div>
    </div>
  );
};
