export interface ScannedCoin {
  id: string;
  symbol: string;
  name: string;
  pair: string;
  price: string;
  rawPrice: number;
  change24h: string;
  rawChange: number;
  volume: string;
  score: number; // 0-100
  sentiment: 'Bullish' | 'Bearish';
  direction: 'LONG' | 'SHORT';
  reasonBreakdown: string;
  aiScore: 'Strong Bullish' | 'Bullish' | 'Neutral' | 'Bearish';
  orderFlow: 'Aggressive Absorption' | 'Imbalance Buying' | 'Imbalance Selling' | 'Liquidity Sweep' | 'Delta Divergence' | 'POC Rejection';
  onChain: 'Whale Inflow' | 'Exchange Drain' | 'Miner Accumulation' | 'Smart Money Inflow' | 'OTC Accumulation' | 'Whale Outflow';
  volatility: 'Extreme' | 'High' | 'Moderate';
  sparkline: number[];
  color: string;
}

export interface AcsbTarget {
  targetNum: number;
  price: string;
  roi: string;
}

export interface AcsbSignal {
  id: string;
  coin: string;
  direction: 'LONG' | 'SHORT';
  leverage: string;
  entryRange: string;
  stopLoss: string;
  stopLossDetail: string;
  scalpingTargets: AcsbTarget[];
  dayTradingTargets: AcsbTarget[];
  swingTradingTargets: AcsbTarget[];
  margin: string;
  positionSize: string;
  riskReward: string;
  score: number;
  analysisSentiment: 'Bullish' | 'Bearish';
  timeAgo: string;
  exchange: string;
  status: 'ACTIVE' | 'TP1 HIT' | 'TP2 HIT' | 'TP3 HIT';
}

export function computeSignalRiskMetrics(params: {
  avgEntry: number;
  stoplossPrice: number;
  tp3Price: number;
  leverageNum: number;
  positionSizeUsd: number;
}) {
  const { avgEntry, stoplossPrice, tp3Price, leverageNum, positionSizeUsd } = params;
  const slDist = Math.abs(stoplossPrice - avgEntry);
  const slPercentNum = avgEntry > 0 ? (slDist / avgEntry) * 100 : 0;
  const slPercentStr = slPercentNum.toFixed(1);
  const slRoiNum = avgEntry > 0 ? (slDist / avgEntry) * leverageNum * 100 : 0;
  const slRoiStr = slRoiNum.toFixed(1);

  const rewardDist = Math.abs(tp3Price - avgEntry);
  const rrRatioNum = slDist > 0 ? rewardDist / slDist : 0;
  const rrRatioStr = rrRatioNum.toFixed(2);

  return {
    slPercentNum,
    slPercentStr,
    slRoiNum,
    slRoiStr,
    stopLossDetail: `(-${slPercentStr}% | -${slRoiStr}% ROI)`,
    positionSizeLabel: `$${positionSizeUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${slPercentStr}% SL)`,
    riskRewardLabel: `1:${rrRatioStr}`
  };
}

export function formatAcsbSignalExact(sig: AcsbSignal): string {
  return `AMTOLA CRYPTO SIGNALS BOT(ACSB)
🪙 Coin : ${sig.coin}
𝓓𝓲𝓻𝓮𝓬𝓽𝓲𝓸𝓷 : ${sig.direction}
Leverage : ${sig.leverage}
★ Entry : ${sig.entryRange} ★

🔥Stoploss : ${sig.stopLoss} ${sig.stopLossDetail}🔥

ミ★ SCALPING ★彡
Target 1 - ${sig.scalpingTargets[0]?.price} (${sig.scalpingTargets[0]?.roi})
Target 2 - ${sig.scalpingTargets[1]?.price} (${sig.scalpingTargets[1]?.roi})
Target 3 - ${sig.scalpingTargets[2]?.price} (${sig.scalpingTargets[2]?.roi})
ミ★ DAY TRADING ★彡
Target 4 - ${sig.dayTradingTargets[0]?.price} (${sig.dayTradingTargets[0]?.roi})
Target 5 - ${sig.dayTradingTargets[1]?.price} (${sig.dayTradingTargets[1]?.roi})
Target 6 - ${sig.dayTradingTargets[2]?.price} (${sig.dayTradingTargets[2]?.roi})
ミ★ SWING TRADING ★彡
Target 7 - ${sig.swingTradingTargets[0]?.price} (${sig.swingTradingTargets[0]?.roi})
Target 8 - ${sig.swingTradingTargets[1]?.price} (${sig.swingTradingTargets[1]?.roi})

💼 Margin : ${sig.margin}
📊 Position Size : ${sig.positionSize}
🎯 Risk / Reward (TP3) : ${sig.riskReward}`;
}

export const TOP_50_SCANNED_COINS: ScannedCoin[] = [
  {
    id: 'kite',
    symbol: 'KITE',
    name: 'Kite AI',
    pair: 'KITE/USDT',
    price: '$0.0778',
    rawPrice: 0.0778,
    change24h: '-5.40%',
    rawChange: -5.4,
    volume: '$48.5M',
    score: 78,
    sentiment: 'Bearish',
    direction: 'SHORT',
    reasonBreakdown: 'AI: Bearish | Order Flow: POC Rejection | On-chain: Smart Money Selling',
    aiScore: 'Bearish',
    orderFlow: 'POC Rejection',
    onChain: 'Whale Outflow',
    volatility: 'Extreme',
    sparkline: [85, 80, 78, 70, 68, 62, 55, 48, 42, 38],
    color: 'from-rose-500 to-amber-500'
  },
  {
    id: 'sol',
    symbol: 'SOL',
    name: 'Solana',
    pair: 'SOL/USDT',
    price: '$195.80',
    rawPrice: 195.8,
    change24h: '+6.80%',
    rawChange: 6.8,
    volume: '$5.6B',
    score: 91,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Strong Bullish | Order Flow: Aggressive Absorption | On-chain: $180M Whale Inflow',
    aiScore: 'Strong Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Whale Inflow',
    volatility: 'High',
    sparkline: [25, 38, 45, 60, 55, 75, 70, 88, 92, 100],
    color: 'from-purple-500 to-cyan-400'
  },
  {
    id: 'sui',
    symbol: 'SUI',
    name: 'Sui Network',
    pair: 'SUI/USDT',
    price: '$3.45',
    rawPrice: 3.45,
    change24h: '+12.40%',
    rawChange: 12.4,
    volume: '$1.4B',
    score: 89,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Strong Bullish | Order Flow: Imbalance Buying | On-chain: TVL Breakout High',
    aiScore: 'Strong Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Smart Money Inflow',
    volatility: 'Extreme',
    sparkline: [30, 36, 48, 52, 60, 72, 80, 86, 90, 98],
    color: 'from-sky-400 to-blue-600'
  },
  {
    id: 'btc',
    symbol: 'BTC',
    name: 'Bitcoin',
    pair: 'BTC/USDT',
    price: '$64,325.00',
    rawPrice: 64325,
    change24h: '+4.25%',
    rawChange: 4.25,
    volume: '$42.8B',
    score: 88,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Strong Bullish | Order Flow: Delta Divergence | On-chain: Spot ETF Inflow $420M',
    aiScore: 'Strong Bullish',
    orderFlow: 'Delta Divergence',
    onChain: 'Whale Inflow',
    volatility: 'Moderate',
    sparkline: [35, 42, 38, 55, 50, 68, 62, 85, 80, 95],
    color: 'from-amber-500 to-yellow-400'
  },
  {
    id: 'ondo',
    symbol: 'ONDO',
    name: 'Ondo Finance',
    pair: 'ONDO/USDT',
    price: '$1.42',
    rawPrice: 1.42,
    change24h: '+11.80%',
    rawChange: 11.8,
    volume: '$480M',
    score: 88,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Strong Bullish | Order Flow: Institutional Absorption | On-chain: RWA Whale Accumulation',
    aiScore: 'Strong Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Smart Money Inflow',
    volatility: 'High',
    sparkline: [32, 40, 48, 56, 62, 70, 75, 82, 88, 95],
    color: 'from-emerald-400 to-teal-600'
  },
  {
    id: 'pepe',
    symbol: 'PEPE',
    name: 'Pepe Coin',
    pair: 'PEPE/USDT',
    price: '$0.0000195',
    rawPrice: 0.0000195,
    change24h: '+14.60%',
    rawChange: 14.6,
    volume: '$2.1B',
    score: 87,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Liquidity Sweep | On-chain: Top 10 Whales Holding 68%',
    aiScore: 'Strong Bullish',
    orderFlow: 'Liquidity Sweep',
    onChain: 'Whale Inflow',
    volatility: 'Extreme',
    sparkline: [22, 35, 40, 52, 60, 68, 75, 84, 90, 99],
    color: 'from-green-500 to-emerald-400'
  },
  {
    id: 'tao',
    symbol: 'TAO',
    name: 'Bittensor',
    pair: 'TAO/USDT',
    price: '$524.80',
    rawPrice: 524.8,
    change24h: '+8.90%',
    rawChange: 8.9,
    volume: '$310M',
    score: 86,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Strong Bullish | Order Flow: Institutional Buying | On-chain: AI Sector Rotation',
    aiScore: 'Strong Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Smart Money Inflow',
    volatility: 'High',
    sparkline: [30, 42, 50, 58, 64, 70, 78, 85, 88, 96],
    color: 'from-indigo-500 to-purple-600'
  },
  {
    id: 'link',
    symbol: 'LINK',
    name: 'Chainlink',
    pair: 'LINK/USDT',
    price: '$22.45',
    rawPrice: 22.45,
    change24h: '+7.20%',
    rawChange: 7.2,
    volume: '$890M',
    score: 85,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Strong Bullish | Order Flow: Aggressive Absorption | On-chain: Exchange Drain 1.2M LINK',
    aiScore: 'Strong Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Exchange Drain',
    volatility: 'Moderate',
    sparkline: [32, 40, 46, 58, 55, 70, 78, 82, 85, 92],
    color: 'from-blue-600 to-cyan-500'
  },
  {
    id: 'aave',
    symbol: 'AAVE',
    name: 'Aave',
    pair: 'AAVE/USDT',
    price: '$245.00',
    rawPrice: 245,
    change24h: '+9.40%',
    rawChange: 9.4,
    volume: '$420M',
    score: 85,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Footprint Imbalance | On-chain: Fee Revenue All-Time High',
    aiScore: 'Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Smart Money Inflow',
    volatility: 'High',
    sparkline: [35, 42, 50, 56, 65, 72, 78, 82, 88, 94],
    color: 'from-teal-400 to-cyan-500'
  },
  {
    id: 'wif',
    symbol: 'WIF',
    name: 'dogwifhat',
    pair: 'WIF/USDT',
    price: '$3.15',
    rawPrice: 3.15,
    change24h: '+13.20%',
    rawChange: 13.2,
    volume: '$1.1B',
    score: 84,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Short Squeeze Imbalance | On-chain: High Retail Momentum',
    aiScore: 'Bullish',
    orderFlow: 'Liquidity Sweep',
    onChain: 'Whale Inflow',
    volatility: 'Extreme',
    sparkline: [25, 34, 45, 55, 62, 70, 78, 82, 88, 95],
    color: 'from-amber-400 to-rose-500'
  },
  {
    id: 'near',
    symbol: 'NEAR',
    name: 'Near Protocol',
    pair: 'NEAR/USDT',
    price: '$6.95',
    rawPrice: 6.95,
    change24h: '+8.10%',
    rawChange: 8.1,
    volume: '$620M',
    score: 84,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Strong Bullish | Order Flow: Footprint Delta Positive | On-chain: User Growth +35%',
    aiScore: 'Strong Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Smart Money Inflow',
    volatility: 'High',
    sparkline: [28, 36, 44, 55, 62, 70, 78, 82, 86, 92],
    color: 'from-emerald-400 to-teal-600'
  },
  {
    id: 'render',
    symbol: 'RENDER',
    name: 'Render',
    pair: 'RENDER/USDT',
    price: '$9.20',
    rawPrice: 9.2,
    change24h: '+7.80%',
    rawChange: 7.8,
    volume: '$510M',
    score: 83,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: POC Support Bounce | On-chain: Decentralized Compute Demand',
    aiScore: 'Bullish',
    orderFlow: 'POC Rejection',
    onChain: 'Whale Inflow',
    volatility: 'High',
    sparkline: [30, 38, 46, 52, 60, 68, 74, 80, 84, 91],
    color: 'from-red-500 to-orange-500'
  },
  {
    id: 'ftm',
    symbol: 'FTM',
    name: 'Sonic (Fantom)',
    pair: 'FTM/USDT',
    price: '$0.95',
    rawPrice: 0.95,
    change24h: '+10.50%',
    rawChange: 10.5,
    volume: '$380M',
    score: 83,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Strong Bullish | Order Flow: Break of Structure | On-chain: Mainnet Launch Staking',
    aiScore: 'Strong Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Smart Money Inflow',
    volatility: 'Extreme',
    sparkline: [28, 35, 45, 55, 65, 72, 78, 84, 88, 96],
    color: 'from-blue-500 to-indigo-600'
  },
  {
    id: 'eth',
    symbol: 'ETH',
    name: 'Ethereum',
    pair: 'ETH/USDT',
    price: '$3,565.40',
    rawPrice: 3565.4,
    change24h: '+3.12%',
    rawChange: 3.12,
    volume: '$21.4B',
    score: 82,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Limit Buy Wall at $3,520 | On-chain: Staking Outflow Stalling',
    aiScore: 'Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Whale Inflow',
    volatility: 'Moderate',
    sparkline: [30, 40, 48, 45, 58, 62, 70, 65, 80, 88],
    color: 'from-blue-600 to-indigo-500'
  },
  {
    id: 'fet',
    symbol: 'FET',
    name: 'Artificial Superintelligence',
    pair: 'FET/USDT',
    price: '$1.64',
    rawPrice: 1.64,
    change24h: '+6.90%',
    rawChange: 6.9,
    volume: '$290M',
    score: 82,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Fair Value Gap Refill | On-chain: Alliance Token Merger Synergy',
    aiScore: 'Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Smart Money Inflow',
    volatility: 'High',
    sparkline: [32, 38, 48, 54, 62, 68, 75, 80, 84, 90],
    color: 'from-cyan-500 to-blue-600'
  },
  {
    id: 'uni',
    symbol: 'UNI',
    name: 'Uniswap',
    pair: 'UNI/USDT',
    price: '$12.80',
    rawPrice: 12.8,
    change24h: '+5.60%',
    rawChange: 5.6,
    volume: '$340M',
    score: 81,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Aggressive Bid Imbalance | On-chain: Unichain Layer 2 Catalyst',
    aiScore: 'Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Smart Money Inflow',
    volatility: 'Moderate',
    sparkline: [30, 36, 42, 50, 58, 65, 72, 75, 80, 86],
    color: 'from-pink-500 to-rose-400'
  },
  {
    id: 'inj',
    symbol: 'INJ',
    name: 'Injective',
    pair: 'INJ/USDT',
    price: '$28.60',
    rawPrice: 28.6,
    change24h: '+6.10%',
    rawChange: 6.1,
    volume: '$210M',
    score: 80,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Golden Fibonacci Support | On-chain: Weekly Burn Rate Acceleration',
    aiScore: 'Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Whale Inflow',
    volatility: 'High',
    sparkline: [35, 40, 48, 55, 62, 68, 74, 78, 82, 88],
    color: 'from-blue-500 to-teal-400'
  },
  {
    id: 'avax',
    symbol: 'AVAX',
    name: 'Avalanche',
    pair: 'AVAX/USDT',
    price: '$42.30',
    rawPrice: 42.3,
    change24h: '+5.10%',
    rawChange: 5.1,
    volume: '$740M',
    score: 79,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: VPVR Point of Control Hold | On-chain: Gaming Subnet Volume Up',
    aiScore: 'Bullish',
    orderFlow: 'POC Rejection',
    onChain: 'Whale Inflow',
    volatility: 'High',
    sparkline: [28, 35, 40, 52, 48, 65, 60, 72, 75, 82],
    color: 'from-rose-500 to-red-600'
  },
  {
    id: 'jup',
    symbol: 'JUP',
    name: 'Jupiter',
    pair: 'JUP/USDT',
    price: '$1.18',
    rawPrice: 1.18,
    change24h: '+8.20%',
    rawChange: 8.2,
    volume: '$310M',
    score: 79,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Solana DEX Volume Dominance | On-chain: Perps Volume ATH',
    aiScore: 'Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Smart Money Inflow',
    volatility: 'High',
    sparkline: [30, 38, 44, 52, 60, 68, 74, 80, 84, 91],
    color: 'from-emerald-400 to-lime-500'
  },
  {
    id: 'kas',
    symbol: 'KAS',
    name: 'Kaspa',
    pair: 'KAS/USDT',
    price: '$0.158',
    rawPrice: 0.158,
    change24h: '+4.90%',
    rawChange: 4.9,
    volume: '$190M',
    score: 77,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: KRC-20 Ecosystem Growth | On-chain: Hashrate New All-Time High',
    aiScore: 'Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Miner Accumulation',
    volatility: 'Moderate',
    sparkline: [32, 40, 46, 52, 58, 66, 72, 76, 80, 85],
    color: 'from-teal-400 to-cyan-500'
  },
  {
    id: 'pyth',
    symbol: 'PYTH',
    name: 'Pyth Network',
    pair: 'PYTH/USDT',
    price: '$0.49',
    rawPrice: 0.49,
    change24h: '+7.40%',
    rawChange: 7.4,
    volume: '$175M',
    score: 77,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Cross-chain Oracle Inflow | On-chain: Institutional Data Feeds Expansion',
    aiScore: 'Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Smart Money Inflow',
    volatility: 'High',
    sparkline: [28, 35, 42, 50, 58, 65, 72, 78, 82, 88],
    color: 'from-purple-500 to-pink-500'
  },
  {
    id: 'bnb',
    symbol: 'BNB',
    name: 'BNB Chain',
    pair: 'BNB/USDT',
    price: '$682.10',
    rawPrice: 682.1,
    change24h: '+1.85%',
    rawChange: 1.85,
    volume: '$3.2B',
    score: 76,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Launchpool Demand Pressure | On-chain: Daily Active Wallets 1.1M',
    aiScore: 'Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Whale Inflow',
    volatility: 'Moderate',
    sparkline: [40, 45, 42, 50, 58, 60, 65, 70, 68, 76],
    color: 'from-yellow-400 to-amber-500'
  },
  {
    id: 'sei',
    symbol: 'SEI',
    name: 'Sei Network',
    pair: 'SEI/USDT',
    price: '$0.54',
    rawPrice: 0.54,
    change24h: '+6.20%',
    rawChange: 6.2,
    volume: '$160M',
    score: 76,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: EVM Parallel Execution Surge | On-chain: TVL Up 22% in 7D',
    aiScore: 'Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Smart Money Inflow',
    volatility: 'High',
    sparkline: [30, 38, 45, 52, 60, 66, 72, 76, 80, 86],
    color: 'from-red-400 to-rose-600'
  },
  {
    id: 'stx',
    symbol: 'STX',
    name: 'Stacks',
    pair: 'STX/USDT',
    price: '$2.10',
    rawPrice: 2.1,
    change24h: '+5.70%',
    rawChange: 5.7,
    volume: '$140M',
    score: 76,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Bitcoin L2 Narrative Leader | On-chain: sBTC Deployment Staking',
    aiScore: 'Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Whale Inflow',
    volatility: 'High',
    sparkline: [34, 40, 46, 54, 62, 68, 74, 78, 82, 88],
    color: 'from-indigo-400 to-blue-600'
  },
  {
    id: 'xlm',
    symbol: 'XLM',
    name: 'Stellar',
    pair: 'XLM/USDT',
    price: '$0.48',
    rawPrice: 0.48,
    change24h: '+4.50%',
    rawChange: 4.5,
    volume: '$420M',
    score: 75,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Cross-border Payment Inflow | On-chain: Soroban Smart Contract TVL',
    aiScore: 'Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Smart Money Inflow',
    volatility: 'High',
    sparkline: [32, 38, 42, 50, 56, 62, 68, 70, 72, 78],
    color: 'from-cyan-400 to-blue-500'
  },
  {
    id: 'xrp',
    symbol: 'XRP',
    name: 'Ripple',
    pair: 'XRP/USDT',
    price: '$2.48',
    rawPrice: 2.48,
    change24h: '+8.40%',
    rawChange: 8.4,
    volume: '$12.1B',
    score: 74,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: RLUSD Stablecoin Rollout | On-chain: Institutional Custody Inflow',
    aiScore: 'Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Whale Inflow',
    volatility: 'Extreme',
    sparkline: [30, 35, 45, 40, 55, 62, 60, 75, 70, 80],
    color: 'from-sky-400 to-blue-600'
  },
  {
    id: 'hbar',
    symbol: 'HBAR',
    name: 'Hedera',
    pair: 'HBAR/USDT',
    price: '$0.28',
    rawPrice: 0.28,
    change24h: '+5.30%',
    rawChange: 5.3,
    volume: '$280M',
    score: 74,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Enterprise ETF Filings | On-chain: Governing Council RWA Integration',
    aiScore: 'Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Smart Money Inflow',
    volatility: 'High',
    sparkline: [32, 38, 46, 52, 60, 68, 74, 78, 82, 86],
    color: 'from-slate-400 to-slate-600'
  },
  {
    id: 'op',
    symbol: 'OP',
    name: 'Optimism',
    pair: 'OP/USDT',
    price: '$2.15',
    rawPrice: 2.15,
    change24h: '+3.70%',
    rawChange: 3.7,
    volume: '$290M',
    score: 73,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Superchain Interoperability | On-chain: Sequencer Revenue Sharing',
    aiScore: 'Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Whale Inflow',
    volatility: 'Moderate',
    sparkline: [34, 40, 46, 52, 58, 64, 68, 70, 74, 78],
    color: 'from-red-500 to-rose-600'
  },
  {
    id: 'wld',
    symbol: 'WLD',
    name: 'Worldcoin',
    pair: 'WLD/USDT',
    price: '$2.85',
    rawPrice: 2.85,
    change24h: '+6.50%',
    rawChange: 6.5,
    volume: '$310M',
    score: 73,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: AI Identity Narrative Surge | On-chain: World Chain Migration Boost',
    aiScore: 'Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Smart Money Inflow',
    volatility: 'High',
    sparkline: [30, 38, 44, 52, 60, 66, 72, 76, 80, 86],
    color: 'from-blue-600 to-violet-600'
  },
  {
    id: 'ltc',
    symbol: 'LTC',
    name: 'Litecoin',
    pair: 'LTC/USDT',
    price: '$112.40',
    rawPrice: 112.4,
    change24h: '+3.80%',
    rawChange: 3.8,
    volume: '$480M',
    score: 72,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Spot ETF Filing Speculation | On-chain: Active Payment Addresses ATH',
    aiScore: 'Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Whale Inflow',
    volatility: 'Moderate',
    sparkline: [35, 38, 45, 42, 52, 58, 64, 68, 70, 74],
    color: 'from-slate-400 to-blue-500'
  },
  {
    id: 'crv',
    symbol: 'CRV',
    name: 'Curve DAO',
    pair: 'CRV/USDT',
    price: '$0.85',
    rawPrice: 0.85,
    change24h: '+5.40%',
    rawChange: 5.4,
    volume: '$190M',
    score: 72,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: crvUSD Stablecoin Supply Expansion | On-chain: veCRV Yield Influx',
    aiScore: 'Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Smart Money Inflow',
    volatility: 'High',
    sparkline: [32, 38, 46, 52, 58, 64, 70, 74, 78, 84],
    color: 'from-blue-500 to-amber-500'
  },
  {
    id: 'bonk',
    symbol: 'BONK',
    name: 'Bonk',
    pair: 'BONK/USDT',
    price: '$0.000038',
    rawPrice: 0.000038,
    change24h: '+9.10%',
    rawChange: 9.1,
    volume: '$620M',
    score: 71,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Solana Ecosystem Hype | On-chain: DAO 1 Trillion Token Burn Event',
    aiScore: 'Bullish',
    orderFlow: 'Liquidity Sweep',
    onChain: 'Whale Inflow',
    volatility: 'Extreme',
    sparkline: [28, 36, 44, 52, 60, 68, 72, 78, 82, 88],
    color: 'from-orange-500 to-amber-400'
  },
  {
    id: 'icp',
    symbol: 'ICP',
    name: 'Internet Computer',
    pair: 'ICP/USDT',
    price: '$12.40',
    rawPrice: 12.4,
    change24h: '+4.20%',
    rawChange: 4.2,
    volume: '$220M',
    score: 71,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: On-chain AI Compute Node Launch | On-chain: Canister Cycles Usage +40%',
    aiScore: 'Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Whale Inflow',
    volatility: 'High',
    sparkline: [34, 40, 46, 52, 58, 64, 70, 74, 78, 84],
    color: 'from-violet-500 to-fuchsia-600'
  },
  {
    id: 'apt',
    symbol: 'APT',
    name: 'Aptos',
    pair: 'APT/USDT',
    price: '$13.20',
    rawPrice: 13.2,
    change24h: '+2.90%',
    rawChange: 2.9,
    volume: '$310M',
    score: 70,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Move Language Ecosystem TVL | On-chain: Franklin Templeton Money Fund',
    aiScore: 'Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Smart Money Inflow',
    volatility: 'Moderate',
    sparkline: [35, 40, 45, 48, 55, 60, 65, 68, 70, 72],
    color: 'from-teal-400 to-cyan-600'
  },
  {
    id: 'floki',
    symbol: 'FLOKI',
    name: 'Floki',
    pair: 'FLOKI/USDT',
    price: '$0.00022',
    rawPrice: 0.00022,
    change24h: '+7.10%',
    rawChange: 7.1,
    volume: '$390M',
    score: 69,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Valhalla Game Launch Hype | On-chain: Heavy Staking Lockups',
    aiScore: 'Bullish',
    orderFlow: 'Liquidity Sweep',
    onChain: 'Whale Inflow',
    volatility: 'Extreme',
    sparkline: [30, 38, 45, 52, 58, 65, 70, 74, 78, 85],
    color: 'from-amber-500 to-yellow-500'
  },
  {
    id: 'gala',
    symbol: 'GALA',
    name: 'Gala',
    pair: 'GALA/USDT',
    price: '$0.038',
    rawPrice: 0.038,
    change24h: '+5.80%',
    rawChange: 5.8,
    volume: '$190M',
    score: 69,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: GalaChain Bridge Inflows | On-chain: Node Operator Rewards Expansion',
    aiScore: 'Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Whale Inflow',
    volatility: 'High',
    sparkline: [32, 38, 44, 50, 56, 64, 70, 74, 78, 84],
    color: 'from-blue-600 to-indigo-700'
  },
  {
    id: 'ada',
    symbol: 'ADA',
    name: 'Cardano',
    pair: 'ADA/USDT',
    price: '$0.89',
    rawPrice: 0.89,
    change24h: '+2.10%',
    rawChange: 2.1,
    volume: '$1.5B',
    score: 68,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Chang Hardfork Governance Phase 2 | On-chain: Plutus V3 Script Surge',
    aiScore: 'Bullish',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Smart Money Inflow',
    volatility: 'Moderate',
    sparkline: [35, 40, 38, 48, 52, 50, 58, 62, 60, 68],
    color: 'from-blue-500 to-teal-400'
  },
  {
    id: 'ldo',
    symbol: 'LDO',
    name: 'Lido DAO',
    pair: 'LDO/USDT',
    price: '$1.95',
    rawPrice: 1.95,
    change24h: '+4.10%',
    rawChange: 4.1,
    volume: '$150M',
    score: 68,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Bullish | Order Flow: Liquid Staking Market Share Stabilization | On-chain: Institutional CSM Integration',
    aiScore: 'Bullish',
    orderFlow: 'Imbalance Buying',
    onChain: 'Whale Inflow',
    volatility: 'High',
    sparkline: [35, 40, 46, 52, 58, 64, 68, 72, 76, 82],
    color: 'from-sky-400 to-indigo-500'
  },
  {
    id: 'tia',
    symbol: 'TIA',
    name: 'Celestia',
    pair: 'TIA/USDT',
    price: '$6.20',
    rawPrice: 6.2,
    change24h: '-4.80%',
    rawChange: -4.8,
    volume: '$220M',
    score: 67,
    sentiment: 'Bearish',
    direction: 'SHORT',
    reasonBreakdown: 'AI: Bearish | Order Flow: Supply Unlock Selling Pressure | On-chain: Early Backer Wallets Transferring to Binance',
    aiScore: 'Bearish',
    orderFlow: 'Imbalance Selling',
    onChain: 'Whale Outflow',
    volatility: 'Extreme',
    sparkline: [78, 72, 70, 65, 60, 55, 52, 48, 44, 40],
    color: 'from-rose-500 to-purple-600'
  },
  {
    id: 'sand',
    symbol: 'SAND',
    name: 'The Sandbox',
    pair: 'SAND/USDT',
    price: '$0.42',
    rawPrice: 0.42,
    change24h: '-3.90%',
    rawChange: -3.9,
    volume: '$110M',
    score: 67,
    sentiment: 'Bearish',
    direction: 'SHORT',
    reasonBreakdown: 'AI: Bearish | Order Flow: Resistance Reject at $0.46 | On-chain: Monthly Unlock Dilution',
    aiScore: 'Bearish',
    orderFlow: 'POC Rejection',
    onChain: 'Whale Outflow',
    volatility: 'High',
    sparkline: [75, 70, 68, 62, 58, 54, 50, 46, 44, 38],
    color: 'from-amber-600 to-rose-600'
  },
  {
    id: 'atom',
    symbol: 'ATOM',
    name: 'Cosmos',
    pair: 'ATOM/USDT',
    price: '$7.40',
    rawPrice: 7.4,
    change24h: '-1.90%',
    rawChange: -1.9,
    volume: '$180M',
    score: 66,
    sentiment: 'Bearish',
    direction: 'SHORT',
    reasonBreakdown: 'AI: Bearish | Order Flow: Bid Weakness at $7.50 | On-chain: Staking Inflation vs Liquidity Outflows',
    aiScore: 'Bearish',
    orderFlow: 'Imbalance Selling',
    onChain: 'Whale Outflow',
    volatility: 'Moderate',
    sparkline: [70, 65, 68, 62, 58, 55, 52, 48, 45, 42],
    color: 'from-indigo-400 to-slate-600'
  },
  {
    id: 'axs',
    symbol: 'AXS',
    name: 'Axie Infinity',
    pair: 'AXS/USDT',
    price: '$8.20',
    rawPrice: 8.2,
    change24h: '-2.70%',
    rawChange: -2.7,
    volume: '$95M',
    score: 65,
    sentiment: 'Bearish',
    direction: 'SHORT',
    reasonBreakdown: 'AI: Bearish | Order Flow: Low Liquidity Order Book Thinning | On-chain: Founder Unlock Moving to Exchanges',
    aiScore: 'Bearish',
    orderFlow: 'Imbalance Selling',
    onChain: 'Whale Outflow',
    volatility: 'High',
    sparkline: [68, 64, 62, 58, 55, 52, 48, 45, 42, 39],
    color: 'from-blue-600 to-rose-600'
  },
  // Under 80% (Monitoring, awaiting trigger)
  {
    id: 'matic',
    symbol: 'MATIC',
    name: 'Polygon',
    pair: 'MATIC/USDT',
    price: '$0.58',
    rawPrice: 0.58,
    change24h: '-3.15%',
    rawChange: -3.15,
    volume: '$260M',
    score: 64,
    sentiment: 'Bearish',
    direction: 'SHORT',
    reasonBreakdown: 'AI: Bearish | Order Flow: Neutral Bid-Ask Delta | On-chain: POL Migration Transition Stalled',
    aiScore: 'Bearish',
    orderFlow: 'POC Rejection',
    onChain: 'Whale Outflow',
    volatility: 'Moderate',
    sparkline: [80, 72, 75, 68, 62, 58, 60, 52, 48, 44],
    color: 'from-purple-600 to-indigo-600'
  },
  {
    id: 'rune',
    symbol: 'RUNE',
    name: 'THORChain',
    pair: 'RUNE/USDT',
    price: '$6.40',
    rawPrice: 6.4,
    change24h: '-2.40%',
    rawChange: -2.4,
    volume: '$190M',
    score: 64,
    sentiment: 'Bearish',
    direction: 'SHORT',
    reasonBreakdown: 'AI: Neutral | Order Flow: Liquidity Pool Rebalancing | On-chain: Synth Cap Saturation',
    aiScore: 'Neutral',
    orderFlow: 'Delta Divergence',
    onChain: 'Whale Outflow',
    volatility: 'High',
    sparkline: [72, 68, 65, 62, 58, 55, 52, 48, 45, 42],
    color: 'from-emerald-600 to-slate-600'
  },
  {
    id: 'mana',
    symbol: 'MANA',
    name: 'Decentraland',
    pair: 'MANA/USDT',
    price: '$0.48',
    rawPrice: 0.48,
    change24h: '-2.10%',
    rawChange: -2.1,
    volume: '$90M',
    score: 63,
    sentiment: 'Bearish',
    direction: 'SHORT',
    reasonBreakdown: 'AI: Bearish | Order Flow: Range Consolidation Low | On-chain: Metaverse Land Volume Flat',
    aiScore: 'Bearish',
    orderFlow: 'POC Rejection',
    onChain: 'Whale Outflow',
    volatility: 'Moderate',
    sparkline: [68, 65, 62, 60, 56, 52, 50, 48, 45, 42],
    color: 'from-rose-600 to-red-500'
  },
  {
    id: 'algo',
    symbol: 'ALGO',
    name: 'Algorand',
    pair: 'ALGO/USDT',
    price: '$0.32',
    rawPrice: 0.32,
    change24h: '-1.80%',
    rawChange: -1.8,
    volume: '$140M',
    score: 63,
    sentiment: 'Bearish',
    direction: 'SHORT',
    reasonBreakdown: 'AI: Neutral | Order Flow: EMA Resistance Ceiling | On-chain: Governance Reward Sell-offs',
    aiScore: 'Neutral',
    orderFlow: 'POC Rejection',
    onChain: 'Whale Outflow',
    volatility: 'Moderate',
    sparkline: [65, 62, 60, 58, 55, 52, 50, 48, 46, 43],
    color: 'from-slate-500 to-slate-700'
  },
  {
    id: 'doge',
    symbol: 'DOGE',
    name: 'Dogecoin',
    pair: 'DOGE/USDT',
    price: '$0.385',
    rawPrice: 0.385,
    change24h: '+3.45%',
    rawChange: 3.45,
    volume: '$4.1B',
    score: 62,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Neutral | Order Flow: Heavy Retail Scalp Range | On-chain: Active Addresses Flat',
    aiScore: 'Neutral',
    orderFlow: 'Liquidity Sweep',
    onChain: 'Whale Inflow',
    volatility: 'High',
    sparkline: [45, 40, 48, 42, 50, 55, 52, 60, 58, 65],
    color: 'from-amber-400 to-orange-500'
  },
  {
    id: 'arb',
    symbol: 'ARB',
    name: 'Arbitrum',
    pair: 'ARB/USDT',
    price: '$0.92',
    rawPrice: 0.92,
    change24h: '-2.80%',
    rawChange: -2.8,
    volume: '$310M',
    score: 62,
    sentiment: 'Bearish',
    direction: 'SHORT',
    reasonBreakdown: 'AI: Bearish | Order Flow: Constant Limit Sell Pressure | On-chain: Unlocks Diluting Circulating Supply',
    aiScore: 'Bearish',
    orderFlow: 'Imbalance Selling',
    onChain: 'Whale Outflow',
    volatility: 'Moderate',
    sparkline: [68, 64, 60, 62, 56, 52, 50, 46, 44, 40],
    color: 'from-blue-400 to-sky-600'
  },
  {
    id: 'shib',
    symbol: 'SHIB',
    name: 'Shiba Inu',
    pair: 'SHIB/USDT',
    price: '$0.000024',
    rawPrice: 0.000024,
    change24h: '+1.50%',
    rawChange: 1.5,
    volume: '$890M',
    score: 61,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Neutral | Order Flow: Tight Volatility Squeeze | On-chain: Shibarium Gas Volume Baseline',
    aiScore: 'Neutral',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Whale Inflow',
    volatility: 'High',
    sparkline: [38, 42, 40, 48, 45, 52, 56, 58, 60, 62],
    color: 'from-orange-500 to-amber-600'
  },
  {
    id: 'fil',
    symbol: 'FIL',
    name: 'Filecoin',
    pair: 'FIL/USDT',
    price: '$5.80',
    rawPrice: 5.8,
    change24h: '-1.40%',
    rawChange: -1.4,
    volume: '$110M',
    score: 60,
    sentiment: 'Bearish',
    direction: 'SHORT',
    reasonBreakdown: 'AI: Bearish | Order Flow: Storage Provider Mining Cap | On-chain: Flat Deal Growth Rate',
    aiScore: 'Bearish',
    orderFlow: 'POC Rejection',
    onChain: 'Whale Outflow',
    volatility: 'Moderate',
    sparkline: [64, 62, 59, 58, 55, 52, 50, 48, 45, 42],
    color: 'from-cyan-600 to-blue-700'
  },
  {
    id: 'vet',
    symbol: 'VET',
    name: 'VeChain',
    pair: 'VET/USDT',
    price: '$0.046',
    rawPrice: 0.046,
    change24h: '+0.80%',
    rawChange: 0.8,
    volume: '$85M',
    score: 59,
    sentiment: 'Bullish',
    direction: 'LONG',
    reasonBreakdown: 'AI: Neutral | Order Flow: Low Volatility Accumulation | On-chain: Supply Chain Enterprise Pilot',
    aiScore: 'Neutral',
    orderFlow: 'Aggressive Absorption',
    onChain: 'Whale Inflow',
    volatility: 'Moderate',
    sparkline: [35, 38, 36, 40, 42, 45, 44, 46, 48, 50],
    color: 'from-blue-500 to-cyan-500'
  },
  {
    id: 'dot',
    symbol: 'DOT',
    name: 'Polkadot',
    pair: 'DOT/USDT',
    price: '$8.75',
    rawPrice: 8.75,
    change24h: '-2.40%',
    rawChange: -2.4,
    volume: '$210M',
    score: 58,
    sentiment: 'Bearish',
    direction: 'SHORT',
    reasonBreakdown: 'AI: Bearish | Order Flow: Low Bid Depth at $8.80 | On-chain: Treasury Outflow Divergence',
    aiScore: 'Bearish',
    orderFlow: 'Imbalance Selling',
    onChain: 'Whale Outflow',
    volatility: 'Moderate',
    sparkline: [75, 70, 65, 68, 60, 55, 58, 50, 48, 42],
    color: 'from-pink-500 to-rose-600'
  }
];

// Helper to format prices cleanly based on scale
function fmtPrice(p: number): string {
  if (p >= 1000) {
    return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  } else if (p >= 1) {
    return p.toFixed(2);
  } else if (p >= 0.01) {
    return p.toFixed(5);
  } else {
    return p.toFixed(7);
  }
}

// Generate the exact ACSB signal matching the user's specification
export function generateSignalForCoin(coin: ScannedCoin): AcsbSignal {
  // If it's KITE, compute exact risk metrics from its canonical prices
  if (coin.symbol === 'KITE') {
    const kiteAvgEntry = (0.07807 + 0.07753) / 2;
    const kiteSl = 0.07936;
    const kiteTp3 = 0.07585;
    const kiteMetrics = computeSignalRiskMetrics({
      avgEntry: kiteAvgEntry,
      stoplossPrice: kiteSl,
      tp3Price: kiteTp3,
      leverageNum: 20,
      positionSizeUsd: 224.42
    });

    return {
      id: `acsb-${coin.id}`,
      coin: 'KITE/USDT',
      direction: 'SHORT',
      leverage: 'Cross 20x',
      entryRange: '0.07807 - 0.07753',
      stopLoss: '0.07936',
      stopLossDetail: kiteMetrics.stopLossDetail,
      scalpingTargets: [
        { targetNum: 1, price: '0.07722', roi: '+14.9% ROI' },
        { targetNum: 2, price: '0.07663', roi: '+30.1% ROI' },
        { targetNum: 3, price: '0.07585', roi: '+50.1% ROI' }
      ],
      dayTradingTargets: [
        { targetNum: 4, price: '0.07469', roi: '+79.9% ROI' },
        { targetNum: 5, price: '0.07284', roi: '+127.5% ROI' },
        { targetNum: 6, price: '0.07119', roi: '+169.9% ROI' }
      ],
      swingTradingTargets: [
        { targetNum: 7, price: '0.06846', roi: '+240.1% ROI' },
        { targetNum: 8, price: '0.06535', roi: '+320.1% ROI' }
      ],
      margin: '$11.22 (Risk $4.5 / 2%)',
      positionSize: kiteMetrics.positionSizeLabel,
      riskReward: kiteMetrics.riskRewardLabel,
      score: coin.score,
      analysisSentiment: coin.sentiment,
      timeAgo: 'Just now',
      exchange: 'Binance Futures / Bybit',
      status: 'ACTIVE'
    };
  }

  const isLong = coin.direction === 'LONG';
  const p = coin.rawPrice;

  // Realistic Entry Zone
  const entryLow = isLong ? p * 0.997 : p * 1.003;
  const entryHigh = isLong ? p * 1.003 : p * 0.997;
  const avgEntry = (entryLow + entryHigh) / 2;
  const entryRangeStr = isLong 
    ? `${fmtPrice(entryLow)} - ${fmtPrice(entryHigh)}` 
    : `${fmtPrice(entryHigh)} - ${fmtPrice(entryLow)}`;

  // Stoploss: 2% move against position
  const slPrice = isLong ? p * 0.98 : p * 1.02;
  const slStr = fmtPrice(slPrice);

  // Targets (with 20x cross leverage ROI calculation)
  // Target 1-3 (Scalping): +0.75%, +1.5%, +2.5% price move = +15%, +30%, +50% ROI
  const tp1 = isLong ? p * 1.0075 : p * 0.9925;
  const tp2 = isLong ? p * 1.015 : p * 0.985;
  const tp3 = isLong ? p * 1.025 : p * 0.975;

  // Target 4-6 (Day Trading): +4.0%, +6.4%, +8.5% price move = +80%, +128%, +170% ROI
  const tp4 = isLong ? p * 1.040 : p * 0.960;
  const tp5 = isLong ? p * 1.064 : p * 0.936;
  const tp6 = isLong ? p * 1.085 : p * 0.915;

  // Target 7-8 (Swing Trading): +12.0%, +16.0% price move = +240%, +320% ROI
  const tp7 = isLong ? p * 1.120 : p * 0.880;
  const tp8 = isLong ? p * 1.160 : p * 0.840;

  // Dynamic Margin & Sizing based on coin tier
  const marginVal = p > 1000 ? 50.00 : p > 10 ? 25.00 : 15.00;
  const posSizeVal = marginVal * 20;
  const riskVal = (marginVal * 0.4).toFixed(1);
  const metrics = computeSignalRiskMetrics({
    avgEntry,
    stoplossPrice: slPrice,
    tp3Price: tp3,
    leverageNum: 20,
    positionSizeUsd: posSizeVal
  });

  return {
    id: `acsb-${coin.id}`,
    coin: coin.pair,
    direction: coin.direction,
    leverage: 'Cross 20x',
    entryRange: entryRangeStr,
    stopLoss: slStr,
    stopLossDetail: metrics.stopLossDetail,
    scalpingTargets: [
      { targetNum: 1, price: fmtPrice(tp1), roi: '+15.0% ROI' },
      { targetNum: 2, price: fmtPrice(tp2), roi: '+30.0% ROI' },
      { targetNum: 3, price: fmtPrice(tp3), roi: '+50.0% ROI' }
    ],
    dayTradingTargets: [
      { targetNum: 4, price: fmtPrice(tp4), roi: '+80.0% ROI' },
      { targetNum: 5, price: fmtPrice(tp5), roi: '+128.0% ROI' },
      { targetNum: 6, price: fmtPrice(tp6), roi: '+170.0% ROI' }
    ],
    swingTradingTargets: [
      { targetNum: 7, price: fmtPrice(tp7), roi: '+240.0% ROI' },
      { targetNum: 8, price: fmtPrice(tp8), roi: '+320.0% ROI' }
    ],
    margin: `$${marginVal.toFixed(2)} (Risk $${riskVal} / 2%)`,
    positionSize: metrics.positionSizeLabel,
    riskReward: metrics.riskRewardLabel,
    score: coin.score,
    analysisSentiment: coin.sentiment,
    timeAgo: coin.score > 85 ? '1m ago' : '8m ago',
    exchange: 'Binance / Bybit / OKX',
    status: coin.score > 90 ? 'TP1 HIT' : 'ACTIVE'
  };
}

// All auto-generated signals from coins meeting score >= 65 threshold
export const GENERATED_ACSB_SIGNALS: AcsbSignal[] = TOP_50_SCANNED_COINS
  .filter(coin => coin.score >= 65)
  .map(coin => generateSignalForCoin(coin));
