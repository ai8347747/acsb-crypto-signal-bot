export interface ScannedCoin {
  id: string;
  symbol: string;
  name: string;
  pair: string;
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
  { id: 'btc', symbol: 'BTC', name: 'Bitcoin', pair: 'BTC/USDT', color: 'from-amber-500 to-yellow-400' },
  { id: 'eth', symbol: 'ETH', name: 'Ethereum', pair: 'ETH/USDT', color: 'from-blue-600 to-indigo-500' },
  { id: 'sol', symbol: 'SOL', name: 'Solana', pair: 'SOL/USDT', color: 'from-purple-500 to-cyan-400' },
  { id: 'bnb', symbol: 'BNB', name: 'BNB Chain', pair: 'BNB/USDT', color: 'from-yellow-400 to-amber-500' },
  { id: 'xrp', symbol: 'XRP', name: 'Ripple', pair: 'XRP/USDT', color: 'from-sky-400 to-blue-600' },
  { id: 'sui', symbol: 'SUI', name: 'Sui Network', pair: 'SUI/USDT', color: 'from-sky-400 to-blue-600' },
  { id: 'doge', symbol: 'DOGE', name: 'Dogecoin', pair: 'DOGE/USDT', color: 'from-amber-400 to-orange-500' },
  { id: 'ada', symbol: 'ADA', name: 'Cardano', pair: 'ADA/USDT', color: 'from-blue-500 to-teal-400' },
  { id: 'avax', symbol: 'AVAX', name: 'Avalanche', pair: 'AVAX/USDT', color: 'from-rose-500 to-red-600' },
  { id: 'link', symbol: 'LINK', name: 'Chainlink', pair: 'LINK/USDT', color: 'from-blue-600 to-cyan-500' },
  { id: 'pepe', symbol: 'PEPE', name: 'Pepe Coin', pair: 'PEPE/USDT', color: 'from-green-500 to-emerald-400' },
  { id: 'tao', symbol: 'TAO', name: 'Bittensor', pair: 'TAO/USDT', color: 'from-indigo-500 to-purple-600' },
  { id: 'near', symbol: 'NEAR', name: 'Near Protocol', pair: 'NEAR/USDT', color: 'from-emerald-400 to-teal-600' },
  { id: 'aave', symbol: 'AAVE', name: 'Aave', pair: 'AAVE/USDT', color: 'from-teal-400 to-cyan-500' },
  { id: 'ondo', symbol: 'ONDO', name: 'Ondo Finance', pair: 'ONDO/USDT', color: 'from-emerald-400 to-teal-600' },
  { id: 'wif', symbol: 'WIF', name: 'dogwifhat', pair: 'WIF/USDT', color: 'from-amber-400 to-rose-500' },
  { id: 'render', symbol: 'RENDER', name: 'Render', pair: 'RENDER/USDT', color: 'from-red-500 to-orange-500' },
  { id: 'fet', symbol: 'FET', name: 'Artificial Superintelligence', pair: 'FET/USDT', color: 'from-cyan-500 to-blue-600' },
  { id: 'uni', symbol: 'UNI', name: 'Uniswap', pair: 'UNI/USDT', color: 'from-pink-500 to-rose-400' },
  { id: 'inj', symbol: 'INJ', name: 'Injective', pair: 'INJ/USDT', color: 'from-blue-500 to-teal-400' },
  { id: 'jup', symbol: 'JUP', name: 'Jupiter', pair: 'JUP/USDT', color: 'from-emerald-400 to-lime-500' },
  { id: 'pyth', symbol: 'PYTH', name: 'Pyth Network', pair: 'PYTH/USDT', color: 'from-purple-500 to-pink-500' },
  { id: 'sei', symbol: 'SEI', name: 'Sei Network', pair: 'SEI/USDT', color: 'from-red-400 to-rose-600' },
  { id: 'stx', symbol: 'STX', name: 'Stacks', pair: 'STX/USDT', color: 'from-indigo-400 to-blue-600' },
  { id: 'xlm', symbol: 'XLM', name: 'Stellar', pair: 'XLM/USDT', color: 'from-cyan-400 to-blue-500' },
  { id: 'hbar', symbol: 'HBAR', name: 'Hedera', pair: 'HBAR/USDT', color: 'from-slate-400 to-slate-600' },
  { id: 'op', symbol: 'OP', name: 'Optimism', pair: 'OP/USDT', color: 'from-red-500 to-rose-600' },
  { id: 'wld', symbol: 'WLD', name: 'Worldcoin', pair: 'WLD/USDT', color: 'from-blue-600 to-violet-600' },
  { id: 'ltc', symbol: 'LTC', name: 'Litecoin', pair: 'LTC/USDT', color: 'from-slate-400 to-blue-500' },
  { id: 'crv', symbol: 'CRV', name: 'Curve DAO', pair: 'CRV/USDT', color: 'from-blue-500 to-amber-500' },
  { id: 'bonk', symbol: 'BONK', name: 'Bonk', pair: 'BONK/USDT', color: 'from-orange-500 to-amber-400' },
  { id: 'icp', symbol: 'ICP', name: 'Internet Computer', pair: 'ICP/USDT', color: 'from-violet-500 to-fuchsia-600' },
  { id: 'apt', symbol: 'APT', name: 'Aptos', pair: 'APT/USDT', color: 'from-teal-400 to-cyan-600' },
  { id: 'floki', symbol: 'FLOKI', name: 'Floki', pair: 'FLOKI/USDT', color: 'from-amber-500 to-yellow-500' },
  { id: 'gala', symbol: 'GALA', name: 'Gala', pair: 'GALA/USDT', color: 'from-blue-600 to-indigo-700' },
  { id: 'ldo', symbol: 'LDO', name: 'Lido DAO', pair: 'LDO/USDT', color: 'from-sky-400 to-indigo-500' },
  { id: 'tia', symbol: 'TIA', name: 'Celestia', pair: 'TIA/USDT', color: 'from-rose-500 to-purple-600' },
  { id: 'sand', symbol: 'SAND', name: 'The Sandbox', pair: 'SAND/USDT', color: 'from-amber-600 to-rose-600' },
  { id: 'atom', symbol: 'ATOM', name: 'Cosmos', pair: 'ATOM/USDT', color: 'from-indigo-400 to-slate-600' },
  { id: 'axs', symbol: 'AXS', name: 'Axie Infinity', pair: 'AXS/USDT', color: 'from-blue-600 to-rose-600' },
  { id: 'rune', symbol: 'RUNE', name: 'THORChain', pair: 'RUNE/USDT', color: 'from-emerald-600 to-slate-600' },
  { id: 'mana', symbol: 'MANA', name: 'Decentraland', pair: 'MANA/USDT', color: 'from-rose-600 to-red-500' },
  { id: 'algo', symbol: 'ALGO', name: 'Algorand', pair: 'ALGO/USDT', color: 'from-slate-500 to-slate-700' },
  { id: 'arb', symbol: 'ARB', name: 'Arbitrum', pair: 'ARB/USDT', color: 'from-blue-400 to-sky-600' },
  { id: 'shib', symbol: 'SHIB', name: 'Shiba Inu', pair: 'SHIB/USDT', color: 'from-orange-500 to-amber-600' },
  { id: 'fil', symbol: 'FIL', name: 'Filecoin', pair: 'FIL/USDT', color: 'from-cyan-600 to-blue-700' },
  { id: 'vet', symbol: 'VET', name: 'VeChain', pair: 'VET/USDT', color: 'from-blue-500 to-cyan-500' },
  { id: 'dot', symbol: 'DOT', name: 'Polkadot', pair: 'DOT/USDT', color: 'from-pink-500 to-rose-600' },
  { id: 'ton', symbol: 'TON', name: 'Toncoin', pair: 'TON/USDT', color: 'from-sky-500 to-blue-600' },
  { id: 'trx', symbol: 'TRX', name: 'TRON', pair: 'TRX/USDT', color: 'from-red-500 to-rose-600' }
];
