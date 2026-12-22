import {
  supabase,
  isSupabaseConfigured,
  TABLE_SIGNALS_HISTORY,
  TABLE_TRADES_PORTFOLIO,
  type SignalsHistoryRow,
  type SummaryBucket
} from '../lib/supabase';
import { getDhakaDateKey } from '../utils/tradeOutcome';

export type AIBotDateFilter = 'ALL' | 'TODAY' | 'YESTERDAY' | 'LAST_7_DAYS';
export type AIBotIntentType = 'ALL_SL_AUDIT' | 'PAIR_POSTMORTEM' | 'INDICATOR_BLAME';

export interface ParsedAIBotQuery {
  rawQuery: string;
  intent: AIBotIntentType;
  symbol: string | null; // e.g., "TRXUSDT"
  pairLabel: string | null; // e.g., "TRX/USDT"
  dateFilter: AIBotDateFilter;
  indicatorFilter: string | null; // e.g., "tr_supertrend"
  indicatorLabel: string | null; // e.g., "Supertrend"
}

export interface CulpritLeaderboardItem {
  id: string;
  name: string;
  wrongCalls: number;
  totalTradesChecked: number;
  ratePct: number;
  samplePairs: string[];
  avgConfidence: number;
}

export interface AuditRow {
  rowKey: string;
  tradeId: string;
  indicatorId: string;
  indicatorName: string;
  pair: string; // e.g., "ALLO/USDT"
  symbol: string; // e.g., "ALLOUSDT"
  timeframe: string;
  dateKey: string;
  createdAt: string;
  decisionText: string; // "তার Decision (S/L)"
  actualOutcomeText: string; // "কিন্তু হয়েছে (S/L)"
  reasonGiven: string; // "সে এই জন্য দিয়েছিল"
  whatReallyHappened: string; // "কিন্তু আসলে এটা হয়েছে"
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  slPrice: number;
  roiPct: number;
  maePct: number;
  mfePct: number;
  leverage: number;
  confidence: number;
  isWrongCall: boolean;
}

export interface AIBotAuditReport {
  id: string;
  generatedAtIso: string;
  queryLabel: string;
  intent: AIBotIntentType;
  dateFilter: AIBotDateFilter;
  pairFilter: string | null;
  indicatorFilter: string | null;
  totalDbTradesScanned: number;
  totalSlLossTrades: number;
  totalLocked10Excluded: number;
  usingFallbackTable: boolean;
  leaderboard: CulpritLeaderboardItem[];
  rows: AuditRow[];
  summaryHeadline: string;
  emptyMessage: string | null;
  knownSymbols: string[];
  tradeBreakdown: Array<{
    id: string;
    pair: string;
    direction: 'LONG' | 'SHORT';
    timeframe: string;
    dateKey: string;
    entryPrice: number;
    slPrice: number;
    roiPct: number;
    maePct: number;
    mfePct: number;
    leverage: number;
    wrongIndicatorCount: number;
    hasSnapshot: boolean;
    reasonSummary: string;
  }>;
}

export const SUPER_TEN_META: Record<string, { label: string; aliases: string[] }> = {
  tr_supertrend: { label: 'Supertrend', aliases: ['supertrend', 'super trend', 'st', 'সুপারট্রেন্ড', 'সুপার ট্রেন্ড'] },
  tr_adx: { label: 'ADX / DMI', aliases: ['adx', 'dmi', 'di', 'এডিএক্স'] },
  osc_rsi_14: { label: 'RSI (14)', aliases: ['rsi', 'আরএসআই'] },
  osc_ttm_squeeze: { label: 'TTM Squeeze', aliases: ['ttm', 'squeeze', 'ttm squeeze', 'স্কুইজ'] },
  of_cvd: { label: 'CVD Orderflow', aliases: ['cvd', 'orderflow', 'delta', 'সিভিডি'] },
  of_session_vwap: { label: 'Session VWAP', aliases: ['vwap', 'ভিওয়াপ', 'ভিওয়াপ'] },
  smc_fvg: { label: 'SMC FVG', aliases: ['fvg', 'fair value', 'smc', 'এফভিজি'] },
  smc_mtf_align: { label: 'MTF Alignment', aliases: ['mtf', 'htf', 'alignment', 'multi timeframe', 'এমটিএফ'] },
  ml_obi_dom: { label: 'OBI / DOM', aliases: ['obi', 'dom', 'orderbook', 'spread', 'ওবিআই'] },
  ml_btc_dump_guard: { label: 'BTC Dump Guard', aliases: ['btc guard', 'dump guard', 'btc dump', 'বিটিসি গার্ড'] },
  legacy_ema_ribbon: { label: 'EMA Ribbon', aliases: ['ema', 'ribbon', 'ema ribbon', 'ইএমএ'] },
  legacy_macd: { label: 'MACD', aliases: ['macd', 'ম্যাকডি'] }
};

// Bangla transliteration & shorthand -> Binance Futures base ticker
const BANGLA_AND_ALIAS_COINS: Record<string, string> = {
  'টিআরএক্স': 'TRX',
  'ট্রন': 'TRX',
  'বিটিসি': 'BTC',
  'বিটকয়েন': 'BTC',
  'বিটকয়েন': 'BTC',
  'ইথ': 'ETH',
  'ইথেরিয়াম': 'ETH',
  'ইথেরিয়াম': 'ETH',
  'সোল': 'SOL',
  'সোলানা': 'SOL',
  'বিএনবি': 'BNB',
  'এক্সআরপি': 'XRP',
  'ডোজ': 'DOGE',
  'ডোজকয়েন': 'DOGE',
  'এডিএ': 'ADA',
  'কার্ডানো': 'ADA',
  'এভ্যাক্স': 'AVAX',
  'লিংক': 'LINK',
  'ইউনি': 'UNI',
  'পাম্প': 'PUMP',
  'সুই': 'SUI',
  'ডট': 'DOT',
  'নিয়ার': 'NEAR',
  'নিয়ার': 'NEAR',
  'এপট': 'APT',
  'এআরবি': 'ARB',
  'ওপি': 'OP',
  'পেপে': 'PEPE',
  'শিবা': 'SHIB',
  'এলটিসি': 'LTC',
  'ডব্লিউএলডি': 'WLD',
  'অ্যালো': 'ALLO',
  'এলো': 'ALLO',
  'লিট': 'LIT',
  'ফিল': 'FIL',
  'টোন': 'TON',
  'ট্রাম্প': 'TRUMP',
  'জুপ': 'JUP',
  'রেন্ডার': 'RENDER',
  'পাইভার্স': 'PIEVERSE'
};

// Words that must never be mistaken for coin tickers (Banglish / English / Trading terms)
const STOP_WORDS = new Set([
  // Common Banglish / Bengali romanized stopwords
  'TE', 'ER', 'TA', 'TI', 'KI', 'NA', 'SE', 'OI', 'EI', 'BA', 'AR', 'KE', 'KO', 'JA', 'JE', 'TO',
  'NO', 'SO', 'BY', 'AS', 'OR', 'AN', 'AM', 'BE', 'DO', 'GO', 'ME', 'MY', 'WE', 'UP', 'US', 'IN',
  'IS', 'IT', 'ON', 'OF', 'AT', 'IF', 'HI', 'OK', 'NO', 'VS',
  'SOB', 'SHOB', 'KON', 'KOTO', 'BAR', 'VUL', 'BHUL', 'BESHI', 'KOM', 'KENO', 'KENO', 'KORE',
  'KORLO', 'KORCHE', 'KORSE', 'KORECHE', 'KORESILO', 'DICHE', 'DISE', 'DIBE', 'DILO', 'DILEN',
  'DIYECHILO', 'DIYESILO', 'DIYECHE', 'DIYEC', 'DAO', 'DAW', 'DEKHAO', 'DEKHA', 'DEKHUN',
  'HOY', 'HOICHE', 'HOYECHE', 'HOYESE', 'HOLO', 'HOYE', 'CHILO', 'SILO', 'ACHE', 'ASE', 'NEI', 'NAI',
  'GULO', 'GULA', 'GULI', 'AJ', 'AJKE', 'AJKER', 'GOTO', 'GOTOKAL', 'KAL', 'KALKER', 'DIN', 'DINER',
  'SOPTAHO', 'MAS', 'MASH', 'SOMOY', 'SHOMOY', 'AMAKE', 'AMAR', 'AMI', 'TUMI', 'APNI', 'TAR', 'TADER',
  'ETA', 'OTA', 'EITA', 'OITA', 'EKTA', 'KISU', 'KICHU', 'KHUB', 'AR', 'EBONG', 'KINTU', 'JODI', 'TOBE',
  'JONNO', 'JONYO', 'THEKE', 'SATH', 'SATHE', 'MODDHE', 'UPOR', 'NICHE', 'AGE', 'PORE', 'EKHON', 'KOBE',
  'BOL', 'BOLO', 'BOLUN', 'JOTO', 'MOTO', 'KOTHAY', 'KEVABE', 'KIVABE',
  // Common English & crypto-audit stopwords
  'ALL', 'SL', 'TP', 'ROI', 'LOSS', 'LOST', 'HIT', 'STOP', 'REPORT', 'AUDIT', 'SHOW', 'THE', 'AND',
  'FOR', 'WITH', 'FROM', 'TODAY', 'YESTERDAY', 'LAST', 'DAY', 'DAYS', 'TIME', 'TOP', 'WRONG', 'BAD',
  'BEST', 'WORST', 'WHICH', 'INDICATOR', 'INDICATORS', 'CALL', 'CALLS', 'TRADE', 'TRADES', 'SIGNAL',
  'SIGNALS', 'WHY', 'DID', 'ANALYSIS', 'INFO', 'INFORMATION', 'DATA', 'GIVE', 'FIND', 'CHECK', 'ABOUT',
  'EXPLAIN', 'DETAIL', 'DETAILS', 'POSTMORTEM', 'SUMMARY', 'PLEASE', 'PLS', 'HOW', 'MANY', 'MUCH',
  'WHAT', 'WHEN', 'WHERE', 'WHO', 'LIST', 'EVERY', 'FULL', 'USDT', 'USD', 'LONG', 'SHORT', 'BUY',
  'SELL', 'PENDING', 'ACTIVE', 'WIN', 'WINS', 'WON', 'WEEK', 'MONTH', 'YEAR', 'TOTAL', 'ONLY', 'NOT',
  'WAS', 'WERE', 'HAS', 'HAVE', 'HAD', 'THIS', 'THAT', 'THESE', 'THOSE', 'CAN', 'WILL', 'YOUR', 'OUR',
  'OUT', 'GET', 'GOT', 'NOW', 'NEW', 'OLD', 'ANY', 'ONE', 'TWO', 'MAX', 'MIN', 'AVG', 'PCT', 'PER',
  // Indicator tokens
  'SUPER', 'TEN', 'SUPERTREND', 'ADX', 'DMI', 'RSI', 'TTM', 'SQUEEZE', 'CVD', 'VWAP', 'FVG', 'SMC',
  'MTF', 'HTF', 'OBI', 'DOM', 'EMA', 'MACD', 'BTCGUARD', 'DUMPGUARD'
]);

function formatPriceCompact(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  if (val >= 1000) return val.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (val >= 1) return val.toFixed(4).replace(/\.?0+$/, '');
  if (val >= 0.01) return val.toFixed(5).replace(/\.?0+$/, '');
  return val.toFixed(8).replace(/\.?0+$/, '');
}

function formatCompactNumber(val: number): string {
  if (!Number.isFinite(val)) return '0';
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return val.toFixed(2);
}

export function formatPairFromSymbol(symbol: string): string {
  const clean = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'UNKNOWN/USDT';
  if (clean.endsWith('USDT')) return `${clean.slice(0, -4)}/USDT`;
  if (clean.endsWith('USD')) return `${clean.slice(0, -3)}/USDT`;
  return `${clean}/USDT`;
}

export function getDateFilterKeys(filter: AIBotDateFilter): { label: string; keys: Set<string> | null; bnLabel: string } {
  const nowMs = Date.now();
  const DAY_MS = 24 * 60 * 60 * 1000;
  if (filter === 'TODAY') {
    const k = getDhakaDateKey(nowMs);
    return { label: `Today (${k})`, bnLabel: `আজকে (${k})`, keys: new Set([k]) };
  }
  if (filter === 'YESTERDAY') {
    const k = getDhakaDateKey(nowMs - DAY_MS);
    return { label: `Yesterday (${k})`, bnLabel: `গতকাল (${k})`, keys: new Set([k]) };
  }
  if (filter === 'LAST_7_DAYS') {
    const set = new Set<string>();
    for (let i = 0; i < 7; i++) {
      set.add(getDhakaDateKey(nowMs - i * DAY_MS));
    }
    return { label: 'Last 7 Days', bnLabel: 'গত ৭ দিন', keys: set };
  }
  return { label: 'All Time', bnLabel: 'সব সময় (All Time)', keys: null };
}

/**
 * Lightweight 100% free multilingual parser (Bangla / Banglish / English)
 * — zero Gemini API calls, zero live network calls.
 */
export function parseMultilingualQuery(
  rawQuery: string,
  fallbackDateFilter: AIBotDateFilter = 'ALL',
  knownSymbols?: Iterable<string>
): ParsedAIBotQuery {
  const q = String(rawQuery || '').trim();
  const lower = q.toLowerCase();

  // Build normalized lookup sets of real symbols saved in Supabase signals_history
  const knownBaseSet = new Set<string>();
  if (knownSymbols) {
    for (const rawSym of knownSymbols) {
      const clean = String(rawSym || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!clean) continue;
      if (clean.endsWith('USDT') && clean.length > 4) {
        knownBaseSet.add(clean.slice(0, -4));
      } else if (clean.endsWith('USD') && clean.length > 3) {
        knownBaseSet.add(clean.slice(0, -3));
      } else {
        knownBaseSet.add(clean);
      }
    }
  }

  // 1. Date filter detection (Asia/Dhaka)
  let dateFilter: AIBotDateFilter = fallbackDateFilter;
  if (/(গত\s*৭\s*দিন|গত\s*সাত\s*দিন|last\s*7\s*days?|7\s*days?|7\s*din|past\s*7|this\s*week|soptaho|সপ্তাহ)/i.test(lower)) {
    dateFilter = 'LAST_7_DAYS';
  } else if (/(গতকাল|goto\s*kal|gotokal|yesterday|kalker|কালকের|কাল)/i.test(lower)) {
    dateFilter = 'YESTERDAY';
  } else if (/(আজকের|আজকে|আজ|ajker|ajke|\baj\b|\btoday\b)/i.test(lower)) {
    dateFilter = 'TODAY';
  } else if (/(সব\s*সময়|all\s*time|\bsob\s*sl\b|\bshob\s*sl\b|\ball\b|\bsob\b|\bshob\b)/i.test(lower)) {
    // Only force ALL if user explicitly asked for all-time / overall, not "ajke sob sl"
    if (!/(আজকের|আজকে|আজ|ajker|ajke|\btoday\b|গতকাল|yesterday|7\s*day|7\s*din)/i.test(lower)) {
      if (/(all\s*time|সব\s*সময়|shob\s*somoy|sob\s*somoy)/i.test(lower)) {
        dateFilter = 'ALL';
      }
    }
  }

  // 2. Indicator detection
  let indicatorFilter: string | null = null;
  let indicatorLabel: string | null = null;
  for (const [indId, meta] of Object.entries(SUPER_TEN_META)) {
    for (const alias of meta.aliases) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const isAscii = /^[a-z0-9\s]+$/i.test(alias);
      const regex = isAscii ? new RegExp(`\\b${escaped}\\b`, 'i') : new RegExp(escaped, 'i');
      if (regex.test(lower)) {
        indicatorFilter = indId;
        indicatorLabel = meta.label;
        break;
      }
    }
    if (indicatorFilter) break;
  }

  // 3. Pair / coin detection — strictly constrained to prevent false matches like "te" -> TE/USDT:
  //    (a) Explicit Bangla coin name alias (e.g., "টিআরএক্স" -> TRX)
  //    (b) Explicit quote suffix (/USDT, USDT, /USD)
  //    (c) Exact case-insensitive match against loaded Supabase signals_history symbols (excluding stopwords)
  let detectedBase: string | null = null;
  for (const [bnWord, ticker] of Object.entries(BANGLA_AND_ALIAS_COINS)) {
    if (q.includes(bnWord)) {
      detectedBase = ticker;
      break;
    }
  }

  if (!detectedBase) {
    // Explicit pair ONLY when it literally includes /USDT, USDT, or /USD (e.g., "TRX/USDT", "trxusdt", "BTC/USD")
    const pairMatch = lower.match(/\b([a-z0-9]{2,12})(?:\/usdt|usdt|\/usd)\b/i);
    if (pairMatch?.[1]) {
      const candidate = pairMatch[1].toUpperCase();
      if (!STOP_WORDS.has(candidate) && !/^\d+$/.test(candidate)) {
        detectedBase = candidate;
      }
    }
  }

  if (!detectedBase && knownBaseSet.size > 0) {
    // Standalone token ONLY if it EXACTLY matches an actual saved symbol in Supabase signals_history
    const tokens = q.split(/[\s,?;:!?'"()]+/).filter(Boolean);
    for (const tok of tokens) {
      const upper = tok.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!upper || upper.length < 2 || upper.length > 12) continue;
      if (STOP_WORDS.has(upper)) continue;
      if (/^\d+$/.test(upper)) continue;
      const baseCandidate = upper.endsWith('USDT') && upper.length > 4 ? upper.slice(0, -4) : upper;
      if (STOP_WORDS.has(baseCandidate)) continue;
      if (knownBaseSet.has(baseCandidate)) {
        detectedBase = baseCandidate;
        break;
      }
    }
  }

  const symbol = detectedBase ? `${detectedBase}USDT` : null;
  const pairLabel = detectedBase ? `${detectedBase}/USDT` : null;

  // 4. Intent detection
  let intent: AIBotIntentType = 'ALL_SL_AUDIT';
  const asksBlame = /(kon\s*indicator|which\s*indicator|top\s*wrong|wrong\s*indicator|culprit|blame|beshi\s*vul|beshi\s*bhul|koto\s*bar\s*vul|vul\s*info|vul\s*information|diyechilo|diyesilo|কোন\s*ইন্ডিকেটর|বেশি\s*ভুল|ভুল\s*ইন্ডিকেটর|ভুল\s*তথ্য|ভুল\s*দিয়েছে|ভুল\s*দিছে|কত\s*বার\s*ভুল)/i.test(lower);
  const asksPair = Boolean(symbol && /(keno|analysis|postmortem|post-mortem|why|detail|কেন|অ্যানালাইসিস|বিশ্লেষণ|রিপোর্ট|sl|loss|হিট)/i.test(lower));

  if (asksBlame || (indicatorFilter && !symbol)) {
    intent = 'INDICATOR_BLAME';
  } else if (symbol && (asksPair || !/(sob\s*sl|all\s*sl|joto\s*gulo)/i.test(lower))) {
    intent = 'PAIR_POSTMORTEM';
  } else {
    intent = 'ALL_SL_AUDIT';
  }

  return {
    rawQuery: q,
    intent,
    symbol,
    pairLabel,
    dateFilter,
    indicatorFilter,
    indicatorLabel
  };
}

interface NormalizedDbTrade {
  id: string;
  symbol: string;
  pair: string;
  timeframe: string;
  direction: 'LONG' | 'SHORT';
  status: string;
  dateKey: string;
  createdAt: string;
  entryPrice: number;
  slPrice: number;
  leverage: number;
  roiPct: number;
  maePct: number;
  mfePct: number;
  hit10PctRoi: boolean;
  slHitBefore10: boolean;
  summaryBucket: SummaryBucket | '';
  rawData: Record<string, any>;
  superTenSnapshot: Record<string, any> | null;
  reasonBreakdown: string;
}

function extractSuperTenSnapshot(raw: Record<string, any>): Record<string, any> | null {
  const candidates = [
    raw.super_ten_indicators,
    raw.indicators_snapshot,
    raw.superTen?.indicators,
    raw.indicatorsSnapshot
  ];
  for (const c of candidates) {
    if (c && typeof c === 'object' && !Array.isArray(c) && Object.keys(c).length > 0) {
      return c as Record<string, any>;
    }
  }
  return null;
}

function normalizeRow(row: Record<string, any>, fallbackSnapshot?: Record<string, any> | null): NormalizedDbTrade | null {
  const id = String(row.id || '').trim();
  const symbol = String(row.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!id || !symbol) return null;

  const raw = row.raw_data && typeof row.raw_data === 'object' ? (row.raw_data as Record<string, any>) : {};
  const dirRaw = String(row.direction || raw.direction || 'LONG').toUpperCase();
  const direction: 'LONG' | 'SHORT' = dirRaw === 'SHORT' || dirRaw === 'SELL' ? 'SHORT' : 'LONG';

  const status = String(row.status || raw.status || '').toUpperCase().trim();
  const dateKey = String(row.date_key || raw.date_key || '').trim() || getDhakaDateKey(Date.parse(String(row.created_at || '')) || Date.now());
  const entryPrice = Number(row.entry_price ?? raw.entryPrice ?? 0) || 0;
  const slPrice = Number(row.sl_price ?? raw.stopLossPrice ?? 0) || 0;
  const leverage = Math.max(1, Number(row.leverage ?? raw.leverageNum ?? 10) || 10);
  const roiPct = Number(row.roi_pct ?? raw.closedRoiPct ?? raw.stoppedOutRoiPct ?? 0) || 0;
  const maePct = Number(row.mae_pct ?? raw.mae_pct ?? 0) || 0;
  const mfePct = Number(row.mfe_pct ?? raw.mfe_pct ?? 0) || 0;

  // Locked 10%+ ROI milestone check (must NEVER classify a locked win as SL Loss!)
  const highestTpHit = Number(raw.highestTpHit ?? 0) || 0;
  const lockedStatus = String(raw.lockedStatus || raw.locked_status || '').toUpperCase();
  const summaryBucketRaw = String(row.summary_bucket || raw.summary_bucket || '').toUpperCase();
  const hit10PctRoi = Boolean(
    row.hit_10_pct_roi === true ||
      raw.hit_10_pct_roi === true ||
      raw.is_ten_percent_win === true ||
      summaryBucketRaw === 'ROI_10_PLUS' ||
      lockedStatus === 'WIN_10_ROI' ||
      highestTpHit >= 1 ||
      raw.tp1_hit === true ||
      mfePct >= 10
  );

  const rawSlHit = Boolean(
    row.sl_hit_before_10 === true ||
      raw.sl_hit_before_10 === true ||
      summaryBucketRaw === 'LOSS' ||
      status === 'SL HIT' ||
      status === 'STOPPED OUT' ||
      raw.sl_hit === true ||
      raw.stoppedOut === true
  );

  const slHitBefore10 = !hit10PctRoi && rawSlHit;
  const summaryBucket: SummaryBucket | '' = hit10PctRoi
    ? 'ROI_10_PLUS'
    : slHitBefore10
    ? 'LOSS'
    : summaryBucketRaw === 'PENDING'
    ? 'PENDING'
    : '';

  const superTenSnapshot = extractSuperTenSnapshot(raw) || fallbackSnapshot || null;
  const reasonBreakdown = String(raw.reasonBreakdown || raw.reason_breakdown || '').trim();

  return {
    id,
    symbol: symbol.endsWith('USDT') ? symbol : `${symbol}USDT`,
    pair: formatPairFromSymbol(symbol),
    timeframe: String(row.timeframe || raw.timeframe || '15m'),
    direction,
    status,
    dateKey,
    createdAt: String(row.created_at || raw.created_at || ''),
    entryPrice,
    slPrice,
    leverage,
    roiPct,
    maePct,
    mfePct,
    hit10PctRoi,
    slHitBefore10,
    summaryBucket,
    rawData: raw,
    superTenSnapshot,
    reasonBreakdown
  };
}

function isSignalAlignedWithDirection(signalRaw: unknown, direction: 'LONG' | 'SHORT'): boolean {
  const s = String(signalRaw || '').toUpperCase().trim();
  if (direction === 'LONG') return s === 'BULLISH' || s === 'LONG' || s === 'BUY';
  return s === 'BEARISH' || s === 'SHORT' || s === 'SELL';
}

function buildForensicFailureReason(
  indId: string,
  indData: Record<string, any>,
  trade: NormalizedDbTrade
): string {
  const isLong = trade.direction === 'LONG';
  const mfePart =
    trade.mfePct > 0
      ? `সর্বোচ্চ +${trade.mfePct.toFixed(1)}% MFE উঠেছিল, কিন্তু +10% ROI লক করার আগেই SL হিট করেছে`
      : `এন্ট্রির পর ফেভারে মুভ না করে সরাসরি SL হিট করেছে`;

  if (indId === 'tr_supertrend') {
    const distAtr = Number(indData.distance_in_atr);
    if (Number.isFinite(distAtr) && distAtr >= 1.8) {
      return `Supertrend লাইন থেকে অতিরিক্ত দূরে (${distAtr.toFixed(2)} ATR) ওভার-এক্সটেন্ডেড এন্ট্রি ছিল; পুলব্যাকে SL হিট করেছে। ${mfePart}।`;
    }
    if (indData.flipped === false) {
      return `নতুন ট্রেন্ড ফ্লিপ কনফার্মেশন ছাড়াই সিগন্যাল দিয়েছিল; ফলস ব্রেকআউট হয়ে প্রাইস ঘুরে SL হিট করেছে।`;
    }
  }

  if (indId === 'of_session_vwap') {
    const z = Number(indData.z_score);
    if (Number.isFinite(z) && Math.abs(z) >= 1.2) {
      return `VWAP থেকে ${z >= 0 ? '+' : ''}${z.toFixed(2)}σ দূরে স্ট্রেচড জোনে এন্ট্রি নিয়েছিল; মিন-রিভার্সন হয়ে প্রাইস বিপরীত দিকে SL হিট করেছে।`;
    }
    return `VWAP সাপোর্ট/রেজিস্ট্যান্স ধরে রাখতে পারেনি; ভলিউম ড্রপ করে SL হিট করেছে।`;
  }

  if (indId === 'osc_rsi_14') {
    const rsi = Number(indData.rsi);
    if (Number.isFinite(rsi)) {
      if (isLong && rsi >= 62) {
        return `RSI ${rsi.toFixed(1)} ওভারবট জোনের কাছাকাছি থাকায় বায়ার এক্সহশন হয়েছে; মোমেন্টাম ফেইল করে SL হিট করেছে।`;
      }
      if (!isLong && rsi <= 38) {
        return `RSI ${rsi.toFixed(1)} ওভারসোল্ড জোনের কাছাকাছি থাকায় শর্ট স্কুইজ/বাউন্স হয়ে SL হিট করেছে।`;
      }
      return `RSI (${rsi.toFixed(1)}) রিভার্সাল কনফার্ম করেনি; ডাইভারজেন্স/উইক মোমেন্টামে SL হিট করেছে।`;
    }
  }

  if (indId === 'of_cvd') {
    const cvd = Number(indData.cvd);
    if (Number.isFinite(cvd) && ((isLong && cvd < 0) || (!isLong && cvd > 0))) {
      return `শর্ট-টার্ম CVD স্লোপ পক্ষে দেখালেও মোট CVD বিপরীত (${formatCompactNumber(cvd)}) ছিল — ইনস্টিটিউশনাল অ্যাবজরপশন দুর্বল হওয়ায় SL হিট করেছে।`;
    }
    return `CVD অর্ডারফ্লো ফলো-থ্রু ধরে রাখতে পারেনি; অ্যাগ্রেসিভ কাউন্টার-ফ্লোতে SL হিট করেছে।`;
  }

  if (indId === 'tr_adx') {
    const adx = Number(indData.adx);
    if (Number.isFinite(adx) && adx < 25) {
      return `ADX মাত্র ${adx.toFixed(1)} (দুর্বল ট্রেন্ড/চপি মার্কেট) থাকায় ব্রেকআউট টেকেনি এবং SL হিট করেছে।`;
    }
    return `শক্তিশালী ADX (${Number.isFinite(adx) ? adx.toFixed(1) : '—'}) থাকলেও এন্ট্রির পর ট্রেন্ড রিভার্স হয়ে SL হিট করেছে।`;
  }

  if (indId === 'smc_fvg') {
    const bull = Number(indData.active_bull_count ?? 0);
    const bear = Number(indData.active_bear_count ?? 0);
    return `FVG জোন (${bull} Bull / ${bear} Bear) প্রাইস ধরে রাখতে পারেনি; লিকুইডিটি সুইপে গ্যাপ ফিল করে SL হিট করেছে।`;
  }

  if (indId === 'smc_mtf_align') {
    const summaryStr = String(indData.summary || '').trim();
    const expectedTrend = isLong ? 'BULLISH' : 'BEARISH';
    const oppTrend = isLong ? 'BEARISH' : 'BULLISH';
    const t1h = String(indData.tf_1h?.trend || '').toUpperCase();
    const t4h = String(indData.tf_4h?.trend || '').toUpperCase();
    const alignedFlag = String(indData.aligned || '').toUpperCase();
    const isActuallyOpposed =
      alignedFlag === oppTrend ||
      t1h === oppTrend ||
      t4h === oppTrend ||
      alignedFlag === 'MIXED';
    const isActuallyAligned =
      !isActuallyOpposed &&
      (alignedFlag === expectedTrend || (t1h === expectedTrend && t4h === expectedTrend));
    if (isActuallyAligned) {
      return `HTF ট্রেন্ড পক্ষে (${summaryStr || expectedTrend}) থাকার পরেও লোয়ার-টাইমফ্রেম রিভার্সাল/ওভার-এক্সটেনশনে SL হিট করেছে।`;
    }
    return `Higher Timeframe কনফ্লিক্ট (${summaryStr || 'MIXED'}) থাকার পরেও ট্রেড ওপেন হয়েছিল; HTF ট্রেন্ডের চাপে SL হিট করেছে।`;
  }

  if (indId === 'osc_ttm_squeeze') {
    const mom = Number(indData.linreg_momentum);
    const state = String(indData.state || 'NO_SQUEEZE');
    if (Number.isFinite(mom) && ((isLong && mom < 0) || (!isLong && mom > 0))) {
      return `TTM ${state} অবস্থায় মোমেন্টাম বিপরীত (${mom.toFixed(3)}) ছিল; ফলস মুভে SL হিট করেছে।`;
    }
    return `স্কুইজ ফায়ার কনফার্মেশন ছাড়া ভলাটিলিটি কমে গিয়ে প্রাইস SL-এ নেমেছে।`;
  }

  if (indId === 'ml_obi_dom') {
    const spread = Number(indData.spread_pct);
    const reason = String(indData.reason || '');
    if (reason === 'HIGH_SPREAD' || (Number.isFinite(spread) && spread >= 0.08)) {
      return `Orderbook স্প্রেড বেশি (${Number.isFinite(spread) ? spread.toFixed(3) : '—'}%) ও থিন লিকুইডিটির কারণে স্লিপেজ/রিজেকশনে SL হিট করেছে।`;
    }
    return `DOM অর্ডারবুক ইমব্যালান্স দ্রুত ফ্লিপ হয়ে যাওয়ায় বিপরীত প্রেসারে SL হিট করেছে।`;
  }

  if (indId === 'ml_btc_dump_guard') {
    const volRatio = Number(indData.vol_ratio);
    return `BTC গার্ড CLEAR দেখালেও ভলিউম রেশিও (${Number.isFinite(volRatio) ? `${volRatio.toFixed(2)}x` : '—'}) দুর্বল ছিল; অল্টকয়েন রিজেকশনে SL হিট করেছে।`;
  }

  return `${mfePart}। (${formatPriceCompact(trade.entryPrice)} → SL ${formatPriceCompact(trade.slPrice)}, ROI ${trade.roiPct.toFixed(2)}%)`;
}

function buildRowsFromSnapshot(trade: NormalizedDbTrade): AuditRow[] {
  const rows: AuditRow[] = [];
  const snap = trade.superTenSnapshot;
  const entryStr = formatPriceCompact(trade.entryPrice);
  const slStr = formatPriceCompact(trade.slPrice);
  const lossRoi = trade.roiPct < 0 ? trade.roiPct : -Math.abs(trade.maePct || 0);
  const actualOutcomeText = `SL HIT (${lossRoi.toFixed(2)}% ROI${trade.mfePct > 0 ? ` • Max +${trade.mfePct.toFixed(1)}%` : ''})`;

  if (snap && Object.keys(snap).length > 0) {
    for (const [indId, rawVal] of Object.entries(snap)) {
      if (!rawVal || typeof rawVal !== 'object') continue;
      const d = rawVal as Record<string, any>;
      const meta = SUPER_TEN_META[indId];
      const indName = meta?.label || indId.replace(/^[a-z]+_/, '').toUpperCase();
      const sig = String(d.signal || d.trend || 'NEUTRAL').toUpperCase();
      const vote = Number(d.vote ?? 0);
      const conf = Number(d.confidence ?? 0) || 0;
      const summary = String(d.summary || `${sig} (${conf}%)`).trim();

      const aligned =
        isSignalAlignedWithDirection(sig, trade.direction) ||
        (trade.direction === 'LONG' && vote === 1) ||
        (trade.direction === 'SHORT' && vote === -1);

      // Only blame indicators that actually voted WITH the losing trade (or fired a CLEAR pass that failed)
      const isWrongCall =
        aligned && indId !== 'ml_btc_dump_guard'
          ? true
          : indId === 'ml_btc_dump_guard' && String(d.state || '').toUpperCase() === 'CLEAR' && conf >= 65
          ? true
          : false;

      if (!isWrongCall) continue;

      rows.push({
        rowKey: `${trade.id}::${indId}`,
        tradeId: trade.id,
        indicatorId: indId,
        indicatorName: indName,
        pair: trade.pair,
        symbol: trade.symbol,
        timeframe: trade.timeframe,
        dateKey: trade.dateKey,
        createdAt: trade.createdAt,
        decisionText: `${trade.direction} @ ${entryStr} (${sig})`,
        actualOutcomeText,
        reasonGiven: `${summary}${conf > 0 ? ` • Conf ${conf}%` : ''}`,
        whatReallyHappened: buildForensicFailureReason(indId, d, trade),
        direction: trade.direction,
        entryPrice: trade.entryPrice,
        slPrice: trade.slPrice,
        roiPct: lossRoi,
        maePct: trade.maePct,
        mfePct: trade.mfePct,
        leverage: trade.leverage,
        confidence: conf,
        isWrongCall: true
      });
    }
  } else if (trade.reasonBreakdown) {
    // Fallback for legacy/ft-* rows that store reasonBreakdown string instead of super_ten_indicators
    const parts = trade.reasonBreakdown.split(/[·|•,]/).map((p) => p.trim()).filter(Boolean);
    const seenByInd = new Map<string, AuditRow>();
    for (const part of parts) {
      const pLower = part.toLowerCase();
      let indId = 'legacy_other';
      let indName = part;
      if (pLower.includes('supertrend')) {
        indId = 'tr_supertrend';
        indName = 'Supertrend';
      } else if (pLower.includes('adx')) {
        indId = 'tr_adx';
        indName = 'ADX / DMI';
      } else if (pLower.includes('rsi')) {
        indId = 'osc_rsi_14';
        indName = 'RSI (14)';
      } else if (pLower.includes('vwap')) {
        indId = 'of_session_vwap';
        indName = 'Session VWAP';
      } else if (pLower.includes('cvd')) {
        indId = 'of_cvd';
        indName = 'CVD Orderflow';
      } else if (pLower.includes('fvg')) {
        indId = 'smc_fvg';
        indName = 'SMC FVG';
      } else if (pLower.includes('htf') || pLower.includes('mtf')) {
        indId = 'smc_mtf_align';
        indName = 'MTF Alignment';
      } else if (pLower.includes('ema')) {
        indId = 'legacy_ema_ribbon';
        indName = 'EMA Ribbon';
      } else if (pLower.includes('macd')) {
        indId = 'legacy_macd';
        indName = 'MACD';
      } else if (pLower.includes('obi') || pLower.includes('dom')) {
        indId = 'ml_obi_dom';
        indName = 'OBI / DOM';
      } else if (pLower.includes('squeeze') || pLower.includes('ttm')) {
        indId = 'osc_ttm_squeeze';
        indName = 'TTM Squeeze';
      }

      if (indId === 'legacy_other') continue;

      const existing = seenByInd.get(indId);
      if (existing) {
        if (!existing.reasonGiven.includes(part)) {
          existing.reasonGiven = `${existing.reasonGiven} · ${part}`;
        }
        continue;
      }

      const row: AuditRow = {
        rowKey: `${trade.id}::${indId}`,
        tradeId: trade.id,
        indicatorId: indId,
        indicatorName: indName,
        pair: trade.pair,
        symbol: trade.symbol,
        timeframe: trade.timeframe,
        dateKey: trade.dateKey,
        createdAt: trade.createdAt,
        decisionText: `${trade.direction} @ ${entryStr}`,
        actualOutcomeText,
        reasonGiven: part,
        whatReallyHappened: `${trade.direction} সিগন্যাল @ ${entryStr} থেকে ঘুরে SL ${slStr} হিট করেছে (${lossRoi.toFixed(2)}% ROI${trade.mfePct > 0 ? `, সর্বোচ্চ +${trade.mfePct.toFixed(1)}% উঠেছিল` : ''})।`,
        direction: trade.direction,
        entryPrice: trade.entryPrice,
        slPrice: trade.slPrice,
        roiPct: lossRoi,
        maePct: trade.maePct,
        mfePct: trade.mfePct,
        leverage: trade.leverage,
        confidence: 0,
        isWrongCall: true
      };
      seenByInd.set(indId, row);
      rows.push(row);
    }
  }

  return rows;
}

/**
 * Strictly read-only Supabase SELECT forensic query.
 * NEVER inserts, updates, deletes, calls Binance live prices, Telegram, or Gemini.
 */
export async function runReadOnlySupabaseSlAudit(parsed: ParsedAIBotQuery): Promise<AIBotAuditReport> {
  const { label: dateLabel, bnLabel: dateBnLabel, keys: allowedDateKeys } = getDateFilterKeys(parsed.dateFilter);

  if (!isSupabaseConfigured || !supabase) {
    return {
      id: `audit-${Date.now()}`,
      generatedAtIso: new Date().toISOString(),
      queryLabel: parsed.rawQuery || `SL Audit • ${dateLabel}`,
      intent: parsed.intent,
      dateFilter: parsed.dateFilter,
      pairFilter: parsed.pairLabel,
      indicatorFilter: parsed.indicatorFilter,
      totalDbTradesScanned: 0,
      totalSlLossTrades: 0,
      totalLocked10Excluded: 0,
      usingFallbackTable: true,
      leaderboard: [],
      rows: [],
      tradeBreakdown: [],
      summaryHeadline: 'Supabase কানেকশন কনফিগার করা নেই।',
      emptyMessage: 'এই ফিল্টারে কোনো সেভ করা SL-hit ট্রেড পাওয়া যায়নি',
      knownSymbols: []
    };
  }

  // Strictly READ-ONLY SELECT calls
  const [signalsRes, portfolioRes] = await Promise.all([
    supabase
      .from(TABLE_SIGNALS_HISTORY)
      .select('*')
      .order('created_at', { ascending: false })
      .limit(500),
    supabase
      .from(TABLE_TRADES_PORTFOLIO)
      .select('*')
      .order('created_at', { ascending: false })
      .limit(500)
  ]);

  const signalsRows = Array.isArray(signalsRes.data) ? (signalsRes.data as SignalsHistoryRow[]) : [];
  const portfolioRows =
    !portfolioRes.error && Array.isArray(portfolioRes.data) ? (portfolioRes.data as Array<Record<string, any>>) : [];
  const usingFallbackTable = Boolean(portfolioRes.error || portfolioRows.length === 0);

  // Index saved indicators_snapshot from signals_history by id and by symbol+direction
  const snapshotById = new Map<string, Record<string, any>>();
  const snapshotBySymDir = new Map<string, Array<{ tsMs: number; snap: Record<string, any> }>>();
  const signalsById = new Map<string, Record<string, any>>();

  for (const s of signalsRows) {
    if (!s?.id) continue;
    signalsById.set(s.id, s as unknown as Record<string, any>);
    const raw = s.raw_data && typeof s.raw_data === 'object' ? (s.raw_data as Record<string, any>) : {};
    const snap = extractSuperTenSnapshot(raw);
    if (snap) {
      snapshotById.set(s.id, snap);
      const sym = String(s.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const dir = String(s.direction || 'LONG').toUpperCase();
      const key = `${sym}_${dir}`;
      const tsMs = Date.parse(String(s.created_at || '')) || 0;
      const list = snapshotBySymDir.get(key) || [];
      list.push({ tsMs, snap });
      snapshotBySymDir.set(key, list);
    }
  }

  const findFallbackSnapshot = (row: Record<string, any>): Record<string, any> | null => {
    const id = String(row.id || '');
    if (snapshotById.has(id)) return snapshotById.get(id) || null;
    const sym = String(row.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const dir = String(row.direction || 'LONG').toUpperCase();
    const list = snapshotBySymDir.get(`${sym}_${dir}`);
    if (!list || list.length === 0) return null;
    const targetMs = Date.parse(String(row.created_at || '')) || 0;
    let best: { diff: number; snap: Record<string, any> } | null = null;
    for (const item of list) {
      const diff = Math.abs(item.tsMs - targetMs);
      if (diff <= 45 * 60 * 1000 && (!best || diff < best.diff)) {
        best = { diff, snap: item.snap };
      }
    }
    return best?.snap || null;
  };

  // Merge unique trades from trades_portfolio + signals_history (read-only Map by id)
  const mergedTradesMap = new Map<string, NormalizedDbTrade>();

  for (const s of signalsRows) {
    const norm = normalizeRow(s as unknown as Record<string, any>, snapshotById.get(s.id));
    if (norm) mergedTradesMap.set(norm.id, norm);
  }

  for (const p of portfolioRows) {
    const pId = String(p.id || '');
    const sigFallback = signalsById.get(pId);
    const mergedRaw: Record<string, any> = {
      ...(sigFallback?.raw_data && typeof sigFallback.raw_data === 'object' ? sigFallback.raw_data : {}),
      ...(p.raw_data && typeof p.raw_data === 'object' ? p.raw_data : {})
    };
    const combined: Record<string, any> = {
      ...(sigFallback || {}),
      ...p,
      raw_data: mergedRaw
    };
    const norm = normalizeRow(combined, findFallbackSnapshot(combined));
    if (norm) {
      const prev = mergedTradesMap.get(norm.id);
      if (prev?.hit10PctRoi) {
        norm.hit10PctRoi = true;
        norm.slHitBefore10 = false;
        norm.summaryBucket = 'ROI_10_PLUS';
      }
      mergedTradesMap.set(norm.id, norm);
    }
  }

  const allTrades = Array.from(mergedTradesMap.values());
  const knownSymbols = Array.from(new Set(allTrades.map((t) => t.symbol)));

  // Apply Date + optional Pair filter
  const filteredPool = allTrades.filter((t) => {
    if (allowedDateKeys && !allowedDateKeys.has(t.dateKey)) return false;
    if (parsed.symbol && t.symbol !== parsed.symbol) return false;
    return true;
  });

  // Strictly enforce Locked 10%+ ROI milestone rule:
  // ONLY include sl_hit_before_10 = true OR summary_bucket = 'LOSS' (never locked wins!)
  const totalLocked10Excluded = filteredPool.filter((t) => t.hit10PctRoi && (t.status === 'SL HIT' || t.rawData.sl_hit === true)).length;
  const slLossTrades = filteredPool
    .filter((t) => !t.hit10PctRoi && (t.slHitBefore10 || t.summaryBucket === 'LOSS'))
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));

  if (slLossTrades.length === 0) {
    return {
      id: `audit-${Date.now()}`,
      generatedAtIso: new Date().toISOString(),
      queryLabel:
        parsed.rawQuery ||
        `${parsed.pairLabel ? `${parsed.pairLabel} ` : ''}SL Audit • ${dateLabel}`,
      intent: parsed.intent,
      dateFilter: parsed.dateFilter,
      pairFilter: parsed.pairLabel,
      indicatorFilter: parsed.indicatorFilter,
      totalDbTradesScanned: filteredPool.length,
      totalSlLossTrades: 0,
      totalLocked10Excluded,
      usingFallbackTable,
      leaderboard: [],
      rows: [],
      tradeBreakdown: [],
      summaryHeadline: `${dateBnLabel}${parsed.pairLabel ? ` • ${parsed.pairLabel}` : ''} — মোট ${filteredPool.length}টি সেভ করা ট্রেড স্ক্যান করা হয়েছে।`,
      emptyMessage: 'এই ফিল্টারে কোনো সেভ করা SL-hit ট্রেড পাওয়া যায়নি',
      knownSymbols
    };
  }

  let allRows: AuditRow[] = [];
  const tradeBreakdown: AIBotAuditReport['tradeBreakdown'] = [];

  for (const t of slLossTrades) {
    const tradeRows = buildRowsFromSnapshot(t);
    allRows.push(...tradeRows);
    tradeBreakdown.push({
      id: t.id,
      pair: t.pair,
      direction: t.direction,
      timeframe: t.timeframe,
      dateKey: t.dateKey,
      entryPrice: t.entryPrice,
      slPrice: t.slPrice,
      roiPct: t.roiPct < 0 ? t.roiPct : -Math.abs(t.maePct || 0),
      maePct: t.maePct,
      mfePct: t.mfePct,
      leverage: t.leverage,
      wrongIndicatorCount: tradeRows.length,
      hasSnapshot: Boolean(t.superTenSnapshot),
      reasonSummary: t.superTenSnapshot
        ? `${tradeRows.length}টি SUPER TEN indicator ভুল সিগন্যাল দিয়েছিল`
        : t.reasonBreakdown || 'indicators_snapshot সেভ করা নেই'
    });
  }

  // Optional indicator filter from user query (e.g., "supertrend koto bar vul diche")
  const scopedRows = parsed.indicatorFilter
    ? allRows.filter((r) => r.indicatorId === parsed.indicatorFilter)
    : allRows;

  // Build Top Culprit Leaderboard from all SL rows (so user still sees global ranking)
  const statMap = new Map<
    string,
    { id: string; name: string; wrongCalls: number; pairs: Set<string>; confSum: number; confCount: number }
  >();
  for (const r of allRows) {
    const curr = statMap.get(r.indicatorId) || {
      id: r.indicatorId,
      name: r.indicatorName,
      wrongCalls: 0,
      pairs: new Set<string>(),
      confSum: 0,
      confCount: 0
    };
    curr.wrongCalls += 1;
    curr.pairs.add(r.pair);
    if (r.confidence > 0) {
      curr.confSum += r.confidence;
      curr.confCount += 1;
    }
    statMap.set(r.indicatorId, curr);
  }

  const leaderboard: CulpritLeaderboardItem[] = Array.from(statMap.values())
    .map((x) => ({
      id: x.id,
      name: x.name,
      wrongCalls: x.wrongCalls,
      totalTradesChecked: slLossTrades.length,
      ratePct: slLossTrades.length > 0 ? Number(((x.wrongCalls / slLossTrades.length) * 100).toFixed(1)) : 0,
      samplePairs: Array.from(x.pairs).slice(0, 5),
      avgConfidence: x.confCount > 0 ? Math.round(x.confSum / x.confCount) : 0
    }))
    .sort((a, b) => b.wrongCalls - a.wrongCalls || b.avgConfidence - a.avgConfidence);

  const topCulprit = leaderboard[0];
  const summaryHeadline = parsed.indicatorFilter && parsed.indicatorLabel
    ? `${parsed.indicatorLabel}: ${dateBnLabel}-এ ${scopedRows.length} বার SL-hit ট্রেডে ভুল কল দিয়েছে (মোট ${slLossTrades.length}টি SL ট্রেডের মধ্যে)।`
    : parsed.pairLabel
    ? `${parsed.pairLabel} (${dateBnLabel}): ${slLossTrades.length}টি SL-hit ট্রেড পাওয়া গেছে • ${scopedRows.length}টি indicator কল অডিট করা হয়েছে।`
    : `${dateBnLabel}: মোট ${slLossTrades.length}টি SL-hit ট্রেড অডিট করা হয়েছে${topCulprit ? ` • সর্বোচ্চ ভুল: ${topCulprit.name} (${topCulprit.wrongCalls} wrong calls)` : ''}।`;

  return {
    id: `audit-${Date.now()}`,
    generatedAtIso: new Date().toISOString(),
    queryLabel:
      parsed.rawQuery ||
      `${parsed.pairLabel ? `${parsed.pairLabel} ` : ''}All SL Audit • ${dateLabel}`,
    intent: parsed.intent,
    dateFilter: parsed.dateFilter,
    pairFilter: parsed.pairLabel,
    indicatorFilter: parsed.indicatorFilter,
    totalDbTradesScanned: filteredPool.length,
    totalSlLossTrades: slLossTrades.length,
    totalLocked10Excluded,
    usingFallbackTable,
    leaderboard,
    rows: scopedRows,
    tradeBreakdown,
    summaryHeadline,
    emptyMessage: null,
    knownSymbols
  };
}

/**
 * Formats the complete leaderboard + row-by-row audit report as clean copyable text.
 */
export function formatFullAuditReportText(report: AIBotAuditReport): string {
  const lines: string[] = [];
  lines.push('═══════════════════════════════════════════');
  lines.push('ACSB — AIBot Read-Only SL Forensic Audit Report');
  lines.push(`Filter: ${getDateFilterKeys(report.dateFilter).label}${report.pairFilter ? ` | Pair: ${report.pairFilter}` : ''}${report.indicatorFilter ? ` | Indicator: ${SUPER_TEN_META[report.indicatorFilter]?.label || report.indicatorFilter}` : ''}`);
  lines.push(`Scanned DB Trades: ${report.totalDbTradesScanned} | Pure SL-Hit (before +10% ROI): ${report.totalSlLossTrades}${report.totalLocked10Excluded > 0 ? ` | Excluded Locked 10%+: ${report.totalLocked10Excluded}` : ''}`);
  lines.push(`Generated: ${new Date(report.generatedAtIso).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' })} (Asia/Dhaka)`);
  lines.push('═══════════════════════════════════════════');
  lines.push('');

  if (report.emptyMessage || report.totalSlLossTrades === 0) {
    lines.push(report.emptyMessage || 'এই ফিল্টারে কোনো সেভ করা SL-hit ট্রেড পাওয়া যায়নি');
    return lines.join('\n');
  }

  lines.push('🏆 TOP CULPRIT LEADERBOARD (SUPER TEN):');
  if (report.leaderboard.length === 0) {
    lines.push('  (কোনো indicators_snapshot পাওয়া যায়নি)');
  } else {
    report.leaderboard.forEach((item, idx) => {
      lines.push(
        `  ${idx + 1}. ${item.name}: ${item.wrongCalls} wrong call${item.wrongCalls === 1 ? '' : 's'} (${item.ratePct}% of SL trades | Pairs: ${item.samplePairs.join(', ')})`
      );
    });
  }

  lines.push('');
  lines.push('📋 ROW-BY-ROW FORENSIC AUDIT:');
  lines.push('');
  report.rows.forEach((r, idx) => {
    lines.push(`[${idx + 1}] Indicator Name: ${r.indicatorName}`);
    lines.push(`    Pair (USDT): ${r.pair} (${r.timeframe} • ${r.dateKey})`);
    lines.push(`    তার Decision (S/L): ${r.decisionText}`);
    lines.push(`    কিন্তু হয়েছে (S/L): ${r.actualOutcomeText}`);
    lines.push(`    সে এই জন্য দিয়েছিল: ${r.reasonGiven}`);
    lines.push(`    কিন্তু আসলে এটা হয়েছে: ${r.whatReallyHappened}`);
    lines.push('');
  });

  lines.push('Note: Strictly read-only Supabase audit (signals_history & trades_portfolio). No live price API or Gemini calls used.');
  return lines.join('\n');
}
