import React, { useState, useEffect, useCallback } from 'react';
import {
  ArrowLeft, Search, Bell, Activity, Layers, Flame, Cpu, BarChart3,
  Waves, Radio, Sliders, ShieldCheck, TrendingUp, Zap, Target, LineChart, Globe, Newspaper, DollarSign, Pickaxe, History, Eye, Users, Sparkles, ChevronDown, ChevronUp, Database, Code, ShieldAlert, X, RefreshCw
} from 'lucide-react';
import { ScreenType } from '../types';
import { useSignalSync, formatDynamicPrice } from '../context/SignalSyncContext';

interface InstitutionalTerminalProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

interface LiveFeedsPayload {
  symbol: string;
  updatedAt: string;
  lastClose: number;
  technicals: {
    rsi14: number | null;
    stochRsiK: number | null;
    macdHist: number;
    adx14: number | null;
    atr14: number;
    atrPct: number | null;
    ema20: number;
    ema50: number;
    sma20: number;
    bbUpper: number;
    bbLower: number;
    vwap: number;
    vwapStd1Upper: number;
    vwapStd1Lower: number;
    vwapStd2Upper: number;
    vwapStd2Lower: number;
    swingHigh: number;
    swingLow: number;
    fib618: number;
    fib500: number;
    fib382: number;
    pivotP: number;
    pivotR1: number;
    pivotS1: number;
    takerBuyPct: number | null;
  };
  orderbook: {
    bidVolUsd: number;
    askVolUsd: number;
    bidPct: number | null;
    spreadBps: number;
    topBidWall: { price: number; usd: number };
    topAskWall: { price: number; usd: number };
  };
  derivatives: {
    fundingRatePct: number | null;
    openInterestContracts: number | null;
  };
  macro: {
    fearGreed: { value: number; label: string } | null;
    mempoolFees: { fastestFee: number; halfHourFee: number; hourFee: number } | null;
    deribitOptions: { putCallRatio: number; totalOiBtc: number; avgIvPct: number } | null;
    totalDeFiTvlUsd: number | null;
  };
}

const MONITORED_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'SUIUSDT'];

export const IndicatorsScreen: React.FC<InstitutionalTerminalProps> = ({ setCurrentScreen }) => {
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});
  const [allCollapsed, setAllCollapsed] = useState(false);
  const [selectedIndicator, setSelectedIndicator] = useState<any | null>(null);
  const [activeSymbol, setActiveSymbol] = useState<string>('BTCUSDT');
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [liveFeeds, setLiveFeeds] = useState<LiveFeedsPayload | null>(null);
  const [loadingFeeds, setLoadingFeeds] = useState(false);
  const [feedsError, setFeedsError] = useState(false);
  const [analysisNote, setAnalysisNote] = useState<string | null>(null);
  const { getLivePrice, pollError, isConnected, isWebSocketActive } = useSignalSync();
  const hasFeedError = Boolean((pollError && !isConnected && !isWebSocketActive) || feedsError);

  const fetchLiveFeeds = useCallback(async (sym: string) => {
    setLoadingFeeds(true);
    try {
      const res = await fetch(`/api/market/live-feeds?symbol=${encodeURIComponent(sym)}`);
      if (!res.ok) {
        setFeedsError(true);
        return;
      }
      const data = await res.json();
      if (data?.symbol) {
        setLiveFeeds(data);
        setFeedsError(false);
      } else {
        setFeedsError(true);
      }
    } catch {
      setFeedsError(true);
    } finally {
      setLoadingFeeds(false);
    }
  }, []);

  useEffect(() => {
    fetchLiveFeeds(activeSymbol);
    const timer = setInterval(() => fetchLiveFeeds(activeSymbol), 30_000);
    return () => clearInterval(timer);
  }, [activeSymbol, fetchLiveFeeds]);

  const toggleSection = (secIndex: number) => {
    setCollapsed(prev => ({ ...prev, [secIndex]: !prev[secIndex] }));
  };

  const handleToggleAllSections = () => {
    const nextState = !allCollapsed;
    setAllCollapsed(nextState);
    const updated: Record<number, boolean> = {};
    for (let i = 1; i <= 18; i++) updated[i] = nextState;
    setCollapsed(updated);
  };

  // SECTION 1: SMART MONEY & CORE TECHNICALS
  const [section1, setSection1] = useState([
    { id: 'ob', title: 'Order Block (OB)', desc: 'Identifies institutional buying/selling zones prior to impulse moves.', color: 'border-blue-500/40 text-blue-400 bg-blue-500/10', icon: Layers, active: true },
    { id: 'footprint', title: 'Footprint Chart', desc: 'Shows volume delta, bid/ask imbalance, and aggressive absorption.', color: 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10', icon: Activity, active: true },
    { id: 'cvd', title: 'Cumulative Volume Delta (CVD)', desc: 'Tracks aggressive buying vs. selling pressure divergence.', color: 'border-amber-500/40 text-amber-400 bg-amber-500/10', icon: TrendingUp, active: true },
    { id: 'fvg', title: 'Fair Value Gap (FVG)', desc: 'Highlights price imbalances and inefficiency zones in order books.', color: 'border-purple-500/40 text-purple-400 bg-purple-500/10', icon: Zap, active: true },
    { id: 'liquidity', title: 'Liquidity Sweep / Pools', desc: 'Tracks stop-loss hunting and high-leverage liquidation zones.', color: 'border-cyan-500/40 text-cyan-400 bg-cyan-500/10', icon: Waves, active: true },
    { id: 'bos', title: 'Market Structure (BOS/CHoCH)', desc: 'Break of Structure and Change of Character trend mapping.', color: 'border-pink-500/40 text-pink-400 bg-pink-500/10', icon: BarChart3, active: true },
    { id: 'vpvr', title: 'Volume Profile (VPVR)', desc: 'Displays Point of Control (POC) and high-volume nodes.', color: 'border-yellow-500/40 text-yellow-400 bg-yellow-500/10', icon: Radio, active: true },
    { id: 'ichimoku', title: 'Ichimoku Cloud', desc: 'Multi-timeframe trend, momentum, and future support/resistance zones.', color: 'border-teal-500/40 text-teal-400 bg-teal-500/10', icon: Cpu, active: true },
    { id: 'fib-auto', title: 'Fibonacci Auto-Retracement', desc: 'Auto-draws key golden ratio levels (0.382, 0.5, 0.618).', color: 'border-amber-600/40 text-amber-500 bg-amber-600/10', icon: LineChart, active: true },
  ]);

  // SECTION 2: ADVANCED ORDER FLOW & MARKET MICROSTRUCTURE
  const [section2, setSection2] = useState([
    { id: 'fp-imbalance', title: 'Footprint Imbalance (Bid/Ask)', desc: 'Tracks aggressive limit order fills at specific price levels.', color: 'border-blue-600/40 text-blue-300 bg-blue-600/10', icon: Activity, active: true, badge: 'PRO' },
    { id: 'vol-delta-div', title: 'Volume Delta Divergence', desc: 'Spots hidden divergences between price highs/lows and volume delta.', color: 'border-emerald-600/40 text-emerald-300 bg-emerald-600/10', icon: TrendingUp, active: true, badge: 'PRO' },
    { id: 'absorption', title: 'Absorption & Exhaustion', desc: 'Alerts when market makers absorb large orders without price moving.', color: 'border-amber-600/40 text-amber-300 bg-amber-600/10', icon: Waves, active: true, badge: 'PRO' },
    { id: 'liq-voids', title: 'Liquidity Voids (Gaps)', desc: 'Identifies thin areas in the order book where price can slip rapidly.', color: 'border-purple-600/40 text-purple-300 bg-purple-600/10', icon: Zap, active: true, badge: 'PRO' },
    { id: 'heatmap-rej', title: 'Heatmap Rejection', desc: 'Tracks when price rejects massive liquidity walls.', color: 'border-cyan-600/40 text-cyan-300 bg-cyan-600/10', icon: Flame, active: true, badge: 'PRO' },
    { id: 'tick-vol', title: 'Tick Volume & Spread', desc: 'Monitors exchange tick data and bid-ask spread anomalies.', color: 'border-pink-600/40 text-pink-300 bg-pink-600/10', icon: Radio, active: true, badge: 'PRO' },
    { id: 'block-trades', title: 'Block Trades Tracker', desc: 'Monitors massive private OTC trades by institutions.', color: 'border-indigo-600/40 text-indigo-300 bg-indigo-600/10', icon: ShieldCheck, active: true, badge: 'PRO' },
    { id: 'options-flow', title: 'Options Flow & Gamma Exposure', desc: 'Tracks large options orders and dealer gamma levels.', color: 'border-rose-600/40 text-rose-300 bg-rose-600/10', icon: BarChart3, active: true, badge: 'PRO' },
    { id: 'cross-arb', title: 'Cross-Exchange Arbitrage', desc: 'Tracks price differences for the same asset across Binance, Bybit, OKX.', color: 'border-teal-500/40 text-teal-300 bg-teal-500/10', icon: Globe, active: true, badge: 'API' },
    { id: 'liq-agg', title: 'Exchange Liquidity Aggregator', desc: 'Aggregates order book depth from top exchanges.', color: 'border-amber-500/40 text-amber-300 bg-amber-500/10', icon: Layers, active: true, badge: 'API' },
    { id: 'delta-vp', title: 'Delta Volume Profile', desc: 'Combines Volume Profile with Delta to show aggressive buyers/sellers at price nodes.', color: 'border-blue-400/40 text-blue-200 bg-blue-400/10', icon: BarChart3, active: true, badge: 'PRO' },
    { id: 'spot-perp-basis', title: 'Spot vs Perp Basis', desc: 'Tracks the premium/discount between spot and perpetual futures prices.', color: 'border-emerald-400/40 text-emerald-200 bg-emerald-400/10', icon: TrendingUp, active: true, badge: 'PRO' },
    { id: 'spot-futures-arb', title: 'Spot-Futures Arbitrage Basis', desc: 'Tracks premium/discount spreads between spot and futures contracts.', color: 'border-sky-500/40 text-sky-300 bg-sky-500/10', icon: DollarSign, active: true, badge: 'PRO' },
    { id: 'funding-arb', title: 'Funding Rate Arbitrage', desc: 'Compares perpetual funding rates for delta-neutral setups.', color: 'border-yellow-500/40 text-yellow-300 bg-yellow-500/10', icon: TrendingUp, active: true, badge: 'PRO' },
    { id: 'options-skew-iv', title: 'Options Skew & Implied Volatility (IV)', desc: 'Deribit BTC options market IV and put/call skew tracking.', color: 'border-purple-500/40 text-purple-300 bg-purple-500/10', icon: Activity, active: true, badge: 'PRO' },
  ]);

  // SECTION 3: AI PREDICTIVE & QUANT ALGORITHMS
  const [section3, setSection3] = useState([
    { id: 'ai-trend', title: 'AI Trend Master', desc: 'Multi-timeframe EMA crossover with trend strength classification.', color: 'border-indigo-500/40 text-indigo-400 bg-indigo-500/10', icon: Cpu, active: true, badge: 'AI' },
    { id: 'smi', title: 'Smart Money Index (SMI)', desc: 'Combines institutional order flow with retail sentiment divergence.', color: 'border-red-500/40 text-red-400 bg-red-500/10', icon: Radio, active: true, badge: 'AI' },
    { id: 'vol-squeeze', title: 'Volatility Squeeze Scanner', desc: 'Alerts on impending breakouts using Bollinger Bands and ATR.', color: 'border-lime-500/40 text-lime-400 bg-lime-500/10', icon: Zap, active: true, badge: 'AI' },
    { id: 'chatgpt-ml', title: 'Multi-LLM Quantitative Forecast', desc: 'Confluence scoring synthesized from live market telemetry.', color: 'border-sky-500/40 text-sky-400 bg-sky-500/10', icon: Sparkles, active: true, badge: 'AI' },
    { id: 'sentiment-nlp', title: 'Sentiment & Fear/Greed Monitor', desc: 'Live Fear & Greed Index combined with taker flow bias.', color: 'border-violet-500/40 text-violet-400 bg-violet-500/10', icon: Users, active: true, badge: 'AI' },
    { id: 'neural-net', title: 'Pattern & Structure Recognition', desc: 'Evaluates 1H EMA alignments and swing high/low structure.', color: 'border-rose-500/40 text-rose-400 bg-rose-500/10', icon: Target, active: true, badge: 'AI' },
    { id: 'gen-ai-targets', title: 'Pivot & VWAP Price Targets', desc: 'Computes live Pivot R1/S1 and VWAP standard deviation levels.', color: 'border-teal-500/40 text-teal-400 bg-teal-500/10', icon: LineChart, active: true, badge: 'AI' },
    { id: 'flash-crash', title: 'Liquidity Imbalance Guard', desc: 'Flags thin orderbook depth and sudden bid/ask spread expansions.', color: 'border-amber-500/40 text-amber-400 bg-amber-500/10', icon: ShieldCheck, active: true, badge: 'AI' },
    { id: 'ai-order-anomaly', title: 'Orderbook Wall Anomaly Detector', desc: 'Highlights top 20 depth buy/sell walls on live Binance books.', color: 'border-indigo-400/40 text-indigo-200 bg-indigo-400/10', icon: Cpu, active: true, badge: 'AI' },
    { id: 'ai-backtesting', title: '1m Historical Replay Validator', desc: 'Validates every signal strictly against historical Binance 1m klines.', color: 'border-cyan-400/40 text-cyan-200 bg-cyan-400/10', icon: History, active: true, badge: 'AI' },
  ]);

  // SECTION 4: NEWS, GLOBAL SENTIMENT & FREE AI AGENTS
  const [section4, setSection4] = useState([
    { id: 'fear-greed', title: 'Fear & Greed Index (Alternative.me)', desc: 'Live daily crypto sentiment index from public Alternative.me feed.', color: 'border-slate-500/40 text-slate-300 bg-slate-500/10', icon: Activity, active: true, badge: 'API' },
    { id: 'whale-alert', title: 'Top Depth Wall Tracker', desc: 'Monitors largest bid & ask walls in live Binance L2 orderbook.', color: 'border-zinc-500/40 text-zinc-300 bg-zinc-500/10', icon: Radio, active: true },
    { id: 'funding-rate', title: 'Funding Rate & Open Interest', desc: 'Live Binance Futures funding rate and open interest contracts.', color: 'border-stone-500/40 text-stone-300 bg-stone-500/10', icon: TrendingUp, active: true, badge: 'API' },
    { id: 'macro-cal', title: 'Macro Economic Calendar Agent', desc: 'Monitors FOMC, CPI, and NFP volatility windows.', color: 'border-neutral-500/40 text-neutral-300 bg-neutral-500/10', icon: Newspaper, active: true },
    { id: 'exchange-netflow', title: 'Coinbase vs Binance Spot Spread', desc: 'Tracks US institutional Coinbase spot premium against Binance.', color: 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10', icon: Waves, active: true, badge: 'API' },
    { id: 'regulatory', title: 'News & FUD Guard Scanner', desc: 'Monitors breaking crypto market volatility events.', color: 'border-blue-500/40 text-blue-400 bg-blue-500/10', icon: ShieldCheck, active: true },
    { id: 'cryptopanic', title: 'Live News Aggregator Feed', desc: 'Aggregates breaking headlines for macro context.', color: 'border-purple-400/40 text-purple-300 bg-purple-400/10', icon: Newspaper, active: true, badge: 'API' },
  ]);

  // SECTION 5: ADVANCED ON-CHAIN & MACRO METRICS
  const [section5, setSection5] = useState([
    { id: 'liquidation-hm', title: 'Volatility & Liquidity Magnet Zones', desc: 'Uses VWAP 2σ bands and Pivot R1/S1 levels to pinpoint magnet zones.', color: 'border-purple-600/40 text-purple-400 bg-purple-600/10', icon: Flame, active: true },
    { id: 'mempool-fees', title: 'BTC Mempool Fee & Congestion (Mempool.space)', desc: 'Real-time sat/vB Bitcoin network confirmation fee tracker.', color: 'border-yellow-500/40 text-yellow-400 bg-yellow-500/10', icon: Pickaxe, active: true, badge: 'API' },
    { id: 'defillama-api', title: 'DefiLlama Global TVL Tracker', desc: 'Live Total Value Locked across all DeFi blockchains via DefiLlama.', color: 'border-cyan-600/40 text-cyan-300 bg-cyan-600/10', icon: LineChart, active: true, badge: 'API' },
    { id: 'dxy', title: 'BTC Benchmark Alignment', desc: 'Cross-checks altcoin directional signals against live BTC 1H trend.', color: 'border-pink-600/40 text-pink-400 bg-pink-600/10', icon: Globe, active: true },
    { id: 'contract-auditor', title: 'Token Security & Contract Auditor', desc: 'Scans liquidity and contract risks before high-volatility entries.', color: 'border-rose-400/40 text-rose-200 bg-rose-400/10', icon: ShieldAlert, active: true, badge: 'AI' },
  ]);

  // SECTION 6: TECHNICAL OSCILLATORS & TREND SYSTEMS
  const [section6, setSection6] = useState([
    { id: 'supertrend-free', title: 'ATR Dynamic Trend Bands', desc: 'Dynamic support/resistance using live 1H ATR(14).', color: 'border-violet-500/40 text-violet-400 bg-violet-500/10', icon: TrendingUp, active: true },
    { id: 'rsi', title: 'Relative Strength Index (RSI 14)', desc: 'Live 1H RSI momentum oscillator.', color: 'border-rose-500/40 text-rose-400 bg-rose-500/10', icon: Activity, active: true },
    { id: 'macd-free', title: 'MACD Histogram (12/26/9)', desc: 'Real-time EMA convergence/divergence histogram.', color: 'border-slate-400/40 text-slate-300 bg-slate-500/10', icon: Zap, active: true },
    { id: 'bb', title: 'Bollinger Bands (20, 2)', desc: 'Live 1H volatility envelope around SMA(20).', color: 'border-zinc-400/40 text-zinc-300 bg-zinc-500/10', icon: Waves, active: true },
    { id: 'pivots-free', title: 'Pivot Points (Standard P / R1 / S1)', desc: 'Calculated strictly from prior 24H Binance High/Low/Close.', color: 'border-neutral-400/40 text-neutral-300 bg-neutral-500/10', icon: Target, active: true },
    { id: 'stoch-rsi', title: 'Stochastic RSI (%K)', desc: 'Live oscillator tracking overbought (>80) and oversold (<20) zones.', color: 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10', icon: Radio, active: true },
    { id: 'ma-ribbon', title: 'EMA(20) / EMA(50) Trend Ribbon', desc: 'Live 1H institutional moving average alignment.', color: 'border-blue-600/40 text-blue-300 bg-blue-600/10', icon: TrendingUp, active: true },
    { id: 'custom-script-builder', title: 'Multi-Condition Confluence Scorer', desc: 'Combines 5 live institutional rules into a 0-100% score.', color: 'border-teal-400/40 text-teal-200 bg-teal-400/10', icon: Code, active: true, badge: 'PRO' },
  ]);

  // SECTION 7: RISK MANAGEMENT & DERIVATIVES INTELLIGENCE
  const [section7, setSection7] = useState([
    { id: 'pos-calc', title: 'ATR Position Size & Stop-Loss', desc: 'Computes stop distance and margin sizing using real 1H ATR.', color: 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10', icon: Sliders, active: true, badge: 'PRO' },
    { id: 'rr-assistant', title: 'Risk-to-Reward (RR) Assistant', desc: 'Real R:R ratio computed from entry, SL, and TP3 levels.', color: 'border-blue-500/40 text-blue-400 bg-blue-500/10', icon: Target, active: true, badge: 'PRO' },
    { id: 'oi-delta', title: 'Open Interest (OI) Live Monitor', desc: 'Real Binance Futures open interest contracts per symbol.', color: 'border-cyan-500/40 text-cyan-300 bg-cyan-500/10', icon: TrendingUp, active: true, badge: 'API' },
    { id: 'options-gex', title: 'Deribit BTC Options Put/Call & IV', desc: 'Live options open interest, Put/Call ratio, and average Mark IV.', color: 'border-purple-500/40 text-purple-300 bg-purple-500/10', icon: BarChart3, active: true, badge: 'API' },
    { id: 'orderbook-wall', title: 'Orderbook Imbalance & Wall Detector', desc: 'Real-time L2 bid/ask dollar volume ratio and largest price walls.', color: 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10', icon: ShieldCheck, active: true, badge: 'PRO' },
    { id: 'vwap-bands', title: 'VWAP Standard Deviation Bands (1σ/2σ)', desc: 'Dynamic mean-reversion bands anchored to rolling 24H Binance VWAP.', color: 'border-blue-500/40 text-blue-300 bg-blue-500/10', icon: LineChart, active: true, badge: 'PRO' },
    { id: 'adx-strength', title: 'ADX(14) Trend Strength Meter', desc: 'Measures 1H trend directional strength (>25 indicates strong trend).', color: 'border-indigo-500/40 text-indigo-300 bg-indigo-500/10', icon: Activity, active: true, badge: 'PRO' },
    { id: 'spot-perp-cvd', title: '5H Taker Buy/Sell Volume Share', desc: 'Live taker buyer percentage computed from 1H kline volume delta.', color: 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10', icon: Database, active: true, badge: 'PRO' },
  ]);

  const toggleInList = (setter: React.Dispatch<React.SetStateAction<any[]>>) => (id: string) => {
    setter(prev => prev.map(i => (i.id === id ? { ...i, active: !i.active } : i)));
  };

  const sections = [
    { secIndex: 1, title: 'Smart Money & Core Technicals', colorClass: 'text-blue-400', items: section1, toggleFn: toggleInList(setSection1) },
    { secIndex: 2, title: 'Order Flow & Market Microstructure', colorClass: 'text-emerald-400', items: section2, toggleFn: toggleInList(setSection2) },
    { secIndex: 3, title: 'AI & Quantitative Analysis', colorClass: 'text-purple-400', items: section3, toggleFn: toggleInList(setSection3) },
    { secIndex: 4, title: 'Sentiment, Macro & Public Feeds', colorClass: 'text-sky-400', items: section4, toggleFn: toggleInList(setSection4) },
    { secIndex: 5, title: 'On-Chain & Network Metrics', colorClass: 'text-pink-400', items: section5, toggleFn: toggleInList(setSection5) },
    { secIndex: 6, title: 'Oscillators & Classic Technicals', colorClass: 'text-amber-400', items: section6, toggleFn: toggleInList(setSection6) },
    { secIndex: 7, title: 'Derivatives, VWAP & Risk Metrics', colorClass: 'text-cyan-300', items: section7, toggleFn: toggleInList(setSection7) },
  ];

  const btcPrice = getLivePrice('BTCUSDT');
  const ethPrice = getLivePrice('ETHUSDT');
  const symLivePrice = getLivePrice(activeSymbol) || liveFeeds?.lastClose || 0;
  const fng = liveFeeds?.macro.fearGreed;
  const fngColor = !fng
    ? 'text-slate-400'
    : fng.value >= 55
    ? 'text-emerald-400'
    : fng.value >= 45
    ? 'text-amber-300'
    : 'text-rose-400';

  const tech = liveFeeds?.technicals;
  const ob = liveFeeds?.orderbook;
  const deriv = liveFeeds?.derivatives;
  const macro = liveFeeds?.macro;

  const isTrendBullish = tech ? tech.ema20 >= tech.ema50 && symLivePrice >= tech.vwap : null;

  const handleOpenIndicator = (item: any) => {
    setAnalysisNote(null);
    setSelectedIndicator(item);
  };

  const renderSection = (title: string, colorClass: string, items: any[], toggleFn: (id: string) => void, secIndex: number) => {
    const q = searchQuery.trim().toLowerCase();
    const filteredItems = q
      ? items.filter(i => i.title.toLowerCase().includes(q) || i.desc.toLowerCase().includes(q))
      : items;
    if (q && filteredItems.length === 0) return null;

    const isCollapsed = collapsed[secIndex];
    return (
      <div key={secIndex}>
        <div
          onClick={() => toggleSection(secIndex)}
          className="flex items-center justify-between mb-3 cursor-pointer bg-[#131722] p-3 rounded-2xl border border-slate-800 shadow-md transition-all hover:border-slate-700"
        >
          <h2 className={`text-xs font-bold uppercase tracking-wider ${colorClass} flex items-center gap-1.5`}>
            <Layers className="w-4 h-4" /> {title} ({filteredItems.filter(i => i.active).length} Active)
          </h2>
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-[#94A3B8]">{filteredItems.length} total</span>
            {isCollapsed ? <ChevronDown className="w-4 h-4 text-[#94A3B8]" /> : <ChevronUp className="w-4 h-4 text-[#94A3B8]" />}
          </div>
        </div>

        {!isCollapsed && (
          <div className="space-y-3">
            {filteredItems.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.id}
                  onClick={() => handleOpenIndicator(item)}
                  className="bg-[#131722]/80 border border-slate-800 hover:border-blue-500/50 p-4 rounded-3xl transition-all shadow-lg group relative overflow-hidden cursor-pointer"
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-3.5 pr-3">
                      <div className={`w-12 h-12 rounded-2xl border flex items-center justify-center shrink-0 shadow-lg ${item.color} relative`}>
                        <Icon className="w-6 h-6" />
                        <span className={`absolute -top-1 -right-1 font-black text-[8px] px-1.5 py-0.5 rounded-full uppercase ${
                          item.badge === 'AI' ? 'bg-purple-500 text-white' : item.badge === 'PRO' ? 'bg-emerald-600 text-white' : item.badge === 'API' ? 'bg-blue-600 text-white' : 'bg-emerald-500 text-slate-950'
                        }`}>
                          {item.badge || 'LIVE'}
                        </span>
                      </div>
                      <div>
                        <h3 className="font-extrabold text-sm mb-0.5 text-white group-hover:text-blue-400 transition-colors">{item.title}</h3>
                        <p className="text-[11px] text-[#94A3B8] leading-normal">{item.desc}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); toggleFn(item.id); }}
                        className={`w-12 h-7 rounded-full transition-all relative p-1 cursor-pointer shrink-0 ${
                          item.active ? 'bg-blue-600 shadow-lg shadow-blue-500/50' : 'bg-slate-800'
                        }`}
                      >
                        <div className={`w-5 h-5 rounded-full bg-white transition-all transform ${item.active ? 'translate-x-5' : 'translate-x-0'}`} />
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t border-slate-800/80 mt-2 text-[10px] text-[#94A3B8]">
                    <span className="flex items-center gap-1 text-emerald-400">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                      <span>Live {activeSymbol} telemetry ready</span>
                    </span>
                    <span className="text-blue-400 font-semibold">Tap for live readings →</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-28 px-4 pt-6 max-w-md mx-auto relative overflow-hidden">
      {/* Background glow */}
      <div className="absolute top-0 right-0 w-80 h-80 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-20 left-0 w-80 h-80 bg-purple-600/10 rounded-full blur-3xl pointer-events-none" />

      {/* Top App Bar */}
      <div className="flex items-center justify-between mb-4 z-10 relative">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setCurrentScreen('home')}
            className="w-10 h-10 rounded-2xl bg-[#131722] border border-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-lg font-black tracking-tight">Institutional Terminal</h1>
            <div className="flex items-center gap-1.5 text-[10px] text-emerald-400">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>LIVE PUBLIC FEEDS • {activeSymbol}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSearch(prev => !prev)}
            className={`w-10 h-10 rounded-2xl border flex items-center justify-center cursor-pointer ${
              showSearch ? 'bg-blue-600/20 border-blue-500 text-blue-300' : 'bg-[#131722] border-slate-800 text-[#94A3B8] hover:text-white'
            }`}
            title="Search indicators"
          >
            <Search className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => fetchLiveFeeds(activeSymbol)}
            className="w-10 h-10 rounded-2xl bg-[#131722] border border-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer"
            title="Refresh live feeds"
          >
            <RefreshCw className={`w-4 h-4 ${loadingFeeds ? 'animate-spin text-emerald-400' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setCurrentScreen('notifications')}
            className="w-10 h-10 rounded-2xl bg-[#131722] border border-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer relative"
            title="Notifications"
          >
            <Bell className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Inline Search Box */}
      {showSearch && (
        <div className="mb-4 z-10 relative">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter indicators (e.g. VWAP, RSI, Orderbook, Options)..."
            className="w-full bg-[#131722] border border-blue-500/50 rounded-2xl px-4 py-2.5 text-xs text-white outline-none placeholder:text-slate-500"
          />
        </div>
      )}

      {/* Symbol Selector Pills */}
      <div className="flex gap-1.5 overflow-x-auto pb-2 mb-3 z-10 relative scrollbar-none">
        {MONITORED_SYMBOLS.map(sym => (
          <button
            key={sym}
            type="button"
            onClick={() => setActiveSymbol(sym)}
            className={`px-3 py-1.5 rounded-xl text-[11px] font-bold whitespace-nowrap cursor-pointer transition-all ${
              activeSymbol === sym
                ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30'
                : 'bg-[#131722] border border-slate-800 text-[#94A3B8] hover:text-white'
            }`}
          >
            {sym.replace('USDT', '/USDT')}
          </button>
        ))}
      </div>

      {/* Real-Time Summary Card */}
      <div className="bg-[#131722]/90 border border-slate-800/80 rounded-3xl p-4 mb-4 backdrop-blur-md shadow-xl z-10 relative">
        <div className="grid grid-cols-3 gap-2 text-center mb-3 pb-3 border-b border-slate-800">
          <div className="border-r border-slate-800 pr-2">
            <div className="text-[10px] text-[#94A3B8]">Fear &amp; Greed</div>
            <div className={`text-xs font-black mt-1 uppercase ${fngColor}`}>
              {fng ? `${fng.label} (${fng.value})` : 'Syncing...'}
            </div>
          </div>
          <div className="border-r border-slate-800 pr-2">
            <div className="text-[10px] text-[#94A3B8]">{activeSymbol.replace('USDT', '')} Live</div>
            <div className="text-xs font-black text-white mt-1 font-mono">
              {symLivePrice > 0 ? `$${formatDynamicPrice(symLivePrice)}` : '--'}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#94A3B8]">RSI(14) • ADX</div>
            <div className="text-xs font-black text-blue-400 mt-1 font-mono">
              {tech?.rsi14 !== null && tech?.rsi14 !== undefined ? tech.rsi14 : '--'} • {tech?.adx14 !== null && tech?.adx14 !== undefined ? tech.adx14 : '--'}
            </div>
          </div>
        </div>

        {/* Live Orderbook, Futures, Mempool, Deribit, DefiLlama Telemetry Grid */}
        <div className="grid grid-cols-2 gap-2 text-[10px] font-mono">
          <div className="bg-[#0B0E14] p-2.5 rounded-2xl border border-slate-800/80">
            <div className="text-[#94A3B8]">Binance L2 Bid Share</div>
            <div className={`font-bold mt-0.5 ${(ob?.bidPct ?? 50) >= 50 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {ob?.bidPct !== null && ob?.bidPct !== undefined ? `${ob.bidPct}% Bids (${ob.spreadBps} bps)` : 'Loading...'}
            </div>
          </div>
          <div className="bg-[#0B0E14] p-2.5 rounded-2xl border border-slate-800/80">
            <div className="text-[#94A3B8]">Futures Funding / OI</div>
            <div className="font-bold text-amber-300 mt-0.5">
              {deriv?.fundingRatePct !== null && deriv?.fundingRatePct !== undefined
                ? `${deriv.fundingRatePct >= 0 ? '+' : ''}${deriv.fundingRatePct}% • ${deriv.openInterestContracts ? Math.round(deriv.openInterestContracts).toLocaleString() : '--'}`
                : 'Spot Pair / Syncing'}
            </div>
          </div>
          <div className="bg-[#0B0E14] p-2.5 rounded-2xl border border-slate-800/80">
            <div className="text-[#94A3B8]">BTC Mempool / Deribit IV</div>
            <div className="font-bold text-cyan-300 mt-0.5">
              {macro?.mempoolFees ? `${macro.mempoolFees.fastestFee} sat/vB` : '--'}
              {macro?.deribitOptions ? ` • IV ${macro.deribitOptions.avgIvPct}%` : ''}
            </div>
          </div>
          <div className="bg-[#0B0E14] p-2.5 rounded-2xl border border-slate-800/80">
            <div className="text-[#94A3B8]">DeFiLlama TVL / Options PCR</div>
            <div className="font-bold text-purple-300 mt-0.5">
              {macro?.totalDeFiTvlUsd ? `$${(macro.totalDeFiTvlUsd / 1e9).toFixed(1)}B` : '--'}
              {macro?.deribitOptions ? ` • PCR ${macro.deribitOptions.putCallRatio}` : ''}
            </div>
          </div>
        </div>
      </div>

      {/* Scrollable Sections */}
      <div className="space-y-6 z-10 relative mb-6">
        {sections.map(s => renderSection(s.title, s.colorClass, s.items, s.toggleFn, s.secIndex))}
      </div>

      {/* Expand / Collapse All FAB */}
      <button
        type="button"
        onClick={handleToggleAllSections}
        title={allCollapsed ? 'Expand all sections' : 'Collapse all sections'}
        className="fixed bottom-24 right-6 w-12 h-12 bg-gradient-to-tr from-cyan-500 to-blue-600 rounded-2xl flex items-center justify-center text-white shadow-2xl shadow-cyan-500/40 z-50 cursor-pointer hover:scale-105 transition-transform"
      >
        <Sliders className="w-5 h-5" />
      </button>

      {/* Interactive Indicator Detail Modal Powered by Real Public API Data */}
      {selectedIndicator && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-[#131722] border border-slate-700 w-full max-w-md rounded-3xl p-6 relative shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className={`w-10 h-10 rounded-xl border flex items-center justify-center ${selectedIndicator.color}`}>
                  <selectedIndicator.icon className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-extrabold text-base text-white">{selectedIndicator.title}</h3>
                  <span className="text-[10px] text-emerald-400 uppercase font-semibold">
                    ● Live {activeSymbol} Public API Readings
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedIndicator(null)}
                className="w-8 h-8 rounded-full bg-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-[#94A3B8] mb-4 bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              {selectedIndicator.desc}
            </p>

            {/* Live Prices */}
            <div className="grid grid-cols-2 gap-3 mb-4">
              <div className="bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
                <div className="text-[10px] text-[#94A3B8]">{activeSymbol.replace('USDT', '/USDT')} Live</div>
                <div className={`text-sm font-bold mt-0.5 font-mono ${symLivePrice <= 0 && hasFeedError ? 'text-rose-400 text-xs' : 'text-emerald-400'}`}>
                  {symLivePrice > 0 ? `$${formatDynamicPrice(symLivePrice)}` : hasFeedError ? 'API Connection Error' : 'Fetching...'}
                </div>
              </div>
              <div className="bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
                <div className="text-[10px] text-[#94A3B8]">BTC / ETH Benchmark</div>
                <div className="text-xs font-bold text-blue-400 mt-1 font-mono">
                  {btcPrice > 0 ? `$${formatDynamicPrice(btcPrice)}` : '--'} / {ethPrice > 0 ? `$${formatDynamicPrice(ethPrice)}` : '--'}
                </div>
              </div>
            </div>

            {/* Real Calculated Indicator Levels */}
            <div className="bg-[#0B0E14] p-4 rounded-2xl border border-slate-800 mb-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8]">1H Structure &amp; VWAP Bias</span>
                <span className={`px-2 py-0.5 rounded-lg text-[10px] font-black uppercase border ${
                  isTrendBullish === null
                    ? 'bg-slate-800 text-slate-300 border-slate-700'
                    : isTrendBullish
                    ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40'
                    : 'bg-rose-500/20 text-rose-400 border-rose-500/40'
                }`}>
                  {isTrendBullish === null
                    ? 'Syncing...'
                    : `${isTrendBullish ? 'BULLISH' : 'BEARISH'} (RSI ${tech?.rsi14 ?? '--'})`}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8]">24H Pivot Resistance (R1) / VWAP +1σ</span>
                <span className="font-bold text-white font-mono">
                  {tech ? `$${formatDynamicPrice(tech.pivotR1)} / $${formatDynamicPrice(tech.vwapStd1Upper)}` : '--'}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8]">24H Pivot Support (S1) / Fib 0.618</span>
                <span className="font-bold text-white font-mono">
                  {tech ? `$${formatDynamicPrice(tech.pivotS1)} / $${formatDynamicPrice(tech.fib618)}` : '--'}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8]">Top Depth Bid / Ask Walls</span>
                <span className="font-bold text-amber-400 font-mono">
                  {ob?.topBidWall?.price
                    ? `$${formatDynamicPrice(ob.topBidWall.price)} / $${formatDynamicPrice(ob.topAskWall.price)}`
                    : '--'}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8]">1H ATR(14) &amp; Taker Buy Share</span>
                <span className="font-bold text-cyan-300 font-mono">
                  {tech ? `${tech.atrPct ?? '--'}% ATR • ${tech.takerBuyPct ?? '--'}% Buys` : '--'}
                </span>
              </div>
            </div>

            {analysisNote && (
              <div className="mb-3 p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-300 font-mono">
                {analysisNote}
              </div>
            )}

            <button
              type="button"
              disabled={loadingFeeds}
              onClick={async () => {
                await fetchLiveFeeds(activeSymbol);
                setAnalysisNote(
                  `Refreshed ${activeSymbol} @ ${new Date().toLocaleTimeString()} • VWAP $${tech ? formatDynamicPrice(tech.vwap) : '--'} • MACD Hist ${tech?.macdHist ?? '--'}`
                );
              }}
              className="w-full py-3.5 bg-gradient-to-r from-blue-600 to-emerald-500 text-white font-bold text-sm rounded-2xl shadow-lg shadow-blue-600/30 hover:opacity-95 transition-opacity cursor-pointer flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <Zap className="w-4 h-4" />
              <span>{loadingFeeds ? 'Refreshing Public Feeds...' : `Refresh Live ${activeSymbol} Snapshot`}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
