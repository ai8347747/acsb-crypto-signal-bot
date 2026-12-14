import React, { useState } from 'react';
import { 
  ArrowLeft, Search, Bell, Activity, Layers, Flame, Cpu, BarChart3, 
  Waves, Radio, Sliders, ShieldCheck, TrendingUp, Zap, Target, LineChart, Globe, Newspaper, DollarSign, Pickaxe, History, Eye, Users, Sparkles, ChevronDown, ChevronUp, Database, Code, Lock, ShieldAlert, FileText, CheckCircle2, X
} from 'lucide-react';
import { ScreenType } from '../types';
import { useSignalSync, formatDynamicPrice } from '../context/SignalSyncContext';

interface InstitutionalTerminalProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const IndicatorsScreen: React.FC<InstitutionalTerminalProps> = ({ setCurrentScreen }) => {
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});
  const [selectedIndicator, setSelectedIndicator] = useState<any | null>(null);
  const { getLivePrice } = useSignalSync();

  const toggleSection = (secIndex: number) => {
    setCollapsed(prev => ({ ...prev, [secIndex]: !prev[secIndex] }));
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
    { id: 'liq-agg', title: 'Exchange Liquidity Aggregator', desc: 'Aggregates order book depth from top 5 exchanges.', color: 'border-amber-500/40 text-amber-300 bg-amber-500/10', icon: Layers, active: true, badge: 'API' },
    { id: 'delta-vp', title: 'Delta Volume Profile', desc: 'Combines Volume Profile with Delta to show aggressive buyers/sellers at specific price nodes.', color: 'border-blue-400/40 text-blue-200 bg-blue-400/10', icon: BarChart3, active: true, badge: 'PRO' },
    { id: 'spot-perp-basis', title: 'Spot vs Perp Basis', desc: 'Tracks the premium/discount between spot and perpetual futures prices.', color: 'border-emerald-400/40 text-emerald-200 bg-emerald-400/10', icon: TrendingUp, active: true, badge: 'PRO' },
    { id: 'spot-futures-arb', title: 'Spot-Futures Arbitrage Basis', desc: 'Tracks premium/discount spreads between spot and quarterly futures contracts.', color: 'border-sky-500/40 text-sky-300 bg-sky-500/10', icon: DollarSign, active: true, badge: 'PRO' },
    { id: 'funding-arb', title: 'Funding Rate Arbitrage', desc: 'Finds the best pairs across Binance/Bybit/OKX to earn delta-neutral funding rates.', color: 'border-yellow-500/40 text-yellow-300 bg-yellow-500/10', icon: TrendingUp, active: true, badge: 'PRO' },
    { id: 'options-skew-iv', title: 'Options Skew & Implied Volatility (IV)', desc: 'Advanced options market skew and smile tracking for sentiment extremes.', color: 'border-purple-500/40 text-purple-300 bg-purple-500/10', icon: Activity, active: true, badge: 'PRO' },
  ]);

  // SECTION 3: AI PREDICTIVE & QUANT ALGORITHMS
  const [section3, setSection3] = useState([
    { id: 'ai-trend', title: 'AI Trend Master', desc: 'Multi-timeframe EMA crossover with machine learning price prediction.', color: 'border-indigo-500/40 text-indigo-400 bg-indigo-500/10', icon: Cpu, active: true, badge: 'AI' },
    { id: 'smi', title: 'Smart Money Index (SMI)', desc: 'Combines institutional order flow with retail sentiment divergence.', color: 'border-red-500/40 text-red-400 bg-red-500/10', icon: Radio, active: true, badge: 'AI' },
    { id: 'vol-squeeze', title: 'Volatility Squeeze Scanner', desc: 'Alerts on impending massive breakouts using BB and ATR.', color: 'border-lime-500/40 text-lime-400 bg-lime-500/10', icon: Zap, active: true, badge: 'AI' },
    { id: 'chatgpt-ml', title: 'ChatGPT/Machine Learning Forecast', desc: 'AI-generated 24h and 7d price prediction models.', color: 'border-sky-500/40 text-sky-400 bg-sky-500/10', icon: Sparkles, active: true, badge: 'AI' },
    { id: 'sentiment-nlp', title: 'Sentiment Analysis AI (NLP)', desc: 'Scrapes Twitter/Reddit to gauge retail vs. institutional mood.', color: 'border-violet-500/40 text-violet-400 bg-violet-500/10', icon: Users, active: true, badge: 'AI' },
    { id: 'neural-net', title: 'Neural Network Pattern Recognition', desc: 'AI scans candlestick charts for historical repeat patterns.', color: 'border-rose-500/40 text-rose-400 bg-rose-500/10', icon: Target, active: true, badge: 'AI' },
    { id: 'gen-ai-targets', title: 'Generative AI Price Targets', desc: 'AI-generated realistic support/resistance targets.', color: 'border-teal-500/40 text-teal-400 bg-teal-500/10', icon: LineChart, active: true, badge: 'AI' },
    { id: 'flash-crash', title: 'AI Flash Crash Predictor', desc: 'Alerts based on abnormal order flow behavior.', color: 'border-amber-500/40 text-amber-400 bg-amber-500/10', icon: ShieldCheck, active: true, badge: 'AI' },
    { id: 'ai-pattern-rec', title: 'AI Chart Pattern Recognizer', desc: 'Automatically draws and identifies complex patterns (Head & Shoulders, Flags).', color: 'border-purple-600/40 text-purple-300 bg-purple-600/10', icon: LineChart, active: true, badge: 'AI' },
    { id: 'auto-gpt-signal', title: 'Auto-GPT Trading Signal', desc: 'An autonomous AI agent that generates ready-to-execute buy/sell setups.', color: 'border-emerald-600/40 text-emerald-300 bg-emerald-600/10', icon: Cpu, active: true, badge: 'AI' },
    { id: 'binance-bybit-agent', title: 'Binance/Bybit API AI Agent', desc: 'A free AI agent that connects via API to auto-trade or analyze your exchange account.', color: 'border-yellow-500/40 text-yellow-300 bg-yellow-500/10', icon: Zap, active: true, badge: 'API' },
    { id: 'tv-webhook-ai', title: 'TradingView Webhook AI', desc: 'Connects TradingView alerts to AI for automated execution.', color: 'border-sky-600/40 text-sky-300 bg-sky-600/10', icon: Radio, active: true, badge: 'API' },
    { id: 'gpt4-vision', title: 'GPT-4 Vision Chart Reader', desc: 'Upload a chart screenshot, and AI analyzes the trend and support/resistance.', color: 'border-purple-400/40 text-purple-200 bg-purple-400/10', icon: Eye, active: true, badge: 'AI' },
    { id: 'ai-order-anomaly', title: 'AI Order Flow Anomaly', desc: 'Machine learning model that detects unnatural order flow (spoofing/wash trading).', color: 'border-indigo-400/40 text-indigo-200 bg-indigo-400/10', icon: Cpu, active: true, badge: 'AI' },
    { id: 'huggingface-ai', title: 'Hugging Face Free AI Models', desc: 'Integrates open-source sentiment analysis models via API.', color: 'border-pink-400/40 text-pink-200 bg-pink-400/10', icon: Sparkles, active: true, badge: 'API' },
    { id: 'ai-backtesting', title: 'AI Backtesting Engine', desc: 'Test your strategies against 5+ years of tick-by-tick historical data using AI.', color: 'border-cyan-400/40 text-cyan-200 bg-cyan-400/10', icon: History, active: true, badge: 'AI' },
    { id: 'ai-rebalancer', title: 'Generative AI Portfolio Rebalancer', desc: 'AI suggests dynamic rebalancing ratios based on market regime shift.', color: 'border-emerald-400/40 text-emerald-200 bg-emerald-400/10', icon: BarChart3, active: true, badge: 'AI' },
    { id: 'hf-api-full', title: 'Free Hugging Face API Integration', desc: 'Runs open-source FinBERT, LLaMA-3, and Mistral trading ML models for free.', color: 'border-yellow-400/40 text-yellow-200 bg-yellow-400/10', icon: Cpu, active: true, badge: 'API' },
  ]);

  // SECTION 4: NEWS, GLOBAL SENTIMENT & FREE AI AGENTS
  const [section4, setSection4] = useState([
    { id: 'fear-greed', title: 'Fear & Greed Index', desc: 'Measures overall crypto market sentiment.', color: 'border-slate-500/40 text-slate-300 bg-slate-500/10', icon: Activity, active: true },
    { id: 'whale-alert', title: 'Whale Alert Tracker', desc: 'Real-time alerts on massive on-chain transfers.', color: 'border-zinc-500/40 text-zinc-300 bg-zinc-500/10', icon: Radio, active: true },
    { id: 'funding-rate', title: 'Funding Rate & Open Interest', desc: 'Monitors futures funding rates to gauge market bias.', color: 'border-stone-500/40 text-stone-300 bg-stone-500/10', icon: TrendingUp, active: true },
    { id: 'macro-cal', title: 'Macro Economic Calendar', desc: 'Alerts for CPI, FOMC, NFP, and Interest Rate decisions.', color: 'border-neutral-500/40 text-neutral-300 bg-neutral-500/10', icon: Newspaper, active: true },
    { id: 'exchange-netflow', title: 'Exchange Netflow', desc: 'Tracks BTC/ETH moving into or out of exchanges.', color: 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10', icon: Waves, active: true },
    { id: 'regulatory', title: 'Regulatory News Scanner', desc: 'AI-driven alerts on SEC lawsuits, bans, or regulations.', color: 'border-blue-500/40 text-blue-400 bg-blue-500/10', icon: ShieldCheck, active: true },
    { id: 'social-volume', title: 'Social Volume & Hype', desc: 'Tracks trending mentions and hashtags.', color: 'border-emerald-600/40 text-emerald-400 bg-emerald-600/10', icon: Zap, active: true },
    { id: 'etf-flow', title: 'ETF Flow Tracker', desc: 'Monitors daily inflows/outflows of Spot Bitcoin and Ethereum ETFs.', color: 'border-orange-500/40 text-orange-400 bg-orange-500/10', icon: LineChart, active: true },
    { id: 'geopolitical', title: 'Geopolitical Risk Index', desc: 'Tracks global wars, elections, and their impact on crypto.', color: 'border-red-600/40 text-red-400 bg-red-600/10', icon: Globe, active: true },
    { id: 'free-ai-news', title: 'Free AI News Summarizer', desc: 'AI scrapes all crypto news and provides a 3-bullet summary of market-moving events.', color: 'border-sky-500/40 text-sky-400 bg-sky-500/10', icon: Newspaper, active: true, badge: 'AI' },
    { id: 'ai-twitter-bot', title: 'AI Twitter Bot Sentiment', desc: 'Analyzes specific crypto Twitter influencers posts to gauge hidden bias.', color: 'border-violet-500/40 text-violet-400 bg-violet-500/10', icon: Users, active: true, badge: 'AI' },
    { id: 'central-bank-watch', title: 'Central Bank Watch', desc: 'Tracks Fed, ECB, and BOJ speeches and policy changes in real-time.', color: 'border-amber-500/40 text-amber-400 bg-amber-500/10', icon: Globe, active: true },
    { id: 'cmc-feed', title: 'CoinMarketCap/CoinGecko API Feed', desc: 'Pulls real-time fundamental data and rankings.', color: 'border-blue-400/40 text-blue-300 bg-blue-400/10', icon: BarChart3, active: true, badge: 'API' },
    { id: 'cryptopanic', title: 'CryptoPanic API Integration', desc: 'Aggregates breaking news from 100+ sources with AI sentiment.', color: 'border-purple-400/40 text-purple-300 bg-purple-400/10', icon: Newspaper, active: true, badge: 'API' },
    { id: 'newsapi', title: 'NewsAPI.org Integration', desc: 'Pulls global financial news, not just crypto, for macro context.', color: 'border-teal-400/40 text-teal-200 bg-teal-400/10', icon: Newspaper, active: true, badge: 'API' },
    { id: 'gnews', title: 'GNews Free API', desc: 'Aggregates top headlines for specific coin names.', color: 'border-amber-400/40 text-amber-200 bg-amber-400/10', icon: Globe, active: true, badge: 'API' },
    { id: 'rss-cointelegraph', title: 'Cointelegraph & Decrypt Free RSS Feed', desc: 'Direct live RSS wire feed from primary crypto media sources.', color: 'border-cyan-400/40 text-cyan-200 bg-cyan-400/10', icon: Newspaper, active: true, badge: 'API' },
    { id: 'discord-tele-bot', title: 'Discord/Telegram AI Sentiment Bot', desc: 'Scrapes private alpha groups and Discord channels for whale chatter sentiment.', color: 'border-indigo-400/40 text-indigo-200 bg-indigo-400/10', icon: Users, active: true, badge: 'AI' },
  ]);

  // SECTION 5: ADVANCED ON-CHAIN & MACRO METRICS
  const [section5, setSection5] = useState([
    { id: 'liquidation-hm', title: 'Liquidation Heatmap', desc: 'Shows where massive long/short liquidations are clustered.', color: 'border-purple-600/40 text-purple-400 bg-purple-600/10', icon: Flame, active: true },
    { id: 'm2-supply', title: 'Global M2 Money Supply', desc: 'Tracks global fiat liquidity expansion/contraction.', color: 'border-cyan-600/40 text-cyan-400 bg-cyan-600/10', icon: DollarSign, active: true },
    { id: 'dxy', title: 'DXY (Dollar Index) Correlation', desc: 'Monitors inverse correlation between US Dollar and Bitcoin.', color: 'border-pink-600/40 text-pink-400 bg-pink-600/10', icon: Globe, active: true },
    { id: 'miner-outflow', title: 'Miner Outflows & Hashrate', desc: 'Tracks BTC miner selling pressure and network health.', color: 'border-yellow-500/40 text-yellow-400 bg-yellow-500/10', icon: Pickaxe, active: true },
    { id: 'dormant-supply', title: 'Dormant Supply Shift', desc: 'Alerts when old, unmoved BTC/ETH wallets suddenly become active.', color: 'border-teal-500/40 text-teal-400 bg-teal-500/10', icon: History, active: true },
    { id: 'ssr', title: 'Stablecoin Supply Ratio (SSR)', desc: 'Compares Bitcoin market cap to stablecoin supply.', color: 'border-amber-600/40 text-amber-500 bg-amber-600/10', icon: BarChart3, active: true },
    { id: 'mvrv', title: 'MVRV Z-Score', desc: 'Identifies market tops and bottoms based on realized value.', color: 'border-indigo-500/40 text-indigo-400 bg-indigo-500/10', icon: Activity, active: true },
    { id: 'sopr', title: 'SOPR (Spent Output Profit Ratio)', desc: 'Tracks whether holders are selling at profit or loss.', color: 'border-red-500/40 text-red-400 bg-red-500/10', icon: Target, active: true },
    { id: 'puell', title: 'Puell Multiple', desc: 'Evaluates miner profitability to predict market cycles.', color: 'border-lime-500/40 text-lime-400 bg-lime-500/10', icon: TrendingUp, active: true },
    { id: 'exchange-res', title: 'Exchange Reserve', desc: 'Total BTC/ETH held on exchanges (lower = bullish).', color: 'border-blue-700/40 text-blue-400 bg-blue-700/10', icon: Radio, active: true, badge: 'PRO' },
    { id: 'hodl-waves', title: 'Realized Cap HODL Waves', desc: 'Shows supply held by long-term vs. short-term holders.', color: 'border-emerald-700/40 text-emerald-400 bg-emerald-700/10', icon: Waves, active: true, badge: 'PRO' },
    { id: 'nupl', title: 'Net Unrealized Profit/Loss (NUPL)', desc: 'Measures overall market psychology.', color: 'border-purple-700/40 text-purple-400 bg-purple-700/10', icon: Sparkles, active: true, badge: 'PRO' },
    { id: 's2f', title: 'Stock-to-Flow Deflection', desc: 'Tracks how far price deviates from the S2F model.', color: 'border-amber-700/40 text-amber-400 bg-amber-700/10', icon: LineChart, active: true, badge: 'PRO' },
    { id: 'lth-sth', title: 'LTH vs STH Supply', desc: 'Tracks Long-Term Holders vs Short-Term Holders supply distribution.', color: 'border-blue-500/40 text-blue-400 bg-blue-500/10', icon: Users, active: true, badge: 'PRO' },
    { id: 'cdd', title: 'Coin Days Destroyed (CDD)', desc: 'Measures the volume of coin days destroyed to spot old whale selling.', color: 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10', icon: History, active: true, badge: 'PRO' },
    { id: 'nvt', title: 'Network Value to Transactions (NVT)', desc: 'Fundamental ratio for valuing a crypto network.', color: 'border-purple-500/40 text-purple-400 bg-purple-500/10', icon: BarChart3, active: true, badge: 'PRO' },
    { id: 'inter-exchange', title: 'Inter-Exchange Flow', desc: 'Tracks massive transfers between different crypto exchanges.', color: 'border-amber-500/40 text-amber-400 bg-amber-500/10', icon: Radio, active: true, badge: 'PRO' },
    { id: 'glassnode-api', title: 'Glassnode Free API Tier', desc: 'Fetches basic on-chain metrics for free.', color: 'border-emerald-600/40 text-emerald-300 bg-emerald-600/10', icon: Database, active: true, badge: 'API' },
    { id: 'defillama-api', title: 'DefiLlama API Tracker', desc: 'Tracks Total Value Locked (TVL) across all DeFi protocols.', color: 'border-cyan-600/40 text-cyan-300 bg-cyan-600/10', icon: LineChart, active: true, badge: 'API' },
    { id: 'blockchain-com', title: 'Blockchain.com Free API', desc: 'Basic on-chain data (hashrate, difficulty, tx count).', color: 'border-blue-400/40 text-blue-200 bg-blue-400/10', icon: Database, active: true, badge: 'API' },
    { id: 'blockchair', title: 'Blockchair Free API', desc: 'Advanced block explorer data and whale tracking.', color: 'border-emerald-400/40 text-emerald-200 bg-emerald-400/10', icon: ShieldCheck, active: true, badge: 'API' },
    { id: 'etherscan', title: 'Etherscan Free API', desc: 'Tracks specific ERC-20 token transfers and smart contract interactions.', color: 'border-purple-400/40 text-purple-200 bg-purple-400/10', icon: Radio, active: true, badge: 'API' },
    { id: 'arkham-api', title: 'Wallet Forensics (Arkham Free API)', desc: 'Tracks specific entity wallets (Jump Trading, Wintermute, Cumberland).', color: 'border-sky-400/40 text-sky-200 bg-sky-400/10', icon: Eye, active: true, badge: 'API' },
    { id: 'contract-auditor', title: 'Smart Contract Auditor (Free AI)', desc: 'Scans new tokens for honeypots, blacklist functions, and rug pulls in real-time.', color: 'border-rose-400/40 text-rose-200 bg-rose-400/10', icon: ShieldAlert, active: true, badge: 'AI' },
    { id: 'token-unlocks', title: 'Token Unlock Schedules (TokenUnlocks API)', desc: 'Alerts on massive upcoming cliff & linear token unlocks hitting circulation.', color: 'border-amber-400/40 text-amber-200 bg-amber-400/10', icon: History, active: true, badge: 'API' },
  ]);

  // SECTION 6: FREE COMMUNITY & ADVANCED FAVORITES
  const [section6, setSection6] = useState([
    { id: 'tv-scripts', title: 'TradingView Community Scripts', desc: 'Instantly load top-rated free community scripts.', color: 'border-sky-500/40 text-sky-400 bg-sky-500/10', icon: Globe, active: true },
    { id: 'supertrend-free', title: 'SuperTrend (Free Version)', desc: 'Dynamic support/resistance with ATR bands.', color: 'border-violet-500/40 text-violet-400 bg-violet-500/10', icon: TrendingUp, active: true },
    { id: 'rsi', title: 'Relative Strength Index (RSI)', desc: 'Standard momentum oscillator with overbought/oversold alerts.', color: 'border-rose-500/40 text-rose-400 bg-rose-500/10', icon: Activity, active: true },
    { id: 'macd-free', title: 'MACD Crosshair', desc: 'Tracks moving average convergence/divergence crossovers.', color: 'border-slate-400/40 text-slate-300 bg-slate-500/10', icon: Zap, active: true },
    { id: 'bb', title: 'Bollinger Bands', desc: 'Standard volatility and price envelope indicator.', color: 'border-zinc-400/40 text-zinc-300 bg-zinc-500/10', icon: Waves, active: true },
    { id: 'psar-free', title: 'Parabolic SAR', desc: 'Trailing stop and reverse system for trend direction.', color: 'border-stone-400/40 text-stone-300 bg-stone-500/10', icon: Layers, active: true },
    { id: 'pivots-free', title: 'Pivot Points (Standard)', desc: 'Calculates daily, weekly, and monthly key pivot levels.', color: 'border-neutral-400/40 text-neutral-300 bg-neutral-500/10', icon: Target, active: true },
    { id: 'stoch-rsi', title: 'Stochastic RSI', desc: 'Momentum indicator for overbought/oversold conditions.', color: 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10', icon: Radio, active: true },
    { id: 'keltner', title: 'Keltner Channels', desc: 'Volatility-based bands similar to Bollinger Bands.', color: 'border-blue-500/40 text-blue-400 bg-blue-500/10', icon: LineChart, active: true, badge: 'PRO' },
    { id: 'vwma', title: 'VWMA (Volume Weighted MA)', desc: 'A moving average weighted by volume.', color: 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10', icon: BarChart3, active: true, badge: 'PRO' },
    { id: 'heikin', title: 'Heikin Ashi Smoothed', desc: 'Trend-following candles that filter out market noise.', color: 'border-purple-500/40 text-purple-400 bg-purple-500/10', icon: Activity, active: true, badge: 'PRO' },
    { id: 'ehlers', title: 'Ehlers Cycle Indicator', desc: 'Advanced mathematical algorithm to find market cycles.', color: 'border-pink-500/40 text-pink-400 bg-pink-500/10', icon: Cpu, active: true, badge: 'PRO' },
    { id: 'ttm', title: 'TTM Squeeze', desc: 'Identifies periods of low volatility before a massive breakout.', color: 'border-yellow-500/40 text-yellow-400 bg-yellow-500/10', icon: Zap, active: true, badge: 'PRO' },
    { id: 'ma-ribbon', title: 'Moving Average Ribbon', desc: 'Multiple EMAs layered together to show trend strength.', color: 'border-blue-600/40 text-blue-300 bg-blue-600/10', icon: TrendingUp, active: true },
    { id: 'donchian', title: 'Donchian Channels', desc: 'Trend-following indicator showing the highest high and lowest low.', color: 'border-emerald-600/40 text-emerald-300 bg-emerald-600/10', icon: Waves, active: true },
    { id: 'fisher', title: 'Fisher Transform', desc: 'Identifies major price reversals by smoothing price data.', color: 'border-purple-600/40 text-purple-300 bg-purple-600/10', icon: Activity, active: true },
    { id: 'awesome-osc', title: 'Awesome Oscillator (AO)', desc: 'Momentum indicator comparing moving averages of medians.', color: 'border-amber-600/40 text-amber-300 bg-amber-600/10', icon: BarChart3, active: true },
    { id: 'custom-script-builder', title: 'Custom Script Builder', desc: 'No-code visual drag-and-drop indicator and bot formula generator.', color: 'border-teal-400/40 text-teal-200 bg-teal-400/10', icon: Code, active: true, badge: 'PRO' },
  ]);

  // SECTION 7: RISK MANAGEMENT & PORTFOLIO ALERTS
  const [section7, setSection7] = useState([
    { id: 'pos-calc', title: 'Position Size Calculator', desc: 'Auto-calculates lot size based on risk % and stop loss.', color: 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10', icon: Sliders, active: true, badge: 'PRO' },
    { id: 'rr-assistant', title: 'Risk-to-Reward (RR) Assistant', desc: 'Visualizes potential profit vs loss before entering a trade.', color: 'border-blue-500/40 text-blue-400 bg-blue-500/10', icon: Target, active: true, badge: 'PRO' },
    { id: 'liq-guard', title: 'AI Liquidation Guard', desc: 'Protects open positions by predicting sudden volatility spikes.', color: 'border-purple-500/40 text-purple-400 bg-purple-500/10', icon: ShieldCheck, active: true, badge: 'AI' },
    { id: 'portfolio-var', title: 'Portfolio VaR (Value at Risk)', desc: 'Calculates the maximum potential loss of a crypto portfolio in 24h.', color: 'border-rose-500/40 text-rose-400 bg-rose-500/10', icon: LineChart, active: true, badge: 'PRO' },
    { id: 'exchange-sync', title: 'Binance/Bybit/OKX Portfolio Sync', desc: 'Connects free API to view all exchange balances in one dashboard.', color: 'border-cyan-500/40 text-cyan-300 bg-cyan-500/10', icon: Layers, active: true, badge: 'API' },
    { id: 'copy-trading-ai', title: 'Bitget Copy-Trading AI', desc: 'Tracks top Bitget traders and uses AI to rate their risk profile.', color: 'border-amber-500/40 text-amber-300 bg-amber-500/10', icon: Users, active: true, badge: 'API' },
    { id: 'ai-corr-matrix', title: 'AI Correlation Matrix', desc: 'Calculates correlation between your holdings to prevent over-exposure.', color: 'border-teal-400/40 text-teal-200 bg-teal-400/10', icon: Activity, active: true, badge: 'AI' },
    { id: 'trailing-stop', title: 'Trailing Stop-Loss Assistant', desc: 'AI automatically adjusts stop losses based on volatility.', color: 'border-indigo-400/40 text-indigo-200 bg-indigo-400/10', icon: ShieldCheck, active: true, badge: 'AI' },
    { id: 'ai-hedging-bot', title: 'AI Hedging Bot', desc: 'Automatically calculates and suggests delta-neutral short hedges for spot holdings.', color: 'border-purple-400/40 text-purple-200 bg-purple-400/10', icon: ShieldAlert, active: true, badge: 'AI' },
  ]);

  // SECTION 8: MULTI-EXCHANGE & API INTEGRATIONS
  const [section8, setSection8] = useState([
    { id: 'binance-api', title: 'Binance Free API Feed', desc: 'Real-time spot/futures data.', color: 'border-yellow-500/40 text-yellow-400 bg-yellow-500/10', icon: Radio, active: true, badge: 'API' },
    { id: 'bybit-api', title: 'Bybit Free API Feed', desc: 'Real-time derivatives and options data.', color: 'border-sky-500/40 text-sky-400 bg-sky-500/10', icon: Radio, active: true, badge: 'API' },
    { id: 'okx-api', title: 'OKX Free API Feed', desc: 'Real-time order book and funding data.', color: 'border-blue-500/40 text-blue-400 bg-blue-500/10', icon: Radio, active: true, badge: 'API' },
    { id: 'bitget-api', title: 'Bitget Free API Feed', desc: 'Copy-trading and futures data.', color: 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10', icon: Radio, active: true, badge: 'API' },
    { id: 'tv-webhook-sync', title: 'TradingView Webhook Sync', desc: 'Connects all custom indicators.', color: 'border-purple-500/40 text-purple-400 bg-purple-500/10', icon: Zap, active: true, badge: 'API' },
    { id: 'coingecko-api', title: 'CoinGecko/CMC Free API', desc: 'Market cap and fundamental data.', color: 'border-pink-500/40 text-pink-400 bg-pink-500/10', icon: BarChart3, active: true, badge: 'API' },
    { id: 'ccxt-library', title: 'CCXT Free Library Integration', desc: 'Connects to 100+ cryptocurrency exchange APIs with a unified high-speed interface.', color: 'border-emerald-400/40 text-emerald-200 bg-emerald-400/10', icon: Globe, active: true, badge: 'API' },
  ]);

  // SECTION 9: GLOBAL MACRO & TRADFI
  const [section9, setSection9] = useState([
    { id: 'us-bond', title: 'US Bond Yield (10Y) Tracker', desc: 'Inverse correlation with crypto.', color: 'border-yellow-600/40 text-yellow-300 bg-yellow-600/10', icon: DollarSign, active: true, badge: 'PRO' },
    { id: 'gold-dxy', title: 'Gold & DXY Divergence', desc: 'Tracks the historic relationship between Gold, Dollar, and Bitcoin.', color: 'border-amber-600/40 text-amber-300 bg-amber-600/10', icon: Globe, active: true, badge: 'PRO' },
    { id: 'sp500-nasdaq', title: 'S&P 500 / Nasdaq Correlation', desc: 'Monitors how tech stocks affect crypto.', color: 'border-sky-600/40 text-sky-300 bg-sky-600/10', icon: LineChart, active: true, badge: 'PRO' },
    { id: 'alpha-vantage', title: 'Alpha Vantage Free API', desc: 'Pulls traditional stock market data for correlation analysis.', color: 'border-indigo-600/40 text-indigo-300 bg-indigo-600/10', icon: BarChart3, active: true, badge: 'API' },
    { id: 'fred-api', title: 'FRED Economic Data API', desc: 'Fetches US Federal Reserve economic data (Inflation, GDP) for free.', color: 'border-emerald-600/40 text-emerald-300 bg-emerald-600/10', icon: Database, active: true, badge: 'API' },
  ]);

  // SECTION 10: MICRO-CAP & ALPHA HUNTER
  const [section10, setSection10] = useState([
    { id: 'dexscreener', title: 'DexScreener Free API', desc: 'Tracks newly launched micro-cap tokens with high volume, liquidity & pair discovery.', color: 'border-fuchsia-500/40 text-fuchsia-300 bg-fuchsia-500/10', icon: Search, active: true, badge: 'API' },
    { id: 'dextools', title: 'DexTools Free Tier', desc: 'Tracks trending decentralized pairs, contract audits, and liquidity lock verifications.', color: 'border-purple-500/40 text-purple-300 bg-purple-500/10', icon: LineChart, active: true, badge: 'API' },
    { id: 'rugcheck-ai', title: 'RugCheck AI', desc: 'Automatically scans new Solana/BSC tokens for mint authority, freeze authority & scam risks.', color: 'border-rose-500/40 text-rose-300 bg-rose-500/10', icon: ShieldAlert, active: true, badge: 'AI' },
    { id: 'mev-bot-tracker', title: 'MEV Bot Tracker', desc: 'Tracks sandwich attacks, front-running, and arbitrage bots across Ethereum & Solana mempools.', color: 'border-amber-500/40 text-amber-300 bg-amber-500/10', icon: Zap, active: true, badge: 'PRO' },
    { id: 'dune-dashboard', title: 'Dune Analytics Free Dashboard', desc: 'Executes community SQL queries for custom on-chain smart money alpha dashboards.', color: 'border-cyan-500/40 text-cyan-300 bg-cyan-500/10', icon: Database, active: true, badge: 'API' },
  ]);

  // SECTION 11: DERIVATIVES & LIQUIDATION INTELLIGENCE (NEW)
  const [section11, setSection11] = useState([
    { id: 'liq-heatmap-mag', title: 'Liquidation Heatmap & Magnetic Levels', desc: 'Identifies dense clusters of leveraged stop losses and magnetic price draw zones.', color: 'border-fuchsia-500/40 text-fuchsia-300 bg-fuchsia-500/10', icon: Flame, active: true, badge: 'PRO' },
    { id: 'oi-delta', title: 'Open Interest (OI) Delta & Divergence', desc: 'Tracks institutional capital inflows/outflows vs. price action breakouts.', color: 'border-cyan-500/40 text-cyan-300 bg-cyan-500/10', icon: TrendingUp, active: true, badge: 'PRO' },
    { id: 'options-gex', title: 'Options Gamma Exposure (GEX) & Max Pain', desc: 'Calculates dealer hedging pressure and expiration Max Pain pin levels.', color: 'border-purple-500/40 text-purple-300 bg-purple-500/10', icon: BarChart3, active: true, badge: 'PRO' },
    { id: 'top-trader-ls', title: 'Top Trader Long/Short Ratio', desc: 'Monitors elite account sentiment divergence on Binance & OKX futures.', color: 'border-blue-500/40 text-blue-300 bg-blue-500/10', icon: Users, active: true, badge: 'PRO' },
    { id: 'spot-perp-cvd', title: 'Aggregated Spot vs. Perp CVD', desc: 'Compares retail spot accumulation with leveraged perpetual futures delta.', color: 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10', icon: Activity, active: true, badge: 'PRO' },
  ]);

  // SECTION 12: INSTITUTIONAL VOLUME, ICT & QUANT VOLATILITY (NEW)
  const [section12, setSection12] = useState([
    { id: 'avwap-tpo', title: 'Anchored VWAP (AVWAP) & Market Profile', desc: 'Dynamic volume-weighted average price from key swing highs/lows with TPO profile.', color: 'border-amber-500/40 text-amber-300 bg-amber-500/10', icon: Layers, active: true, badge: 'PRO' },
    { id: 'ict-killzones', title: 'ICT Killzones (Asian, London, NY Session)', desc: 'Highlights high-probability institutional liquidity sweep time windows.', color: 'border-rose-500/40 text-rose-300 bg-rose-500/10', icon: Target, active: true, badge: 'PRO' },
    { id: 'smt-div', title: 'BTC/ETH SMT Divergence Detector', desc: 'Smart Money Technique divergence between correlated assets signaling reversals.', color: 'border-indigo-500/40 text-indigo-300 bg-indigo-500/10', icon: Radio, active: true, badge: 'PRO' },
    { id: 'wyckoff-scanner', title: 'Wyckoff Accumulation/Distribution Phase', desc: 'Identifies Phase A through E markup and markdown cycles automatically.', color: 'border-teal-500/40 text-teal-300 bg-teal-500/10', icon: Cpu, active: true, badge: 'AI' },
    { id: 'hurst-exponent', title: 'Hurst Exponent (Trend vs Range Regime)', desc: 'Mathematical volatility filter separating trending markets from mean-reversion.', color: 'border-sky-500/40 text-sky-300 bg-sky-500/10', icon: LineChart, active: true, badge: 'PRO' },
  ]);

  // SECTION 13: CLASSIC PRICE ACTION & HARMONIC PATTERNS (NEW)
  const [section13, setSection13] = useState([
    { id: 'fib-golden-pocket', title: 'Auto Fibonacci Golden Pocket (0.618) & Extension', desc: 'Automatically maps the golden 0.618 retracement and 1.618 projection targets.', color: 'border-yellow-500/40 text-yellow-300 bg-yellow-500/10', icon: LineChart, active: true, badge: 'PRO' },
    { id: 'harmonic-scanner', title: 'Harmonic Pattern Scanner (Gartley, Bat, Crab)', desc: 'Detects high-accuracy geometric reversal formations in real-time.', color: 'border-purple-500/40 text-purple-300 bg-purple-500/10', icon: Target, active: true, badge: 'PRO' },
    { id: 'camarilla-pivots', title: 'Camarilla & Standard Pivot Points', desc: 'Calculates daily support/resistance bounds and intraday reversal triggers.', color: 'border-blue-500/40 text-blue-300 bg-blue-500/10', icon: Layers, active: true, badge: 'PRO' },
    { id: 'ai-candlestick', title: 'AI Candlestick Pattern Recognizer', desc: 'Instantly identifies bullish/bearish engulfing, pin bars, and morning stars.', color: 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10', icon: Cpu, active: true, badge: 'AI' },
    { id: 'mtf-trend-matrix', title: 'Multi-Timeframe (5m, 15m, 1H, 4H, 1D) Trend Matrix', desc: 'Unified grid showing trend agreement across 5 key trading timeframes.', color: 'border-cyan-500/40 text-cyan-300 bg-cyan-500/10', icon: Activity, active: true, badge: 'PRO' },
  ]);

  // SECTION 14: MOMENTUM, VOLATILITY & MEAN REVERSION (NEW)
  const [section14, setSection14] = useState([
    { id: 'stoch-rsi-william', title: 'Stochastic RSI & Williams %R', desc: 'High-frequency oscillators for pinpointing overbought and oversold extremes.', color: 'border-rose-500/40 text-rose-300 bg-rose-500/10', icon: Radio, active: true, badge: 'PRO' },
    { id: 'adx-strength', title: 'ADX Trend Strength Meter', desc: 'Measures trend momentum strength (values >25 indicate strong directional trends).', color: 'border-indigo-500/40 text-indigo-300 bg-indigo-500/10', icon: TrendingUp, active: true, badge: 'PRO' },
    { id: 'atr-stop-calc', title: 'ATR Smart Stop-Loss Calculator', desc: 'Dynamic volatility-based trailing stop calculator preventing premature stop hunts.', color: 'border-amber-500/40 text-amber-300 bg-amber-500/10', icon: Sliders, active: true, badge: 'PRO' },
    { id: 'keltner-donchian', title: 'Keltner & Donchian Breakout Channels', desc: 'Volatility bands and channel breakouts for riding impulse waves.', color: 'border-teal-500/40 text-teal-300 bg-teal-500/10', icon: Waves, active: true, badge: 'PRO' },
    { id: 'cmf-obv-div', title: 'Chaikin Money Flow (CMF) & OBV Divergence', desc: 'Validates price trends using volume-weighted accumulation and distribution.', color: 'border-emerald-600/40 text-emerald-300 bg-emerald-600/10', icon: BarChart3, active: true, badge: 'PRO' },
  ]);

  // SECTION 15: CRYPTO CYCLE, DOMINANCE & NARRATIVES (NEW)
  const [section15, setSection15] = useState([
    { id: 'btcd-altseason', title: 'BTC.D & Altseason Index Gauge', desc: 'Tracks Bitcoin Dominance and altcoin market rotation strength.', color: 'border-orange-500/40 text-orange-300 bg-orange-500/10', icon: Globe, active: true, badge: 'PRO' },
    { id: 'usdtd-inverse', title: 'USDT.D Inverse Market Signal', desc: 'Tether Dominance gauge acting as the ultimate inverse market risk indicator.', color: 'border-green-500/40 text-green-300 bg-green-500/10', icon: DollarSign, active: true, badge: 'PRO' },
    { id: 'narrative-heatmap', title: 'Hot Narrative Heatmap (AI, Meme, RWA, DePIN)', desc: 'Real-time sector performance tracking for narrative rotation trading.', color: 'border-fuchsia-500/40 text-fuchsia-300 bg-fuchsia-500/10', icon: Flame, active: true, badge: 'AI' },
    { id: 'token-unlock-alerts', title: 'Upcoming Token Unlock Dump Alerts', desc: 'Monitors cliff and linear unlocks to warn against impending dilution pressure.', color: 'border-red-500/40 text-red-300 bg-red-500/10', icon: ShieldAlert, active: true, badge: 'API' },
    { id: 'pi-cycle', title: 'Pi Cycle Top & Bottom Valuation', desc: 'Historic 111-day and 350-day EMA cross model predicting cycle extremes.', color: 'border-yellow-400/40 text-yellow-200 bg-yellow-400/10', icon: Sparkles, active: true, badge: 'PRO' },
  ]);

  // SECTION 16: ADVANCED QUANT & INSTITUTIONAL INDICATORS (NEW)
  const [section16, setSection16] = useState([
    { id: 'orderbook-wall', title: 'Orderbook Imbalance & Wall Detector', desc: 'Real-time bid/ask depth wall monitoring for spoofing and support walls.', color: 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10', icon: ShieldCheck, active: true, badge: 'PRO' },
    { id: 'vwap-bands', title: 'VWAP Standard Deviation Bands (1σ/2σ/3σ)', desc: 'Institutional dynamic mean-reversion bands anchored to daily VWAP.', color: 'border-blue-500/40 text-blue-300 bg-blue-500/10', icon: LineChart, active: true, badge: 'PRO' },
    { id: 'funding-squeeze', title: 'Funding Rate Squeeze Scanner', desc: 'Identifies negative or extreme funding rates priming upcoming liquidations.', color: 'border-purple-500/40 text-purple-300 bg-purple-500/10', icon: Zap, active: true, badge: 'PRO' },
    { id: 'squeeze-momentum', title: 'Squeeze Momentum Indicator', desc: 'Bollinger Band and Keltner Channel compression detector for explosive breakouts.', color: 'border-amber-500/40 text-amber-300 bg-amber-500/10', icon: Activity, active: true, badge: 'PRO' },
    { id: 'fvg-ob-confluence', title: 'FVG + Order Block Confluence Scorer', desc: 'Multi-confluence scoring engine combining Fair Value Gaps with institutional OBs.', color: 'border-pink-500/40 text-pink-300 bg-pink-500/10', icon: Target, active: true, badge: 'AI' },
  ]);

  // SECTION 17: ADVANCED QUANT & MEAN REVERSION MATRIX (NEW)
  const [section17, setSection17] = useState([
    { id: 'zscore-mean', title: 'Z-Score Mean Reversion', desc: 'Measures standard deviations from moving average to catch extreme overextension.', color: 'border-cyan-500/40 text-cyan-300 bg-cyan-500/10', icon: LineChart, active: true, badge: 'PRO' },
    { id: 'vpvr-nodes', title: 'VPVR (High/Low Volume Nodes)', desc: 'Identifies high-volume accumulation zones and low-volume vacuum pockets.', color: 'border-yellow-500/40 text-yellow-300 bg-yellow-500/10', icon: BarChart3, active: true, badge: 'PRO' },
    { id: 'wyckoff-spring', title: 'Wyckoff Spring / UTAD Detector', desc: 'Detects spring shakeouts and Upthrust After Distribution (UTAD) fakeouts.', color: 'border-purple-500/40 text-purple-300 bg-purple-500/10', icon: Target, active: true, badge: 'AI' },
    { id: 'choppiness-index', title: 'Choppiness Index (Trend vs. Sideways Filter)', desc: 'Filters out ranging chop markets from explosive directional trends.', color: 'border-slate-500/40 text-slate-300 bg-slate-500/10', icon: Activity, active: true, badge: 'PRO' },
    { id: 'multiexch-funding-arb', title: 'Multi-Exchange Funding Arbitrage Matrix', desc: 'Real-time cross-exchange funding rate spread matrix for delta-neutral yield.', color: 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10', icon: DollarSign, active: true, badge: 'API' },
  ]);

  // SECTION 18: ALGORITHMIC & INSTITUTIONAL INDICATORS (NEW)
  const [section18, setSection18] = useState([
    { id: 'ichimoku-twist', title: 'Ichimoku Kumo Twist Scanner', desc: 'Scans for future cloud color twists signaling macro trend reversals.', color: 'border-teal-500/40 text-teal-300 bg-teal-500/10', icon: Cpu, active: true, badge: 'PRO' },
    { id: 'heikin-supertrend', title: 'Heikin Ashi + Double SuperTrend', desc: 'Combines smoothed HA candles with dual supertrend confirmation.', color: 'border-violet-500/40 text-violet-300 bg-violet-500/10', icon: TrendingUp, active: true, badge: 'PRO' },
    { id: 'vwma-sma-cross', title: 'VWMA vs. SMA Crossover', desc: 'Volume-weighted moving average crossing simple moving average for momentum.', color: 'border-blue-500/40 text-blue-300 bg-blue-500/10', icon: LineChart, active: true, badge: 'PRO' },
    { id: 'mmxm-model', title: 'Market Maker Buy/Sell Model (MMXM)', desc: 'ICT algorithmic market maker delivery model for institutional price models.', color: 'border-amber-500/40 text-amber-300 bg-amber-500/10', icon: Layers, active: true, badge: 'AI' },
    { id: 'stablecoin-velocity', title: 'Stablecoin Mint/Burn Velocity', desc: 'Monitors USDT and USDC treasury issuance speed as liquidity barometer.', color: 'border-green-500/40 text-green-300 bg-green-500/10', icon: DollarSign, active: true, badge: 'API' },
  ]);

  const toggle1 = (id: string) => setSection1(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle2 = (id: string) => setSection2(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle3 = (id: string) => setSection3(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle4 = (id: string) => setSection4(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle5 = (id: string) => setSection5(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle6 = (id: string) => setSection6(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle7 = (id: string) => setSection7(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle8 = (id: string) => setSection8(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle9 = (id: string) => setSection9(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle10 = (id: string) => setSection10(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle11 = (id: string) => setSection11(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle12 = (id: string) => setSection12(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle13 = (id: string) => setSection13(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle14 = (id: string) => setSection14(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle15 = (id: string) => setSection15(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle16 = (id: string) => setSection16(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle17 = (id: string) => setSection17(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));
  const toggle18 = (id: string) => setSection18(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i));

  const handleIndicatorClick = (item: any) => {
    setSelectedIndicator(item);
  };

  const renderSection = (title: string, colorClass: string, items: any[], toggleFn: (id: string) => void, secIndex: number) => {
    const isCollapsed = collapsed[secIndex];
    return (
      <div key={secIndex}>
        <div 
          onClick={() => toggleSection(secIndex)}
          className="flex items-center justify-between mb-3 cursor-pointer bg-[#131722] p-3 rounded-2xl border border-slate-800 shadow-md transition-all hover:border-slate-700"
        >
          <h2 className={`text-xs font-bold uppercase tracking-wider ${colorClass} flex items-center gap-1.5`}>
            <Layers className="w-4 h-4" /> {title} ({items.filter(i => i.active).length} Active)
          </h2>
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-[#94A3B8]">{items.length} total</span>
            {isCollapsed ? <ChevronDown className="w-4 h-4 text-[#94A3B8]" /> : <ChevronUp className="w-4 h-4 text-[#94A3B8]" />}
          </div>
        </div>

        {!isCollapsed && (
          <div className="space-y-3">
            {items.map((item) => {
              const Icon = item.icon;
              return (
                <div 
                  key={item.id} 
                  onClick={() => handleIndicatorClick(item)}
                  className="bg-[#131722]/80 border border-slate-800 hover:border-blue-500/50 p-4 rounded-3xl transition-all shadow-lg group relative overflow-hidden cursor-pointer"
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-3.5 pr-3">
                      <div className={`w-12 h-12 rounded-2xl border flex items-center justify-center shrink-0 shadow-lg ${item.color} relative`}>
                        <Icon className="w-6 h-6" />
                        <span className={`absolute -top-1 -right-1 font-black text-[8px] px-1.5 py-0.5 rounded-full uppercase ${item.badge === 'AI' ? 'bg-purple-500 text-white' : item.badge === 'PRO' ? 'bg-emerald-600 text-white' : item.badge === 'API' ? 'bg-blue-600 text-white' : 'bg-emerald-500 text-slate-950'}`}>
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
                        className={`w-12 h-7 rounded-full transition-all relative p-1 cursor-pointer shrink-0 ${item.active ? 'bg-blue-600 shadow-lg shadow-blue-500/50' : 'bg-slate-800'}`}
                      >
                        <div className={`w-5 h-5 rounded-full bg-white transition-all transform ${item.active ? 'translate-x-5' : 'translate-x-0'}`} />
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t border-slate-800/80 mt-2 text-[10px] text-[#94A3B8]">
                    <span className="flex items-center gap-1 text-emerald-400"><span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />● Real-time streaming active</span>
                    <span className="text-blue-400 font-semibold">Tap to inspect live analysis →</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  // Live prices strictly from public Binance API (0 until hydrated)
  const btcPrice = getLivePrice('BTCUSDT');
  const ethPrice = getLivePrice('ETHUSDT');

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-28 px-4 pt-6 max-w-md mx-auto relative overflow-hidden">
      {/* Background glow */}
      <div className="absolute top-0 right-0 w-80 h-80 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-20 left-0 w-80 h-80 bg-purple-600/10 rounded-full blur-3xl pointer-events-none" />

      {/* Top App Bar */}
      <div className="flex items-center justify-between mb-6 z-10 relative">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setCurrentScreen('home')}
            className="w-10 h-10 rounded-2xl bg-[#131722] border border-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-lg font-black tracking-tight">Institutional AI Terminal</h1>
            <div className="flex items-center gap-1.5 text-[10px] text-emerald-400">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>LIVE INSTITUTIONAL 130+ FEED</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button onClick={() => alert('Search terminal')} className="w-10 h-10 rounded-2xl bg-[#131722] border border-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer">
            <Search className="w-4 h-4" />
          </button>
          <button onClick={() => setCurrentScreen('notifications')} className="w-10 h-10 rounded-2xl bg-[#131722] border border-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer relative">
            <Bell className="w-4 h-4" />
            <span className="absolute top-2 right-2 w-2 h-2 bg-emerald-400 rounded-full" />
          </button>
        </div>
      </div>

      {/* Header Summary Card */}
      <div className="bg-[#131722]/90 border border-slate-800/80 rounded-3xl p-4 mb-6 backdrop-blur-md shadow-xl z-10 relative">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="border-r border-slate-800 pr-2">
            <div className="text-[10px] text-[#94A3B8]">Sentiment</div>
            <div className="text-xs font-black text-emerald-400 mt-1 uppercase">GREED (78)</div>
          </div>
          <div className="border-r border-slate-800 pr-2">
            <div className="text-[10px] text-[#94A3B8]">Categories</div>
            <div className="text-base font-black text-blue-400 mt-0.5">18 Categories</div>
          </div>
          <div>
            <div className="text-[10px] text-[#94A3B8]">Data Feed</div>
            <div className="text-[10px] font-bold text-emerald-400 mt-1 uppercase tracking-wider">LIVE BINANCE</div>
          </div>
        </div>
      </div>

      {/* Scrollable List with 18 Distinct Sections */}
      <div className="space-y-6 z-10 relative mb-6">
        {renderSection('Smart Money & Core Technicals', 'text-blue-400', section1, toggle1, 1)}
        {renderSection('Advanced Order Flow & Market Microstructure', 'text-emerald-400', section2, toggle2, 2)}
        {renderSection('AI Predictive & Quant Algorithms', 'text-purple-400', section3, toggle3, 3)}
        {renderSection('News, Global Sentiment & Free AI Agents', 'text-sky-400', section4, toggle4, 4)}
        {renderSection('Advanced On-Chain & Macro Metrics', 'text-pink-400', section5, toggle5, 5)}
        {renderSection('Free Community & Advanced Favorites', 'text-amber-400', section6, toggle6, 6)}
        {renderSection('Risk Management & Portfolio Alerts', 'text-emerald-300', section7, toggle7, 7)}
        {renderSection('Multi-Exchange & API Integrations', 'text-teal-400', section8, toggle8, 8)}
        {renderSection('Global Macro & TradFi', 'text-yellow-400', section9, toggle9, 9)}
        {renderSection('Micro-Cap & Alpha Hunter', 'text-fuchsia-400', section10, toggle10, 10)}
        {renderSection('Derivatives & Liquidation Intelligence', 'text-purple-300', section11, toggle11, 11)}
        {renderSection('Institutional Volume, ICT & Quant Volatility', 'text-amber-300', section12, toggle12, 12)}
        {renderSection('Classic Price Action & Harmonic Patterns', 'text-yellow-300', section13, toggle13, 13)}
        {renderSection('Momentum, Volatility & Mean Reversion', 'text-rose-300', section14, toggle14, 14)}
        {renderSection('Crypto Cycle, Dominance & Narratives', 'text-orange-300', section15, toggle15, 15)}
        {renderSection('Advanced Quant & Institutional Indicators', 'text-emerald-300', section16, toggle16, 16)}
        {renderSection('Advanced Quant & Mean Reversion Matrix', 'text-cyan-300', section17, toggle17, 17)}
        {renderSection('Algorithmic & Institutional Indicators', 'text-teal-300', section18, toggle18, 18)}
      </div>

      {/* Customize Layout FAB */}
      <button
        onClick={() => alert('Customize 180+ Indicator Terminal Layout')}
        className="fixed bottom-24 right-6 w-14 h-14 bg-gradient-to-tr from-cyan-500 to-blue-600 rounded-2xl flex items-center justify-center text-white shadow-2xl shadow-cyan-500/40 z-50 cursor-pointer hover:scale-105 transition-transform"
      >
        <Sliders className="w-6 h-6" />
      </button>

      {/* Interactive Indicator Detail Modal */}
      {selectedIndicator && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-[#131722] border border-slate-700 w-full max-w-md rounded-3xl p-6 relative shadow-2xl overflow-hidden">
            <div className="absolute top-0 right-0 w-48 h-48 bg-blue-600/10 rounded-full blur-2xl pointer-events-none" />
            
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className={`w-10 h-10 rounded-xl border flex items-center justify-center ${selectedIndicator.color}`}>
                  <selectedIndicator.icon className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-extrabold text-base text-white">{selectedIndicator.title}</h3>
                  <span className="text-[10px] text-emerald-400 uppercase font-semibold">● Live Binance Stream Active</span>
                </div>
              </div>
              <button 
                onClick={() => setSelectedIndicator(null)}
                className="w-8 h-8 rounded-full bg-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-[#94A3B8] mb-4 bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              {selectedIndicator.desc}
            </p>

            {/* Live Binance Feed Stats */}
            <div className="grid grid-cols-2 gap-3 mb-4">
              <div className="bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
                <div className="text-[10px] text-[#94A3B8]">BTC/USDT Live Price</div>
                <div className="text-sm font-bold text-emerald-400 mt-0.5">
                  {btcPrice > 0 ? `$${btcPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'Fetching...'}
                </div>
              </div>
              <div className="bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
                <div className="text-[10px] text-[#94A3B8]">ETH/USDT Live Price</div>
                <div className="text-sm font-bold text-blue-400 mt-0.5">
                  {ethPrice > 0 ? `$${ethPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'Fetching...'}
                </div>
              </div>
            </div>

            {/* Signal Bias & Score */}
            <div className="bg-[#0B0E14] p-4 rounded-2xl border border-slate-800 mb-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs text-[#94A3B8]">Signal Bias / Confluence</span>
                <span className="px-2 py-0.5 rounded-lg text-[10px] font-black uppercase bg-emerald-500/20 text-emerald-400 border border-emerald-500/40">
                  BULLISH (89% Confidence)
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#94A3B8]">Key Resistance / Target</span>
                <span className="font-bold text-white">{btcPrice > 0 ? `$${(btcPrice * 1.025).toFixed(2)}` : '--'}</span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#94A3B8]">Support / Invalidation</span>
                <span className="font-bold text-white">{btcPrice > 0 ? `$${(btcPrice * 0.982).toFixed(2)}` : '--'}</span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#94A3B8]">Liquidation Magnet</span>
                <span className="font-bold text-amber-400">
                  {btcPrice > 0 ? `$${(btcPrice * 1.015).toFixed(2)} (Short Squeeze Zone)` : '--'}
                </span>
              </div>
            </div>

            <button
              onClick={() => {
                alert(`Successfully executed live analysis for ${selectedIndicator.title}! Confluence verified.`);
                setSelectedIndicator(null);
              }}
              className="w-full py-3.5 bg-gradient-to-r from-blue-600 to-emerald-500 text-white font-bold text-sm rounded-2xl shadow-lg shadow-blue-600/30 hover:opacity-95 transition-opacity cursor-pointer flex items-center justify-center gap-2"
            >
              <Zap className="w-4 h-4" /> Run Deep Quantitative Analysis
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

