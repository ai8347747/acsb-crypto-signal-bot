import {
  supabase,
  isSupabaseConfigured,
  TABLE_SIGNALS_HISTORY,
  SIGNALS_HISTORY_SELECT_COLUMNS,
  type SignalsHistoryRow,
  type SummaryBucket
} from '../lib/supabase';
import { getDhakaDateKey, MAX_ACTIVE_TRADES, ROUND_TRIP_FEE_RATE } from '../utils/tradeOutcome';

export type AIBotLanguage = 'BN' | 'EN' | 'BANGLISH';
export type AIBotDateFilter = 'ALL' | 'TODAY' | 'YESTERDAY' | 'LAST_7_DAYS';
export type AIBotIntentType =
  | 'ALL_SL_AUDIT'
  | 'PAIR_POSTMORTEM'
  | 'COIN_INDICATOR'
  | 'INDICATOR_ANALYSIS'
  | 'INDICATOR_BLAME'
  | 'TARGET_PROGRESS'
  | 'BOT_HEALTH'
  | 'TOP_COINS'
  | 'PROFIT_SUMMARY'
  | 'ACTIVE_COUNT'
  | 'LOSS_SUMMARY'
  | 'WIN_RATE_SUMMARY'
  | 'PORTFOLIO_SUMMARY';

export interface ParsedAIBotQuery {
  rawQuery: string;
  language: AIBotLanguage;
  intent: AIBotIntentType;
  symbol: string | null; // e.g., "TRXUSDT"
  pairLabel: string | null; // e.g., "TRX/USDT"
  dateFilter: AIBotDateFilter;
  indicatorFilter: string | null; // e.g., "tr_supertrend"
  indicatorLabel: string | null; // e.g., "Supertrend"
}

export interface AIBotLiveStats {
  total: number;
  activeCount: number;
  maxActiveTrades: number;
  freeSlots: number;
  win10Count: number;
  lossCount: number;
  pendingCount: number;
  closedCount: number;
  winRatePct: number;
  avgNetRoiPct: number;
  totalNetRoiPct: number;
}

export interface LeverageBreakdownItem {
  leverage: number;
  total: number;
  active: number;
  closed: number;
  wins: number;
  losses: number;
  winRatePct: number;
  totalNetRoiPct: number;
  avgNetRoiPct: number;
  isBest: boolean;
}

export interface TargetAlertTrade {
  id: string;
  pair: string;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  leverage: number;
  timeframe: string;
  entryPrice: number;
  livePrice: number;
  slPrice: number;
  netRoiPct: number;
  distanceToSlPct: number;
  slProgressPct: number;
  kind: 'NEAR_TP10' | 'NEAR_SL' | 'ACTIVE';
}

export interface BotHealthInfo {
  activeCount: number;
  maxActiveTrades: number;
  freeSlots: number;
  filledPct: number;
  latestSignalAt: string | null;
  latestSignalPair: string | null;
  latestSignalAgeText: string;
  latestUpdateAt: string | null;
  latestUpdateAgeText: string;
  totalSavedSignals: number;
  healthStatus: 'HEALTHY' | 'IDLE' | 'NO_DATA';
}

export interface IndicatorComparisonStats {
  sampleCount: number;
  avgAdx: number | null;
  avgRsi: number | null;
  avgConfluence: number | null;
  avgVolRatio: number | null;
  adxCount: number;
  rsiCount: number;
  confluenceCount: number;
  volCount: number;
}

export interface IndicatorAnalysisSummary {
  wins: IndicatorComparisonStats;
  losses: IndicatorComparisonStats;
  insightBn: string;
  insightBanglish: string;
  insightEn: string;
}

export interface CoinIndicatorDetail {
  pair: string;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  leverage: number;
  timeframe: string;
  statusLabel: string;
  netRoiPct: number;
  entryPrice: number;
  livePrice: number;
  slPrice: number;
  adx: number | null;
  adxSummary: string;
  rsi: number | null;
  rsiSummary: string;
  emaText: string;
  vwapText: string;
  atrText: string;
  volumeText: string;
  mtfText: string;
  confluenceScore: number | null;
  vetoReasons: string[];
  reasonBreakdown: string;
  hasRawIndicators: boolean;
}

export interface TopCoinItem {
  symbol: string;
  pair: string;
  total: number;
  wins: number;
  losses: number;
  active: number;
  winRatePct: number;
  totalNetRoiPct: number;
  avgNetRoiPct: number;
}

export interface CoinHealthSummary {
  symbol: string;
  pair: string;
  isActive: boolean;
  activeTrade: TargetAlertTrade | null;
  totalTrades: number;
  wins: number;
  losses: number;
  activeCount: number;
  winRatePct: number;
  totalNetRoiPct: number;
  avgNetRoiPct: number;
  latestIndicators: CoinIndicatorDetail | null;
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
  language: AIBotLanguage;
  intent: AIBotIntentType;
  dateFilter: AIBotDateFilter;
  pairFilter: string | null;
  indicatorFilter: string | null;
  totalDbTradesScanned: number;
  totalSlLossTrades: number;
  totalLocked10Excluded: number;
  usingFallbackTable: boolean;
  liveStats: AIBotLiveStats;
  replyText: string;
  leverageBreakdown: LeverageBreakdownItem[];
  nearTpTrades: TargetAlertTrade[];
  nearSlTrades: TargetAlertTrade[];
  activeTradesSample: TargetAlertTrade[];
  botHealth: BotHealthInfo;
  indicatorAnalysis: IndicatorAnalysisSummary;
  coinHealth: CoinHealthSummary | null;
  topCoins: TopCoinItem[];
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
  'KOYTA', 'KOTOGULO', 'KOITA', 'KOYTI', 'KOTOTI', 'CHOLCHE', 'CHOLSE', 'CHOLE', 'CHOLTECHE',
  'LABH', 'LAV', 'LAAB', 'PROFIT', 'PROFFIT', 'OBOSTHA', 'OBOSTA', 'KEMON', 'HISAB', 'HISHAB',
  'BAKI', 'KHULA', 'KHOLA', 'BONDO', 'BONDHO', 'SHESH', 'SESH', 'ASHOL', 'ASOL', 'MOTE', 'MOT',
  'PORIMAN', 'SHONGKHA', 'SONGKHA', 'PORECE', 'PORESE', 'HOLO', 'HOYECE', 'HOISE', 'HOYSE',
  'THIKMOTO', 'THIK', 'MOTO', 'FAKA', 'KACHE', 'KACHAKACHI', 'NILO', 'NILE', 'NEWA', 'ENTRY',
  'RECORD', 'HEALTH', 'BOT', 'COIN', 'COINS', 'KOYEN', 'VALO', 'BHALO', 'BISHLESHON', 'ANALYSE',
  'ANALYZE', 'PROGRESS', 'TARGET', 'NEAR', 'CLOSE', 'RISK', 'ALERT', 'ALERTS', 'DANGER', 'SAFE',
  'ATR', 'VOL', 'VOLUME', 'CONFLUENCE', 'SCORE', 'VETO', 'LEVERAGE', 'LEV',
  // Informal chat shorthand, abbreviations & typos (Banglish / English)
  'HBY', 'HBE', 'HOBE', 'HYE', 'HOYCE', 'HSE', 'HOIS', 'HLO', 'HOYNI',
  'TY', 'TAI', 'KMN', 'KEMN', 'KMON', 'KTO', 'KT', 'AJK', 'AJKR', 'AAJ', 'AAJKE', 'KLK', 'GOTOKL',
  'COLCE', 'COLCHE', 'CHOLCE', 'CHOLTESE', 'CHLTESE', 'CHLCHE', 'COLTESE',
  'DKHAO', 'DKHA', 'DKHW', 'DKHUN', 'BUJHAO', 'BJH', 'BJHAO', 'BUJAW', 'BUJHW', 'BUJHAI', 'BUJHI',
  'PLZ', 'PLS', 'PLZZ', 'PLSSS', 'THNX', 'THX', 'TNX', 'TNKX', 'TANKS', 'THANKS', 'THANK',
  'BRO', 'VAI', 'BHAI', 'BHAIA', 'BHAIYA', 'APU', 'BOSS', 'HEY', 'HELLO', 'HLW', 'ASSALAMU', 'SALAM',
  'INDCTR', 'INDICTR', 'INDKTR', 'INDC', 'IND', 'INDECATOR', 'INDICATER', 'INDICTOR',
  'PRFT', 'PFT', 'PRFIT', 'PROFET', 'PROFT', 'LVH', 'LSS', 'LOS',
  'WR', 'WINRAT', 'WNRATE', 'WINRT', 'ACC', 'ACURACY', 'ACCURCY',
  'ACTV', 'ACTIV', 'ACIVE', 'OPN', 'RUNNG', 'RUNING',
  'SMRY', 'SUMRY', 'SMMRY', 'SUMMRY', 'SUMARY', 'RPRT', 'RPT', 'REPRT', 'REPOR',
  'HSB', 'HISB', 'HISHB', 'OBSTHA', 'HLTH', 'HELTH', 'HEATH', 'THK', 'TKMTO', 'FKA', 'SLTS',
  'CPCTY', 'TRGT', 'TRGET', 'TGET', 'KCH', 'KCHKC', 'KACHAKCHI', 'RSK', 'ALRT',
  'CYN', 'KYN', 'KOYN', 'BST', 'LVRG', 'LVRGE', 'LEVRG', 'CNFLNC', 'CONFLNC', 'CONFLU',
  'SCR', 'SCOR', 'VLM', 'VOLM', 'VOLUM', 'VWP', 'VWAPP', 'STPT', 'SPRTRND', 'SUPRTRND', 'SPRTND',
  'YESTRDY', 'YESTRDAY', 'YSTDY', 'YSTRDAY', 'TODAYZ', 'TDY', 'TDAY',
  'BOLO', 'BOLTE', 'ASO', 'ACHO', 'ASEN', 'ACEN', 'HOYA', 'HONA', 'KORI', 'KORBO', 'KOREN',
  'JAAN', 'JANTE', 'CHAI', 'CHAY', 'DORKAR', 'LAGBE', 'DE', 'DEN', 'NAKI', 'KINA', 'EKDM', 'EKDOM',
  'ARRE', 'OH', 'UH', 'HM', 'HMM', 'OKAY', 'OKEY', 'YEP', 'YES', 'YEA', 'YEAH', 'NOPE',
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
  'RATE', 'WINRATE', 'ACCURACY', 'OPEN', 'CLOSED', 'CLOSE', 'RUNNING', 'CAP', 'SLOT', 'SLOTS', 'LIMIT',
  'STATUS', 'STATS', 'OVERVIEW', 'NET', 'FEE', 'FEES', 'GAIN', 'GAINS', 'FREE', 'LEFT', 'RIGHT', 'TELL',
  // Indicator tokens
  'SUPER', 'TEN', 'SUPERTREND', 'ADX', 'DMI', 'RSI', 'TTM', 'SQUEEZE', 'CVD', 'VWAP', 'FVG', 'SMC',
  'MTF', 'HTF', 'OBI', 'DOM', 'EMA', 'MACD', 'BTCGUARD', 'DUMPGUARD'
]);

// Common liquid coin tickers so queries like "BTC kemon cholche?" resolve immediately even before first DB response
const COMMON_BASE_TICKERS = new Set([
  'BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'TRX',
  'SUI', 'TON', 'DOT', 'NEAR', 'APT', 'ARB', 'OP', 'LTC', 'PEPE', 'SHIB',
  'WLD', 'JUP', 'FIL', 'UNI', 'TRUMP', 'RENDER', 'AAVE', 'BCH', 'MATIC', 'POL',
  'ATOM', 'ICP', 'ETC', 'INJ', 'FET', 'RUNE', 'TIA', 'SEI', 'BONK', 'WIF', 'FLOKI'
]);

// Canonical chat/typo/phonetic shorthand -> normalized semantic token
const CHAT_SHORTHAND_MAP: Record<string, string> = {
  // Banglish time & question words
  ajk: 'ajke',
  ajkr: 'ajke',
  aaj: 'ajke',
  aajke: 'ajke',
  ajke: 'ajke',
  tdy: 'today',
  tday: 'today',
  todayz: 'today',
  klk: 'gotokal',
  gotokl: 'gotokal',
  yestrday: 'yesterday',
  ystrday: 'yesterday',
  ystdy: 'yesterday',
  yestrd: 'yesterday',
  kto: 'koto',
  kt: 'koto',
  kmn: 'kemon',
  kemn: 'kemon',
  kmon: 'kemon',
  hby: 'hobe',
  hbe: 'hobe',
  hye: 'hoise',
  hse: 'hoise',
  hoyce: 'hoise',
  hoice: 'hoise',
  ty: 'tai',
  colce: 'cholche',
  colche: 'cholche',
  cholce: 'cholche',
  choltese: 'cholche',
  chltese: 'cholche',
  chlche: 'cholche',
  coltese: 'cholche',
  dkhao: 'dekhao',
  dkha: 'dekhao',
  dkhw: 'dekhao',
  dkhun: 'dekhao',
  dekhaw: 'dekhao',
  bjhao: 'bujhao',
  bujaw: 'bujhao',
  bujhw: 'bujhao',
  bujhai: 'bujhao',
  aso: 'ache',
  acho: 'ache',
  asen: 'ache',
  acen: 'ache',
  // Domain abbreviations & typos
  indctr: 'indicator',
  indictr: 'indicator',
  indktr: 'indicator',
  indc: 'indicator',
  ind: 'indicator',
  indecator: 'indicator',
  indicater: 'indicator',
  indictor: 'indicator',
  prft: 'profit',
  pft: 'profit',
  prfit: 'profit',
  profet: 'profit',
  proft: 'profit',
  proffit: 'profit',
  lvh: 'labh',
  lav: 'labh',
  laab: 'labh',
  los: 'loss',
  lss: 'loss',
  wr: 'winrate',
  winrat: 'winrate',
  wnrate: 'winrate',
  winrt: 'winrate',
  acuracy: 'accuracy',
  accurcy: 'accuracy',
  actv: 'active',
  activ: 'active',
  acive: 'active',
  opn: 'open',
  runng: 'running',
  runing: 'running',
  smry: 'summary',
  sumry: 'summary',
  smmry: 'summary',
  summry: 'summary',
  sumary: 'summary',
  rprt: 'report',
  rpt: 'report',
  reprt: 'report',
  repor: 'report',
  hsb: 'hisab',
  hisb: 'hisab',
  hishb: 'hisab',
  obstha: 'obostha',
  obsta: 'obostha',
  hlth: 'health',
  helth: 'health',
  heath: 'health',
  thk: 'thik',
  thkmoto: 'thikmoto',
  tkmto: 'thikmoto',
  fka: 'faka',
  slts: 'slots',
  cpcty: 'capacity',
  trgt: 'target',
  trget: 'target',
  tget: 'target',
  kch: 'kache',
  kchkc: 'kachakachi',
  kachakchi: 'kachakachi',
  rsk: 'risk',
  alrt: 'alert',
  cyn: 'coin',
  kyn: 'coin',
  koyn: 'coin',
  koyen: 'coin',
  bst: 'best',
  lvrg: 'leverage',
  lvrge: 'leverage',
  levrg: 'leverage',
  cnflnc: 'confluence',
  conflnc: 'confluence',
  conflu: 'confluence',
  scr: 'score',
  scor: 'score',
  vlm: 'volume',
  volm: 'volume',
  volum: 'volume',
  vwp: 'vwap',
  vwapp: 'vwap',
  stpt: 'supertrend',
  sprtrnd: 'supertrend',
  suprtrnd: 'supertrend',
  sprtnd: 'supertrend',
  bishleshon: 'analysis',
  bisheson: 'analysis'
};

// Canonical words for lightweight bounded edit-distance typo fallback
const FUZZY_CANONICAL_WORDS = [
  'indicator',
  'profit',
  'summary',
  'report',
  'active',
  'health',
  'target',
  'winrate',
  'leverage',
  'confluence',
  'analysis',
  'supertrend',
  'cholche',
  'dekhao',
  'bujhao',
  'kemon',
  'hisab',
  'obostha',
  'gotokal',
  'yesterday',
  'today',
  'capacity',
  'volume',
  'faka',
  'kache',
  'thikmoto',
  'ajke'
];

function boundedLevenshtein(a: string, b: string, maxDist: number): number {
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

/**
 * Normalizes informal chat text, Banglish abbreviations, typos, and repeated characters
 * into canonical tokens while preserving original Bengali script and numbers.
 */
function normalizeChatText(rawQuery: string): string {
  const lower = String(rawQuery || '').toLowerCase().trim();
  if (!lower) return '';
  // Collapse excessive repeated Latin chars (e.g. "plzzz" -> "plz", "proffitt" -> "proffit")
  const tokens = lower
    .split(/[\s,?;:!?'"()]+/)
    .filter(Boolean)
    .map((tok) => {
      // Preserve Bengali tokens and tokens containing digits/slashes (e.g. "10%", "btc/usdt")
      if (/[\u0980-\u09FF0-9/%]/.test(tok)) return tok;
      const squashed = tok.replace(/(.)\1{2,}/g, '$1');
      if (CHAT_SHORTHAND_MAP[squashed]) return CHAT_SHORTHAND_MAP[squashed];
      if (CHAT_SHORTHAND_MAP[tok]) return CHAT_SHORTHAND_MAP[tok];
      // Bounded fuzzy typo fallback for words length >= 4 (never distort short tickers like btc/eth/sol/trx)
      if (/^[a-z]+$/.test(squashed) && squashed.length >= 4 && !STOP_WORDS.has(squashed.toUpperCase()) && !COMMON_BASE_TICKERS.has(squashed.toUpperCase())) {
        const maxDist = squashed.length >= 6 ? 2 : 1;
        let bestWord: string | null = null;
        let bestDist = maxDist + 1;
        for (const canon of FUZZY_CANONICAL_WORDS) {
          const d = boundedLevenshtein(squashed, canon, maxDist);
          if (d < bestDist) {
            bestDist = d;
            bestWord = canon;
          }
        }
        if (bestWord) return bestWord;
      }
      return squashed;
    });
  return tokens.join(' ');
}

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

/**
 * Detects whether the user wrote in pure Bangla script, Banglish (romanized/abbreviated Bangla), or English.
 */
export function detectQueryLanguage(rawQuery: string): AIBotLanguage {
  const q = String(rawQuery || '').trim();
  if (/[\u0980-\u09FF]/.test(q)) {
    return 'BN';
  }
  const lower = q.toLowerCase();
  const banglishRe =
    /\b(ajke|ajk|ajkr|ajker|aaj|aajke|aj|gotokal|gotokl|klk|kalker|kal|koyta|koita|koyti|kotogulo|koto|kto|kt|gulo|gula|guli|hoise|hoyse|hoiche|hoyeche|hoilo|holo|hoye|hoy|hoyce|hoice|hye|hse|hbe|hby|hobe|kore|korlo|korche|korse|koro|diche|dise|dilo|dibe|dilen|diyechilo|diyesilo|dao|daw|ache|ase|aso|acho|asen|acen|nai|nei|keno|kon|sob|shob|baki|cholche|cholse|cholce|colce|colche|choltese|chltese|chlche|chole|cholteche|khula|khola|bondo|bondho|sesh|shesh|soptaho|amake|amar|bol|bolo|bolun|dekhao|dkhao|dkha|dkhw|dkhun|dekhaw|dekhun|bujhao|bjhao|bujhai|bujaw|bujhw|obostha|obosta|obstha|kemon|kmn|kemn|kmon|labh|lav|laab|lvh|hisab|hishab|hsb|hisb|hishb|vul|bhul|beshi|besi|kom|ekhon|mot|mote|ekta|kichu|kisu|thikmoto|thkmoto|tkmto|thik|thk|faka|fka|kache|kch|kachakachi|kchkc|nilo|nile|valo|bhalo|koyen|koyn|kyn|bishleshon|er|tai|ty|vai|bhai|bhaia|bhaiya|apu|ta|te|na|ki)\b/i;
  if (banglishRe.test(lower)) {
    return 'BANGLISH';
  }
  return 'EN';
}

export function getDateFilterKeys(filter: AIBotDateFilter): {
  label: string;
  keys: Set<string> | null;
  bnLabel: string;
  banglishLabel: string;
} {
  const nowMs = Date.now();
  const DAY_MS = 24 * 60 * 60 * 1000;
  if (filter === 'TODAY') {
    const k = getDhakaDateKey(nowMs);
    return { label: `Today (${k})`, bnLabel: `আজকে (${k})`, banglishLabel: `ajke (${k})`, keys: new Set([k]) };
  }
  if (filter === 'YESTERDAY') {
    const k = getDhakaDateKey(nowMs - DAY_MS);
    return { label: `Yesterday (${k})`, bnLabel: `গতকাল (${k})`, banglishLabel: `gotokal (${k})`, keys: new Set([k]) };
  }
  if (filter === 'LAST_7_DAYS') {
    const set = new Set<string>();
    for (let i = 0; i < 7; i++) {
      set.add(getDhakaDateKey(nowMs - i * DAY_MS));
    }
    return { label: 'Last 7 Days', bnLabel: 'গত ৭ দিন', banglishLabel: 'goto 7 din', keys: set };
  }
  return { label: 'All Time', bnLabel: 'সব সময় (All Time)', banglishLabel: 'all time', keys: null };
}

/**
 * Lightweight 100% free multilingual & typo-tolerant NLU parser (Bangla / Banglish / Chat Shorthand / English)
 * — zero Gemini API calls, zero live network calls.
 */
export function parseMultilingualQuery(
  rawQuery: string,
  fallbackDateFilter: AIBotDateFilter = 'ALL',
  knownSymbols?: Iterable<string>
): ParsedAIBotQuery {
  const q = String(rawQuery || '').trim();
  const rawLower = q.toLowerCase();
  const normalized = normalizeChatText(q);
  const lower = `${rawLower} ${normalized}`.trim();
  const language = detectQueryLanguage(q);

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

  // 1. Date filter detection (Asia/Dhaka) — shorthand & typo tolerant
  let dateFilter: AIBotDateFilter = fallbackDateFilter;
  if (/(গত\s*৭\s*দিন|গত\s*সাত\s*দিন|last\s*7\s*days?|7\s*days?|7\s*din|past\s*7|this\s*week|soptaho|সপ্তাহ|\bwk\b)/i.test(lower)) {
    dateFilter = 'LAST_7_DAYS';
  } else if (/(গতকাল|goto\s*kal|gotokal|gotokl|yesterday|\bklk\b|kalker|কালকের|কাল)/i.test(lower)) {
    dateFilter = 'YESTERDAY';
  } else if (/(আজকের|আজকে|আজ|ajker|ajke|\bajk\b|\bajkr\b|\baaj\b|\baj\b|\btoday\b|\btdy\b)/i.test(lower)) {
    dateFilter = 'TODAY';
  } else if (/(সব\s*সময়|all\s*time|\bsob\s*sl\b|\bshob\s*sl\b|\ball\b|\bsob\b|\bshob\b)/i.test(lower)) {
    if (!/(আজকের|আজকে|আজ|ajker|ajke|\bajk\b|\btoday\b|গতকাল|yesterday|7\s*day|7\s*din)/i.test(lower)) {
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

  // 3. Pair / coin detection — supports Bangla aliases, /USDT pairs, exact tokens, AND Banglish suffixes ("btcte", "solta", "btcr")
  let detectedBase: string | null = null;
  for (const [bnWord, ticker] of Object.entries(BANGLA_AND_ALIAS_COINS)) {
    if (q.includes(bnWord)) {
      detectedBase = ticker;
      break;
    }
  }

  if (!detectedBase) {
    const pairMatch = rawLower.match(/\b([a-z0-9]{2,12})(?:\/usdt|usdt|\/usd)\b/i);
    if (pairMatch?.[1]) {
      const candidate = pairMatch[1].toUpperCase();
      if (!STOP_WORDS.has(candidate) && !/^\d+$/.test(candidate)) {
        detectedBase = candidate;
      }
    }
  }

  if (!detectedBase) {
    const tokens = q.split(/[\s,?;:!?'"()]+/).filter(Boolean);
    for (const tok of tokens) {
      const upper = tok.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!upper || upper.length < 2 || upper.length > 12) continue;
      if (STOP_WORDS.has(upper)) continue;
      if (/^\d+$/.test(upper)) continue;

      const baseCandidate = upper.endsWith('USDT') && upper.length > 4 ? upper.slice(0, -4) : upper;
      if (!STOP_WORDS.has(baseCandidate) && (knownBaseSet.has(baseCandidate) || COMMON_BASE_TICKERS.has(baseCandidate))) {
        detectedBase = baseCandidate;
        break;
      }

      // Banglish attached suffix stripping: e.g. "btcte" -> "BTC", "solta" -> "SOL", "btcr" -> "BTC", "ethke" -> "ETH"
      const suffixMatch = upper.match(/^([A-Z0-9]{2,10})(?:TE|TA|ER|KE|RA|R)$/);
      if (suffixMatch?.[1]) {
        const stripped = suffixMatch[1];
        if (!STOP_WORDS.has(stripped) && (knownBaseSet.has(stripped) || COMMON_BASE_TICKERS.has(stripped))) {
          detectedBase = stripped;
          break;
        }
      }
    }
  }

  const symbol = detectedBase ? `${detectedBase}USDT` : null;
  const pairLabel = detectedBase ? `${detectedBase}/USDT` : null;

  // 4. Semantic Multilingual Intent Detection (normalized + raw so shorthand/typos always hit the right intent)
  let intent: AIBotIntentType = 'PORTFOLIO_SUMMARY';
  const asksBotHealth = /(bot\s*health|bot\s*thik|thikmoto|cap\s*(?:koto|faka|full|status|limit)?|koto\s*faka|faka\s*(?:slot|ache|ase)?|slot\s*faka|free\s*slot|capacity|health\s*check|is\s*bot\s*working|bot\s*(?:running|cholche|kemon|hobe|status)|বট\s*হেলথ|বট\s*ঠিক|ঠিকমতো|ফাঁকা|ফাকা\s*স্লট|ক্যাপাসিটি|স্লট\s*কয়টা)/i.test(lower);
  const asksTargetProgress = /(near\s*10|near\s*tp|close\s*to\s*10|target\s*progress|risk\s*alert|near\s*sl|close\s*to\s*sl|10\s*%?\s*(?:er|এর)?\s*(?:kache|kachakachi|কাছে|কাছাকাছি)|sl\s*(?:er|এর)?\s*(?:kache|kachakachi|কাছে|কাছাকাছি)|রিস্ক\s*অ্যালার্ট|টার্গেট\s*প্রগ্রেস)/i.test(lower);
  const asksTopCoins = /(top\s*coin|best\s*coin|kon\s*coin|winning\s*coin|profit\s*coin|টপ\s*কয়েন|বেস্ট\s*কয়েন|কোন\s*কয়েন|সেরা\s*কয়েন)/i.test(lower);
  const asksIndicatorProfit = /(kon\s*indicator.*(profit|win|valo|bhalo|best|labh)|best\s*indicator|top\s*indicator|indicator\s*(analysis|bishleshon|compare|stats|performance|dekhao|bujhao)|ইন্ডিকেটর\s*বিশ্লেষণ|কোন\s*ইন্ডিকেটর.*(লাভ|প্রফিট|ভালো|সেরা|উইন)|সেরা\s*ইন্ডিকেটর)/i.test(lower);
  const asksCoinIndicator = /(indicator|ইন্ডিকেটর|keno\s*entry|entry\s*nilo|কেন\s*এন্ট্রি|\badx\b|\brsi\b|\bema\b|\bvwap\b|\batr\b|\bmtf\b|confluence|veto|volume|ভলিউম)/i.test(lower);
  const asksBlame = /(kon\s*indicator|which\s*indicator|top\s*wrong|wrong\s*indicator|culprit|blame|beshi\s*vul|beshi\s*bhul|besi\s*vul|koto\s*bar\s*vul|vul\s*info|vul\s*information|diyechilo|diyesilo|কোন\s*ইন্ডিকেটর|বেশি\s*ভুল|ভুল\s*ইন্ডিকেটর|ভুল\s*তথ্য|ভুল\s*দিয়েছে|ভুল\s*দিছে|কত\s*বার\s*ভুল)/i.test(lower);
  const asksSlAudit = /(sl\s*report|sl\s*audit|audit\s*report|forensic|postmortem|post-mortem|sob\s*sl|all\s*sl|SL\s*রিপোর্ট|অডিট|ফরেনসিক|পোস্ট-মর্টেম)/i.test(lower);
  const asksActive = /(active|open\s*trade|running|ongoing|cholche|cholse|chole|cholteche|khula|khola|সক্রিয়|সক্রিয়|চলছে|চলমান|ওপেন|অ্যাক্টিভ|একটিভ|খোলা)/i.test(lower);
  const asksWinRate = /(win\s*rate|winrate|accuracy|success\s*rate|hit\s*rate|win\s*%|উইন\s*রেট|অ্যাকিউরেসি|সাকসেস\s*রেট|পার্সেন্ট)/i.test(lower);
  const asksProfit = /(profit|win\b|wins\b|won\b|gain|gains|\btp\b|10\s*%|labh|লাভ|প্রফিট|উইন|জিতেছে|জিতছে|জিতসি)/i.test(lower);
  const asksLoss = /(loss|lose|lost|\bsl\b|stop\s*loss|stopped|লস|হার|হেরেছে|স্টপ\s*লস)/i.test(lower);
  const asksAnyIndicatorWord = /(indicator|ইন্ডিকেটর)/i.test(lower);
  const asksSummary = /(summary|status|stats|overview|hisab|hishab|obostha|obosta|kemon|report|total|mot\b|hobe|dekhao|bujhao|মোট|সামারি|অবস্থা|কেমন|হিসাব|রিপোর্ট)/i.test(lower);

  if (asksBotHealth && !symbol) {
    intent = 'BOT_HEALTH';
  } else if (asksTargetProgress) {
    intent = 'TARGET_PROGRESS';
  } else if (asksTopCoins && !symbol) {
    intent = 'TOP_COINS';
  } else if (symbol && asksCoinIndicator) {
    intent = 'COIN_INDICATOR';
  } else if (symbol) {
    intent = 'PAIR_POSTMORTEM';
  } else if (asksIndicatorProfit || (asksAnyIndicatorWord && !asksBlame && !indicatorFilter)) {
    intent = 'INDICATOR_ANALYSIS';
  } else if (asksBlame || (indicatorFilter && !symbol)) {
    intent = 'INDICATOR_BLAME';
  } else if (asksSlAudit) {
    intent = 'ALL_SL_AUDIT';
  } else if (asksActive) {
    intent = 'ACTIVE_COUNT';
  } else if (asksWinRate) {
    intent = 'WIN_RATE_SUMMARY';
  } else if (asksProfit && !asksLoss) {
    intent = 'PROFIT_SUMMARY';
  } else if (asksLoss && !asksProfit) {
    intent = 'LOSS_SUMMARY';
  } else if (asksSummary) {
    intent = 'PORTFOLIO_SUMMARY';
  } else if (asksProfit && asksLoss) {
    intent = 'PORTFOLIO_SUMMARY';
  } else {
    intent = 'PORTFOLIO_SUMMARY';
  }

  return {
    rawQuery: q,
    language,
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
  updatedAt: string;
  entryPrice: number;
  livePrice: number;
  slPrice: number;
  leverage: number;
  score: number;
  roiPct: number;
  maePct: number;
  mfePct: number;
  hit10PctRoi: boolean;
  slHitBefore10: boolean;
  isActive: boolean;
  archived: boolean;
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
  const livePrice = Number(raw.live_price ?? raw.currentPrice ?? raw.lastPrice ?? 0) || 0;
  const slPrice = Number(row.sl_price ?? raw.stopLossPrice ?? 0) || 0;
  const leverage = Math.max(1, Number(row.leverage ?? raw.leverageNum ?? 10) || 10);
  const score = Number(row.score ?? raw.confluenceScore ?? raw.score ?? 0) || 0;
  const hasFeeAdjustedRoi = raw.net_roi_pct !== undefined || raw.fee_roi_pct !== undefined;
  let roiPct = 0;
  if (hasFeeAdjustedRoi) {
    roiPct = Number(raw.net_roi_pct ?? row.roi_pct ?? raw.closedRoiPct ?? raw.stoppedOutRoiPct ?? 0) || 0;
  } else {
    const rawStoredRoi = Number(row.roi_pct ?? raw.closedRoiPct ?? raw.stoppedOutRoiPct ?? 0) || 0;
    if (rawStoredRoi !== 0) {
      roiPct = Number((rawStoredRoi - ROUND_TRIP_FEE_RATE * leverage * 100).toFixed(2));
    } else if (livePrice > 0 && entryPrice > 0) {
      const moveFrac =
        direction === 'LONG' ? (livePrice - entryPrice) / entryPrice : (entryPrice - livePrice) / entryPrice;
      roiPct = Number(((moveFrac - ROUND_TRIP_FEE_RATE) * leverage * 100).toFixed(2));
    }
  }
  const maePct = Number(row.mae_pct ?? raw.mae_pct ?? 0) || 0;
  const mfePct = Number(row.mfe_pct ?? raw.mfe_pct ?? 0) || 0;
  const archived = Boolean(row.archived || raw.archived || raw.frozen || status === 'CLOSED' || status === 'SL HIT' || status === 'STOPPED OUT');
  const isActive = !archived && status !== 'CLOSED' && status !== 'SL HIT' && status !== 'STOPPED OUT';

  // Locked +5.5% NET ROI milestone & BE_LOCK checks (must NEVER classify wins or BE locks as SL Loss!)
  const lockedStatus = String(raw.lockedStatus || raw.locked_status || '').toUpperCase();
  const summaryBucketRaw = String(raw.summary_bucket || '').toUpperCase();
  const hit10PctRoi = Boolean(
    raw.hit_10_pct_roi === true ||
      raw.is_ten_percent_win === true ||
      summaryBucketRaw === 'ROI_10_PLUS' ||
      summaryBucketRaw === 'ROI_5_PLUS' ||
      lockedStatus === 'WIN_10_ROI' ||
      roiPct >= 5.5 ||
      mfePct >= 5.5
  );
  const closedByBeLock = Boolean(
    !hit10PctRoi &&
      (raw.closedByBeLock === true ||
        summaryBucketRaw === 'BE_LOCK' ||
        summaryBucketRaw === 'BREAKEVEN' ||
        status.includes('BE LOCK'))
  );

  const rawSlHit = closedByBeLock
    ? false
    : Boolean(
        raw.sl_hit_before_10 === true ||
          summaryBucketRaw === 'LOSS' ||
          summaryBucketRaw === 'SL_5_NET' ||
          summaryBucketRaw === 'SL_8_NET' ||
          status === 'SL HIT' ||
          status === 'STOPPED OUT' ||
          raw.sl_hit === true ||
          raw.stoppedOut === true
      );

  const slHitBefore10 = !hit10PctRoi && !closedByBeLock && rawSlHit;
  const summaryBucket: SummaryBucket | '' = hit10PctRoi
    ? summaryBucketRaw === 'ROI_5_PLUS'
      ? 'ROI_5_PLUS'
      : 'ROI_10_PLUS'
    : closedByBeLock
    ? 'BE_LOCK'
    : slHitBefore10
    ? summaryBucketRaw === 'SL_8_NET'
      ? 'SL_8_NET'
      : summaryBucketRaw === 'SL_5_NET'
      ? 'SL_5_NET'
      : 'LOSS'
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
    updatedAt: String(row.updated_at || raw.updated_at || row.created_at || ''),
    entryPrice,
    livePrice,
    slPrice,
    leverage,
    score,
    roiPct,
    maePct,
    mfePct,
    hit10PctRoi,
    slHitBefore10,
    isActive,
    archived,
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
      ? `সর্বোচ্চ +${trade.mfePct.toFixed(1)}% MFE উঠেছিল, কিন্তু +5.5% ROI লক করার আগেই SL হিট করেছে`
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

function formatRelativeAge(isoStr: string | null, lang: AIBotLanguage): string {
  if (!isoStr) {
    return lang === 'BN' ? 'কোনো ডাটা নেই' : lang === 'BANGLISH' ? 'kono data nei' : 'No data';
  }
  const ts = Date.parse(isoStr);
  if (!Number.isFinite(ts) || ts <= 0) {
    return lang === 'BN' ? 'অজানা সময়' : lang === 'BANGLISH' ? 'ojana somoy' : 'Unknown';
  }
  const diffMs = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) {
    return lang === 'BN' ? 'এইমাত্র' : lang === 'BANGLISH' ? 'eimatro' : 'Just now';
  }
  if (mins < 60) {
    return lang === 'BN' ? `${mins} মিনিট আগে` : lang === 'BANGLISH' ? `${mins} min age` : `${mins}m ago`;
  }
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    return lang === 'BN' ? `${hours} ঘণ্টা আগে` : lang === 'BANGLISH' ? `${hours} ghonta age` : `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  return lang === 'BN' ? `${days} দিন আগে` : lang === 'BANGLISH' ? `${days} din age` : `${days}d ago`;
}

function buildTargetAlertTrade(trade: NormalizedDbTrade): TargetAlertTrade {
  let slProgressPct = 0;
  let distanceToSlPct = 0;
  if (trade.livePrice > 0 && trade.entryPrice > 0 && trade.slPrice > 0) {
    const totalSlDist = Math.abs(trade.entryPrice - trade.slPrice);
    const adverse =
      trade.direction === 'LONG' ? trade.entryPrice - trade.livePrice : trade.livePrice - trade.entryPrice;
    if (totalSlDist > 0) {
      slProgressPct = Math.max(0, Math.min(100, (adverse / totalSlDist) * 100));
    }
    distanceToSlPct = (Math.abs(trade.livePrice - trade.slPrice) / trade.livePrice) * 100;
  } else if (trade.roiPct < 0) {
    slProgressPct = Math.min(100, Math.abs(trade.roiPct) * 5);
  }

  let kind: TargetAlertTrade['kind'] = 'ACTIVE';
  if (trade.roiPct >= 3.2 && trade.roiPct < 5.5) {
    kind = 'NEAR_TP10';
  } else if (slProgressPct >= 60 || trade.roiPct <= -5.5 || (slProgressPct >= 45 && distanceToSlPct > 0 && distanceToSlPct <= 0.6)) {
    kind = 'NEAR_SL';
  }

  return {
    id: trade.id,
    pair: trade.pair,
    symbol: trade.symbol,
    direction: trade.direction,
    leverage: trade.leverage,
    timeframe: trade.timeframe,
    entryPrice: trade.entryPrice,
    livePrice: trade.livePrice || trade.entryPrice,
    slPrice: trade.slPrice,
    netRoiPct: Number(trade.roiPct.toFixed(2)),
    distanceToSlPct: Number(distanceToSlPct.toFixed(2)),
    slProgressPct: Number(slProgressPct.toFixed(1)),
    kind
  };
}

function buildLeverageBreakdown(trades: NormalizedDbTrade[]): LeverageBreakdownItem[] {
  const buckets = new Set<number>([5, 10, 15, 20, 30, 50]);
  for (const t of trades) {
    if (Number.isFinite(t.leverage) && t.leverage > 0) {
      buckets.add(Math.round(t.leverage));
    }
  }
  const list: LeverageBreakdownItem[] = Array.from(buckets)
    .sort((a, b) => a - b)
    .map((lev) => {
      const subset = trades.filter((t) => Math.round(t.leverage) === lev);
      const wins = subset.filter((t) => t.hit10PctRoi).length;
      const losses = subset.filter((t) => !t.hit10PctRoi && t.slHitBefore10).length;
      const active = subset.filter((t) => t.isActive).length;
      const closed = subset.filter((t) => t.archived).length;
      const decided = wins + losses;
      const winRatePct = decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : 0;
      const totalNetRoiPct = Number(subset.reduce((acc, t) => acc + (Number.isFinite(t.roiPct) ? t.roiPct : 0), 0).toFixed(2));
      const avgNetRoiPct = subset.length > 0 ? Number((totalNetRoiPct / subset.length).toFixed(2)) : 0;
      return {
        leverage: lev,
        total: subset.length,
        active,
        closed,
        wins,
        losses,
        winRatePct,
        totalNetRoiPct,
        avgNetRoiPct,
        isBest: false
      };
    })
    .filter((row) => row.total > 0 || [5, 10, 15, 20, 30, 50].includes(row.leverage));

  const ranked = list
    .filter((r) => r.wins > 0)
    .sort((a, b) => b.wins - a.wins || b.winRatePct - a.winRatePct || b.totalNetRoiPct - a.totalNetRoiPct);
  if (ranked[0]) {
    const target = list.find((r) => r.leverage === ranked[0].leverage);
    if (target) target.isBest = true;
  }
  return list;
}

function buildBotHealthInfo(allTrades: NormalizedDbTrade[], lang: AIBotLanguage): BotHealthInfo {
  const activeCount = allTrades.filter((t) => t.isActive).length;
  const freeSlots = MAX_ACTIVE_TRADES > 0 ? Math.max(0, MAX_ACTIVE_TRADES - activeCount) : 0;
  const filledPct = MAX_ACTIVE_TRADES > 0 ? Number(Math.min(100, (activeCount / MAX_ACTIVE_TRADES) * 100).toFixed(1)) : 0;

  const sortedByCreated = [...allTrades].sort(
    (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
  );
  const sortedByUpdated = [...allTrades].sort(
    (a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)
  );
  const latestCreated = sortedByCreated[0] || null;
  const latestUpdated = sortedByUpdated[0] || null;
  const latestUpdateMs = latestUpdated ? Date.parse(latestUpdated.updatedAt) || 0 : 0;
  const ageMins = latestUpdateMs > 0 ? Math.max(0, (Date.now() - latestUpdateMs) / 60_000) : Number.POSITIVE_INFINITY;

  const healthStatus: BotHealthInfo['healthStatus'] =
    allTrades.length === 0 ? 'NO_DATA' : ageMins <= 120 ? 'HEALTHY' : 'IDLE';

  return {
    activeCount,
    maxActiveTrades: MAX_ACTIVE_TRADES,
    freeSlots,
    filledPct,
    latestSignalAt: latestCreated?.createdAt || null,
    latestSignalPair: latestCreated?.pair || null,
    latestSignalAgeText: formatRelativeAge(latestCreated?.createdAt || null, lang),
    latestUpdateAt: latestUpdated?.updatedAt || null,
    latestUpdateAgeText: formatRelativeAge(latestUpdated?.updatedAt || null, lang),
    totalSavedSignals: allTrades.length,
    healthStatus
  };
}

function parseNumFromText(text: string, re: RegExp): number | null {
  const m = text.match(re);
  if (!m?.[1]) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function extractTradeNumericIndicators(trade: NormalizedDbTrade): {
  adx: number | null;
  rsi: number | null;
  confluence: number | null;
  volRatio: number | null;
} {
  const snap = trade.superTenSnapshot || {};
  const raw = trade.rawData || {};
  const reason = trade.reasonBreakdown || '';

  const adxRaw = Number(snap.tr_adx?.adx ?? raw.adx ?? raw.adx14);
  const adx = Number.isFinite(adxRaw) && adxRaw > 0 ? adxRaw : parseNumFromText(reason, /\bADX[:\s=]*([0-9]+(?:\.[0-9]+)?)/i);

  const rsiRaw = Number(snap.osc_rsi_14?.rsi ?? raw.rsi ?? raw.rsi14);
  const rsi = Number.isFinite(rsiRaw) && rsiRaw > 0 ? rsiRaw : parseNumFromText(reason, /\bRSI[:\s=]*([0-9]+(?:\.[0-9]+)?)/i);

  const confRaw = Number(trade.score || raw.confluenceScore || raw.score);
  const confluence = Number.isFinite(confRaw) && confRaw > 0 ? confRaw : null;

  const volRaw = Number(snap.ml_btc_dump_guard?.vol_ratio ?? raw.volumeRatio ?? raw.vol_ratio);
  const volRatio = Number.isFinite(volRaw) && volRaw > 0 ? volRaw : parseNumFromText(reason, /\bVOL(?:UME)?[:\s=]*([0-9]+(?:\.[0-9]+)?)x?/i);

  return { adx, rsi, confluence, volRatio };
}

function buildIndicatorComparison(trades: NormalizedDbTrade[]): IndicatorComparisonStats {
  let adxSum = 0;
  let adxCount = 0;
  let rsiSum = 0;
  let rsiCount = 0;
  let confSum = 0;
  let confCount = 0;
  let volSum = 0;
  let volCount = 0;

  for (const t of trades) {
    const vals = extractTradeNumericIndicators(t);
    if (vals.adx !== null) {
      adxSum += vals.adx;
      adxCount++;
    }
    if (vals.rsi !== null) {
      rsiSum += vals.rsi;
      rsiCount++;
    }
    if (vals.confluence !== null) {
      confSum += vals.confluence;
      confCount++;
    }
    if (vals.volRatio !== null) {
      volSum += vals.volRatio;
      volCount++;
    }
  }

  return {
    sampleCount: trades.length,
    avgAdx: adxCount > 0 ? Number((adxSum / adxCount).toFixed(1)) : null,
    avgRsi: rsiCount > 0 ? Number((rsiSum / rsiCount).toFixed(1)) : null,
    avgConfluence: confCount > 0 ? Number((confSum / confCount).toFixed(1)) : null,
    avgVolRatio: volCount > 0 ? Number((volSum / volCount).toFixed(2)) : null,
    adxCount,
    rsiCount,
    confluenceCount: confCount,
    volCount
  };
}

function buildIndicatorAnalysisSummary(winsPool: NormalizedDbTrade[], lossesPool: NormalizedDbTrade[]): IndicatorAnalysisSummary {
  const wins = buildIndicatorComparison(winsPool);
  const losses = buildIndicatorComparison(lossesPool);

  const fmtVal = (v: number | null, suffix = '') => (v === null ? 'N/A' : `${v}${suffix}`);

  const winAdx = wins.avgAdx;
  const lossAdx = losses.avgAdx;
  const winConf = wins.avgConfluence;
  const lossConf = losses.avgConfluence;

  const bnParts: string[] = [];
  const bgParts: string[] = [];
  const enParts: string[] = [];

  if (winAdx !== null && lossAdx !== null) {
    bnParts.push(`জেতা ট্রেডে গড় ADX ${fmtVal(winAdx)} বনাম লস ট্রেডে ${fmtVal(lossAdx)}`);
    bgParts.push(`win trade e avg ADX ${fmtVal(winAdx)} vs loss e ${fmtVal(lossAdx)}`);
    enParts.push(`Winning avg ADX ${fmtVal(winAdx)} vs SL avg ${fmtVal(lossAdx)}`);
  }
  if (wins.avgRsi !== null || losses.avgRsi !== null) {
    bnParts.push(`গড় RSI: উইন ${fmtVal(wins.avgRsi)} বনাম লস ${fmtVal(losses.avgRsi)}`);
    bgParts.push(`avg RSI: win ${fmtVal(wins.avgRsi)} vs loss ${fmtVal(losses.avgRsi)}`);
    enParts.push(`Avg RSI: win ${fmtVal(wins.avgRsi)} vs loss ${fmtVal(losses.avgRsi)}`);
  }
  if (winConf !== null || lossConf !== null) {
    bnParts.push(`গড় Confluence: উইন ${fmtVal(winConf)} বনাম লস ${fmtVal(lossConf)}`);
    bgParts.push(`avg Confluence: win ${fmtVal(winConf)} vs loss ${fmtVal(lossConf)}`);
    enParts.push(`Avg Confluence: win ${fmtVal(winConf)} vs loss ${fmtVal(lossConf)}`);
  }

  return {
    wins,
    losses,
    insightBn: bnParts.length > 0 ? `${bnParts.join(' | ')}।` : 'তুলনা করার জন্য পর্যাপ্ত সংরক্ষিত ইন্ডিকেটর ডাটা এখনো নেই।',
    insightBanglish: bgParts.length > 0 ? `${bgParts.join(' | ')}.` : 'Compare korar jonno porjapto saved indicator data ekhono nei.',
    insightEn: enParts.length > 0 ? `${enParts.join(' | ')}.` : 'Not enough saved indicator snapshots yet to compare wins vs losses.'
  };
}

function buildCoinIndicatorDetail(trade: NormalizedDbTrade): CoinIndicatorDetail {
  const snap = trade.superTenSnapshot || {};
  const raw = trade.rawData || {};
  const vals = extractTradeNumericIndicators(trade);

  const adxSummary = String(snap.tr_adx?.summary || '').trim();
  const rsiSummary = String(snap.osc_rsi_14?.summary || '').trim();
  const emaText = String(snap.legacy_ema_ribbon?.summary || raw.emaSummary || raw.ema || '').trim() || (trade.reasonBreakdown.match(/EMA[^·|•,]*/i)?.[0]?.trim() || '—');
  const vwapObj = snap.of_session_vwap;
  const vwapText = vwapObj
    ? `${vwapObj.summary || vwapObj.signal || 'Saved'}${Number.isFinite(Number(vwapObj.z_score)) ? ` (z: ${Number(vwapObj.z_score).toFixed(2)})` : ''}`
    : String(raw.vwap || '').trim() || '—';
  const atrNum = Number(snap.tr_supertrend?.distance_in_atr ?? raw.distance_in_atr ?? raw.atr);
  const atrText = Number.isFinite(atrNum) && atrNum > 0
    ? `${atrNum.toFixed(2)} ATR`
    : String(raw.atr || '').trim() || '—';
  const volumeText = vals.volRatio !== null
    ? `${vals.volRatio.toFixed(2)}x`
    : String(snap.ml_btc_dump_guard?.summary || raw.volume || '').trim() || '—';
  const mtfText = String(snap.smc_mtf_align?.summary || snap.smc_mtf_align?.aligned || raw.mtf || '').trim() || '—';

  const vetoList: string[] = [];
  if (Array.isArray(raw.veto_reasons)) {
    vetoList.push(...raw.veto_reasons.map((x: unknown) => String(x || '').trim()).filter(Boolean));
  } else if (Array.isArray(raw.vetoReasons)) {
    vetoList.push(...raw.vetoReasons.map((x: unknown) => String(x || '').trim()).filter(Boolean));
  } else if (typeof raw.veto_reason === 'string' && raw.veto_reason.trim()) {
    vetoList.push(raw.veto_reason.trim());
  } else if (typeof raw.veto === 'string' && raw.veto.trim()) {
    vetoList.push(raw.veto.trim());
  }
  if (snap.ml_btc_dump_guard?.state && String(snap.ml_btc_dump_guard.state).toUpperCase() !== 'CLEAR') {
    vetoList.push(`BTC Guard: ${snap.ml_btc_dump_guard.state}${snap.ml_btc_dump_guard.reason ? ` (${snap.ml_btc_dump_guard.reason})` : ''}`);
  }

  const statusLabel = trade.hit10PctRoi
    ? '+5.5% NET PROFIT'
    : trade.summaryBucket === 'BE_LOCK'
    ? 'BE LOCKED (+0.2% NET)'
    : trade.slHitBefore10
    ? 'SL HIT'
    : trade.isActive
    ? 'ACTIVE'
    : trade.status || 'CLOSED';

  const hasRawIndicators = Boolean(
    vals.adx !== null ||
      vals.rsi !== null ||
      vals.confluence !== null ||
      trade.superTenSnapshot ||
      trade.reasonBreakdown
  );

  return {
    pair: trade.pair,
    symbol: trade.symbol,
    direction: trade.direction,
    leverage: trade.leverage,
    timeframe: trade.timeframe,
    statusLabel,
    netRoiPct: Number(trade.roiPct.toFixed(2)),
    entryPrice: trade.entryPrice,
    livePrice: trade.livePrice || trade.entryPrice,
    slPrice: trade.slPrice,
    adx: vals.adx !== null ? Number(vals.adx.toFixed(1)) : null,
    adxSummary,
    rsi: vals.rsi !== null ? Number(vals.rsi.toFixed(1)) : null,
    rsiSummary,
    emaText,
    vwapText,
    atrText,
    volumeText,
    mtfText,
    confluenceScore: vals.confluence !== null ? Number(vals.confluence.toFixed(1)) : null,
    vetoReasons: vetoList,
    reasonBreakdown: trade.reasonBreakdown,
    hasRawIndicators
  };
}

function buildTopCoins(trades: NormalizedDbTrade[]): TopCoinItem[] {
  const map = new Map<string, NormalizedDbTrade[]>();
  for (const t of trades) {
    const arr = map.get(t.symbol) || [];
    arr.push(t);
    map.set(t.symbol, arr);
  }
  return Array.from(map.entries())
    .map(([symbol, list]) => {
      const wins = list.filter((t) => t.hit10PctRoi).length;
      const losses = list.filter((t) => !t.hit10PctRoi && t.slHitBefore10).length;
      const active = list.filter((t) => t.isActive).length;
      const decided = wins + losses;
      const winRatePct = decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : 0;
      const totalNetRoiPct = Number(list.reduce((acc, t) => acc + (Number.isFinite(t.roiPct) ? t.roiPct : 0), 0).toFixed(2));
      const avgNetRoiPct = list.length > 0 ? Number((totalNetRoiPct / list.length).toFixed(2)) : 0;
      return {
        symbol,
        pair: formatPairFromSymbol(symbol),
        total: list.length,
        wins,
        losses,
        active,
        winRatePct,
        totalNetRoiPct,
        avgNetRoiPct
      };
    })
    .sort((a, b) => b.wins - a.wins || b.totalNetRoiPct - a.totalNetRoiPct || b.winRatePct - a.winRatePct)
    .slice(0, 8);
}

function buildCoinHealthSummary(symbol: string, allTrades: NormalizedDbTrade[]): CoinHealthSummary | null {
  const list = allTrades
    .filter((t) => t.symbol === symbol)
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  if (list.length === 0) return null;

  const active = list.find((t) => t.isActive) || null;
  const wins = list.filter((t) => t.hit10PctRoi).length;
  const losses = list.filter((t) => !t.hit10PctRoi && t.slHitBefore10).length;
  const activeCount = list.filter((t) => t.isActive).length;
  const decided = wins + losses;
  const winRatePct = decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : 0;
  const totalNetRoiPct = Number(list.reduce((acc, t) => acc + (Number.isFinite(t.roiPct) ? t.roiPct : 0), 0).toFixed(2));
  const avgNetRoiPct = Number((totalNetRoiPct / list.length).toFixed(2));

  return {
    symbol,
    pair: formatPairFromSymbol(symbol),
    isActive: Boolean(active),
    activeTrade: active ? buildTargetAlertTrade(active) : null,
    totalTrades: list.length,
    wins,
    losses,
    activeCount,
    winRatePct,
    totalNetRoiPct,
    avgNetRoiPct,
    latestIndicators: buildCoinIndicatorDetail(active || list[0])
  };
}

function buildNaturalReply(params: {
  parsed: ParsedAIBotQuery;
  dateLabel: string;
  dateBnLabel: string;
  dateBanglishLabel: string;
  stats: AIBotLiveStats;
  filteredPool: NormalizedDbTrade[];
  allActiveTrades: NormalizedDbTrade[];
  nearTpTrades: TargetAlertTrade[];
  nearSlTrades: TargetAlertTrade[];
  leverageBreakdown: LeverageBreakdownItem[];
  botHealth: BotHealthInfo;
  indicatorAnalysis: IndicatorAnalysisSummary;
  coinHealth: CoinHealthSummary | null;
  topCoins: TopCoinItem[];
  topCulprit?: CulpritLeaderboardItem;
  totalLocked10Excluded: number;
}): string {
  const {
    parsed,
    dateLabel,
    dateBnLabel,
    dateBanglishLabel,
    stats,
    filteredPool,
    allActiveTrades,
    nearTpTrades,
    nearSlTrades,
    leverageBreakdown,
    botHealth,
    indicatorAnalysis,
    coinHealth,
    topCoins,
    topCulprit,
    totalLocked10Excluded
  } = params;
  const lang = parsed.language;
  const periodLabel = lang === 'BN' ? dateBnLabel : lang === 'BANGLISH' ? dateBanglishLabel : dateLabel;
  const winPairs = filteredPool.filter((t) => t.hit10PctRoi).slice(0, 5).map((t) => t.pair);
  const lossPairs = filteredPool.filter((t) => t.slHitBefore10).slice(0, 5).map((t) => t.pair);
  const activePairs = allActiveTrades.slice(0, 6).map((t) => `${t.pair} (${t.direction} ${t.leverage}x)`);
  const bestLev = leverageBreakdown.find((l) => l.isBest);
  const fmtSigned = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;

  if (parsed.intent === 'BOT_HEALTH') {
    const statusTextBn =
      botHealth.healthStatus === 'HEALTHY'
        ? 'সচল ও সুস্থ (Healthy)'
        : botHealth.healthStatus === 'IDLE'
        ? 'নিষ্ক্রিয়/আইডল (নতুন আপডেট দেরিতে)'
        : 'কোনো সিগন্যাল এখনো সেভ হয়নি';
    const statusTextBg =
      botHealth.healthStatus === 'HEALTHY'
        ? 'Healthy / thikmoto cholche'
        : botHealth.healthStatus === 'IDLE'
        ? 'Idle (kisu somoy dhore notun update nei)'
        : 'Kono signal ekhono save hoyni';
    const statusTextEn =
      botHealth.healthStatus === 'HEALTHY'
        ? 'Healthy & synced'
        : botHealth.healthStatus === 'IDLE'
        ? 'Idle (waiting for new scan update)'
        : 'No saved signals yet';
    const latestStr = botHealth.latestSignalAt
      ? `${new Date(botHealth.latestSignalAt).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' })} (${botHealth.latestSignalAgeText})`
      : 'N/A';

    if (lang === 'BN') {
      const capText = botHealth.maxActiveTrades > 0 ? `${botHealth.activeCount}/${botHealth.maxActiveTrades}টি স্লট ব্যবহৃত, ফ্রি আছে ${botHealth.freeSlots}টি` : `${botHealth.activeCount}টি সক্রিয় (আনলিমিটেড)`;
      return `বট হেলথ: ${statusTextBn}। ক্যাপাসিটি: ${capText}। সর্বশেষ সিগন্যাল: ${botHealth.latestSignalPair || '—'} • ${latestStr}।`;
    }
    if (lang === 'BANGLISH') {
      const capText = botHealth.maxActiveTrades > 0 ? `${botHealth.activeCount}/${botHealth.maxActiveTrades} filled, faka slot ${botHealth.freeSlots}ta` : `${botHealth.activeCount} active (Unlimited)`;
      return `Bot health: ${statusTextBg}. Cap: ${capText}. Latest signal: ${botHealth.latestSignalPair || '—'} • ${latestStr}.`;
    }
    const capText = botHealth.maxActiveTrades > 0 ? `${botHealth.activeCount}/${botHealth.maxActiveTrades} slots filled (${botHealth.freeSlots} free)` : `${botHealth.activeCount} active (Unlimited)`;
    return `Bot Health: ${statusTextEn}. Capacity: ${capText}. Latest saved signal: ${botHealth.latestSignalPair || '—'} at ${latestStr} (Asia/Dhaka).`;
  }

  if (parsed.intent === 'TARGET_PROGRESS') {
    const tpSample = nearTpTrades.slice(0, 4).map((t) => `${t.pair} (${fmtSigned(t.netRoiPct)})`).join(', ');
    const slSample = nearSlTrades.slice(0, 4).map((t) => `${t.pair} (${fmtSigned(t.netRoiPct)})`).join(', ');
    if (lang === 'BN') {
      return `টার্গেট প্রগ্রেস ও রিস্ক অ্যালার্ট: +5.5% এর কাছে (+3.2% থেকে +5.4%) আছে ${nearTpTrades.length}টি ট্রেড${tpSample ? ` (${tpSample})` : ''}। SL এর কাছাকাছি ঝুঁকিতে আছে ${nearSlTrades.length}টি ট্রেড${slSample ? ` (${slSample})` : ''}।`;
    }
    if (lang === 'BANGLISH') {
      return `Target progress & risk alert: +5.5% er kache (+3.2% to +5.4%) ache ${nearTpTrades.length}ta trade${tpSample ? ` (${tpSample})` : ''}. SL er kache risk e ache ${nearSlTrades.length}ta trade${slSample ? ` (${slSample})` : ''}.`;
    }
    return `Target Progress & Risk Alerts: ${nearTpTrades.length} active trade${nearTpTrades.length === 1 ? '' : 's'} near +5.5% net profit (+3.2% to +5.4%)${tpSample ? ` (${tpSample})` : ''}. ${nearSlTrades.length} active trade${nearSlTrades.length === 1 ? '' : 's'} nearing Stop Loss${slSample ? ` (${slSample})` : ''}.`;
  }

  if (parsed.intent === 'TOP_COINS') {
    const topStr = topCoins.slice(0, 4).map((c) => `${c.pair} (${c.wins}W/${c.losses}L, ${fmtSigned(c.totalNetRoiPct)})`).join(', ');
    if (lang === 'BN') {
      return topCoins.length > 0
        ? `${periodLabel}-এর টপ কয়েন (+5.5% নেট প্রফিট অনুযায়ী): ${topStr}।`
        : `${periodLabel}-এ কোনো কয়েনের ডাটা পাওয়া যায়নি।`;
    }
    if (lang === 'BANGLISH') {
      return topCoins.length > 0
        ? `${periodLabel}-er top coin (+5.5% net profit onujayi): ${topStr}.`
        : `${periodLabel}-e kono coin er data pawa jayni.`;
    }
    return topCoins.length > 0
      ? `Top coins for ${periodLabel} by +5.5% Net Wins: ${topStr}.`
      : `No coin records found for ${periodLabel}.`;
  }

  if (parsed.intent === 'INDICATOR_ANALYSIS') {
    if (lang === 'BN') {
      return `ইন্ডিকেটর বিশ্লেষণ (উইন ${indicatorAnalysis.wins.sampleCount}টি বনাম SL লস ${indicatorAnalysis.losses.sampleCount}টি): ${indicatorAnalysis.insightBn}`;
    }
    if (lang === 'BANGLISH') {
      return `Indicator analysis (win ${indicatorAnalysis.wins.sampleCount}ta vs SL loss ${indicatorAnalysis.losses.sampleCount}ta): ${indicatorAnalysis.insightBanglish}`;
    }
    return `Indicator Analysis (${indicatorAnalysis.wins.sampleCount} Target wins vs ${indicatorAnalysis.losses.sampleCount} SL losses): ${indicatorAnalysis.insightEn}`;
  }

  if (parsed.intent === 'COIN_INDICATOR' && parsed.pairLabel) {
    if (!coinHealth || !coinHealth.latestIndicators) {
      if (lang === 'BN') return `${parsed.pairLabel} পেয়ারের কোনো সংরক্ষিত ইন্ডিকেটর ডাটা Supabase signals_history-তে পাওয়া যায়নি।`;
      if (lang === 'BANGLISH') return `${parsed.pairLabel} er kono saved indicator data Supabase signals_history te pawa jayni.`;
      return `No saved indicator data found for ${parsed.pairLabel} in Supabase signals_history.`;
    }
    const ind = coinHealth.latestIndicators;
    const vetoTxt = ind.vetoReasons.length > 0 ? ind.vetoReasons.join(', ') : lang === 'BN' ? 'কোনো veto নেই' : lang === 'BANGLISH' ? 'kono veto nei' : 'None';
    const summaryParts = [
      `ADX: ${ind.adx ?? 'N/A'}`,
      `RSI: ${ind.rsi ?? 'N/A'}`,
      `Score: ${ind.confluenceScore ?? 'N/A'}`,
      `VWAP: ${ind.vwapText}`,
      `ATR: ${ind.atrText}`,
      `Vol: ${ind.volumeText}`,
      `MTF: ${ind.mtfText}`
    ].join(' | ');
    if (lang === 'BN') {
      return `${ind.pair} (${ind.direction} ${ind.leverage}x • ${ind.statusLabel} • নেট ROI: ${fmtSigned(ind.netRoiPct)}) — ${summaryParts} | Veto: ${vetoTxt}।`;
    }
    if (lang === 'BANGLISH') {
      return `${ind.pair} (${ind.direction} ${ind.leverage}x • ${ind.statusLabel} • net ROI: ${fmtSigned(ind.netRoiPct)}) — ${summaryParts} | Veto: ${vetoTxt}.`;
    }
    return `${ind.pair} (${ind.direction} ${ind.leverage}x • ${ind.statusLabel} • Net ROI: ${fmtSigned(ind.netRoiPct)}) — ${summaryParts} | Veto: ${vetoTxt}.`;
  }

  if (parsed.intent === 'ACTIVE_COUNT') {
    const sample = activePairs.length > 0 ? activePairs.join(', ') : '';
    const extraTp = nearTpTrades.length > 0 ? nearTpTrades.length : 0;
    const extraSl = nearSlTrades.length > 0 ? nearSlTrades.length : 0;
    if (lang === 'BN') {
      const capDesc = stats.maxActiveTrades > 0 ? `ক্যাপ: ${stats.activeCount}/${stats.maxActiveTrades}, ফ্রি স্লট: ${stats.freeSlots}টি` : 'ক্যাপ: আনলিমিটেড';
      return `এই মুহূর্তে মোট ${stats.activeCount}টি সক্রিয় ট্রেড চলছে (${capDesc})। +5.5% এর কাছে: ${extraTp}টি, SL রিস্কে: ${extraSl}টি।${sample ? ` চলমান: ${sample}` : ''}`;
    }
    if (lang === 'BANGLISH') {
      const capDesc = stats.maxActiveTrades > 0 ? `cap: ${stats.activeCount}/${stats.maxActiveTrades}, free slot: ${stats.freeSlots}ta` : 'cap: Unlimited';
      return `Ekhon mot ${stats.activeCount}ta active/open trade cholche (${capDesc}). +5.5% er kache: ${extraTp}ta, SL risk e: ${extraSl}ta.${sample ? ` Cholman: ${sample}.` : ''}`;
    }
    const capDesc = stats.maxActiveTrades > 0 ? `${stats.activeCount}/${stats.maxActiveTrades} cap, ${stats.freeSlots} free slots` : 'Unlimited cap';
    return `There are currently ${stats.activeCount} active trades (${capDesc}). Near +5.5%: ${extraTp}, Near SL: ${extraSl}.${sample ? ` Open: ${sample}.` : ''}`;
  }

  if (parsed.intent === 'PROFIT_SUMMARY') {
    const sample = winPairs.length > 0 ? winPairs.join(', ') : '';
    const levPart = bestLev
      ? lang === 'BN'
        ? ` সেরা লিভারেজ: ${bestLev.leverage}x (${bestLev.wins}টি উইন)।`
        : lang === 'BANGLISH'
        ? ` Best leverage: ${bestLev.leverage}x (${bestLev.wins}ta win).`
        : ` Best leverage: ${bestLev.leverage}x (${bestLev.wins} wins).`
      : '';
    if (lang === 'BN') {
      return `${periodLabel}-এ মোট ${stats.win10Count}টি ট্রেড +5.5% NET PROFIT অর্জন করেছে (ফি-অ্যাডজাস্টেড)। গড় নেট ROI: ${fmtSigned(stats.avgNetRoiPct)}, উইন রেট: ${stats.winRatePct.toFixed(1)}%।${levPart}${sample ? ` পেয়ার: ${sample}` : ''}`;
    }
    if (lang === 'BANGLISH') {
      return `${periodLabel}-e mot ${stats.win10Count}ta trade +5.5% NET PROFIT korse (fee-adjusted). Avg net ROI: ${fmtSigned(stats.avgNetRoiPct)}, Win Rate: ${stats.winRatePct.toFixed(1)}%.${levPart}${sample ? ` Pair: ${sample}.` : ''}`;
    }
    return `In ${periodLabel}, ${stats.win10Count} trade${stats.win10Count === 1 ? '' : 's'} hit +5.5% NET PROFIT after fees. Avg Net ROI: ${fmtSigned(stats.avgNetRoiPct)}, Win Rate: ${stats.winRatePct.toFixed(1)}%.${levPart}${sample ? ` Pairs: ${sample}.` : ''}`;
  }

  if (parsed.intent === 'LOSS_SUMMARY') {
    const sample = lossPairs.length > 0 ? lossPairs.join(', ') : '';
    const exclNote =
      totalLocked10Excluded > 0
        ? lang === 'BN'
          ? ` (${totalLocked10Excluded}টি লকড +5.5% প্রফিট ট্রেড লস থেকে বাদ দেওয়া হয়েছে)`
          : lang === 'BANGLISH'
          ? ` (${totalLocked10Excluded}ta locked +5.5% profit trade loss theke bad deya hoyeche)`
          : ` (${totalLocked10Excluded} locked +5.5% net win${totalLocked10Excluded === 1 ? '' : 's'} excluded)`
        : '';
    if (lang === 'BN') {
      return `${periodLabel}-এ +5.5% নেট প্রফিটের আগে ${stats.lossCount}টি ট্রেড SL হিট করেছে${exclNote}। মোট ট্রেড: ${stats.total}টি, +5.5% প্রফিট: ${stats.win10Count}টি।${sample ? ` লস পেয়ার: ${sample}` : ''}`;
    }
    if (lang === 'BANGLISH') {
      return `${periodLabel}-e +5.5% net profit er age ${stats.lossCount}ta trade SL hit korse${exclNote}. Mot trade: ${stats.total}ta, +5.5% profit: ${stats.win10Count}ta.${sample ? ` Loss pair: ${sample}.` : ''}`;
    }
    return `In ${periodLabel}, ${stats.lossCount} trade${stats.lossCount === 1 ? '' : 's'} hit SL before reaching +5.5% net profit${exclNote}. Total trades: ${stats.total}, +5.5% Net Wins: ${stats.win10Count}.${sample ? ` Loss pairs: ${sample}.` : ''}`;
  }

  if (parsed.intent === 'WIN_RATE_SUMMARY') {
    const levPart = bestLev
      ? lang === 'BN'
        ? ` সেরা লিভারেজ: ${bestLev.leverage}x (${bestLev.wins}টি +5.5% উইন)।`
        : lang === 'BANGLISH'
        ? ` Best leverage: ${bestLev.leverage}x (${bestLev.wins}ta +5.5% win).`
        : ` Best leverage: ${bestLev.leverage}x (${bestLev.wins} wins).`
      : '';
    if (lang === 'BN') {
      return `${periodLabel}-এ উইন রেট ${stats.winRatePct.toFixed(1)}% (${stats.win10Count}টি +5.5% নেট প্রফিট বনাম ${stats.lossCount}টি SL লস)। মোট নেট ROI: ${fmtSigned(stats.totalNetRoiPct)}, গড়: ${fmtSigned(stats.avgNetRoiPct)}।${levPart}`;
    }
    if (lang === 'BANGLISH') {
      return `${periodLabel}-e win rate ${stats.winRatePct.toFixed(1)}% (${stats.win10Count}ta +5.5% net profit vs ${stats.lossCount}ta SL loss). Total net ROI: ${fmtSigned(stats.totalNetRoiPct)}, avg: ${fmtSigned(stats.avgNetRoiPct)}.${levPart}`;
    }
    return `For ${periodLabel}, true Win Rate is ${stats.winRatePct.toFixed(1)}% (${stats.win10Count} +5.5% Net Wins vs ${stats.lossCount} SL Losses). Total Net ROI: ${fmtSigned(stats.totalNetRoiPct)}, Avg: ${fmtSigned(stats.avgNetRoiPct)}.${levPart}`;
  }

  if (parsed.intent === 'PAIR_POSTMORTEM' && parsed.pairLabel) {
    if (!coinHealth) {
      if (lang === 'BN') return `${parsed.pairLabel} পেয়ারের কোনো ট্রেড Supabase signals_history-তে পাওয়া যায়নি।`;
      if (lang === 'BANGLISH') return `${parsed.pairLabel} er kono trade Supabase signals_history te pawa jayni.`;
      return `No saved trades for ${parsed.pairLabel} were found in Supabase signals_history.`;
    }
    const activePartBn = coinHealth.activeTrade
      ? `এখন ACTIVE (${coinHealth.activeTrade.direction} ${coinHealth.activeTrade.leverage}x, লাইভ নেট ROI: ${fmtSigned(coinHealth.activeTrade.netRoiPct)})`
      : 'এখন কোনো ACTIVE ট্রেড নেই';
    const activePartBg = coinHealth.activeTrade
      ? `ekhon ACTIVE (${coinHealth.activeTrade.direction} ${coinHealth.activeTrade.leverage}x, live net ROI: ${fmtSigned(coinHealth.activeTrade.netRoiPct)})`
      : 'ekhon kono ACTIVE trade nei';
    const activePartEn = coinHealth.activeTrade
      ? `currently ACTIVE (${coinHealth.activeTrade.direction} ${coinHealth.activeTrade.leverage}x, live Net ROI: ${fmtSigned(coinHealth.activeTrade.netRoiPct)})`
      : 'not currently ACTIVE';
    if (lang === 'BN') {
      return `${coinHealth.pair}: ${activePartBn}। ইতিহাস: মোট ${coinHealth.totalTrades}টি ট্রেড — +5.5% প্রফিট: ${coinHealth.wins}টি, SL লস: ${coinHealth.losses}টি, উইন রেট: ${coinHealth.winRatePct.toFixed(1)}%।`;
    }
    if (lang === 'BANGLISH') {
      return `${coinHealth.pair}: ${activePartBg}. History: mot ${coinHealth.totalTrades}ta trade — +5.5% profit: ${coinHealth.wins}ta, SL loss: ${coinHealth.losses}ta, win rate: ${coinHealth.winRatePct.toFixed(1)}%.`;
    }
    return `${coinHealth.pair} is ${activePartEn}. History: ${coinHealth.totalTrades} total — ${coinHealth.wins} +5.5% Net Wins vs ${coinHealth.losses} SL Losses (${coinHealth.winRatePct.toFixed(1)}% win rate).`;
  }

  if (parsed.intent === 'INDICATOR_BLAME' && topCulprit) {
    if (lang === 'BN') {
      return `${periodLabel}-এ সর্বোচ্চ ভুল সিগন্যাল দিয়েছে ${topCulprit.name}: মোট ${topCulprit.wrongCalls} বার (${topCulprit.ratePct}% SL ট্রেডে)। পেয়ার: ${topCulprit.samplePairs.join(', ')}।`;
    }
    if (lang === 'BANGLISH') {
      return `${periodLabel}-e sobcheye beshi vul call dise ${topCulprit.name}: mot ${topCulprit.wrongCalls} bar (${topCulprit.ratePct}% SL trade e). Pair: ${topCulprit.samplePairs.join(', ')}.`;
    }
    return `In ${periodLabel}, ${topCulprit.name} had the most wrong calls on SL-hit trades: ${topCulprit.wrongCalls} (${topCulprit.ratePct}% of SL trades). Pairs: ${topCulprit.samplePairs.join(', ')}.`;
  }

  if (parsed.intent === 'ALL_SL_AUDIT') {
    const activeLabel = stats.maxActiveTrades > 0 ? `${stats.activeCount}/${stats.maxActiveTrades}` : `${stats.activeCount} (Unlimited)`;
    if (stats.lossCount === 0) {
      if (lang === 'BN') return `${periodLabel}-এ কোনো পিওর SL-hit লস ট্রেড নেই! (মোট ট্রেড: ${stats.total}, +5.5% নেট প্রফিট: ${stats.win10Count}, অ্যাক্টিভ: ${activeLabel})`;
      if (lang === 'BANGLISH') return `${periodLabel}-e kono pure SL-hit loss trade nei! (Mot trade: ${stats.total}, +5.5% net profit: ${stats.win10Count}, active: ${activeLabel})`;
      return `No SL-hit losses before +5.5% net profit in ${periodLabel}! (Total: ${stats.total}, +5.5% Net Wins: ${stats.win10Count}, Active: ${activeLabel})`;
    }
    const culpritPart = topCulprit
      ? lang === 'BN'
        ? ` সর্বোচ্চ ভুল: ${topCulprit.name} (${topCulprit.wrongCalls} বার)।`
        : lang === 'BANGLISH'
        ? ` Sobcheye beshi vul: ${topCulprit.name} (${topCulprit.wrongCalls} bar).`
        : ` Top culprit: ${topCulprit.name} (${topCulprit.wrongCalls} wrong calls).`
      : '';
    if (lang === 'BN') {
      return `${periodLabel}: মোট ${stats.lossCount}টি SL-hit লস ট্রেড অডিট করা হয়েছে।${culpritPart}`;
    }
    if (lang === 'BANGLISH') {
      return `${periodLabel}: mot ${stats.lossCount}ta SL-hit loss trade audit kora hoyeche.${culpritPart}`;
    }
    return `${periodLabel}: audited ${stats.lossCount} SL-hit loss trade${stats.lossCount === 1 ? '' : 's'}.${culpritPart}`;
  }

  // PORTFOLIO_SUMMARY (friendly complete live summary + best leverage insight)
  const levPart = bestLev
    ? lang === 'BN'
      ? ` সেরা লিভারেজ: ${bestLev.leverage}x (${bestLev.wins}টি +5.5% উইন)।`
      : lang === 'BANGLISH'
      ? ` Best leverage: ${bestLev.leverage}x (${bestLev.wins}ta win).`
      : ` Best leverage: ${bestLev.leverage}x (${bestLev.wins} wins).`
    : '';
  const activeLabel = stats.maxActiveTrades > 0 ? `${stats.activeCount}/${stats.maxActiveTrades}` : `${stats.activeCount} (Unlimited)`;
  if (lang === 'BN') {
    return `${periodLabel} রিপোর্ট: ক্লোজড ${stats.closedCount}টি | +5.5% নেট প্রফিট: ${stats.win10Count}টি | SL লস: ${stats.lossCount}টি | উইন রেট: ${stats.winRatePct.toFixed(1)}% | মোট নেট ROI: ${fmtSigned(stats.totalNetRoiPct)} | অ্যাক্টিভ: ${activeLabel}।${levPart}`;
  }
  if (lang === 'BANGLISH') {
    return `${periodLabel} report: closed ${stats.closedCount}ta | +5.5% net profit: ${stats.win10Count}ta | SL loss: ${stats.lossCount}ta | win rate: ${stats.winRatePct.toFixed(1)}% | total net ROI: ${fmtSigned(stats.totalNetRoiPct)} | active: ${activeLabel}.${levPart}`;
  }
  return `${periodLabel} report: ${stats.closedCount} closed | +5.5% Net Wins: ${stats.win10Count} | SL Losses: ${stats.lossCount} | Win Rate: ${stats.winRatePct.toFixed(1)}% | Total Net ROI: ${fmtSigned(stats.totalNetRoiPct)} | Active: ${activeLabel}.${levPart}`;
}

/**
 * Strictly read-only Supabase SELECT multilingual analyst + forensic audit engine.
 * NEVER inserts, updates, deletes, calls Binance live prices, Telegram, or Gemini.
 */
export async function runReadOnlySupabaseSlAudit(parsed: ParsedAIBotQuery): Promise<AIBotAuditReport> {
  const { label: dateLabel, bnLabel: dateBnLabel, banglishLabel: dateBanglishLabel, keys: allowedDateKeys } = getDateFilterKeys(parsed.dateFilter);
  const emptyStats: AIBotLiveStats = {
    total: 0,
    activeCount: 0,
    maxActiveTrades: MAX_ACTIVE_TRADES,
    freeSlots: MAX_ACTIVE_TRADES,
    win10Count: 0,
    lossCount: 0,
    pendingCount: 0,
    closedCount: 0,
    winRatePct: 0,
    avgNetRoiPct: 0,
    totalNetRoiPct: 0
  };
  const emptyBotHealth: BotHealthInfo = {
    activeCount: 0,
    maxActiveTrades: MAX_ACTIVE_TRADES,
    freeSlots: MAX_ACTIVE_TRADES,
    filledPct: 0,
    latestSignalAt: null,
    latestSignalPair: null,
    latestSignalAgeText: 'N/A',
    latestUpdateAt: null,
    latestUpdateAgeText: 'N/A',
    totalSavedSignals: 0,
    healthStatus: 'NO_DATA'
  };
  const emptyIndicatorAnalysis = buildIndicatorAnalysisSummary([], []);

  if (!isSupabaseConfigured || !supabase) {
    const msg =
      parsed.language === 'EN'
        ? 'Supabase connection is not configured.'
        : parsed.language === 'BANGLISH'
        ? 'Supabase connection configure kora nei.'
        : 'Supabase কানেকশন কনফিগার করা নেই।';
    return {
      id: `audit-${Date.now()}`,
      generatedAtIso: new Date().toISOString(),
      queryLabel: parsed.rawQuery || `Live Summary • ${dateLabel}`,
      language: parsed.language,
      intent: parsed.intent,
      dateFilter: parsed.dateFilter,
      pairFilter: parsed.pairLabel,
      indicatorFilter: parsed.indicatorFilter,
      totalDbTradesScanned: 0,
      totalSlLossTrades: 0,
      totalLocked10Excluded: 0,
      usingFallbackTable: true,
      liveStats: emptyStats,
      replyText: msg,
      leverageBreakdown: [],
      nearTpTrades: [],
      nearSlTrades: [],
      activeTradesSample: [],
      botHealth: emptyBotHealth,
      indicatorAnalysis: emptyIndicatorAnalysis,
      coinHealth: null,
      topCoins: [],
      leaderboard: [],
      rows: [],
      tradeBreakdown: [],
      summaryHeadline: msg,
      emptyMessage: msg,
      knownSymbols: []
    };
  }

  // Strictly READ-ONLY paginated SELECT directly from Supabase signals_history (all rows)
  const signalsRows: SignalsHistoryRow[] = [];
  const PAGE_SIZE = 1000;
  for (let page = 0; page < 10; page++) {
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    const pageRes = await supabase
      .from(TABLE_SIGNALS_HISTORY)
      .select(SIGNALS_HISTORY_SELECT_COLUMNS)
      .order('created_at', { ascending: false })
      .range(from, to);
    if (pageRes.error || !Array.isArray(pageRes.data)) break;
    signalsRows.push(...(pageRes.data as SignalsHistoryRow[]));
    if (pageRes.data.length < PAGE_SIZE) break;
  }
  const usingFallbackTable = false;

  // Index saved indicators_snapshot from signals_history by id
  const snapshotById = new Map<string, Record<string, any>>();
  for (const s of signalsRows) {
    if (!s?.id) continue;
    const raw = s.raw_data && typeof s.raw_data === 'object' ? (s.raw_data as Record<string, any>) : {};
    const snap = extractSuperTenSnapshot(raw);
    if (snap) snapshotById.set(s.id, snap);
  }

  const mergedTradesMap = new Map<string, NormalizedDbTrade>();
  for (const s of signalsRows) {
    const norm = normalizeRow(s as unknown as Record<string, any>, snapshotById.get(s.id));
    if (norm) mergedTradesMap.set(norm.id, norm);
  }

  const allTrades = Array.from(mergedTradesMap.values());
  const allActiveTrades = allTrades.filter((t) => t.isActive);
  const knownSymbols = Array.from(new Set(allTrades.map((t) => t.symbol)));

  // Active target progress (+7% to +9.9%) & SL risk alerts across all live active trades
  const activeAlertsAll = allActiveTrades.map(buildTargetAlertTrade);
  const nearTpTrades = activeAlertsAll
    .filter((t) => t.kind === 'NEAR_TP10')
    .sort((a, b) => b.netRoiPct - a.netRoiPct);
  const nearSlTrades = activeAlertsAll
    .filter((t) => t.kind === 'NEAR_SL')
    .sort((a, b) => b.slProgressPct - a.slProgressPct || a.netRoiPct - b.netRoiPct);
  const activeTradesSample = activeAlertsAll
    .sort((a, b) => b.netRoiPct - a.netRoiPct)
    .slice(0, 12);

  // Bot health uses full live table
  const botHealth = buildBotHealthInfo(allTrades, parsed.language);

  // Apply Date + optional Pair filter
  const filteredPool = allTrades.filter((t) => {
    if (allowedDateKeys && !allowedDateKeys.has(t.dateKey)) return false;
    if (parsed.symbol && t.symbol !== parsed.symbol) return false;
    return true;
  });

  const dateOnlyPool = allowedDateKeys ? allTrades.filter((t) => allowedDateKeys.has(t.dateKey)) : allTrades;
  const win10Trades = filteredPool.filter((t) => t.hit10PctRoi);
  const slLossTrades = filteredPool
    .filter((t) => !t.hit10PctRoi && t.summaryBucket !== 'BE_LOCK' && (t.slHitBefore10 || t.summaryBucket === 'LOSS' || t.summaryBucket === 'SL_5_NET' || t.summaryBucket === 'SL_8_NET'))
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  const pendingTrades = filteredPool.filter((t) => !t.hit10PctRoi && t.summaryBucket !== 'BE_LOCK' && !t.slHitBefore10);
  const closedTrades = filteredPool.filter((t) => t.archived);
  const totalLocked10Excluded = filteredPool.filter((t) => t.hit10PctRoi && (t.status === 'SL HIT' || t.rawData.sl_hit === true)).length;
  const decided = win10Trades.length + slLossTrades.length;
  const winRatePct = decided > 0 ? (win10Trades.length / decided) * 100 : 0;
  const totalNetRoiPct = filteredPool.reduce((acc, t) => acc + (Number.isFinite(t.roiPct) ? t.roiPct : 0), 0);
  const avgNetRoiPct = filteredPool.length > 0 ? totalNetRoiPct / filteredPool.length : 0;

  const liveStats: AIBotLiveStats = {
    total: filteredPool.length,
    activeCount: allActiveTrades.length,
    maxActiveTrades: MAX_ACTIVE_TRADES,
    freeSlots: MAX_ACTIVE_TRADES > 0 ? Math.max(0, MAX_ACTIVE_TRADES - allActiveTrades.length) : 0,
    win10Count: win10Trades.length,
    lossCount: slLossTrades.length,
    pendingCount: pendingTrades.length,
    closedCount: closedTrades.length,
    winRatePct: Number(winRatePct.toFixed(1)),
    avgNetRoiPct: Number(avgNetRoiPct.toFixed(2)),
    totalNetRoiPct: Number(totalNetRoiPct.toFixed(2))
  };

  // Analyst breakdowns
  const leverageBreakdown = buildLeverageBreakdown(filteredPool.length > 0 ? filteredPool : dateOnlyPool);
  const allWinsPool = dateOnlyPool.filter((t) => t.hit10PctRoi);
  const allLossesPool = dateOnlyPool.filter((t) => !t.hit10PctRoi && t.summaryBucket !== 'BE_LOCK' && (t.slHitBefore10 || t.summaryBucket === 'LOSS' || t.summaryBucket === 'SL_5_NET' || t.summaryBucket === 'SL_8_NET'));
  const indicatorAnalysis = buildIndicatorAnalysisSummary(
    allWinsPool.length > 0 || allLossesPool.length > 0 ? allWinsPool : allTrades.filter((t) => t.hit10PctRoi),
    allWinsPool.length > 0 || allLossesPool.length > 0 ? allLossesPool : allTrades.filter((t) => !t.hit10PctRoi && t.slHitBefore10)
  );
  const topCoins = buildTopCoins(dateOnlyPool.length > 0 ? dateOnlyPool : allTrades);
  const coinHealth = parsed.symbol ? buildCoinHealthSummary(parsed.symbol, allTrades) : null;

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
        ? `${tradeRows.length}টি Core indicator ভুল সিগন্যাল দিয়েছিল`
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
  const replyText = buildNaturalReply({
    parsed,
    dateLabel,
    dateBnLabel,
    dateBanglishLabel,
    stats: liveStats,
    filteredPool,
    allActiveTrades,
    nearTpTrades,
    nearSlTrades,
    leverageBreakdown,
    botHealth,
    indicatorAnalysis,
    coinHealth,
    topCoins,
    topCulprit,
    totalLocked10Excluded
  });

  const emptyMessage =
    slLossTrades.length === 0 && (parsed.intent === 'ALL_SL_AUDIT' || parsed.intent === 'INDICATOR_BLAME')
      ? parsed.language === 'EN'
        ? 'No saved SL-hit loss trades found for this filter.'
        : parsed.language === 'BANGLISH'
        ? 'Ei filter e kono saved SL-hit loss trade pawa jayni.'
        : 'এই ফিল্টারে কোনো সেভ করা SL-hit ট্রেড পাওয়া যায়নি'
      : null;

  return {
    id: `audit-${Date.now()}`,
    generatedAtIso: new Date().toISOString(),
    queryLabel:
      parsed.rawQuery ||
      `${parsed.pairLabel ? `${parsed.pairLabel} ` : ''}Live Analyst • ${dateLabel}`,
    language: parsed.language,
    intent: parsed.intent,
    dateFilter: parsed.dateFilter,
    pairFilter: parsed.pairLabel,
    indicatorFilter: parsed.indicatorFilter,
    totalDbTradesScanned: filteredPool.length,
    totalSlLossTrades: slLossTrades.length,
    totalLocked10Excluded,
    usingFallbackTable,
    liveStats,
    replyText,
    leverageBreakdown,
    nearTpTrades,
    nearSlTrades,
    activeTradesSample,
    botHealth,
    indicatorAnalysis,
    coinHealth,
    topCoins,
    leaderboard,
    rows: scopedRows,
    tradeBreakdown,
    summaryHeadline: replyText,
    emptyMessage,
    knownSymbols
  };
}

/**
 * Formats the complete live analyst + optional SL forensic audit report as clean copyable text.
 */
export function formatFullAuditReportText(report: AIBotAuditReport): string {
  const lines: string[] = [];
  lines.push('═══════════════════════════════════════════');
  lines.push('ACSB — AIBot Live Trading Analyst Report');
  lines.push(`Intent: ${report.intent} | Language: ${report.language} | Filter: ${getDateFilterKeys(report.dateFilter).label}${report.pairFilter ? ` | Pair: ${report.pairFilter}` : ''}`);
  lines.push(`Generated: ${new Date(report.generatedAtIso).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' })} (Asia/Dhaka)`);
  lines.push('═══════════════════════════════════════════');
  lines.push('');
  lines.push(report.replyText);
  lines.push('');
  lines.push(
    `Active: ${report.liveStats.maxActiveTrades > 0 ? `${report.liveStats.activeCount}/${report.liveStats.maxActiveTrades} (Free: ${report.liveStats.freeSlots})` : `${report.liveStats.activeCount} (Unlimited)`} | +5.5% Net Wins: ${report.liveStats.win10Count} | SL Losses: ${report.liveStats.lossCount} | Win Rate: ${report.liveStats.winRatePct}%`
  );

  if (report.leverageBreakdown.some((l) => l.total > 0)) {
    lines.push('');
    lines.push('📊 LEVERAGE BREAKDOWN:');
    report.leverageBreakdown
      .filter((l) => l.total > 0)
      .forEach((l) => {
        lines.push(`  ${l.leverage}x${l.isBest ? ' ★BEST' : ''}: ${l.wins}W / ${l.losses}L / ${l.active}A | WR ${l.winRatePct}% | Net ${l.totalNetRoiPct >= 0 ? '+' : ''}${l.totalNetRoiPct}%`);
      });
  }

  if (report.nearTpTrades.length > 0 || report.nearSlTrades.length > 0) {
    lines.push('');
    lines.push(`🎯 Near +5.5% Net ROI: ${report.nearTpTrades.length} | ⚠️ Near SL: ${report.nearSlTrades.length}`);
    report.nearTpTrades.forEach((t) => lines.push(`  [NEAR +5.5%] ${t.pair} ${t.direction} ${t.leverage}x: ${t.netRoiPct >= 0 ? '+' : ''}${t.netRoiPct}%`));
    report.nearSlTrades.forEach((t) => lines.push(`  [NEAR SL] ${t.pair} ${t.direction} ${t.leverage}x: ${t.netRoiPct >= 0 ? '+' : ''}${t.netRoiPct}% (SL dist ${t.distanceToSlPct}%)`));
  }

  if (report.totalSlLossTrades > 0 && report.leaderboard.length > 0 && (report.intent === 'ALL_SL_AUDIT' || report.intent === 'INDICATOR_BLAME')) {
    lines.push('');
    lines.push('🏆 TOP CULPRIT LEADERBOARD (INDICATORS):');
    report.leaderboard.forEach((item, idx) => {
      lines.push(
        `  ${idx + 1}. ${item.name}: ${item.wrongCalls} wrong call${item.wrongCalls === 1 ? '' : 's'} (${item.ratePct}% of SL trades | Pairs: ${item.samplePairs.join(', ')})`
      );
    });
    lines.push('');
    lines.push('📋 ROW-BY-ROW FORENSIC AUDIT:');
    report.rows.forEach((r, idx) => {
      lines.push(`[${idx + 1}] ${r.indicatorName} • ${r.pair} (${r.timeframe} • ${r.dateKey})`);
      lines.push(`    Decision: ${r.decisionText} | Outcome: ${r.actualOutcomeText}`);
      lines.push(`    Reason: ${r.reasonGiven}`);
      lines.push(`    What happened: ${r.whatReallyHappened}`);
    });
  }

  lines.push('');
  lines.push('Note: Strictly read-only Supabase signals_history (fee-adjusted NET ROI, Unlimited Active Trades).');
  return lines.join('\n');
}
