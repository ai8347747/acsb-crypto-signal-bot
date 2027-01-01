import React, { useState, useEffect, useMemo } from 'react';
import {
  ArrowLeft, TrendingUp, ShieldCheck, Copy, CheckCircle2, Bot, MessageSquare, Send,
  Award, Activity, BarChart3, Scale, Check, XCircle, Zap
} from 'lucide-react';
import { ScreenType, CryptoSignal } from '../types';
import { useSignalSync, formatDynamicPrice } from '../context/SignalSyncContext';
import { useTradingSettings } from '../context/TradingSettingsContext';

interface DetailProps {
  signal: CryptoSignal | null;
  setCurrentScreen: (screen: ScreenType) => void;
}

interface InstitutionalMetrics {
  symbol: string;
  binancePrice: number;
  coinbasePrice: number;
  spreadUsd: number;
  premiumPct: number;
  coinbaseBias: string;
  takerBuyRatio: number | null;
  buyVolPct: number | null;
  sellVolPct: number | null;
  takerBias: string;
  orderbookBidPct: number | null;
  fundingRatePct: number | null;
  openInterestContracts: number | null;
  btcBullish: boolean;
  btcMacroFilter?: {
    btcClose: number;
    btcEma50: number;
    btcRsi14: number;
    blockAltcoinLongs: boolean;
    blockAltcoinShorts: boolean;
  };
  atrPct: number;
  passedCount: number;
  confluenceConditions: { name: string; passed: boolean; detail: string }[];
  confluenceScore: number;
  isVerifiedInstitutional: boolean;
  dualLlmConsensus: {
    verified: boolean;
    models: string[];
    verdict: string;
  };
}

interface CandleBar {
  heightPx: number;
  isUp: boolean;
}

interface TraderNote {
  id: string;
  user: string;
  text: string;
  time: string;
  pair: string;
}

const NOTES_STORAGE_KEY = 'acsb_signal_notes_v1';

function computeRsi14(closes: number[]): number | null {
  if (closes.length < 15) return null;
  let gains = 0;
  let losses = 0;
  const start = closes.length - 14;
  for (let i = start; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  const avgGain = gains / 14;
  const avgLoss = losses / 14;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export const SignalDetailsScreen: React.FC<DetailProps> = ({ signal, setCurrentScreen }) => {
  const { syncedSignals, toAcsbSignalFormat, getPriceData, pollError, isConnected, isWebSocketActive } = useSignalSync();
  const {
    selectedExchange,
    investPerTradeUsd,
    defaultLeverage,
    activeExchangeInfo,
    executeSignalTrade
  } = useTradingSettings();
  const [tradeBusy, setTradeBusy] = useState(false);
  const [tradeResult, setTradeResult] = useState<{ ok: boolean; text: string } | null>(null);
  const hasFeedError = Boolean(pollError && !isConnected && !isWebSocketActive);

  const activeSignal: CryptoSignal | null = useMemo(() => {
    if (signal) return signal;
    if (syncedSignals.length === 0) return null;
    const top = syncedSignals[0];
    const acsb = toAcsbSignalFormat(top);
    return {
      id: top.id,
      pair: acsb.coin,
      type: acsb.direction === 'LONG' ? 'BUY' : 'SELL',
      category: 'Futures',
      entryZone: acsb.entryRange,
      tp1: acsb.scalpingTargets[0]?.price || 'N/A',
      tp2: acsb.scalpingTargets[1]?.price || 'N/A',
      tp3: acsb.scalpingTargets[2]?.price || 'N/A',
      stopLoss: acsb.stopLoss,
      confidenceScore: top.score,
      riskLevel: top.score >= 88 ? 'Low' : 'Medium',
      timeframe: top.timeframe || '1H',
      status: acsb.status,
      exchange: acsb.exchange || 'Binance',
      createdAt: acsb.timeAgo
    };
  }, [signal, syncedSignals, toAcsbSignalFormat]);

  const rawSymbol = useMemo(() => {
    const clean = (activeSignal?.pair || 'BTCUSDT').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    return clean.endsWith('USDT') ? clean : `${clean}USDT`;
  }, [activeSignal?.pair]);

  const liveTick = getPriceData(rawSymbol);

  const [copied, setCopied] = useState(false);
  const [comment, setComment] = useState('');
  const [notesList, setNotesList] = useState<TraderNote[]>(() => {
    try {
      const raw = localStorage.getItem(NOTES_STORAGE_KEY);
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
      localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(notesList));
    } catch {
      // Ignore storage quota error
    }
  }, [notesList]);

  const [candles, setCandles] = useState<CandleBar[]>([]);
  const [ma25, setMa25] = useState<number | null>(null);
  const [rsi14, setRsi14] = useState<number | null>(null);
  const [metricsLoaded, setMetricsLoaded] = useState(false);
  const [metricsError, setMetricsError] = useState(false);
  const [klinesError, setKlinesError] = useState(false);

  const [metrics, setMetrics] = useState<InstitutionalMetrics>({
    symbol: rawSymbol,
    binancePrice: 0,
    coinbasePrice: 0,
    spreadUsd: 0,
    premiumPct: 0,
    coinbaseBias: 'Syncing live feed...',
    takerBuyRatio: null,
    buyVolPct: null,
    sellVolPct: null,
    takerBias: 'Syncing...',
    orderbookBidPct: null,
    fundingRatePct: null,
    openInterestContracts: null,
    btcBullish: true,
    atrPct: 0,
    passedCount: 0,
    confluenceConditions: [],
    confluenceScore: activeSignal?.confidenceScore || 0,
    isVerifiedInstitutional: false,
    dualLlmConsensus: {
      verified: false,
      models: ['Binance 1H/4H MTF Engine', 'Coinbase Spot Spread Feed'],
      verdict: 'Syncing real-time validations...'
    }
  });

  useEffect(() => {
    let isMounted = true;
    setMetricsLoaded(false);
    setMetricsError(false);
    setKlinesError(false);

    async function fetchMetrics() {
      try {
        const res = await fetch(`/api/market/institutional-metrics?symbol=${encodeURIComponent(rawSymbol)}`);
        if (res.ok) {
          const data = await res.json();
          if (isMounted && data && data.symbol) {
            setMetrics(data);
            setMetricsLoaded(true);
            setMetricsError(false);
            return;
          }
        }
        if (isMounted) setMetricsError(true);
      } catch {
        if (isMounted) setMetricsError(true);
      }
    }

    async function fetchKlines() {
      let rows: unknown[] | null = null;
      for (const url of [
        `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(rawSymbol)}&interval=1h&limit=30`,
        `/api/binance/klines?symbol=${encodeURIComponent(rawSymbol)}&interval=1h&limit=30`,
        `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(rawSymbol)}&interval=1h&limit=30`
      ]) {
        try {
          const res = await fetch(url);
          if (!res.ok) continue;
          const json = await res.json();
          if (Array.isArray(json) && json.length > 0) {
            rows = json;
            break;
          }
        } catch {
          // Try next endpoint
        }
      }

      if (!rows) {
        try {
          const bybitRes = await fetch(
            `https://api.bybit.com/v5/market/kline?category=linear&symbol=${encodeURIComponent(rawSymbol)}&interval=60&limit=30`
          );
          if (bybitRes.ok) {
            const bybitJson = await bybitRes.json();
            const list = Array.isArray(bybitJson?.result?.list) ? bybitJson.result.list : [];
            if (list.length > 0) {
              rows = [...list]
                .reverse()
                .map((k: string[]) => [Number(k[0]), String(k[1]), String(k[2]), String(k[3]), String(k[4]), String(k[5])]);
            }
          }
        } catch {
          // Non-fatal Bybit fallback
        }
      }

      if (Array.isArray(rows) && rows.length > 0) {
        try {

          const closes: number[] = [];
          const parsedBars: Array<{ open: number; close: number; high: number; low: number }> = [];
          rows.forEach((k: unknown) => {
            if (Array.isArray(k) && k.length >= 5) {
              const open = parseFloat(String(k[1]));
              const high = parseFloat(String(k[2]));
              const low = parseFloat(String(k[3]));
              const close = parseFloat(String(k[4]));
              if (Number.isFinite(close) && close > 0) {
                closes.push(close);
                parsedBars.push({ open, close, high, low });
              }
            }
          });

          if (!isMounted || closes.length === 0) return;

          const maSlice = closes.slice(-25);
          const maVal = maSlice.reduce((sum, v) => sum + v, 0) / maSlice.length;
          const rsiVal = computeRsi14(closes);

          const recent15 = parsedBars.slice(-15);
          const minPrice = Math.min(...recent15.map(b => b.low));
          const maxPrice = Math.max(...recent15.map(b => b.high));
          const span = Math.max(maxPrice - minPrice, 1e-9);
          const bars: CandleBar[] = recent15.map(b => ({
            heightPx: Math.max(18, Math.min(118, Math.round(((b.close - minPrice) / span) * 95) + 22)),
            isUp: b.close >= b.open
          }));

          setMa25(maVal);
          setRsi14(rsiVal);
          setCandles(bars);
          setKlinesError(false);
          return;
        } catch {
          // Try next endpoint
        }
      }
      if (isMounted) setKlinesError(true);
    }

    fetchMetrics();
    fetchKlines();
    const interval = setInterval(() => {
      fetchMetrics();
      fetchKlines();
    }, 20000);

    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [rawSymbol]);

  if (!activeSignal) {
    return (
      <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto font-sans">
        <button
          type="button"
          onClick={() => setCurrentScreen('signals')}
          className="flex items-center gap-1.5 text-xs text-[#94A3B8] hover:text-white bg-[#111827] px-3.5 py-2 rounded-xl border border-slate-800 cursor-pointer mb-6"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Signals
        </button>
        <div className="bg-[#111827] border border-slate-800 rounded-3xl p-6 text-center text-sm text-[#94A3B8]">
          Select an active signal to inspect live institutional chart metrics.
        </div>
      </div>
    );
  }

  const handleCopy = async () => {
    const text = `ACSB Signal Details: ${activeSignal.type} ${activeSignal.pair}\nEntry: ${activeSignal.entryZone}\nTarget (+5.5% Net): ${activeSignal.tp1}\nSL (-8% Net): ${activeSignal.stopLoss}\nSignal Score: ${activeSignal.confidenceScore}% | Live Confluence: ${metrics.passedCount}/5 (${metrics.confluenceScore}%)`;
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

  const handleAddNote = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = comment.trim();
    if (!trimmed) return;
    const newNote: TraderNote = {
      id: `note-${Date.now()}`,
      user: 'You',
      text: trimmed,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      pair: activeSignal.pair
    };
    setNotesList(prev => [newNote, ...prev]);
    setComment('');
  };

  const liveBinanceDisplay =
    liveTick && liveTick.price > 0
      ? liveTick.price
      : metrics.binancePrice;

  const isBtcAligned = metrics.btcMacroFilter
    ? activeSignal.type === 'BUY'
      ? !metrics.btcMacroFilter.blockAltcoinLongs
      : !metrics.btcMacroFilter.blockAltcoinShorts
    : activeSignal.type === 'BUY'
    ? metrics.btcBullish
    : !metrics.btcBullish;
  const volumeCond = metrics.confluenceConditions.find((c) => c.name.includes('Volume'));
  const fakeoutPassed = volumeCond
    ? volumeCond.passed
    : metrics.takerBuyRatio !== null && (metrics.takerBuyRatio >= 1.05 || metrics.takerBuyRatio <= 0.95);
  const pairNotes = notesList.filter(n => n.pair === activeSignal.pair);
  const displayScore = activeSignal.confidenceScore;

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto font-sans">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <button
          type="button"
          onClick={() => setCurrentScreen('signals')}
          className="flex items-center gap-1.5 text-xs text-[#94A3B8] hover:text-white bg-[#111827] px-3.5 py-2 rounded-xl border border-slate-800 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Signals
        </button>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1.5 text-xs text-blue-400 bg-blue-600/10 border border-blue-500/30 px-3.5 py-2 rounded-xl hover:bg-blue-600/20 cursor-pointer"
        >
          {copied ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
          <span>{copied ? 'Copied' : 'Copy Signal'}</span>
        </button>
      </div>

      {/* Live Institutional Confluence Banner */}
      <div className="bg-gradient-to-r from-emerald-950/60 via-[#111827] to-blue-950/60 border border-emerald-500/40 p-3.5 rounded-2xl mb-4 shadow-xl flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400 shrink-0">
            <Award className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-black text-emerald-300 uppercase tracking-wide">
                {metricsLoaded
                  ? metrics.isVerifiedInstitutional
                    ? 'Verified Institutional Confluence'
                    : 'Live Institutional Telemetry'
                  : 'Syncing Live Telemetry...'}
              </span>
            </div>
            <p className="text-[10px] text-slate-400">
              {metricsLoaded
                ? `Passed ${metrics.passedCount}/5 (1H/4H EMA, RSI, MACD, Vol ≥1.5x, S/R)`
                : metricsError
                ? 'API Connection Error'
                : 'Fetching live Binance 1H/4H klines, depth & Coinbase spot feed...'}
            </p>
          </div>
        </div>
        <div className="text-right shrink-0 ml-2">
          <div className="text-base font-black text-emerald-400 font-mono">
            {displayScore}%
          </div>
          <div className="text-[9px] text-emerald-300 font-semibold">SIGNAL SCORE</div>
        </div>
      </div>

      {/* Pair Header Card */}
      <div className="bg-[#111827] border border-slate-800 p-5 rounded-3xl mb-4 shadow-xl">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-blue-600/20 border border-blue-500/40 flex items-center justify-center font-bold text-lg text-blue-400">
              {activeSignal.pair.substring(0, 3)}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-black">{activeSignal.pair}</h1>
                <span className={`text-xs px-2.5 py-0.5 rounded font-bold uppercase ${
                  activeSignal.type === 'BUY' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                }`}>
                  {activeSignal.type}
                </span>
              </div>
              <p className="text-xs text-[#94A3B8]">{activeSignal.exchange} • {activeSignal.category} • {activeSignal.timeframe}</p>
            </div>
          </div>
          <div className="text-right">
            <div className="text-sm font-bold text-emerald-400">{activeSignal.confidenceScore}% Confidence</div>
            <div className="text-[10px] text-amber-400 font-semibold mt-0.5">Risk: {activeSignal.riskLevel}</div>
          </div>
        </div>

        {/* Live Binance 1H Chart Box */}
        <div className="bg-[#0B1120] border border-slate-800 rounded-2xl p-4 h-52 relative overflow-hidden flex flex-col justify-between mb-4">
          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span className="font-bold text-white">
              Binance 1H Chart ({activeSignal.pair}) {liveBinanceDisplay > 0 ? `• $${formatDynamicPrice(liveBinanceDisplay)}` : ''}
            </span>
            <span className={`font-semibold ${
              !liveTick ? (hasFeedError ? 'text-rose-400' : 'text-slate-400') : liveTick.change24h >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}>
              {liveTick
                ? `${liveTick.change24h >= 0 ? '+' : ''}${liveTick.change24h.toFixed(2)}% (24H)`
                : hasFeedError
                ? 'API Connection Error'
                : 'Loading...'}
            </span>
          </div>

          <div className="absolute inset-x-0 bottom-6 h-32 flex items-end justify-around px-4 opacity-80">
            {candles.length > 0 ? (
              candles.map((bar, i) => (
                <div key={i} className="flex flex-col items-center gap-1">
                  <div
                    className={`w-1.5 rounded-t ${bar.isUp ? 'bg-emerald-400' : 'bg-rose-400'}`}
                    style={{ height: `${bar.heightPx}px` }}
                  />
                </div>
              ))
            ) : (
              <div className={`text-[11px] self-center font-mono ${klinesError ? 'text-rose-400' : 'text-slate-500'}`}>
                {klinesError ? 'API Connection Error' : 'Loading Binance 1H klines...'}
              </div>
            )}
          </div>

          <div className="z-10 flex items-center justify-between text-[11px] text-[#94A3B8] pt-2 border-t border-slate-800 font-mono">
            <span>MA(25): {ma25 !== null ? `$${formatDynamicPrice(ma25)}` : '--'}</span>
            <span className="text-blue-400">RSI(14): {rsi14 !== null ? rsi14.toFixed(1) : '--'}</span>
            <span>Vol: {liveTick?.volume24h || '--'}</span>
          </div>
        </div>

        {/* Live Institutional Accuracy Metrics */}
        <div className="mb-4 bg-[#0B1120] border border-blue-500/20 rounded-2xl p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black text-white flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-blue-400" />
              <span>Institutional Flow Feeds</span>
            </span>
            <span className="text-[10px] text-emerald-400 flex items-center gap-1 font-mono">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              <span>Public Live API</span>
            </span>
          </div>

          {/* 1. Coinbase Premium Index */}
          <div className="bg-[#111827] border border-slate-800 rounded-xl p-2.5">
            <div className="flex items-center justify-between text-[11px] mb-1">
              <span className="text-[#94A3B8] font-bold flex items-center gap-1">
                <Scale className="w-3 h-3 text-cyan-400" /> Coinbase Premium (BTC US vs Binance)
              </span>
              <span className={`font-mono font-bold ${metrics.spreadUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {metricsLoaded && metrics.coinbasePrice > 0
                  ? `${metrics.spreadUsd >= 0 ? '+' : ''}$${metrics.spreadUsd.toFixed(2)} (${metrics.premiumPct >= 0 ? '+' : ''}${metrics.premiumPct}%)`
                  : 'Syncing...'}
              </span>
            </div>
            <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
              <span>Coinbase BTC: {metrics.coinbasePrice > 0 ? `$${formatDynamicPrice(metrics.coinbasePrice)}` : '--'}</span>
              <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                metrics.spreadUsd >= 0 ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'
              }`}>
                {metrics.coinbaseBias}
              </span>
            </div>
          </div>

          {/* 2. Binance Taker Buy/Sell Volume Ratio */}
          <div className="bg-[#111827] border border-slate-800 rounded-xl p-2.5">
            <div className="flex items-center justify-between text-[11px] mb-1.5">
              <span className="text-[#94A3B8] font-bold flex items-center gap-1">
                <BarChart3 className="w-3 h-3 text-emerald-400" /> Taker Buy/Sell Ratio ({rawSymbol})
              </span>
              <span className={`font-mono font-bold ${
                metrics.takerBuyRatio !== null && metrics.takerBuyRatio >= 1 ? 'text-emerald-400' : 'text-rose-400'
              }`}>
                {metrics.takerBuyRatio !== null ? `${metrics.takerBuyRatio}x (${metrics.takerBias})` : 'Syncing...'}
              </span>
            </div>
            <div className="h-2 w-full bg-slate-800 rounded-full overflow-hidden flex mb-1">
              <div
                className="bg-emerald-500 transition-all duration-500"
                style={{ width: `${metrics.buyVolPct ?? 50}%` }}
              />
              <div
                className="bg-rose-500 transition-all duration-500"
                style={{ width: `${metrics.sellVolPct ?? 50}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[10px] font-mono">
              <span className="text-emerald-400 font-semibold">
                Taker Buyers: {metrics.buyVolPct !== null ? `${metrics.buyVolPct}%` : '--'}
              </span>
              <span className="text-rose-400 font-semibold">
                Taker Sellers: {metrics.sellVolPct !== null ? `${metrics.sellVolPct}%` : '--'}
              </span>
            </div>
          </div>
        </div>

        {/* 5-Point Institutional Confluence Checklist */}
        <div className="mb-4 bg-[#0B1120] border border-slate-800 rounded-2xl p-3.5">
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-xs font-black text-white flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>5-Point Institutional Confluence Filter</span>
            </span>
            <span className="text-[10px] font-mono text-emerald-400 font-bold bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded">
              {metricsLoaded ? `${metrics.passedCount} of 5 Met (${metrics.confluenceScore}%)` : 'Checking...'}
            </span>
          </div>

          <div className="space-y-1.5 text-[11px]">
            {metrics.confluenceConditions.length === 0 ? (
              <div className="text-xs text-slate-400 py-3 text-center font-mono">
                Evaluating live 1H/4H EMA50/200, RSI, MACD, Volume ≥1.5x &amp; S/R...
              </div>
            ) : (
              metrics.confluenceConditions.map((cond, idx) => (
                <div key={idx} className="bg-[#111827] border border-slate-800/80 rounded-xl p-2 flex items-start gap-2">
                  <div className={`w-4 h-4 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${
                    cond.passed ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'
                  }`}>
                    {cond.passed ? <Check className="w-3 h-3 stroke-[3]" /> : <XCircle className="w-3 h-3" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-bold text-slate-200 text-[11px]">{cond.name}</div>
                    <div className="text-[10px] text-slate-400 font-mono">{cond.detail}</div>
                  </div>
                  <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${
                    cond.passed ? 'text-emerald-400 bg-emerald-500/10' : 'text-amber-300 bg-amber-500/10'
                  }`}>
                    {cond.passed ? 'PASS' : 'WAIT'}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Live Consensus & Accuracy Guards */}
        <div className="mb-4 bg-gradient-to-r from-blue-950/30 via-[#0B1120] to-purple-950/30 border border-blue-500/30 rounded-2xl p-3.5">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-black text-white flex items-center gap-1.5">
              <Bot className="w-4 h-4 text-cyan-400" />
              <span>Real-Time Accuracy Guards</span>
            </span>
            <span className="text-[10px] text-cyan-400 font-mono font-bold">
              {metricsLoaded ? (metrics.isVerifiedInstitutional ? 'VALIDATED' : 'MONITORING') : 'SYNCING'}
            </span>
          </div>

          <div className="text-xs text-slate-300 font-mono bg-[#111827] p-2.5 rounded-xl border border-slate-800 mb-2">
            <div className="text-[10px] text-[#94A3B8] mb-0.5">Live Multi-Feed Verdict:</div>
            <div className="text-emerald-400 font-bold text-[11px]">
              {metrics.dualLlmConsensus.verdict}
            </div>
            <div className="text-[10px] text-slate-400 mt-1 flex flex-wrap gap-1">
              {metrics.dualLlmConsensus.models.map((m, i) => (
                <span key={i} className="bg-slate-800 text-slate-300 px-1.5 py-0.5 rounded text-[9px]">
                  {m}
                </span>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono">
            <div className="bg-[#111827] p-2 rounded-xl border border-slate-800">
              <span className="text-[#94A3B8]">BTC 1H Macro Guard:</span>
              <div className={`font-bold mt-0.5 ${isBtcAligned ? 'text-emerald-400' : 'text-rose-400'}`}>
                {!metricsLoaded
                  ? 'Checking BTC 1H...'
                  : `${isBtcAligned ? 'ALIGNED' : 'BLOCKED'} (${
                      metrics.btcMacroFilter
                        ? `RSI ${metrics.btcMacroFilter.btcRsi14}`
                        : `BTC ${metrics.btcBullish ? 'Bullish' : 'Bearish'}`
                    })`}
              </div>
            </div>
            <div className="bg-[#111827] p-2 rounded-xl border border-slate-800">
              <span className="text-[#94A3B8]">1H Volume Spike Filter:</span>
              <div className={`font-bold mt-0.5 ${fakeoutPassed ? 'text-emerald-400' : 'text-amber-400'}`}>
                {!metricsLoaded
                  ? 'Checking volume...'
                  : volumeCond
                  ? `${fakeoutPassed ? 'CONFIRMED' : 'LOW VOL'} (≥1.5x)`
                  : metrics.takerBuyRatio === null
                  ? 'Checking volume...'
                  : `${fakeoutPassed ? 'CONFIRMED' : 'NEUTRAL'} (${metrics.takerBuyRatio}x)`}
              </div>
            </div>
          </div>
        </div>

        {/* Price Targets Grid */}
        <div className="grid grid-cols-2 gap-3 mb-4">
          <div className="bg-[#0B1120] p-3.5 rounded-2xl border border-slate-800">
            <div className="text-xs text-[#94A3B8]">Entry Zone</div>
            <div className="text-sm font-bold text-white mt-1">{activeSignal.entryZone}</div>
          </div>
          <div className="bg-[#0B1120] p-3.5 rounded-2xl border border-slate-800">
            <div className="text-xs text-[#94A3B8]">Stop Loss (SL)</div>
            <div className="text-sm font-bold text-rose-400 mt-1">{activeSignal.stopLoss}</div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 mb-4">
          <div className="bg-[#0B1120] p-3 rounded-2xl border border-slate-800 text-center">
            <div className="text-[10px] text-[#94A3B8]">Take Profit 1</div>
            <div className="text-xs font-bold text-emerald-400 mt-1">{activeSignal.tp1}</div>
          </div>
          <div className="bg-[#0B1120] p-3 rounded-2xl border border-slate-800 text-center">
            <div className="text-[10px] text-[#94A3B8]">Take Profit 2</div>
            <div className="text-xs font-bold text-emerald-400 mt-1">{activeSignal.tp2}</div>
          </div>
          <div className="bg-[#0B1120] p-3 rounded-2xl border border-slate-800 text-center">
            <div className="text-[10px] text-[#94A3B8]">Take Profit 3</div>
            <div className="text-xs font-bold text-emerald-400 mt-1">{activeSignal.tp3}</div>
          </div>
        </div>

        {/* Live Telemetry Summary */}
        <div className="bg-blue-600/10 border border-blue-500/30 p-4 rounded-2xl mb-4">
          <div className="flex items-center gap-2 mb-2">
            <Bot className="w-4 h-4 text-emerald-400" />
            <span className="text-xs font-bold text-white">Live Quantitative Breakdown</span>
          </div>
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            {metricsLoaded
              ? `Binance top-20 depth bid dominance: ${metrics.orderbookBidPct !== null ? `${metrics.orderbookBidPct}%` : '--'} | 1H ATR(14): ${metrics.atrPct.toFixed(2)}% (2.0x ATR SL, ≥1:2 R:R) | Taker ratio: ${metrics.takerBuyRatio ?? '--'}x | Funding: ${metrics.fundingRatePct !== null ? `${metrics.fundingRatePct >= 0 ? '+' : ''}${metrics.fundingRatePct}%` : 'Spot'}.`
              : 'Loading live Binance orderbook depth, 1H ATR volatility, and Futures funding metrics...'}
          </p>
        </div>

        {tradeResult && (
          <div
            className={`mb-3 rounded-xl px-3 py-2 text-xs border ${
              tradeResult.ok
                ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/35 text-rose-300'
            }`}
          >
            {tradeResult.text}
          </div>
        )}

        <button
          type="button"
          disabled={tradeBusy}
          onClick={async () => {
            setTradeBusy(true);
            setTradeResult(null);
            const matched = syncedSignals.find((s) => s.id === activeSignal.id);
            const tp1Price = matched?.targets.find((t) => t.level === 1)?.price ?? null;
            const res = await executeSignalTrade({
              exchange: selectedExchange,
              symbol: rawSymbol,
              direction: activeSignal.type === 'SELL' ? 'SHORT' : 'LONG',
              marginUsd: investPerTradeUsd,
              leverage: defaultLeverage,
              entryPrice: matched?.entryPrice || liveTick?.price,
              tpPrice: tp1Price,
              slPrice: matched?.stopLossPrice || null,
              signalId: activeSignal.id,
              signalLeverage: matched?.leverageNum || 5
            });
            setTradeBusy(false);
            setTradeResult(
              res.ok && res.order
                ? {
                    ok: !res.order.protectionWarning,
                    text: res.order.protectionWarning
                      ? `Order filled (${res.order.status}), WARNING: ${res.order.protectionWarning}`
                      : `Order placed on ${res.order.exchangeName} (${res.order.status}) · ISOLATED SL/TP confirmed.`
                  }
                : { ok: false, text: res.error || 'Exchange rejected the order. Check Auto-Trading tab.' }
            );
          }}
          className={`w-full mb-2.5 py-3.5 rounded-2xl text-white font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 ${
            activeSignal.type === 'SELL'
              ? 'bg-rose-600 hover:bg-rose-500'
              : 'bg-emerald-600 hover:bg-emerald-500'
          }`}
        >
          <Zap className="w-4 h-4" />
          <span>
            {tradeBusy
              ? 'Submitting Order...'
              : `Trade ${activeSignal.type === 'SELL' ? 'SHORT' : 'LONG'} on ${activeExchangeInfo?.name || 'Binance Futures'} ($${investPerTradeUsd.toFixed(2)})`}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setCurrentScreen('scanner')}
          className="w-full py-3.5 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-600 text-white font-bold rounded-2xl shadow-xl shadow-blue-600/30 flex items-center justify-center gap-2 cursor-pointer"
        >
          <span>Inspect Live Market Scanner</span>
          <TrendingUp className="w-5 h-5" />
        </button>
      </div>

      {/* Personal Trade Notes Section */}
      <div className="bg-[#111827] border border-slate-800 p-4 rounded-3xl">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-bold uppercase tracking-wider flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-blue-400" /> Trade Notes ({pairNotes.length})
          </h3>
        </div>

        <form onSubmit={handleAddNote} className="flex gap-2 mb-4">
          <input
            type="text"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={`Add your note for ${activeSignal.pair}...`}
            className="flex-1 bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none"
          />
          <button type="submit" className="bg-blue-600 hover:bg-blue-500 px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1 cursor-pointer">
            <Send className="w-3.5 h-3.5" />
          </button>
        </form>

        {pairNotes.length === 0 ? (
          <p className="text-xs text-[#94A3B8] text-center py-2">
            No notes saved yet for {activeSignal.pair}.
          </p>
        ) : (
          <div className="space-y-3">
            {pairNotes.map((c) => (
              <div key={c.id} className="bg-[#0B1120] p-3 rounded-2xl border border-slate-800/80">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-bold text-blue-400">{c.user}</span>
                  <span className="text-[10px] text-[#94A3B8]">{c.time}</span>
                </div>
                <p className="text-xs text-slate-300">{c.text}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
