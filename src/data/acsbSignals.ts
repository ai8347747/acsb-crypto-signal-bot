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

export const ACSB_SIGNALS: AcsbSignal[] = [
  {
    id: 'acsb-kite',
    coin: 'KITE/USDT',
    direction: 'SHORT',
    leverage: 'Cross 20x',
    entryRange: '0.07807 - 0.07753',
    stopLoss: '0.07936',
    stopLossDetail: '(-2.0% | -40.1% ROI)',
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
    positionSize: '$224.42 (2.0% SL)',
    riskReward: '1:1.25',
    score: 78,
    analysisSentiment: 'Bearish',
    timeAgo: 'Just now',
    exchange: 'Binance Futures / Bybit',
    status: 'ACTIVE'
  },
  {
    id: 'acsb-btc',
    coin: 'BTC/USDT',
    direction: 'LONG',
    leverage: 'Cross 20x',
    entryRange: '64,150.00 - 64,550.00',
    stopLoss: '63,200.00',
    stopLossDetail: '(-1.5% | -30.0% ROI)',
    scalpingTargets: [
      { targetNum: 1, price: '64,950.00', roi: '+19.1% ROI' },
      { targetNum: 2, price: '65,600.00', roi: '+37.2% ROI' },
      { targetNum: 3, price: '66,400.00', roi: '+60.5% ROI' }
    ],
    dayTradingTargets: [
      { targetNum: 4, price: '67,500.00', roi: '+92.3% ROI' },
      { targetNum: 5, price: '68,800.00', roi: '+126.2% ROI' },
      { targetNum: 6, price: '70,200.00', roi: '+166.5% ROI' }
    ],
    swingTradingTargets: [
      { targetNum: 7, price: '72,800.00', roi: '+238.6% ROI' },
      { targetNum: 8, price: '75,500.00', roi: '+327.8% ROI' }
    ],
    margin: '$50.00 (Risk $15.0 / 2%)',
    positionSize: '$1,000.00 (1.50% SL)',
    riskReward: '1:2.4',
    score: 88,
    analysisSentiment: 'Bullish',
    timeAgo: '3m ago',
    exchange: 'Binance / Bybit / OKX',
    status: 'ACTIVE'
  },
  {
    id: 'acsb-sol',
    coin: 'SOL/USDT',
    direction: 'LONG',
    leverage: 'Cross 20x',
    entryRange: '194.80 - 195.90',
    stopLoss: '191.20',
    stopLossDetail: '(-2.1% | -42.0% ROI)',
    scalpingTargets: [
      { targetNum: 1, price: '198.20', roi: '+23.5% ROI' },
      { targetNum: 2, price: '201.50', roi: '+57.2% ROI' },
      { targetNum: 3, price: '205.00', roi: '+93.0% ROI' }
    ],
    dayTradingTargets: [
      { targetNum: 4, price: '210.00', roi: '+144.1% ROI' },
      { targetNum: 5, price: '216.50', roi: '+210.6% ROI' },
      { targetNum: 6, price: '224.00', roi: '+287.3% ROI' }
    ],
    swingTradingTargets: [
      { targetNum: 7, price: '235.00', roi: '+400.0% ROI' },
      { targetNum: 8, price: '250.00', roi: '+553.8% ROI' }
    ],
    margin: '$25.00 (Risk $8.5 / 2%)',
    positionSize: '$500.00 (2.10% SL)',
    riskReward: '1:2.8',
    score: 91,
    analysisSentiment: 'Bullish',
    timeAgo: '8m ago',
    exchange: 'Binance / Bybit',
    status: 'TP1 HIT'
  },
  {
    id: 'acsb-eth',
    coin: 'ETH/USDT',
    direction: 'LONG',
    leverage: 'Cross 20x',
    entryRange: '3,550.00 - 3,570.00',
    stopLoss: '3,485.00',
    stopLossDetail: '(-1.9% | -38.0% ROI)',
    scalpingTargets: [
      { targetNum: 1, price: '3,620.00', roi: '+28.0% ROI' },
      { targetNum: 2, price: '3,680.00', roi: '+61.8% ROI' },
      { targetNum: 3, price: '3,750.00', roi: '+101.1% ROI' }
    ],
    dayTradingTargets: [
      { targetNum: 4, price: '3,840.00', roi: '+151.7% ROI' },
      { targetNum: 5, price: '3,950.00', roi: '+213.5% ROI' },
      { targetNum: 6, price: '4,080.00', roi: '+286.5% ROI' }
    ],
    swingTradingTargets: [
      { targetNum: 7, price: '4,250.00', roi: '+382.0% ROI' },
      { targetNum: 8, price: '4,500.00', roi: '+522.5% ROI' }
    ],
    margin: '$35.00 (Risk $12.0 / 2%)',
    positionSize: '$700.00 (1.90% SL)',
    riskReward: '1:2.1',
    score: 82,
    analysisSentiment: 'Bullish',
    timeAgo: '14m ago',
    exchange: 'Binance / OKX',
    status: 'ACTIVE'
  },
  {
    id: 'acsb-link',
    coin: 'LINK/USDT',
    direction: 'LONG',
    leverage: 'Cross 20x',
    entryRange: '22.30 - 22.55',
    stopLoss: '21.85',
    stopLossDetail: '(-2.3% | -46.0% ROI)',
    scalpingTargets: [
      { targetNum: 1, price: '23.10', roi: '+24.4% ROI' },
      { targetNum: 2, price: '23.80', roi: '+55.6% ROI' },
      { targetNum: 3, price: '24.60', roi: '+91.1% ROI' }
    ],
    dayTradingTargets: [
      { targetNum: 4, price: '25.50', roi: '+131.1% ROI' },
      { targetNum: 5, price: '26.80', roi: '+188.9% ROI' },
      { targetNum: 6, price: '28.20', roi: '+251.1% ROI' }
    ],
    swingTradingTargets: [
      { targetNum: 7, price: '30.50', roi: '+353.3% ROI' },
      { targetNum: 8, price: '34.00', roi: '+508.9% ROI' }
    ],
    margin: '$20.00 (Risk $6.0 / 2%)',
    positionSize: '$400.00 (2.30% SL)',
    riskReward: '1:2.6',
    score: 85,
    analysisSentiment: 'Bullish',
    timeAgo: '20m ago',
    exchange: 'Binance / Bybit',
    status: 'ACTIVE'
  },
  {
    id: 'acsb-atom',
    coin: 'ATOM/USDT',
    direction: 'SHORT',
    leverage: 'Cross 20x',
    entryRange: '7.38 - 7.45',
    stopLoss: '7.58',
    stopLossDetail: '(-2.2% | -44.0% ROI)',
    scalpingTargets: [
      { targetNum: 1, price: '7.24', roi: '+21.6% ROI' },
      { targetNum: 2, price: '7.12', roi: '+43.2% ROI' },
      { targetNum: 3, price: '6.98', roi: '+68.5% ROI' }
    ],
    dayTradingTargets: [
      { targetNum: 4, price: '6.80', roi: '+100.9% ROI' },
      { targetNum: 5, price: '6.60', roi: '+136.9% ROI' },
      { targetNum: 6, price: '6.35', roi: '+182.0% ROI' }
    ],
    swingTradingTargets: [
      { targetNum: 7, price: '6.00', roi: '+245.0% ROI' },
      { targetNum: 8, price: '5.50', roi: '+335.1% ROI' }
    ],
    margin: '$15.00 (Risk $5.0 / 2%)',
    positionSize: '$300.00 (2.20% SL)',
    riskReward: '1:1.9',
    score: 66,
    analysisSentiment: 'Bearish',
    timeAgo: '28m ago',
    exchange: 'Binance / OKX',
    status: 'ACTIVE'
  },
  {
    id: 'acsb-near',
    coin: 'NEAR/USDT',
    direction: 'LONG',
    leverage: 'Cross 20x',
    entryRange: '6.90 - 7.00',
    stopLoss: '6.75',
    stopLossDetail: '(-2.5% | -50.0% ROI)',
    scalpingTargets: [
      { targetNum: 1, price: '7.18', roi: '+25.7% ROI' },
      { targetNum: 2, price: '7.35', roi: '+50.0% ROI' },
      { targetNum: 3, price: '7.60', roi: '+85.7% ROI' }
    ],
    dayTradingTargets: [
      { targetNum: 4, price: '7.95', roi: '+135.7% ROI' },
      { targetNum: 5, price: '8.40', roi: '+200.0% ROI' },
      { targetNum: 6, price: '8.90', roi: '+271.4% ROI' }
    ],
    swingTradingTargets: [
      { targetNum: 7, price: '9.60', roi: '+371.4% ROI' },
      { targetNum: 8, price: '10.50', roi: '+500.0% ROI' }
    ],
    margin: '$18.00 (Risk $6.0 / 2%)',
    positionSize: '$360.00 (2.50% SL)',
    riskReward: '1:2.5',
    score: 84,
    analysisSentiment: 'Bullish',
    timeAgo: '35m ago',
    exchange: 'Binance / Bybit',
    status: 'ACTIVE'
  },
  {
    id: 'acsb-xrp',
    coin: 'XRP/USDT',
    direction: 'LONG',
    leverage: 'Cross 20x',
    entryRange: '2.45 - 2.50',
    stopLoss: '2.39',
    stopLossDetail: '(-2.4% | -48.0% ROI)',
    scalpingTargets: [
      { targetNum: 1, price: '2.58', roi: '+32.0% ROI' },
      { targetNum: 2, price: '2.66', roi: '+64.0% ROI' },
      { targetNum: 3, price: '2.78', roi: '+112.0% ROI' }
    ],
    dayTradingTargets: [
      { targetNum: 4, price: '2.92', roi: '+168.0% ROI' },
      { targetNum: 5, price: '3.10', roi: '+240.0% ROI' },
      { targetNum: 6, price: '3.30', roi: '+320.0% ROI' }
    ],
    swingTradingTargets: [
      { targetNum: 7, price: '3.60', roi: '+440.0% ROI' },
      { targetNum: 8, price: '4.00', roi: '+600.0% ROI' }
    ],
    margin: '$22.00 (Risk $7.0 / 2%)',
    positionSize: '$440.00 (2.40% SL)',
    riskReward: '1:2.2',
    score: 74,
    analysisSentiment: 'Bullish',
    timeAgo: '42m ago',
    exchange: 'Binance / Bybit / OKX',
    status: 'ACTIVE'
  }
];
