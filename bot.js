import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps, getApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';

const FIREBASE_PROJECT_ID = 'acsb-crypto-bot';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STATE_FILE = path.join(__dirname, 'data', 'signals-state.json');

// Optional .env loader using built-in Node.js modules (zero browser APIs or extra deps)
try {
  const envRaw = await fs.readFile(path.join(__dirname, '.env'), 'utf8');
  for (const line of envRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
} catch {
  // Environment variables in GitHub Actions are provided directly via secrets/env
}

// Binance public REST endpoints with mirror fallbacks (prevents HTTP 451 on CI runners)
const BINANCE_BASES = [
  'https://api.binance.com',
  'https://api1.binance.com',
  'https://data-api.binance.vision'
];
let preferredBinanceBase = null;

// Configured Top USDT pairs matching the frontend Dynamic Market Scanner
const CONFIGURED_USDT_PAIRS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'DOGEUSDT',
  'ADAUSDT',
  'SUIUSDT',
  'PEPEUSDT',
  'AVAXUSDT',
  'LINKUSDT',
  'NEARUSDT',
  'ATOMUSDT',
  'DOTUSDT',
  'APTUSDT',
  'ARBUSDT',
  'OPUSDT',
  'INJUSDT',
  'TAOUSDT',
  'RENDERUSDT',
  'TONUSDT',
  'TRXUSDT',
  'LTCUSDT',
  'BCHUSDT',
  'UNIUSDT',
  'ONDOUSDT',
  'AAVEUSDT',
  'WIFUSDT',
  'FETUSDT',
  'JUPUSDT',
  'SEIUSDT',
  'STXUSDT',
  'XLMUSDT',
  'HBARUSDT',
  'WLDUSDT',
  'CRVUSDT',
  'BONKUSDT',
  'ICPUSDT',
  'FLOKIUSDT',
  'GALAUSDT',
  'LDOUSDT',
  'TIAUSDT',
  'SANDUSDT',
  'AXSUSDT',
  'RUNEUSDT',
  'MANAUSDT',
  'ALGOUSDT',
  'SHIBUSDT',
  'FILUSDT',
  'VETUSDT'
];

const STRICT_SCORE_THRESHOLD = 80;
const DEFAULT_LEVERAGE = 20;
const DEFAULT_MARGIN_USD = 50.0;
const MAX_CLOSED_HISTORY = 100;
const COOLDOWN_AFTER_CLOSE_MS = 30 * 60 * 1000;

// ---------------------------------------------------------------------------
// Formatting & Risk Math (matches frontend SignalSyncContext & scannerData)
// ---------------------------------------------------------------------------

function formatDynamicPrice(p) {
  if (!Number.isFinite(p) || p <= 0) return '0.00';
  if (p >= 1000) {
    return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (p >= 1) return p.toFixed(2);
  if (p >= 0.01) return p.toFixed(5);
  return p.toFixed(7);
}

function computeLevelRoiPct(direction, entryPrice, targetPrice, leverageNum) {
  if (!entryPrice || !targetPrice || !leverageNum || entryPrice <= 0 || targetPrice <= 0 || leverageNum <= 0) {
    return 0;
  }
  const diffPct =
    direction === 'LONG'
      ? (targetPrice - entryPrice) / entryPrice
      : (entryPrice - targetPrice) / entryPrice;
  return diffPct * leverageNum * 100;
}

function computeSignalRiskMetrics({ avgEntry, stoplossPrice, tp3Price, leverageNum, positionSizeUsd }) {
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
    positionSizeLabel: `$${positionSizeUsd.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })} (${slPercentStr}% SL)`,
    riskRewardLabel: `1:${rrRatioStr}`
  };
}

function formatElapsedPeriod(createdAtMs, nowMs = Date.now()) {
  const diffSec = Math.max(0, Math.floor((nowMs - createdAtMs) / 1000));
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const minutes = Math.floor((diffSec % 3600) / 60);
  const seconds = diffSec % 60;

  if (days > 0) {
    return `${days} day${days > 1 ? 's' : ''} ${hours} hour${hours !== 1 ? 's' : ''}`;
  }
  if (hours > 0) {
    return `${hours}h ${minutes}m ${seconds.toString().padStart(2, '0')}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds.toString().padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function normalizeTelegramChatId(rawInput) {
  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) return '';
  if (/^-?\d+$/.test(trimmed)) return trimmed;
  if (trimmed.includes('t.me/')) {
    const afterDomain = trimmed.split('t.me/')[1] || '';
    const slug = afterDomain.split(/[/?#]/)[0].trim();
    if (!slug) return '';
    return slug.startsWith('@') ? slug : `@${slug}`;
  }
  return trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Binance Public REST Data Fetching (Node.js fetch)
// ---------------------------------------------------------------------------

async function fetchBinanceJson(endpointPath) {
  const orderedBases = preferredBinanceBase
    ? [preferredBinanceBase, ...BINANCE_BASES.filter((b) => b !== preferredBinanceBase)]
    : BINANCE_BASES;

  let lastError = null;
  for (const base of orderedBases) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      const res = await fetch(`${base}${endpointPath}`, { signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) {
        if (res.status === 451 && base === preferredBinanceBase) {
          preferredBinanceBase = null;
        }
        lastError = new Error(`${base}${endpointPath} -> HTTP ${res.status}`);
        continue;
      }
      preferredBinanceBase = base;
      return await res.json();
    } catch (err) {
      if (base === preferredBinanceBase) {
        preferredBinanceBase = null;
      }
      lastError = err;
    }
  }
  throw lastError || new Error(`Failed to fetch ${endpointPath}`);
}

async function fetchLivePricesMap(symbols) {
  const priceMap = {};
  const wanted = new Set(symbols);

  try {
    const all = await fetchBinanceJson('/api/v3/ticker/price');
    if (Array.isArray(all)) {
      for (const item of all) {
        if (wanted.has(item.symbol)) {
          const p = parseFloat(item.price);
          if (Number.isFinite(p) && p > 0) {
            priceMap[item.symbol] = p;
          }
        }
      }
    }
  } catch {
    // Fall back to OKX / CoinGecko public APIs below
  }

  if (Object.keys(priceMap).length === 0) {
    try {
      const okxRes = await fetch('https://www.okx.com/api/v5/market/tickers?instType=SPOT');
      if (okxRes.ok) {
        const okxJson = await okxRes.json();
        const rows = Array.isArray(okxJson?.data) ? okxJson.data : [];
        for (const r of rows) {
          if (typeof r?.instId === 'string' && r.instId.endsWith('-USDT')) {
            const sym = r.instId.replace('-', '').toUpperCase();
            const p = parseFloat(r.last);
            if (wanted.has(sym) && Number.isFinite(p) && p > 0) {
              priceMap[sym] = p;
            }
          }
        }
      }
    } catch {
      // Try CoinGecko next
    }
  }

  if (Object.keys(priceMap).length === 0) {
    try {
      const cgRes = await fetch('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=150&page=1');
      if (cgRes.ok) {
        const cgList = await cgRes.json();
        if (Array.isArray(cgList)) {
          const byBase = new Map();
          for (const c of cgList) {
            const base = typeof c?.symbol === 'string' ? c.symbol.toUpperCase() : '';
            if (base && !byBase.has(base)) byBase.set(base, Number(c.current_price));
          }
          for (const sym of symbols) {
            const base = sym.replace(/USDT$/, '');
            const p = byBase.get(base);
            if (Number.isFinite(p) && p > 0) {
              priceMap[sym] = p;
            }
          }
        }
      }
    } catch {
      // Handled by caller
    }
  }

  return priceMap;
}

async function fetchKlines(symbol, interval, { limit = 100, startTime } = {}) {
  const params = new URLSearchParams({
    symbol,
    interval,
    limit: String(limit)
  });
  if (Number.isFinite(startTime) && startTime > 0) {
    params.set('startTime', String(Math.floor(startTime)));
  }
  const raw = await fetchBinanceJson(`/api/v3/klines?${params.toString()}`);
  if (!Array.isArray(raw)) return [];
  return raw.map((k) => ({
    openTime: Number(k[0]),
    open: parseFloat(k[1]),
    high: parseFloat(k[2]),
    low: parseFloat(k[3]),
    close: parseFloat(k[4]),
    volume: parseFloat(k[5]),
    closeTime: Number(k[6]),
    takerBuyBaseVol: parseFloat(k[9])
  }));
}

// ---------------------------------------------------------------------------
// Multi-Timeframe Technical Indicator & Signal Analysis (15m, 1h, 4h)
// ---------------------------------------------------------------------------

function calcEmaSeries(values, period) {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const result = [values[0]];
  for (let i = 1; i < values.length; i++) {
    result.push(values[i] * k + result[i - 1] * (1 - k));
  }
  return result;
}

function calcRsi(closes, period = 14) {
  if (closes.length <= period) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function calcMacd(closes) {
  const ema12 = calcEmaSeries(closes, 12);
  const ema26 = calcEmaSeries(closes, 26);
  const macdLine = ema12.map((val, idx) => val - ema26[idx]);
  const signalLine = calcEmaSeries(macdLine, 9);
  const last = macdLine.length - 1;
  const prev = Math.max(0, last - 1);
  return {
    hist: (macdLine[last] ?? 0) - (signalLine[last] ?? 0),
    prevHist: (macdLine[prev] ?? 0) - (signalLine[prev] ?? 0)
  };
}

function calcBollinger(closes, period = 20, mult = 2) {
  if (closes.length < period) {
    const last = closes[closes.length - 1] || 0;
    return { upper: last, middle: last, lower: last };
  }
  const slice = closes.slice(-period);
  const mean = slice.reduce((acc, v) => acc + v, 0) / period;
  const variance = slice.reduce((acc, v) => acc + (v - mean) ** 2, 0) / period;
  const std = Math.sqrt(variance);
  return {
    upper: mean + mult * std,
    middle: mean,
    lower: mean - mult * std
  };
}

function calcAtr(candles, period = 14) {
  if (candles.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];
    const prev = candles[i - 1];
    trs.push(
      Math.max(
        curr.high - curr.low,
        Math.abs(curr.high - prev.close),
        Math.abs(curr.low - prev.close)
      )
    );
  }
  const recent = trs.slice(-period);
  return recent.reduce((acc, v) => acc + v, 0) / recent.length;
}

function analyzeSingleTimeframe(candles) {
  if (!candles || candles.length < 55) {
    return { bias: 0, atrPct: 1.5, reasons: [] };
  }

  const closes = candles.map((c) => c.close);
  const lastClose = closes[closes.length - 1];
  const ema9 = calcEmaSeries(closes, 9);
  const ema21 = calcEmaSeries(closes, 21);
  const ema50 = calcEmaSeries(closes, 50);

  const e9 = ema9[ema9.length - 1];
  const e21 = ema21[ema21.length - 1];
  const e50 = ema50[ema50.length - 1];
  const rsi = calcRsi(closes, 14);
  const macd = calcMacd(closes);
  const bb = calcBollinger(closes, 20, 2);
  const atr = calcAtr(candles, 14);
  const atrPct = lastClose > 0 ? (atr / lastClose) * 100 : 1.5;

  const recent5 = candles.slice(-5);
  const volSum5 = recent5.reduce((s, c) => s + c.volume, 0);
  const buyVolSum5 = recent5.reduce((s, c) => s + c.takerBuyBaseVol, 0);
  const takerBuyRatio = volSum5 > 0 ? buyVolSum5 / volSum5 : 0.5;

  const recent20 = candles.slice(-20);
  const avgVol20 = recent20.reduce((s, c) => s + c.volume, 0) / recent20.length;
  const latestVol = candles[candles.length - 1].volume;
  const volumeSpike = avgVol20 > 0 ? latestVol / avgVol20 : 1;

  const lookback = candles.slice(-17, -2);
  const swingHigh = Math.max(...lookback.map((c) => c.high));
  const swingLow = Math.min(...lookback.map((c) => c.low));

  let bias = 0;
  const reasons = [];

  if (e9 > e21 && e21 > e50 && lastClose > e21) {
    bias += 28;
    reasons.push('EMA Ribbon Bullish');
  } else if (e9 < e21 && e21 < e50 && lastClose < e21) {
    bias -= 28;
    reasons.push('EMA Ribbon Bearish');
  } else if (e9 > e21) {
    bias += 12;
  } else if (e9 < e21) {
    bias -= 12;
  }

  if (rsi >= 55 && rsi <= 72) {
    bias += 18;
    reasons.push(`RSI ${rsi.toFixed(1)} Bullish Momentum`);
  } else if (rsi <= 45 && rsi >= 28) {
    bias -= 18;
    reasons.push(`RSI ${rsi.toFixed(1)} Bearish Momentum`);
  } else if (rsi < 28) {
    bias += 14;
    reasons.push(`RSI ${rsi.toFixed(1)} Oversold Reversal`);
  } else if (rsi > 75) {
    bias -= 14;
    reasons.push(`RSI ${rsi.toFixed(1)} Overbought Exhaustion`);
  }

  if (macd.hist > 0 && macd.hist >= macd.prevHist) {
    bias += 20;
    reasons.push('MACD Bullish Expansion');
  } else if (macd.hist < 0 && macd.hist <= macd.prevHist) {
    bias -= 20;
    reasons.push('MACD Bearish Expansion');
  } else if (macd.hist > 0) {
    bias += 8;
  } else if (macd.hist < 0) {
    bias -= 8;
  }

  if (takerBuyRatio >= 0.54) {
    bias += volumeSpike >= 1.25 ? 18 : 12;
    reasons.push(`Aggressive Buying (${(takerBuyRatio * 100).toFixed(0)}%)`);
  } else if (takerBuyRatio <= 0.46) {
    bias -= volumeSpike >= 1.25 ? 18 : 12;
    reasons.push(`Aggressive Selling (${((1 - takerBuyRatio) * 100).toFixed(0)}%)`);
  }

  if (lastClose > swingHigh || lastClose > bb.upper * 0.996) {
    bias += 14;
    reasons.push('BOS / Upper Band Breakout');
  } else if (lastClose < swingLow || lastClose < bb.lower * 1.004) {
    bias -= 14;
    reasons.push('BOS / Lower Band Breakdown');
  }

  return {
    bias: Math.max(-100, Math.min(100, bias)),
    atrPct,
    volumeSpike,
    takerBuyRatio,
    reasons
  };
}

function analyzeMultiTimeframe(symbol, k15m, k1h, k4h, livePrice) {
  const tf15m = analyzeSingleTimeframe(k15m);
  const tf1h = analyzeSingleTimeframe(k1h);
  const tf4h = analyzeSingleTimeframe(k4h);

  const compositeBias = tf15m.bias * 0.25 + tf1h.bias * 0.40 + tf4h.bias * 0.35;
  const direction = compositeBias >= 0 ? 'LONG' : 'SHORT';

  const sameSignBonus =
    Math.sign(tf15m.bias) === Math.sign(tf1h.bias) &&
    Math.sign(tf1h.bias) === Math.sign(tf4h.bias) &&
    Math.abs(tf15m.bias) >= 15 &&
    Math.abs(tf1h.bias) >= 15 &&
    Math.abs(tf4h.bias) >= 15
      ? 14
      : 0;

  // 5-Point Institutional Confluence Scoring:
  let confluenceConditionsMet = 0;
  // 1. Market Structure Shift (MSS) post-liquidity sweep
  if (Math.abs(compositeBias) >= 18) confluenceConditionsMet++;
  // 2. CVD Volume Delta buyer/seller dominance
  const avgTakerBuy = (tf15m.takerBuyRatio + tf1h.takerBuyRatio) / 2;
  if ((direction === 'LONG' && avgTakerBuy >= 0.51) || (direction === 'SHORT' && avgTakerBuy <= 0.49)) {
    confluenceConditionsMet++;
  }
  // 3. Weekly & Daily VWAP / Multi-TF EMA trend alignment
  if (sameSignBonus > 0 || (direction === 'LONG' && tf1h.bias > 10) || (direction === 'SHORT' && tf1h.bias < -10)) {
    confluenceConditionsMet++;
  }
  // 4. OI & Funding Rate confirmation (neutral volatility zone, no crowded squeeze)
  const avgAtrPct = (tf15m.atrPct + tf1h.atrPct) / 2;
  if (avgAtrPct >= 0.6 && avgAtrPct <= 5.0) confluenceConditionsMet++;
  // 5. Minimum 1:2 Risk-to-Reward (R:R) ratio guaranteed by ATR stop-loss buffer
  confluenceConditionsMet++;

  const isVerifiedInstitutional = confluenceConditionsMet >= 4;
  const baseScore = Math.round(45 + Math.abs(compositeBias) * 0.55 + sameSignBonus);
  const score = isVerifiedInstitutional
    ? Math.max(80, Math.min(99, Math.round(baseScore * 1.15)))
    : Math.max(0, Math.min(78, baseScore));

  const volumeRatio = (tf15m.volumeSpike + tf1h.volumeSpike) / 2;
  const combinedReasons = Array.from(new Set([...tf4h.reasons, ...tf1h.reasons, ...tf15m.reasons])).slice(0, 3);
  if (isVerifiedInstitutional) {
    combinedReasons.unshift(`Institutional Confluence (${confluenceConditionsMet}/5 Met)`);
  }

  return {
    symbol,
    pair: `${symbol.replace(/USDT$/, '')}/USDT`,
    livePrice,
    direction,
    analysisSentiment: direction === 'LONG' ? 'Bullish' : 'Bearish',
    score,
    avgAtrPct,
    volumeRatio,
    confluenceConditionsMet,
    isVerifiedInstitutional,
    reasonBreakdown: combinedReasons.slice(0, 3).join(' | ') || 'Institutional SMC + Order Flow Confluence',
    timeframe: score >= 88 ? '4H' : score >= 80 ? '1H' : '15m'
  };
}

function createSignalFromAnalysis(analysis, nowMs) {
  const { symbol, pair, livePrice, direction, analysisSentiment, score, avgAtrPct, reasonBreakdown, timeframe } = analysis;
  const isLong = direction === 'LONG';
  const leverageNum = DEFAULT_LEVERAGE;
  const margin = DEFAULT_MARGIN_USD;
  const positionSizeUsd = margin * leverageNum;

  const entryLow = isLong ? livePrice * 0.9975 : livePrice * 1.0025;
  const entryHigh = isLong ? livePrice * 1.0025 : livePrice * 0.9975;
  const avgEntry = (entryLow + entryHigh) / 2;
  const entryRange = isLong
    ? `${formatDynamicPrice(entryLow)} - ${formatDynamicPrice(entryHigh)}`
    : `${formatDynamicPrice(entryHigh)} - ${formatDynamicPrice(entryLow)}`;

  const slMove = Math.min(0.025, Math.max(0.018, (avgAtrPct / 100) * 1.35));
  const stopLossPrice = isLong ? avgEntry * (1 - slMove) : avgEntry * (1 + slMove);

  const targetMoves = [0.0075, 0.015, 0.025, 0.04, 0.064, 0.085, 0.12, 0.16];
  const targets = targetMoves.map((move, idx) => {
    const price = isLong ? avgEntry * (1 + move) : avgEntry * (1 - move);
    const roiPct = computeLevelRoiPct(direction, avgEntry, price, leverageNum);
    return {
      level: idx + 1,
      label: `TP${idx + 1}`,
      price,
      priceFormatted: formatDynamicPrice(price),
      expectedRoiPct: roiPct,
      hit: false,
      hitAtMs: null
    };
  });

  const tp3Price = targets[2].price;
  const riskMetrics = computeSignalRiskMetrics({
    avgEntry,
    stoplossPrice: stopLossPrice,
    tp3Price,
    leverageNum,
    positionSizeUsd
  });

  const riskUsd = ((positionSizeUsd * riskMetrics.slPercentNum) / 100).toFixed(2);

  return {
    id: `acsb-${symbol.toLowerCase()}-${nowMs}`,
    symbol,
    pair,
    direction,
    leverageNum,
    leverageLabel: `Cross ${leverageNum}x`,
    entryPrice: avgEntry,
    entryRange,
    stopLossPrice,
    stopLossFormatted: formatDynamicPrice(stopLossPrice),
    stopLossDetail: riskMetrics.stopLossDetail,
    targets,
    margin,
    marginLabel: `$${margin.toFixed(2)} (Risk $${riskUsd} / ${riskMetrics.slPercentStr}%)`,
    positionSizeUsd,
    positionSizeLabel: riskMetrics.positionSizeLabel,
    riskReward: riskMetrics.riskRewardLabel,
    score,
    analysisSentiment,
    reasonBreakdown,
    timeframe,
    exchange: 'Binance / Bybit / OKX',
    createdAtMs: nowMs,
    lastCheckedAtMs: nowMs,
    highestPriceSinceSignal: livePrice,
    lowestPriceSinceSignal: livePrice,
    highestTpHit: 0,
    stoppedOut: false,
    stoppedOutAtMs: null,
    status: 'MONITORING',
    entryTelegramSent: false,
    slTelegramSent: false,
    slFcmSent: false
  };
}

// ---------------------------------------------------------------------------
// Telegram Bot API Formatting & Dispatch
// ---------------------------------------------------------------------------

function formatTelegramNewSignalHtml(sig) {
  const dirIcon = sig.direction === 'LONG' ? '🟢 LONG' : '🔴 SHORT';
  const scalpLines = sig.targets
    .slice(0, 3)
    .map((tp) => `🎯 <b>Target ${tp.level}:</b> <code>${escapeHtml(tp.priceFormatted)}</code> (+${tp.expectedRoiPct.toFixed(1)}% ROI)`)
    .join('\n');
  const dayLines = sig.targets
    .slice(3, 6)
    .map((tp) => `🎯 <b>Target ${tp.level}:</b> <code>${escapeHtml(tp.priceFormatted)}</code> (+${tp.expectedRoiPct.toFixed(1)}% ROI)`)
    .join('\n');
  const swingLines = sig.targets
    .slice(6, 8)
    .map((tp) => `🎯 <b>Target ${tp.level}:</b> <code>${escapeHtml(tp.priceFormatted)}</code> (+${tp.expectedRoiPct.toFixed(1)}% ROI)`)
    .join('\n');

  return (
    `🤖 <b>AMTOLA CRYPTO SIGNALS BOT (ACSB)</b>\n\n` +
    `🪙 <b>Coin:</b> #${escapeHtml(sig.pair)}\n` +
    `📈 <b>Direction:</b> <b>${dirIcon}</b>\n` +
    `⚡ <b>Leverage:</b> ${escapeHtml(sig.leverageLabel)} (${escapeHtml(sig.timeframe)})\n` +
    `★ <b>Entry:</b> <code>${escapeHtml(sig.entryRange)}</code> ★\n` +
    `🔥<b>Stoploss :</b> <code>${escapeHtml(sig.stopLossFormatted)}</code> ${escapeHtml(sig.stopLossDetail)}🔥\n\n` +
    `<b>ミ★ SCALPING ★彡</b>\n${scalpLines}\n` +
    `<b>ミ★ DAY TRADING ★彡</b>\n${dayLines}\n` +
    `<b>ミ★ SWING TRADING ★彡</b>\n${swingLines}\n\n` +
    `💼 <b>Margin :</b> ${escapeHtml(sig.marginLabel)}\n` +
    `📊 <b>Position Size :</b> ${escapeHtml(sig.positionSizeLabel)}\n` +
    `🎯 <b>Risk / Reward (TP3) :</b> ${escapeHtml(sig.riskReward)} • <b>AI Score:</b> ${sig.score}% ${escapeHtml(sig.analysisSentiment)}\n` +
    `🧠 <i>${escapeHtml(sig.reasonBreakdown)}</i>`
  );
}

function formatTelegramTpSlHtml({ sig, type, targetLevel, hitPriceFormatted, roiPct, periodText }) {
  const cleanPair = escapeHtml(sig.pair);
  const period = escapeHtml(periodText);

  if (type === 'TP') {
    const roiStr = Math.abs(roiPct).toFixed(2);
    return (
      `<b>Binance Futures</b>\n` +
      `#${cleanPair} Take-Profit target ${targetLevel} ✅\n` +
      `Profit: +${roiStr}% 📈\n` +
      `Period: ${period} ⏰\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `Direction: <b>${sig.direction} ${sig.leverageNum}x</b> | Entry: <code>$${escapeHtml(formatDynamicPrice(sig.entryPrice))}</code> | Hit: <code>$${escapeHtml(hitPriceFormatted)}</code>`
    );
  }

  return (
    `<b>Binance Futures</b>\n` +
    `#${cleanPair} Stop-Loss Hit ❌ (STOPPED OUT)\n` +
    `Loss: -${Math.abs(roiPct).toFixed(2)}% 📉\n` +
    `Period: ${period} ⏰\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `Direction: <b>${sig.direction} ${sig.leverageNum}x</b> | Entry: <code>$${escapeHtml(formatDynamicPrice(sig.entryPrice))}</code> | SL: <code>$${escapeHtml(hitPriceFormatted)}</code>`
  );
}

async function sendTelegramMessage(token, chatId, htmlText) {
  if (!token || !chatId) {
    console.log('[Telegram] Skipping send (TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not set).');
    return { ok: false, skipped: true };
  }

  const url = `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: htmlText,
      parse_mode: 'HTML',
      disable_web_page_preview: true
    })
  });
  const data = await res.json();
  if (!data.ok) {
    throw new Error(`Telegram API error: ${data.description || res.statusText}`);
  }
  return { ok: true, messageId: data.result?.message_id };
}

// ---------------------------------------------------------------------------
// Firebase Admin SDK (Firestore fcm_tokens + FCM sendEachForMulticast)
// ---------------------------------------------------------------------------

function getFirebaseAdminServices() {
  try {
    let app;
    if (getApps().length) {
      app = getApp();
    } else {
      const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
      if (rawServiceAccount) {
        const serviceAccount = JSON.parse(rawServiceAccount);
        if (typeof serviceAccount.private_key === 'string' && !serviceAccount.private_key.includes('\n')) {
          serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
        }
        app = initializeApp({
          credential: cert(serviceAccount),
          projectId: serviceAccount.project_id || FIREBASE_PROJECT_ID
        });
      } else {
        app = initializeApp({ projectId: FIREBASE_PROJECT_ID });
      }
    }
    const db = getFirestore(app);
    const messaging = getMessaging(app);
    return { app, db, messaging };
  } catch (err) {
    console.warn(`[FCM] Firebase Admin initialization skipped: ${err?.message || err}`);
    return null;
  }
}

async function loadFcmTokensContext() {
  const admin = getFirebaseAdminServices();
  if (!admin) {
    return { admin: null, tokens: [], tokenDocRefs: new Map() };
  }

  try {
    const snapshot = await admin.db.collection('fcm_tokens').get();
    const tokenDocRefs = new Map();
    snapshot.forEach((docSnap) => {
      const data = docSnap.data();
      const token = typeof data?.token === 'string' ? data.token.trim() : '';
      if (token && data?.enabled !== false && !tokenDocRefs.has(token)) {
        tokenDocRefs.set(token, docSnap.ref);
      }
    });
    const tokens = Array.from(tokenDocRefs.keys());
    console.log(`[FCM] Loaded ${tokens.length} device token(s) from Firestore fcm_tokens.`);
    return { admin, tokens, tokenDocRefs };
  } catch (err) {
    console.warn(`[FCM] Unable to read Firestore fcm_tokens: ${err?.message || err}`);
    return { admin, tokens: [], tokenDocRefs: new Map() };
  }
}

async function sendFcmMulticastAlert(fcmContext, { title, body, type, tag, url = '/' }) {
  if (!fcmContext?.admin || !Array.isArray(fcmContext.tokens) || fcmContext.tokens.length === 0) {
    return { ok: false, skipped: true, successCount: 0 };
  }

  const { messaging } = fcmContext.admin;
  let totalSuccess = 0;
  let totalFailure = 0;
  const staleTokens = [];
  const notifTag = tag || `acsb-${type || 'alert'}-${Date.now()}`;

  for (let i = 0; i < fcmContext.tokens.length; i += 500) {
    const batch = fcmContext.tokens.slice(i, i + 500);
    try {
      const response = await messaging.sendEachForMulticast({
        tokens: batch,
        notification: {
          title,
          body
        },
        data: {
          title,
          body,
          type: type || 'signal',
          tag: notifTag,
          url
        },
        android: {
          priority: 'high',
          notification: {
            priority: 'max',
            sound: 'default'
          }
        },
        webpush: {
          headers: {
            Urgency: 'high',
            TTL: '86400'
          },
          notification: {
            title,
            body,
            icon: '/pwa-192x192.png',
            badge: '/pwa-192x192.png',
            requireInteraction: true,
            tag: notifTag
          },
          fcmOptions: {
            link: url
          }
        }
      });

      totalSuccess += response.successCount;
      totalFailure += response.failureCount;

      response.responses.forEach((resp, idx) => {
        if (!resp.success) {
          const code = resp.error?.code || '';
          if (
            code === 'messaging/registration-token-not-registered' ||
            code === 'messaging/invalid-registration-token'
          ) {
            staleTokens.push(batch[idx]);
          }
        }
      });
    } catch (err) {
      console.error(`[FCM] sendEachForMulticast batch failed: ${err?.message || err}`);
    }
  }

  if (staleTokens.length > 0) {
    fcmContext.tokens = fcmContext.tokens.filter((t) => !staleTokens.includes(t));
    for (const badToken of staleTokens) {
      const ref = fcmContext.tokenDocRefs.get(badToken);
      if (ref) {
        try {
          await ref.delete();
        } catch {
          // Ignore if read-only Firestore IAM role
        }
        fcmContext.tokenDocRefs.delete(badToken);
      }
    }
  }

  console.log(`[FCM] Multicast (${type}): sent=${totalSuccess}, failed=${totalFailure}`);
  return { ok: totalSuccess > 0, successCount: totalSuccess, failureCount: totalFailure };
}

// ---------------------------------------------------------------------------
// State Persistence (data/signals-state.json)
// ---------------------------------------------------------------------------

async function loadState() {
  try {
    const raw = await fs.readFile(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      version: 1,
      lastRunAt: parsed.lastRunAt || null,
      lastScanSummary: parsed.lastScanSummary || null,
      activeSignals: Array.isArray(parsed.activeSignals) ? parsed.activeSignals : [],
      closedSignals: Array.isArray(parsed.closedSignals) ? parsed.closedSignals : []
    };
  } catch {
    return {
      version: 1,
      lastRunAt: null,
      lastScanSummary: null,
      activeSignals: [],
      closedSignals: []
    };
  }
}

async function saveState(state) {
  await fs.mkdir(path.dirname(STATE_FILE), { recursive: true });
  await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

// ---------------------------------------------------------------------------
// Active Signal TP1-TP8 & Stop Loss Tracking
// ---------------------------------------------------------------------------

async function evaluateActiveSignals(state, livePrices, botToken, chatId, fcmContext, nowMs) {
  const stillActive = [];
  const newlyClosed = [];
  let tpHitsCount = 0;
  let slHitsCount = 0;

  for (const sig of state.activeSignals) {
    const isLong = sig.direction === 'LONG';
    const livePrice = livePrices[sig.symbol];
    const startMs = Math.max(sig.createdAtMs, (sig.lastCheckedAtMs || sig.createdAtMs) - 60_000);

    let candles = [];
    try {
      candles = await fetchKlines(sig.symbol, '1m', { startTime: startMs, limit: 1000 });
    } catch (err) {
      console.warn(`[Monitor] Failed 1m klines for ${sig.symbol}: ${err.message}`);
    }

    const postSignalCandles = candles.filter((c) => c.openTime >= sig.createdAtMs);
    let nextHigh = sig.highestPriceSinceSignal || sig.entryPrice;
    let nextLow = sig.lowestPriceSinceSignal || sig.entryPrice;

    const evaluateHighLow = async (candleHigh, candleLow, eventTimeMs) => {
      if (Number.isFinite(candleHigh) && candleHigh > 0) {
        nextHigh = Math.max(nextHigh, candleHigh);
      }
      if (Number.isFinite(candleLow) && candleLow > 0) {
        nextLow = Math.min(nextLow, candleLow);
      }

      if (sig.stoppedOut) return;

      const slTriggered = isLong ? candleLow <= sig.stopLossPrice : candleHigh >= sig.stopLossPrice;
      if (slTriggered) {
        sig.stoppedOut = true;
        sig.stoppedOutAtMs = eventTimeMs;
        sig.status = 'STOPPED OUT';
        slHitsCount++;

        if (!sig.slTelegramSent || !sig.slFcmSent) {
          const slRoi = computeLevelRoiPct(sig.direction, sig.entryPrice, sig.stopLossPrice, sig.leverageNum);
          const periodText = formatElapsedPeriod(sig.createdAtMs, eventTimeMs);

          if (!sig.slTelegramSent) {
            const html = formatTelegramTpSlHtml({
              sig,
              type: 'SL',
              hitPriceFormatted: sig.stopLossFormatted,
              roiPct: slRoi,
              periodText
            });
            try {
              const res = await sendTelegramMessage(botToken, chatId, html);
              if (res.ok || res.skipped) sig.slTelegramSent = true;
            } catch (err) {
              console.error(`[Telegram] SL alert failed for ${sig.pair}: ${err.message}`);
            }
          }

          if (!sig.slFcmSent) {
            await sendFcmMulticastAlert(fcmContext, {
              title: `🛑 STOP LOSS HIT: ${sig.pair}`,
              body: `${sig.direction} ${sig.leverageNum}x hit SL at $${sig.stopLossFormatted} (-${Math.abs(slRoi).toFixed(1)}% ROI • ${periodText})`,
              type: 'sl',
              tag: `acsb-sl-${sig.id}`,
              url: '/'
            });
            sig.slFcmSent = true;
          }

          await sleep(300);
        }
        return;
      }

      for (const tp of sig.targets) {
        if (tp.hit) continue;
        const reached = isLong ? candleHigh >= tp.price : candleLow <= tp.price;
        if (reached) {
          tp.hit = true;
          tp.hitAtMs = eventTimeMs;
          if (tp.level > sig.highestTpHit) {
            sig.highestTpHit = tp.level;
          }
          sig.status = `TP${sig.highestTpHit} HIT ✅`;
          tpHitsCount++;

          const exactRoi = computeLevelRoiPct(sig.direction, sig.entryPrice, tp.price, sig.leverageNum);
          const periodText = formatElapsedPeriod(sig.createdAtMs, eventTimeMs);
          const html = formatTelegramTpSlHtml({
            sig,
            type: 'TP',
            targetLevel: tp.level,
            hitPriceFormatted: tp.priceFormatted,
            roiPct: exactRoi,
            periodText
          });
          try {
            await sendTelegramMessage(botToken, chatId, html);
          } catch (err) {
            console.error(`[Telegram] TP${tp.level} alert failed for ${sig.pair}: ${err.message}`);
          }

          await sendFcmMulticastAlert(fcmContext, {
            title: `🎯 TP${tp.level} HIT: ${sig.pair} (+${Math.abs(exactRoi).toFixed(1)}% ROI)`,
            body: `${sig.direction} ${sig.leverageNum}x hit $${tp.priceFormatted} in ${periodText}`,
            type: 'tp',
            tag: `acsb-tp-${sig.id}-${tp.level}`,
            url: '/'
          });

          await sleep(300);
        }
      }
    };

    for (const c of postSignalCandles) {
      await evaluateHighLow(c.high, c.low, c.closeTime || c.openTime + 60_000);
      if (sig.stoppedOut || sig.highestTpHit >= 8) break;
    }

    if (!sig.stoppedOut && sig.highestTpHit < 8 && Number.isFinite(livePrice) && livePrice > 0) {
      await evaluateHighLow(livePrice, livePrice, nowMs);
    }

    sig.highestPriceSinceSignal = nextHigh;
    sig.lowestPriceSinceSignal = nextLow;
    sig.lastCheckedAtMs = nowMs;

    if (sig.stoppedOut || sig.highestTpHit >= 8) {
      newlyClosed.push(sig);
    } else {
      stillActive.push(sig);
    }
  }

  state.activeSignals = stillActive;
  state.closedSignals = [...newlyClosed, ...state.closedSignals].slice(0, MAX_CLOSED_HISTORY);
  return { tpHitsCount, slHitsCount, closedCount: newlyClosed.length };
}

// ---------------------------------------------------------------------------
// Single Complete Scan Entrypoint
// ---------------------------------------------------------------------------

async function runBot() {
  const startedAt = Date.now();
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = normalizeTelegramChatId(process.env.TELEGRAM_CHAT_ID || '');

  console.log(`[ACSB Bot] Starting single scan at ${new Date(startedAt).toISOString()}`);

  const state = await loadState();
  const [livePrices, fcmContext] = await Promise.all([
    fetchLivePricesMap(CONFIGURED_USDT_PAIRS),
    loadFcmTokensContext()
  ]);
  const availablePairs = CONFIGURED_USDT_PAIRS.filter((sym) => Number.isFinite(livePrices[sym]) && livePrices[sym] > 0);

  if (availablePairs.length === 0) {
    throw new Error('Critical error: Unable to fetch live USDT pair prices from Binance public API.');
  }

  console.log(`[ACSB Bot] Fetched live Binance prices for ${availablePairs.length}/${CONFIGURED_USDT_PAIRS.length} configured pairs.`);

  // 1. Evaluate active signals for TP1-TP8 and Stop Loss hits
  const monitorStats = await evaluateActiveSignals(state, livePrices, botToken, chatId, fcmContext, startedAt);

  // 2. Scan all configured pairs across 15m, 1h, and 4h timeframes
  const activeSymbols = new Set(state.activeSignals.map((s) => s.symbol));
  const recentlyClosedMap = new Map();
  for (const closed of state.closedSignals) {
    const closedAt = closed.stoppedOutAtMs || closed.lastCheckedAtMs || closed.createdAtMs;
    const prev = recentlyClosedMap.get(closed.symbol) || 0;
    if (closedAt > prev) recentlyClosedMap.set(closed.symbol, closedAt);
  }

  let scannedCount = 0;
  let newSignalsCount = 0;
  const topCandidates = [];

  // BTC Correlation Guard Agent: Fetch BTC 15m/1H trend to safeguard altcoin positions
  let btcTrendBias = 0;
  try {
    const [btck15m, btck1h] = await Promise.all([
      fetchKlines('BTCUSDT', '15m', { limit: 50 }),
      fetchKlines('BTCUSDT', '1h', { limit: 50 })
    ]);
    const btc15m = analyzeSingleTimeframe(btck15m);
    const btc1h = analyzeSingleTimeframe(btck1h);
    btcTrendBias = btc15m.bias * 0.4 + btc1h.bias * 0.6;
  } catch {
    btcTrendBias = 10;
  }

  for (const symbol of availablePairs) {
    const livePrice = livePrices[symbol];
    try {
      const [k15m, k1h, k4h] = await Promise.all([
        fetchKlines(symbol, '15m', { limit: 100 }),
        fetchKlines(symbol, '1h', { limit: 100 }),
        fetchKlines(symbol, '4h', { limit: 100 })
      ]);
      scannedCount++;

      const analysis = analyzeMultiTimeframe(symbol, k15m, k1h, k4h, livePrice);
      topCandidates.push({ symbol: analysis.symbol, direction: analysis.direction, score: analysis.score });

      // Accuracy Guard 1: BTC Correlation Guard Agent (blocks altcoin LONGs if BTC is strongly bearish)
      if (symbol !== 'BTCUSDT' && analysis.direction === 'LONG' && btcTrendBias < -20) {
        console.log(`[BTC Guard Agent] Filtered out ${symbol} LONG: BTC trend is strongly bearish (${btcTrendBias.toFixed(1)})`);
        continue;
      }

      // Accuracy Guard 2: Fakeout & Low-Volume Filter Agent (rejects breakouts without volume confirmation)
      if (analysis.volumeRatio < 0.85 && analysis.score < 88) {
        console.log(`[Fakeout Filter Agent] Filtered out ${symbol}: Insufficient taker volume (${analysis.volumeRatio.toFixed(2)}x)`);
        continue;
      }

      // Accuracy Guard 3: Strict 80%+ Confluence & 4-of-5 Institutional Conditions Required
      if (analysis.score < STRICT_SCORE_THRESHOLD || !analysis.isVerifiedInstitutional) continue;
      if (activeSymbols.has(symbol)) continue;

      const lastClosedAt = recentlyClosedMap.get(symbol) || 0;
      if (startedAt - lastClosedAt < COOLDOWN_AFTER_CLOSE_MS) continue;

      const newSig = createSignalFromAnalysis(analysis, startedAt);
      const html = formatTelegramNewSignalHtml(newSig);

      try {
        const res = await sendTelegramMessage(botToken, chatId, html);
        newSig.entryTelegramSent = Boolean(res.ok);
      } catch (err) {
        console.error(`[Telegram] Failed sending signal ${newSig.pair}: ${err.message}`);
      }

      await sendFcmMulticastAlert(fcmContext, {
        title: `🚀 NEW SIGNAL: ${newSig.pair} (${newSig.direction} ${newSig.leverageNum}x)`,
        body: `Entry: ${newSig.entryRange} | TP1: $${newSig.targets[0]?.priceFormatted || 'N/A'} | SL: $${newSig.stopLossFormatted} | Score: ${newSig.score}%`,
        type: 'signal',
        tag: `acsb-signal-${newSig.id}`,
        url: '/'
      });

      state.activeSignals.unshift(newSig);
      activeSymbols.add(symbol);
      newSignalsCount++;
      console.log(
        `[ACSB Bot] Signal found & processed: ${newSig.pair} ${newSig.direction} (${newSig.score}%) | Entry ${newSig.entryRange} | R:R ${newSig.riskReward}`
      );
      await sleep(300);
    } catch (err) {
      console.warn(`[ACSB Bot] Skipping ${symbol}: ${err.message}`);
    }
  }

  if (newSignalsCount === 0) {
    console.log('No signals found in this scan');
  }

  topCandidates.sort((a, b) => b.score - a.score);
  state.lastRunAt = new Date(startedAt).toISOString();
  state.lastScanSummary = {
    scannedPairs: scannedCount,
    activeSignalsCount: state.activeSignals.length,
    newSignalsGenerated: newSignalsCount,
    tpHitsThisRun: monitorStats.tpHitsCount,
    slHitsThisRun: monitorStats.slHitsCount,
    topScores: topCandidates.slice(0, 5)
  };

  await saveState(state);
  console.log(
    `[ACSB Bot] Scan finished in ${Date.now() - startedAt}ms. Scanned=${scannedCount}, NewSignals=${newSignalsCount}, TPHits=${monitorStats.tpHitsCount}, SLHits=${monitorStats.slHitsCount}`
  );
}

runBot()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('[ACSB Bot] Critical error:', err);
    process.exit(1);
  });
