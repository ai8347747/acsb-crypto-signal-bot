import { CryptoSignal, PortfolioAsset, JournalEntry, LeaderboardUser, IndicatorItem } from '../types';

export const INITIAL_SIGNALS: CryptoSignal[] = [
  {
    id: 'sig-1',
    pair: 'BTCUSDT',
    type: 'BUY',
    category: 'Futures',
    entryZone: '64,150 - 64,550',
    tp1: '65,200',
    tp2: '66,500',
    tp3: '68,200',
    stopLoss: '63,200',
    confidenceScore: 94,
    riskLevel: 'Low',
    timeframe: '4H',
    status: 'ACTIVE',
    exchange: 'Binance / Bybit',
    createdAt: '12 mins ago'
  },
  {
    id: 'sig-2',
    pair: 'ETHUSDT',
    type: 'BUY',
    category: 'Spot',
    entryZone: '3,520 - 3,580',
    tp1: '3,750',
    tp2: '3,920',
    tp3: '4,200',
    stopLoss: '3,410',
    confidenceScore: 91,
    riskLevel: 'Medium',
    timeframe: '1D',
    status: 'TP1 HIT',
    exchange: 'Binance',
    createdAt: '1 hour ago'
  },
  {
    id: 'sig-3',
    pair: 'SOLUSDT',
    type: 'BUY',
    category: 'Scalp',
    entryZone: '194.50 - 196.00',
    tp1: '202.00',
    tp2: '208.50',
    tp3: '215.00',
    stopLoss: '190.20',
    confidenceScore: 88,
    riskLevel: 'High',
    timeframe: '15m',
    status: 'ACTIVE',
    exchange: 'Bybit',
    createdAt: '25 mins ago'
  },
  {
    id: 'sig-4',
    pair: 'XRPUSDT',
    type: 'SELL',
    category: 'Swing',
    entryZone: '2.45 - 2.50',
    tp1: '2.30',
    tp2: '2.15',
    tp3: '1.95',
    stopLoss: '2.58',
    confidenceScore: 86,
    riskLevel: 'Medium',
    timeframe: '12H',
    status: 'ACTIVE',
    exchange: 'Binance',
    createdAt: '3 hours ago'
  },
  {
    id: 'sig-5',
    pair: 'BNBUSDT',
    type: 'BUY',
    category: 'VIP',
    entryZone: '680.0 - 685.0',
    tp1: '710.0',
    tp2: '745.0',
    tp3: '790.0',
    stopLoss: '665.0',
    confidenceScore: 97,
    riskLevel: 'Low',
    timeframe: '1D',
    status: 'ACTIVE',
    exchange: 'Binance VIP',
    createdAt: 'Just now'
  },
  {
    id: 'sig-6',
    pair: 'ADAUSDT',
    type: 'BUY',
    category: 'Spot',
    entryZone: '0.88 - 0.91',
    tp1: '0.98',
    tp2: '1.05',
    tp3: '1.20',
    stopLoss: '0.83',
    confidenceScore: 85,
    riskLevel: 'Medium',
    timeframe: '4H',
    status: 'TP2 HIT',
    exchange: 'OKX',
    createdAt: '6 hours ago'
  },
  {
    id: 'sig-7',
    pair: 'DOGEUSDT',
    type: 'BUY',
    category: 'Scalp',
    entryZone: '0.385 - 0.392',
    tp1: '0.415',
    tp2: '0.440',
    tp3: '0.480',
    stopLoss: '0.370',
    confidenceScore: 89,
    riskLevel: 'High',
    timeframe: '5m',
    status: 'ACTIVE',
    exchange: 'Binance',
    createdAt: '8 mins ago'
  }
];

export const MARKET_OVERVIEW = [
  { symbol: 'BTC', name: 'Bitcoin', price: '$64,520.00', change: '+4.25%', isUp: true, volume: '$42.8B' },
  { symbol: 'ETH', name: 'Ethereum', price: '$3,565.40', change: '+3.12%', isUp: true, volume: '$21.4B' },
  { symbol: 'BNB', name: 'Binance Coin', price: '$682.10', change: '+1.85%', isUp: true, volume: '$3.2B' },
  { symbol: 'SOL', name: 'Solana', price: '$195.80', change: '-0.75%', isUp: false, volume: '$5.6B' },
  { symbol: 'XRP', name: 'Ripple', price: '$2.48', change: '+8.40%', isUp: true, volume: '$12.1B' },
  { symbol: 'ADA', name: 'Cardano', price: '$0.89', change: '+2.10%', isUp: true, volume: '$1.5B' }
];

export const INITIAL_PORTFOLIO: PortfolioAsset[] = [
  { symbol: 'BTC', name: 'Bitcoin', amount: 0.85, avgPrice: 61500, currentPrice: 64520, change24h: 4.25, icon: '₿' },
  { symbol: 'ETH', name: 'Ethereum', amount: 6.2, avgPrice: 3250, currentPrice: 3565, change24h: 3.12, icon: 'Ξ' },
  { symbol: 'SOL', name: 'Solana', amount: 45.0, avgPrice: 175, currentPrice: 195.8, change24h: -0.75, icon: '◎' },
  { symbol: 'BNB', name: 'BNB', amount: 12.5, avgPrice: 590, currentPrice: 682.1, change24h: 1.85, icon: 'B' }
];

export const INITIAL_JOURNAL: JournalEntry[] = [
  {
    id: 'j-1',
    pair: 'BTCUSDT',
    type: 'LONG',
    entryPrice: 91200,
    exitPrice: 94500,
    pnlAmount: 2805.00,
    pnlPercent: +3.61,
    notes: 'Followed AI bot signal #BTC-942. Clean break of resistance with high volume.',
    date: '2026-12-10',
    status: 'WIN'
  },
  {
    id: 'j-2',
    pair: 'SOLUSDT',
    type: 'LONG',
    entryPrice: 188.5,
    exitPrice: 195.0,
    pnlAmount: 292.50,
    pnlPercent: +3.44,
    notes: 'Scalp trade during New York opening session.',
    date: '2026-12-09',
    status: 'WIN'
  },
  {
    id: 'j-3',
    pair: 'ETHUSDT',
    type: 'SHORT',
    entryPrice: 3480,
    exitPrice: 3520,
    pnlAmount: -120.00,
    pnlPercent: -1.15,
    notes: 'Fakeout breakout, stopped out cleanly at risk management level.',
    date: '2026-12-08',
    status: 'LOSS'
  }
];

export const LEADERBOARD_USERS: LeaderboardUser[] = [
  { rank: 1, username: 'AmtolaWhalePro', roi: +1420.5, profit: '$48,250.00', avatar: '👑', isVip: true },
  { rank: 2, username: 'CryptoNinja99', roi: +980.2, profit: '$31,400.00', avatar: '⚡', isVip: true },
  { rank: 3, username: 'AlphaTrader_BD', roi: +845.0, profit: '$27,890.00', avatar: '🚀', isVip: true },
  { rank: 4, username: 'SatoshiQueen', roi: +650.4, profit: '$19,200.00', avatar: '💎', isVip: false },
  { rank: 5, username: 'BullishRunner', roi: +512.8, profit: '$14,500.00', avatar: '🐂', isVip: true }
];

export const TECHNICAL_INDICATORS: IndicatorItem[] = [
  { name: 'Relative Strength Index (RSI)', code: 'RSI(14)', value: '62.4 (Neutral-Bullish)', signal: 'BULLISH', strength: 78, description: 'Momentum oscillator measuring speed and change of price movements.' },
  { name: 'Moving Average Convergence Divergence', code: 'MACD', value: '+142.80 (Bullish Crossover)', signal: 'BULLISH', strength: 85, description: 'Trend-following momentum indicator showing relationship between two EMAs.' },
  { name: 'Exponential Moving Average (200)', code: 'EMA 200', value: 'Above EMA ($89,400)', signal: 'BULLISH', strength: 90, description: 'Long-term trend filter confirming robust macro uptrend.' },
  { name: 'Bollinger Bands (20, 2)', code: 'BBands', value: 'Upper Band Testing', signal: 'NEUTRAL', strength: 65, description: 'Volatility bands indicating potential breakout or mean reversion.' },
  { name: 'Ichimoku Cloud', code: 'Ichimoku', value: 'Price above Kumo Cloud', signal: 'BULLISH', strength: 92, description: 'Comprehensive indicator defining support, resistance, and trend direction.' },
  { name: 'Stochastic Oscillator', code: 'Stoch(14,3,3)', value: '74.2 (Approaching Overbought)', signal: 'BEARISH', strength: 52, description: 'Compares closing price to price range over a given time period.' }
];

export const FAQ_ITEMS = [
  { q: 'How accurate are the ACSB AI Signals?', a: 'Our proprietary AI models scan over 45 exchanges in real-time with an average historical accuracy rate of 86% to 89% across spot and futures markets.' },
  { q: 'Can I connect my exchange for Auto-Trading?', a: 'Yes! You can securely link Binance, Bybit, OKX, and KuCoin via API Keys with read/trade permission (Withdrawal is strictly disabled for your security).' },
  { q: 'How do I receive instant Telegram alerts?', a: 'Go to Telegram Integration in settings, click "Connect ACSB Bot", and authorize our official Telegram channel to get real-time push signals instantly.' },
  { q: 'What is included in the VIP Golden Membership?', a: 'VIP members get ultra-low latency signals (0.5s response), exclusive high-leverage scalp setups, private Telegram VIP group access, and direct AI Bot strategy customization.' }
];
