export type ScreenType = 
  | 'home'
  | 'signals'
  | 'signal-detail'
  | 'scanner'
  | 'indicators'
  | 'ai-analysis'
  | 'aibot'
  | 'autotrade'
  | 'analytics'
  | 'portfolio'
  | 'journal'
  | 'history'
  | 'vip'
  | 'payment'
  | 'telegram'
  | 'notifications'
  | 'profile'
  | 'settings'
  | 'support'
  | 'leaderboard'
  | 'deltariver'
  | 'forensics'
  | 'pro-terminal';

export interface CryptoSignal {
  id: string;
  pair: string;
  type: 'BUY' | 'SELL';
  category: 'Spot' | 'Futures' | 'Scalp' | 'Swing' | 'VIP';
  entryZone: string;
  tp1: string;
  tp2: string;
  tp3: string;
  stopLoss: string;
  confidenceScore: number;
  riskLevel: 'Low' | 'Medium' | 'High';
  timeframe: string;
  status: 'ACTIVE' | 'TP1 HIT' | 'TP2 HIT' | 'TP3 HIT' | 'CLOSED';
  exchange: string;
  createdAt: string;
  pnl?: string;
}

export interface PortfolioAsset {
  symbol: string;
  name: string;
  amount: number;
  avgPrice: number;
  currentPrice: number;
  change24h: number;
  icon: string;
}

export interface JournalEntry {
  id: string;
  pair: string;
  type: 'LONG' | 'SHORT';
  entryPrice: number;
  exitPrice: number;
  pnlAmount: number;
  pnlPercent: number;
  notes: string;
  date: string;
  status: 'WIN' | 'LOSS';
}

export interface LeaderboardUser {
  rank: number;
  username: string;
  roi: number;
  profit: string;
  avatar: string;
  isVip: boolean;
}

export interface IndicatorItem {
  name: string;
  code: string;
  value: string;
  signal: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  strength: number; // 0-100
  description: string;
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

